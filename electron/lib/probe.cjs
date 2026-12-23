/* 持久化探针会话：基于 OpenOCD TCL-RPC（tcl port）实现低延迟目标访问。
 * 支撑「示波器 / 内存访问 / 实时变量 / RTT / 寄存器」与 Agent 调试工具。
 * 协议：向 TCL 端口发送命令文本 + 0x1a 结束符，读取结果直到 0x1a。
 * 所有命令用 Tcl catch 包裹，失败时返回统一前缀，避免把错误文本当数据。 */
const net = require('net');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const elfLib = require('./elf.cjs');
const chips = require('./chips.cjs');

const ERR_PREFIX = '__EA_ERR__';

function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(Math.round(n), lo), hi);
}

/** 从工程里找最新 ELF/AXF 产物 */
function findElf(projectStore, project) {
  try {
    const arts = (projectStore && projectStore.refreshArtifacts && project && project.dir)
      ? (projectStore.refreshArtifacts(project.dir) || [])
      : ((project && project.artifacts) || []);
    const hit = arts.find((a) => a && (a.ext === 'elf' || a.ext === 'axf' || a.ext === 'out'));
    if (!hit) return '';
    const abs = hit.absPath || (project && project.dir ? path.join(project.dir, hit.path) : '');
    return abs && fs.existsSync(abs) ? abs : '';
  } catch (_e) { return ''; }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function findOpenOcd() {
  const w = elfLib.which('openocd');
  if (w) return w;
  const cands = [];
  if (process.platform === 'win32') {
    for (const r of ['E:\\', 'C:\\', 'D:\\']) cands.push(`${r}OpenOCD0.12.0\\bin\\openocd.exe`);
    for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) cands.push(path.join(pf, 'OpenOCD', 'bin', 'openocd.exe'));
  } else {
    cands.push('/usr/bin/openocd', '/usr/local/bin/openocd', '/opt/homebrew/bin/openocd');
  }
  return cands.find((p) => { try { return fs.existsSync(p); } catch (_e) { return false; } }) || '';
}

/** 在已安装 OpenOCD 的 scripts/target 目录里按 MCU 名称猜测 target 脚本（chips 映射缺失时兜底） */
function guessOpenOcdTargetScript(mcu) {
  const mcuRaw = String(mcu || '').trim();
  if (!mcuRaw) return '';
  const bin = findOpenOcd();
  if (!bin) return '';
  const base = path.resolve(path.dirname(bin), '..');
  const dirs = [
    path.join(base, 'share', 'openocd', 'scripts', 'target'),
    path.join(base, 'scripts', 'target'),
    path.join(path.dirname(bin), 'scripts', 'target'),
  ];
  const dir = dirs.find((d) => { try { return fs.existsSync(d); } catch (_e) { return false; } });
  if (!dir) return '';
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.cfg$/i.test(f)); } catch (_e) { return ''; }
  const m = mcuRaw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!m) return '';
  const cands = [];
  const push = (s) => { if (s && s.length >= 3 && !cands.includes(s)) cands.push(s); };
  push(m);
  const stm = m.match(/^(stm32[a-z])[a-z]?(\d)(\d{2})/); // stm32f407 -> stm32f4x / stm32f407
  if (stm) {
    push(`${stm[1]}${stm[2]}${stm[3]}`);
    push(`${stm[1]}${stm[2]}x`);
    push(`${stm[1]}${stm[2]}${stm[3]}x`);
  }
  const esp = m.match(/^(esp32[a-z0-9]*)/);
  if (esp) push(esp[1]);
  for (let len = Math.min(m.length, 12); len >= 4; len--) push(m.slice(0, len));
  const norm = (s) => s.toLowerCase().replace(/\.cfg$/, '');
  // 1) 精确/前缀匹配；2) 去掉末尾 x 的通配匹配
  for (const c of cands) {
    const hit = files.find((f) => norm(f) === c) || files.find((f) => norm(f).startsWith(c));
    if (hit) return `target/${hit}`;
  }
  for (const c of cands) {
    const stem = c.replace(/x$/, '');
    if (stem.length < 4) continue;
    const hit = files.find((f) => {
      const n = norm(f);
      return n.startsWith(stem) && (n.length === stem.length || n[stem.length] === 'x' || /^\d/.test(n[stem.length] || ''));
    });
    if (hit) return `target/${hit}`;
  }
  return '';
}

function normCfg(name, kind) {
  const s = String(name || '').trim();
  if (!s) return '';
  if (/\.cfg$/i.test(s)) return /[\\/]/.test(s) ? s : `${kind}/${s}`;
  return `${kind}/${s}.cfg`;
}

/** 解析 OpenOCD mdw/mdh/mdb 输出（capture 返回的文本） */
function parseMemRows(text, width) {
  const w = [8, 16, 32].includes(Number(width)) ? Number(width) : 32;
  const rows = [];
  const values = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    const m = line.match(/^(0x[0-9a-fA-F]+):\s*(.+)$/);
    if (!m) continue;
    const addr = parseInt(m[1], 16) >>> 0;
    const tokens = m[2].trim().split(/\s+/).filter(Boolean);
    const vals = [];
    for (const t of tokens) {
      if (w === 8) {
        // mdb 输出可能是 2 位十六进制一字节
        if (/^[0-9a-fA-F]{1,2}$/.test(t)) vals.push(parseInt(t, 16));
        else if (/^[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0) {
          for (let i = 0; i < t.length; i += 2) vals.push(parseInt(t.slice(i, i + 2), 16));
        }
      } else if (/^[0-9a-fA-F]+$/.test(t)) {
        vals.push(parseInt(t, 16) >>> 0);
      }
    }
    if (!vals.length) continue;
    rows.push({ address: addr, address_hex: '0x' + addr.toString(16).toUpperCase(), values: vals });
    for (const v of vals) values.push(v);
  }
  return { rows, values };
}

function decodeValue(u32, type) {
  const u = Number(u32) >>> 0;
  switch (String(type || 'u32')) {
    case 'u8': return u & 0xff;
    case 'i8': return (u & 0xff) << 24 >> 24;
    case 'u16': return u & 0xffff;
    case 'i16': return (u & 0xffff) << 16 >> 16;
    case 'i32': return u | 0;
    case 'f32': {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(u, 0);
      const f = b.readFloatLE(0);
      return Number.isFinite(f) ? f : 0;
    }
    default: return u;
  }
}

function widthOfType(type) {
  const t = String(type || 'u32');
  if (t === 'u8' || t === 'i8') return 8;
  if (t === 'u16' || t === 'i16') return 16;
  return 32;
}

function createProbe({ getProject, projectStore, onStatus }) {
  let child = null;
  let sock = null;
  let childExited = true;
  let sessionReady = false;
  let currentConfig = null;
  let openocdVersion = '';
  let lastError = '';
  let lastHint = '';
  let logLines = [];
  let sockBuf = '';
  let pending = null;
  let chain = Promise.resolve();
  let startingPromise = null;
  let stopping = false;

  function emitStatus() {
    if (!onStatus) return;
    try { onStatus(status()); } catch (_e) { /* ignore */ }
  }

  function status() {
    return {
      running: !!(child && !childExited),
      ready: !!(sessionReady && sock && !sock.destroyed),
      config: currentConfig,
      version: openocdVersion || '',
      error: lastError || '',
      hint: lastHint || '',
      logTail: logLines.slice(-12),
    };
  }

  /** 选择 OpenOCD 配置：显式 openocd_cfg > 显式 interface/target > 工程 openocd.cfg > 按 MCU 自动映射 */
  function resolveConfig(project, opts) {
    const o = opts || {};
    const speed = clampInt(o.speed, 100, 20000, 1000);
    const cwd = project && project.dir ? project.dir : process.cwd();
    const ifaceIn = String(o.interface || '').trim();
    const targetIn = String(o.target || '').trim();
    if (o.openocd_cfg) {
      const abs = path.resolve(cwd, o.openocd_cfg);
      if (!fs.existsSync(abs)) return { error: 'openocd_cfg 不存在: ' + o.openocd_cfg };
      return { cwd, speed, argsPrefix: ['-f', abs], config: { interface: '', target: o.openocd_cfg, speed, source: 'openocd 配置 ' + o.openocd_cfg } };
    }
    if (ifaceIn || targetIn) {
      const itf = normCfg(ifaceIn || 'stlink', 'interface');
      if (!targetIn) {
        return { error: '指定了 interface 但缺少 target 脚本', hint: '再填一个 target（如 target/stm32f4x.cfg），或清空 interface 使用按 MCU 自动映射。' };
      }
      const t = normCfg(targetIn, 'target');
      return { cwd, speed, argsPrefix: ['-f', itf, '-f', t], config: { interface: itf.replace(/^interface\//, '').replace(/\.cfg$/, ''), target: t, speed, source: `${itf} + ${t}` } };
    }
    if (project && project.dir) {
      const projCfg = path.join(project.dir, 'openocd.cfg');
      if (fs.existsSync(projCfg)) {
        return { cwd, speed, argsPrefix: ['-f', 'openocd.cfg'], config: { interface: '', target: 'openocd.cfg', speed, source: '工程 openocd.cfg' } };
      }
    }
    const chip = chips.lookup(project && project.mcu);
    const dh = chips.debugHints(chip, {});
    const autoTarget = (dh && dh.openocd_target ? String(dh.openocd_target) : '') || guessOpenOcdTargetScript(project && project.mcu);
    if (!autoTarget) {
      return { error: '无法自动确定 OpenOCD target 脚本', hint: '请在连接栏填写 target（如 target/stm32f4x.cfg），或在工程目录放一个 openocd.cfg；也可先 chip_info 核对 MCU 型号。' };
    }
    const t = normCfg(autoTarget, 'target');
    const itf = normCfg('stlink', 'interface');
    return { cwd, speed, argsPrefix: ['-f', itf, '-f', t], config: { interface: 'stlink', target: t, speed, source: `${itf} + ${t}（按 MCU 自动映射）` } };
  }

  function clearSock() {
    const s = sock;
    sock = null;
    sessionReady = false;
    if (s) { try { s.removeAllListeners(); s.destroy(); } catch (_e) { /* ignore */ } }
    if (pending) {
      const p = pending;
      pending = null;
      try { p.reject(new Error(lastError || '探针连接已断开')); } catch (_e) { /* ignore */ }
    }
    sockBuf = '';
  }

  function killChild() {
    const c = child;
    child = null;
    childExited = true;
    if (c) {
      try { c.removeAllListeners(); c.kill(); } catch (_e) { /* ignore */ }
    }
  }

  async function stopInternal(emit) {
    stopping = true;
    clearSock();
    killChild();
    sessionReady = false;
    if (emit) { lastError = ''; lastHint = ''; }
    if (emit) emitStatus();
    stopping = false;
    return { ok: true, ...status() };
  }

  function attachSocket(s) {
    sock = s;
    s.setEncoding('utf8');
    s.on('data', (chunk) => {
      sockBuf += chunk;
      let idx;
      while ((idx = sockBuf.indexOf('\x1a')) >= 0) {
        const res = sockBuf.slice(0, idx);
        sockBuf = sockBuf.slice(idx + 1);
        const p = pending;
        pending = null;
        if (p) {
          clearTimeout(p.timer);
          const text = String(res == null ? '' : res);
          if (text.startsWith(ERR_PREFIX)) p.reject(new Error(text.slice(ERR_PREFIX.length).trim() || 'OpenOCD 命令执行失败'));
          else p.resolve(text);
        }
      }
    });
    s.on('error', (e) => { lastError = '探针连接错误：' + String(e && e.message ? e.message : e); });
    s.on('close', () => {
      if (sock === s) {
        clearSock();
        if (!stopping) {
          childExited = true;
          killChild();
          if (!lastError) lastError = '探针会话已断开（OpenOCD 进程退出或目标掉线）';
          emitStatus();
        }
      }
    });
  }

  function tcl(cmd, timeoutMs) {
    const run = () => new Promise((resolve, reject) => {
      if (!sock || sock.destroyed) { reject(new Error('探针会话未连接（先连接目标）')); return; }
      const to = clampInt(timeoutMs, 300, 60000, 5000);
      const wrapped = `if {[catch {${cmd}} __ea_r]} {string cat "${ERR_PREFIX}" $__ea_r} else {set __ea_r}`;
      const timer = setTimeout(() => {
        pending = null;
        lastError = '探针命令超时：' + String(cmd).slice(0, 80);
        lastHint = '目标可能处于低功耗/异常状态或总线被占用；已断开探针会话，请检查后重新连接。';
        clearSock();
        killChild();
        emitStatus();
        reject(new Error(lastError));
      }, to);
      pending = { resolve, reject, timer };
      try {
        sock.write(wrapped + '\x1a');
      } catch (e) {
        clearTimeout(timer);
        pending = null;
        reject(new Error(String(e && e.message ? e.message : e)));
      }
    });
    const next = chain.then(run, run);
    chain = next.catch(() => { /* keep chain alive */ });
    return next;
  }

  function connectTcl(port, deadline) {
    return new Promise((resolve, reject) => {
      let done = false;
      const attempt = () => {
        if (done) return;
        if (Date.now() > deadline) { done = true; reject(new Error('TCL 端口连接超时')); return; }
        if (childExited) { done = true; reject(new Error('OpenOCD 已退出')); return; }
        const s = net.connect(port, '127.0.0.1');
        s.once('connect', () => {
          if (done) { s.destroy(); return; }
          done = true;
          s.removeAllListeners('error');
          resolve(s);
        });
        s.once('error', () => {
          try { s.destroy(); } catch (_e) { /* ignore */ }
          if (!done) setTimeout(attempt, 120);
        });
      };
      attempt();
    });
  }

  async function start(opts) {
    const o = opts || {};
    if (startingPromise) { try { await startingPromise; } catch (_e) { /* ignore */ } }
    if (status().ready && !o.force) return { ok: true, ...status() };
    const run = (async () => {
      await stopInternal(false);
      lastError = '';
      lastHint = '';
      const project = getProject ? getProject() : null;
      const sel = resolveConfig(project, o);
      if (sel.error) {
        lastError = sel.error;
        lastHint = sel.hint || '';
        emitStatus();
        return { ok: false, error: sel.error, hint: sel.hint || undefined, ...status() };
      }
      const ocd = findOpenOcd();
      if (!ocd) {
        lastError = '未找到 openocd 可执行文件';
        lastHint = '安装 OpenOCD 0.11+ 并加入 PATH（或放到 E:\\OpenOCD0.12.0\\bin），然后重新连接。';
        emitStatus();
        return { ok: false, error: lastError, hint: lastHint, ...status() };
      }
      const tclPort = await getFreePort();
      const args = [...sel.argsPrefix, '-c', `tcl port ${tclPort}; gdb port disabled; telnet port disabled; adapter speed ${sel.speed}; init`];
      logLines = [];
      childExited = false;
      let c;
      try {
        c = spawn(ocd, args, { cwd: sel.cwd, windowsHide: true });
      } catch (e) {
        lastError = '启动 OpenOCD 失败：' + String(e && e.message ? e.message : e);
        emitStatus();
        return { ok: false, error: lastError, ...status() };
      }
      child = c;
      const pushLog = (buf) => {
        for (const line of String(buf || '').split(/\r?\n/)) {
          const t = line.trim();
          if (t) logLines.push(t.slice(0, 300));
        }
        if (logLines.length > 120) logLines = logLines.slice(-120);
      };
      c.stdout.on('data', (d) => pushLog(d));
      c.stderr.on('data', (d) => pushLog(d));
      c.on('error', (e) => {
        childExited = true;
        if (!stopping) { lastError = 'OpenOCD 运行出错：' + String(e && e.message ? e.message : e); emitStatus(); }
      });
      c.on('exit', (code) => {
        childExited = true;
        if (sock) { clearSock(); }
        if (!stopping) {
          if (!lastError) {
            const errLine = logLines.find((l) => /^Error:/i.test(l)) || logLines[logLines.length - 1] || `OpenOCD 退出码 ${code}`;
            lastError = errLine.replace(/^Error:\s*/i, '').slice(0, 200);
            lastHint = '连接失败常见原因：探针未插/驱动未装、目标未供电、SWDIO/SWCLK/GND/VTref 接线、interface 或 target 脚本不匹配。可先 probe_list 查看探针。';
          }
          emitStatus();
        }
        if (child === c) child = null;
      });

      const timeoutMs = clampInt(o.timeout_ms, 2000, 30000, 9000);
      let s;
      try {
        s = await connectTcl(tclPort, Date.now() + timeoutMs);
      } catch (e) {
        const errLine = (logLines.find((l) => /^Error:/i.test(l)) || '').replace(/^Error:\s*/i, '');
        lastError = errLine || String(e && e.message ? e.message : e) || '无法连接 OpenOCD TCL 端口';
        lastHint = '连接失败常见原因：探针未插/驱动未装、目标未供电、SWDIO/SWCLK/GND/VTref 接线、interface 或 target 脚本不匹配。可先 probe_list 查看探针。';
        await stopInternal(false);
        emitStatus();
        return { ok: false, error: lastError, hint: lastHint, logTail: logLines.slice(-10), ...status() };
      }
      attachSocket(s);
      currentConfig = sel.config;
      try {
        const v = await tcl('ocd_version', 3000);
        openocdVersion = String(v || '').split(/\r?\n/)[0].trim().slice(0, 120);
        sessionReady = true;
        emitStatus();
        return { ok: true, ...status() };
      } catch (e) {
        lastError = 'OpenOCD 握手失败：' + String(e && e.message ? e.message : e);
        await stopInternal(false);
        emitStatus();
        return { ok: false, error: lastError, logTail: logLines.slice(-10), ...status() };
      }
    })();
    startingPromise = run;
    try { return await run; } finally { if (startingPromise === run) startingPromise = null; }
  }

  async function stop() {
    stopping = false;
    return stopInternal(true);
  }

  /* ------------------------------ 内存读写 ------------------------------ */
  async function readMem(addr, width, count) {
    const w = [8, 16, 32].includes(Number(width)) ? Number(width) : 32;
    const n = clampInt(count, 1, 4096, 4);
    const word = w === 8 ? 'mdb' : w === 16 ? 'mdh' : 'mdw';
    const text = await tcl(`capture "${word} 0x${(addr >>> 0).toString(16)} ${n}"`, 6000);
    return parseMemRows(text, w).values;
  }

  /** 批量读取多个地址的 32 位字：返回 { [key]: number[] }（一次 TCL 往返，适合示波器/实时变量） */
  async function readManyWords(requests) {
    const list = Array.isArray(requests) ? requests.filter((r) => r && Number.isFinite(Number(r.addr))) : [];
    if (!list.length) return {};
    const chunks = [];
    list.forEach((r, i) => {
      const cnt = clampInt(r.count, 1, 64, 1);
      // 用 | 分隔每次 capture，避免 TCL list 转义问题
      chunks.push(`set __ea_s [capture "mdw 0x${(Number(r.addr) >>> 0).toString(16)} ${cnt}"]; append __ea_all $__ea_s "|"`);
    });
    const script = `set __ea_all ""; ${chunks.join('; ')}; set __ea_all`;
    const text = await tcl(script, 6000);
    const parts = String(text || '').split('|');
    const out = {};
    list.forEach((r, i) => {
      out[r.key != null ? r.key : i] = parseMemRows(parts[i] || '', 32).values;
    });
    return out;
  }

  /** 按类型批量采样：items = [{ key, address, type }]，一次 TCL 往返返回已解码值 */
  async function sampleValues(items) {
    const list = Array.isArray(items) ? items.filter((it) => it && Number.isFinite(Number(it.address))) : [];
    if (!list.length) return {};
    const chunks = list.map((it) => {
      const w = widthOfType(it.type);
      const word = w === 8 ? 'mdb' : w === 16 ? 'mdh' : 'mdw';
      return `append __ea_all [capture "${word} 0x${(Number(it.address) >>> 0).toString(16)} 1"] "|"`;
    });
    const text = await tcl(`set __ea_all ""; ${chunks.join('; ')}; set __ea_all`, 6000);
    const parts = String(text || '').split('|');
    const out = {};
    list.forEach((it, i) => {
      const w = widthOfType(it.type);
      const vals = parseMemRows(parts[i] || '', w).values;
      const raw = vals.length ? (w === 8 ? vals[0] & 0xff : w === 16 ? vals[0] & 0xffff : vals[0] >>> 0) : 0;
      out[it.key != null ? it.key : i] = decodeValue(raw, it.type);
    });
    return out;
  }

  async function writeMem(addr, width, values, opts) {
    const w = [8, 16, 32].includes(Number(width)) ? Number(width) : 32;
    const word = w === 8 ? 'mwb' : w === 16 ? 'mwh' : 'mww';
    const step = w / 8;
    const vals = (Array.isArray(values) ? values : [values]).map((v) => Number(v) >>> 0);
    if (!vals.length) throw new Error('没有要写入的值');
    const cmds = vals.map((v, i) => `${word} 0x${((addr >>> 0) + i * step).toString(16)} 0x${v.toString(16)}`);
    await tcl(cmds.join('; '), 6000);
    const verify = !(opts && opts.verify === false);
    const back = verify ? await readMem(addr, w, vals.length) : [];
    return { readback: back };
  }

  /* ------------------------------ 寄存器 / 内核控制 ------------------------------ */
  async function registers() {
    const text = await tcl('capture "reg"', 5000);
    const regs = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const m = line.match(/^(?:\((\d+)\)\s+)?([A-Za-z_][\w.]*)\s*(?:\([^)]*\))?\s*[:=]\s*(0x[0-9a-fA-F]+|\d+)/);
      if (!m) continue;
      const valRaw = m[3];
      const num = /^0x/i.test(valRaw) ? parseInt(valRaw, 16) : Number(valRaw);
      if (!Number.isFinite(num)) continue;
      regs.push({ name: m[2], value: num >>> 0, hex: '0x' + (num >>> 0).toString(16).toUpperCase().padStart(8, '0') });
    }
    return regs;
  }

  async function control(action) {
    const a = String(action || '').toLowerCase();
    const map = {
      halt: 'halt',
      resume: 'resume',
      reset_run: 'reset run',
      reset_halt: 'reset halt',
      reset_init: 'reset init',
    };
    const cmd = map[a];
    if (!cmd) throw new Error('未知 action: ' + action + '（可用 halt / resume / reset_run / reset_halt）');
    const text = await tcl(cmd, 8000);
    return { ok: true, action: a, output: String(text || '').slice(0, 200) };
  }

  /* ------------------------------ 符号辅助 ------------------------------ */
  function listSymbols(query) {
    const p = getProject ? getProject() : null;
    const elfPath = findElf(projectStore, p);
    if (!elfPath) return { ok: false, symbols: [], error: '没有找到 ELF/AXF 产物（先构建生成调试信息）' };
    try {
      const elf = elfLib.readElf(elfPath);
      const q = String(query || '').trim().toLowerCase();
      const all = elf.symbols
        .filter((s) => s.type === 1 && s.addr > 0 && s.size >= 1 && s.size <= 64)
        .filter((s) => !q || s.name.toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 600)
        .map((s) => ({ name: s.name, addr: (s.addr & ~1) >>> 0, size: s.size }));
      return { ok: true, path: path.basename(elfPath), total: elf.symbols.filter((s) => s.type === 1 && s.addr > 0).length, symbols: all };
    } catch (e) {
      return { ok: false, symbols: [], error: 'ELF 解析失败：' + String(e && e.message ? e.message : e) };
    }
  }

  function resolveSymbol(name) {
    const p = getProject ? getProject() : null;
    const elfPath = findElf(projectStore, p);
    if (!elfPath) throw new Error('没有找到 ELF/AXF 产物：请先构建，或直接传 address');
    const elf = elfLib.readElf(elfPath);
    const n = String(name || '');
    const sym = elf.symbols.find((s) => s.name === n) || elf.symbols.find((s) => s.name.toLowerCase() === n.toLowerCase());
    if (!sym) throw new Error(`ELF 中没有符号 ${n}（可用 symbol_lookup 查找准确名称）`);
    return { name: sym.name, addr: (sym.addr & ~1) >>> 0, size: sym.size, type: elfLib.symTypeName(sym.type) };
  }

  function elfPath() {
    const p = getProject ? getProject() : null;
    return findElf(projectStore, p);
  }

  /* 端口网关占位：便于测试时替换 */
  /** 预览当前工程/参数下 OpenOCD 配置解析结果（不启动进程），用于界面如实显示能否自动识别 */
  function planConfig(opts) {
    const project = getProject ? getProject() : null;
    return resolveConfig(project, opts || {});
  }

  return {
    start, stop, status, tcl,
    readMem, readManyWords, sampleValues, writeMem, registers, control,
    listSymbols, resolveSymbol, elfPath, findOpenOcd, planConfig,
    parseMemRows, decodeValue, widthOfType, getFreePort,
  };
}

module.exports = { createProbe, parseMemRows, decodeValue, widthOfType, findOpenOcd, getFreePort, guessOpenOcdTargetScript };
