/* 调试后端抽象（P1-1）：一套工具面，多探针后端。
 * - openocd-tcl：现有 probe.cjs 的持久 TCL-RPC 会话（默认，能力最全）
 * - probe-rs：CLI（内存读/写、复位、烧录）
 * - jlink：J-Link Commander 脚本模式（寄存器/内存/断点/烧录，无持久会话）
 * - gdb-mi：GDB/MI 常驻会话（需外部 gdbserver；源码级断点/回溯/表达式）
 * 选择顺序显式指定 > openocd > probe-rs > jlink > gdb-mi（仅当给了 gdbserver）。
 * 能力不足时如实返回“后端不支持”，不静默换后端假装成功。 */
const elfLib = require('../elf.cjs');
const { createOpenOcdAdapter } = require('./adapters/openocd-tcl.cjs');
const { createProbeRsAdapter } = require('./adapters/probe-rs.cjs');
const { createJLinkAdapter } = require('./adapters/jlink.cjs');
const { createGdbMiAdapter } = require('./adapters/gdb-mi.cjs');

const BACKEND_ORDER = ['openocd-tcl', 'probe-rs', 'jlink', 'gdb-mi'];
const LABELS = {
  'openocd-tcl': 'OpenOCD TCL-RPC',
  'probe-rs': 'probe-rs CLI',
  jlink: 'SEGGER J-Link Commander',
  'gdb-mi': 'GDB/MI',
};

function createBackendManager({ getProject, projectStore, probe, getElfPath }) {
  const adapters = {
    'openocd-tcl': createOpenOcdAdapter({ probe }),
    'probe-rs': createProbeRsAdapter({ getProject }),
    jlink: createJLinkAdapter({ getProject }),
    'gdb-mi': createGdbMiAdapter({ getProject, getElfPath }),
  };
  let active = null;
  let activeOpts = null;

  function elfPath() {
    try {
      if (typeof getElfPath === 'function') return getElfPath() || '';
      if (probe && probe.elfPath) return probe.elfPath() || '';
    } catch (_e) { /* ignore */ }
    return '';
  }

  function detectAll() {
    const openocdBin = (() => { try { return probe.findOpenOcd ? probe.findOpenOcd() : elfLib.which('openocd'); } catch (_e) { return ''; } })();
    const probeRs = adapters['probe-rs'].detect ? adapters['probe-rs'].detect() : { available: false };
    const jlink = adapters.jlink.detect ? adapters.jlink.detect() : { available: false };
    let gdb = '';
    for (const c of ['arm-none-eabi-gdb', 'gdb-multiarch', 'gdb']) { const w = elfLib.which(c); if (w) { gdb = w; break; } }
    let probeReady = false;
    try { probeReady = !!(probe && probe.status && probe.status().ready); } catch (_e) { probeReady = false; }
    return [
      { backend: 'openocd-tcl', label: LABELS['openocd-tcl'], available: !!openocdBin || probeReady, path: openocdBin || '', connected: probeReady, capabilities: adapters['openocd-tcl'].capabilities },
      { backend: 'probe-rs', label: LABELS['probe-rs'], available: !!probeRs.available, path: probeRs.path || '', version: probeRs.version || '', connected: false, capabilities: adapters['probe-rs'].capabilities },
      { backend: 'jlink', label: LABELS.jlink, available: !!jlink.available, path: jlink.path || '', version: jlink.version || '', connected: false, capabilities: adapters.jlink.capabilities },
      { backend: 'gdb-mi', label: LABELS['gdb-mi'], available: !!gdb, path: gdb, connected: false, capabilities: adapters['gdb-mi'].capabilities },
    ];
  }

  function candidates(opts) {
    const o = opts || {};
    const det = detectAll();
    const byName = new Map(det.map((d) => [d.backend, d]));
    const list = [];
    if (o.backend) {
      const name = String(o.backend).toLowerCase();
      if (!byName.has(name)) throw new Error(`未知调试后端：${o.backend}（可用 ${BACKEND_ORDER.join(' / ')}）`);
      list.push(byName.get(name));
    } else {
      for (const name of BACKEND_ORDER) {
        if (name === 'gdb-mi' && !(o.gdb_server || o.target)) continue;
        list.push(byName.get(name));
      }
    }
    return list;
  }

  async function close() {
    const a = active;
    active = null;
    activeOpts = null;
    if (!a) return { ok: true };
    try { return await a.disconnect(); } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
  }

  async function open(opts) {
    const o = opts || {};
    if (active && active.status && active.status().connected && !o.force && !o.backend) {
      return { ok: true, backend: active.name, label: active.label || LABELS[active.name], capabilities: active.capabilities, info: active.status().info || {}, reused: true };
    }
    if (active) await close();
    const list = candidates(o);
    const attempts = [];
    for (const cand of list) {
      if (!cand.available) { attempts.push({ backend: cand.backend, ok: false, error: '未安装/未检测到可执行文件' }); continue; }
      const adapter = adapters[cand.backend];
      let r;
      try {
        r = await adapter.connect(o);
      } catch (e) {
        r = { ok: false, error: String(e && e.message ? e.message : e) };
      }
      if (r && r.ok) {
        active = adapter;
        activeOpts = { ...o, backend: cand.backend };
        return { ok: true, backend: cand.backend, label: LABELS[cand.backend], capabilities: adapter.capabilities, info: r.info || (adapter.status ? adapter.status().info : {}), attempts, ...(r.note ? { note: r.note } : {}) };
      }
      attempts.push({ backend: cand.backend, ok: false, error: (r && r.error) || '连接失败', hint: (r && r.hint) || '' });
      if (o.backend) break; // 显式指定后端时不自动换后端
    }
    return {
      ok: false,
      error: attempts.length === 1 ? (attempts[0].error || '调试后端连接失败') : '所有调试后端都不可用',
      attempts,
      hint: '先 probe_list / toolchain_doctor 确认探针与后端工具；或显式传 backend（openocd-tcl / probe-rs / jlink / gdb-mi）。',
      backends: detectAll(),
    };
  }

  async function ensure(opts) {
    if (active && active.status && active.status().connected) {
      return { ok: true, backend: active.name, label: LABELS[active.name], capabilities: active.capabilities, info: active.status().info || {}, reused: true };
    }
    return open(opts);
  }

  function current() { return active; }

  function status() {
    const st = active && active.status ? active.status() : null;
    return {
      backend: active ? active.name : '',
      label: active ? LABELS[active.name] : '',
      connected: !!(st && st.connected),
      capabilities: active ? active.capabilities : [],
      info: st ? st.info || {} : {},
      error: st ? st.error || '' : '',
      opts: activeOpts || null,
      backends: detectAll(),
    };
  }

  /** 能力校验：后端不支持时返回可读错误（工具层据此诚实降级） */
  function requireCap(cap) {
    if (!active || !active.status || !active.status().connected) {
      return { ok: false, error: '调试会话未连接（先 debug_session_start）' };
    }
    if (!active.capabilities.includes(cap)) {
      return {
        ok: false,
        error: `当前后端 ${LABELS[active.name]} 不支持 ${cap}`,
        backend: active.name,
        capabilities: active.capabilities,
        hint: '改用 openocd-tcl 或 gdb-mi 后端可获得寄存器/断点等能力。',
      };
    }
    return { ok: true };
  }

  return { detectAll, open, ensure, close, current, status, requireCap, elfPath, BACKEND_ORDER, LABELS };
}

module.exports = { createBackendManager, BACKEND_ORDER, LABELS };
