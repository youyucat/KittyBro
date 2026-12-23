/* 调试后端适配器：probe-rs CLI（Rust 生态，多探针多芯片）。
 * 只做内存读/写、复位与烧录；内核寄存器/单步/断点 probe-rs CLI 不提供，
 * 因此 capabilities 里如实不声明这些能力，工具层会返回“后端不支持”而不是假装成功。 */
const elfLib = require('../../elf.cjs');
const { runCli } = require('../cli.cjs');

function parseWords(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.lastIndexOf('=');
    const body = eq >= 0 ? line.slice(eq + 1) : line;
    const m = body.match(/0x([0-9a-fA-F]+)/g);
    if (!m) continue;
    for (const h of m) out.push(parseInt(h, 16) >>> 0);
  }
  return out;
}

function createProbeRsAdapter({ getProject }) {
  const capabilities = ['memory_read', 'memory_write', 'reset', 'flash'];
  let connected = false;
  let chip = '';
  let bin = '';
  let info = {};

  function resolveChip(opts) {
    const o = opts || {};
    if (o.chip) return String(o.chip);
    if (chip) return chip;
    try {
      const p = getProject ? getProject() : null;
      return String((p && p.mcu) || '');
    } catch (_e) { return ''; }
  }

  function detect() {
    bin = elfLib.which('probe-rs') || '';
    if (!bin) return { available: false };
    const v = runCli(bin, ['--version'], { timeout_ms: 4000 });
    return { available: true, path: bin, version: String(v.stdout || '').split(/\r?\n/)[0].trim().slice(0, 120) };
  }

  async function connect(opts) {
    const det = detect();
    if (!det.available) return { ok: false, error: '未找到 probe-rs', hint: 'cargo install probe-rs-tools 或从 GitHub Releases 下载后加入 PATH。' };
    chip = resolveChip(opts);
    if (!chip) return { ok: false, error: '缺少目标芯片名（chip）', hint: '传 chip（probe-rs chip list 可查），或在「工程」里填写 MCU。' };
    const list = runCli(bin, ['list'], { timeout_ms: 8000 });
    const probes = String(list.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    connected = true;
    info = { adapter: 'probe-rs', version: det.version, chip, probes: probes.slice(0, 6), experimental: true };
    return { ok: true, ...status(), note: 'probe-rs CLI 后端只提供内存/复位/烧录；需要寄存器、单步、断点时用 openocd-tcl 或 gdb-mi。' };
  }

  async function disconnect() {
    connected = false;
    return { ok: true };
  }

  function status() {
    return { backend: 'probe-rs', connected, capabilities, info, error: '', hint: '' };
  }

  function requireConn() {
    if (!connected) throw new Error('probe-rs 后端未连接（先 debug_session_start 或 target_connect）');
    if (!bin) bin = elfLib.which('probe-rs') || '';
    if (!bin) throw new Error('未找到 probe-rs');
  }

  async function readMemory(addr, len) {
    requireConn();
    const n = Math.max(1, Math.min(Number(len) || 4, 1024));
    // 按 32 位字读取（不足 4 字节时退回 b8），再截成字节流
    const width = n >= 4 ? 'b32' : 'b8';
    const words = width === 'b32' ? Math.ceil(n / 4) : n;
    const r = runCli(bin, ['read', '--chip', chip, width, '0x' + (Number(addr) >>> 0).toString(16), String(words)], { timeout_ms: 12000 });
    if (!r.ok) return { ok: false, error: r.error || 'probe-rs read 失败' };
    const values = parseWords(r.stdout);
    if (!values.length) return { ok: false, error: 'probe-rs read 输出无法解析', raw: String(r.stdout || '').slice(0, 300) };
    const bytes = [];
    if (width === 'b8') for (const v of values) bytes.push(v & 0xff);
    else for (const v of values) bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
    return { ok: true, bytes: bytes.slice(0, n) };
  }

  async function writeMemory(addr, width, values) {
    requireConn();
    const w = [8, 16, 32].includes(Number(width)) ? Number(width) : 32;
    const fmt = w === 8 ? 'b8' : w === 16 ? 'b16' : 'b32';
    const args = ['write', '--chip', chip, fmt, '0x' + (Number(addr) >>> 0).toString(16), ...values.map((v) => '0x' + (Number(v) >>> 0).toString(16))];
    const r = runCli(bin, args, { timeout_ms: 12000 });
    if (!r.ok) return { ok: false, error: (r.error || 'probe-rs write 失败') + '（若该版本无 write 子命令，请改用 openocd-tcl 后端写内存）' };
    return { ok: true, verified: false, note: 'probe-rs CLI 写入后不回读，需要校验请用 readMemory 复核。' };
  }

  async function readRegisters() {
    return { ok: false, error: 'probe-rs CLI 后端不提供内核寄存器读取', capabilities };
  }

  async function reset(kind) {
    requireConn();
    const args = ['reset', '--chip', chip];
    if (kind === 'halt') args.push('--halt');
    const r = runCli(bin, args, { timeout_ms: 15000 });
    if (!r.ok) return { ok: false, error: r.error || 'probe-rs reset 失败' };
    return { ok: true, action: kind === 'halt' ? 'reset_halt' : 'reset_run' };
  }

  async function flash(file) {
    requireConn();
    const r = runCli(bin, ['download', '--chip', chip, String(file)], { timeout_ms: 120000 });
    if (!r.ok) return { ok: false, error: r.error || 'probe-rs download 失败' };
    return { ok: true, tool: 'probe-rs', tail: String(r.stdout || '').split(/\r?\n/).slice(-6) };
  }

  return {
    name: 'probe-rs',
    label: 'probe-rs CLI',
    capabilities,
    detect, status, connect, disconnect,
    readMemory, writeMemory, readRegisters, reset, flash,
  };
}

module.exports = { createProbeRsAdapter };
