/* 调试后端适配器：GDB/MI（Machine Interface）常驻会话。
 * 需要先有一个 gdbserver 端点（OpenOCD gdb port / pyOCD gdbserver / probe-rs gdb），
 * 本适配器只负责用 MI 驱动 gdb，不自己起 gdbserver。
 * 能力最接近“源码级调试”：寄存器、内存、断点、观察点、栈回溯、表达式求值（DWARF）。 */
const fs = require('fs');
const path = require('path');
const elfLib = require('../../elf.cjs');
const { spawn } = require('child_process');

function unescapeMi(s) {
  return String(s || '').replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\\\/g, '\\');
}

/** 从 MI 的 c-string 结果里取出 console 文本 */
function consoleTextOf(line) {
  const m = String(line || '').match(/^~"(.*)"$/);
  return m ? unescapeMi(m[1]) : '';
}

/** 解析 MI 结果里的 {name="value",...} 列表（用于 register-values / memory / breakpoints） */
function parseNamedTuples(text) {
  const out = [];
  const re = /\{([^{}]*)\}/g;
  let m;
  const src = String(text || '');
  while ((m = re.exec(src))) {
    const obj = {};
    const kv = /(\w+)="((?:[^"\\]|\\.)*)"/g;
    let p;
    while ((p = kv.exec(m[1]))) obj[p[1]] = unescapeMi(p[2]);
    if (Object.keys(obj).length) out.push(obj);
  }
  return out;
}

function createGdbMiAdapter({ getProject, getElfPath }) {
  const capabilities = [
    'memory_read', 'memory_write', 'registers', 'halt', 'resume', 'step',
    'reset', 'breakpoint', 'watchpoint', 'symbols', 'backtrace', 'evaluate',
  ];
  let child = null;
  let connected = false;
  let info = {};
  let seq = 0;
  let pending = null;
  let buf = '';
  let consoleBuf = [];
  let regNames = null;
  let lastError = '';
  let lastStop = null;

  function gdbBin(explicit) {
    if (explicit) return String(explicit);
    for (const c of ['arm-none-eabi-gdb', 'gdb-multiarch', 'gdb']) {
      const w = elfLib.which(c);
      if (w) return w;
    }
    return '';
  }

  function elfOf(opts) {
    if (opts && opts.elf) return path.resolve(String(opts.elf));
    try {
      if (typeof getElfPath === 'function') {
        const p = getElfPath();
        if (p && fs.existsSync(p)) return p;
      }
    } catch (_e) { /* ignore */ }
    return '';
  }

  function handleLine(line) {
    const txt = String(line || '');
    if (!txt) return;
    const t = consoleTextOf(txt);
    if (t) {
      consoleBuf.push(t);
      if (consoleBuf.length > 200) consoleBuf = consoleBuf.slice(-200);
    }
    if (txt.startsWith('*stopped')) {
      const reason = (txt.match(/reason="([^"]+)"/) || [])[1] || '';
      const frame = (txt.match(/frame=\{([^}]*)\}/) || [])[1] || '';
      const file = (frame.match(/file="([^"]+)"/) || [])[1] || '';
      const fn = (frame.match(/func="([^"]+)"/) || [])[1] || '';
      const lineNo = Number((frame.match(/line="(\d+)"/) || [])[1]) || 0;
      lastStop = { reason, file, function: fn, line: lineNo, raw: txt.slice(0, 400) };
    }
    const m = txt.match(/^(\d+)\^(done|error|running|connected|exit)(.*)$/);
    if (m && pending && Number(m[1]) === pending.token) {
      const p = pending;
      pending = null;
      const rest = m[3] || '';
      if (m[2] === 'error') {
        const msg = (rest.match(/msg="((?:[^"\\]|\\.)*)"/) || [])[1] || rest;
        p.reject(new Error(unescapeMi(msg) || 'gdb MI 命令失败'));
      } else {
        p.resolve({ state: m[2], body: rest, console: consoleBuf.slice(-20).join('') });
      }
    }
  }

  function attach() {
    const c = child;
    if (!c) return;
    c.stdout.setEncoding('utf8');
    c.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        handleLine(line);
      }
    });
    c.stderr.setEncoding('utf8');
    c.stderr.on('data', (chunk) => { lastError = String(chunk || '').trim().slice(0, 300) || lastError; });
    c.on('exit', (code) => {
      connected = false;
      if (pending) {
        const p = pending;
        pending = null;
        p.reject(new Error(`gdb 已退出（code ${code}）`));
      }
    });
  }

  function mi(cmd, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!child || !connected) { reject(new Error('gdb 会话未连接')); return; }
      const token = ++seq;
      const to = Math.min(Math.max(Number(timeoutMs) || 8000, 500), 60000);
      const timer = setTimeout(() => {
        if (pending && pending.token === token) {
          pending = null;
          reject(new Error('gdb MI 命令超时：' + String(cmd).slice(0, 80)));
        }
      }, to);
      pending = {
        token,
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      };
      try {
        child.stdin.write(`${token}${cmd}\n`);
      } catch (e) {
        clearTimeout(timer);
        pending = null;
        reject(new Error(String(e && e.message ? e.message : e)));
      }
    });
  }

  async function connect(opts) {
    const o = opts || {};
    const server = String(o.gdb_server || o.target || '').trim();
    if (!server) {
      return {
        ok: false,
        error: 'gdb-mi 后端需要 gdbserver 端点',
        hint: '先启动一个 gdb server（OpenOCD 的 gdb port、pyocd gdbserver、或 probe-rs gdb），再传 gdb_server="localhost:3333"。KittyBro 内置探针会话为降低占用默认关闭 gdb port。',
      };
    }
    const bin = gdbBin(o.gdb_path);
    if (!bin) return { ok: false, error: '未找到 gdb', hint: '安装 Arm GNU Toolchain（arm-none-eabi-gdb）或 gdb-multiarch。' };
    const elf = elfOf(o);
    const args = ['--interpreter=mi2', '-q', '-nx'];
    if (elf) args.push(elf);
    try {
      child = spawn(bin, args, { windowsHide: true });
    } catch (e) {
      return { ok: false, error: '启动 gdb 失败：' + String(e && e.message ? e.message : e) };
    }
    connected = true;
    attach();
    try {
      const r = await mi(`-target-select extended-remote ${server}`, 12000);
      info = { adapter: 'gdb-mi', gdb: bin, server, elf: elf ? path.basename(elf) : '', target: r.console.slice(-400) };
      return { ok: true, ...status() };
    } catch (e) {
      lastError = String(e && e.message ? e.message : e);
      connected = false;
      try { child.kill(); } catch (_e) { /* ignore */ }
      child = null;
      return { ok: false, error: '连接 gdbserver 失败：' + lastError, hint: '确认 gdbserver 已启动且端口正确（OpenOCD: gdb_port 3333）。' };
    }
  }

  async function disconnect() {
    connected = false;
    const c = child;
    child = null;
    if (c) {
      try { c.stdin.write('1-target-detach\n'); } catch (_e) { /* ignore */ }
      try { c.stdin.write('2-gdb-exit\n'); } catch (_e) { /* ignore */ }
      setTimeout(() => { try { c.kill(); } catch (_e) { /* ignore */ } }, 400);
    }
    return { ok: true };
  }

  function status() {
    return { backend: 'gdb-mi', connected, capabilities, info, error: lastError, last_stop: lastStop, hint: '' };
  }

  async function readMemory(addr, len) {
    const n = Math.max(1, Math.min(Number(len) || 4, 4096));
    const r = await mi(`-data-read-memory-bytes 0x${(Number(addr) >>> 0).toString(16)} ${n}`, 12000);
    const tuple = parseNamedTuples(r.body)[0] || {};
    const hex = String(tuple.contents || '');
    if (!/^[0-9a-fA-F]+$/.test(hex)) return { ok: false, error: 'gdb 内存读取结果无法解析', raw: r.body.slice(0, 200) };
    const bytes = [];
    for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
    return { ok: true, bytes: bytes.slice(0, n) };
  }

  async function writeMemory(addr, width, values) {
    const w = [8, 16, 32].includes(Number(width)) ? Number(width) : 32;
    // Cortex-M 默认小端：把每个值按字节逆序拼成写入载荷
    const hex = values.map((v) => {
      const n = Number(v) >>> 0;
      const bytes = [];
      for (let i = 0; i < w / 8; i++) bytes.push(((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0'));
      return bytes.join('');
    }).join('');
    const r = await mi(`-data-write-memory-bytes 0x${(Number(addr) >>> 0).toString(16)} ${hex}`, 12000);
    const back = await readMemory(addr, w / 8 * values.length).catch(() => ({ ok: false, bytes: [] }));
    return { ok: r.state === 'done', bytes_sent: values.length, readback: back.ok ? back.bytes : [] };
  }

  async function ensureRegNames() {
    if (regNames) return regNames;
    const r = await mi('-data-list-register-names', 8000);
    const m = String(r.body || '').match(/register-names=\[([^\]]*)\]/);
    const body = m ? m[1] : '';
    regNames = [];
    const re = /"((?:[^"\\]|\\.)*)"/g;
    let p;
    while ((p = re.exec(body))) regNames.push(unescapeMi(p[1]));
    return regNames;
  }

  async function readRegisters(names) {
    const list = await ensureRegNames();
    const r = await mi('-data-list-register-values x', 10000);
    const tuples = parseNamedTuples(r.body);
    const regs = [];
    for (const t of tuples) {
      const idx = Number(t.number);
      const raw = String(t.value || '');
      const value = /^0x[0-9a-fA-F]+$/.test(raw) ? parseInt(raw, 16) >>> 0 : Number(raw) >>> 0;
      regs.push({ name: list[idx] || `r${idx}`, value, hex: '0x' + value.toString(16).toUpperCase().padStart(8, '0') });
    }
    const want = Array.isArray(names) ? names.map((n) => String(n).toLowerCase()) : [];
    return { ok: true, registers: want.length ? regs.filter((x) => want.includes(String(x.name).toLowerCase())) : regs };
  }

  async function halt() { const r = await mi('-exec-interrupt', 10000); return { ok: true, output: r.console.slice(-200) }; }
  async function resume() { await mi('-exec-continue', 4000).catch((e) => { if (!/running/i.test(String(e && e.message))) throw e; }); return { ok: true }; }
  async function step() { const r = await mi('-exec-step-instruction', 10000); return { ok: true, stop: lastStop, output: r.console.slice(-200) }; }

  async function reset(kind) {
    const cmd = kind === 'halt' ? 'monitor reset halt' : 'monitor reset run';
    try {
      const r = await mi(`-interpreter-exec console "${cmd}"`, 12000);
      return { ok: true, action: kind === 'halt' ? 'reset_halt' : 'reset_run', output: r.console.slice(-200) };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e), hint: 'monitor 命令依赖 gdbserver（OpenOCD 支持）；pyOCD/probe-rs 的 monitor 子集不同，失败时直接复位目标或改用 openocd-tcl。' };
    }
  }

  async function setBreakpoint(bp) {
    const b = bp || {};
    let target = '';
    if (b.symbol) target = String(b.symbol);
    else if (Number.isFinite(Number(b.addr))) target = `*0x${(Number(b.addr) >>> 0).toString(16)}`;
    if (!target) throw new Error('断点需要 symbol 或 addr');
    const extra = [b.condition ? `-c "${String(b.condition).replace(/"/g, '\\"')}"` : '', b.hitCount ? `-i ${Number(b.hitCount)}` : ''].filter(Boolean).join(' ');
    const hw = String(b.kind || 'hw') === 'sw' ? '' : '-h';
    const r = await mi(`-break-insert ${hw} ${extra} ${target}`.replace(/\s+/g, ' ').trim(), 10000);
    const t = parseNamedTuples(r.body)[0] || {};
    return { ok: true, number: t.number || '', addr: t.addr || '', target };
  }

  async function setWatchpoint(wp) {
    const w = wp || {};
    const access = String(w.access || 'w');
    const flag = access === 'r' ? '-r' : access === 'rw' ? '-a' : '-w';
    const addr = Number(w.addr);
    if (!Number.isFinite(addr)) throw new Error('观察点需要 addr');
    const r = await mi(`-break-watch ${flag} *0x${(addr >>> 0).toString(16)}`, 10000);
    const t = parseNamedTuples(r.body)[0] || {};
    return { ok: true, number: t.number || '', access };
  }

  async function backtrace(limit) {
    const r = await mi(`-stack-list-frames 0 ${Math.max(1, Math.min(Number(limit) || 16, 64))}`, 10000);
    const frames = parseNamedTuples(r.body).map((x) => ({ level: Number(x.level) || 0, function: x.func || '', file: x.file || '', line: Number(x.line) || 0, addr: x.addr || '' }));
    return { ok: true, frames };
  }

  async function evaluate(expr) {
    const r = await mi(`-data-evaluate-expression "${String(expr).replace(/"/g, '\\"')}"`, 10000);
    const v = (r.body.match(/value="((?:[^"\\]|\\.)*)"/) || [])[1];
    return { ok: v !== undefined, value: v === undefined ? '' : unescapeMi(v) };
  }

  return {
    name: 'gdb-mi',
    label: 'GDB/MI',
    capabilities,
    status, connect, disconnect,
    readMemory, writeMemory, readRegisters,
    halt, resume, reset, step,
    setBreakpoint, setWatchpoint, backtrace, evaluate,
  };
}

module.exports = { createGdbMiAdapter };
