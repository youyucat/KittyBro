/* 通用嵌入式工程适配层：识别工具链/构建方式/MCU/产物，维护最近工程与工程配置。不绑定任何具体项目。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawnSync } = require('child_process');

// 识别逻辑版本：升级后可自动重识别旧缓存（启动时对比 projects.json 里的 detectVersion）
const DETECT_VERSION = 2;

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', '.idea', '.vs', 'dist', 'out', 'obj',
  'Debug', 'Release', 'DebugConfig', 'RTE', '__pycache__', '.venv', 'venv', 'third_party',
]);

function safeReaddir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return []; }
}

function readText(file, max) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return '';
    const fd = fs.openSync(file, 'r');
    const len = Math.min(st.size, max || 200000);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch (_e) { return ''; }
}

function walk(root, opts) {
  const maxDepth = opts.maxDepth === undefined ? 3 : opts.maxDepth;
  const skipDirs = opts.skipDirs || IGNORE_DIRS;
  const out = [];
  let count = 0;
  const visit = (dir, depth) => {
    if (depth > maxDepth || count > 4000) return;
    for (const ent of safeReaddir(dir)) {
      count++;
      if (count > 4000) return;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        if (opts.dirTest && !opts.dirTest(ent.name, abs)) continue;
        visit(abs, depth + 1);
      } else if (ent.isFile()) {
        if (opts.fileTest && opts.fileTest(ent.name, abs)) out.push(abs);
      }
    }
  };
  visit(root, 0);
  return out;
}

function which(cmd) {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    if (r.status === 0 && r.stdout) {
      const first = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
      if (first) return first;
    }
  } catch (_e) { /* ignore */ }
  return '';
}

let keilCache = { at: 0, installs: null };
function regQueryPaths(key) {
  try {
    const r = spawnSync('reg', ['query', key, '/s'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    if (r.status !== 0 || !r.stdout) return [];
    const out = [];
    for (const line of String(r.stdout).split(/\r?\n/)) {
      const m = line.match(/^\s*(?:Path|InstallPath|InstallDir)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/i);
      if (m && m[1]) out.push(m[1].trim());
    }
    return out;
  } catch (_e) { return []; }
}

/** 检查一个 Keil 安装根目录（含 UV4/UV4.exe）是否可用于 MDK / C51 */
function inspectKeilRoot(root) {
  const norm = String(root || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!norm) return null;
  const uv4 = `${norm}/UV4/UV4.exe`;
  try { if (!fs.existsSync(uv4)) return null; } catch (_e) { return null; }
  const ini = readText(path.join(norm, 'TOOLS.INI'), 30000);
  const hasArm = /\[(?:ARM|ARMADS)\]/i.test(ini) || fs.existsSync(path.join(norm, 'ARM'));
  // Keil C51 由 UV4 读取同目录 TOOLS.INI 的 [C51] PATH 定位编译器；目录存在但未注册/路径失效时 UV4 会报 Toolchain not installed
  let hasC51 = false;
  const sec = ini.match(/\[C51\]([\s\S]*?)(?:\r?\n\[|$)/i);
  if (sec) {
    const pm = sec[1].match(/^\s*PATH\s*=\s*"([^"]+)"/mi);
    if (pm) {
      const c51Dir = pm[1].replace(/\\+$/, '');
      hasC51 = fs.existsSync(path.join(c51Dir, 'BIN', 'C51.exe'));
    }
    if (!hasC51) hasC51 = fs.existsSync(path.join(norm, 'C51', 'BIN', 'C51.exe')) && fs.existsSync(path.join(norm, 'C51', 'INC'));
  }
  return { root: norm, uv4: uv4.replace(/\\/g, '/'), hasArm, hasC51 };
}

/** 枚举本机 Keil 安装（环境变量 / PATH / 注册表 / 常见目录 / 有界扫描含 Keil 名称的目录） */
function collectKeilRoots(force) {
  const now = Date.now();
  if (!force && keilCache.installs && now - keilCache.at < 60000) return keilCache.installs;
  const roots = new Set();
  const add = (p) => { if (p) roots.add(String(p).replace(/\\/g, '/').replace(/\/+$/, '')); };
  if (process.env.KEIL_UV4) add(path.dirname(path.dirname(process.env.KEIL_UV4)));
  const w = which('UV4.exe');
  if (w) add(path.dirname(path.dirname(w)));
  if (process.env.LOCALAPPDATA) add(path.join(process.env.LOCALAPPDATA, 'Keil_v5'));
  // 注册表 Path 形如 D:\Keil_v5\ARM（MDK）或 E:\...\C51（C51），UV4 位于安装根目录下
  for (const key of ['HKLM\\SOFTWARE\\WOW6432Node\\Keil\\Products', 'HKLM\\SOFTWARE\\Keil\\Products', 'HKCU\\Software\\Keil\\Products']) {
    for (const p of regQueryPaths(key)) {
      const trimmed = p.replace(/[\\/]+$/, '');
      add(path.dirname(trimmed));
      add(trimmed);
    }
  }
  for (const drive of ['E', 'F', 'D', 'C', 'G', 'H']) {
    add(`${drive}:/Keil_v5`); add(`${drive}:/Keil`); add(`${drive}:/Keil C51`);
  }
  // 有界扫描：最多 3 层内名字含 Keil 的目录（覆盖 Keil 被移动到 E:/Data/MCU/Keil C51 这类情况）
  const SKIP = new Set(['windows', 'program files', 'program files (x86)', 'programdata', 'users', '$recycle.bin', 'system volume information', 'perflogs', 'msys64', 'intel', 'amd', 'nvidia', 'recovery', 'node_modules', '.git', 'build', 'dist']);
  const started = Date.now();
  let visited = 0;
  const scan = (dir, depth) => {
    if (depth > 3 || Date.now() - started > 1200 || visited > 3000) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const low = e.name.toLowerCase();
      if (SKIP.has(low) || low.startsWith('.')) continue;
      visited++;
      const p = path.join(dir, e.name);
      if (/keil/i.test(e.name)) {
        if (fs.existsSync(path.join(p, 'UV4', 'UV4.exe'))) add(p);
        continue;
      }
      if (depth < 3) scan(p, depth + 1);
    }
  };
  for (const drive of ['E', 'F', 'D', 'C', 'G', 'H']) {
    try { if (fs.existsSync(`${drive}:/`)) scan(`${drive}:/`, 0); } catch (_e) { /* ignore */ }
  }
  const installs = [];
  const seen = new Set();
  for (const r of roots) {
    try {
      const info = inspectKeilRoot(r);
      if (!info || seen.has(info.root.toLowerCase())) continue;
      seen.add(info.root.toLowerCase());
      installs.push(info);
    } catch (_e) { /* ignore */ }
  }
  keilCache = { at: Date.now(), installs };
  return installs;
}

/** 查找 Keil UV4.exe（通用：优先 ARM/MDK 可用的安装） */
function findUv4(force) {
  const installs = collectKeilRoots(force);
  const hit = installs.find((i) => i.hasArm) || installs[0];
  return hit ? hit.uv4 : '';
}

/** 按工程类型选择 Keil 安装：C51 工程优先真正注册了 C51 的安装，MDK 工程优先 ARM 可用的安装 */
function findKeilFor(isC51, force) {
  const installs = collectKeilRoots(force);
  const hit = isC51
    ? (installs.find((i) => i.hasC51) || installs[0])
    : (installs.find((i) => i.hasArm) || installs[0]);
  return hit || null;
}

/** 判断指定 UV4.exe 所在安装是否具备可用的 Keil C51 工具链 */
function hasKeilC51(uv4Path) {
  if (!uv4Path) return false;
  try {
    const root = path.resolve(path.dirname(path.dirname(uv4Path))).replace(/\\/g, '/').toLowerCase();
    const hit = collectKeilRoots().find((i) => path.resolve(i.root).replace(/\\/g, '/').toLowerCase() === root);
    if (hit) return !!hit.hasC51;
    const info = inspectKeilRoot(root);
    return !!(info && info.hasC51);
  } catch (_e) { return false; }
}

/** 芯片库容量可能是区间数组（如 [4, 8] KB），统一取数值上界 */
function kbNumber(v) {
  if (Array.isArray(v)) {
    const nums = v.map(Number).filter((n) => Number.isFinite(n));
    return nums.length ? Math.max(...nums) : null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function findVsCmake() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const years = ['2022', '2019'];
  const editions = ['Community', 'Professional', 'Enterprise', 'BuildTools'];
  for (const r of roots) {
    for (const y of years) {
      for (const e of editions) {
        const p = path.join(r, 'Microsoft Visual Studio', y, e, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin', 'cmake.exe');
        try { if (fs.existsSync(p)) return p; } catch (_e) { /* ignore */ }
      }
    }
  }
  return '';
}

function detectToolchains() {
  const cacheFile = path.join(os.tmpdir(), 'kittybro-legacy-project-store', 'detected-toolchains-cache.json');
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached && cached.value && Date.now() - Number(cached.at || 0) >= 0 && Date.now() - Number(cached.at || 0) < 60 * 1000) return cached.value;
  } catch (_e) { /* no fresh cache */ }
  const cmake = which('cmake') || findVsCmake();
  const value = {
    keil: findUv4(),
    cmake,
    armGcc: which('arm-none-eabi-gcc'),
    pio: which('pio') || which('platformio'),
    idf: which('idf.py'),
    west: which('west'),
    make: which('make') || which('mingw32-make'),
    ninja: which('ninja'),
  };
  try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify({ at: Date.now(), value })); } catch (_e) { /* cache is best-effort */ }
  return value;
}

function parseSizeToKb(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return Math.round(parseInt(s, 16) / 1024 * 10) / 10;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([KMG]?)/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] || '').toUpperCase();
  if (u === 'K') return Math.round(n * 10) / 10;
  if (u === 'M') return Math.round(n * 1024 * 10) / 10;
  if (u === 'G') return Math.round(n * 1024 * 1024 * 10) / 10;
  return Math.round(n / 1024 * 10) / 10;
}

const MCU_PATTERNS = [
  /\b(STM32[A-Z]\d{3}[A-Z0-9]{0,4})\b/,
  /\b(STM8S[A-Z0-9]*)\b/,
  /\b(GD32VF\d{3}[A-Z0-9]*)\b/,
  /\b(GD32[A-Z]\d{3}[A-Z0-9]{0,4})\b/,
  /\b(ESP32(?:-?[A-Z0-9]{1,6})?)\b/,
  /\b(ESP8266)\b/,
  /\b(nRF5[123]\d+|nRF53\d+|nRF54\w+|nRF91\d+)\b/,
  /\b(MK64[A-Z0-9]*)\b/,
  /\b(M?KL25Z[A-Z0-9]*)\b/,
  /\b(MIMXRT\d{4}[A-Z0-9]*)\b/,
  /\b(S32K\d{3}[A-Z0-9]*)\b/,
  /\b(MSP432[A-Z]\d{3}[A-Z0-9]*)\b/,
  /\b(TMS320F\d{4}[A-Z0-9]*|F28\d{2}[A-Z0-9]*)\b/,
  /\b(CC26\d{2}[A-Z0-9]*)\b/,
  /\b(ATTINY\d+[A-Z0-9]*)\b/,
  /\b(PIC32MX\w*)\b/,
  /\b(R7FA[0-9A-Z]+)\b/,
  /\b(TM4C[0-9A-Z]+)\b/,
  /\b(XMC[0-9]{4}[A-Z0-9]*)\b/,
  /\b(CH32[A-Z]\d{3}[A-Z0-9]*)\b/,
  /\b(AT32[A-Z]\d{3}[A-Z0-9]*)\b/,
  /\b(HC32[A-Z]\d{3}[A-Z0-9]*)\b/,
  /\b(MM32[A-Z]\d{3}[A-Z0-9]*)\b/,
  /\b(APM32[A-Z]\d{3}[A-Z0-9]*)\b/,
  /\b(N32G\d{3}[A-Z0-9]*)\b/,
  /\b(RP2040|RP2350)\b/,
  /\b(LPC\d{4}[A-Z0-9]*)\b/,
  /\b(MSP430[A-Z0-9]*|MSPM0[A-Z]\d{3}[A-Z0-9]*)\b/,
  /\b(AT89[CS]\d{2}[A-Z0-9]*)\b/,
  /\b(STC\d{1,2}[A-Z0-9]*)\b/,
  /\b(CH55\d[A-Z0-9]*)\b/,
  /\b(N76E\d{3}[A-Z0-9]*)\b/,
  /\b(MS51[A-Z0-9]*)\b/,
  /\b(C8051F[A-Z0-9]*)\b/,
  /\b(SAMD\d{2}|SAME\d{2}|SAMV\d{2})\b/,
  /\b(RISC-V|RV32[A-Z0-9]*)\b/,
];

function guessMcu(texts) {
  const counts = new Map();
  for (const text of texts) {
    if (!text) continue;
    // 常见 HAL 宏写法 STM32F407xx / stm32f407xx → STM32F407，便于匹配型号列表
    const raw = String(text);
    const cleaned = raw.replace(/\b(STM32[A-Z]\d{3})[xX]{2}\b/g, '$1').replace(/\b(stm32[a-z]\d{3})[xX]{2}\b/g, (s) => s.slice(0, 9).toUpperCase());
    for (const sample of (cleaned === raw ? [raw] : [cleaned, raw])) {
      for (const re of MCU_PATTERNS) {
        const m = sample.match(re);
        if (m) {
          const name = m[1].toUpperCase();
          counts.set(name, (counts.get(name) || 0) + 1);
        }
      }
    }
  }
  if (!counts.size) return { mcu: '', source: '' };
  const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  return { mcu: sorted[0][0], source: 'heuristic' };
}

function parseLinkerMemory(text) {
  const out = {};
  // 支持任意区域命名：FLASH/ROM/IROM/TEXT 与 RAM/SRAM/IRAM/DTCM/DDR 等
  const re = /\b([A-Za-z_][\w]*)\s*(?:\([^)]*\))?\s*:\s*ORIGIN\s*=\s*[^,;\n]+,\s*LENGTH\s*=\s*([0-9xXa-fA-F]+[KMG]?)/gi;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1].toUpperCase();
    const kb = parseSizeToKb(m[2]);
    if (kb === null || kb <= 0) continue;
    if (!out.flashKb && /(FLASH|ROM|IROM|TEXT|CODE)/.test(name)) out.flashKb = kb;
    if (!out.ramKb && /(RAM|SRAM|IRAM|DTCM|ITCM|DDR)/.test(name)) out.ramKb = kb;
  }
  return out;
}

function scanArtifacts(dir) {
  // .out 为 TI CCS/TICLANG 的 ELF 可执行产物
  const exts = new Set(['.elf', '.hex', '.bin', '.axf', '.map', '.out']);
  const skip = new Set(['node_modules', '.git', '.svn', 'third_party', 'dist', 'out', '__pycache__', '.workbuddy', '.embedagent', '.agents', '.claude']);
  const files = walk(dir, {
    maxDepth: 4,
    skipDirs: skip,
    fileTest: (name) => exts.has(path.extname(name).toLowerCase()),
  });
  const out = [];
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      if (!st.isFile() || st.size > 100 * 1024 * 1024) continue;
      const rel = path.relative(dir, f).replace(/\\/g, '/');
      // 跳过 CMake 内部测试产物（CompilerId / CompilerABI 等 .bin）
      if (/(^|\/)CMakeFiles\//i.test(rel)) continue;
      out.push({
        path: rel,
        absPath: f,
        size: st.size,
        mtime: st.mtimeMs,
        ext: path.extname(f).toLowerCase().slice(1),
      });
    } catch (_e) { /* ignore */ }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, 40);
}

function quoteCmd(p) { return /\s/.test(p) ? `"${p}"` : p; }

function detectProject(dir) {
  const absDir = path.resolve(dir);
  if (!fs.existsSync(absDir)) throw new Error('目录不存在: ' + dir);
  const entries = safeReaddir(absDir);
  const entryNames = new Set(entries.map((e) => e.name));
  const toolchains = detectToolchains();
  const markers = [];
  let kind = 'unknown';
  let kindLabel = '未知工程';
  let buildCommand = '';
  let buildHint = '';
  let serialBaud = 115200;
  let mcuHint = '';
  const extraTexts = [];

  const uvFiles = walk(absDir, {
    maxDepth: 2, skipDirs: IGNORE_DIRS,
    // Keil uVision 5 用 .uvprojx（MDK），Keil uVision 4 / C51 用 .uvproj
    fileTest: (n) => /\.(uvprojx|uvproj)$/i.test(n),
  });
  const ewpFiles = walk(absDir, {
    maxDepth: 2, skipDirs: IGNORE_DIRS,
    fileTest: (n) => n.toLowerCase().endsWith('.ewp'),
  });
  const hasCproject = entryNames.has('.cproject');
  const hasPlatformio = entryNames.has('platformio.ini');
  const hasIdf = entryNames.has('sdkconfig') || entryNames.has('sdkconfig.defaults') || entryNames.has('sdkconfig.defaults.esp32') || entryNames.has('idf_component.yml');
  const hasZephyr = entryNames.has('prj.conf');
  const hasCmake = entryNames.has('CMakeLists.txt');
  const hasMake = entryNames.has('Makefile') || entryNames.has('makefile') || entryNames.has('GNUmakefile');

  if (hasIdf) {
    kind = 'esp-idf'; kindLabel = 'ESP-IDF';
    markers.push('sdkconfig');
    const sdkcfg = readText(path.join(absDir, 'sdkconfig'), 40000);
    const tm = sdkcfg.match(/CONFIG_IDF_TARGET="([^"]+)"/);
    if (tm) mcuHint = tm[1].toUpperCase();
    extraTexts.push(sdkcfg);
    if (toolchains.idf) buildCommand = 'idf.py build';
    else buildHint = '识别为 ESP-IDF，但 PATH 中未找到 idf.py（请先运行 ESP-IDF export 脚本或在工程里填写构建命令）';
  } else if (hasZephyr && hasCmake) {
    const cm = readText(path.join(absDir, 'CMakeLists.txt'), 20000);
    if (/find_package\s*\(\s*Zephyr/i.test(cm)) {
      kind = 'zephyr'; kindLabel = 'Zephyr';
      markers.push('prj.conf', 'CMakeLists.txt(find_package Zephyr)');
      const prj = readText(path.join(absDir, 'prj.conf'), 20000);
      extraTexts.push(prj);
      if (toolchains.west) buildCommand = 'west build';
      else buildHint = '识别为 Zephyr，但 PATH 中未找到 west（请在 Zephyr 环境中运行或在工程里填写构建命令）';
    }
  }

  if (kind === 'unknown' && hasPlatformio) {
    kind = 'platformio'; kindLabel = 'PlatformIO';
    markers.push('platformio.ini');
    const ini = readText(path.join(absDir, 'platformio.ini'), 40000);
    extraTexts.push(ini);
    const bm = ini.match(/^\s*board\s*=\s*([^\s;#]+)/m);
    if (bm) mcuHint = bm[1];
    const sm = ini.match(/^\s*monitor_speed\s*=\s*(\d+)/m);
    if (sm) serialBaud = Number(sm[1]);
    if (toolchains.pio) buildCommand = 'pio run';
    else buildHint = '识别为 PlatformIO，但 PATH 中未找到 pio（请安装 PlatformIO Core 或在工程里填写构建命令）';
  }

  if (kind === 'unknown' && uvFiles.length) {
    const uvAbs = uvFiles[0];
    const uvRel = path.relative(absDir, uvAbs).replace(/\\/g, '/');
    const xml = readText(uvAbs, 300000);
    extraTexts.push(xml);
    const tm = xml.match(/<TargetName>([^<]+)<\/TargetName>/);
    const dm = xml.match(/<Device>([^<]+)<\/Device>/);
    const toolsetM = xml.match(/<ToolsetName>([^<]+)<\/ToolsetName>/);
    const target = tm ? tm[1].trim() : '';
    const toolset = toolsetM ? toolsetM[1].trim() : '';
    // MCS-51 / C51 工具集（或旧版 .uvproj 且未声明 ARM）归为 Keil C51，其余归为 Keil MDK
    const isC51 = /MCS-?51|C51/i.test(toolset) || (/\.uvproj$/i.test(uvAbs) && !/ARM|CORTEX/i.test(toolset));
    kind = 'keil';
    kindLabel = isC51 ? 'Keil C51' : 'Keil MDK (AC5/AC6)';
    markers.push(uvRel);
    if (target) markers.push(`Target:${target}`);
    if (dm) mcuHint = dm[1].trim();
    const dirRel = path.dirname(uvRel);
    const ki = findKeilFor(isC51);
    const uvExe = ki ? ki.uv4 : '';
    if (uvExe) {
      toolchains.keil = uvExe;
      buildCommand = `"${uvExe}" -r ${quoteCmd(uvRel)}${target ? ` -t ${quoteCmd(target)}` : ''} -o ${quoteCmd((dirRel === '.' ? '' : dirRel + '/') + 'build.log')}`;
      if (isC51 && !(ki && ki.hasC51)) {
        buildHint = `已找到 UV4.exe（${uvExe}），但 Keil C51 工具链未正确注册（TOOLS.INI 的 [C51] PATH 失效或缺少 C51 组件）；修复 Keil C51 安装路径或在「工程」页填写可用的 UV4 命令`;
      }
    } else {
      buildHint = isC51
        ? '识别为 Keil C51 工程，但未检测到 UV4.exe（请安装 Keil C51，或在工程里填写 UV4.exe 构建命令）'
        : '识别为 Keil 工程，但未检测到 UV4.exe（请安装 Keil MDK，或在工程里填写构建命令）';
    }
  }

  if (kind === 'unknown' && ewpFiles.length) {
    const ewpAbs = ewpFiles[0];
    const ewpRel = path.relative(absDir, ewpAbs).replace(/\\/g, '/');
    kind = 'iar'; kindLabel = 'IAR EWARM';
    markers.push(ewpRel);
    const xml = readText(ewpAbs, 160000);
    extraTexts.push(xml);
    const chipM = xml.match(/OGChipSelectEditMenu[\s\S]{0,400}?<state>\s*([^\s<]+)/);
    if (chipM) mcuHint = chipM[1].replace(/\\t.*$/, '');
    buildHint = '识别为 IAR 工程：请在「工程」页填写 IarBuild.exe 构建命令（如 IarBuild.exe xxx.ewp -build Debug）；当前版本未自动配置。';
  }

  if (kind === 'unknown' && hasCproject) {
    const cprojTxt = readText(path.join(absDir, '.cproject'), 60000);
    const isTiCcs = /com\.ti\.ccstudio|com\.ti\.sysconfig|com\.ti\.ccs\./i.test(cprojTxt);
    markers.push('.cproject');
    if (isTiCcs) {
      kind = 'ccs'; kindLabel = 'TI CCS (TICLANG)';
      if (cprojTxt) extraTexts.push(cprojTxt);
      const mf = ['makefile', 'Makefile', 'GNUmakefile'].find((n) => entryNames.has(n));
      if (mf) {
        markers.push(mf);
        const mfTxt = readText(path.join(absDir, mf), 40000);
        if (mfTxt) extraTexts.push(mfTxt);
        if (toolchains.make) buildCommand = `"${toolchains.make}" -j`;
        else buildHint = '识别为 TI CCS 工程（含 makefile），但未在 PATH 找到 make/gmake；可直接用 CCS 打开构建，或安装 make 后在「工程」页填写 make 命令。';
      } else {
        buildHint = '识别为 TI CCS 工程：请在 CCS 中导入 projectspec 构建，或在「工程」页填写构建命令（如 TI SDK 的 gmake）。';
      }
    } else {
      kind = 'stm32cubeide'; kindLabel = 'STM32CubeIDE';
      const dbgMk = fs.existsSync(path.join(absDir, 'Debug', 'makefile')) || fs.existsSync(path.join(absDir, 'Debug', 'Makefile'));
      if (dbgMk && toolchains.make) buildCommand = `"${toolchains.make}" -C Debug -j`;
      else if (dbgMk) buildHint = '识别为 STM32CubeIDE 工程（Debug/makefile），但 PATH 未找到 make；请安装 make 或在「工程」页填写完整构建命令。';
      else buildHint = '识别为 STM32CubeIDE 工程：请在「工程」页填写构建命令（如 make -C Debug -j）。';
    }
  }

  if (kind === 'unknown' && hasCmake) {
    kind = 'cmake'; kindLabel = 'CMake';
    markers.push('CMakeLists.txt');
    const cm = readText(path.join(absDir, 'CMakeLists.txt'), 40000);
    extraTexts.push(cm);
    let cmd = '';
    const presetFile = path.join(absDir, 'CMakePresets.json');
    if (fs.existsSync(presetFile)) {
      try {
        const txt = fs.readFileSync(presetFile, 'utf8').replace(/^\s*\/\/.*$/gm, '');
        const pj = JSON.parse(txt);
        const cps = Array.isArray(pj.configurePresets) ? pj.configurePresets.filter((p) => p && p.name && p.hidden !== true).map((p) => p.name) : [];
        const bps = Array.isArray(pj.buildPresets) ? pj.buildPresets.filter((p) => p && p.name && p.hidden !== true).map((p) => p.name) : [];
        const cp = cps.find((n) => !/release/i.test(n)) || cps[0] || '';
        const bp = bps.find((n) => n === cp) || bps.find((n) => !/release/i.test(n)) || bps[0] || cp;
        if (cp) cmd = `cmake --preset ${cp} && cmake --build --preset ${bp || cp}`;
        if (cp) markers.push('CMakePresets.json');
      } catch (_e) { /* ignore bad presets */ }
    }
    if (!cmd) cmd = 'cmake -S . -B build && cmake --build build';
    buildCommand = toolchains.cmake ? `"${toolchains.cmake}" ${cmd.replace(/^cmake\s/, '')}` : cmd;
    if (!toolchains.cmake) buildHint = '识别为 CMake 工程，但未找到 cmake（请安装 CMake 并加入 PATH，或在工程里填写构建命令）';
    const gcc = readText(path.join(absDir, 'CMakeLists.txt'), 20000);
    if (/arm-none-eabi|CMAKE_C_COMPILER/i.test(gcc) && !toolchains.armGcc) {
      buildHint = (buildHint ? buildHint + '；' : '') + '未找到 arm-none-eabi-gcc（交叉编译需在 PATH 或工具链环境里）';
    }
  }

  if (kind === 'unknown' && hasMake) {
    kind = 'make'; kindLabel = 'Makefile';
    const mf = ['Makefile', 'makefile', 'GNUmakefile'].find((n) => entryNames.has(n)) || 'Makefile';
    markers.push(mf);
    const mfTxt = readText(path.join(absDir, mf), 40000);
    if (mfTxt) extraTexts.push(mfTxt);
    if (toolchains.make) buildCommand = `"${toolchains.make}" -j`;
    else buildHint = '识别为 Makefile 工程，但 PATH 中未找到 make。';
  }

  if (kind === 'unknown') {
    const ino = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.ino'));
    if (ino.length) {
      kind = 'arduino'; kindLabel = 'Arduino';
      markers.push(ino[0].name);
      buildHint = '识别为 Arduino 工程：请在「工程」页填写 arduino-cli 构建命令（如 arduino-cli compile --fqbn arduino:avr:uno .），或安装 arduino-cli 后用 toolchain_doctor 查看方案。';
    }
  }

  if (kind === 'unknown') {
    kindLabel = '未知工程';
    if (!buildHint) buildHint = '未识别到常见构建系统（Keil / IAR / CMake / PlatformIO / ESP-IDF / Zephyr / Arduino / Makefile），请在左侧「工程」页填写构建命令。';
  }

  /* MCU / 内存：从链接脚本、工程文件等线索猜测，可在界面覆盖 */
  const readmeTxt = readText(path.join(absDir, 'README.md'), 30000);
  if (readmeTxt) extraTexts.push(readmeTxt);
  // STM32CubeMX .ioc（Mcu.CPN 为精确型号）
  const iocFiles = walk(absDir, { maxDepth: 2, skipDirs: IGNORE_DIRS, fileTest: (n) => /\.ioc$/i.test(n) }).slice(0, 2);
  for (const f of iocFiles) {
    const txt = readText(f, 80000);
    if (!txt) continue;
    extraTexts.push(txt);
    const cpn = txt.match(/^Mcu\.CPN=([^\r\n]+)/m);
    if (!mcuHint && cpn && cpn[1].trim()) mcuHint = cpn[1].trim();
  }
  // TI CCS projectspec / SysConfig（device="MSPM0G3507" / --device "MSPM0G3508"）
  const metaFiles = walk(absDir, { maxDepth: 2, skipDirs: IGNORE_DIRS, fileTest: (n) => /\.(projectspec|syscfg)$/i.test(n) }).slice(0, 3);
  for (const f of metaFiles) {
    const txt = readText(f, 60000);
    if (!txt) continue;
    extraTexts.push(txt);
    if (!mcuHint) {
      const dm = txt.match(/\bdeviceId\s*=\s*"([^"]+)"/) || txt.match(/\bdevice\s*=\s*"([^"]+)"/)
        || txt.match(/v2CliArgs\s+--device\s+"([^"]+)"/) || txt.match(/--device\s+"([^"]+)"/);
      if (dm && dm[1] && !/^ARM$/i.test(dm[1].trim())) mcuHint = dm[1].trim().toUpperCase();
    }
  }
  const ldFiles = walk(absDir, {
    maxDepth: 3,
    skipDirs: new Set(['node_modules', '.git', 'third_party', 'build', 'build-host', 'dist', 'out']),
    fileTest: (n) => /\.(ld|lds)$/i.test(n),
  }).slice(0, 4);
  const linkTexts = ldFiles.map((f) => readText(f, 200000));
  extraTexts.push(...linkTexts);
  let mem = {};
  for (const t of linkTexts) { mem = parseLinkerMemory(t); if (mem.flashKb || mem.ramKb) break; }
  if (uvFiles.length) {
    const xml = readText(uvFiles[0], 300000);
    const irom = xml.match(/<IROM>[\s\S]*?<Size>\s*(0x[0-9a-fA-F]+|\d+)\s*<\/Size>/);
    const iram = xml.match(/<IRAM>[\s\S]*?<Size>\s*(0x[0-9a-fA-F]+|\d+)\s*<\/Size>/);
    if (!mem.flashKb && irom) mem.flashKb = parseSizeToKb(irom[1]);
    if (!mem.ramKb && iram) mem.ramKb = parseSizeToKb(iram[1]);
    // Keil C51 / uVision4：<Cpu>IRAM(0-0xFF) IROM(0-0x1FFF) CLOCK(24000000)</Cpu>（区间为字节地址，含首尾）
    const cpuM = xml.match(/<Cpu>([^<]*)<\/Cpu>/);
    if (cpuM && (!mem.flashKb || !mem.ramKb)) {
      const toNum = (s) => parseInt(String(s), /^0x/i.test(String(s)) ? 16 : 10);
      const rangeKb = (tag) => {
        const r = cpuM[1].match(new RegExp(`${tag}\\(\\s*(0x[0-9a-fA-F]+|\\d+)\\s*-\\s*(0x[0-9a-fA-F]+|\\d+)\\s*\\)`, 'i'));
        if (!r) return null;
        const start = toNum(r[1]);
        const end = toNum(r[2]);
        const bytes = end - start + 1;
        if (!Number.isFinite(bytes) || bytes <= 0) return null;
        return Math.round((bytes / 1024) * 1000) / 1000;
      };
      if (!mem.flashKb) { const v = rangeKb('IROM'); if (v) mem.flashKb = v; }
      if (!mem.ramKb) { const v = rangeKb('IRAM'); if (v) mem.ramKb = v; }
    }
  }
  let mcu = mcuHint;
  let mcuSource = mcuHint ? 'project-file' : '';
  if (!mcu) {
    // 工程目录名也常带芯片型号（如 MSPM0G3507_VSCODE / STM32F407_LED），一起作为识别线索
    const g = guessMcu([...extraTexts, path.basename(absDir).replace(/[_\-]+/g, ' ')]);
    mcu = g.mcu; mcuSource = g.source;
  }
  // 识别到 MCU 但链接脚本/工程文件没给出容量时，用内置芯片库补齐 Flash / RAM
  if (mcu && (!mem.flashKb || !mem.ramKb)) {
    try {
      const chip = require('./chips.cjs').lookup(mcu);
      if (chip) {
        if (!mem.flashKb && chip.flashKb) { const v = kbNumber(chip.flashKb); if (v) mem.flashKb = v; }
        if (!mem.ramKb && chip.ramKb) { const v = kbNumber(chip.ramKb); if (v) mem.ramKb = v; }
      }
    } catch (_e) { /* ignore */ }
  }

  const agentsMd = fs.existsSync(path.join(absDir, 'AGENTS.md'));
  const skillDirs = [
    path.join(absDir, 'skills'),
    path.join(absDir, '.agents', 'skills'),
    path.join(absDir, '.trae', 'skills'),
  ];
  let skillCount = 0;
  for (const d of skillDirs) {
    for (const ent of safeReaddir(d)) {
      if (ent.isDirectory() && fs.existsSync(path.join(d, ent.name, 'SKILL.md'))) skillCount++;
    }
  }

  return {
    dir: absDir,
    name: path.basename(absDir),
    detectVersion: DETECT_VERSION,
    kind, kindLabel, mcu, mcuSource,
    flashKb: mem.flashKb || null, ramKb: mem.ramKb || null,
    buildCommand, buildHint,
    flashCommand: '',
    markers,
    serial: { port: '', baud: serialBaud },
    toolchains,
    agentsMd, skillCount,
    notes: '',
    updatedAt: new Date().toISOString(),
  };
}

/* ------------------------------ 工程存储 ------------------------------ */
function createProjectStore(getUserDataPath) {
  const storePath = () => path.join(getUserDataPath(), 'projects.json');
  let cache = null;

  function read() {
    if (cache) return cache;
    try {
      const raw = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
      cache = {
        current: typeof raw.current === 'string' ? raw.current : '',
        projects: raw.projects && typeof raw.projects === 'object' ? raw.projects : {},
      };
    } catch (_e) {
      cache = { current: '', projects: {} };
    }
    return cache;
  }
  function write() {
    try {
      fs.mkdirSync(path.dirname(storePath()), { recursive: true });
      fs.writeFileSync(storePath(), JSON.stringify(read(), null, 2), 'utf8');
    } catch (_e) { /* ignore */ }
  }

  let tcCache = { at: 0, map: null };
  let artCache = { dir: '', at: 0, list: [] };
  function getToolchainsCached(force) {
    const now = Date.now();
    if (!force && tcCache.map && now - tcCache.at < 15000) return tcCache.map;
    let map = {};
    try { map = detectToolchains(); } catch (_e) { map = tcCache.map || {}; }
    tcCache = { at: Date.now(), map };
    return map;
  }
  function withArtifacts(p, force) {
    if (!p) return null;
    const now = Date.now();
    let artifacts = [];
    try {
      if (force || artCache.dir !== p.dir || now - artCache.at > 6000) {
        artifacts = scanArtifacts(p.dir);
        artCache = { dir: p.dir, at: Date.now(), list: artifacts };
      } else {
        artifacts = artCache.list;
      }
    } catch (_e) { artifacts = artCache.list || []; }
    const toolchains = getToolchainsCached(force);
    // 保留识别阶段按工程类型选出的 Keil 安装（C51 工程可能使用独立的 Keil C51 目录）
    const mergedTc = { ...toolchains, ...(p.toolchains && p.toolchains.keil ? { keil: p.toolchains.keil } : {}) };
    return { ...p, artifacts, toolchains: mergedTc };
  }

  /** 打开工程：重新识别，但保留用户手动改过的构建命令 / MCU / 串口 / 备注 */
  function open(dir) {
    const fresh = detectProject(dir);
    const s = read();
    const old = s.projects[fresh.dir];
    let merged = fresh;
    if (old) {
      const edited = old.userEdited || {};
      const buildCmd = edited.buildCommand ? old.buildCommand : (fresh.buildCommand || old.buildCommand || '');
      merged = {
        ...fresh,
        name: old.name || fresh.name,
        serial: { ...fresh.serial, ...(old.serial || {}) },
        notes: old.notes || '',
        buildCommand: buildCmd,
        buildHint: buildCmd ? '' : (fresh.buildHint || old.buildHint || ''),
        flashCommand: old.flashCommand || fresh.flashCommand || '',
        mcu: edited.mcu ? old.mcu : (fresh.mcu || old.mcu || ''),
        configurations: Array.isArray(old.configurations) ? old.configurations : (fresh.configurations || []),
        userEdited: edited,
        updatedAt: old.updatedAt || fresh.updatedAt,
        detectedAt: new Date().toISOString(),
      };
    }
    s.projects[merged.dir] = merged;
    s.current = merged.dir;
    write();
    return withArtifacts(merged, true);
  }

  function redetect(dir) {
    const s = read();
    const fresh = detectProject(dir);
    tcCache = { at: 0, map: null };
    const old = s.projects[fresh.dir] || {};
    const edited = old.userEdited || {};
    const keepBuild = edited.buildCommand ? old.buildCommand : (fresh.buildCommand || old.buildCommand || '');
    const merged = {
      ...fresh,
      serial: { ...fresh.serial, port: (old.serial && old.serial.port) || '', baud: (old.serial && old.serial.baud) || fresh.serial.baud },
      notes: old.notes || '',
      name: old.name || fresh.name,
      buildCommand: keepBuild,
      buildHint: keepBuild ? '' : (fresh.buildHint || old.buildHint || ''),
      flashCommand: old.flashCommand || fresh.flashCommand || '',
      mcu: edited.mcu ? old.mcu : (fresh.mcu || old.mcu || ''),
      configurations: Array.isArray(old.configurations) ? old.configurations : (fresh.configurations || []),
      userEdited: edited,
      updatedAt: new Date().toISOString(),
      detectedAt: new Date().toISOString(),
    };
    s.projects[merged.dir] = merged;
    write();
    return withArtifacts(merged, true);
  }

  function getCurrent() {
    const s = read();
    if (!s.current) return null;
    const p = s.projects[s.current];
    return p ? withArtifacts(p) : null;
  }

  function updateCurrent(patch) {
    const s = read();
    if (!s.current || !s.projects[s.current]) return null;
    const p = { ...s.projects[s.current] };
    const x = patch || {};
    if (typeof x.name === 'string' && x.name.trim()) p.name = x.name.trim();
    if (typeof x.mcu === 'string') {
      p.mcu = x.mcu.trim();
      p.userEdited = { ...(p.userEdited || {}), mcu: true };
      // 模型/用户设置 MCU 后，用内置芯片库补齐 Flash/RAM 容量（若当前缺失）
      if (p.mcu && (!p.flashKb || !p.ramKb)) {
        try {
          const chip = require('./chips.cjs').lookup(p.mcu);
          if (chip) {
            if (!p.flashKb && chip.flashKb) { const v = kbNumber(chip.flashKb); if (v) p.flashKb = v; }
            if (!p.ramKb && chip.ramKb) { const v = kbNumber(chip.ramKb); if (v) p.ramKb = v; }
          }
        } catch (_e) { /* ignore */ }
      }
    }
    if (typeof x.buildCommand === 'string') {
      p.buildCommand = x.buildCommand.trim();
      p.userEdited = { ...(p.userEdited || {}), buildCommand: true };
      if (p.buildCommand) p.buildHint = '';
    }
    if (typeof x.flashCommand === 'string') {
      p.flashCommand = x.flashCommand.trim();
      p.userEdited = { ...(p.userEdited || {}), flashCommand: true };
    }
    if (typeof x.notes === 'string') p.notes = x.notes;
    /* 多配置（P1-3）：board × build type，每个配置可带独立构建目录/命令/产物/编译数据库 */
    if (Array.isArray(x.configurations)) {
      const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
      p.configurations = x.configurations.slice(0, 8).map((c) => ({
        name: str(c && c.name, 60),
        board: str(c && c.board, 60),
        build_type: str(c && c.build_type, 20),
        build_dir: str(c && c.build_dir, 200),
        command: str(c && c.command, 500),
        artifact: str(c && c.artifact, 300),
        compiledb: str(c && c.compiledb, 300),
      })).filter((c) => c.name);
      p.userEdited = { ...(p.userEdited || {}), configurations: true };
    }
    if (x.serial && typeof x.serial === 'object') {
      p.serial = { ...(p.serial || {}), ...x.serial };
      if (x.serial.baud !== undefined) p.serial.baud = Number(x.serial.baud) || 115200;
    }
    p.updatedAt = new Date().toISOString();
    s.projects[s.current] = p;
    write();
    return withArtifacts(p);
  }

  function listRecent() {
    const s = read();
    return Object.values(s.projects || {})
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .map((p) => ({ dir: p.dir, name: p.name || path.basename(p.dir), kind: p.kind, kindLabel: p.kindLabel, mcu: p.mcu || '' }));
  }

  function removeRecent(dir) {
    const s = read();
    const target = String(dir || '');
    if (target && s.projects[target]) {
      delete s.projects[target];
      if (s.current === target) s.current = '';
      write();
    }
    return listRecent();
  }

  function refreshArtifacts(dir) {
    const s = read();
    const target = dir || s.current;
    if (!target) return [];
    const p = s.projects[target];
    if (!p) return [];
    return withArtifacts(p, true).artifacts;
  }

  return { open, redetect, getCurrent, updateCurrent, listRecent, removeRecent, refreshArtifacts, read };
}

/* ------------------------------ 文件工具（供 Agent 使用） ------------------------------ */
function sha256File(file) {
  const h = crypto.createHash('sha256');
  const buf = fs.readFileSync(file);
  h.update(buf);
  return h.digest('hex');
}

module.exports = {
  detectProject, createProjectStore, detectToolchains, scanArtifacts,
  safeReaddir, readText, walk, sha256File, parseSizeToKb,
  findUv4, findKeilFor, hasKeilC51, kbNumber, collectKeilRoots, inspectKeilRoot, DETECT_VERSION,
};
