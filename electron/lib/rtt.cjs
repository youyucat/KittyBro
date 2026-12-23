/* SEGGER RTT 读写：支持两种后端
 * 1) software：通过探针 TCL-RPC 直接按 SEGGER RTT 控制块协议轮询/写入内存（兼容性最好，任何 OpenOCD 都可用）
 * 2) openocd：使用 OpenOCD 内置 RTT 命令（rtt setup/start/server）+ TCP 流（新版 upstream OpenOCD）
 * 自动模式先尝试 OpenOCD 内置，命令不支持或失败时回退到软件轮询。 */
const net = require('net');
const elfLib = require('./elf.cjs');

const CB_DESC_SIZE = 24; // 32 位目标：sName/pBuffer/SizeOfBuffer/WrOff/RdOff/Flags 各 4 字节

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }
function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(Math.round(n), lo), hi);
}
function parseAddr(v) {
  if (v === undefined || v === null || String(v).trim() === '') return NaN;
  const s = String(v).trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16) >>> 0;
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  return NaN;
}
function normalizeEol(eol) {
  const e = String(eol == null ? 'lf' : eol).toLowerCase();
  if (e === 'crlf' || e === '\r\n' || e === 'crlf') return '\r\n';
  if (e === 'cr' || e === '\r') return '\r';
  if (e === 'none' || e === 'raw' || e === '') return '';
  return '\n';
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

function createRtt({ getProject, probe, onLine, onStatus }) {
  let running = false;
  let mode = ''; // 'software' | 'openocd'
  let address = 0;
  let addressSource = '';
  let channel = 0;
  let writeChannel = 1;
  let pollMs = 15;
  let pollTimer = null;
  let pollBusy = false;
  let pollErrors = 0;
  let lastError = '';
  let lastHint = '';
  let upChannels = [];   // { index, descAddr, pBuffer, size, flags }
  let downChannels = []; // 同上
  let readPort = 0;
  let writePort = 0;
  const lineBufs = new Map();
  const ring = [];
  const RING_MAX = 2000;
  const waiters = new Set();
  const counters = { bytesRx: 0, bytesTx: 0 };
  let statusTimer = null;
  let pendingStatus = false;
  let rawSink = null;

  function emitStatusNow() {
    if (!onStatus) return;
    try { onStatus(state()); } catch (_e) { /* ignore */ }
  }
  function emitStatusThrottled() {
    pendingStatus = true;
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      if (pendingStatus) { pendingStatus = false; emitStatusNow(); }
    }, 400);
  }

  function state() {
    const channels = [];
    if (mode === 'software') {
      const max = Math.max(upChannels.length, downChannels.length);
      for (let i = 0; i < max; i++) {
        channels.push({
          index: i,
          up: upChannels[i] ? upChannels[i].size : 0,
          down: downChannels[i] ? downChannels[i].size : 0,
        });
      }
    } else {
      for (const c of externalChannels) channels.push({ ...c });
    }
    return {
      running,
      mode,
      modeLabel: mode === 'software' ? '软件轮询（TCL-RPC）' : mode === 'openocd' ? 'OpenOCD 内置 RTT' : '',
      address: address ? '0x' + address.toString(16).toUpperCase() : '',
      addressSource,
      channel,
      writeChannel,
      channels,
      buffered: ring.length,
      bytesRx: counters.bytesRx,
      bytesTx: counters.bytesTx,
      error: lastError,
      hint: lastHint,
    };
  }

  function logLine(item) {
    ring.push(item);
    if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
    if (onLine) { try { onLine(item); } catch (_e) { /* ignore */ } }
    for (const w of Array.from(waiters)) {
      let hit = false;
      try { hit = w.test(item); } catch (_e) { hit = false; }
      if (hit) {
        waiters.delete(w);
        clearTimeout(w.timer);
        w.resolve({ timed_out: false, line: item.text, ts: item.ts, channel: item.channel, dir: item.dir });
      }
    }
  }

  function pushText(chIdx, text) {
    const key = chIdx;
    let buf = (lineBufs.get(key) || '') + String(text || '');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      let line = buf.slice(0, idx);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      buf = buf.slice(idx + 1);
      if (line.length) logLine({ ts: Date.now(), dir: 'rx', channel: chIdx, text: line });
    }
    if (buf.length > 4096) {
      logLine({ ts: Date.now(), dir: 'rx', channel: chIdx, text: buf });
      buf = '';
    }
    lineBufs.set(key, buf);
  }

  function pushBytes(chIdx, bytes) {
    counters.bytesRx += bytes.length;
    // 原始字节旁路：defmt 等外部解码器需要未解码的字节流（P1-1）
    if (rawSink) {
      try { rawSink(Buffer.from(bytes)); } catch (_e) { /* ignore */ }
    }
    pushText(chIdx, Buffer.from(bytes).toString('utf8'));
    emitStatusThrottled();
  }

  /** 注册/清除原始字节旁路（null 表示清除） */
  function setRawSink(fn) {
    rawSink = typeof fn === 'function' ? fn : null;
    return { ok: true, attached: !!rawSink };
  }

  /** 外部解码器（如 defmt-print）把已解码的行注入同一环形缓冲，rtt_read/界面都能看到 */
  function injectLine(item) {
    const rec = item && typeof item === 'object' ? item : { text: String(item == null ? '' : item) };
    logLine({ ts: rec.ts || Date.now(), dir: rec.dir || 'rx', channel: Number.isFinite(Number(rec.channel)) ? Number(rec.channel) : channel, text: String(rec.text || ''), format: rec.format || 'defmt' });
    emitStatusThrottled();
    return { ok: true };
  }

  /* ------------------------------ 控制块定位 ------------------------------ */
  async function locateControlBlock(opts) {
    const o = opts || {};
    if (o.address !== undefined && o.address !== null && String(o.address).trim() !== '') {
      const a = parseAddr(o.address);
      if (!Number.isFinite(a)) throw new Error('address 格式不正确（示例：0x20000000）');
      return { addr: a >>> 0, source: '手动填写' };
    }
    // 1) ELF 符号 _SEGGER_RTT
    try {
      const elfPath = probe.elfPath && probe.elfPath();
      if (elfPath) {
        const elf = elfLib.readElf(elfPath);
        const sym = elf.symbols.find((s) => s.name === '_SEGGER_RTT')
          || elf.symbols.find((s) => s.name === 'SEGGER_RTT')
          || elf.symbols.find((s) => /_SEGGER_RTT$/.test(s.name));
        if (sym) return { addr: (sym.addr & ~1) >>> 0, source: `ELF 符号 ${sym.name}` };
      }
    } catch (_e) { /* ignore */ }
    if (o.autoScan === false) return null;
    // 2) 扫描常见 RAM 区域寻找 "SEGGER RTT" 标识
    const p = getProject ? getProject() : null;
    const ramKb = Number(p && p.ramKb) > 0 ? Number(p.ramKb) : 128;
    const ranges = [
      { base: 0x20000000, size: Math.min(Math.max(ramKb * 1024, 0x4000), 0x40000) },
      { base: 0x10000000, size: 0x10000 },
    ];
    const needle = Buffer.from('SEGGER RTT', 'latin1');
    for (const r of ranges) {
      for (let off = 0; off < r.size; off += 0x800) {
        let bytes;
        try { bytes = await probe.readMem(r.base + off, 8, Math.min(0x800, r.size - off)); }
        catch (_e) { break; } // 该区域不可读，换下一个区域
        const buf = Buffer.from(bytes || []);
        const idx = buf.indexOf(needle);
        if (idx >= 0) return { addr: (r.base + off + idx) >>> 0, source: 'RAM 扫描定位 "SEGGER RTT"' };
      }
    }
    return null;
  }

  /* ------------------------------ 软件 RTT ------------------------------ */
  async function readWords(addr, count) {
    const vals = await probe.readMem(addr, 32, count);
    return vals.map((x) => x >>> 0);
  }

  async function initSoftware(cbAddr) {
    const words = await readWords(cbAddr, 6);
    if (words.length < 6) throw new Error('读取 RTT 控制块头失败');
    const header = Buffer.alloc(24);
    words.forEach((w, i) => header.writeUInt32LE(w >>> 0, i * 4));
    const id = header.slice(0, 16).toString('latin1').replace(/\0+$/g, '');
    if (!id.startsWith('SEGGER RTT')) {
      throw new Error(`地址 0x${cbAddr.toString(16).toUpperCase()} 处不是 RTT 控制块（标识="${id.replace(/[^\x20-\x7e]/g, '.')}"）`);
    }
    const maxUp = Math.min(words[4] >>> 0, 16);
    const maxDown = Math.min(words[5] >>> 0, 16);
    const upBase = cbAddr + 24;
    const downBase = upBase + maxUp * CB_DESC_SIZE;
    const readDescs = async (base, n) => {
      const out = [];
      if (n <= 0) return out;
      const all = await readWords(base, n * 6);
      for (let i = 0; i < n; i++) {
        const w = all.slice(i * 6, i * 6 + 6);
        if (w.length < 6) break;
        out.push({ index: i, descAddr: (base + i * CB_DESC_SIZE) >>> 0, nameAddr: w[0], pBuffer: w[1], size: w[2], flags: w[5] });
      }
      return out;
    };
    upChannels = await readDescs(upBase, maxUp);
    downChannels = await readDescs(downBase, maxDown);
  }

  async function readRingBytes(pBuffer, size, offset, len) {
    const first = Math.min(len, size - offset);
    const parts = [];
    const a = await probe.readMem(pBuffer + offset, 8, first);
    for (const b of a) parts.push(b);
    if (len > first) {
      const b2 = await probe.readMem(pBuffer, 8, len - first);
      for (const b of b2) parts.push(b);
    }
    return parts;
  }

  async function writeTargetBytes(addr, buf) {
    let i = 0;
    const base = addr >>> 0;
    // 先逐字节写到 4 字节对齐（读-改-写不安全，直接按字节写）
    while (i < buf.length && ((base + i) % 4) !== 0) {
      await probe.writeMem(base + i, 8, [buf[i]], { verify: false });
      i++;
    }
    const words = [];
    const start = i;
    while (i + 4 <= buf.length) { words.push(buf.readUInt32LE(i)); i += 4; }
    if (words.length) await probe.writeMem(base + start, 32, words, { verify: false });
    while (i < buf.length) {
      await probe.writeMem(base + i, 8, [buf[i]], { verify: false });
      i++;
    }
  }

  async function softPollOnce() {
    if (!running || mode !== 'software' || pollBusy) return;
    pollBusy = true;
    try {
      const ups = upChannels.filter((c) => c.size > 0 && c.pBuffer);
      if (!ups.length) { pollBusy = false; return; }
      const reqs = ups.map((c) => ({ key: c.index, addr: c.descAddr + 12, count: 2 }));
      const res = await probe.readManyWords(reqs);
      let gotAny = false;
      for (const ch of ups) {
        const arr = res[ch.index] || [];
        if (arr.length < 2) continue;
        const wr = arr[0] >>> 0;
        const rd = arr[1] >>> 0;
        if (wr === rd) continue;
        let avail = wr >= rd ? wr - rd : ch.size - rd + wr;
        if (avail <= 0 || avail > ch.size) avail = ch.size;
        avail = Math.min(avail, 4096);
        const bytes = await readRingBytes(ch.pBuffer, ch.size, rd, avail);
        if (bytes.length) {
          pushBytes(ch.index, bytes);
          gotAny = true;
        }
        const newRd = (rd + bytes.length) % ch.size;
        await probe.writeMem(ch.descAddr + 16, 32, [newRd], { verify: false });
      }
      if (gotAny) pollErrors = 0;
      pollErrors = 0;
    } catch (e) {
      pollErrors++;
      if (pollErrors >= 5) {
        lastError = 'RTT 轮询失败：' + String(e && e.message ? e.message : e);
        lastHint = '目标可能已断开或进入低功耗；请检查探针连接后重新启动 RTT。';
        await stop({ silent: true });
        emitStatusNow();
      }
    } finally {
      pollBusy = false;
    }
  }

  async function softWrite(chIdx, text) {
    const ch = downChannels.find((c) => c.index === chIdx) || downChannels[0];
    if (!ch) throw new Error(`RTT 没有可用的下行通道 ${chIdx}（固件需配置 Down Buffer，通常为 channel 1）`);
    if (!ch.pBuffer || ch.size <= 0) throw new Error(`RTT 下行通道 ${ch.index} 未配置缓冲区`);
    const bytes = Buffer.from(String(text), 'utf8');
    const rdPair = async () => {
      const v = await probe.readMem(ch.descAddr + 12, 32, 2);
      return { wr: v[0] >>> 0, rd: v[1] >>> 0 };
    };
    let { wr, rd } = await rdPair();
    let free = (rd - wr - 1 + ch.size) % ch.size;
    for (let i = 0; i < 12 && free < bytes.length; i++) {
      await delay(15);
      const p = await rdPair();
      wr = p.wr; rd = p.rd;
      free = (rd - wr - 1 + ch.size) % ch.size;
    }
    if (free <= 0) throw new Error(`RTT 下行通道 ${ch.index} 已满（固件未读取输入或未初始化 Down Buffer）`);
    const toWrite = bytes.subarray(0, Math.min(bytes.length, free));
    const first = Math.min(toWrite.length, ch.size - wr);
    await writeTargetBytes(ch.pBuffer + wr, toWrite.subarray(0, first));
    if (toWrite.length > first) await writeTargetBytes(ch.pBuffer, toWrite.subarray(first));
    const newWr = (wr + toWrite.length) % ch.size;
    await probe.writeMem(ch.descAddr + 12, 32, [newWr], { verify: false });
    return { written: toWrite.length, truncated: toWrite.length < bytes.length };
  }

  /* ------------------------------ OpenOCD 内置 RTT ------------------------------ */
  let externalChannels = [];
  let externalReadSock = null;
  let externalWriteSock = null;

  function parseChannels(text) {
    const out = [];
    const re = /channel\s+(\d+)\s*:\s*up=(\d+)\s*,\s*down=(\d+)/gi;
    let m;
    while ((m = re.exec(String(text || '')))) {
      out.push({ index: Number(m[1]), up: Number(m[2]), down: Number(m[3]) });
    }
    return out;
  }

  async function initOpenOcd(cbAddr, size) {
    await probe.tcl(`rtt setup 0x${cbAddr.toString(16)} ${size} "SEGGER RTT"`, 4000);
    await probe.tcl('rtt start', 4000);
    let chText = '';
    try { chText = await probe.tcl('capture "rtt channels"', 4000); } catch (_e) { chText = ''; }
    const chs = parseChannels(chText);
    externalChannels = chs.length ? chs : [{ index: 0, up: 0, down: 0 }];
    const maxUpIdx = Math.max(...externalChannels.map((c) => c.index));
    if (channel > maxUpIdx) throw new Error(`RTT 输出通道 ${channel} 不存在（可用通道 0..${maxUpIdx}）`);
    readPort = await getFreePort();
    await probe.tcl(`rtt server start ${readPort} ${channel}`, 4000);
    let wPort = 0;
    try {
      wPort = await getFreePort();
      await probe.tcl(`rtt server start ${wPort} ${writeChannel}`, 4000);
      writePort = wPort;
    } catch (_e) { writePort = 0; }
    const connectServer = (port) => new Promise((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1');
      const t = setTimeout(() => { try { s.destroy(); } catch (_e) { /* ignore */ } reject(new Error('连接 RTT TCP 服务超时')); }, 3000);
      s.once('connect', () => { clearTimeout(t); s.removeAllListeners('error'); resolve(s); });
      s.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    externalReadSock = await connectServer(readPort);
    externalReadSock.on('data', (chunk) => { pushBytes(channel, Array.from(chunk)); });
    externalReadSock.on('error', () => { /* ignore */ });
    if (writePort) {
      try {
        externalWriteSock = await connectServer(writePort);
        externalWriteSock.on('error', () => { /* ignore */ });
      } catch (_e) { externalWriteSock = null; }
    }
  }

  /* ------------------------------ 对外接口 ------------------------------ */
  async function start(opts) {
    const o = opts || {};
    if (!probe.status().ready) {
      const r = await probe.start(o);
      if (!r.ok) {
        lastError = r.error || '探针连接失败，无法启动 RTT';
        lastHint = r.hint || '先连接目标探针（OpenOCD + interface/target）后重试。';
        emitStatusNow();
        return { ok: false, error: lastError, hint: lastHint };
      }
    }
    if (running) await stop({ silent: true });
    lastError = '';
    lastHint = '';
    const wantChannel = clampInt(o.channel, 0, 7, 0);
    const wantWriteChannel = clampInt(o.write_channel !== undefined ? o.write_channel : o.writeChannel, 0, 7, 1);
    const size = clampInt(o.size, 0x100, 0x10000, 0x400);
    const wantMode = String(o.mode || 'auto').toLowerCase();

    let cb;
    try {
      cb = await locateControlBlock(o);
      if (!cb) {
        lastError = '未找到 RTT 控制块';
        lastHint = 'ELF 中没有 _SEGGER_RTT 符号且 RAM 扫描未找到 "SEGGER RTT" 标识：请确认固件已初始化 RTT（SEGGER_RTT_Init / 链接 _SEGGER_RTT），或手动填写控制块地址。';
        emitStatusNow();
        return { ok: false, error: lastError, hint: lastHint };
      }
    } catch (e) {
      lastError = String(e && e.message ? e.message : e);
      lastHint = '可手动填写 RTT 控制块地址（通常为 _SEGGER_RTT 符号地址）。';
      emitStatusNow();
      return { ok: false, error: lastError, hint: lastHint };
    }

    address = cb.addr;
    addressSource = cb.source;
    channel = wantChannel;
    writeChannel = wantWriteChannel;

    let openOcdError = '';
    if (wantMode === 'auto' || wantMode === 'openocd') {
      try {
        await initOpenOcd(cb.addr, size);
        mode = 'openocd';
        running = true;
        emitStatusNow();
        return { ok: true, ...state() };
      } catch (e) {
        openOcdError = String(e && e.message ? e.message : e);
        // 清理可能已启动的 OpenOCD RTT
        try { await probe.tcl('rtt stop', 1500); } catch (_e) { /* ignore */ }
        externalChannels = [];
        if (externalReadSock) { try { externalReadSock.destroy(); } catch (_e) { /* ignore */ } externalReadSock = null; }
        if (externalWriteSock) { try { externalWriteSock.destroy(); } catch (_e) { /* ignore */ } externalWriteSock = null; }
        if (wantMode === 'openocd') {
          lastError = 'OpenOCD 内置 RTT 启动失败：' + openOcdError;
          lastHint = '该 OpenOCD 版本可能未启用内置 RTT 命令；把模式改为 auto（默认）会自动改用软件轮询。';
          emitStatusNow();
          return { ok: false, error: lastError, hint: lastHint };
        }
      }
    }

    // 软件轮询模式
    try {
      mode = 'software';
      running = true;
      pollErrors = 0;
      await initSoftware(cb.addr);
      const ups = upChannels.filter((c) => c.index === channel && c.size > 0);
      if (upChannels.length && channel >= upChannels.length) {
        running = false; mode = '';
        lastError = `RTT 输出通道 ${channel} 不存在（控制块声明了 ${upChannels.length} 个上行通道，最大索引 ${upChannels.length - 1}）`;
        emitStatusNow();
        return { ok: false, error: lastError };
      }
      if (!ups.length && upChannels.length) {
        running = false; mode = '';
        lastError = `RTT 上行通道 ${channel} 没有配置缓冲区（SizeOfBuffer=0）`;
        emitStatusNow();
        return { ok: false, error: lastError };
      }
      const ms = clampInt(o.poll_ms, 5, 200, 15);
      pollMs = ms;
      pollTimer = setInterval(() => { void softPollOnce(); }, pollMs);
      if (pollTimer.unref) pollTimer.unref();
      emitStatusNow();
      return {
        ok: true, ...state(),
        note: openOcdError ? `OpenOCD 内置 RTT 不可用（${openOcdError.slice(0, 80)}），已切换为软件轮询模式。` : undefined,
      };
    } catch (e) {
      running = false; mode = '';
      lastError = '软件 RTT 初始化失败：' + String(e && e.message ? e.message : e);
      lastHint = '确认控制块地址正确、ELF 与运行固件一致，且目标 RAM 可读写。';
      emitStatusNow();
      return { ok: false, error: lastError, hint: lastHint };
    }
  }

  async function stop(opts) {
    const silent = !!(opts && opts.silent);
    running = false;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    pollBusy = false;
    if (externalReadSock) { try { externalReadSock.destroy(); } catch (_e) { /* ignore */ } externalReadSock = null; }
    if (externalWriteSock) { try { externalWriteSock.destroy(); } catch (_e) { /* ignore */ } externalWriteSock = null; }
    if (mode === 'openocd' && probe.status().ready) {
      try { await probe.tcl('rtt stop', 1500); } catch (_e) { /* ignore */ }
    }
    for (const w of Array.from(waiters)) { clearTimeout(w.timer); waiters.delete(w); w.resolve({ timed_out: true, aborted: true }); }
    upChannels = [];
    downChannels = [];
    externalChannels = [];
    mode = '';
    address = 0;
    addressSource = '';
    if (!silent) { lastError = ''; lastHint = ''; }
    if (!silent) emitStatusNow();
    return { ok: true, ...state() };
  }

  async function write(text, opts) {
    if (!running) return { ok: false, error: 'RTT 未启动（先启动 RTT）' };
    const s = String(text == null ? '' : text);
    if (!s) return { ok: false, error: '内容为空' };
    const o = opts || {};
    const eol = normalizeEol(o.eol !== undefined ? o.eol : (o.no_eol ? 'none' : 'lf'));
    const payload = /[\r\n]$/.test(s) || !eol ? s : s + eol;
    try {
      if (mode === 'software') {
        const r = await softWrite(writeChannel, payload);
        counters.bytesTx += r.written;
        logLine({ ts: Date.now(), dir: 'tx', channel: writeChannel, text: s.replace(/\r?\n$/, '') });
        emitStatusThrottled();
        return { ok: true, sent: s.replace(/\r?\n$/, ''), written: r.written, ...(r.truncated ? { truncated: true } : {}) };
      }
      if (!externalWriteSock || externalWriteSock.destroyed) {
        return { ok: false, error: `RTT 输入通道 ${writeChannel} 未打开（固件可能未配置 Down Buffer）` };
      }
      await new Promise((resolve, reject) => {
        externalWriteSock.write(Buffer.from(payload, 'utf8'), (err) => (err ? reject(err) : resolve()));
      });
      counters.bytesTx += Buffer.byteLength(payload, 'utf8');
      logLine({ ts: Date.now(), dir: 'tx', channel: writeChannel, text: s.replace(/\r?\n$/, '') });
      emitStatusThrottled();
      return { ok: true, sent: s.replace(/\r?\n$/, '') };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  function recent(n) {
    const k = Math.min(Math.max(Number(n) || 100, 1), 1000);
    return { lines: ring.slice(-k), total_buffered: ring.length, state: state() };
  }

  function clear() {
    ring.length = 0;
    lineBufs.clear();
    return { ok: true };
  }

  function waitFor({ contains, pattern, timeout_ms } = {}) {
    const timeoutMs = Math.min(Math.max(Number(timeout_ms) || 5000, 100), 120000);
    const containsS = contains ? String(contains) : '';
    let regex = null;
    if (pattern) {
      try { regex = new RegExp(String(pattern)); } catch (e) { return Promise.resolve({ ok: false, error: 'pattern 不是合法正则: ' + e.message }); }
    }
    if (!containsS && !regex) return Promise.resolve({ ok: false, error: '至少提供 contains 或 pattern 之一' });
    const test = (item) => {
      if (item.dir !== 'rx') return false;
      if (containsS && item.text.includes(containsS)) return true;
      if (regex && regex.test(item.text)) return true;
      return false;
    };
    const hit = [...ring].reverse().find((it) => test(it));
    if (hit) return Promise.resolve({ ok: true, timed_out: false, line: hit.text, ts: hit.ts, channel: hit.channel, from_recent: true });
    return new Promise((resolve) => {
      const w = {
        test, resolve,
        timer: setTimeout(() => {
          waiters.delete(w);
          resolve({ ok: true, timed_out: true, line: null, ts: Date.now() });
        }, timeoutMs),
      };
      waiters.add(w);
    });
  }

  return { start, stop, write, recent, clear, waitFor, state, parseChannels, setRawSink, injectLine };
}

module.exports = { createRtt };
