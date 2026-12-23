/* 编译数据库发现/生成建议（P0-1）。
 * 只读优先：先找现成的 compile_commands.json；找不到时给出“怎么生成”的命令，
 * Keil/IAR 这类无法产出真实编译数据库的工程退化为“近似参数集”，并明确标记 approximate。
 * 不修改用户工程、不执行构建。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { walk } = require('../project.cjs');

const DB_NAME = 'compile_commands.json';
const SOURCE_EXT = new Set(['.c', '.cc', '.cpp', '.cxx', '.c++', '.s', '.S', '.asm']);

function readJsonSafe(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : null;
  } catch (_e) { return null; }
}

function normalizeEntries(raw, dbPath) {
  const dir = path.dirname(dbPath);
  const out = [];
  for (const e of raw || []) {
    if (!e || typeof e !== 'object') continue;
    const file = String(e.file || '');
    if (!file) continue;
    const absFile = path.isAbsolute(file) ? file : path.resolve(e.directory ? String(e.directory) : dir, file);
    let args = Array.isArray(e.arguments) ? e.arguments.map(String) : null;
    if (!args && e.command) args = splitCommand(String(e.command));
    out.push({
      directory: String(e.directory || dir),
      file: absFile,
      arguments: args || [],
      command: e.command ? String(e.command) : (args ? args.join(' ') : ''),
      output: e.output ? String(e.output) : '',
    });
  }
  return out;
}

/* Windows 命令行拆分（引号感知，够用于 -I/-D 抽取；不追求完整 shell 语义） */
function splitCommand(cmd) {
  const out = [];
  let cur = '';
  let q = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) {
      if (ch === q) q = '';
      else cur += ch;
    } else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function detectBuildSystem(project) {
  const dir = project && project.dir ? project.dir : '';
  const kind = String((project && project.kind) || '');
  if (kind === 'esp-idf') return 'esp-idf';
  if (kind === 'zephyr') return 'zephyr';
  if (kind === 'platformio') return 'platformio';
  if (kind === 'cmake') return 'cmake';
  if (kind === 'keil') return 'keil';
  if (kind === 'iar') return 'iar';
  if (kind === 'stm32cubeide') return 'cmake';
  const has = (n) => { try { return fs.existsSync(path.join(dir, n)); } catch (_e) { return false; } };
  if (has('sdkconfig') || has('sdkconfig.defaults') || has('idf_component.yml')) return 'esp-idf';
  if (has('west.yml') || has('prj.conf') || has('CMakeLists.txt') && has('boards')) return 'zephyr';
  if (has('platformio.ini')) return 'platformio';
  if (has('CMakeLists.txt')) return 'cmake';
  try {
    const names = fs.readdirSync(dir);
    if (names.some((n) => /\.uvprojx?$/i.test(n))) return 'keil';
    if (names.some((n) => /\.ewp$/i.test(n))) return 'iar';
  } catch (_e) { /* ignore */ }
  return 'unknown';
}

function generationHint(system) {
  switch (system) {
    case 'cmake': return {
      commands: ['cmake -S . -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON', 'cmake --build build'],
      note: 'CMake 需要 CMAKE_EXPORT_COMPILE_COMMANDS=ON；已有 build 目录时可只重新 configure。',
    };
    case 'platformio': return {
      commands: ['pio run -t compiledb'],
      note: 'PlatformIO 生成 .pio/build/<env>/compile_commands.json；也可用 pio project init --ide compile-db。',
    };
    case 'esp-idf': return {
      commands: ['idf.py reconfigure'],
      note: 'ESP-IDF 配置后会生成 build/compile_commands.json。',
    };
    case 'zephyr': return {
      commands: ['west build -t compile_commands'],
      note: 'Zephyr 在 build/compile_commands.json 生成；也可直接 west build 后查找。',
    };
    case 'keil': return {
      commands: [],
      note: 'Keil .uvprojx 不能产出真实编译数据库：将使用 include/define 近似参数（approximate），语义结论置信度为 low。',
    };
    case 'iar': return {
      commands: [],
      note: 'IAR .ewp 不能产出真实编译数据库：将使用 include/define 近似参数（approximate），语义结论置信度为 low。',
    };
    default: return { commands: [], note: '未识别构建系统：可手动生成 build/compile_commands.json，或设置环境变量 KITTYBRO_COMPILE_COMMANDS 指向它。' };
  }
}

function candidatePaths(projectDir) {
  const out = [];
  const env = process.env.KITTYBRO_COMPILE_COMMANDS || process.env.COMPILE_COMMANDS_PATH || '';
  if (env) {
    out.push(path.isAbsolute(env) ? env : path.resolve(projectDir, env));
    if (fs.existsSync(env) && fs.statSync(env).isDirectory()) out.push(path.join(env, DB_NAME));
  }
  out.push(path.join(projectDir, DB_NAME));
  out.push(path.join(projectDir, 'build', DB_NAME));
  out.push(path.join(projectDir, 'build', 'Debug', DB_NAME));
  out.push(path.join(projectDir, 'build', 'Release', DB_NAME));
  // build/<preset>/compile_commands.json 与 PlatformIO/ESP-IDF/Zephyr 常见位置
  const bases = [path.join(projectDir, 'build'), path.join(projectDir, 'out'), path.join(projectDir, '.pio', 'build'), path.join(projectDir, 'cmake-build-debug')];
  for (const base of bases) {
    let ents = [];
    try { ents = fs.readdirSync(base, { withFileTypes: true }); } catch (_e) { continue; }
    for (const ent of ents) {
      if (!ent.isDirectory()) continue;
      out.push(path.join(base, ent.name, DB_NAME));
    }
  }
  const seen = new Set();
  return out.filter((p) => {
    const k = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function collectDefines(args) {
  const defines = {};
  const list = Array.isArray(args) ? args : [];
  for (let i = 0; i < list.length; i++) {
    const a = String(list[i]);
    let spec = '';
    if (a === '-D' || a === '/D') spec = String(list[i + 1] || '').trim();
    else if (/^-D.+/i.test(a)) spec = a.slice(2);
    else if (/^\/D.+/i.test(a)) spec = a.slice(2);
    if (!spec) continue;
    const eq = spec.indexOf('=');
    const name = eq >= 0 ? spec.slice(0, eq) : spec;
    const value = eq >= 0 ? spec.slice(eq + 1) : '1';
    if (/^[A-Za-z_]\w*$/.test(name)) defines[name] = value;
  }
  return defines;
}

function collectIncludes(args) {
  const out = [];
  const list = Array.isArray(args) ? args : [];
  for (let i = 0; i < list.length; i++) {
    const a = String(list[i]);
    let spec = '';
    if (a === '-I' || a === '/I' || a === '-isystem' || a === '-iquote') spec = String(list[i + 1] || '').trim();
    else if (/^-I.+/i.test(a)) spec = a.slice(2);
    else if (/^\/I.+/i.test(a)) spec = a.slice(2);
    if (spec) out.push(spec);
  }
  return out;
}

/* Keil/IAR 近似数据库：抽取 include/define，并为工程内每个源文件生成一条近似条目 */
function approximateDb(projectDir) {
  let projectFile = '';
  let system = '';
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_e) { return ''; } };
  try {
    const names = fs.readdirSync(projectDir);
    const uv = names.find((n) => /\.uvprojx?$/i.test(n));
    const ewp = names.find((n) => /\.ewp$/i.test(n));
    if (uv) { projectFile = path.join(projectDir, uv); system = 'keil'; }
    else if (ewp) { projectFile = path.join(projectDir, ewp); system = 'iar'; }
  } catch (_e) { /* ignore */ }
  if (!projectFile) return null;
  const text = read(projectFile);
  const includes = [];
  const defines = {};
  if (system === 'keil') {
    const incBlocks = text.match(/<IncludePath>([\s\S]*?)<\/IncludePath>/gi) || [];
    for (const b of incBlocks) {
      const body = b.replace(/<\/?IncludePath>/gi, '');
      for (const p of body.split(';')) {
        const v = p.trim();
        if (v) includes.push(v.replace(/\\/g, '/'));
      }
    }
    const defBlocks = text.match(/<Define>([\s\S]*?)<\/Define>/gi) || [];
    for (const b of defBlocks) {
      const body = b.replace(/<\/?Define>/gi, '').trim();
      for (const p of body.split(/[,\s]+/)) {
        if (!p) continue;
        const eq = p.indexOf('=');
        const name = eq >= 0 ? p.slice(0, eq) : p;
        if (/^[A-Za-z_]\w*$/.test(name)) defines[name] = eq >= 0 ? p.slice(eq + 1) : '1';
      }
    }
  } else {
    // IAR .ewp：CCIncludePath2 / CCDefines 常见节点
    const inc = text.match(/CCIncludePath2[\s\S]*?<\/option>/i);
    if (inc) for (const m of inc[0].matchAll(/<state>([^<]+)<\/state>/gi)) includes.push(m[1].trim().replace(/\\/g, '/'));
    const def = text.match(/CCDefines[\s\S]*?<\/option>/i);
    if (def) for (const m of def[0].matchAll(/<state>([^<]+)<\/state>/gi)) {
      const v = m[1].trim();
      const eq = v.indexOf('=');
      const name = eq >= 0 ? v.slice(0, eq) : v;
      if (/^[A-Za-z_]\w*$/.test(name)) defines[name] = eq >= 0 ? v.slice(eq + 1) : '1';
    }
  }
  let files = [];
  try {
    files = walk(projectDir, {
      maxDepth: 6,
      skipDirs: new Set(['node_modules', '.git', 'build', 'out', 'obj', 'Objects', 'Listings', 'dist', 'release', '.kittybro']),
      fileTest: (name) => SOURCE_EXT.has(path.extname(name).toLowerCase()),
    });
  } catch (_e) { files = []; }
  const cc = 'arm-none-eabi-gcc';
  const argsBase = [cc, ...includes.map((i) => `-I${i}`), ...Object.entries(defines).map(([k, v]) => `-D${k}=${v}`), '-c'];
  const entries = files.slice(0, 2000).map((f) => ({
    directory: projectDir,
    file: f,
    arguments: [...argsBase, f],
    command: [...argsBase, f].join(' '),
    approximate: true,
  }));
  return {
    ok: true,
    path: '',
    dir: projectDir,
    entries,
    approximate: true,
    system,
    projectFile,
    includes,
    defines,
    hint: `${system === 'keil' ? 'Keil .uvprojx' : 'IAR .ewp'} 无法产出真实编译数据库：已抽取 ${includes.length} 个 include 路径、${Object.keys(defines).length} 个宏，语义结果标记 confidence=low。`,
  };
}

/** 发现编译数据库；找不到时返回近似数据库或生成建议（不会抛异常） */
function findCompileDb(project) {
  const projectDir = typeof project === 'string' ? project : (project && project.dir) || '';
  if (!projectDir) return { ok: false, error: '尚未打开工程', entries: [], approximate: false };
  const candidates = candidatePaths(projectDir);
  for (const p of candidates) {
    const raw = readJsonSafe(p);
    if (!raw) continue;
    let st = null;
    try { st = fs.statSync(p); } catch (_e) { st = null; }
    const entries = normalizeEntries(raw, p);
    return {
      ok: true,
      path: p,
      dir: path.dirname(p),
      entries,
      count: entries.length,
      mtime: st ? st.mtimeMs : 0,
      age_s: st ? Math.max(0, Math.round((Date.now() - st.mtimeMs) / 1000)) : null,
      hash: crypto.createHash('sha1').update(contentKey(p, st)).digest('hex').slice(0, 12),
      approximate: false,
      system: detectBuildSystem(project),
      hint: '',
    };
  }
  const approx = approximateDb(projectDir);
  if (approx) return { ...approx, age_s: null, hash: 'approx-' + crypto.createHash('sha1').update(projectDir).digest('hex').slice(0, 10) };
  const system = detectBuildSystem(project);
  const gh = generationHint(system);
  return {
    ok: false,
    error: '未找到 compile_commands.json',
    entries: [],
    approximate: false,
    system,
    hint: gh.note,
    generation: gh.commands,
  };
}

function contentKey(p, st) {
  return `${p}|${st ? st.size : 0}|${st ? st.mtimeMs : 0}`;
}

function isFileInDb(entries, absOrRel, projectDir) {
  const target = path.resolve(projectDir || '', String(absOrRel || ''));
  const norm = (s) => (process.platform === 'win32' ? String(s).toLowerCase() : String(s));
  const t = norm(target);
  return (entries || []).some((e) => norm(e.file) === t);
}

function dbDefines(entries) {
  const merged = {};
  for (const e of entries || []) Object.assign(merged, collectDefines(e.arguments));
  return merged;
}

module.exports = {
  findCompileDb,
  candidatePaths,
  detectBuildSystem,
  generationHint,
  approximateDb,
  collectDefines,
  collectIncludes,
  isFileInDb,
  dbDefines,
  splitCommand,
  SOURCE_EXT,
};
