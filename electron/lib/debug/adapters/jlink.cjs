/* 调试后端适配器：SEGGER J-Link Commander（脚本模式）。
 * 每次操作写一个临时 .jlink 脚本交给 JLink.exe 执行，退出后会话即结束（没有常驻连接）。
 * 所以状态类操作（halt/resume）只在本次脚本内有效，返回里会明确说明。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const elfLib = require('../../elf.cjs');
const { runCli } = require('../cli.cjs');

function findJLink() {
  for (const c of ['JLink.exe', 'JLinkExe', 'JLink', 'JLinkExe.exe']) {
    const w = elfLib.which(c);
    if (w) return w;
  }
  const cands = [];
  if (process.platform === 'win32') {
    for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
      cands.push(path.join(pf, 'SEGGER', 'JLink', 'JLink.exe'));
    }
  } else if (process.platform === 'darwin') {
    cands.push('/Applications/SEGGER/JLink/JLinkExe');
  } else {
    cands.push('/opt/SEGGER/JLink/JLinkExe', '/usr/bin/JLinkExe');
  }
  return cands.find((p) => { try { return fs.existsSync(p); } catch (_e) { return false; } }) || '';
}

function parseMem(text) {
  const bytes = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = raw.trim().match(/^([0-9a-fA-F]{8})\s*=\s*([0-9a-fA-F ]+)$/);
    if (!m) continue;
    for (const t of m[2].trim().split(/\s+/)) if (/^[0-9a-fA-F]{2}$/.test(t)) bytes.push(parseInt(t, 16));
  }
  return bytes;
}

function parseRegs(text) {
  const out = [];
  const re = /\b([A-Z][A-Z0-9]{1,3})\s*=\s*([0-9a-fA-F]{8})\b/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    out.push({ name: m[1], value: parseInt(m[2], 16) >>> 0, hex: '0x' + m[2].toUpperCase() });
  }
  return out;
}

function createJLinkAdapter({ getProject }) {
  const capabilities = ['memory_read', 'memory_write', 'registers', 'halt', 'resume', 'step', 'reset', 'breakpoint', 'flash'];
  let connected = false;
  let chip = '';
  let bin = '';
  let info = {};

  function detect() {
    bin = findJLink();
    if (!bin) return { available: false };
    const v = runCli(bin, ['-NoGui', '1', '-CommandFile', ''], { timeout_ms: 3000 });
    // 版本号不总在固定行；这里只确认可执行文件存在，版本交给首次运行输出
    return { available: true, path: bin, version: String((v.stdout || '') + (v.stderr || '')).match(/V\d+\.\d+[a-z]?/i)?.[0] || '' };
  }

  function resolveChip(opts) {
    const o = opts || {};
    if (o.chip) return String(o.chip);
    if (chip) return chip;
    try {
      const p = getProject ? getProject() : null;
      return String((p && p.mcu) || '');
    } catch (_e) { return ''; }
  }

  function runScript(lines, timeoutMs) {
    if (!bin) bin = findJLink();
    if (!bin) return { ok: false, error: '未找到 JLink.exe / JLinkExe' };
    const file = path.join(os.tmpdir(), `kittybro-jlink-${process.pid}-${Date.now()}.jlink`);
    const body = ['si SWD', 'speed 4000', ...lines, 'exit'].join('\n') + '\n';
    try { fs.writeFileSync(file, body, 'utf8'); } catch (e) { return { ok: false, error: '写入临时脚本失败：' + String(e && e.message ? e.message : e) }; }
    const args = ['-device', chip, '-if', 'SWD', '-speed', '4000', '-autoconnect', '1', '-NoGui', '1', '-CommanderScript', file];
    try {
      return runCli(bin, args, { timeout_ms: timeoutMs || 20000 });
    } finally {
      try { fs.unlinkSync(file); } catch (_e) { /* ignore */ }
    }
  }

  async function connect(opts) {
    const det = detect();
    if (!det.available) return { ok: false, error: '未找到 SEGGER J-Link 命令行工具', hint: '安装 SEGGER J-Link Software 并把 JLink.exe 加入 PATH。' };
    chip = resolveChip(opts);
    if (!chip) return { ok: false, error: '缺少目标芯片名（chip）', hint: 'J-Link 需要 -device，例如 STM32F407VG；可传 chip 或先在「工程」填写 MCU。' };
    const r = runScript(['connect'], 20000);
    const text = (r.stdout || '') + (r.stderr || '');
    if (!r.ok && !/Connected|Cortex-M|JTAG|SWD/i.test(text)) {
      connected = false;
      return { ok: false, error: (r.error || 'J-Link 连接失败').slice(0, 400), raw: text.split(/\r?\n/).slice(-8) };
    }
    connected = true;
    info = { adapter: 'jlink', version: det.version, chip, session: 'script', experimental: true };
    return {
      ok: true, ...status(),
      note: 'J-Link 为脚本模式：每次调用重新连接执行后退出；halt/resume 只在单次脚本内生效，持续调试请用 openocd-tcl。',
    };
  }

  async function disconnect() {
    connected = false;
    return { ok: true };
  }

  function status() {
    return { backend: 'jlink', connected, capabilities, info, error: '', hint: '' };
  }

  function requireConn() {
    if (!connected) throw new Error('J-Link 后端未连接（先 debug_session_start）');
    if (!chip) throw new Error('J-Link 缺少 chip');
  }

  async function readMemory(addr, len) {
    requireConn();
    const n = Math.max(1, Math.min(Number(len) || 4, 1024));
    const r = runScript([`mem 0x${(Number(addr) >>> 0).toString(16)}, ${n}`], 20000);
    if (!r.ok) return { ok: false, error: r.error || 'J-Link mem 读取失败' };
    const bytes = parseMem(r.stdout);
    if (!bytes.length) return { ok: false, error: 'J-Link mem 输出无法解析', raw: String(r.stdout || '').slice(0, 300) };
    return { ok: true, bytes: bytes.slice(0, n) };
  }

  async function writeMemory(addr, width, values) {
    requireConn();
    const w = [8, 16, 32].includes(Number(width)) ? Number(width) : 32;
    const cmd = w === 8 ? 'w1' : w === 16 ? 'w2' : 'w4';
    const lines = values.map((v, i) => `${cmd} 0x${((Number(addr) >>> 0) + i * (w / 8)).toString(16)}, 0x${(Number(v) >>> 0).toString(16)}`);
    const r = runScript(lines, 20000);
    if (!r.ok) return { ok: false, error: r.error || 'J-Link 写入失败' };
    const back = await readMemory(addr, w / 8 * values.length);
    return { ok: true, readback: back.ok ? back.bytes : [], verified: false };
  }

  async function readRegisters(names) {
    requireConn();
    const r = runScript(['regs'], 20000);
    if (!r.ok) return { ok: false, error: r.error || 'J-Link regs 读取失败' };
    const regs = parseRegs(r.stdout);
    const want = Array.isArray(names) ? names.map((n) => String(n).toUpperCase()) : [];
    return { ok: true, registers: want.length ? regs.filter((x) => want.includes(x.name)) : regs };
  }

  async function halt() {
    requireConn();
    const r = runScript(['h'], 20000);
    return r.ok ? { ok: true, action: 'halt', session: 'script' } : { ok: false, error: r.error || 'J-Link halt 失败' };
  }

  async function resume() {
    requireConn();
    const r = runScript(['g'], 20000);
    return r.ok ? { ok: true, action: 'resume', session: 'script' } : { ok: false, error: r.error || 'J-Link resume 失败' };
  }

  async function reset(kind) {
    requireConn();
    const r = runScript([kind === 'halt' ? 'rx' : 'r'], 20000);
    return r.ok ? { ok: true, action: kind === 'halt' ? 'reset_halt' : 'reset_run', session: 'script' } : { ok: false, error: r.error || 'J-Link reset 失败' };
  }

  async function step() {
    requireConn();
    const r = runScript(['h', 's'], 20000);
    return r.ok ? { ok: true, action: 'step', session: 'script', note: '脚本模式：单步后立即断开，PC 只在该次输出里有效。' } : { ok: false, error: r.error || 'J-Link step 失败' };
  }

  async function setBreakpoint(bp) {
    requireConn();
    const b = bp || {};
    const addr = Number(b.addr);
    if (!Number.isFinite(addr) && b.symbol) {
      throw new Error('J-Link 脚本模式不支持按符号下断点：请传 addr（可用 symbol_lookup 先查地址）');
    }
    if (!Number.isFinite(addr)) throw new Error('断点需要 addr');
    const r = runScript([`bp 0x${(addr >>> 0).toString(16)}`], 20000);
    return r.ok ? { ok: true, addr: '0x' + (addr >>> 0).toString(16).toUpperCase(), session: 'script' } : { ok: false, error: r.error || 'J-Link 断点失败' };
  }

  async function flash(file) {
    requireConn();
    const r = runScript([`loadfile ${String(file)}`, 'r', 'g'], 180000);
    if (!r.ok) return { ok: false, error: r.error || 'J-Link loadfile 失败' };
    return { ok: true, tool: 'jlink', tail: String(r.stdout || '').split(/\r?\n/).filter((l) => /Downloading|O\.K\.|Programming|Verifying/i.test(l)).slice(-6) };
  }

  return {
    name: 'jlink',
    label: 'SEGGER J-Link Commander',
    capabilities,
    detect, status, connect, disconnect,
    readMemory, writeMemory, readRegisters,
    halt, resume, reset, step,
    setBreakpoint, flash,
  };
}

module.exports = { createJLinkAdapter, findJLink };
