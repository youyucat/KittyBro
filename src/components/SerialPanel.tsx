import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EmbedCtx, SerialLine, SerialPortInfo } from '../lib/types';
import { fmtClock } from '../lib/toolMeta';
import { bytesToHex, colorFor, fmtByteCount, fmtValue, hexToBytes } from '../lib/wave';
import { base64ToBytes, crc16Modbus, feedFireWater, feedJustFloat, hexDump, xor8 } from '../lib/serialProto';
import { LineChart, type ChartSeries } from './Chart';
import { IconUsb, IconRefresh, IconPause, IconPlay, IconExternal, IconDownload, IconTrash } from './Icons';

const HISTORY_KEY = 'ea.serial.history';
const MACRO_KEY = 'ea.serial.macros';

interface SendMacro { id: string; name: string; data: string; hex: boolean; eol: string; }

function loadMacros(): SendMacro[] {
  try {
    const raw = localStorage.getItem(MACRO_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((m) => m && typeof m.data === 'string').slice(-40).map((m, i) => ({
      id: String(m.id || `m${i}`),
      name: String(m.name || `指令 ${i + 1}`).slice(0, 24),
      data: String(m.data),
      hex: !!m.hex,
      eol: ['lf', 'crlf', 'cr', 'none'].includes(m.eol) ? m.eol : 'lf',
    }));
  } catch (_e) { return []; }
}

/* 实时仪表盘（VOFA+ 风格表盘，真实通道最新值 + 当前时间窗范围） */
function MiniGauge({ label, value, min, max, color }: { label: string; value: number | undefined; min: number; max: number; color: string }) {
  const hasVal = value !== undefined && Number.isFinite(value);
  const span = Math.max(1e-9, max - min);
  const norm = hasVal ? Math.max(0, Math.min(1, (value - min) / span)) : 0;
  const cx = 66, cy = 60, r = 42;
  const polar = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };
  const a0 = 150;
  const sweep = 240;
  const a1 = a0 + sweep;
  const p0 = polar(a0);
  const p1 = polar(a1);
  const arc = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} A ${r} ${r} 0 1 1 ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  const needle = polar(a0 + sweep * norm);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const a = a0 + sweep * f;
    const rad = (a * Math.PI) / 180;
    const x1 = cx + (r - 5) * Math.cos(rad);
    const y1 = cy + (r - 5) * Math.sin(rad);
    const x2 = cx + (r + 1) * Math.cos(rad);
    const y2 = cy + (r + 1) * Math.sin(rad);
    return { x1, y1, x2, y2 };
  });
  return (
    <div className="flex flex-col items-center min-w-[118px]">
      <svg width="132" height="96" viewBox="0 0 132 100" className="overflow-visible">
        <path d={arc} fill="none" stroke="#000" strokeOpacity={0.08} strokeWidth={7} strokeLinecap="round" />
        <path d={arc} fill="none" stroke={color} strokeOpacity={0.85} strokeWidth={7} strokeLinecap="round" pathLength={100} strokeDasharray={`${(norm * 100).toFixed(1)} 100`} />
        {ticks.map((t, i) => <line key={i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} stroke="#8a8a8e" strokeWidth={1} />)}
        <line x1={cx} y1={cy} x2={needle.x} y2={needle.y} stroke={color} strokeWidth={2.2} strokeLinecap="round" />
        <circle cx={cx} cy={cy} r={4} fill={color} />
        <text x={cx} y={94} textAnchor="middle" fontSize={9.5} fill="#6e6e73" className="mono-num">
          {hasVal ? fmtValue(value) : '—'}
        </text>
      </svg>
      <div className="flex items-center gap-1 text-[10px] -mt-1">
        <span className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
        <span className="font-medium">{label}</span>
      </div>
      <div className="text-[9px] text-subink/55 mono-num">{fmtValue(min)} ~ {fmtValue(max)}</div>
    </div>
  );
}

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(-30) : [];
  } catch (_e) { return []; }
}

export default function SerialPanel({ ctx }: { ctx: EmbedCtx }) {
  const { project, serialStatus, serialLines } = ctx;
  const [ports, setPorts] = useState<SerialPortInfo[]>([]);
  const [port, setPort] = useState('');
  const [baud, setBaud] = useState('115200');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [input, setInput] = useState('');

  /* 串口工具增强 */
  const [timestamps, setTimestamps] = useState(true);
  const [hexView, setHexView] = useState(false);
  const [hexSend, setHexSend] = useState(false);
  const [eol, setEol] = useState('lf');
  const [paused, setPaused] = useState(false);
  const [frozen, setFrozen] = useState<SerialLine[] | null>(null);
  const [filter, setFilter] = useState('');
  const [history, setHistory] = useState<string[]>(loadHistory);
  const [histIdx, setHistIdx] = useState<number | null>(null);
  const [sendErr, setSendErr] = useState('');
  /* 协议波形（真实串口字节流解析：FireWater / JustFloat） */
  const [view, setView] = useState<'log' | 'wave'>('log');
  const [protocol, setProtocol] = useState<'firewater' | 'justfloat'>('firewater');
  const [waveWindowSec, setWaveWindowSec] = useState(10);
  const [wavePaused, setWavePaused] = useState(false);
  const [waveChannels, setWaveChannels] = useState<{ index: number; visible: boolean; color: string }[]>([]);
  const [waveSeries, setWaveSeries] = useState<ChartSeries[]>([]);
  const [waveLatest, setWaveLatest] = useState<number[]>([]);
  const [waveStats, setWaveStats] = useState({ frames: 0, fps: 0, ch: 0 });
  const [waveRanges, setWaveRanges] = useState<Record<number, { min: number; max: number }>>({});
  const [waveMaxPoints, setWaveMaxPoints] = useState(20000);
  const [showGauge, setShowGauge] = useState(false);
  const [hexRev, setHexRev] = useState(0);
  /* 完整串口参数 / 控制信号 / 收发过滤 */
  const [dataBits, setDataBits] = useState('8');
  const [stopBits, setStopBits] = useState('1');
  const [parity, setParity] = useState('none');
  const [flow, setFlow] = useState('none');
  const [signals, setSignals] = useState({ dtr: true, rts: true, brk: false });
  const [showRx, setShowRx] = useState(true);
  const [showTx, setShowTx] = useState(true);
  /* 周期发送 / 校验 / 快捷指令 */
  const [periodicMs, setPeriodicMs] = useState('1000');
  const [periodicOn, setPeriodicOn] = useState(false);
  const [crcMode, setCrcMode] = useState<'none' | 'modbus' | 'xor'>('none');
  const [macros, setMacros] = useState<SendMacro[]>(loadMacros);
  const [macroName, setMacroName] = useState('');

  const logRef = useRef<HTMLDivElement | null>(null);
  const hexViewRef = useRef(hexView);
  const rawRingRef = useRef<Uint8Array>(new Uint8Array(0));
  const waveRef = useRef({
    carry: new Uint8Array(0) as Uint8Array,
    textCarry: '',
    samples: {} as Record<number, { t: number; v: number }[]>,
    latest: [] as number[],
    frames: 0,
    chCount: 0,
    paused: false,
    windowMs: 10000,
    maxPoints: 20000,
    lastFlushAt: 0,
    fpsFrames: 0,
    fpsAt: 0,
    fps: 0,
    flushTimer: null as ReturnType<typeof setTimeout> | null,
  });
  const visibleRef = useRef<Record<number, boolean>>({});
  const protocolRef = useRef(protocol);

  useEffect(() => { hexViewRef.current = hexView; }, [hexView]);
  useEffect(() => { protocolRef.current = protocol; }, [protocol]);
  useEffect(() => { waveRef.current.paused = wavePaused; }, [wavePaused]);
  useEffect(() => { waveRef.current.windowMs = waveWindowSec * 1000; }, [waveWindowSec]);
  useEffect(() => { waveRef.current.maxPoints = Math.max(1000, Number(waveMaxPoints) || 20000); }, [waveMaxPoints]);

  /* 串口打开后同步真实参数 / 控制信号状态 */
  useEffect(() => {
    if (!serialStatus.open) { setSignals({ dtr: true, rts: true, brk: false }); setPeriodicOn(false); return; }
    if (serialStatus.dataBits) setDataBits(String(serialStatus.dataBits));
    if (serialStatus.stopBits) setStopBits(String(serialStatus.stopBits));
    if (serialStatus.parity) setParity(serialStatus.parity);
    if (serialStatus.flow) setFlow(serialStatus.flow);
    setSignals({ dtr: serialStatus.dtr !== false, rts: serialStatus.rts !== false, brk: !!serialStatus.brk });
  }, [serialStatus.open, serialStatus.dataBits, serialStatus.stopBits, serialStatus.parity, serialStatus.flow, serialStatus.dtr, serialStatus.rts, serialStatus.brk]);

  const buildWaveSeries = () => {
    const w = waveRef.current;
    const vis = visibleRef.current;
    const n = w.chCount;
    let tEnd = 0;
    for (let i = 0; i < n; i++) { const arr = w.samples[i]; if (arr && arr.length) tEnd = Math.max(tEnd, arr[arr.length - 1].t); }
    const cutoff = tEnd - w.windowMs - 1000;
    const series: ChartSeries[] = [];
    for (let i = 0; i < n; i++) {
      if (vis[i] === false) continue;
      const arr = w.samples[i] || [];
      let idx = 0;
      while (idx < arr.length && arr[idx].t < cutoff) idx++;
      series.push({ key: 'ch' + i, name: 'CH' + i, color: colorFor(i), points: idx > 0 ? arr.slice(idx) : arr });
    }
    return series;
  };

  const flushWave = (now: number) => {
    const w = waveRef.current;
    w.lastFlushAt = now;
    if (!w.fpsAt) { w.fpsAt = now; w.fpsFrames = w.frames; }
    if (now - w.fpsAt >= 1000) {
      const dt = Math.max(1, now - w.fpsAt);
      w.fps = Math.round(((w.frames - w.fpsFrames) * 1000) / dt);
      w.fpsFrames = w.frames;
      w.fpsAt = now;
    }
    const n = w.chCount;
    setWaveChannels((prev) => {
      if (prev.length === n) return prev;
      const next: { index: number; visible: boolean; color: string }[] = [];
      for (let i = 0; i < n; i++) next.push(prev[i] || { index: i, visible: visibleRef.current[i] !== false, color: colorFor(i) });
      return next;
    });
    setWaveLatest(w.latest.slice(0, n));
    setWaveSeries(buildWaveSeries());
    setWaveStats({ frames: w.frames, fps: w.fps, ch: n });
    // 仪表盘量程：当前时间窗内各通道 min/max
    const ranges: Record<number, { min: number; max: number }> = {};
    let tEnd = 0;
    for (let i = 0; i < n; i++) { const arr = w.samples[i]; if (arr && arr.length) tEnd = Math.max(tEnd, arr[arr.length - 1].t); }
    const cutoff = tEnd - w.windowMs;
    for (let i = 0; i < n; i++) {
      const arr = w.samples[i] || [];
      let mn = Infinity, mx = -Infinity;
      for (let j = arr.length - 1; j >= 0 && arr[j].t >= cutoff; j--) {
        const v = arr[j].v;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (Number.isFinite(mn) && Number.isFinite(mx)) ranges[i] = { min: mn, max: mx };
      else if (w.latest[i] !== undefined) ranges[i] = { min: w.latest[i] - 1, max: w.latest[i] + 1 };
    }
    setWaveRanges(ranges);
  };

  const pushWaveFrame = (vals: number[], now: number) => {
    const w = waveRef.current;
    if (!vals.length) return;
    w.frames++;
    if (vals.length > w.chCount) w.chCount = vals.length;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      w.latest[i] = v;
      if (!w.samples[i]) w.samples[i] = [];
      w.samples[i].push({ t: now, v });
    }
    if ((w.frames & 7) === 0) {
      const maxPts = Math.max(1000, w.maxPoints || 20000);
      const cutoff = now - w.windowMs - 3000;
      for (const key of Object.keys(w.samples)) {
        const k = Number(key);
        const arr = w.samples[k];
        let cut = 0;
        while (cut < arr.length && arr[cut].t < cutoff) cut++;
        let nextArr = cut > 0 ? (cut >= arr.length ? [] : arr.slice(cut)) : arr;
        if (nextArr.length > maxPts) nextArr = nextArr.slice(-maxPts);
        w.samples[k] = nextArr;
      }
    }
    if (now - w.lastFlushAt >= 100) flushWave(now);
    else if (!w.flushTimer) {
      w.flushTimer = setTimeout(() => { w.flushTimer = null; flushWave(Date.now()); }, 100);
    }
  };

  const clearWave = () => {
    const w = waveRef.current;
    if (w.flushTimer) { clearTimeout(w.flushTimer); w.flushTimer = null; }
    w.carry = new Uint8Array(0);
    w.textCarry = '';
    w.samples = {};
    w.latest = [];
    w.frames = 0;
    w.chCount = 0;
    w.paused = false;
    w.fpsFrames = 0;
    w.fpsAt = 0;
    w.fps = 0;
    w.lastFlushAt = 0;
    visibleRef.current = {};
    setWaveChannels([]);
    setWaveSeries([]);
    setWaveLatest([]);
    setWaveStats({ frames: 0, fps: 0, ch: 0 });
    setWaveRanges({});
  };

  /* 原始字节订阅：RealData HEX 显示 + FireWater/JustFloat 真实协议解析 */
  useEffect(() => {
    const off = window.api.onSerialBytes((p) => {
      if (!p || !p.base64) return;
      const bytes = base64ToBytes(p.base64);
      if (!bytes.length) return;
      const prev = rawRingRef.current;
      const merged = new Uint8Array(prev.length + bytes.length);
      merged.set(prev, 0);
      merged.set(bytes, prev.length);
      rawRingRef.current = merged.length > 16384 ? merged.slice(merged.length - 16384) : merged;
      if (hexViewRef.current) setHexRev((n) => n + 1);
      const w = waveRef.current;
      if (w.paused) return;
      const now = Date.now();
      if (protocolRef.current === 'justfloat') {
        const r = feedJustFloat(w.carry, bytes);
        w.carry = r.rest;
        for (const f of r.frames) pushWaveFrame(f, now);
      } else {
        const txt = new TextDecoder('utf-8').decode(bytes);
        const r = feedFireWater(w.textCarry, txt);
        w.textCarry = r.rest;
        for (const f of r.frames) pushWaveFrame(f, now);
      }
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 串口开关状态变化时清空波形与原始字节缓存 */
  const prevOpenRef = useRef(false);
  useEffect(() => {
    if (serialStatus.open !== prevOpenRef.current) {
      prevOpenRef.current = serialStatus.open;
      clearWave();
      rawRingRef.current = new Uint8Array(0);
      setHexRev((n) => n + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialStatus.open]);

  const toggleWaveChannel = (index: number) => {
    const cur = visibleRef.current[index] !== false;
    visibleRef.current[index] = !cur;
    setWaveChannels((prev) => prev.map((c) => (c.index === index ? { ...c, visible: !cur } : c)));
    setWaveSeries(buildWaveSeries());
  };

  const exportWaveCsv = () => {
    const w = waveRef.current;
    const n = w.chCount;
    if (!n) { ctx.toast('还没有协议波形数据'); return; }
    const timeSet = new Set<number>();
    for (let i = 0; i < n; i++) for (const p of w.samples[i] || []) timeSet.add(p.t);
    const times = Array.from(timeSet).sort((a, b) => a - b);
    if (!times.length) { ctx.toast('还没有协议波形数据'); return; }
    const header = ['time_iso', 't_ms', ...Array.from({ length: n }, (_, i) => `ch${i}`)].join(',');
    const rows = times.map((t) => {
      const vals = Array.from({ length: n }, (_, i) => {
        const arr = w.samples[i] || [];
        for (let j = arr.length - 1; j >= 0; j--) {
          if (Math.abs(arr[j].t - t) <= 3) return String(arr[j].v);
          if (arr[j].t < t - 3) break;
        }
        return '';
      });
      return [new Date(t).toISOString(), String(t), ...vals].join(',');
    });
    const csv = '\uFEFF' + [header, ...rows].join('\r\n');
    try {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `embedagent-serial-${protocol}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
      ctx.toast(`已导出 ${times.length} 帧串口波形 CSV`);
    } catch (e) { ctx.toast('导出失败：' + String(e)); }
  };

  const clearMonitor = () => {
    void ctx.serialClear();
    rawRingRef.current = new Uint8Array(0);
    setHexRev((n) => n + 1);
    clearWave();
  };

  const hexRows = useMemo(() => (hexView ? hexDump(rawRingRef.current) : []), [hexView, hexRev]);

  const refreshPorts = async () => {
    const r = await window.api.serialList();
    setPorts(r.ports || []);
    if (r.error) setErr(r.error);
  };
  useEffect(() => { void refreshPorts(); }, []);
  useEffect(() => {
    const ps = (project && project.serial) || null;
    if (ps) {
      setPort((prev) => prev || ps.port || '');
      setBaud(String(ps.baud || 115200));
    }
  }, [project?.dir]);
  useEffect(() => {
    if (serialStatus.open) {
      setPort(serialStatus.path);
      setBaud(String(serialStatus.baud));
    }
  }, [serialStatus.open, serialStatus.path, serialStatus.baud]);

  useEffect(() => {
    if (!autoScroll || paused) return;
    const raf = requestAnimationFrame(() => {
      const el = logRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [serialLines.length, autoScroll, paused, filter, hexView]);

  const togglePause = () => {
    if (paused) { setPaused(false); setFrozen(null); }
    else { setFrozen(serialLines); setPaused(true); }
  };

  const toggleSignal = async (key: 'dtr' | 'rts' | 'brk') => {
    if (!serialStatus.open) { setErr('请先打开串口'); return; }
    setErr('');
    const next = { ...signals, [key]: !signals[key] };
    const r = await window.api.serialSignals({ [key]: next[key] });
    if (r && r.ok) setSignals(next);
    else setErr((r && r.error) || '设置控制信号失败');
  };

  /* HEX 发送附加校验：Modbus CRC16（低字节在前）或 XOR8 */
  const appendCrc = (raw: string, mode: 'none' | 'modbus' | 'xor') => {
    const chk = hexToBytes(raw);
    if (!chk.ok || !chk.bytes) return chk;
    if (mode === 'none') return chk;
    const body = chk.bytes;
    if (mode === 'modbus') {
      const crc = crc16Modbus(body);
      const out = new Uint8Array(body.length + 2);
      out.set(body, 0);
      out[body.length] = crc & 0xff;
      out[body.length + 1] = (crc >> 8) & 0xff;
      return { ok: true, bytes: out };
    }
    const x = xor8(body);
    const out = new Uint8Array(body.length + 1);
    out.set(body, 0);
    out[body.length] = x;
    return { ok: true, bytes: out };
  };

  const doOpen = async () => {
    setErr('');
    if (!port.trim()) { setErr('请填写或选择串口端口'); return; }
    setBusy(true);
    try {
      await ctx.serialOpen(port.trim(), Number(baud) || 115200, {
        dataBits: Number(dataBits), stopBits: Number(stopBits), parity, flow,
      });
    } finally { setBusy(false); }
  };

  const pushHistory = (t: string) => {
    setHistory((prev) => {
      const next = [...prev.filter((x) => x !== t), t].slice(-30);
      try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch (_e) { /* ignore */ }
      return next;
    });
  };

  const doSend = async () => {
    const t = input;
    if (!t.trim()) return;
    setSendErr('');
    let payload = t;
    if (hexSend) {
      const chk = appendCrc(t, crcMode);
      if (!chk.ok || !chk.bytes) { setSendErr(chk.error || 'HEX 格式错误'); return; }
      payload = bytesToHex(chk.bytes);
    }
    pushHistory(t);
    setHistIdx(null);
    setInput('');
    await ctx.serialSend(payload, { eol, hex: hexSend });
  };

  /* 周期发送：按当前输入内容 + HEX/EOL/CRC 设置定时发送，不清空输入框 */
  useEffect(() => {
    if (!periodicOn || !serialStatus.open) return;
    const ms = Math.max(50, Number(periodicMs) || 1000);
    const timer = setInterval(() => {
      const t = input;
      if (!t.trim()) return;
      if (hexSend) {
        const chk = appendCrc(t, crcMode);
        if (chk.ok && chk.bytes) void ctx.serialSend(bytesToHex(chk.bytes), { eol, hex: true });
      } else {
        void ctx.serialSend(t, { eol, hex: false });
      }
    }, ms);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodicOn, serialStatus.open, periodicMs, input, hexSend, eol, crcMode]);

  const saveMacro = () => {
    const data = input;
    if (!data.trim()) { ctx.toast('请先在发送框输入要保存的内容'); return; }
    const name = macroName.trim() || `指令 ${macros.length + 1}`;
    const next = [...macros.filter((m) => !(m.name === name && m.data === data)), {
      id: 'm' + Date.now().toString(36), name: name.slice(0, 24), data, hex: hexSend, eol,
    }].slice(-40);
    setMacros(next);
    try { localStorage.setItem(MACRO_KEY, JSON.stringify(next)); } catch (_e) { /* ignore */ }
    setMacroName('');
  };
  const removeMacro = (id: string) => {
    const next = macros.filter((m) => m.id !== id);
    setMacros(next);
    try { localStorage.setItem(MACRO_KEY, JSON.stringify(next)); } catch (_e) { /* ignore */ }
  };
  const sendMacro = async (m: SendMacro) => {
    if (!serialStatus.open) { setSendErr('串口未打开'); return; }
    setSendErr('');
    if (m.hex) {
      const chk = appendCrc(m.data, crcMode);
      if (!chk.ok || !chk.bytes) { setSendErr(chk.error || 'HEX 格式错误'); return; }
      await ctx.serialSend(bytesToHex(chk.bytes), { eol: m.eol, hex: true });
    } else {
      await ctx.serialSend(m.data, { eol: m.eol, hex: false });
    }
  };

  const crcPreview = useMemo(() => {
    if (!hexSend || crcMode === 'none' || !input.trim()) return '';
    const chk = appendCrc(input, crcMode);
    return chk.ok && chk.bytes ? bytesToHex(chk.bytes) : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hexSend, crcMode, input]);

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); void doSend(); return; }
    if (e.key === 'ArrowUp') {
      if (!history.length) return;
      if (input && histIdx === null) return;
      e.preventDefault();
      const next = histIdx === null ? history.length - 1 : Math.max(0, histIdx - 1);
      setHistIdx(next);
      setInput(history[next] || '');
      return;
    }
    if (e.key === 'ArrowDown' && histIdx !== null) {
      e.preventDefault();
      const next = histIdx + 1;
      if (next >= history.length) { setHistIdx(null); setInput(''); }
      else { setHistIdx(next); setInput(history[next] || ''); }
    }
  };

  const sourceLines = paused && frozen ? frozen : serialLines;
  const q = filter.trim().toLowerCase();
  const shown = useMemo(() => {
    let base = sourceLines.filter((l) => l.dir === 'sys' || (l.dir === 'rx' ? showRx : l.dir === 'tx' ? showTx : true));
    if (q) base = base.filter((l) => l.text.toLowerCase().includes(q) || (hexView && bytesToHex(new TextEncoder().encode(l.text)).toLowerCase().includes(q)));
    // 仅渲染最近 600 行，保证高速日志下 DOM 规模可控（完整历史仍在状态/日志文件里）
    return base.slice(-600);
  }, [sourceLines, q, hexView, showRx, showTx]);

  const rxLines = serialLines.filter((l) => l.dir === 'rx').length;
  const txLines = serialLines.filter((l) => l.dir === 'tx').length;

  return (
    <div className="flex-1 min-h-0 flex flex-col px-3 pb-3">
      {/* 连接控制 */}
      <div className="ui-card p-3.5 shrink-0">
        <div className="flex items-center justify-between mb-2.5 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="section-title">串口观测</h3>
            <span className={`chip ${serialStatus.open ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-black/[0.045] text-subink'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${serialStatus.open ? 'bg-[#34c759] pulse-dot' : 'bg-subink/40'}`} />
              {serialStatus.open ? `${serialStatus.path} · ${serialStatus.baud}` : '未打开'}
            </span>
            <div className="inline-flex items-center rounded-lg bg-black/[0.04] p-0.5 ml-1">
              <button
                onClick={() => setView('log')}
                className={`px-2 py-[3px] rounded-md text-[10.5px] font-medium transition-colors ${view === 'log' ? 'bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]' : 'text-subink hover:text-ink'}`}
              >日志 / RawData</button>
              <button
                onClick={() => setView('wave')}
                className={`px-2 py-[3px] rounded-md text-[10.5px] font-medium transition-colors ${view === 'wave' ? 'bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.06)]' : 'text-subink hover:text-ink'}`}
              >协议波形</button>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-subink">
            <span className="ui-card-soft px-2 py-[3px]">RX {fmtByteCount(serialStatus.bytesRx)} · {rxLines} 行</span>
            <span className="ui-card-soft px-2 py-[3px]">TX {fmtByteCount(serialStatus.bytesTx)} · {txLines} 行</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <input className="field flex-1 !w-auto min-w-[140px] font-mono !text-[11px]" list="ea-serial-ports" value={port}
            onChange={(e) => setPort(e.target.value)} placeholder="COM9 / /dev/ttyUSB0" disabled={serialStatus.open} />
          <datalist id="ea-serial-ports">
            {ports.map((p) => <option key={p.path} value={p.path}>{p.friendlyName || p.manufacturer || ''}</option>)}
          </datalist>
          <input className="field !w-[88px] shrink-0 font-mono !text-[11px]" value={baud} onChange={(e) => setBaud(e.target.value)} disabled={serialStatus.open} title="波特率" />
          <button className="btn-soft !px-2 !py-1.5 shrink-0" onClick={() => void refreshPorts()} title="刷新串口列表" disabled={serialStatus.open}><IconRefresh size={12} /></button>
          {serialStatus.open ? (
            <button className="btn-danger !py-1.5 !px-2.5 !text-[11px] whitespace-nowrap shrink-0" onClick={() => void ctx.serialClose()}>关闭串口</button>
          ) : (
            <button className="btn-primary !py-1.5 !px-3 !text-[11px] whitespace-nowrap shrink-0" disabled={busy} onClick={() => void doOpen()}>{busy ? '打开中…' : '打开串口'}</button>
          )}
          <button className="btn-ghost !px-2 !py-1.5 !text-[11px] whitespace-nowrap shrink-0" onClick={clearMonitor}>清空</button>
        </div>
        {/* 完整串口参数：数据位 / 停止位 / 校验 / 流控 + DTR/RTS/Break */}
        <div className="mt-2 flex items-center gap-1.5 flex-wrap text-[10px] text-subink">
          <span>数据位</span>
          <select className="field !w-auto !py-0.5 !px-1.5 !text-[10px] font-mono" value={dataBits} onChange={(e) => setDataBits(e.target.value)} disabled={serialStatus.open}>
            {['8', '7', '6', '5'].map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <span className="ml-0.5">停止位</span>
          <select className="field !w-auto !py-0.5 !px-1.5 !text-[10px] font-mono" value={stopBits} onChange={(e) => setStopBits(e.target.value)} disabled={serialStatus.open}>
            {['1', '1.5', '2'].map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <span className="ml-0.5">校验</span>
          <select className="field !w-auto !py-0.5 !px-1.5 !text-[10px] font-mono" value={parity} onChange={(e) => setParity(e.target.value)} disabled={serialStatus.open}>
            <option value="none">None</option>
            <option value="even">Even</option>
            <option value="odd">Odd</option>
            <option value="mark">Mark</option>
            <option value="space">Space</option>
          </select>
          <span className="ml-0.5">流控</span>
          <select className="field !w-auto !py-0.5 !px-1.5 !text-[10px] font-mono" value={flow} onChange={(e) => setFlow(e.target.value)} disabled={serialStatus.open}>
            <option value="none">None</option>
            <option value="rtscts">RTS/CTS</option>
            <option value="xon">XON/XOFF</option>
            <option value="xoff">XOFF</option>
          </select>
          <span className="ml-1.5">信号</span>
          {(['dtr', 'rts', 'brk'] as const).map((k) => {
            const on = !!signals[k];
            return (
              <button
                key={k}
                disabled={!serialStatus.open}
                onClick={() => void toggleSignal(k)}
                title={k === 'brk' ? 'Break 信号' : `${k.toUpperCase()} 控制线`}
                className={`px-2 py-[2px] rounded-md border font-mono text-[10px] font-medium transition-colors disabled:opacity-40 ${on ? (k === 'brk' ? 'border-[#d93025]/40 bg-[#d93025]/10 text-[#d93025]' : 'border-accent/30 bg-accent/10 text-accent') : 'border-black/[0.08] text-subink hover:bg-black/[0.04]'}`}
              >{k === 'brk' ? 'Break' : k.toUpperCase()}{on ? ' ●' : ' ○'}</button>
            );
          })}
        </div>
        {err && <div className="mt-1.5 text-[10.5px] text-bad">{err}</div>}
        {ports.length > 0 && !serialStatus.open && (
          <div className="mt-2 flex flex-wrap gap-1">
            {ports.map((p) => (
              <button key={p.path} onClick={() => setPort(p.path)}
                className={`text-[10px] px-2 py-[3px] rounded-full border transition-colors ${port === p.path ? 'border-accent/40 bg-accent/10 text-accent' : 'border-black/[0.07] text-subink hover:bg-black/[0.04]'}`}
                title={p.friendlyName || p.manufacturer || p.path}>
                {p.path}{p.friendlyName ? ` · ${p.friendlyName.slice(0, 18)}` : ''}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 日志区 */}
      {view === 'log' && (
      <div className="ui-card mt-3 flex-1 min-h-0 flex flex-col overflow-hidden !rounded-[14px]">
        <div className="shrink-0 flex items-center gap-3 px-3.5 py-2 bg-[#f7f8fa] border-b border-black/[0.05]">
          <span className="inline-flex items-center gap-1.5">
            <i className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]" />
            <i className="w-2.5 h-2.5 rounded-full bg-[#febc2e]" />
            <i className="w-2.5 h-2.5 rounded-full bg-[#28c840]" />
          </span>
          <span className="text-[10px] font-medium text-subink/70 font-mono tracking-wide truncate">SERIAL MONITOR{serialStatus.open ? ` · ${serialStatus.path} @ ${serialStatus.baud}` : ''}</span>
          <span className="ml-auto text-[9.5px] text-subink/50 mono-num shrink-0">
            {hexView ? `RAW ${rawRingRef.current.length} B` : `${q ? `${shown.length} / ${sourceLines.length}` : `${sourceLines.length}`} 行`}{paused ? ' · 已暂停刷新' : ''}
          </span>
        </div>

        {/* 工具栏 */}
        <div className="shrink-0 flex flex-wrap items-center gap-1.5 px-3 py-1.5 bg-white border-b border-black/[0.05]">
          <div className="relative">
            <input
              className="field !w-[150px] !py-1 !pl-6 !pr-2 !text-[10.5px]"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤关键字…"
            />
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="absolute left-2 top-1/2 -translate-y-1/2 text-subink/50"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          </div>
          <button
            onClick={() => setShowRx((v) => !v)}
            className={`px-2 py-[3px] rounded-md text-[10px] font-medium border transition-colors ${showRx ? 'border-[#0a84ff]/30 bg-[#0a84ff]/10 text-[#0a84ff]' : 'border-black/[0.07] text-subink/50 hover:bg-black/[0.04]'}`}
            title="显示/隐藏 RX 接收行"
          >RX</button>
          <button
            onClick={() => setShowTx((v) => !v)}
            className={`px-2 py-[3px] rounded-md text-[10px] font-medium border transition-colors ${showTx ? 'border-[#9b51e0]/30 bg-[#9b51e0]/10 text-[#7c3aed]' : 'border-black/[0.07] text-subink/50 hover:bg-black/[0.04]'}`}
            title="显示/隐藏 TX 发送行"
          >TX</button>
          <button
            onClick={() => setTimestamps((v) => !v)}
            className={`px-2 py-[3px] rounded-md text-[10px] font-medium border transition-colors ${timestamps ? 'border-accent/30 bg-accent/10 text-accent' : 'border-black/[0.07] text-subink hover:bg-black/[0.04]'}`}
            title="显示/隐藏时间戳"
          >时间戳</button>
          <button
            onClick={() => setHexView((v) => { const nv = !v; if (nv) setHexRev((x) => x + 1); return nv; })}
            className={`px-2 py-[3px] rounded-md text-[10px] font-medium border transition-colors ${hexView ? 'border-accent/30 bg-accent/10 text-accent' : 'border-black/[0.07] text-subink hover:bg-black/[0.04]'}`}
            title="RawData：按十六进制转储最近 16KB 串口原始字节（二进制协议/乱码时使用）"
          >HEX 原始字节</button>
          <button
            onClick={togglePause}
            className={`inline-flex items-center gap-1 px-2 py-[3px] rounded-md text-[10px] font-medium border transition-colors ${paused ? 'border-[#ff9f0a]/40 bg-[#ff9f0a]/10 text-[#b06a00]' : 'border-black/[0.07] text-subink hover:bg-black/[0.04]'}`}
            title={paused ? '继续刷新显示（期间数据仍会缓存）' : '暂停界面刷新（串口仍在接收）'}
          >{paused ? <><IconPlay size={9} />继续</> : <><IconPause size={9} />暂停</>}</button>
          <label className="flex items-center gap-1.5 text-[10.5px] text-subink cursor-pointer ml-0.5">
            <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} className="accent-[#0071e3]" />自动滚动
          </label>
          <div className="ml-auto flex items-center gap-1">
            {serialStatus.logPath && (
              <button className="btn-ghost !px-2 !py-1 !text-[10.5px]" onClick={() => void window.api.revealPath(serialStatus.logPath)} title={`打开日志文件：${serialStatus.logPath}`}>
                <IconExternal size={10} />日志文件
              </button>
            )}
          </div>
        </div>

        <div ref={logRef} className="flex-1 min-h-0 overflow-y-auto scroll-area bg-[#111318] p-3 font-mono text-[10.5px] leading-[1.65]">
          {hexView ? (
            hexRows.length === 0 ? (
              <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center text-white/35 font-sans">
                <IconUsb size={22} className="opacity-60" />
                <div className="mt-2 text-[11px]">{serialStatus.open ? '等待串口原始字节…' : '打开串口后这里以 HEX 转储原始 RX 字节（RawData）'}</div>
              </div>
            ) : (
              <div className="select-text">
                {hexRows.map((r) => (
                  <div key={r.offset} className="flex gap-3 hover:bg-white/[0.04] rounded px-1 py-[1px] whitespace-pre">
                    <span className="text-white/30 select-none shrink-0">{r.offset}</span>
                    <span className="text-[#64d2ff] shrink-0">{r.hex.padEnd(47, ' ')}</span>
                    <span className="text-white/70">{r.ascii}</span>
                  </div>
                ))}
              </div>
            )
          ) : shown.length === 0 ? (
            <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center text-white/35 font-sans">
              <IconUsb size={22} className="opacity-60" />
              <div className="mt-2 text-[11px]">
                {sourceLines.length > 0 && q ? `没有匹配「${filter.trim()}」的日志` : serialStatus.open ? '等待串口输出…' : '打开串口后这里显示 RX/TX 日志'}
              </div>
            </div>
          ) : (
            shown.map((l, i) => (
              <div key={`${l.ts}-${i}`} className="flex gap-2 items-start hover:bg-white/[0.04] rounded px-1 py-[1px]">
                {timestamps && <span className="text-white/30 shrink-0 select-none mono-num">{fmtClock(l.ts, true).slice(0, 12)}</span>}
                <span className={`shrink-0 select-none font-semibold ${l.dir === 'tx' ? 'text-[#c58af9]' : l.dir === 'sys' ? 'text-white/35' : 'text-[#64d2ff]'}`}>
                  {l.dir === 'tx' ? 'TX' : l.dir === 'sys' ? '··' : 'RX'}
                </span>
                <span className={`break-all whitespace-pre-wrap min-w-0 select-text ${l.dir === 'tx' ? 'text-[#e2ccff]' : l.dir === 'sys' ? 'text-white/45' : 'text-white/90'}`}>
                  {l.text}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
      )}

      {/* 协议波形区：真实串口字节流按 FireWater / JustFloat 解析绘制 */}
      {view === 'wave' && (
        <div className="ui-card mt-3 flex-1 min-h-0 flex flex-col overflow-hidden !rounded-[14px]">
          <div className="shrink-0 flex items-center gap-3 px-3.5 py-2 bg-[#f7f8fa] border-b border-black/[0.05] flex-wrap">
            <span className="inline-flex items-center gap-1.5">
              <i className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]" />
              <i className="w-2.5 h-2.5 rounded-full bg-[#febc2e]" />
              <i className="w-2.5 h-2.5 rounded-full bg-[#28c840]" />
            </span>
            <span className="text-[10px] font-medium text-subink/70 font-mono tracking-wide truncate">SERIAL WAVEFORM · {protocol === 'justfloat' ? 'JustFloat' : 'FireWater'}</span>
            <select
              className="field !w-auto !py-0.5 !px-1.5 !text-[10px] font-mono"
              value={protocol}
              onChange={(e) => { setProtocol(e.target.value as 'firewater' | 'justfloat'); clearWave(); }}
              title="选择串口数据协议"
            >
              <option value="firewater">FireWater（CSV 文本，换行分帧）</option>
              <option value="justfloat">JustFloat（小端 float + 00 00 80 7F）</option>
            </select>
            <label className="flex items-center gap-1 text-[10px] text-subink">
              时间窗
              <select className="field !w-auto !py-0.5 !px-1.5 !text-[10px] font-mono" value={waveWindowSec} onChange={(e) => setWaveWindowSec(Number(e.target.value))}>
                {[5, 10, 30, 60].map((w) => <option key={w} value={w}>{w} s</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1 text-[10px] text-subink">
              缓冲上限
              <select className="field !w-auto !py-0.5 !px-1.5 !text-[10px] font-mono" value={waveMaxPoints} onChange={(e) => setWaveMaxPoints(Number(e.target.value))} title="每通道最大缓存点数">
                {[5000, 20000, 50000].map((n) => <option key={n} value={n}>{n}/ch</option>)}
              </select>
            </label>
            <button
              className={`px-2 py-[3px] rounded-md text-[10px] font-medium border transition-colors ${showGauge ? 'border-accent/30 bg-accent/10 text-accent' : 'border-black/[0.07] text-subink hover:bg-black/[0.04]'}`}
              onClick={() => setShowGauge((v) => !v)}
              title="显示/隐藏通道仪表盘（真实最新值与当前时间窗范围）"
            >仪表盘</button>
            <button
              className={`inline-flex items-center gap-1 px-2 py-[3px] rounded-md text-[10px] font-medium border transition-colors ${wavePaused ? 'border-[#ff9f0a]/40 bg-[#ff9f0a]/10 text-[#b06a00]' : 'border-black/[0.07] text-subink hover:bg-black/[0.04]'}`}
              onClick={() => setWavePaused((v) => !v)}
              title={wavePaused ? '继续解析并刷新波形' : '暂停解析（串口仍在接收，恢复后从新数据继续）'}
            >{wavePaused ? <><IconPlay size={9} />继续</> : <><IconPause size={9} />暂停</>}</button>
            <button className="btn-ghost !px-1.5 !py-0.5 !text-[10px]" onClick={clearWave} title="清空波形采样"><IconTrash size={10} />清空</button>
            <button className="btn-ghost !px-1.5 !py-0.5 !text-[10px]" onClick={exportWaveCsv} title="导出当前波形为 CSV"><IconDownload size={10} />导出 CSV</button>
            <span className="ml-auto text-[9.5px] text-subink/55 mono-num shrink-0">帧 {waveStats.frames} · 通道 {waveStats.ch} · {waveStats.fps} fps</span>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto scroll-area p-3">
            <div className="flex flex-wrap items-center gap-1.5 mb-2 min-h-[22px]">
              {waveChannels.length === 0 ? (
                <span className="text-[10.5px] text-subink/60">
                  等待 {protocol === 'justfloat' ? 'JustFloat（小端 float 数组 + 帧尾 00 00 80 7F）' : 'FireWater（每行 CSV，如 "1.0,2.0,3.0\\n" 或 "ch:1.0,2.0\\n"）'} 数据…
                </span>
              ) : waveChannels.map((c) => (
                <button
                  key={c.index}
                  onClick={() => toggleWaveChannel(c.index)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-[3px] text-[10.5px] transition-all ${c.visible ? 'bg-white border-black/[0.08] text-ink' : 'bg-black/[0.02] border-dashed border-black/[0.1] text-subink/45'}`}
                  title={c.visible ? '点击隐藏该通道' : '点击显示该通道'}
                >
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: c.color, opacity: c.visible ? 1 : 0.35 }} />
                  <span className="font-medium">CH{c.index}</span>
                  <span className="mono-num text-subink/80">{waveLatest[c.index] === undefined ? '—' : fmtValue(waveLatest[c.index])}</span>
                </button>
              ))}
            </div>
            {showGauge && waveChannels.some((c) => c.visible) && (
              <div className="mb-3 flex flex-wrap items-start gap-3 rounded-[12px] border border-black/[0.06] bg-[#fbfbfd] p-2.5">
                {waveChannels.filter((c) => c.visible).slice(0, 8).map((c) => {
                  const rg = waveRanges[c.index] || { min: (waveLatest[c.index] ?? 0) - 1, max: (waveLatest[c.index] ?? 0) + 1 };
                  return (
                    <MiniGauge
                      key={c.index}
                      label={`CH${c.index}`}
                      value={waveLatest[c.index]}
                      min={rg.min === rg.max ? rg.min - 1 : rg.min}
                      max={rg.min === rg.max ? rg.max + 1 : rg.max}
                      color={c.color}
                    />
                  );
                })}
              </div>
            )}
            <LineChart
              series={waveSeries}
              windowMs={waveWindowSec * 1000}
              height={260}
              emptyHint={serialStatus.open
                ? (protocol === 'justfloat' ? '等待 JustFloat 帧（小端 float 数组 + 00 00 80 7F）…' : '等待 FireWater 行（CSV 数值 + 换行）…')
                : '请先在顶部打开真实串口；打开后会按所选协议解析并绘制波形'}
            />
            <div className="mt-2 flex items-center justify-between gap-2 text-[9.5px] text-subink/55 flex-wrap">
              <span>
                {protocol === 'justfloat'
                  ? 'JustFloat：每帧 N×4 字节小端 float32，帧尾 00 00 80 7F（0x7F800000）；51 单片机需注意字节序。'
                  : 'FireWater：文本流按换行分帧，每行 CSV 数值（可带 "名称:" 前缀），如 ch0,ch1,ch2\\n。'}
              </span>
              {serialStatus.open && <span className="shrink-0">串口 {serialStatus.path} @ {serialStatus.baud} · RX {fmtByteCount(serialStatus.bytesRx)}</span>}
            </div>
          </div>
        </div>
      )}

      {/* 发送区 */}
      <div className="shrink-0 mt-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          <input
            className="field flex-1 min-w-[180px] font-mono !text-[11px]"
            value={input}
            onChange={(e) => { setInput(e.target.value); if (histIdx !== null) setHistIdx(null); }}
            onKeyDown={onInputKey}
            placeholder={!serialStatus.open ? '串口未打开' : hexSend ? 'HEX 发送：如 AA 55 01 0D 0A' : '向串口发送一行（↑↓ 召回历史）'}
            disabled={!serialStatus.open}
          />
          {!hexSend && (
            <select className="field !w-auto !py-1.5 !px-2 !text-[10.5px] shrink-0" value={eol} onChange={(e) => setEol(e.target.value)} disabled={!serialStatus.open} title="发送行尾">
              <option value="lf">{'LF (\\n)'}</option>
              <option value="crlf">{'CRLF (\\r\\n)'}</option>
              <option value="cr">{'CR (\\r)'}</option>
              <option value="none">无行尾</option>
            </select>
          )}
          <button
            className={`px-2 py-1.5 rounded-lg text-[10.5px] font-medium border transition-colors shrink-0 ${hexSend ? 'border-accent/30 bg-accent/10 text-accent' : 'border-black/[0.08] text-subink hover:bg-black/[0.04]'}`}
            onClick={() => { setHexSend((v) => !v); setSendErr(''); }}
            title="按十六进制字节发送（不加行尾）"
          >HEX 发送</button>
          {hexSend && (
            <select className="field !w-auto !py-1.5 !px-2 !text-[10.5px] shrink-0" value={crcMode} onChange={(e) => setCrcMode(e.target.value as 'none' | 'modbus' | 'xor')} disabled={!serialStatus.open} title="HEX 发送自动追加校验">
              <option value="none">无校验</option>
              <option value="modbus">追加 Modbus CRC16</option>
              <option value="xor">追加 XOR8</option>
            </select>
          )}
          <select className="field !w-auto !py-1.5 !px-2 !text-[10.5px] shrink-0 font-mono" value={periodicMs} onChange={(e) => setPeriodicMs(e.target.value)} disabled={!serialStatus.open} title="周期发送间隔">
            {['100', '200', '500', '1000', '2000', '5000'].map((ms) => <option key={ms} value={ms}>{ms} ms</option>)}
          </select>
          <button
            className={`px-2 py-1.5 rounded-lg text-[10.5px] font-medium border transition-colors shrink-0 ${periodicOn ? 'border-[#ff9f0a]/50 bg-[#ff9f0a]/10 text-[#b06a00]' : 'border-black/[0.08] text-subink hover:bg-black/[0.04]'}`}
            disabled={!serialStatus.open || !input.trim()}
            onClick={() => setPeriodicOn((v) => !v)}
            title="按间隔周期发送当前输入内容（HEX/行尾/CRC 设置同样生效）"
          >{periodicOn ? `停止周期 ${Number(periodicMs) || 1000}ms` : '周期发送'}</button>
          <button className="btn-soft !py-1.5 !px-3 !text-[11px] shrink-0" disabled={!serialStatus.open || !input.trim()} onClick={() => void doSend()}>发送</button>
        </div>
        {crcPreview && <div className="mt-1 text-[9.5px] font-mono text-subink/70 truncate">附加校验后发送：{crcPreview}</div>}
        {sendErr && <div className="mt-1.5 text-[10px] text-bad">{sendErr}</div>}
        {/* 快捷指令（类似 VOFA+ SAVE 指令列表，持久化到本机） */}
        <div className="mt-2 ui-card-soft px-2.5 py-1.5 flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] font-medium text-subink/70 shrink-0">快捷指令</span>
          {macros.length === 0 ? (
            <span className="text-[9.5px] text-subink/45">在发送框填内容 → 命名 → 保存，之后一键发送</span>
          ) : macros.map((m) => (
            <span key={m.id} className="inline-flex items-center rounded-full border border-black/[0.08] bg-white overflow-hidden">
              <button
                onClick={() => void sendMacro(m)}
                className="px-2 py-[2px] text-[10px] hover:bg-black/[0.04] max-w-[140px] truncate"
                title={`${m.hex ? 'HEX' : 'ASCII'}${m.eol !== 'none' ? ' + ' + m.eol.toUpperCase() : ''}：${m.data}`}
              >{m.name}</button>
              <button onClick={() => removeMacro(m.id)} title="删除快捷指令" className="pr-1.5 pl-0.5 text-subink/50 hover:text-bad"><IconTrash size={9} /></button>
            </span>
          ))}
          <span className="ml-auto inline-flex items-center gap-1 shrink-0">
            <input
              className="field !w-[86px] !py-0.5 !px-1.5 !text-[10px]"
              value={macroName}
              onChange={(e) => setMacroName(e.target.value)}
              placeholder="指令名"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); saveMacro(); } }}
            />
            <button className="btn-soft !py-0.5 !px-2 !text-[10px]" onClick={saveMacro} title="把发送框当前内容 + HEX/行尾保存为快捷指令">保存</button>
          </span>
        </div>
        <div className="mt-1.5 text-[9.5px] text-subink/55 truncate">
          {serialStatus.open
            ? `缓冲 ${serialStatus.buffered || serialLines.length} 行${serialStatus.logPath ? ' · 自动保存到 ' + serialStatus.logPath : ''}· RX ${fmtByteCount(serialStatus.bytesRx)} / TX ${fmtByteCount(serialStatus.bytesTx)}`
            : 'Agent 写串口会走审批；界面手动发送不经过模型。'}
        </div>
      </div>
    </div>
  );
}
