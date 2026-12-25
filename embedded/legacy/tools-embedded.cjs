/* 专属嵌入式工具集：芯片资料、寄存器检索、构建诊断、内存账、符号/地址、故障解码、静态检查、工程全貌。
 * 设计原则：一次调用拿全结构化信息（减少往返步数=省钱/提速），能用确定性代码算的绝不交给模型猜。 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { walk, safeReaddir, readText, sha256File } = require('./project.cjs');
const chips = require('./chips.cjs');
const svd = require('./svd.cjs');
const elfLib = require('./elf.cjs');
const faultLib = require('./fault.cjs');
const builddiag = require('./builddiag.cjs');
const buildfacts = require('./buildfacts.cjs');
const staticcheck = require('./staticcheck.cjs');
const configaudit = require('./configaudit.cjs');
const calc = require('./calc.cjs');
const gitLib = require('./git.cjs');

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.idea', '.vs', 'dist', 'out', 'obj', '__pycache__', '.venv', 'venv', 'third_party', '.workbuddy', '.embedagent', '.agents', '.claude', '.trae', '.cursor', '.cache', '.screenshots', '.assets', '.codex_tmp_csv_analysis']);
const VENDOR_DIR_RE = /(^|\/)(Drivers?|CMSIS|Middlewares?|third_party|vendor|managed_components|node_modules|\.git)(\/|$)|HAL_Driver\//i;

function clamp(n, lo, hi, dflt) {
  const v = Number(n);
  if (!Number.isFinite(v)) return dflt;
  return Math.min(Math.max(Math.round(v), lo), hi);
}
function relPath(base, abs) { return path.relative(base, abs).replace(/\\/g, '/'); }
function hexAddr(n) { return '0x' + (Number(n) >>> 0).toString(16).toUpperCase().padStart(8, '0'); }
function parseMaybeInt(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? (v >>> 0) : undefined;
  const s = String(v == null ? '' : v).trim();
  if (!s) return undefined;
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16) >>> 0;
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  return undefined;
}
function shortText(s, max) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

/* ------------------------------ Keil C51 / Intel HEX 内存分析辅助 ------------------------------ */
function parseIntelHexText(text) {
  let bytes = 0, records = 0, bad = 0;
  let minAddr = Infinity, maxAddr = -1;
  let upper = 0;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith(':')) continue;
    const len = parseInt(line.slice(1, 3), 16);
    const addr = parseInt(line.slice(3, 7), 16);
    const type = parseInt(line.slice(7, 9), 16);
    if (!Number.isFinite(len) || !Number.isFinite(addr) || !Number.isFinite(type)) { bad++; continue; }
    records++;
    if (type === 0) {
      bytes += len;
      const abs = upper + addr;
      if (abs < minAddr) minAddr = abs;
      if (abs + len - 1 > maxAddr) maxAddr = abs + len - 1;
    } else if (type === 4 && line.length >= 13) {
      upper = parseInt(line.slice(9, 13), 16) << 16;
    }
  }
  return { bytes, records, bad, start: minAddr === Infinity ? null : minAddr, end: maxAddr < 0 ? null : maxAddr };
}

function parseKeilProgramSize(text) {
  const m = /Program Size:\s*data\s*=\s*([\d.]+)\s+xdata\s*=\s*([\d.]+)\s+code\s*=\s*([\d.]+)/i.exec(String(text || ''));
  if (!m) return null;
  return { data: parseFloat(m[1]), xdata: parseFloat(m[2]), code: parseFloat(m[3]) };
}

function keilSegLabel(raw) {
  const s = String(raw || '').replace(/^"|"$/g, '').trim();
  if (!s) return '(未命名段)';
  const m = /^\?PR\?(.+?)\?[^?]+$/i.exec(s);
  if (m) return m[1].toLowerCase();
  if (/^\?C_C51STARTUP$/i.test(s)) return '启动代码 (?C_C51STARTUP)';
  if (/^REG BANK/i.test(s)) return '寄存器组 ' + s;
  if (/^\?CO\?/i.test(s)) return '常量表 ' + s;
  if (/^\?C_INIT/i.test(s)) return '初始化 ' + s;
  return s;
}

/** 解析 Keil BL51 .m51 链接映射：Program Size、内存模型、CODE/DATA 段明细 */
function parseKeilM51(text) {
  const src = String(text || '');
  const program = parseKeilProgramSize(src);
  const model = (/MEMORY MODEL:\s*(\w+)/i.exec(src) || [])[1] || '';
  const ramsize = (/RAMSIZE\s*\((\d+)\)/i.exec(src) || [])[1] || '';
  const segs = [];
  const re = /^\s*(REG|DATA|IDATA|XDATA|PDATA|HDATA|BIT|CODE|CSEG|DSEG|BSEG|XSEG|CONST)\s+([0-9A-Fa-f]+)H\s+([0-9A-Fa-f]+)H(?:\s+([A-Za-z]+))?\s*(.*)$/;
  for (const line of src.split(/\r?\n/)) {
    const m = re.exec(line);
    if (!m) continue;
    const type = m[1].toUpperCase();
    const base = parseInt(m[2], 16);
    const length = parseInt(m[3], 16);
    const reloc = (m[4] || '').trim();
    let name = (m[5] || '').trim();
    if (!name && /^ABSOLUTE$/i.test(reloc)) name = 'ABSOLUTE';
    segs.push({ type, base, length, reloc, name });
  }
  const sum = (types) => segs.filter((s) => types.includes(s.type)).reduce((a, s) => a + s.length, 0);
  const codeSegs = segs.filter((s) => s.type === 'CODE' && s.length > 0 && s.reloc !== 'ABSOLUTE');
  const dataBytes = program ? Math.floor(program.data) : sum(['REG', 'DATA', 'IDATA', 'PDATA']);
  const xdataBytes = program ? Math.floor(program.xdata) : sum(['XDATA', 'HDATA']);
  const codeBytes = program ? Math.floor(program.code) : sum(['CODE', 'CSEG', 'CONST']);
  return { program, model, ramsize, segs, codeSegs, dataBytes, xdataBytes, codeBytes, bitBytes: sum(['BIT']) };
}

function fmtMemBytes(bytes) {
  if (bytes == null || !Number.isFinite(Number(bytes))) return '—';
  const n = Number(bytes);
  return n < 1024 ? `${n} B` : `${Math.round((n / 1024) * 10) / 10} KB`;
}

/* 工具链版本探测（全局缓存 10 分钟） */
const versionCache = new Map();
function probeVersion(bin, args) {
  if (!bin) return '';
  const key = `${bin}|${(args || []).join(' ')}`;
  const hit = versionCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.text;
  let text = '';
  try {
    const r = spawnSync(bin, args || ['--version'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    const out = String(r.stdout || r.stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || '';
    text = out.slice(0, 90);
  } catch (_e) { text = ''; }
  versionCache.set(key, { at: Date.now(), text });
  return text;
}

function createEmbeddedTools(deps) {
  const { getProject, projectStore, builder, serial, skills, getUserDataPath, probe } = deps;

  function requireProject() {
    const p = getProject();
    if (!p) throw new Error('还没有打开工程：请让用户在界面左侧点击「打开工程」选择嵌入式项目目录，然后重试。');
    return p;
  }
  function resolveInside(baseDir, rel) {
    const raw = String(rel || '.').trim() || '.';
    const abs = path.resolve(baseDir, raw);
    const base = path.resolve(baseDir);
    const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    if (norm(abs) !== norm(base) && !norm(abs).startsWith(norm(base) + path.sep)) {
      throw new Error(`路径超出当前工程目录：${raw}`);
    }
    return abs;
  }
  function latestElf(p) {
    const arts = projectStore.refreshArtifacts(p.dir) || [];
    const a = arts.find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out');
    return a ? a.absPath : '';
  }
  function projectFiles(p, opts) {
    const exts = (opts && opts.exts) || null;
    const maxDepth = (opts && opts.maxDepth) || 5;
    return walk(p.dir, {
      maxDepth, skipDirs: SKIP_DIRS,
      fileTest: (name) => (!exts || exts.some((e) => name.toLowerCase().endsWith(e))),
    });
  }
  function findLinkerFiles(p) {
    return projectFiles(p, { exts: ['.ld', '.lds', '.icf', '.sct', '.scat'], maxDepth: 4 }).slice(0, 6);
  }
  function readLinkerRegions(p) {
    const out = [];
    for (const f of findLinkerFiles(p)) {
      try {
        const text = readText(f, 200000);
        const regs = elfLib.parseLinkerRegions(text);
        if (regs.length) { return { file: relPath(p.dir, f), regions: regs }; }
      } catch (_e) { /* ignore */ }
    }
    return { file: '', regions: out };
  }
  function packSvdRoots() {
    const roots = [];
    if (process.env.CMSIS_PACK_ROOT) roots.push(process.env.CMSIS_PACK_ROOT);
    if (process.env.LOCALAPPDATA) {
      roots.push(path.join(process.env.LOCALAPPDATA, 'Arm', 'Packs'));
      roots.push(path.join(process.env.LOCALAPPDATA, 'Keil_v5', 'ARM', 'PACK'));
    }
    if (process.platform === 'win32') roots.push('C:/Keil_v5/ARM/PACK');
    if (process.env.USERPROFILE) roots.push(path.join(process.env.USERPROFILE, 'STM32Cube', 'Repository'));
    return roots;
  }

  const defs = [
    /* ------------------------------ 工程全貌 ------------------------------ */
    {
      name: 'project_overview',
      description: '一次性掌握工程全貌：类型/MCU/内存容量/链接脚本内存区/工具链版本与可用调试工具/关键文件(链接脚本、启动、构建与板级配置、文档、SVD)/目录与源码统计/Git 状态/最新产物/芯片参考。开始任务先调用它，可替代多次 list_dir + read_file。',
      inputSchema: {
        type: 'object',
        properties: {
          include_tree: { type: 'boolean', description: '是否返回顶层目录结构，默认 true' },
          include_git: { type: 'boolean', description: '是否返回 Git 分支/最近提交/脏文件数，默认 true' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const tc = p.toolchains || {};
        const versionArgs = {
          armGcc: ['--version'], cmake: ['--version'], pio: ['--version'], idf: ['--version'],
          west: ['--version'], make: ['--version'], ninja: ['--version'],
        };
        const toolchain_versions = {};
        for (const [k, args] of Object.entries(versionArgs)) {
          if (tc[k]) toolchain_versions[k] = probeVersion(tc[k], args);
        }
        if (tc.keil) toolchain_versions.keil = path.basename(tc.keil);
        const extra_tools = {};
        for (const t of ['openocd', 'pyocd', 'probe-rs', 'esptool.py', 'esptool', 'JLink.exe', 'cppcheck', 'clangd', 'gdb']) {
          extra_tools[t] = !!elfLib.which(t);
        }

        const files = projectFiles(p, { maxDepth: 5 });
        const buckets = { linker: [], startup: [], build: [], config: [], docs: [], svd: [] };
        const extCount = {};
        const dirStats = new Map();
        for (const f of files) {
          const rel = relPath(p.dir, f);
          const base = path.basename(f);
          const lower = base.toLowerCase();
          const ext = path.extname(lower);
          extCount[ext] = (extCount[ext] || 0) + 1;
          const topDir = rel.includes('/') ? rel.split('/')[0] : '(根目录)';
          dirStats.set(topDir, (dirStats.get(topDir) || 0) + 1);
          if (/\.(ld|lds|icf|sct|scat)$/.test(lower)) buckets.linker.push(rel);
          else if (/^startup.*\.(s|c|asm)$/.test(lower) || /^(crt0|reset_handler)/.test(lower)) buckets.startup.push(rel);
          else if (/\.(svd)$/.test(lower)) buckets.svd.push(rel);
          else if (/^(cmakelists\.txt|makefile|gnumakefile|cmakepresets\.json|platformio\.ini|sdkconfig.*|prj\.conf|kconfig|west\.yml|.*\.uvproj|.*\.uvprojx|.*\.ioc|.*\.mk|app_config\.h)$/.test(lower)) buckets.build.push(rel);
          else if (/^(freertosconfig\.h|lv_conf\.h|.*\.dts|.*\.dtsi|.*\.overlay|.*\.conf|partition.*\.csv|.*\.pin|.*\.cfg)$/.test(lower)) buckets.config.push(rel);
          else if (/^(agents\.md|readme\.md|readme|.*\.md)$/.test(lower) || /^ai\/contract\.md$/.test(rel)) buckets.docs.push(rel);
        }
        const capList = (arr, n) => arr.slice().sort((x, y) => x.length - y.length || x.localeCompare(y)).slice(0, n);
        const key_files = {
          linker: capList(buckets.linker, 6),
          startup: capList(buckets.startup, 6),
          build: capList(buckets.build, 10),
          board_config: capList(buckets.config, 10),
          docs: capList(buckets.docs, 6),
          svd: capList(buckets.svd, 6),
        };

        const linker = readLinkerRegions(p);
        let memory_regions = linker.regions || [];
        if (!memory_regions.length && (p.flashKb || p.ramKb)) {
          memory_regions = [
            p.flashKb ? { name: 'FLASH(profile)', lengthKb: p.flashKb } : null,
            p.ramKb ? { name: 'RAM(profile)', lengthKb: p.ramKb } : null,
          ].filter(Boolean);
        }

        let layout = [];
        if (!a || a.include_tree !== false) {
          const ents = safeReaddir(p.dir).filter((e) => !/^(node_modules|\.git)$/.test(e.name));
          const dirs = ents.filter((e) => e.isDirectory()).map((e) => `${e.name}/`).sort();
          const topFiles = ents.filter((e) => e.isFile()).map((e) => e.name).sort();
          layout = [...dirs.slice(0, 28), ...topFiles.slice(0, 28)];
        }

        let git = null;
        if ((!a || a.include_git !== false) && fs.existsSync(path.join(p.dir, '.git'))) {
          const st = gitLib.getStatus(p.dir);
          if (st.repo && !st.error) {
            const c0 = st.recent_commits && st.recent_commits[0];
            git = {
              branch: st.branch, detached: st.detached, upstream: st.upstream, ahead: st.ahead, behind: st.behind,
              last_commit: c0 ? `${c0.hash} ${c0.subject}` : '',
              dirty_files: st.dirty_total,
              github: st.github || null,
              remotes: st.remotes || [],
              latest_tag: st.latest_tag || '', stash_count: st.stash_count,
              state: st.state || '', gh_cli: st.gh_cli,
              note: '详细 diff/提交请用 git_status / git_diff / git_commit 工具。',
            };
          } else git = { error: st.error || 'git 状态读取失败' };
        }

        const arts = (projectStore.refreshArtifacts(p.dir) || []).slice(0, 6).map((x) => ({ path: x.path, size: x.size, ext: x.ext, mtime: x.mtime }));
        const artExts = new Set(arts.map((x) => String(x.ext || '').toLowerCase()));
        const hasElf = artExts.has('elf') || artExts.has('axf') || artExts.has('out');
        const hasMap = artExts.has('map');
        const hasHex = artExts.has('hex') || artExts.has('bin');
        const hasKeilMap = files.some((f) => /\.m51$/i.test(f));
        const hasBuildLog = files.some((f) => /(^|[\\/])build\.log$|\.build_log\.htm$/i.test(f));
        const capabilities = {
          artifacts_present: arts.map((x) => x.path),
          memory_analysis: hasElf ? 'ELF 精确解析（含 Top 符号）' : hasMap ? 'MAP 回退统计' : hasKeilMap ? 'Keil C51 .m51 / Program Size' : hasBuildLog ? 'Keil build.log Program Size' : hasHex ? 'Intel HEX 负载字节统计（无 RAM/符号信息）' : '尚无产物，需先构建',
          elf_tools: hasElf ? '可用（ELF/AXF：symbol_lookup / vector_table）' : '不可用且已从工具列表隐藏（当前无 ELF/AXF；Keil C51 看 .m51 符号表请用 read_file）',
          keil_map: hasKeilMap ? '存在 .m51 链接映射，可 read_file 查看段/符号表' : '无',
          note: '按当前问题选择工具，不要把上面的能力当成必须全部调用的清单。',
        };
        const chip = chips.lookup(p.mcu);
        const next = [];
        if (!arts.length && !hasKeilMap && !hasBuildLog) next.push('先 diagnose_build 构建，产出产物后才能做内存/符号分析');
        else if (hasElf) next.push('analyze_memory / symbol_lookup（工程有 ELF，按需使用）');
        else next.push('analyze_memory（支持 Keil .m51 / build.log / Intel HEX；无 ELF，不要调用 symbol_lookup / vector_table）');
        next.push('按用户具体问题决定是否继续深入（这些只是候选，不是必须执行的步骤）');
        return {
          project: {
            name: p.name, dir: p.dir, kind: p.kind, kindLabel: p.kindLabel,
            mcu: p.mcu || '', flashKb: p.flashKb, ramKb: p.ramKb,
            buildCommand: p.buildCommand || '', buildHint: p.buildHint || '',
            flashCommand: p.flashCommand || '', serial: p.serial, notes: p.notes || '', markers: p.markers || [],
          },
          chip_ref: chip ? { family: chip.family, core: chip.core, maxMhz: chip.maxMhz, flashKb: chip.flashKb, ramKb: chip.ramKb, notes: chip.notes } : null,
          debug_hints: chip ? chips.debugHints(chip, extra_tools) : null,
          toolchains: Object.keys(tc).map((k) => ({ name: k, available: !!tc[k], path: tc[k] || '' })),
          toolchain_versions,
          extra_tools,
          key_files,
          layout,
          source_stats: {
            file_count: files.length,
            by_ext: Object.fromEntries(Object.entries(extCount).sort((x, y) => y[1] - x[1]).slice(0, 10)),
            top_dirs: Array.from(dirStats.entries()).sort((x, y) => y[1] - x[1]).slice(0, 10).map(([d, n]) => `${d}(${n})`),
          },
          memory_regions,
          memory_regions_source: linker.file || 'profile',
          git,
          artifacts: arts,
          capabilities,
          protocol: {
            agentsMd: !!p.agentsMd,
            skills: (skills ? skills.list() : []).map((s) => `${s.name}${s.scope === 'project' ? '(工程)' : ''}`),
          },
          next: next.slice(0, 3),
          hint: '需要细节时只读关键文件；不要重复调用本工具或反复 list_dir/read_file。工具选择以当前问题与 capabilities 为准。',
        };
      },
    },

    /* ------------------------------ 芯片资料 ------------------------------ */
    {
      name: 'chip_info',
      description: '查询常见 MCU 的参考规格（内核/主频/Flash/RAM/调试接口/官方文档/SVD与头文件线索）并核对当前工程容量。用于避免凭记忆猜芯片参数；省略 mcu 时用工程识别的 MCU。',
      inputSchema: { type: 'object', properties: { mcu: { type: 'string', description: 'MCU 型号或系列，如 STM32F407VGT6 / GD32F407VET6 / ESP32-S3' } } },
      risk: 'low',
      handler: async (a) => {
        const p = getProject();
        const q = String((a && a.mcu) || (p && p.mcu) || '').trim();
        if (!q) {
          return { found: false, error: '未指定 mcu，且当前工程未识别到 MCU 型号', supported: chips.supportedFamilies(), hint: '在界面「工程」页填写 MCU，或调用时显式传 mcu。' };
        }
        const hit = chips.lookup(q);
        if (!hit) {
          return { found: false, query: q, supported: chips.supportedFamilies(), hint: '内置参考库未收录该型号：请查阅厂商数据手册；把 .svd 放入工程后可用 register_lookup 查寄存器。' };
        }
        const pub = chips.toPublic(hit, q);
        const evidence = { svd_files: [], header_files: [] };
        if (p) {
          try {
            const files = projectFiles(p, { maxDepth: 5 });
            for (const f of files) {
              const rel = relPath(p.dir, f);
              const base = path.basename(f).toLowerCase();
              if (/\.svd$/.test(base) && (!pub.svdHints.length || pub.svdHints.some((h) => base.includes(String(h).toLowerCase())))) evidence.svd_files.push(rel);
              if (/\.h$/.test(base) && pub.headerHints.some((h) => base.includes(String(h).toLowerCase()))) evidence.header_files.push(rel);
            }
          } catch (_e) { /* ignore */ }
          evidence.svd_files = evidence.svd_files.slice(0, 6);
          evidence.header_files = evidence.header_files.slice(0, 6);
        }
        const profile = p ? { mcu: p.mcu, flashKb: p.flashKb, ramKb: p.ramKb } : null;
        const notes = [];
        if (p && p.flashKb) {
          const maxFlash = Array.isArray(hit.flashKb) ? Math.max(...hit.flashKb) : Number(hit.flashKb);
          if (maxFlash && p.flashKb > maxFlash) notes.push(`工程识别到的 Flash(${p.flashKb}KB) 大于参考库上限(${maxFlash}KB)，请核对链接脚本或型号后缀。`);
        }
        const avail = {
          openocd: !!elfLib.which('openocd'), pyocd: !!elfLib.which('pyocd'), 'probe-rs': !!elfLib.which('probe-rs'),
          'JLink.exe': !!elfLib.which('JLink.exe'), 'esptool.py': !!elfLib.which('esptool.py'), esptool: !!elfLib.which('esptool'),
        };
        return {
          found: true, query: q, ...pub, project_profile: profile, project_evidence: evidence,
          debug_hints: chips.debugHints(hit, avail),
          notes_extra: notes,
          caveat: '以上为典型规格，仅用于核对与找资料入口；具体容量/外设/勘误以对应型号数据手册与工程链接脚本为准。',
        };
      },
    },

    /* ------------------------------ 寄存器检索 ------------------------------ */
    {
      name: 'register_lookup',
      description: '检索外设寄存器与位域：解析工程或本机 SVD，或回退解析 CMSIS 头文件（_BASE、XXX_TypeDef、*_Pos/_Msk 位宏），返回寄存器偏移/地址/位域；可只列寄存器或按位域关键字过滤。查不到会明确说明，不要自己猜地址。',
      inputSchema: {
        type: 'object',
        properties: {
          peripheral: { type: 'string', description: '外设实例名，如 TIM1 / GPIOA / USART1 / RCC' },
          register: { type: 'string', description: '寄存器名，如 CR1 / MODER / APB2ENR；省略则列出该外设寄存器' },
          query: { type: 'string', description: '位域/寄存器/描述关键字过滤，如 ENABLE / CEN' },
          values: { type: 'object', description: '可选：给定位域取值直接计算寄存器值，如 {"CEN":1,"CMS":2}（依赖本工具返回的 fields）' },
          svd_path: { type: 'string', description: '可选：工程内 .svd 文件相对路径' },
          header_path: { type: 'string', description: '可选：工程内 CMSIS 头文件相对路径' },
        },
        required: ['peripheral'],
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const peripheral = String((a && a.peripheral) || '').trim();
        if (!peripheral) throw new Error('缺少 peripheral（如 TIM1 / GPIOA）');
        const register = a && a.register ? String(a.register).trim() : '';
        const query = a && a.query ? String(a.query).trim() : '';
        const lookupArgs = { peripheral, register, query };
        const chip = chips.lookup(p.mcu);
        const hints = chip ? (chip.svdHints || []) : [];
        const tried = [];
        const trySvd = (file, sourceTag) => {
          const parsed = svd.loadSvd(file);
          if (!parsed) return null;
          const shown = file.startsWith(path.resolve(p.dir)) ? relPath(p.dir, file) : file;
          tried.push(`${sourceTag}:${shown}`);
          const r = svd.lookupInSvd(parsed, lookupArgs);
          r.svd = shown;
          return r;
        };

        // 1) 显式指定 SVD
        if (a && a.svd_path) {
          const abs = resolveInside(p.dir, a.svd_path);
          const r = trySvd(abs, 'explicit-svd');
          if (r) return { ...r, svd_source: 'explicit' };
          throw new Error('SVD 解析失败: ' + a.svd_path);
        }
        // 2) 工程内 SVD（按 MCU 线索优先）
        const projSvds = projectFiles(p, { exts: ['.svd'], maxDepth: 5 }).slice(0, 6);
        if (projSvds.length) {
          const scored = projSvds.map((f) => {
            const base = path.basename(f).toLowerCase();
            return { f, score: hints.some((h) => base.includes(String(h).toLowerCase())) ? 0 : 1 };
          }).sort((x, y) => x.score - y.score);
          let bestMiss = null;
          for (const s of scored) {
            const r = trySvd(s.f, 'project-svd');
            if (r && r.found && !r.error) return { ...r, svd_source: 'project' };
            if (r && r.found && !bestMiss) bestMiss = r;
          }
          if (bestMiss) return { ...bestMiss, svd_source: 'project' };
        }
        // 3) 本机 CMSIS Pack 中的 SVD（仅在工程 MCU 有线索时按文件名筛选）
        const packHits = hints.length ? svd.findSvdFiles(packSvdRoots(), hints).filter((x) => x.match).slice(0, 3) : [];
        for (const h of packHits) {
          const r = trySvd(h.path, 'pack-svd');
          if (r && r.found && !r.error) return { ...r, svd_source: 'cmsis-pack' };
        }
        // 4) CMSIS 头文件回退
        const headerCandidates = [];
        if (a && a.header_path) headerCandidates.push(resolveInside(p.dir, a.header_path));
        const headerFiles = projectFiles(p, { exts: ['.h'], maxDepth: 6 });
        const headerHints = (chip ? chip.headerHints || [] : []).map((h) => String(h).toLowerCase());
        const scored = [];
        for (const f of headerFiles) {
          const rel = relPath(p.dir, f).toLowerCase();
          const base = path.basename(f).toLowerCase();
          if (VENDOR_DIR_RE.test(rel) && !/cmsis|core_cm/i.test(rel)) {
            // 厂商 HAL 目录里的头文件也可能有寄存器定义，低优先级保留
          }
          let score = 99;
          if (headerHints.some((h) => base.includes(h))) score = 0;
          else if (/(stm32|gd32|at32|ch32|nrf|lpc|rp2040|mspm0|device|regs)([\w-]*)\.h$/.test(base)) score = 1;
          else if (/(reg|periph)/.test(base)) score = 2;
          if (score < 99) scored.push({ f, score, rel });
        }
        scored.sort((x, y) => x.score - y.score || x.rel.length - y.rel.length);
        for (const s of scored.slice(0, 6)) {
          if (headerCandidates.includes(s.f)) continue;
          headerCandidates.push(s.f);
        }
        let firstMiss = null;
        for (const hf of headerCandidates.slice(0, 8)) {
          let st;
          try { st = fs.statSync(hf); } catch (_e) { continue; }
          if (!st.isFile() || st.size > 2.5 * 1024 * 1024) continue;
          tried.push('header:' + relPath(p.dir, hf));
          const idx = svd.loadHeaderIndex(hf);
          if (!idx) continue;
          const r = svd.lookupInHeader(idx, lookupArgs);
          if (r && r.found && !r.error) return { ...r, header_source: 'project' };
          if (r && r.found && !firstMiss) firstMiss = r;
        }
        const notFound = {
          found: false,
          error: firstMiss && firstMiss.error ? firstMiss.error : `未找到外设「${peripheral}」的寄存器定义`,
          peripheral,
          hints: hints,
          available_sample: (firstMiss && (firstMiss.similar || firstMiss.available_sample)) || undefined,
          tried: tried.slice(0, 8),
          hint: '可把对应芯片的 .svd 放进工程（或用 svd_path 指定）后重试；也可以查 chip_info 的官方文档入口。不要凭空臆测寄存器地址。',
        };
        return notFound;
      },
    },

    /* ------------------------------ 构建诊断 ------------------------------ */
    {
      name: 'diagnose_build',
      description: '执行构建（或分析上次构建结果）并把编译器/链接器输出解析成结构化诊断：文件:行:列、错误分类（环境/缺头文件/未定义符号/重复定义/链接溢出/语法/类型）、源码上下文片段、缺失头文件或未定义符号的工程内候选位置。修改代码后需要验证或用户要看编译结果时使用；构建已通过且没有新改动时不要反复调用。比反复读 build_project 原始日志更省 token。',
      inputSchema: {
        type: 'object',
        properties: {
          run: { type: 'boolean', description: '是否执行构建，默认 true；false 表示只分析上次构建结果' },
          max_errors: { type: 'number', description: '返回的详细错误条数 1~15，默认 5' },
          context_lines: { type: 'number', description: '每条错误附带源码上下文行数 0~8，默认 3' },
        },
      },
      risk: 'medium',
      handler: async (a) => {
        const p = requireProject();
        const run = !(a && a.run === false);
        if (run) {
          if (!p.buildCommand) throw new Error(p.buildHint || '工程未配置构建命令：请用户在「工程」页填写构建命令后重试。');
          if (builder.isRunning()) {
            await builder.waitDone();
          } else {
            const s = builder.start(p, { command: p.buildCommand, kind: 'build' });
            if (!s.started) throw new Error(s.error || '构建启动失败');
            await builder.waitDone();
          }
          try { projectStore.refreshArtifacts(p.dir); } catch (_e) { /* ignore */ }
        }
        const st = builder.state();
        const last = st.lastResult;
        if (!last && !(st.log && st.log.length)) {
          return { ok: false, error: '没有可分析的构建结果：请运行 diagnose_build（run=true）或 build_project。' };
        }
        const lines = [...(st.log || []), ...((last && last.errorLines) || [])];
        const diag = builddiag.parseBuildLog(lines);
        const maxErr = clamp(a && a.max_errors, 1, 15, 5);
        const ctxN = clamp(a && a.context_lines, 0, 8, 3);
        const pAbs = path.resolve(p.dir);
        const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
        const toProjectRel = (file) => {
          if (!file) return '';
          try {
            const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(p.dir, file);
            if (norm(abs) === norm(pAbs) || norm(abs).startsWith(norm(pAbs) + path.sep)) return relPath(p.dir, abs);
          } catch (_e) { /* ignore */ }
          return String(file);
        };
        const readSnippet = (rel, lineNo) => {
          if (!rel || !lineNo) return undefined;
          try {
            const abs = resolveInside(p.dir, rel);
            const stt = fs.statSync(abs);
            if (!stt.isFile() || stt.size > 1024 * 1024) return undefined;
            const text = fs.readFileSync(abs, 'utf8');
            const arr = text.split(/\r?\n/);
            const from = Math.max(1, lineNo - ctxN);
            const to = Math.min(arr.length, lineNo + ctxN);
            const out = [];
            for (let i = from; i <= to; i++) out.push(`${i === lineNo ? '>' : ' '}${String(i).padStart(4)}| ${arr[i - 1].slice(0, 200)}`);
            return out;
          } catch (_e) { return undefined; }
        };
        const findSymbolCandidates = (sym) => {
          if (!sym) return [];
          const out = [];
          const files = projectFiles(p, { exts: ['.c', '.h', '.cpp', '.cc', '.hpp'], maxDepth: 6 });
          let scanned = 0;
          for (const f of files) {
            if (out.length >= 5 || scanned > 600) break;
            let stt;
            try { stt = fs.statSync(f); } catch (_e) { continue; }
            if (!stt.isFile() || stt.size > 512 * 1024) continue;
            scanned++;
            let text;
            try { text = fs.readFileSync(f, 'utf8'); } catch (_e) { continue; }
            if (!text.includes(sym)) continue;
            const arr = text.split(/\r?\n/);
            for (let i = 0; i < arr.length; i++) {
              if (!arr[i].includes(sym)) continue;
              const l = arr[i];
              if (/^\s*(\/\/|\*|\/\*)/.test(l)) continue;
              const isDef = new RegExp(`^[A-Za-z_][\\w\\s\\*]*\\b${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`).test(l.trim())
                || /\b(const|static)?\s*[A-Za-z_]\w*\s+.*\b/.test(l) && !/;\s*$/.test(l) && !/extern/.test(l);
              out.push({ file: relPath(p.dir, f), line: i + 1, text: l.trim().slice(0, 160), looks_like_definition: !!isDef });
              if (out.length >= 5) break;
            }
          }
          return out;
        };
        const findHeaderCandidates = (msg) => {
          const m = String(msg || '').match(/([A-Za-z0-9_./-]+\.h)\b/);
          if (!m) return [];
          const base = path.basename(m[1]);
          const hits = projectFiles(p, { maxDepth: 6 }).filter((f) => path.basename(f).toLowerCase() === base.toLowerCase()).slice(0, 3);
          return hits.map((f) => relPath(p.dir, f));
        };

        const top = [];
        const seenSym = new Set();
        for (const e of diag.errors.slice(0, maxErr)) {
          const item = { severity: e.severity, category: e.category, message: shortText(e.message, 240) };
          if (e.file) {
            const rel = toProjectRel(e.file);
            item.file = rel;
            if (e.line) item.line = e.line;
            if (e.col) item.col = e.col;
            const snippet = readSnippet(rel, e.line);
            if (snippet) item.source_context = snippet;
          }
          if (e.code) item.code = e.code;
          if (e.category === 'undefined-symbol') {
            const sym = e.symbol || (e.message.match(/[`'"]([A-Za-z_]\w*)[`'"]/) || [])[1];
            if (sym && !seenSym.has(sym)) {
              seenSym.add(sym);
              const cands = findSymbolCandidates(sym);
              if (cands.length) item.symbol_candidates = cands;
              item.hint = '确认该符号的源文件是否加入构建、宏开关是否一致、声明与定义签名是否一致，或是否缺链接库。';
            }
          } else if (e.category === 'missing-header') {
            const cands = findHeaderCandidates(e.message);
            if (cands.length) item.header_candidates = cands;
            item.hint = cands.length ? '工程内存在同名头文件：检查 include 路径。' : '工程内未找到该头文件：检查依赖/组件或头文件搜索路径。';
          } else if (e.category === 'linker-overflow') {
            item.hint = 'Flash/RAM 放不下：先用 analyze_memory 看段占用与 Top 符号，再裁剪库/缓冲区或调整链接脚本。';
            if (diag.regionOverflows.length) item.region_overflow = diag.regionOverflows.slice(0, 3);
          } else if (e.category === 'env') {
            item.hint = '环境/工具链问题：确认命令在 PATH 或使用完整路径；ESP-IDF 需先 export，Keil 需 UV4.exe 路径正确。';
          }
          top.push(item);
        }

        const ok = !!last && !!last.ok;
        // 首因聚类（P1-3）：同一次构建的多个 error 归并到同一根因；有编译数据库时给最小复现命令
        const comp = buildfacts.readCompileEntries(p, 3000);
        const clusters = builddiag.clusterDiagnostics(diag, comp.ok ? comp.entries : []);
        const wSamples = diag.warnings.slice(0, 3).map((w) => ({ file: toProjectRel(w.file || ''), line: w.line, message: shortText(w.message, 160), code: w.code || undefined }));
        const buildArts = ok ? (projectStore.refreshArtifacts(p.dir) || []) : [];
        const hasElf = buildArts.some((x) => ['elf', 'axf', 'out'].includes(String(x.ext || '').toLowerCase()));
        const next = [];
        if (!ok) {
          next.push('按 diagnostics 修复首个 error 后重新 diagnose_build');
          if (clusters.first_cause) next.push(`首因：${clusters.first_cause.kind} · ${clusters.first_cause.key}（${clusters.first_cause.advice}）`);
          if (clusters.minimal_repro) next.push('可用 minimal_repro.command 单独复现该文件（-fsyntax-only，不产出目标文件）');
          if (top.some((x) => x.category === 'linker-overflow')) next.push('若为 Flash/RAM 溢出，可调用 analyze_memory 看段占用');
        } else {
          next.push(hasElf
            ? '如需量化 Flash/RAM 占用，可调用 analyze_memory（工程有 ELF/AXF）'
            : '如需看内存占用，可调用 analyze_memory（已适配 Keil .m51/build.log/Intel HEX；无 ELF，不要调用 symbol_lookup / vector_table）');
          next.push('构建已通过；只有用户问题涉及风险/配置/链接脚本时才继续调用对应专用工具，不必全量扫描');
        }
        return {
          ok,
          exitCode: last ? last.exitCode : null,
          duration_ms: last ? last.durationMs : undefined,
          counts: { errors: last ? last.errors : diag.error_count, warnings: last ? last.warnings : diag.warning_count },
          categories: diag.categories,
          clusters: {
            first_cause: clusters.first_cause,
            groups: clusters.groups,
            minimal_repro: clusters.minimal_repro,
            summary: clusters.summary,
          },
          diagnostics: top,
          more_errors: Math.max(0, (last && last.errors ? last.errors : diag.errors.length) - top.length),
          warnings_summary: { count: diag.warning_count, by_code: diag.warningCodes, sample: wSamples },
          env_issues: diag.envIssues.slice(0, 3),
          artifacts: buildArts.slice(0, 6).map((x) => ({ path: x.path, size: x.size, ext: x.ext })),
          artifact_capabilities: { elf: hasElf, elf_tools_available: hasElf },
          next,
          note: ok ? '构建通过 ≠ 真机通过；烧录由人执行。' : '优先处理 diagnostics 第一条（首个 error）。',
        };
      },
    },

    /* ------------------------------ 内存账 ------------------------------ */
    {
      name: 'analyze_memory',
      description: '分析固件内存/体积：ELF/AXF/OUT 精确解析（Flash/RAM 百分比、段分布、Top 符号、printf/浮点/堆线索、增量对比），MAP 回退；Keil C51 工程也能自动解析 .m51 / build.log 的 Program Size 或 Intel HEX 负载（无 ELF 也可用）。何时用：用户问 Flash/RAM 占用、裁剪体积/缓冲区/栈/printf、或构建报空间不足时；普通代码改完并构建通过时不必每次调用。它不是源码搜索工具（查代码用 code_map/search_text/read_file）。',
      inputSchema: {
        type: 'object',
        properties: {
          artifact_path: { type: 'string', description: '可选：工程内 ELF/AXF/OUT/MAP/.m51/HEX 相对路径；省略时自动选择最佳（ELF > MAP > .m51 > build.log > HEX）' },
          top: { type: 'number', description: '返回占用最大的符号/段数 1~40，默认 12' },
          compare: { type: 'boolean', description: '是否与上次快照比较增量，默认 true' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const arts = projectStore.refreshArtifacts(p.dir) || [];
        let explicitTarget = '';
        if (a && a.artifact_path) explicitTarget = resolveInside(p.dir, a.artifact_path);
        // 查找 Keil C51 辅助产物（Listings/*.m51、build.log、*.build_log.htm）
        const findKeilAux = () => {
          const hits = { m51: '', log: '' };
          const pickNewer = (cur, abs) => {
            if (!cur) return abs;
            try { return fs.statSync(abs).mtimeMs > fs.statSync(cur).mtimeMs ? abs : cur; } catch (_e) { return cur; }
          };
          for (const d of [p.dir, path.join(p.dir, 'Listings'), path.join(p.dir, 'Objects')]) {
            let ents = [];
            try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_e) { continue; }
            for (const e of ents) {
              if (!e.isFile()) continue;
              const low = e.name.toLowerCase();
              const abs = path.join(d, e.name);
              if (/\.m51$/.test(low)) hits.m51 = pickNewer(hits.m51, abs);
              else if (low === 'build.log' || low.endsWith('.build_log.htm')) hits.log = pickNewer(hits.log, abs);
            }
          }
          if (!hits.m51 || !hits.log) {
            try {
              for (const f of projectFiles(p, { exts: ['.m51', '.log', '.htm'], maxDepth: 4 })) {
                const low = path.basename(f).toLowerCase();
                if (/\.m51$/.test(low) && !hits.m51) hits.m51 = f;
                else if ((low === 'build.log' || low.endsWith('.build_log.htm')) && !hits.log) hits.log = f;
              }
            } catch (_e) { /* ignore */ }
          }
          return hits;
        };
        let target = explicitTarget;
        if (!target) {
          const elfArt = arts.find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out');
          const mapArt = arts.find((x) => x.ext === 'map');
          const hexArt = arts.find((x) => x.ext === 'hex');
          if (elfArt) target = elfArt.absPath;
          else if (mapArt) target = mapArt.absPath;
          else {
            const aux = findKeilAux();
            if (aux.m51) target = aux.m51;
            else if (aux.log) target = aux.log;
            else if (hexArt) target = hexArt.absPath;
          }
        }
        if (!target || !fs.existsSync(target)) {
          return {
            ok: false, available: false,
            error: '当前工程没有可用于内存分析的产物（未找到 ELF/AXF/OUT/MAP/.m51/build.log/HEX）',
            artifacts: arts.slice(0, 8).map((x) => ({ path: x.path, ext: x.ext, size: x.size })),
            suggestion: '先调用 diagnose_build 构建；Keil C51 构建后会生成 Listings/*.m51 或 build.log，analyze_memory 会自动读取。无 ELF 时不要调用 symbol_lookup / vector_table。',
          };
        }
        const ext = path.extname(target).toLowerCase();
        const st = fs.statSync(target);
        const linker = readLinkerRegions(p);
        const regions = linker.regions || [];
        let caps = { flashKb: p.flashKb || null, ramKb: p.ramKb || null };
        let capsSource = (caps.flashKb || caps.ramKb) ? 'project-profile/linker' : '';
        if (!caps.flashKb) {
          const fr = regions.find((r) => /flash|rom/i.test(r.name)) || regions[0];
          if (fr) { caps.flashKb = fr.lengthKb; capsSource = capsSource || 'linker'; }
        }
        if (!caps.ramKb) {
          const rr = regions.find((r) => /ram|sram/i.test(r.name) && !/ccm|itcm|dtcm/i.test(r.name)) || regions.find((r) => /ram|sram/i.test(r.name));
          if (rr) { caps.ramKb = rr.lengthKb; capsSource = capsSource || 'linker'; }
        }
        const pctOf = (u, kb) => (kb ? Math.round((u / (kb * 1024)) * 1000) / 10 : null);
        const statusOf = (u, kb) => {
          if (!kb) return 'unknown';
          if (u > kb * 1024) return 'overflow';
          return (pctOf(u, kb) || 0) >= 90 ? 'tight' : 'ok';
        };
        const makeMem = (flashBytes, ramBytes, note) => ({
          flash: { used_bytes: flashBytes, used_kb: Math.round((flashBytes / 1024) * 100) / 100, capacity_kb: caps.flashKb, used_pct: pctOf(flashBytes, caps.flashKb), status: statusOf(flashBytes, caps.flashKb) },
          ram: { used_bytes: ramBytes, used_kb: Math.round((ramBytes / 1024) * 100) / 100, capacity_kb: caps.ramKb, used_pct: pctOf(ramBytes, caps.ramKb), status: statusOf(ramBytes, caps.ramKb) },
          note,
        });
        const out = {
          artifact: relPath(p.dir, target),
          format: ext.replace('.', ''),
          size: st.size,
          caps: { flash_kb: caps.flashKb, ram_kb: caps.ramKb, source: capsSource || 'unknown' },
          linker_regions: regions.map((r) => ({ name: r.name, origin: '0x' + r.origin.toString(16).toUpperCase(), length_kb: r.lengthKb })),
        };
        const topN = clamp(a && a.top, 1, 40, 12);
        let flashUsed = 0;
        let ramUsed = 0;
        let snapSymbols = {};
        if (ext === '.elf' || ext === '.axf' || ext === '.out') {
          const elf = elfLib.readElf(target);
          const mem = elfLib.computeMemory(elf, caps);
          flashUsed = mem.flash.used_bytes;
          ramUsed = mem.ram.used_bytes;
          out.elf = { bits: elf.bits, machine: elfLib.machineName(elf.machine), entry: hexAddr(elf.entry) };
          out.memory = mem;
          out.top_symbols = elfLib.topSymbols(elf, topN);
          const heur = elfLib.symbolSizeHeuristics(elf);
          if (heur.float_or_printf_bytes || heur.heap_symbols.length) out.heuristics = heur;
          for (const s of elf.symbols) {
            if (s.size > 0 && (s.type === 1 || s.type === 2)) snapSymbols[s.name] = s.size;
          }
        } else if (ext === '.map') {
          const text = fs.readFileSync(target, 'utf8');
          const secs = elfLib.parseMapFile(text);
          const flashSecs = secs.filter((s) => /^\.(text|rodata|data|isr_vector|init_array|ARM\.exidx|vectors)/i.test(s.name));
          const ramSecs = secs.filter((s) => /^\.(data|bss|noinit|heap|stack)/i.test(s.name));
          flashUsed = flashSecs.reduce((x, s) => x + s.size, 0);
          ramUsed = ramSecs.reduce((x, s) => x + s.size, 0);
          out.memory = {
            flash: { used_bytes: flashUsed, used_kb: Math.round(flashUsed / 1024 * 10) / 10, capacity_kb: caps.flashKb, used_pct: pctOf(flashUsed, caps.flashKb), status: statusOf(flashUsed, caps.flashKb) },
            ram: { used_bytes: ramUsed, used_kb: Math.round(ramUsed / 1024 * 10) / 10, capacity_kb: caps.ramKb, used_pct: pctOf(ramUsed, caps.ramKb), status: statusOf(ramUsed, caps.ramKb) },
            note: 'MAP 回退模式：段尺寸为近似统计；优先用 ELF 获取精确结果与符号排行。',
          };
        } else if (ext === '.m51') {
          const text = fs.readFileSync(target, 'utf8');
          const km = parseKeilM51(text);
          if (!km.codeBytes && !km.dataBytes && !km.xdataBytes) {
            return { ok: false, available: false, error: `无法从 ${out.artifact} 解析 Program Size 或段信息` };
          }
          flashUsed = km.codeBytes;
          ramUsed = km.dataBytes + km.xdataBytes;
          out.format = 'keil-m51';
          out.keil = {
            memory_model: km.model || undefined,
            ramsize: km.ramsize || undefined,
            program_size: km.program || { data: km.dataBytes, xdata: km.xdataBytes, code: km.codeBytes },
            data_bytes: km.dataBytes, xdata_bytes: km.xdataBytes, code_bytes: km.codeBytes, bit_bytes: km.bitBytes || 0,
            segment_count: km.segs.length,
          };
          out.memory = makeMem(flashUsed, ramUsed, 'Keil C51 模式（BL51 .m51）：Flash 为 code 段总字节；RAM 统计 data（含寄存器组与 idata）+ xdata，不含运行期堆栈峰值；xdata 若为片外扩展 RAM 需按实际硬件容量判断。');
          out.top_symbols = km.codeSegs.sort((x, y) => y.length - x.length).slice(0, topN).map((s) => ({
            name: keilSegLabel(s.name), size: s.length, type: 'CODE', addr: '0x' + s.base.toString(16).toUpperCase(),
          }));
          for (const s of out.top_symbols) snapSymbols[s.name] = s.size;
          out.note = 'Keil C51 无 ELF：已用 .m51 链接映射统计；可 read_file 查看完整符号表/段表。不要调用 symbol_lookup / vector_table（需要 ARM ELF）。';
        } else if (ext === '.log' || ext === '.htm') {
          const text = fs.readFileSync(target, 'utf8').replace(/<[^>]+>/g, ' ');
          const ps = parseKeilProgramSize(text);
          if (!ps) return { ok: false, available: false, error: `无法从 ${out.artifact} 解析 Program Size（可能不是 Keil 构建日志）` };
          flashUsed = Math.floor(ps.code);
          ramUsed = Math.floor(ps.data) + Math.floor(ps.xdata);
          out.format = 'keil-program-size';
          out.keil = { program_size: { data: ps.data, xdata: ps.xdata, code: ps.code }, data_bytes: Math.floor(ps.data), xdata_bytes: Math.floor(ps.xdata), code_bytes: Math.floor(ps.code) };
          out.memory = makeMem(flashUsed, ramUsed, 'Keil 构建日志 Program Size：仅有总量，无段/符号明细；若工程有 Listings/*.m51，可传 artifact_path 指定 .m51 获得 Top 段/函数。');
        } else if (ext === '.hex') {
          const hexInfo = parseIntelHexText(fs.readFileSync(target, 'utf8'));
          if (!hexInfo.bytes) return { ok: false, available: false, error: `无法从 ${out.artifact} 解析 Intel HEX 数据记录` };
          flashUsed = hexInfo.bytes;
          out.format = 'intel-hex';
          out.hex = {
            payload_bytes: hexInfo.bytes, records: hexInfo.records, bad_lines: hexInfo.bad,
            address_range: hexInfo.start != null ? '0x' + hexInfo.start.toString(16).toUpperCase() + '~0x' + hexInfo.end.toString(16).toUpperCase() : undefined,
          };
          out.memory = {
            flash: { used_bytes: flashUsed, used_kb: Math.round((flashUsed / 1024) * 100) / 100, capacity_kb: caps.flashKb, used_pct: pctOf(flashUsed, caps.flashKb), status: statusOf(flashUsed, caps.flashKb) },
            ram: { used_bytes: null, used_kb: null, capacity_kb: caps.ramKb, used_pct: null, status: 'unknown' },
            note: '仅找到 Intel HEX：已统计烧录负载字节（不等同于全部 Flash 占用）；缺少 .m51/ELF/MAP，无法统计 RAM 与 Top 符号。Keil C51 构建后通常有 Listings/*.m51 或 build.log。',
          };
          out.note = '当前只有 HEX 产物：不要调用 symbol_lookup / vector_table（需要 ELF）。';
        } else {
          return { ok: false, available: false, error: `analyze_memory 暂不支持 ${ext} 产物: ${out.artifact}`, suggestion: '可用 ELF/AXF/OUT、MAP、Keil .m51、build.log 或 Intel HEX。' };
        }

        // 与上次快照比较（按工程目录隔离）
        if ((!a || a.compare !== false) && getUserDataPath) {
          try {
            const snapFile = path.join(getUserDataPath(), 'mem-snapshots.json');
            let snaps = {};
            try { snaps = JSON.parse(fs.readFileSync(snapFile, 'utf8')) || {}; } catch (_e) { snaps = {}; }
            const key = p.dir;
            const prev = snaps[key];
            const stamp = `${st.size}:${Math.round(st.mtimeMs)}`;
            if (prev && prev.stamp !== stamp && typeof prev.flash_bytes === 'number') {
              const symDeltas = [];
              const names = new Set([...Object.keys(prev.symbols || {}), ...Object.keys(snapSymbols)]);
              for (const n of names) {
                const d = (snapSymbols[n] || 0) - ((prev.symbols || {})[n] || 0);
                if (d !== 0) symDeltas.push({ name: n, delta_bytes: d, now: snapSymbols[n] || 0 });
              }
              symDeltas.sort((x, y) => Math.abs(y.delta_bytes) - Math.abs(x.delta_bytes));
              out.compare = {
                previous_at: prev.ts,
                flash_delta_bytes: flashUsed - prev.flash_bytes,
                ram_delta_bytes: ramUsed - prev.ram_bytes,
                top_symbol_changes: symDeltas.slice(0, 6),
              };
            } else {
              out.compare = { first_snapshot: true, note: '已记录本次快照，下次构建后可对比增量。' };
            }
            const topSnap = Object.entries(snapSymbols).sort((x, y) => y[1] - x[1]).slice(0, 80);
            snaps[key] = { ts: Date.now(), stamp, flash_bytes: flashUsed, ram_bytes: ramUsed, symbols: Object.fromEntries(topSnap) };
            const keys = Object.keys(snaps);
            if (keys.length > 30) for (const k of keys.slice(0, keys.length - 30)) delete snaps[k];
            fs.mkdirSync(path.dirname(snapFile), { recursive: true });
            fs.writeFileSync(snapFile, JSON.stringify(snaps), 'utf8');
          } catch (_e) { /* 快照失败不影响主结果 */ }
        }
        out.caveats = [
          'RAM 为静态段统计（.data/.bss 或 C51 data/xdata），不含运行期栈/堆峰值；栈高水位需运行时测量（填充水位或 RTOS 高水位 API）。',
          'Flash 为代码/只读段或 HEX 负载统计，不含选项字节/配置区；Hex 负载字节可能小于芯片 Flash 实际占用。',
        ];
        return out;
      },
    },

    /* ------------------------------ 符号 / 地址 / 反汇编 ------------------------------ */
    {
      name: 'symbol_lookup',
      description: '查询 ELF/AXF 符号表（按名称/正则/大小或按地址定位函数变量），把地址解析为源码文件:行（addr2line），可选反汇编。需要工程有 ELF/AXF/OUT 产物；Keil C51 只有 .hex/.m51 时不要调用（该工具会自动隐藏），改读 Listings/*.m51 或源码。仅在需要地址↔符号/源码定位、反汇编、确认某函数实际占用时使用。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '符号名子串（非正则）或正则' },
          address: { type: 'string', description: '一个或两个地址（如 0x08001234），解析所属符号与源码行' },
          regex: { type: 'boolean', description: 'query 是否按正则匹配，默认 false' },
          elf_path: { type: 'string', description: '工程内 ELF/AXF 相对路径，省略取最新产物' },
          limit: { type: 'number', description: '最多返回符号数 1~60，默认 20' },
          disassemble_lines: { type: 'number', description: '反汇编行数 0~200，默认 0（前 40 行）' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        let elfPath = '';
        if (a && a.elf_path) elfPath = resolveInside(p.dir, a.elf_path);
        else elfPath = latestElf(p);
        if (!elfPath || !fs.existsSync(elfPath)) {
          const arts = projectStore.refreshArtifacts(p.dir) || [];
          return {
            ok: false, available: false,
            error: '当前工程没有 ELF/AXF/OUT 产物（例如 Keil C51 通常只生成 .hex / .m51），无法查询符号表或反汇编。',
            artifacts: arts.slice(0, 8).map((x) => ({ path: x.path, ext: x.ext, size: x.size })),
            suggestion: 'Keil C51：用 read_file 查看 Listings/*.m51 的段/符号表，或源码 + code_map/search_text；要看 Flash/RAM 占用用 analyze_memory（已支持 .m51/build.log/HEX）。向量表工具仅支持 ARM ELF。',
          };
        }
        const elf = elfLib.readElf(elfPath);
        const out = {
          elf: relPath(p.dir, elfPath),
          format: `ELF${elf.bits} ${elfLib.machineName(elf.machine)}`,
          entry: hexAddr(elf.entry),
        };
        const disasmLines = clamp(a && a.disassemble_lines, 0, 200, 0);
        if (a && a.address) {
          const raw = Array.isArray(a.address) ? a.address.join(' ') : String(a.address);
          const hexes = raw.match(/0x[0-9a-fA-F]+/g) || (raw.match(/\b\d+\b/g) || []).map((n) => '0x' + Number(n).toString(16));
          const addrs = hexes.slice(0, 4).map((h) => parseInt(h, 16)).filter((n) => Number.isFinite(n));
          if (!addrs.length) throw new Error('address 参数格式不正确（示例：0x08001234）');
          const items = addrs.map((ad) => ({ address: hexAddr(ad), symbol: elfLib.findSymbolByAddress(elf, ad) }));
          if (!a || a.source !== false) {
            const az = elfLib.addr2line(p, elfPath, addrs);
            if (az.ok) {
              az.items.forEach((it, i) => {
                if (items[i]) { if (it.function) items[i].function = it.function; if (it.source) items[i].source = it.source; }
              });
            } else if (az.error) out.source_lookup_note = az.error;
          }
          out.addresses = items;
          if (disasmLines > 0) {
            const start = (items[0].symbol && items[0].symbol.base) ? parseInt(items[0].symbol.base, 16) : addrs[0];
            out.disassembly = elfLib.disassemble(p, elfPath, { start, stop: start + Math.max(64, disasmLines * 4), lines: disasmLines });
          }
          return out;
        }
        const limit = clamp(a && a.limit, 1, 60, 20);
        if (!a || !a.query) {
          out.symbols = elfLib.topSymbols(elf, limit);
          out.note = '未提供 query/address，返回占用最大的符号（等同 analyze_memory 的 Top 符号）。';
          return out;
        }
        const q = String(a.query);
        let re = null;
        if (a.regex) {
          try { re = new RegExp(q, 'i'); } catch (e) { throw new Error('无效正则: ' + e.message); }
        }
        const ql = q.toLowerCase();
        const matched = elf.symbols.filter((s) => {
          if (!s.name || (s.type !== 0 && s.type !== 1 && s.type !== 2)) return false;
          return re ? re.test(s.name) : s.name.toLowerCase().includes(ql);
        }).sort((x, y) => y.size - x.size || x.name.localeCompare(y.name));
        out.total_matched = matched.length;
        out.symbols = matched.slice(0, limit).map((s) => ({ name: s.name, addr: hexAddr(s.addr), size: s.size, type: elfLib.symTypeName(s.type) }));
        if (disasmLines > 0 && matched.length) {
          const sym = matched[0].name;
          out.disassembly = elfLib.disassemble(p, elfPath, { symbol: sym, lines: disasmLines });
          out.disassembly_symbol = sym;
        }
        if (!matched.length) out.note = '未匹配到符号：确认函数未被优化内联/裁剪（-ffunction-sections --gc-sections），或换关键字。';
        return out;
      },
    },

    /* ------------------------------ 故障解码 ------------------------------ */
    {
      name: 'diagnose_fault',
      description: '解码 ARM Cortex-M 硬件异常：输入 CFSR/HFSR/DFSR/MMFAR/BFAR/PC/LR 等寄存器值（对象或含 CFSR=0x... 的日志文本，省略时尝试从最近串口日志提取），输出置位标志含义、最可能原因与排查清单，并用 ELF 把 PC/LR 映射到源码行。',
      inputSchema: {
        type: 'object',
        properties: {
          registers: { type: 'object', description: '寄存器对象，如 {"cfsr":"0x00008200","hfsr":"0x40000000","bfar":"0x20000000","pc":"0x08001234","lr":"0x08004567"}' },
          text: { type: 'string', description: '含故障寄存器的日志/串口文本（自动提取 KEY=值）' },
          elf_path: { type: 'string', description: '可选：ELF 路径，默认取最新产物' },
          use_serial_recent: { type: 'boolean', description: '未提供 registers/text 时是否从最近串口日志提取，默认 true' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        let regs = {};
        let source = '';
        if (a && a.text) {
          Object.assign(regs, faultLib.extractFaultRegisters(a.text));
          source = 'text';
        }
        if (!Object.keys(regs).length && (!a || a.use_serial_recent !== false)) {
          try {
            const r = serial.recent(300);
            const txt = (r.lines || []).map((l) => l.text).join('\n');
            const ex = faultLib.extractFaultRegisters(txt);
            if (Object.keys(ex).length) { regs = ex; source = 'serial_recent'; }
          } catch (_e) { /* ignore */ }
        }
        if (a && a.registers && typeof a.registers === 'object') {
          for (const [k, v] of Object.entries(a.registers)) {
            const val = parseMaybeInt(v);
            if (val !== undefined) regs[String(k).toLowerCase()] = val;
          }
          if (!source) source = 'registers';
        }
        if (!Object.keys(regs).length) {
          return {
            ok: false,
            error: '没有可解码的故障寄存器值',
            hint: '传 registers（如 {"cfsr":"0x00008200","bfar":"0x20000000","pc":"0x08001234"}）或含 CFSR=0x... 的日志 text；也可先打开串口让工具自动从最近日志提取。',
          };
        }
        const decoded = faultLib.decodeFault(regs);
        out_map: {
          const pc = regs.pc, lr = regs.lr;
          if (pc === undefined && lr === undefined) break out_map;
          const elfPath = (a && a.elf_path) ? resolveInside(p.dir, a.elf_path) : latestElf(p);
          if (!elfPath || !fs.existsSync(elfPath)) { decoded.elf_note = '工程没有 ELF 产物，未做地址→源码映射（构建后可重试）。'; break out_map; }
          try {
            const elf = elfLib.readElf(elfPath);
            const mapOne = (val) => {
              if (val === undefined) return undefined;
              const sym = elfLib.findSymbolByAddress(elf, val);
              return { address: hexAddr(val), symbol: sym };
            };
            const mapped = { pc: mapOne(pc), lr: mapOne(lr) };
            const addrs = [pc, lr].filter((v) => v !== undefined);
            if (addrs.length) {
              const az = elfLib.addr2line(p, elfPath, addrs);
              if (az.ok) {
                let ai = 0;
                for (const key of ['pc', 'lr']) {
                  if (regs[key] === undefined) continue;
                  const it = az.items[ai++];
                  if (it && mapped[key]) {
                    if (it.function) mapped[key].function = it.function;
                    if (it.source) mapped[key].source = it.source;
                  }
                }
              }
            }
            decoded.mapped = mapped;
          } catch (e) {
            decoded.elf_note = 'ELF 映射失败: ' + shortText(e && e.message ? e.message : e, 160);
          }
        }
        decoded.input_source = source;
        if (decoded.fault_addresses && (decoded.fault_addresses.bfar || decoded.fault_addresses.mmfar)) {
          try {
            const elfPath = latestElf(p);
            if (elfPath && fs.existsSync(elfPath)) {
              const elf = elfLib.readElf(elfPath);
              const fa = decoded.fault_addresses;
              decoded.fault_address_symbols = {
                bfar: fa.bfar ? elfLib.findSymbolByAddress(elf, parseInt(fa.bfar, 16)) : undefined,
                mmfar: fa.mmfar ? elfLib.findSymbolByAddress(elf, parseInt(fa.mmfar, 16)) : undefined,
              };
            }
          } catch (_e) { /* ignore */ }
        }
        return decoded;
      },
    },

    /* ------------------------------ 静态检查 ------------------------------ */
    {
      name: 'static_check',
      description: '嵌入式风险静态扫描（确定性规则、不花模型 token）：ISR 中的阻塞延时/打印/动态内存/死循环、不安全库函数（strcpy/sprintf 等）、函数内大局部数组（栈溢出风险）。默认跳过厂商目录，返回 文件:行、代码片段与修复建议。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '限定子目录（相对工程根），默认全工程' },
          rules: { type: 'array', items: { type: 'string' }, description: '限定规则：isr-block, isr-print, isr-alloc, isr-loop, unsafe-libc, large-stack, dynamic-alloc' },
          max_findings: { type: 'number', description: '最多返回条数 1~200，默认 40' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const explicitPath = !!(a && a.path);
        const base = resolveInside(p.dir, (a && a.path) || '.');
        const all = walk(base, {
          maxDepth: 8, skipDirs: SKIP_DIRS,
          fileTest: (name) => /\.(c|h|cc|cpp|cxx|hpp|hh|s|S)$/.test(name),
        });
        let vendorSkipped = 0;
        const files = [];
        for (const f of all) {
          if (files.length >= 900) break;
          const rel = relPath(p.dir, f);
          if (!explicitPath && VENDOR_DIR_RE.test(rel)) { vendorSkipped++; continue; }
          files.push({ absPath: f, relPath: rel });
        }
        const res = staticcheck.scanProject(files, { rules: a && a.rules, max_findings: a && a.max_findings });
        return { ...res, base: relPath(p.dir, base), vendor_files_skipped: vendorSkipped, available_rules: Object.keys(staticcheck.RULES) };
      },
    },

    /* ------------------------------ 配置审查 ------------------------------ */
    {
      name: 'config_audit',
      description: '审查工程配置并给出可执行建议（确定性检查）：FreeRTOSConfig.h（堆占 RAM、栈溢出检测/钩子、configASSERT、最小栈、tick）、ESP-IDF sdkconfig（主任务栈、栈溢出检测、FREERTOS_HZ、优化等级）、Zephyr prj.conf（主栈/工作队列栈、ASSERT、栈保护）、链接脚本 _Min_Heap_Size/_Min_Stack_Size、platformio.ini。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '限定子目录（相对工程根），默认全工程' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const r = configaudit.auditProjectConfigs(p.dir, p, { path: a && a.path });
        return { ...r, hint: '按 findings 的 severity（high→medium→low）逐项处理；修改配置后重新构建并复测。' };
      },
    },

    /* ------------------------------ 外设参数计算 ------------------------------ */
    {
      name: 'peripheral_calc',
      description: '嵌入式外设参数确定性计算：kind=uart 计算 USARTDIV/BRR/实际波特率与误差；kind=can 搜索最佳 prescaler/TSEG1/TSEG2 与采样点；kind=timer 搜索 PSC/ARR 得到目标频率/周期并给误差。结果用于核对 register_lookup 查到的寄存器位域，避免手算错误。',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['uart', 'can', 'timer'], description: '计算类型' },
          clock_hz: { type: 'number', description: '外设时钟频率 Hz（如 UART 84MHz、CAN 42MHz、TIM 84MHz）' },
          baud: { type: 'number', description: 'uart：目标波特率' },
          oversampling: { type: 'number', description: 'uart：过采样 16（默认）或 8' },
          bitrate: { type: 'number', description: 'can：目标波特率（如 500000）' },
          sample_point: { type: 'number', description: 'can：目标采样点 0.5~0.95，默认 0.875' },
          max_tq: { type: 'number', description: 'can：最大 TQ 数，默认 25（CAN FD 可放宽）' },
          target_hz: { type: 'number', description: 'timer：目标更新频率 Hz' },
          period_us: { type: 'number', description: 'timer：目标周期微秒（与 target_hz 二选一）' },
          max_arr: { type: 'number', description: 'timer：ARR 上限，默认 65535（32 位定时器传 4294967295）' },
        },
        required: ['kind', 'clock_hz'],
      },
      risk: 'low',
      handler: async (a) => {
        const r = calc.peripheralCalc(a || {});
        return { ...r, hint: '把结果（如 BRR/TSEG1/TSEG2/PSC/ARR）填进寄存器前，先用 register_lookup 核对该寄存器位域；实际总线时钟分频请从 RCC/时钟树确认。' };
      },
    },
  ];

  /* ------------------------------ 按外设/寄存器名读取真实寄存器（烧录后验证） ------------------------------ */
  const regLookupDef = defs.find((d) => d.name === 'register_lookup');
  const extractBits = (v, offset, width) => {
    const w = Number(width) || 1;
    if (w >= 32) return (v >>> 0);
    const mask = (1 << w) - 1;
    return ((v >>> (Number(offset) || 0)) & mask) >>> 0;
  };
  defs.push({
    name: 'register_read',
    description: '按外设/寄存器名读取目标真实寄存器值（只读）：先用 SVD/CMSIS 头解析基址+偏移+位域，再通过 OpenOCD 探针会话读当前值，返回 hex/dec、位域解码（含枚举名）与可选多次采样（检测位翻转/变化）。用于烧录后验证寄存器/GPIO 是否真的按预期变化（如读 GPIOC.ODR 的 LED 位、TIMx.CNT 递增），避免只看“烧录成功”。未连接探针时默认自动连接（可用 auto_connect:false 禁止）。',
    inputSchema: {
      type: 'object',
      properties: {
        peripheral: { type: 'string', description: '外设名，如 GPIOC / GPIOA / TIM2 / RCC' },
        register: { type: 'string', description: '寄存器名，如 ODR / IDR / CNT / MODER' },
        field: { type: 'string', description: '可选：只重点展示某个位域（仍返回全部位域）' },
        samples: { type: 'number', description: '采样次数 1~8，默认 1；连续两次以上可判断值是否变化' },
        interval_ms: { type: 'number', description: '采样间隔毫秒 0~1000，默认 0（不改值，仅读）' },
        svd_path: { type: 'string', description: '可选：工程内 .svd 相对路径' },
        header_path: { type: 'string', description: '可选：工程内 CMSIS 头文件相对路径' },
        interface: { type: 'string', description: '自动连接时的 OpenOCD interface：stlink/cmsis-dap/jlink，默认 stlink' },
        target: { type: 'string', description: '自动连接时的 OpenOCD target 脚本；省略按工程 MCU 自动映射' },
        openocd_cfg: { type: 'string', description: '工程内 openocd 配置相对路径' },
        speed: { type: 'number', description: 'SWD/JTAG 速率 kHz，默认 1000' },
        auto_connect: { type: 'boolean', description: '探针未连接时是否自动连接，默认 true' },
      },
      required: ['peripheral', 'register'],
    },
    risk: 'low',
    handler: async (a) => {
      const p = requireProject();
      const args = a || {};
      if (!args.peripheral || !args.register) return { ok: false, error: '需要同时提供 peripheral 与 register（例如 GPIOC / ODR）' };
      const def = await regLookupDef.handler({ peripheral: args.peripheral, register: args.register, svd_path: args.svd_path, header_path: args.header_path });
      if (!def || !def.found) return def || { ok: false, error: '寄存器定义查找失败' };
      if (!def.register || !def.register.address) return { ok: false, error: `需要指定具体寄存器名（如 ${def.peripheral ? def.peripheral.name : 'GPIOC'}.ODR）`, available_sample: def.available_sample || (def.registers || []).slice(0, 20).map((x) => x.name) };
      const addr = parseInt(String(def.register.address), 16);
      if (!Number.isFinite(addr)) return { ok: false, error: `寄存器地址无法解析: ${def.register.address}` };
      const width = [8, 16, 32].includes(Number(def.register.size)) ? Number(def.register.size) : 32;
      const samples = clamp(Number(args.samples) || 1, 1, 8, 1);
      const interval = clamp(Number(args.interval_ms) || 0, 0, 1000, 0);
      if (!probe || typeof probe.readMem !== 'function') return { ok: false, error: '探针模块不可用（未初始化）' };
      let connected = false;
      try { const st = probe.status(); connected = !!(st && st.ready); } catch (_e) { connected = false; }
      if (!connected) {
        if (args.auto_connect === false) return { ok: false, error: '探针未连接：请先 target_connect 再读取寄存器', hint: '或移除 auto_connect:false 让本工具自动连接。' };
        const r = await probe.start({ interface: args.interface, target: args.target, openocd_cfg: args.openocd_cfg, speed: args.speed });
        if (!r || !r.ok) return { ok: false, error: `探针连接失败，无法读取 ${def.peripheral.name}.${def.register.name}：${(r && r.error) || 'unknown'}`, hint: (r && r.hint) || '确认探针/目标供电与接线，可先 probe_list / target_info / firmware_doctor。' };
      }
      const rawVals = [];
      try {
        for (let i = 0; i < samples; i++) {
          if (i > 0 && interval > 0) await new Promise((r) => setTimeout(r, interval));
          const arr = await probe.readMem(addr, width, 1);
          const v = arr && arr.length ? (width === 8 ? arr[0] & 0xff : width === 16 ? arr[0] & 0xffff : arr[0] >>> 0) : 0;
          rawVals.push(v >>> 0);
        }
      } catch (e) {
        return { ok: false, error: `读取寄存器失败：${String(e && e.message ? e.message : e)}`, register: `${def.peripheral.name}.${def.register.name}`, address: def.register.address };
      }
      const last = rawVals[rawVals.length - 1] >>> 0;
      const fm = (v) => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(width / 4, '0');
      const fields = (def.fields || def.register.fields || []).map((f) => {
        const val = extractBits(last, f.bitOffset, f.bitWidth);
        let enumName = '';
        if (Array.isArray(f.enumeratedValues)) {
          const hit = f.enumeratedValues.find((e) => String(e.value) === String(val) || Number(e.value) === val);
          if (hit) enumName = hit.name + (hit.description ? ' — ' + hit.description : '');
        }
        return { name: f.name, bitRange: f.bitRange, bitOffset: f.bitOffset, bitWidth: f.bitWidth, value: val, hex: '0x' + val.toString(16).toUpperCase(), ...(enumName ? { enum: enumName } : {}), description: f.description || '' };
      });
      const focus = args.field ? fields.filter((f) => f.name.toLowerCase() === String(args.field).toLowerCase()) : [];
      const uniq = Array.from(new Set(rawVals.map((v) => fm(v))));
      return {
        ok: true,
        peripheral: def.peripheral,
        register: { name: def.register.name, address: def.register.address, offset_hex: def.register.offset_hex, width, description: def.register.description || '' },
        source: def.source || def.svd_source || def.header_source || '',
        value: { raw: last, hex: fm(last), dec: last },
        samples: rawVals.map((v) => ({ hex: fm(v), dec: v })),
        changed: uniq.length > 1,
        unique_values: uniq,
        field_debug: focus,
        fields: fields.slice(0, 48),
        field_count: fields.length,
        note: '只读读取，未写入目标。运行中读取可能受时钟/低功耗/总线影响；验证 LED 闪烁可对 GPIOC.ODR 连续采样，看对应 bit 是否在 0/1 间变化。',
        ...(fields.length > 48 ? { fields_truncated: true } : {}),
      };
    },
  });

  return defs;
}

module.exports = { createEmbeddedTools };
