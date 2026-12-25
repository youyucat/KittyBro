/* 构建事实增强（P1-3）：多配置识别、编译数据库位置/生成命令、错误首因所需的最小复现信息。
 * 只读工程文件，不执行构建；真正执行仍由 build_project / diagnose_build 负责。 */
const fs = require('fs');
const path = require('path');

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (_e) { return false; } }
function isFile(p) { try { return fs.statSync(p).isFile(); } catch (_e) { return false; } }
function relOf(base, abs) { try { return path.relative(base, abs).replace(/\\/g, '/'); } catch (_e) { return abs; } }

/** 编译数据库候选路径（工程根 + 常见构建目录） */
function compileDbCandidates(project, buildDir) {
  const dir = project && project.dir ? project.dir : '';
  if (!dir) return [];
  const list = [];
  if (buildDir) list.push(path.resolve(dir, buildDir, 'compile_commands.json'));
  list.push(
    path.join(dir, 'build', 'compile_commands.json'),
    path.join(dir, 'build', 'Debug', 'compile_commands.json'),
    path.join(dir, 'build', 'Release', 'compile_commands.json'),
    path.join(dir, 'compile_commands.json'),
  );
  return [...new Set(list)];
}

function findCompileDb(project, buildDir) {
  const hit = compileDbCandidates(project, buildDir).find((f) => isFile(f));
  return hit || '';
}

/** 生成编译数据库的命令（不执行；approximate 表示 Keil/IAR/CubeIDE 只能给近似 include/宏） */
function compileDbPlan(project, buildDir) {
  const p = project || {};
  const dir = String(buildDir || 'build');
  const kind = String(p.kind || '');
  if (kind === 'platformio') {
    return { path: `.pio/build/<env>/idedata.json`, generate_command: 'pio project init --ide compile-db', approximate: false, note: 'PlatformIO 用 idedata.json 提供每个 env 的编译参数；也可 pio run -t compiledb。' };
  }
  if (kind === 'esp-idf') {
    return { path: `${dir}/compile_commands.json`, generate_command: `idf.py -B ${dir} reconfigure`, approximate: false, note: '需在已 export 的 ESP-IDF 终端执行。' };
  }
  if (kind === 'zephyr') {
    return { path: `${dir}/compile_commands.json`, generate_command: `west build -d ${dir} -t compile_commands`, approximate: false, note: '也可在已有构建目录上 west build --cmake-args=-DCMAKE_EXPORT_COMPILE_COMMANDS=ON。' };
  }
  if (kind === 'cmake') {
    return { path: `${dir}/compile_commands.json`, generate_command: `cmake -S . -B ${dir} -DCMAKE_EXPORT_COMPILE_COMMANDS=ON`, approximate: false, note: '生成后语义层会自动发现（无需重启）。' };
  }
  if (kind === 'keil' || kind === 'iar' || kind === 'stm32cubeide' || kind === 'mcu8051' || kind === 'arduino') {
    return { path: '(不可用)', generate_command: '', approximate: true, note: `${p.kindLabel || kind} 无法产出真实 compile_commands.json：语义层只能用近似 include/宏（confidence=low），结论不能当成编译器事实。` };
  }
  return { path: `${dir}/compile_commands.json`, generate_command: '', approximate: true, note: '未识别构建系统：若能导出 compile_commands.json，放到工程根或 build/ 下即可。' };
}

/** 读取编译数据库条目（最多 limit 条，只保留 file/command/directory） */
function readCompileEntries(project, limit) {
  const file = findCompileDb(project);
  if (!file) return { ok: false, file: '', entries: [], error: '未找到 compile_commands.json' };
  try {
    const st = fs.statSync(file);
    if (st.size > 32 * 1024 * 1024) return { ok: false, file, entries: [], error: 'compile_commands.json 超过 32MB，跳过' };
    const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    const max = Math.max(1, Math.min(Number(limit) || 2000, 20000));
    const entries = (Array.isArray(arr) ? arr : []).slice(0, max).map((e) => ({
      file: String((e && (e.file || e.arguments && e.arguments[e.arguments.length - 1])) || ''),
      command: String((e && (e.command || (Array.isArray(e.arguments) ? e.arguments.join(' ') : ''))) || ''),
      directory: String((e && e.directory) || ''),
    })).filter((e) => e.file && e.command);
    return { ok: true, file, entries, total: Array.isArray(arr) ? arr.length : 0 };
  } catch (e) {
    return { ok: false, file, entries: [], error: String(e && e.message ? e.message : e) };
  }
}

/** 识别多配置：用户显式 configurations 优先，其次按常见构建目录与 PlatformIO env 推断 */
function detectConfigurations(project) {
  const p = project || {};
  const dir = p.dir || '';
  const out = [];
  const push = (name, extra) => {
    const n = String(name || '').trim();
    if (!n || out.some((x) => x.name === n)) return;
    out.push({ name: n, ...extra });
  };
  for (const c of Array.isArray(p.configurations) ? p.configurations : []) {
    push(c.name, {
      board: c.board || '', build_type: c.build_type || '', build_dir: c.build_dir || '',
      command: c.command || '', artifact: c.artifact || '', compiledb: c.compiledb || (c.build_dir ? `${c.build_dir}/compile_commands.json` : ''),
      source: 'user',
    });
  }
  if (dir) {
    const cands = [
      { d: 'build', type: '' },
      { d: path.join('build', 'Debug'), type: 'Debug' },
      { d: path.join('build', 'Release'), type: 'Release' },
      { d: 'Debug', type: 'Debug' },
      { d: 'Release', type: 'Release' },
      { d: path.join('build', 'zephyr'), type: '' },
    ];
    for (const c of cands) {
      if (!isDir(path.join(dir, c.d))) continue;
      const typ = c.type || (p.kind === 'zephyr' ? 'zephyr' : '');
      push(c.d.replace(/\\/g, '/'), { build_type: typ, build_dir: c.d.replace(/\\/g, '/'), compiledb: findCompileDb(p, c.d) ? relOf(dir, findCompileDb(p, c.d)) : '', source: 'detected' });
    }
    if (p.kind === 'platformio') {
      const base = path.join(dir, '.pio', 'build');
      try {
        for (const e of fs.readdirSync(base, { withFileTypes: true })) {
          if (!e.isDirectory()) continue;
          push(e.name, { build_type: 'platformio-env', build_dir: `.pio/build/${e.name}`, compiledb: isFile(path.join(base, e.name, 'idedata.json')) ? `.pio/build/${e.name}/idedata.json` : '', source: 'detected' });
        }
      } catch (_e) { /* ignore */ }
    }
  }
  if (!out.length) {
    const dbPlan = compileDbPlan(p, 'build');
    push('default', { build_type: '', build_dir: 'build', compiledb: dbPlan.approximate ? '' : 'build/compile_commands.json', source: 'default' });
  }
  // 补齐每个配置的产物目录提示
  return out.map((c) => ({
    ...c,
    artifact_hint: c.artifact || (c.build_type ? `${c.build_dir || 'build'}/*.elf` : ''),
    compile_db_exists: c.compiledb ? isFile(path.resolve(dir, c.compiledb)) : false,
  }));
}

module.exports = { compileDbCandidates, findCompileDb, compileDbPlan, readCompileEntries, detectConfigurations, relOf, isFile };
