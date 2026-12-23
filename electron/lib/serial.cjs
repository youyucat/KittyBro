/* 通用串口观测：打开/关闭/按行收发/环形缓冲/等待匹配行。供界面与 Agent 工具共用。 */
const fs = require('fs');
const path = require('path');

function createSerial({ getUserDataPath, onLine, onStatus, onBytes }) {
  let port = null;
  let currentPath = '';
  let currentBaud = 115200;
  let rxBuf = '';
  let logStream = null;
  let logPath = '';
  const ring = [];
  const RING_MAX = 3000;
  /* 原始字节环（供条件捕获/精确 HEX 断言；按块保留时间戳，上限约 256KB） */
  const byteRing = [];
  const BYTE_RING_MAX = 256 * 1024;
  const waiters = new Set();
  let bytesRx = 0;
  let bytesTx = 0;
  let statusTimer = null;
  let pendingStatus = false;
  let serialOpts = { dataBits: 8, stopBits: 1, parity: 'none', flow: 'none' };
  let signals = { dtr: true, rts: true, brk: false };

  function emitStatusThrottled() {
    if (!onStatus) return;
    pendingStatus = true;
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      if (pendingStatus) { pendingStatus = false; try { onStatus(serialState()); } catch (_e) { /* ignore */ } }
    }, 400);
  }

  function emitLine(item) {
    if (onLine) { try { onLine(item); } catch (_e) { /* ignore */ } }
  }
  function logLine(item) {
    ring.push(item);
    if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
    if (logStream) { try { logStream.write(JSON.stringify(item) + '\n'); } catch (_e) { /* ignore */ } }
    emitLine(item);
    for (const w of Array.from(waiters)) {
      if (w.test(item)) {
        waiters.delete(w);
        clearTimeout(w.timer);
        w.resolve({ timed_out: false, line: item.text, ts: item.ts, dir: item.dir });
      }
    }
  }
  function pushRxLine(text) {
    logLine({ ts: Date.now(), dir: 'rx', text: String(text).replace(/\r$/, '') });
  }

  async function list() {
    try {
      const { SerialPort } = require('serialport');
      const list = await SerialPort.list();
      return list.map((p) => ({
        path: p.path,
        manufacturer: p.manufacturer || '',
        friendlyName: p.friendlyName || '',
        vendorId: p.vendorId || '',
        productId: p.productId || '',
      }));
    } catch (e) {
      return { error: String(e && e.message ? e.message : e), ports: [] };
    }
  }

  async function open(portPath, baudRate, opts) {
    if (!portPath) return { ok: false, error: '未指定串口（先 serial_list_ports 或在「工程/设备」里填写端口）' };
    await close();
    const baud = Number(baudRate) || 115200;
    const o = opts && typeof opts === 'object' ? opts : {};
    const dataBits = [5, 6, 7, 8].includes(Number(o.dataBits)) ? Number(o.dataBits) : 8;
    const stopBits = [1, 1.5, 2].includes(Number(o.stopBits)) ? Number(o.stopBits) : 1;
    const parity = ['none', 'even', 'odd', 'mark', 'space'].includes(String(o.parity || '').toLowerCase()) ? String(o.parity).toLowerCase() : 'none';
    const flow = ['none', 'rtscts', 'xon', 'xoff'].includes(String(o.flow || '').toLowerCase()) ? String(o.flow).toLowerCase() : 'none';
    try {
      const { SerialPort } = require('serialport');
      const p = new SerialPort({
        path: portPath, baudRate: baud, autoOpen: false,
        dataBits, stopBits, parity,
        rtscts: flow === 'rtscts', xon: flow === 'xon', xoff: flow === 'xoff',
      });
      await new Promise((resolve, reject) => p.open((err) => (err ? reject(err) : resolve())));
      port = p;
      currentPath = portPath;
      currentBaud = baud;
      serialOpts = { dataBits, stopBits, parity, flow };
      signals = { dtr: true, rts: true, brk: false };
      try { p.set({ dtr: true, rts: true, brk: false }, () => {}); } catch (_e) { /* ignore */ }
      rxBuf = '';
      byteRing.length = 0;
      bytesRx = 0;
      bytesTx = 0;
      try {
        const dir = path.join(getUserDataPath(), 'serial-logs');
        fs.mkdirSync(dir, { recursive: true });
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        logPath = path.join(dir, `serial-${ts}.jsonl`);
        logStream = fs.createWriteStream(logPath, { flags: 'a', encoding: 'utf8' });
        logStream.on('error', () => { /* ignore */ });
      } catch (_e) { logStream = null; logPath = ''; }
      p.on('data', (chunk) => {
        bytesRx += chunk.length;
        emitStatusThrottled();
        const ts = Date.now();
        byteRing.push({ ts, buf: Buffer.from(chunk) });
        let total = byteRing.reduce((n, c) => n + c.buf.length, 0);
        while (total > BYTE_RING_MAX && byteRing.length > 1) total -= byteRing.shift().buf.length;
        // 原始字节流（供 JustFloat 等二进制协议波形/HEX 视图使用）
        if (onBytes) { try { onBytes(chunk); } catch (_e) { /* ignore */ } }
        rxBuf += chunk.toString('utf8');
        let nl;
        while ((nl = rxBuf.search(/\r?\n/)) >= 0) {
          const line = rxBuf.slice(0, nl);
          const skip = rxBuf[nl] === '\r' ? 2 : 1;
          rxBuf = rxBuf.slice(nl + skip);
          pushRxLine(line);
        }
        if (rxBuf.length > 8192) { pushRxLine(rxBuf); rxBuf = ''; }
      });
      p.on('close', () => {
        if (port === p) { port = null; }
        if (onStatus) { try { onStatus(serialState()); } catch (_e) { /* ignore */ } }
      });
      p.on('error', (e) => {
        logLine({ ts: Date.now(), dir: 'sys', text: '串口错误: ' + String(e && e.message ? e.message : e) });
      });
      if (onStatus) { try { onStatus(serialState()); } catch (_e) { /* ignore */ } }
      return { ok: true, ...serialState() };
    } catch (e) {
      port = null;
      return { ok: false, error: `打开串口 ${portPath} @ ${baud} 失败: ${String(e && e.message ? e.message : e)}` };
    }
  }

  async function close() {
    for (const w of Array.from(waiters)) { clearTimeout(w.timer); waiters.delete(w); w.resolve({ timed_out: true, aborted: true }); }
    const p = port;
    port = null;
    currentPath = '';
    rxBuf = '';
    byteRing.length = 0;
    if (logStream) { try { logStream.end(); } catch (_e) { /* ignore */ } logStream = null; }
    logPath = '';
    if (p) {
      try { if (p.isOpen) await new Promise((resolve) => p.close(() => resolve())); } catch (_e) { /* ignore */ }
    }
    if (onStatus) { try { onStatus(serialState()); } catch (_e) { /* ignore */ } }
    return { ok: true };
  }

  function eolSuffix(eol) {
    const e = String(eol == null ? 'lf' : eol).toLowerCase();
    if (e === 'crlf' || e === '\\r\\n') return '\r\n';
    if (e === 'cr' || e === '\\r') return '\r';
    if (e === 'none' || e === 'raw' || e === '') return '';
    return '\n';
  }

  function write(text, opts) {
    if (!port || !port.isOpen) return { ok: false, error: '串口未打开' };
    const o = opts || {};
    const s = String(text == null ? '' : text);
    if (!s) return { ok: false, error: '内容为空' };
    try {
      let payload;
      if (o.hex) {
        const cleaned = s.replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
        if (!cleaned || cleaned.length % 2 !== 0) return { ok: false, error: 'HEX 发送格式错误：需为偶数个十六进制字符（如 AA 55 01 0D 0A）' };
        payload = Buffer.from(cleaned, 'hex');
        port.write(payload);
        bytesTx += payload.length;
        const shown = 'HEX ' + Array.from(payload).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
        logLine({ ts: Date.now(), dir: 'tx', text: shown });
        try { if (onStatus) onStatus(serialState()); } catch (_e) { /* ignore */ }
        return { ok: true, sent: shown, bytes: payload.length };
      }
      const suffix = eolSuffix(o.eol);
      payload = /[\r\n]$/.test(s) || !suffix ? s : s + suffix;
      port.write(payload, 'utf8');
      bytesTx += Buffer.byteLength(payload, 'utf8');
      logLine({ ts: Date.now(), dir: 'tx', text: s.replace(/\r?\n$/, '') });
      try { if (onStatus) onStatus(serialState()); } catch (_e) { /* ignore */ }
      return { ok: true, sent: s.replace(/\r?\n$/, '') };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  function recent(n) {
    const k = Math.min(Math.max(Number(n) || 100, 1), 1000);
    return { lines: ring.slice(-k), total_buffered: ring.length };
  }

  /** 取原始字节（可限定 sinceTs 或末尾 n 字节），返回 hex/base64 与时间范围 */
  function sliceBytes(opts) {
    const o = opts || {};
    let chunks = byteRing.filter((c) => o.sinceTs === undefined || c.ts >= o.sinceTs);
    let total = chunks.reduce((acc, c) => acc + c.buf.length, 0);
    if (o.n && total > o.n) {
      let drop = total - o.n;
      const kept = [];
      for (let i = chunks.length - 1; i >= 0; i--) {
        const c = chunks[i];
        if (drop >= c.buf.length) { drop -= c.buf.length; continue; }
        kept.unshift({ ts: c.ts, buf: drop > 0 ? c.buf.slice(drop) : c.buf });
        drop = 0;
      }
      chunks = kept;
      total = chunks.reduce((acc, c) => acc + c.buf.length, 0);
    }
    const buf = Buffer.concat(chunks.map((c) => c.buf));
    return {
      ts_start: chunks.length ? chunks[0].ts : null,
      ts_end: chunks.length ? chunks[chunks.length - 1].ts : null,
      length: total,
      hex: Array.from(buf).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' '),
      base64: buf.toString('base64'),
      chunks: chunks.length,
    };
  }

  function bytesSince(ts) {
    const r = sliceBytes({ sinceTs: Number(ts) || 0 });
    return { ...r, length: r.length };
  }

  function recentBytes(n) {
    return sliceBytes({ n: Math.min(Math.max(Number(n) || 256, 1), BYTE_RING_MAX) });
  }

  function clear() {
    ring.length = 0;
    return { ok: true };
  }

  async function setSignals(patch) {
    if (!port || !port.isOpen) return { ok: false, error: '串口未打开' };
    const next = { ...signals };
    if (patch && typeof patch === 'object') {
      if (typeof patch.dtr === 'boolean') next.dtr = patch.dtr;
      if (typeof patch.rts === 'boolean') next.rts = patch.rts;
      if (typeof patch.brk === 'boolean') next.brk = patch.brk;
    }
    try {
      await new Promise((resolve, reject) => {
        port.set({ dtr: next.dtr, rts: next.rts, brk: next.brk }, (err) => (err ? reject(err) : resolve()));
      });
      signals = next;
      return { ok: true, ...serialState() };
    } catch (e) {
      return { ok: false, error: `设置控制信号失败: ${String(e && e.message ? e.message : e)}` };
    }
  }

  function serialState() {
    return {
      open: !!(port && port.isOpen),
      path: currentPath,
      baud: currentBaud,
      buffered: ring.length,
      logPath: logPath || '',
      bytesRx,
      bytesTx,
      ...serialOpts,
      dtr: signals.dtr,
      rts: signals.rts,
      brk: signals.brk,
    };
  }

  function waitFor({ contains, pattern, timeout_ms, include_recent } = {}) {
    const timeoutMs = Math.min(Math.max(Number(timeout_ms) || 10000, 100), 120000);
    const containsS = contains ? String(contains) : '';
    let regex = null;
    if (pattern) {
      try { regex = new RegExp(String(pattern)); } catch (e) { return Promise.resolve({ ok: false, error: 'pattern 不是合法正则: ' + e.message }); }
    }
    if (!containsS && !regex) return Promise.resolve({ ok: false, error: '至少提供 contains 或 pattern 之一' });
    const test = (item) => {
      if (item.dir === 'sys') return false;
      if (containsS && item.text.includes(containsS)) return true;
      if (regex && regex.test(item.text)) return true;
      return false;
    };
    if (include_recent) {
      const hit = [...ring].reverse().find((it) => test(it));
      if (hit) return Promise.resolve({ timed_out: false, line: hit.text, ts: hit.ts, dir: hit.dir, from_recent: true });
    }
    return new Promise((resolve) => {
      const w = {
        test,
        resolve,
        timer: setTimeout(() => {
          waiters.delete(w);
          resolve({ timed_out: true, line: null, ts: Date.now() });
        }, timeoutMs),
      };
      waiters.add(w);
    });
  }

  return { list, open, close, write, recent, clear, state: serialState, waitFor, setSignals, bytesSince, recentBytes };
}

module.exports = { createSerial };
