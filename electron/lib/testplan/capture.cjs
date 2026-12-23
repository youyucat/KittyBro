/* 串口条件捕获与时间线（P0-2 的判定原语）。
 * 一次调用完成“发送 → 等待截止条件 → 取回带 tMs 的帧”，避免模型轮询错过毫秒级窗口。 */

function delay(ms) { return new Promise((r) => setTimeout(r, Math.max(0, ms))); }
function normHex(s) { return String(s == null ? '' : s).replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '').toUpperCase(); }
function frameHex(frame) {
  try { return Buffer.from(String(frame.text || ''), 'utf8').toString('hex').toUpperCase(); } catch (_e) { return ''; }
}

async function ensureSerial(serial, project, argPort, argBaud) {
  const st = serial && serial.state ? serial.state() : null;
  if (st && st.open) return { ok: true, opened: false, path: st.path, baud: st.baud };
  const port = String(argPort || (project && project.serial && project.serial.port) || '').trim();
  if (!port) return { ok: false, blocked: true, error: '串口未打开且没有可用端口：请在 target.serial.port 指定，或先在「工程/设备」填写默认串口。' };
  const baud = Number(argBaud) || Number(project && project.serial && project.serial.baud) || 115200;
  const r = await serial.open(port, baud);
  if (!r || !r.ok) return { ok: false, blocked: true, error: `打开串口 ${port} @ ${baud} 失败：${(r && r.error) || 'unknown'}` };
  return { ok: true, opened: true, path: port, baud };
}

function evalCaptureExpect(expect, frames, bytes) {
  const list = Array.isArray(expect) ? expect : (expect ? [expect] : []);
  const textAll = frames.map((f) => String(f.text || '')).join('\n');
  return list.map((e) => {
    const kind = String(e.kind || '');
    const value = e.value;
    let pass = false;
    let actual = '';
    if (kind === 'contains') { pass = textAll.includes(String(value)); actual = pass ? 'found' : 'not found'; }
    else if (kind === 'not_contains') { pass = !textAll.includes(String(value)); actual = pass ? 'absent' : 'found'; }
    else if (kind === 'regex') {
      try { const re = new RegExp(String(value)); pass = re.test(textAll); actual = pass ? 'matched' : 'no match'; } catch (_err) { pass = false; actual = 'invalid regex'; }
    } else if (kind === 'exact_hex') {
      const want = normHex(value);
      const got = normHex(bytes && bytes.hex ? bytes.hex : '');
      const gotFrames = frames.map(frameHex).join('');
      pass = got === want || gotFrames === want || got.endsWith(want);
      actual = got.length > 120 ? got.slice(0, 120) + '…' : got;
    } else if (kind === 'equals') {
      pass = textAll.trim() === String(value).trim();
      actual = textAll.trim().slice(0, 200);
    } else if (kind === 'in_range') {
      const nums = textAll.match(/-?\d+(\.\d+)?/g) || [];
      const n = nums.length ? Number(nums[0]) : NaN;
      pass = Number.isFinite(n) && n >= Number(e.min) && n <= Number(e.max);
      actual = Number.isFinite(n) ? String(n) : 'no number';
    }
    return { kind, value: value === undefined ? null : value, pass, actual };
  });
}

/**
 * 条件捕获。send: { text | hex, eol }；stop: { untilText | untilRegex | bytes | silenceMs, timeoutMs }
 * 返回 frames[{tMs,dir,text,hex}]、bytes 摘要与 expect 断言结果。
 */
async function capture({ serial, project, send, stop, expect, port, baud, include_recent }) {
  const open = await ensureSerial(serial, project, port, baud);
  if (!open.ok) return { ok: false, blocked: !!open.blocked, error: open.error };
  const st0 = serial.state();
  if (!st0.open) return { ok: false, blocked: true, error: '串口未就绪' };
  const s = stop && typeof stop === 'object' ? stop : {};
  const timeoutMs = Math.min(Math.max(Number(s.timeoutMs) || Number(s.timeout_ms) || 1500, 100), 60000);
  const mark = include_recent ? 0 : Date.now();
  let sent = '';
  if (send && typeof send === 'object' && (send.text !== undefined || send.hex !== undefined)) {
    const text = send.hex !== undefined ? String(send.hex) : String(send.text || '');
    const w = serial.write(text, { hex: send.hex !== undefined, eol: send.eol });
    if (!w || !w.ok) return { ok: false, blocked: false, error: `串口发送失败：${(w && w.error) || 'unknown'}`, opened: open.opened };
    sent = w.sent || text;
  }
  const untilText = s.untilText !== undefined ? String(s.untilText) : '';
  let untilRe = null;
  if (s.untilRegex) { try { untilRe = new RegExp(String(s.untilRegex)); } catch (_e) { untilRe = null; } }
  const wantBytes = Number(s.bytes) > 0 ? Number(s.bytes) : 0;
  const silenceMs = Number(s.silenceMs) > 0 ? Number(s.silenceMs) : 0;
  const started = Date.now();
  let frames = [];
  let bytes = { length: 0, hex: '' };
  let timedOut = false;
  let lastNewAt = 0;
  let lastCount = 0;
  while (true) {
    const recent = serial.recent(1000);
    frames = (recent.lines || []).filter((l) => l && l.ts >= mark && l.dir !== 'sys');
    bytes = serial.bytesSince ? serial.bytesSince(mark) : { length: 0, hex: '' };
    if (frames.length !== lastCount) { lastCount = frames.length; lastNewAt = Date.now(); }
    const textAll = frames.map((f) => String(f.text || '')).join('\n');
    let stopHit = false;
    if (untilText) stopHit = textAll.includes(untilText);
    if (!stopHit && untilRe) stopHit = untilRe.test(textAll);
    if (!stopHit && wantBytes) stopHit = bytes.length >= wantBytes;
    if (!stopHit && silenceMs && frames.length && Date.now() - lastNewAt >= silenceMs) stopHit = true;
    if (stopHit) break;
    if (Date.now() - started >= timeoutMs) { timedOut = true; break; }
    await delay(20);
  }
  const elapsed = Date.now() - started;
  const outFrames = frames.slice(-300).map((f) => ({
    tMs: Math.max(0, f.ts - mark), dir: f.dir, text: String(f.text || '').slice(0, 2000), hex: frameHex(f),
  }));
  const checks = evalCaptureExpect(expect, frames, bytes);
  const matched = checks.length ? checks.every((c) => c.pass) : null;
  return {
    ok: matched !== false,
    timed_out: timedOut,
    matched,
    checks,
    sent,
    frames: outFrames,
    frame_count: frames.length,
    bytes: { length: bytes.length, hex: bytes.hex ? (bytes.hex.length > 2000 ? bytes.hex.slice(0, 2000) + '…' : bytes.hex) : '' },
    elapsed_ms: elapsed,
    serial: { path: open.path, baud: open.baud, opened_by_capture: open.opened },
    ...(timedOut ? { note: `等待截止条件超时（${timeoutMs}ms）：若板卡启动更慢，调大 stop.timeoutMs 或 setup.wait_boot_ms。` } : {}),
  };
}

/** 时间线：固定窗口内收集帧，给出相对首帧的 tMs 与周期抖动统计 */
async function timeline({ serial, project, duration_ms, send, port, baud }) {
  const open = await ensureSerial(serial, project, port, baud);
  if (!open.ok) return { ok: false, blocked: !!open.blocked, error: open.error };
  const dur = Math.min(Math.max(Number(duration_ms) || 2000, 50), 60000);
  const mark = Date.now();
  let sent = '';
  if (send && typeof send === 'object' && (send.text !== undefined || send.hex !== undefined)) {
    const text = send.hex !== undefined ? String(send.hex) : String(send.text || '');
    const w = serial.write(text, { hex: send.hex !== undefined, eol: send.eol });
    if (!w || !w.ok) return { ok: false, blocked: false, error: `串口发送失败：${(w && w.error) || 'unknown'}` };
    sent = w.sent || text;
  }
  await delay(dur);
  const recent = serial.recent(1000);
  const frames = (recent.lines || []).filter((l) => l && l.ts >= mark && l.dir === 'rx');
  const out = frames.map((f, i) => ({ index: i, tMs: Math.max(0, f.ts - mark), text: String(f.text || '').slice(0, 2000), hex: frameHex(f) }));
  const intervals = [];
  for (let i = 1; i < frames.length; i++) intervals.push(frames[i].ts - frames[i - 1].ts);
  let jitter = null;
  if (intervals.length >= 2) {
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const variance = intervals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / intervals.length;
    jitter = {
      mean_ms: Math.round(mean * 100) / 100,
      std_ms: Math.round(Math.sqrt(variance) * 100) / 100,
      min_ms: Math.min(...intervals), max_ms: Math.max(...intervals),
      max_abs_dev_ms: Math.round(Math.max(...intervals.map((x) => Math.abs(x - mean))) * 100) / 100,
    };
  }
  return {
    ok: true, sent, duration_ms: dur, frames: out, frame_count: out.length,
    jitter, serial: { path: open.path, baud: open.baud, opened_by_capture: open.opened },
    note: '时间线用于看周期/抖动：tMs 相对本次调用开始（若发送则包含发送时刻）。',
  };
}

module.exports = { capture, timeline, ensureSerial, evalCaptureExpect };
