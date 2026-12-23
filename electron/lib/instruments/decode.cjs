/* 仪器信号解码（P2-1）：纯函数，不依赖硬件。
 * 支持：
 *  - 逻辑分析仪数字边沿 → I2C / SPI / UART 解码（不自研协议栈，只做“边沿→字节”的判定）
 *  - Saleae/DSLogic 风格 CSV → 归一化通道边沿
 *  - 功耗 CSV（时间/电流/电压）→ 平均电流、电荷、能量积分
 * 所有输入都来自本机采集或用户导入，输出里带 confidence/notes，解析不出就明确说，不猜。 */

function toEdgeList(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const e of arr) {
    if (Array.isArray(e)) { out.push({ t: Number(e[0]), v: Number(e[1]) ? 1 : 0 }); continue; }
    if (e && typeof e === 'object') { out.push({ t: Number(e.t ?? e.time ?? e[0]), v: Number(e.v ?? e.value ?? e.level) ? 1 : 0 }); }
  }
  return out.filter((e) => Number.isFinite(e.t)).sort((a, b) => a.t - b.t);
}

function normEdges(input, names) {
  const src = input && input.channels && typeof input.channels === 'object' ? input.channels : input || {};
  const out = {};
  for (const n of names) out[n] = toEdgeList(src[n]);
  return out;
}

function hexOf(bytes) {
  return bytes.map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

/** I2C：START/STOP（SCL 高时 SDA 跳变）+ SCL 上升沿采样，8 位一字节 + ACK */
function decodeI2c(input, opts) {
  const o = opts || {};
  const e = normEdges(input, ['scl', 'sda']);
  if (!e.scl.length || !e.sda.length) return { ok: false, error: 'I2C 需要 scl 与 sda 两组边沿', confidence: 'none' };
  const maxMessages = Math.max(1, Math.min(Number(o.max_messages) || 64, 512));
  // 合并事件：同一时刻先处理 scl，再处理 sda；START/STOP 判定依赖“SCL 高时 SDA 跳变”
  const ev = [];
  for (const x of e.scl) ev.push({ t: x.t, ch: 'scl', v: x.v, i: ev.length });
  for (const x of e.sda) ev.push({ t: x.t, ch: 'sda', v: x.v, i: ev.length });
  ev.sort((a, b) => (a.t - b.t) || (a.ch === 'scl' ? -1 : 1) || (a.i - b.i));
  let scl = 1; let sda = 1;
  let frame = null;
  let bits = 0; let cur = 0; let acks = [];
  const messages = [];
  let lastStart = 0;
  function finish(reason) {
    if (!frame) return;
    frame.stop_t = sdaTs;
    frame.reason = reason;
    frame.bytes = frame.bytes.slice();
    frame.acks = acks.slice();
    if (frame.bytes.length) {
      frame.address = frame.bytes[0] >> 1;
      frame.rw = (frame.bytes[0] & 1) ? 'read' : 'write';
      frame.note = '首字节按 7 位地址 + R/W 解码；10 位地址需按首两字节人工确认。';
    }
    messages.push(frame);
    frame = null; bits = 0; acks = [];
  }
  let sdaTs = 0;
  for (const x of ev) {
    const prevScl = scl; const prevSda = sda;
    if (x.ch === 'scl') scl = x.v;
    else { sda = x.v; sdaTs = x.t; }
    // START / repeated START：SCL 高，SDA 下降
    if (x.ch === 'sda' && prevSda === 1 && sda === 0 && scl === 1) {
      finish('repeated-start');
      frame = { kind: 'i2c', start_t: x.t, bytes: [], start_condition: 'START' };
      lastStart = x.t;
      bits = 0; acks = [];
      continue;
    }
    // STOP：SCL 高，SDA 上升
    if (x.ch === 'sda' && prevSda === 0 && sda === 1 && scl === 1) {
      finish('stop');
      continue;
    }
    // SCL 上升沿采样
    if (x.ch === 'scl' && prevScl === 0 && scl === 1 && frame) {
      if (bits < 8) {
        cur = ((cur << 1) | sda) & 0xff;
        bits++;
        if (bits === 8) { frame.bytes.push(cur); cur = 0; }
      } else {
        acks.push(sda === 0 ? 'ACK' : 'NACK');
        bits = 0;
      }
    }
    if (messages.length >= maxMessages && !frame) break;
  }
  if (frame) finish('capture-end');
  return {
    ok: true,
    protocol: 'i2c',
    messages: messages.filter((m) => m.bytes && m.bytes.length).map((m) => ({
      ...m,
      bytes_hex: hexOf(m.bytes),
    })),
    stats: { messages: messages.length, start_t: messages[0] ? messages[0].start_t : null, end_t: messages.length ? messages[messages.length - 1].stop_t : null, last_start: lastStart },
    confidence: messages.length ? 'high' : 'low',
    notes: messages.length ? [] : ['没有解出完整字节：确认 scl/sda 通道对应正确、采样率足够（≥ 4×SCL），且空闲电平为高。'],
  };
}

/** SPI：在采样边沿取 MOSI/MISO，CS 可选（有 CS 才切帧） */
function decodeSpi(input, opts) {
  const o = opts || {};
  const e = normEdges(input, ['sclk', 'mosi', 'miso', 'cs']);
  if (!e.sclk.length) return { ok: false, error: 'SPI 需要 sclk 边沿', confidence: 'none' };
  const cpol = Number(o.cpol) ? 1 : 0;
  const cpha = Number(o.cpha) ? 1 : 0;
  const sampleEdge = cpol === cpha ? 'rising' : 'falling';
  const msb = String(o.bit_order || 'msb').toLowerCase() !== 'lsb';
  const bitsPerWord = Math.max(1, Math.min(Number(o.bits) || 8, 32));
  const ev = [];
  for (const x of e.sclk) ev.push({ t: x.t, ch: 'sclk', v: x.v });
  for (const x of e.mosi) ev.push({ t: x.t, ch: 'mosi', v: x.v });
  for (const x of e.miso) ev.push({ t: x.t, ch: 'miso', v: x.v });
  for (const x of e.cs) ev.push({ t: x.t, ch: 'cs', v: x.v });
  ev.sort((a, b) => (a.t - b.t) || (a.ch === 'sclk' ? -1 : 1));
  let sclk = cpol; let mosi = 0; let miso = 0; let cs = e.cs.length ? 1 : 0;
  let frame = null; let mosiBits = []; let misoBits = [];
  const frames = [];
  const maxFrames = Math.max(1, Math.min(Number(o.max_frames) || 64, 512));
  function pushWord() {
    if (!frame) return;
    const m = mosiBits.slice(); const s = misoBits.slice();
    mosiBits = []; misoBits = [];
    if (!m.length) return;
    const toByte = (arr) => {
      let v = 0;
      const seq = msb ? arr : arr.slice().reverse();
      for (const bit of seq) v = ((v << 1) | bit) & 0xffffffff;
      return v;
    };
    frame.words.push({ bits: m.length, mosi: toByte(m), miso: toByte(s), mosi_bits: m.join(''), miso_bits: s.join('') });
  }
  function finish() {
    if (!frame) return;
    pushWord();
    frame.end_t = lastT;
    frames.push(frame);
    frame = null;
  }
  let lastT = 0;
  for (const x of ev) {
    lastT = x.t;
    if (x.ch === 'cs') {
      const prev = cs; cs = x.v;
      if (prev === 1 && cs === 0) { finish(); frame = { kind: 'spi', start_t: x.t, words: [] }; }
      else if (prev === 0 && cs === 1) finish();
      continue;
    }
    if (x.ch === 'mosi') { mosi = x.v; continue; }
    if (x.ch === 'miso') { miso = x.v; continue; }
    const prev = sclk; sclk = x.v;
    const edge = prev === 0 && sclk === 1 ? 'rising' : prev === 1 && sclk === 0 ? 'falling' : '';
    if (!edge) continue;
    if (!frame) frame = { kind: 'spi', start_t: x.t, words: [], note: '未提供 CS：整段捕获作为一帧' };
    if (edge !== sampleEdge) continue;
    mosiBits.push(mosi); misoBits.push(miso);
    if (mosiBits.length >= bitsPerWord) pushWord();
  }
  finish();
  const words = frames.flatMap((f) => f.words || []);
  return {
    ok: true,
    protocol: 'spi',
    mode: `CPOL=${cpol} CPHA=${cpha}（采样 ${sampleEdge} 沿）`,
    frames: frames.slice(0, maxFrames).map((f) => ({
      start_t: f.start_t, end_t: f.end_t,
      words: f.words.map((w) => ({ ...w, mosi_hex: '0x' + w.mosi.toString(16).toUpperCase().padStart(2, '0'), miso_hex: '0x' + w.miso.toString(16).toUpperCase().padStart(2, '0') })),
      ...(f.note ? { note: f.note } : {}),
    })),
    stats: { frames: frames.length, words: words.length },
    confidence: words.length ? 'high' : 'low',
    notes: words.length ? [] : ['没有解出位：确认 sclk/mosi/miso 通道与 CPOL/CPHA 设置；无 CS 时整段捕获会被当成一帧。'],
  };
}

/** UART：已解成字节的串口流按分隔符切帧 */
function decodeUartBytes(bytes, opts) {
  const o = opts || {};
  const term = o.terminator === undefined ? 0x0a : Number(o.terminator);
  const arr = Array.isArray(bytes) ? bytes.map((b) => Number(b) & 0xff) : [];
  const frames = [];
  let cur = [];
  for (const b of arr) {
    if (b === term) { frames.push({ bytes: cur.slice(), terminator: true }); cur = []; }
    else cur.push(b);
    if (frames.length >= (Number(o.max_frames) || 200)) break;
  }
  if (cur.length) frames.push({ bytes: cur, terminator: false });
  const out = frames.map((f) => ({ bytes: f.bytes, bytes_hex: hexOf(f.bytes), text: Buffer.from(f.bytes).toString('utf8').replace(/\r$/, ''), terminated: f.terminator }));
  return { ok: true, protocol: 'uart', frames: out, stats: { frames: out.length, bytes: arr.length }, confidence: arr.length ? 'high' : 'low' };
}

/** UART：从逻辑分析仪 rx 边沿按波特率解码（start bit + 8N1） */
function decodeUartEdges(input, opts) {
  const o = opts || {};
  const baud = Number(o.baud);
  if (!(baud > 0)) return { ok: false, error: '需要 baud（逻辑分析仪解码 UART 的波特率）' };
  const rx = toEdgeList((input && (input.rx || input.sda || input.channels && input.channels.rx)) || []);
  if (rx.length < 2) return { ok: false, error: '需要 rx 通道边沿' };
  const bit = 1 / baud;
  const levelAt = (t) => {
    let v = 1;
    for (const e of rx) { if (e.t <= t) v = e.v; else break; }
    return v;
  };
  const bytes = [];
  const frames = [];
  let i = 0;
  while (i < rx.length) {
    const e = rx[i];
    if (!(e.v === 0 && (i === 0 || rx[i - 1].v === 1))) { i++; continue; }
    const start = e.t;
    let val = 0;
    for (let b = 0; b < 8; b++) {
      const t = start + (1.5 + b) * bit;
      if (t > rx[rx.length - 1].t) break;
      val |= (levelAt(t) & 1) << b;
    }
    const stopT = start + 9.5 * bit;
    const stop = stopT <= rx[rx.length - 1].t ? levelAt(stopT) : 1;
    if (stop === 0) { i++; continue; }
    bytes.push(val);
    frames.push({ t: start, byte: val, hex: '0x' + val.toString(16).toUpperCase().padStart(2, '0'), text: val >= 32 && val < 127 ? String.fromCharCode(val) : '' });
    i++;
  }
  return { ok: true, protocol: 'uart', frames, bytes, stats: { bytes: bytes.length, baud }, confidence: bytes.length ? 'medium' : 'low', notes: bytes.length ? ['按 8N1 解码；非 8N1 或波特率偏差过大时结果不可信。'] : ['没有解出字节：确认 rx 通道、波特率与空闲电平（应为高）。'] };
}

function detectUnit(header, kind) {
  const h = String(header || '').toLowerCase();
  if (kind === 'time') {
    if (h.includes('ns')) return 1e-9;
    if (h.includes('us') || h.includes('µs')) return 1e-6;
    if (h.includes('ms')) return 1e-3;
    return 1;
  }
  if (kind === 'current') {
    if (h.includes('ma')) return 1e-3;
    if (h.includes('ua') || h.includes('µa')) return 1e-6;
    return 1;
  }
  if (kind === 'voltage') {
    if (h.includes('mv')) return 1e-3;
    return 1;
  }
  return 1;
}

/** 解析 Saleae/DSLogic 风格逻辑 CSV：Time, Channel 0, Channel 1 ... → 每通道边沿 */
function parseLogicCsv(text, opts) {
  const o = opts || {};
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  if (lines.length < 2) return { ok: false, error: 'CSV 至少需要表头 + 1 行数据' };
  const header = lines[0].split(',').map((s) => s.trim());
  const timeIdx = header.findIndex((h) => /time|时间/i.test(h));
  if (timeIdx < 0) return { ok: false, error: 'CSV 表头缺少时间列（Time）' };
  const tScale = detectUnit(header[timeIdx], 'time');
  const chIdx = header.map((h, i) => ({ h, i })).filter((x) => x.i !== timeIdx && /(channel|ch\s*\d|^d\d+$|^io\d+$)/i.test(x.h));
  if (!chIdx.length) return { ok: false, error: 'CSV 表头没有通道列（Channel 0 / CH0 / D0）' };
  const channels = {};
  for (const c of chIdx) channels[c.h] = [];
  let prev = {};
  let rows = 0;
  for (const line of lines.slice(1)) {
    const cols = line.split(',');
    const t = Number(cols[timeIdx]) * tScale;
    if (!Number.isFinite(t)) continue;
    rows++;
    for (const c of chIdx) {
      const raw = Number(String(cols[c.i] || '').trim());
      if (!Number.isFinite(raw)) continue;
      const v = raw ? 1 : 0;
      if (prev[c.h] === undefined || prev[c.h] !== v) { channels[c.h].push({ t, v }); prev[c.h] = v; }
    }
  }
  return { ok: true, channels, names: chIdx.map((c) => c.h), rows, time_unit_s: tScale, ...(o.max_rows && rows > o.max_rows ? { truncated: true } : {}) };
}

/** 解析功耗 CSV：Time, Current [A/mA/uA], Voltage [V/mV] → 归一化样本 */
function parsePowerCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
  if (lines.length < 2) return { ok: false, error: 'CSV 至少需要表头 + 1 行数据' };
  const header = lines[0].split(',').map((s) => s.trim());
  const tIdx = header.findIndex((h) => /time|时间/i.test(h));
  const iIdx = header.findIndex((h) => /current|电流|amp|^i\b/i.test(h));
  if (tIdx < 0 || iIdx < 0) return { ok: false, error: 'CSV 需要 Time 与 Current 列' };
  const vIdx = header.findIndex((h) => /voltage|电压|volt|^v\b/i.test(h));
  const tScale = detectUnit(header[tIdx], 'time');
  const iScale = detectUnit(header[iIdx], 'current');
  const vScale = vIdx >= 0 ? detectUnit(header[vIdx], 'voltage') : 1;
  const samples = [];
  for (const line of lines.slice(1)) {
    const c = line.split(',');
    const t = Number(c[tIdx]) * tScale;
    const cur = Number(c[iIdx]) * iScale;
    if (!Number.isFinite(t) || !Number.isFinite(cur)) continue;
    const v = vIdx >= 0 && Number.isFinite(Number(c[vIdx])) ? Number(c[vIdx]) * vScale : null;
    samples.push({ t, i: cur, v });
  }
  return { ok: true, samples, columns: { time: header[tIdx], current: header[iIdx], ...(vIdx >= 0 ? { voltage: header[vIdx] } : {}) } };
}

/** 功耗积分：梯形法；输出平均电流、电荷(mAh)、能量(mJ)、平均功率(mW)，支持按 marker 分窗口 */
function analyzePower(samples, opts) {
  const o = opts || {};
  const arr = (Array.isArray(samples) ? samples : []).filter((s) => Number.isFinite(s.t) && Number.isFinite(s.i)).sort((a, b) => a.t - b.t);
  if (arr.length < 2) return { ok: false, error: '至少需要 2 个样本才能积分', blocked: true };
  function window(list) {
    let charge = 0; let energy = 0; let dur = list[list.length - 1].t - list[0].t;
    let iMin = Infinity; let iMax = -Infinity; let sumI = 0; let sumV = 0; let vN = 0;
    for (let k = 0; k < list.length; k++) {
      const s = list[k];
      iMin = Math.min(iMin, s.i); iMax = Math.max(iMax, s.i); sumI += s.i;
      if (s.v !== null && s.v !== undefined) { sumV += s.v; vN++; }
      if (k === 0) continue;
      const p = list[k - 1];
      const dt = s.t - p.t;
      if (dt <= 0) continue;
      const iAvg = (s.i + p.i) / 2;
      charge += iAvg * dt;
      if (s.v !== null && p.v !== null && s.v !== undefined && p.v !== undefined) energy += ((s.i + p.i) / 2) * ((s.v + p.v) / 2) * dt;
    }
    return {
      duration_s: dur,
      samples: list.length,
      avg_current_a: sumI / list.length,
      min_current_a: iMin,
      max_current_a: iMax,
      avg_voltage_v: vN ? sumV / vN : null,
      charge_c: charge,
      charge_mah: charge / 3.6,
      energy_mj: energy * 1000,
      avg_power_mw: dur > 0 && energy > 0 ? (energy / dur) * 1000 : (vN ? (sumV / vN) * (sumI / list.length) * 1000 : null),
    };
  }
  const total = window(arr);
  const markers = Array.isArray(o.markers) ? o.markers.filter((m) => Number.isFinite(Number(m && m.t))).sort((a, b) => Number(a.t) - Number(b.t)) : [];
  let windows = [];
  if (markers.length >= 2) {
    for (let k = 1; k < markers.length; k++) {
      const from = Number(markers[k - 1].t); const to = Number(markers[k].t);
      const list = arr.filter((s) => s.t >= from && s.t <= to);
      if (list.length >= 2) windows.push({ from, to, label: `${markers[k - 1].name || k - 1} → ${markers[k].name || k}`, ...window(list) });
    }
  } else if (markers.length === 1) {
    const from = Number(markers[0].t);
    const list = arr.filter((s) => s.t >= from);
    if (list.length >= 2) windows.push({ from, to: arr[arr.length - 1].t, label: `${markers[0].name || 'marker'} → end`, ...window(list) });
  }
  return { ok: true, total, windows, confidence: total.samples >= 10 ? 'high' : 'medium', notes: ['按梯形法积分；若采样率过低或包含探头量程切换，绝对值只能作趋势参考。'] };
}

module.exports = {
  decodeI2c, decodeSpi, decodeUartBytes, decodeUartEdges,
  parseLogicCsv, parsePowerCsv, analyzePower, toEdgeList, hexOf,
};
