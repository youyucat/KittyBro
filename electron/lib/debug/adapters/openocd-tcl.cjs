/* 调试后端适配器：OpenOCD TCL-RPC（复用现有 probe.cjs 持久会话）。
 * 能力最全（内存/寄存器/内核控制/断点/观察点/RTT），也是默认后端。 */
function createOpenOcdAdapter({ probe }) {
  const capabilities = [
    'memory_read', 'memory_write', 'registers', 'halt', 'resume', 'step',
    'reset', 'breakpoint', 'watchpoint', 'rtt', 'symbols',
  ];
  let connected = false;
  let info = {};

  function status() {
    const st = (probe && probe.status && probe.status()) || {};
    return { backend: 'openocd-tcl', connected: !!(connected && st.ready), capabilities, info, error: st.error || '', hint: st.hint || '' };
  }

  async function connect(opts) {
    const o = opts || {};
    const r = await probe.start(o);
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'OpenOCD 连接失败', hint: (r && r.hint) || '' };
    connected = true;
    const st = probe.status();
    info = { adapater: 'openocd-tcl', version: st.version || '', config: st.config || null };
    return { ok: true, ...status() };
  }

  async function disconnect() {
    connected = false;
    try { return await probe.stop(); } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
  }

  async function readMemory(addr, len) {
    const n = Math.max(1, Math.min(Number(len) || 4, 4096));
    const bytes = await probe.readMem(Number(addr) >>> 0, 8, n);
    return { ok: true, bytes: bytes.map((b) => b & 0xff) };
  }

  async function writeMemory(addr, width, values) {
    const r = await probe.writeMem(Number(addr) >>> 0, width, values);
    return { ok: true, readback: r.readback || [] };
  }

  async function readRegisters(names) {
    const regs = await probe.registers();
    const want = Array.isArray(names) ? names.map((n) => String(n).toLowerCase()) : [];
    const list = want.length ? regs.filter((r) => want.includes(String(r.name).toLowerCase())) : regs;
    return { ok: true, registers: list };
  }

  async function halt() { return probe.control('halt'); }
  async function resume() { return probe.control('resume'); }
  async function reset(kind) { return probe.control(kind === 'halt' ? 'reset_halt' : 'reset_run'); }
  async function step() { await probe.tcl('step', 5000); return { ok: true }; }

  async function setBreakpoint(bp) {
    const b = bp || {};
    let addr = b.addr;
    if (!Number.isFinite(Number(addr)) && b.symbol) addr = probe.resolveSymbol(String(b.symbol)).addr;
    if (!Number.isFinite(Number(addr))) throw new Error('断点需要 addr 或 symbol');
    const hw = String(b.kind || 'hw') === 'hw' ? 'hw' : 'sw';
    await probe.tcl(`bp 0x${(Number(addr) >>> 0).toString(16)} 4 ${hw}`, 5000);
    return { ok: true, addr: '0x' + (Number(addr) >>> 0).toString(16).toUpperCase(), kind: hw };
  }

  async function setWatchpoint(wp) {
    const w = wp || {};
    const addr = Number(w.addr);
    if (!Number.isFinite(addr)) throw new Error('观察点需要 addr');
    const access = ['r', 'w', 'rw'].includes(String(w.access)) ? String(w.access) : 'w';
    await probe.tcl(`wp 0x${(addr >>> 0).toString(16)} 4 ${access}`, 5000);
    return { ok: true, addr: '0x' + (addr >>> 0).toString(16).toUpperCase(), access };
  }

  return {
    name: 'openocd-tcl',
    label: 'OpenOCD TCL-RPC',
    capabilities,
    status, connect, disconnect,
    readMemory, writeMemory, readRegisters,
    halt, resume, reset, step,
    setBreakpoint, setWatchpoint,
  };
}

module.exports = { createOpenOcdAdapter };
