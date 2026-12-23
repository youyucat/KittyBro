/* 深度嵌入式分析工具：vector_table / linker_audit / stack_usage。
 * 纯离线确定性分析（ELF 字节读取、链接脚本求值、.su 栈使用解析），不依赖在线服务，不花模型 token。 */
const fs = require('fs');
const path = require('path');
const { walk, readText } = require('./project.cjs');
const chips = require('./chips.cjs');
const elfLib = require('./elf.cjs');
const { evalIntExpr, parseSizeBytes } = require('./numexpr.cjs');
const boardconfig = require('./boardconfig.cjs');

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.idea', '.vs', 'dist', 'out', 'obj', '__pycache__', '.venv', 'venv', 'third_party', '.workbuddy', '.embedagent', '.agents', '.claude', '.trae', '.cursor', '.cache', '.screenshots', '.assets', '.codex_tmp_csv_analysis']);

function hex32(n) { return '0x' + (Number(n) >>> 0).toString(16).toUpperCase().padStart(8, '0'); }
function relOf(base, abs) { return path.relative(base, abs).replace(/\\/g, '/'); }
function clampInt(v, lo, hi, dflt) { const n = Number(v); if (!Number.isFinite(n)) return dflt; return Math.min(Math.max(Math.round(n), lo), hi); }
function nextPow2(n) { let p = 1; while (p < n) p *= 2; return p; }

function createDeepTools(deps) {
  const { getProject, projectStore } = deps;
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
    if (norm(abs) !== norm(base) && !norm(abs).startsWith(norm(base) + path.sep)) throw new Error(`路径超出当前工程目录：${raw}`);
    return abs;
  }
  function artifactsOf(p) { try { return projectStore.refreshArtifacts(p.dir) || []; } catch (_e) { return []; } }
  function linkerFilesOf(p) {
    return walk(p.dir, { maxDepth: 4, skipDirs: SKIP_DIRS, fileTest: (n) => /\.(ld|lds)$/i.test(n) }).slice(0, 6);
  }
  function linkerRegionsOf(p) {
    for (const f of linkerFilesOf(p)) {
      try {
        const txt = readText(f, 200000);
        const regs = elfLib.parseLinkerRegions(txt);
        if (regs.length) return { file: relOf(p.dir, f), regions: regs, text: txt };
      } catch (_e) { /* ignore */ }
    }
    return { file: '', regions: [], text: '' };
  }

  /* ------------------------------ 链接脚本求值辅助 ------------------------------ */
  function parseAssignments(text) {
    const assigns = {};
    const re = /\b([A-Za-z_]\w*)\s*=\s*([^;\n]+);/g;
    let m;
    while ((m = re.exec(text))) if (assigns[m[1]] === undefined) assigns[m[1]] = m[2].trim();
    return assigns;
  }
  function evalSymbolExpr(expr, regions, symbols) {
    let s = String(expr || '');
    const regByName = {};
    for (const r of regions) regByName[String(r.name).toLowerCase()] = r;
    s = s.replace(/ORIGIN\s*\(\s*([A-Za-z_]\w*)\s*\)/gi, (_m, n) => {
      const r = regByName[String(n).toLowerCase()];
      return r && Number.isFinite(r.origin) ? String(r.origin) : 'NaN';
    });
    s = s.replace(/LENGTH\s*\(\s*([A-Za-z_]\w*)\s*\)/gi, (_m, n) => {
      const r = regByName[String(n).toLowerCase()];
      return r && Number.isFinite(r.length) ? String(r.length) : 'NaN';
    });
    const sym = { ...(symbols || {}) };
    s = s.replace(/[A-Za-z_]\w*/g, (id) => (sym[id] !== undefined ? String(sym[id]) : id));
    const v = evalIntExpr(s, null);
    return Number.isFinite(v) ? v : NaN;
  }
  function parseMemoryBlock(text) {
    const src = String(text || '');
    const regions = [];
    const re = /\b([A-Za-z_][\w]*)\s*(?:\(([^)]*)\))?\s*:\s*ORIGIN\s*=\s*([^,;\n]+?)\s*,\s*LENGTH\s*=\s*([^\n;}]+)/gi;
    let m;
    while ((m = re.exec(src))) {
      const name = m[1];
      const attrs = (m[2] || '').trim();
      const origin = parseSizeBytes(m[3]);
      const length = parseSizeBytes(m[4]);
      if (!Number.isFinite(origin) || !Number.isFinite(length) || length <= 0) continue;
      regions.push({ name, attrs, origin, length, origin_hex: '0x' + origin.toString(16).toUpperCase(), length_kb: Math.round((length / 1024) * 10) / 10 });
    }
    return regions;
  }

  const defs = [
    /* ------------------------------ 向量表审计 ------------------------------ */
    {
      name: 'vector_table',
      description: '解析 ARM Cortex-M ELF 的中断向量表（初始 SP、Reset/系统异常/IRQ Handler、Default_Handler、Thumb 位/对齐检查）。前提：工程有 ARM ELF/AXF 产物；Keil C51 等无 ELF 工程不要调用（会自动隐藏）。仅在启动异常/Bootloader 跳转/中断无法触发/Bring-up 排查时使用。',
      inputSchema: { type: 'object', properties: { elf_path: { type: 'string', description: '工程内 ELF/AXF 相对路径，省略取最新产物' } } },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        let elfPath = '';
        if (a && a.elf_path) elfPath = resolveInside(p.dir, a.elf_path);
        else { const art = artifactsOf(p).find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out'); elfPath = art ? art.absPath : ''; }
        if (!elfPath || !fs.existsSync(elfPath)) {
          return {
            ok: false, available: false,
            error: '当前工程没有 ELF/AXF 产物，vector_table 仅支持 ARM Cortex-M ELF。',
            suggestion: 'Keil C51 / 8-bit 工程不需要向量表工具；如需检查中断定义请用 read_file/search_text 或 code_map。',
          };
        }
        const elf = elfLib.readElf(elfPath);
        if (elf.machine !== 40) return { ok: false, error: `当前 ELF 架构为 ${elfLib.machineName(elf.machine)}，vector_table 仅支持 ARM Cortex-M（ARM ELF）。` };
        const VEC_SEC_RE = /isr_vector|\.vectors|vector_table|intvecs|interrupt_?vectors?/i;
        let sec = elf.sections.find((s) => VEC_SEC_RE.test(s.name) && s.type !== 8 && s.size >= 8);
        let tableAddr = sec ? sec.addr : 0;
        let tableSize = sec ? sec.size : 0;
        let tableOffset = sec ? sec.offset : 0;
        let source = sec ? `section ${sec.name}` : '';
        if (!sec) {
          // 兼容 Keil（__Vectors / __Vectors_Size / __Vectors_End 位于 ER_IROM1）与 TI CCS（interruptVectors / .intvecs）
          const hostOf = (addr) => elf.sections.find((s) => s.type !== 8 && s.size > 0 && addr >= s.addr && addr < s.addr + s.size);
          const syms = elf.symbols || [];
          const cands = syms.filter((s) => /^_?_?(pfn_?)?vectors?(_end|_size)?$|^interrupt_?vectors?$|^(__)?vector_?table(_end|_size)?$/i.test(String(s.name || '')));
          let pick = null;
          for (const c of cands) {
            if (/_end$|_size$/i.test(c.name)) continue;
            if (!Number.isFinite(c.addr) || c.addr < 0) continue;
            if (hostOf(c.addr)) { pick = c; break; }
          }
          if (pick) {
            const host = hostOf(pick.addr);
            if (host) {
              let sz = Number(pick.size) >= 8 ? Number(pick.size) : 0;
              if (!sz) {
                const sizeSym = syms.find((s) => /^(__Vectors_Size|_vectors_size|vector_table_size)$/i.test(String(s.name || '')));
                if (sizeSym && Number(sizeSym.addr) > 0) sz = Number(sizeSym.addr);
              }
              if (!sz) {
                const endSym = syms.find((s) => /^(__Vectors_End|_vectors_end|vector_table_end)$/i.test(String(s.name || '')));
                if (endSym && Number(endSym.addr) > pick.addr) sz = Number(endSym.addr) - pick.addr;
              }
              if (!sz) sz = Math.min(host.size - (pick.addr - host.addr), 1024);
              if (sz >= 8) {
                tableAddr = pick.addr;
                tableSize = sz;
                tableOffset = host.offset + Math.max(0, pick.addr - host.addr);
                sec = host;
                source = `symbol ${pick.name} (in ${host.name})`;
              }
            }
          }
        }
        if (!sec || !tableSize) {
          return { ok: false, error: '未找到向量表（.isr_vector/.vectors/.intvecs 段或 __Vectors/vector_table 符号）', hint: '确认 startup 文件定义了向量表段并链接进 ELF（例如 KEEP(*(.isr_vector))、TI .intvecs、Keil __Vectors），或检查是否被 --gc-sections 回收。' };
        }
        const buf = fs.readFileSync(elfPath);
        const bytes = Math.min(tableSize, 1024);
        const data = buf.slice(tableOffset, tableOffset + bytes);
        const entryCount = Math.floor(data.length / 4);
        const symbolNorm = new Map();
        for (const s of elf.symbols) {
          if (!s.addr || s.type === 3 || s.type === 4) continue;
          if (!symbolNorm.has(s.addr & ~1)) symbolNorm.set(s.addr & ~1, s.name);
        }
        const resolveAddr = (w) => {
          const base = (w & ~1) >>> 0;
          if (symbolNorm.has(base)) return symbolNorm.get(base);
          const f = elfLib.findSymbolByAddress(elf, base);
          return f ? f.name : '';
        };
        const SYS_NAMES = { 2: 'NMI', 3: 'HardFault', 4: 'MemManage', 5: 'BusFault', 6: 'UsageFault', 11: 'SVCall', 12: 'DebugMon', 14: 'PendSV', 15: 'SysTick' };
        const isDefault = (n) => /^(Default_Handler|_?unused_handler|Unused_Handler|default_handler)$/i.test(n || '');
        let initialSp = null;
        let reset = null;
        const systemExceptions = [];
        const irqGroups = new Map();
        let defaultCount = 0;
        let nullCount = 0;
        const nullIndices = [];
        for (let i = 0; i < entryCount; i++) {
          const raw = data.readUInt32LE(i * 4);
          if (i === 0) { initialSp = raw >>> 0; continue; }
          if (raw === 0) { nullCount++; if (nullIndices.length < 16) nullIndices.push(i); continue; }
          const name = resolveAddr(raw);
          const entry = { index: i, addr: hex32(raw), handler: name || null };
          if (i === 1) { reset = { ...entry, thumb_bit: !!(raw & 1) }; continue; }
          if (isDefault(name)) {
            defaultCount++;
            if (SYS_NAMES[i]) systemExceptions.push({ index: i, name: SYS_NAMES[i], handler: name, is_default: true });
            continue;
          }
          if (i < 16) {
            if (SYS_NAMES[i]) systemExceptions.push({ index: i, name: SYS_NAMES[i], handler: name, addr: entry.addr });
            continue;
          }
          const irq = i - 16;
          const key = name || `unknown@${entry.addr}`;
          const g = irqGroups.get(key) || { handler: key, count: 0, irqs: [] };
          g.count++;
          if (g.irqs.length < 8) g.irqs.push(irq);
          irqGroups.set(key, g);
        }
        // 未写入的 system exceptions 也补全为 null
        const sysMap = new Map(systemExceptions.map((x) => [x.index, x]));
        const fullSystem = Object.keys(SYS_NAMES).map(Number).sort((x, y) => x - y).map((idx) => sysMap.get(idx) || { index: idx, name: SYS_NAMES[idx], handler: null });

        const warnings = [];
        if (!reset) warnings.push({ severity: 'high', code: 'reset_missing', message: '向量表第 1 项（Reset）为 0 或未写入' });
        else if (!reset.thumb_bit) warnings.push({ severity: 'high', code: 'reset_not_thumb', message: `Reset 入口 ${reset.addr} 最低位为 0（Cortex-M 函数地址需 Thumb 位=1），跳转将触发 UsageFault/INVSTATE` });
        if (reset && !reset.handler) warnings.push({ severity: 'medium', code: 'reset_symbol_unknown', message: `Reset 入口 ${reset.addr} 未能映射到符号（可能被优化/裁剪）` });
        const linkRegs = linkerRegionsOf(p).regions;
        if (initialSp !== null && linkRegs.length) {
          const sp = initialSp >>> 0;
          const inRam = linkRegs.some((r) => sp >= r.origin && sp <= r.origin + r.length);
          if (!inRam) warnings.push({ severity: 'high', code: 'sp_outside_ram', message: `初始 SP=${hex32(sp)} 不在链接脚本任何 MEMORY 区域内（栈会立即出错）` });
          else {
            const ramReg = linkRegs.find((r) => /RAM|SRAM/i.test(r.name) && sp >= r.origin && sp <= r.origin + r.length);
            if (ramReg && sp !== ramReg.origin + ramReg.length) warnings.push({ severity: 'low', code: 'sp_not_ram_top', message: `初始 SP=${hex32(sp)} 不等于 RAM 区顶部 ${hex32(ramReg.origin + ramReg.length)}（确认是否故意预留）` });
          }
        }
        const sizeBytes = entryCount * 4;
        const align = Math.max(128, nextPow2(sizeBytes));
        if (tableAddr % align !== 0) warnings.push({ severity: 'medium', code: 'vector_alignment', message: `向量表地址 ${hex32(tableAddr)} 未按 ${align} 字节对齐（VTOR 要求表大小 2 的幂对齐，至少 128 字节）` });

        const irqHandlers = Array.from(irqGroups.values()).sort((x, y) => y.count - x.count).slice(0, 24);
        return {
          ok: true,
          elf: relOf(p.dir, elfPath),
          table: { source, addr: hex32(tableAddr), size_bytes: tableSize, parsed_bytes: data.length, entries: entryCount, alignment_needed: align, alignment_ok: tableAddr % align === 0 },
          initial_sp: initialSp !== null ? hex32(initialSp) : null,
          reset,
          system_exceptions: fullSystem,
          irq_handlers: irqHandlers,
          irq_handler_count: irqGroups.size,
          default_handler_count: defaultCount,
          null_entries: nullCount,
          null_indices_sample: nullIndices,
          warnings,
          hint: 'default_handler_count 较大通常表示未使用对应中断；若要确认某外设中断是否挂上，查 irq_handlers 的 irq 编号（异常 16+IRQn）并对照芯片手册 IRQn。',
        };
      },
    },

    /* ------------------------------ 链接脚本审计 ------------------------------ */
    {
      name: 'linker_audit',
      description: '审计链接脚本（.ld/.lds/.sct/.icf）：解析 MEMORY 区域、求值 _estack/_Min_Stack_Size 等符号；检查区域重叠/超出芯片容量、.data 缺少 AT>、向量表 KEEP、栈指针是否在 RAM、RAM+堆+栈是否超出等。前提：工程有链接脚本（无则不要调用；Keil C51 通常没有，改用 .m51 查看 RAMSIZE 等）。',
      inputSchema: { type: 'object', properties: {} },
      risk: 'low',
      handler: async () => {
        const p = requireProject();
        const files = linkerFilesOf(p);
        if (!files.length) return { ok: false, error: '工程内未找到 .ld/.lds 链接脚本', hint: '确认链接脚本路径（可能在 build/ 或 ld/ 子目录）；本工具会跳过 build/out 等目录。' };
        const f = files[0];
        const text = readText(f, 300000);
        const regions = parseMemoryBlock(text);
        const assigns = parseAssignments(text);
        // 多轮求值符号（支持引用其他符号）
        const symbols = {};
        for (let pass = 0; pass < 4; pass++) {
          for (const [k, expr] of Object.entries(assigns)) {
            if (symbols[k] !== undefined) continue;
            if (/^(ORIGIN|LENGTH)\s*\(/i.test(expr)) { /* 仍需区域 */ }
            const v = evalSymbolExpr(expr, regions, symbols);
            if (Number.isFinite(v)) symbols[k] = v;
          }
        }
        const findings = [];
        const add = (severity, key, issue, suggestion) => findings.push({ severity, key, issue, suggestion });
        const chip = chips.lookup(p.mcu);
        // 区域重叠
        const sorted = regions.slice().sort((a, b) => a.origin - b.origin);
        for (let i = 1; i < sorted.length; i++) {
          const prev = sorted[i - 1]; const cur = sorted[i];
          if (cur.origin < prev.origin + prev.length) {
            add('high', 'region_overlap', `区域 ${prev.name}(${hex32(prev.origin)}..${hex32(prev.origin + prev.length)}) 与 ${cur.name}(${hex32(cur.origin)}..) 地址重叠`,
              '核对 MEMORY 的 ORIGIN/LENGTH，避免两个区域共享地址（尤其 SRAM1/SRAM2/CCM 分块时）。');
          }
        }
        // 芯片容量对比
        if (chip) {
          const flashReg = regions.slice().sort((x, y) => y.length - x.length).find((r) => /FLASH|ROM|IROM|TEXT|CODE/i.test(r.name));
          const ramReg = regions.slice().sort((x, y) => y.length - x.length).find((r) => /RAM|SRAM/i.test(r.name));
          const maxFlash = Array.isArray(chip.flashKb) ? Math.max(...chip.flashKb) : Number(chip.flashKb);
          const maxRam = Array.isArray(chip.ramKb) ? Math.max(...chip.ramKb) : Number(chip.ramKb);
          if (flashReg && maxFlash && flashReg.length > maxFlash * 1024) add('medium', 'flash_region_exceeds_chip', `${flashReg.name} 长度 ${flashReg.length_kb}KB 超过芯片参考上限 ${maxFlash}KB`, '核对芯片型号后缀与链接脚本容量（以数据手册为准）。');
          if (ramReg && maxRam && ramReg.length > maxRam * 1024) add('medium', 'ram_region_exceeds_chip', `${ramReg.name} 长度 ${ramReg.length_kb}KB 超过芯片参考上限 ${maxRam}KB`, '核对 RAM 分块（SRAM1/2/CCM/DTCM）与链接脚本；不要把多块当成连续区。');
        }
        // _estack / __initial_sp
        const spVal = symbols._estack !== undefined ? symbols._estack : (symbols.__initial_sp !== undefined ? symbols.__initial_sp : symbols.__StackTop);
        if (spVal !== undefined) {
          const ramReg = regions.find((r) => spVal >= r.origin && spVal <= r.origin + r.length);
          if (!ramReg) add('high', 'sp_outside_regions', `_estack/__initial_sp=0x${spVal.toString(16).toUpperCase()} 不在任何 MEMORY 区域内`, '检查栈顶定义（常见：ORIGIN(RAM)+LENGTH(RAM)）与 RAM 区域定义。');
          else if (ramReg && spVal < ramReg.origin + ramReg.length && /RAM|SRAM/i.test(ramReg.name)) {
            add('low', 'sp_not_region_top', `栈顶 0x${spVal.toString(16).toUpperCase()} 位于 ${ramReg.name} 顶部之下（差值 ${ramReg.origin + ramReg.length - spVal} 字节）`, '确认是否刻意预留；否则建议设为 ORIGIN+LENGTH。');
          }
        } else {
          add('info', 'sp_symbol_missing', '脚本中未找到 _estack/__initial_sp/_estack 定义', '确认启动文件使用的栈顶符号与链接脚本一致。');
        }
        // .data 是否带 AT>（LMA 放 Flash）
        const dm = text.match(/\.data\s*(?:\([^)]*\))?\s*:\s*(?:[^{]*)\{([\s\S]*?)\}\s*([^\n}]*)/i);
        if (dm) {
          const tail = dm[2] || '';
          if (!/AT\s*>/i.test(tail) && !/AT\s*>\s*\w+/i.test(tail + dm[0].slice(-120))) {
            add('medium', 'data_missing_lma', '.data 段未看到 AT> 指定加载地址（LMA）', '典型写法：.data : { ... } >RAM AT> FLASH；缺失会导致 .data 初值未存进 Flash 或地址异常。');
          }
        }
        // 向量表 KEEP
        if (/\.isr_vector|\.vectors/i.test(text) && !/KEEP\s*\(\s*\*\(\s*\.(?:isr_vector|vectors)/i.test(text)) {
          add('low', 'vector_not_kept', '链接脚本包含向量表段但未看到 KEEP(*(.isr_vector))', '加 KEEP 防止 --gc-sections 回收向量表（否则进 HardFault）。');
        }
        if (!/\.isr_vector|\.vectors/i.test(text)) add('info', 'vector_section_absent', '链接脚本未显式放置 .isr_vector/.vectors 段', '若使用自定义向量段名请确认其被正确放置到 Flash 起始区域。');
        // 堆栈与 RAM 预算
        const minStack = symbols._Min_Stack_Size !== undefined ? symbols._Min_Stack_Size : symbols.__stack_size__;
        const minHeap = symbols._Min_Heap_Size !== undefined ? symbols._Min_Heap_Size : symbols.__heap_size__;
        const mainRam = regions.find((r) => /RAM|SRAM/i.test(r.name) && !/CCM|ITCM|DTCM/i.test(r.name)) || regions.find((r) => /RAM|SRAM/i.test(r.name));
        let budget = null;
        if (mainRam) {
          if (Number.isFinite(minStack) && minStack > mainRam.length / 2) add('medium', 'stack_large_ratio', `最小栈 ${Math.round(minStack / 1024 * 10) / 10}KB 超过 RAM 区一半（${mainRam.length_kb}KB）`, '核对最深调用链/中断嵌套；用 stack_usage 看单函数栈帧，必要时调小或增大 RAM 区。');
          if ((Number.isFinite(minStack) ? minStack : 0) + (Number.isFinite(minHeap) ? minHeap : 0) > mainRam.length) {
            add('high', 'heap_stack_exceed_ram', `最小堆+栈 (${Math.round(((minStack || 0) + (minHeap || 0)) / 1024 * 10) / 10}KB) 超过 RAM 区 ${mainRam.length_kb}KB`, '减小堆/栈或调整 RAM 区；核对 `.data+.bss` 占用（analyze_memory）。');
          }
          // 结合 ELF 静态 RAM
          const art = artifactsOf(p).find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out');
          if (art) {
            try {
              const elf = elfLib.readElf(art.absPath);
              const mem = elfLib.computeMemory(elf, { ramKb: Math.round(mainRam.length / 1024) });
              const staticRam = mem.ram.used_bytes;
              const total = staticRam + (minHeap || 0) + (minStack || 0);
              budget = { static_ram_bytes: staticRam, heap_bytes: Number.isFinite(minHeap) ? minHeap : null, stack_bytes: Number.isFinite(minStack) ? minStack : null, ram_region_bytes: mainRam.length, total_bytes: total, free_bytes: mainRam.length - total };
              if (total > mainRam.length) add('high', 'ram_budget_overflow', `静态 RAM(${Math.round(staticRam / 1024 * 10) / 10}KB)+堆(${Math.round((minHeap || 0) / 1024 * 10) / 10}KB)+栈(${Math.round((minStack || 0) / 1024 * 10) / 10}KB) 超出 ${mainRam.name} ${mainRam.length_kb}KB`,
                '用 analyze_memory 看 Top 符号与段分布，缩减缓冲区/堆或调整内存布局。');
            } catch (_e) { /* ignore */ }
          }
        }
        const order = { high: 0, medium: 1, low: 2, info: 3 };
        findings.sort((x, y) => order[x.severity] - order[y.severity]);
        const summary = { high: 0, medium: 0, low: 0, info: 0 };
        for (const x of findings) summary[x.severity]++;
        return {
          ok: true,
          file: relOf(p.dir, f),
          regions: regions.map((r) => ({ name: r.name, attrs: r.attrs, origin: r.origin_hex, length_kb: r.length_kb })),
          symbols: Object.fromEntries(['_estack', '__initial_sp', '_Min_Stack_Size', '_Min_Heap_Size'].filter((k) => symbols[k] !== undefined).map((k) => [k, { hex: hex32(symbols[k]), bytes: symbols[k] }])),
          ram_budget: budget,
          findings,
          summary,
          note: '静态审计基于链接脚本文本 + 最新 ELF；运行期栈峰值仍需实测（栈填充水位/RTOS 高水位）。',
        };
      },
    },

    /* ------------------------------ 栈使用分析 ------------------------------ */
    {
      name: 'stack_usage',
      description: '解析 GCC/arm-none-eabi-gcc -fstack-usage 产出的 .su 文件：统计函数静态栈帧、Top 栈消耗、dynamic/unbounded（VLA/alloca/递归）函数，并与 _Min_Stack_Size 对比。前提：工程存在 .su 文件（没有时才会返回开启 -fstack-usage 的指引）；无 .su 时不要指望它给出结果，也不要反复调用。',
      inputSchema: {
        type: 'object',
        properties: {
          top: { type: 'number', description: '返回栈帧最大的函数数 1~40，默认 15' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const topN = clampInt(a && a.top, 1, 40, 15);
        // .su 通常生成在 build/ 下，这里不能跳过 build/out
        const suFiles = walk(p.dir, {
          maxDepth: 7,
          skipDirs: new Set(['node_modules', '.git', '.svn', '.hg', 'third_party', '__pycache__', '.venv', 'venv', '.workbuddy', '.embedagent']),
          fileTest: (n) => /\.su$/i.test(n),
        }).filter((f) => !/CMakeFiles[\\/].*(CompilerId|CMakeTmp|CMakeScratch|CMakeDetermineCompiler)/i.test(f)).slice(0, 80);
        // 读取 _Min_Stack_Size
        let minStack = NaN;
        for (const lf of linkerFilesOf(p)) {
          const txt = readText(lf, 200000);
          const m = txt.match(/_Min_Stack_Size\s*=\s*([^;]+);/) || txt.match(/__stack_size__\s*=\s*([^;]+);/);
          if (m) { const v = parseSizeBytes(m[1]); if (Number.isFinite(v)) { minStack = v; break; } }
        }
        const flagInCmd = /-fstack-usage/.test(String(p.buildCommand || ''));
        if (!suFiles.length) {
          return {
            ok: true, su_files: 0, min_stack_bytes: Number.isFinite(minStack) ? minStack : null,
            flag_in_build_command: flagInCmd,
            hint: flagInCmd
              ? '构建命令已含 -fstack-usage，但未找到 .su 文件：确认构建实际执行且输出目录被允许扫描（本工具会扫描 build/Debug/Release）。'
              : '未找到 .su 文件：在编译参数加入 -fstack-usage（GCC/arm-none-eabi-gcc 每条编译命令）后重新构建；如需调用链图可同时加 -fcallgraph-info=su。',
          };
        }
        const funcs = [];
        const qualifiers = {};
        const unparsed = [];
        for (const f of suFiles) {
          const text = readText(f, 400000);
          for (const rawLine of text.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            const parts = line.split('\t');
            if (parts.length < 2) { if (unparsed.length < 5) unparsed.push(relOf(p.dir, f) + ': ' + line.slice(0, 80)); continue; }
            const loc = parts[0];
            const bytes = Number(parts[1]);
            const qualifier = (parts[2] || 'static').trim();
            if (!Number.isFinite(bytes)) continue;
            const lm = loc.match(/^(.*):(\d+):(\d+):(.*)$/) || loc.match(/^(.*):(\d+):(.*)$/);
            const filePath = lm ? lm[1] : loc;
            const lineNo = lm ? Number(lm[2]) : 0;
            const fn = lm ? (lm.length >= 5 ? lm[4] : lm[3]) : loc;
            funcs.push({ function: fn, bytes, qualifier, file: filePath, line: lineNo, su_file: relOf(p.dir, f) });
            qualifiers[qualifier] = (qualifiers[qualifier] || 0) + 1;
          }
        }
        const sorted = funcs.slice().sort((x, y) => y.bytes - x.bytes);
        const total = funcs.reduce((s, x) => s + x.bytes, 0);
        const maxFn = sorted[0] || null;
        const effStack = Number.isFinite(minStack) && minStack > 0 ? minStack : 1024;
        const risky = sorted.filter((x) => x.bytes >= Math.max(256, effStack * 0.5)).slice(0, 12).map((x) => ({
          ...x,
          reason: x.bytes > effStack ? `单函数栈帧 ${x.bytes}B 超过配置的最小栈 ${effStack}B` : `单函数栈帧占最小栈 ${Math.round((x.bytes / effStack) * 100)}%`,
          severity: x.bytes > effStack ? 'high' : 'medium',
        }));
        const dynamicFns = funcs.filter((x) => /dynamic|unbounded/i.test(x.qualifier)).slice(0, 15);
        return {
          ok: true,
          su_files: suFiles.map((f) => relOf(p.dir, f)),
          function_count: funcs.length,
          total_static_bytes: total,
          max_static: maxFn,
          qualifiers,
          min_stack_bytes: Number.isFinite(minStack) ? minStack : null,
          threshold_bytes: effStack,
          top_functions: sorted.slice(0, topN).map((x) => ({ function: x.function, bytes: x.bytes, qualifier: x.qualifier, file: x.file, line: x.line })),
          risky_functions: risky,
          dynamic_or_unbounded: dynamicFns,
          ...(unparsed.length ? { unparsed_sample: unparsed } : {}),
          caveats: [
            'total_static_bytes 是所有函数栈帧之和，不是同时占用；最坏调用链需结合调用图（-fcallgraph-info=su）或实测栈高水位。',
            'dynamic/unbounded 表示 VLA/alloca/递归等运行期不确定栈，需单独评估上限。',
          ],
          hint: risky.length ? '优先处理 risky_functions：减少大型局部数组（改 static/全局）、拆函数或增大任务栈/主栈并实测高水位。' : '未发现超过阈值一半的单函数栈帧；仍建议运行时用栈填充水位/RTOS 高水位实测调用链峰值。',
        };
      },
    },

    /* ------------------------------ 板级配置（CubeMX .ioc / Zephyr DTS） ------------------------------ */
    {
      name: 'board_config',
      description: '解析板级配置：STM32CubeMX .ioc、Zephyr Devicetree（.dts/.dtsi/.overlay）、TI SysConfig .syscfg，支持按引脚/标签/外设/节点查询；用于引脚冲突、外设初始化对照、DTS overlay 排查。前提：工程存在 .ioc / .dts / .syscfg 等文件（见 project_overview 的 key_files.board_config）；没有就不要调用。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '按引脚（PA5）、标签（LED）、信号/外设（USART1）、DTS 节点/label/compatible/属性值过滤；省略则返回概览' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const query = a && a.query ? String(a.query).trim() : '';
        const iocFiles = walk(p.dir, { maxDepth: 5, skipDirs: SKIP_DIRS, fileTest: (n) => /\.ioc$/i.test(n) }).slice(0, 2);
        const dtsFiles = walk(p.dir, { maxDepth: 6, skipDirs: new Set([...SKIP_DIRS, 'build']), fileTest: (n) => /\.(dts|dtsi|overlay)$/i.test(n) }).slice(0, 12);
        const syscfgFiles = walk(p.dir, { maxDepth: 4, skipDirs: new Set([...SKIP_DIRS, 'build']), fileTest: (n) => /\.syscfg$/i.test(n) }).slice(0, 2);
        if (!iocFiles.length && !dtsFiles.length && !syscfgFiles.length) {
          return { found: false, hint: '未找到 .ioc / .dts / .syscfg 板级配置文件；支持 STM32CubeMX .ioc、Zephyr Devicetree 与 TI SysConfig .syscfg。' };
        }
        const out = { found: true, ...(query ? { query } : {}) };
        if (iocFiles.length) {
          const f = iocFiles[0];
          const ioc = boardconfig.parseIoc(readText(f, 400000), relOf(p.dir, f));
          out.cubemx = query ? boardconfig.filterIoc(ioc, query) : ioc;
        }
        if (syscfgFiles.length) {
          const f = syscfgFiles[0];
          const cfg = boardconfig.parseSyscfg(readText(f, 300000), relOf(p.dir, f));
          out.tisysconfig = query ? boardconfig.filterSyscfg(cfg, query) : cfg;
        }
        if (dtsFiles.length) {
          const all = [];
          for (const f of dtsFiles) {
            const rel = relOf(p.dir, f);
            const nodes = boardconfig.parseDtsNodes(readText(f, 300000));
            for (const n of nodes) { n.file = rel; all.push(n); }
          }
          if (query) {
            const hits = [];
            for (const n of all) {
              const r = boardconfig.searchDtsNodes([n], n.file || '', query);
              for (const h of r) hits.push(h);
            }
            out.devicetree = { files: dtsFiles.map((f) => relOf(p.dir, f)), matches: hits.slice(0, 20), total_matches: hits.length };
          } else {
            const summarized = boardconfig.summarizeDtsNodes(all, '');
            out.devicetree = { files: dtsFiles.map((f) => relOf(p.dir, f)), nodes: summarized.slice(0, 40), total_nodes: summarized.length };
          }
        }
        out.hint = '引脚/外设初始化前先对照 board_config 与原理图；DTS 修改后需重新构建生成 devicetree_generated.h，可用 search_text 核对生成结果。';
        return out;
      },
    },

    /* ------------------------------ 结构体布局（GDB ptype /o） ------------------------------ */
    {
      name: 'struct_layout',
      description: '解析 ELF 调试信息中的结构体/联合体布局（字段偏移、大小、对齐、padding、总大小），基于 arm-none-eabi-gdb 的 ptype /o。用于 DMA 对齐、协议报文打包、寄存器结构体与 sizeof 核对。前提：工程有带 -g 调试信息的 ELF/AXF 且本机有 arm-none-eabi-gdb；无 ELF 时不要调用（可改为 read 头文件/源码）。',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', description: '类型名：typedef 名或 "struct foo" / "union bar"' },
          elf_path: { type: 'string', description: '工程内 ELF/AXF 相对路径，省略取最新产物' },
        },
        required: ['type'],
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const typeName = String((a && a.type) || '').trim();
        if (!typeName) throw new Error('缺少 type（结构体/联合体类型名）');
        let elfPath = '';
        if (a && a.elf_path) elfPath = resolveInside(p.dir, a.elf_path);
        else { const art = artifactsOf(p).find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out'); elfPath = art ? art.absPath : ''; }
        if (!elfPath || !fs.existsSync(elfPath)) throw new Error('没有找到 ELF/AXF 产物：请先构建工程（需带 -g 调试信息）。');
        const gdb = elfLib.findBin(p, 'gdb');
        if (!gdb) return { ok: false, error: '未找到 arm-none-eabi-gdb（Arm GNU Toolchain 自带）', hint: '安装 Arm GNU Toolchain 或把 arm-none-eabi-gdb 加入 PATH。' };
        const normPath = elfPath.replace(/\\/g, '/');
        const r = elfLib.runSync(gdb, ['-batch', '-nx', '-ex', `file "${normPath}"`, '-ex', `ptype /o ${typeName}`], 12000);
        const combined = `${r.stdout || ''}\n${r.stderr || ''}`;
        if (!r.ok && !r.stdout && !r.stderr) return { ok: false, error: r.error || 'gdb 执行失败' };
        if (/No symbol .* in current context|No type named|not defined/i.test(combined) || !String(r.stdout || '').trim()) {
          return {
            ok: false,
            error: `未能解析类型「${typeName}」的布局`,
            raw: combined.trim().slice(0, 400),
            hint: '确认 ELF 使用 -g 编译（含 DWARF 调试信息）、类型名正确（C 结构体可试 "struct xxx" 或 typedef 名）；未被引用的类型可能被优化/裁剪。',
          };
        }
        const lines = String(r.stdout || '').split(/\r?\n/).filter((l) => l.trim() !== '');
        const maxLines = 160;
        const truncated = lines.length > maxLines;
        return {
          ok: true,
          elf: relOf(p.dir, elfPath),
          type: typeName,
          layout: lines.slice(0, maxLines).join('\n') + (truncated ? `\n…（共 ${lines.length} 行，已截断）` : ''),
          truncated,
          hint: '偏移/大小以字节为单位；若字段间出现空洞，注意 DMA/协议打包需对齐或 __attribute__((packed))（packed 访问可能触发非对齐异常）。',
        };
      },
    },

    /* ------------------------------ 回溯日志解码 ------------------------------ */
    {
      name: 'backtrace_decode',
      description: '解码崩溃回溯文本（ESP-IDF Backtrace、HardFault 堆栈转储、寄存器/栈内存转储等）：提取地址并按 ELF 映射符号/函数/源码行，区分代码/数据地址与异常循环。何时用：用户贴了崩溃 backtrace 或栈转储时；有 ELF 才能符号化（无 ELF 只能提取地址，可先用 read_file/code_map 看代码）。',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '含地址的回溯/日志文本，如 "Backtrace: 0x400d1234:0x3ffb1f00 0x400d12ab:..."' },
          elf_path: { type: 'string', description: '工程内 ELF/AXF 相对路径，省略取最新产物' },
          max_frames: { type: 'number', description: '最多返回代码帧数 1~40，默认 24' },
        },
        required: ['text'],
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const text = String((a && a.text) || '');
        const tokens = text.match(/0x[0-9a-fA-F]{5,16}/g) || [];
        if (!tokens.length) return { ok: false, error: '文本中未找到十六进制地址（0x...）', hint: '粘贴 Backtrace/堆栈转储/寄存器日志（至少包含 0x 开头的地址）。' };
        let elfPath = '';
        if (a && a.elf_path) elfPath = resolveInside(p.dir, a.elf_path);
        else { const art = artifactsOf(p).find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out'); elfPath = art ? art.absPath : ''; }
        if (!elfPath || !fs.existsSync(elfPath)) {
          return {
            ok: false, available: false,
            error: '当前工程没有 ELF/AXF 产物，backtrace_decode 需要 ELF 才能把地址符号化。',
            extracted_addresses: tokens.slice(0, 12),
            suggestion: '无 ELF 时只能人工对照地址；请先构建出 ELF/AXF，或用 read_file/code_map 结合源码分析。',
          };
        }
        const elf = elfLib.readElf(elfPath);
        const execRanges = elf.sections.filter((s) => (s.flags & 4) && s.size > 0).map((s) => ({ start: s.addr, end: s.addr + s.size, name: s.name }));
        if (!execRanges.length) return { ok: false, error: 'ELF 中未找到可执行段，无法区分代码地址。' };
        const maxFrames = clampInt(a && a.max_frames, 1, 40, 24);
        const frames = [];
        const codeAddrs = [];
        let dataCount = 0;
        const dataSample = [];
        const seen = tokens.slice(0, 80);
        for (const tok of seen) {
          const val = parseInt(tok, 16);
          if (!Number.isFinite(val)) continue;
          const base = val & ~1;
          const range = execRanges.find((r) => base >= r.start && base < r.end);
          if (!range) {
            dataCount++;
            if (dataSample.length < 6) dataSample.push('0x' + base.toString(16).toUpperCase());
            continue;
          }
          const sym = elfLib.findSymbolByAddress(elf, base);
          codeAddrs.push(base);
          frames.push({
            address: '0x' + base.toString(16).toUpperCase(),
            section: range.name,
            symbol: sym ? sym.name : null,
            symbol_offset: sym ? sym.offset : undefined,
            approximate: sym && sym.approximate ? true : undefined,
          });
        }
        let note = '';
        if (codeAddrs.length) {
          const az = elfLib.addr2line(p, elfPath, codeAddrs);
          if (az.ok) {
            az.items.forEach((it, i) => {
              if (!frames[i]) return;
              if (it.function) frames[i].function = it.function;
              if (it.source) frames[i].source = it.source;
            });
          } else if (az.error) note = az.error;
        }
        const warnings = [];
        if (!frames.length) warnings.push({ severity: 'medium', code: 'no_code_frames', message: '没有地址落在 ELF 可执行段：可能粘贴了外设/栈/PSRAM 地址，或地址基址/ELF 不匹配（如 bootloader 与 app 偏移不同）。' });
        let repeatRun = 1; let maxRepeat = 1; let repeatSym = '';
        for (let i = 1; i < frames.length; i++) {
          if (frames[i].symbol && frames[i].symbol === frames[i - 1].symbol) {
            repeatRun++;
            if (repeatRun > maxRepeat) { maxRepeat = repeatRun; repeatSym = frames[i].symbol || ''; }
          } else repeatRun = 1;
        }
        if (maxRepeat >= 3) warnings.push({ severity: 'medium', code: 'repeated_frame', message: `连续 ${maxRepeat} 帧指向同一函数 ${repeatSym}：可能是递归、死循环或栈损坏导致重复地址` });
        if (frames.some((f) => !f.symbol && !f.function)) warnings.push({ severity: 'low', code: 'unmapped_code_addr', message: '部分代码地址未能映射到符号（可能被内联/优化或 ELF 与固件版本不一致）' });
        return {
          ok: true,
          elf: relOf(p.dir, elfPath),
          hex_token_count: tokens.length,
          code_frame_count: frames.length,
          frames: frames.slice(0, maxFrames),
          frames_truncated: frames.length > maxFrames,
          data_address_count: dataCount,
          ...(dataSample.length ? { data_addresses_sample: dataSample } : {}),
          warnings,
          ...(note ? { source_lookup_note: note } : {}),
          hint: '第一帧通常为崩溃 PC（可能需结合 CFSR 判断精确/非精确）；确认 ELF 与设备上运行的固件版本/SHA-256 一致（analyze_memory / flash_firmware 会记录）。',
        };
      },
    },
  ];
  return defs;
}

module.exports = { createDeepTools };
