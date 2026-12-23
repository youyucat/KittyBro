import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ElfSymbolBrief, EmbedCtx, SampleValueType } from '../lib/types';
import { colorFor, extractNumber, fmtValue } from '../lib/wave';
import { LineChart } from './Chart';
import { StatPill } from './DebugCommon';
import { IconDownload, IconPause, IconPlay, IconPlus, IconTrash, IconX } from './Icons';
import { queuePrompt } from '../lib/ask';

interface ScopeChannel {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  source: 'serial' | 'target';
  // 串口数值
  serialKey?: string;
  serialIndex?: number;
  // 目标变量
  symbol?: string;
  address?: string;
  type?: SampleValueType;
}

interface SamplePoint { t: number; v: number; }

const STORAGE_KEY = 'ea.scope.channels';
const HANDOFF_KEY = 'ea.scope.pending';
const MAX_POINTS = 4000;
const VALUE_TYPES: SampleValueType[] = ['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'f32'];

function uid() { return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

function defaultChannels(): ScopeChannel[] {
  return [];
}

function loadChannels(): ScopeChannel[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultChannels();
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return defaultChannels();
    // 仅保留真实数据源（串口数值 / 目标变量），过滤掉旧版演示通道
    return arr.filter((c) => c && typeof c.id === 'string' && ['serial', 'target'].includes(c.source)).map((c, i) => ({
      id: c.id,
      name: String(c.name || `通道 ${i + 1}`),
      color: typeof c.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : colorFor(i),
      visible: c.visible !== false,
      source: c.source,
      serialKey: typeof c.serialKey === 'string' ? c.serialKey : '',
      serialIndex: Number.isFinite(Number(c.serialIndex)) ? Number(c.serialIndex) : 0,
      symbol: typeof c.symbol === 'string' ? c.symbol : '',
      address: typeof c.address === 'string' ? c.address : '',
      type: VALUE_TYPES.includes(c.type) ? c.type : 'u32',
    }));
  } catch (_e) { return defaultChannels(); }
}

function sourceLabel(s: ScopeChannel['source']) {
  return s === 'target' ? '目标变量' : '串口数值';
}

export default function ScopePage({ ctx }: { ctx: EmbedCtx }) {
  const { project, serialStatus, serialLines, probe } = ctx;
  const [channels, setChannels] = useState<ScopeChannel[]>(loadChannels);
  const [running, setRunning] = useState(false);
  const [rate, setRate] = useState(10);
  const [windowSec, setWindowSec] = useState(10);
  const [samples, setSamples] = useState<Record<string, SamplePoint[]>>({});
  const [symbols, setSymbols] = useState<ElfSymbolBrief[]>([]);
  const [sampleErr, setSampleErr] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selRange, setSelRange] = useState<{ t0: number; t1: number } | null>(null);
  const [selQuestion, setSelQuestion] = useState('');

  const channelsRef = useRef(channels);
  const windowRef = useRef(windowSec * 1000);
  const serialRef = useRef(serialLines);
  useEffect(() => { channelsRef.current = channels; }, [channels]);
  useEffect(() => { windowRef.current = windowSec * 1000; }, [windowSec]);
  useEffect(() => { serialRef.current = serialLines; }, [serialLines]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(channels)); } catch (_e) { /* ignore */ }
  }, [channels]);

  /* 工程变化时加载 ELF 变量符号表 */
  useEffect(() => {
    let cancelled = false;
    if (!project?.dir) { setSymbols([]); return; }
    void window.api.debugSymbols('').then((r) => { if (!cancelled && r && r.ok) setSymbols(r.symbols || []); }).catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [project?.dir, project?.updatedAt]);

  const symMap = useMemo(() => {
    const m = new Map<string, ElfSymbolBrief>();
    for (const s of symbols) m.set(s.name, s);
    return m;
  }, [symbols]);

  /* 从内存页“在示波器中查看”带入的通道 + 补全已保存通道的符号地址 */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(HANDOFF_KEY);
      if (raw) {
        localStorage.removeItem(HANDOFF_KEY);
        const p = JSON.parse(raw);
        if (p && p.address) {
          setChannels((prev) => [
            ...prev,
            {
              id: uid(), name: String(p.symbol || p.name || ('目标变量 ' + p.address)).slice(0, 40),
              color: colorFor(prev.length), visible: true, source: 'target',
              symbol: String(p.symbol || ''), address: String(p.address), type: VALUE_TYPES.includes(p.type) ? p.type : 'u32',
            },
          ]);
        }
      }
    } catch (_e) { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!symbols.length) return;
    setChannels((prev) => {
      let changed = false;
      const next = prev.map((c) => {
        if (c.source === 'target' && c.symbol && !c.address && symMap.has(c.symbol)) {
          const s = symMap.get(c.symbol)!;
          changed = true;
          return { ...c, address: '0x' + s.addr.toString(16) };
        }
        return c;
      });
      return changed ? next : prev;
    });
  }, [symbols, symMap]);

  /* 采样循环：串行 setTimeout，避免重叠请求 */
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const intervalMs = Math.max(20, Math.round(1000 / Math.max(1, rate)));

    const tick = async () => {
      if (cancelled) return;
      const now = Date.now();
      const chs = channelsRef.current;
      const values: Record<string, number> = {};

      const targetChs = chs.filter((c) => c.source === 'target' && c.address);
      if (targetChs.length) {
        const items = targetChs.map((c) => ({ key: c.id, address: Number(c.address), type: c.type || 'u32' }));
        try {
          const r = await window.api.debugSample(items);
          if (r.ok) {
            setSampleErr('');
            for (const c of targetChs) {
              const v = r.values[c.id];
              if (typeof v === 'number' && Number.isFinite(v)) values[c.id] = v;
            }
          } else if (r.error) setSampleErr(r.error);
        } catch (e) { setSampleErr(String(e)); }
      }
      for (const c of chs) {
        if (c.source === 'serial' && values[c.id] === undefined) {
          const lines = serialRef.current;
          for (let i = lines.length - 1; i >= Math.max(0, lines.length - 60); i--) {
            const v = extractNumber(lines[i].text, c.serialKey, c.serialIndex);
            if (v !== null) { values[c.id] = v; break; }
          }
        }
      }
      const keepMs = windowRef.current + 5000;
      setSamples((prev) => {
        const next: Record<string, SamplePoint[]> = {};
        for (const c of chs) {
          const arr = prev[c.id] || [];
          const v = values[c.id];
          if (v === undefined || !Number.isFinite(v)) {
            next[c.id] = arr;
          } else {
            const appended = [...arr, { t: now, v }];
            let start = 0;
            while (start < appended.length && appended[start].t < now - keepMs) start++;
            next[c.id] = (start > 0 ? appended.slice(start) : appended).slice(-MAX_POINTS);
          }
        }
        return next;
      });
      if (!cancelled) timer = setTimeout(() => { void tick(); }, intervalMs);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [running, rate]);

  const updateChannel = (id: string, patch: Partial<ScopeChannel>) => {
    setChannels((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };
  const removeChannel = (id: string) => {
    setChannels((prev) => prev.filter((c) => c.id !== id));
    setSamples((prev) => { const n = { ...prev }; delete n[id]; return n; });
  };
  const addChannel = (source: ScopeChannel['source']) => {
    setChannels((prev) => {
      const color = colorFor(prev.length);
      const base: ScopeChannel = {
        id: uid(), name: source === 'serial' ? `串口数值 ${prev.filter((c) => c.source === 'serial').length + 1}` : `目标变量 ${prev.filter((c) => c.source === 'target').length + 1}`,
        color, visible: true, source,
      };
      if (source === 'serial') Object.assign(base, { serialKey: '', serialIndex: 0 });
      if (source === 'target') Object.assign(base, { symbol: '', address: '', type: 'u32' });
      return [...prev, base];
    });
  };

  const onSymbolChange = (id: string, text: string) => {
    const t = text.trim();
    let address = '';
    if (/^0x[0-9a-f]+$/i.test(t)) address = t;
    else {
      const s = symMap.get(t);
      if (s) address = '0x' + s.addr.toString(16);
    }
    updateChannel(id, { symbol: t, address });
  };

  const visibleChannels = channels.filter((c) => c.visible);
  const chartSeries = useMemo(
    () => visibleChannels.map((c) => ({ key: c.id, name: c.name, color: c.color, points: samples[c.id] || [] })),
    [channels, samples],
  );
  const latestOf = (id: string): number | null => {
    const arr = samples[id];
    return arr && arr.length ? arr[arr.length - 1].v : null;
  };
  const totalPoints = useMemo(() => Object.values(samples).reduce((a, arr) => a + arr.length, 0), [samples]);

  const clearSamples = () => { setSamples({}); setSampleErr(''); setSelRange(null); setSelectMode(false); };

  /* 波形选区统计：选区内的通道 min/max/avg/首末值/变化量，以及“问 AI”引用块 */
  const fmtNum = (v: number) => {
    if (!Number.isFinite(v)) return '—';
    if (Number.isInteger(v)) return String(v);
    return Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  };
  const selStats = useMemo(() => {
    if (!selRange) return null;
    const { t0, t1 } = selRange;
    const chs = channels.filter((c) => c.visible);
    const items = [] as { ch: ScopeChannel; pts: { t: number; v: number }[]; min: number; max: number; avg: number; first: number; last: number; delta: number; freqHz: number | null }[];
    let total = 0;
    for (const ch of chs) {
      const pts = (samples[ch.id] || []).filter((p) => p.t >= t0 && p.t <= t1 && Number.isFinite(p.v));
      if (!pts.length) continue;
      total += pts.length;
      let min = pts[0].v, max = pts[0].v, sum = 0;
      for (const p of pts) { if (p.v < min) min = p.v; if (p.v > max) max = p.v; sum += p.v; }
      let freqHz: number | null = null;
      if (pts.length >= 4 && max - min > 1e-9) {
        const mid = (max + min) / 2;
        let cross = 0;
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1].v - mid, b = pts[i].v - mid;
          if ((a <= 0 && b > 0) || (a >= 0 && b < 0)) cross++;
        }
        const durSec = Math.max(1e-6, (pts[pts.length - 1].t - pts[0].t) / 1000);
        if (cross >= 2) freqHz = cross / 2 / durSec;
      }
      items.push({ ch, pts, min, max, avg: sum / pts.length, first: pts[0].v, last: pts[pts.length - 1].v, delta: pts[pts.length - 1].v - pts[0].v, freqHz });
    }
    return { t0, t1, durMs: Math.max(0, t1 - t0), total, items };
  }, [selRange, channels, samples]);

  const buildSelectionPrompt = (question: string): string => {
    if (!selStats || !selStats.items.length) return '';
    const fmtTime = (t: number) => new Date(t).toLocaleString('zh-CN', { hour12: false });
    const lines: string[] = [];
    lines.push('【波形选区引用】');
    lines.push(`来源：软件示波器 · 通道 ${selStats.items.length}/${channels.filter((c) => c.visible).length}`);
    lines.push(`选中区间：${fmtTime(selStats.t0)} → ${fmtTime(selStats.t1)}（持续 ${fmtNum(selStats.durMs)} ms，共 ${selStats.total} 个采样点）`);
    lines.push('通道统计：');
    for (const it of selStats.items) {
      const srcDesc = it.ch.source === 'serial'
        ? `串口数值${it.ch.serialKey ? ` key=${it.ch.serialKey}` : ''}${it.ch.serialIndex ? ` #${it.ch.serialIndex}` : ''}`
        : `目标变量 ${it.ch.symbol || it.ch.address || ''}${it.ch.type ? ` (${it.ch.type})` : ''}`;
      const freq = it.freqHz != null ? `，估算过零频率≈${fmtNum(it.freqHz)} Hz` : '';
      lines.push(`- ${it.ch.name}（${srcDesc}）：n=${it.pts.length}, min=${fmtNum(it.min)}, max=${fmtNum(it.max)}, avg=${fmtNum(it.avg)}, 首=${fmtNum(it.first)}, 末=${fmtNum(it.last)}, Δ=${it.delta >= 0 ? '+' : ''}${fmtNum(it.delta)}${freq}`);
    }
    lines.push('选区数据摘录（每通道最多 12 点，t 为相对选区起点 ms）：');
    for (const it of selStats.items) {
      const maxPts = 12;
      const step = Math.max(1, Math.ceil(it.pts.length / maxPts));
      const sampled: string[] = [];
      for (let i = 0; i < it.pts.length && sampled.length < maxPts; i += step) {
        const p = it.pts[i];
        sampled.push(`${Math.round(p.t - selStats.t0)}ms:${fmtNum(p.v)}`);
      }
      lines.push(`- ${it.ch.name}: ${sampled.join('  ')}${it.pts.length > maxPts ? '  …' : ''}`);
    }
    const q = question.trim() || '请分析这段波形：有没有异常、趋势、周期性或采样问题？结合嵌入式调试给出判断、依据和下一步建议。';
    lines.push(`问题：${q}`);
    return lines.join('\n');
  };

  const askSelection = (autoSend: boolean) => {
    const prompt = buildSelectionPrompt(selQuestion);
    if (!prompt) { ctx.toast('选区范围内没有采样点，请框选有数据的区间'); return; }
    if (autoSend) {
      ctx.setView('agent');
      void ctx.sendMessage(prompt);
    } else {
      queuePrompt(prompt);
      ctx.setView('agent');
    }
    setSelRange(null);
    setSelectMode(false);
  };

  const exportCsv = () => {
    if (!channels.length) { ctx.toast('没有通道可导出'); return; }
    const timeSet = new Set<number>();
    for (const c of channels) for (const p of samples[c.id] || []) timeSet.add(p.t);
    const times = Array.from(timeSet).sort((a, b) => a - b);
    if (!times.length) { ctx.toast('还没有采样数据'); return; }
    const header = ['time_iso', 't_ms', ...channels.map((c) => `"${c.name.replace(/"/g, '""')}"`)].join(',');
    const rows = times.map((t) => {
      const vals = channels.map((c) => {
        const arr = samples[c.id] || [];
        for (let i = arr.length - 1; i >= 0; i--) {
          if (arr[i].t <= t + 5) return Math.abs(t - arr[i].t) <= 2500 ? String(arr[i].v) : '';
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
      a.download = `embedagent-scope-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.csv`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
      ctx.toast(`已导出 ${times.length} 个采样点 CSV`);
    } catch (e) { ctx.toast('导出失败：' + String(e)); }
  };

  const waitingTarget = channels.some((c) => c.source === 'target' && c.address) && !probe.ready;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto scroll-area flex flex-col gap-3 pb-1">
      {/* 采样控制 */}
      <div className="ui-card px-3.5 py-2.5 flex flex-wrap items-center gap-2 shrink-0">
        <div className="flex items-center gap-2 mr-1">
          <span className="text-[12px] font-semibold">软件示波器</span>
          <span className={`chip ${running ? 'bg-accent/10 text-accent' : 'bg-black/[0.045] text-subink'}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${running ? 'bg-accent pulse-dot' : 'bg-subink/40'}`} />
            {running ? '采样中' : '已暂停'}
          </span>
        </div>
        <label className="flex items-center gap-1.5 text-[10.5px] text-subink">
          采样率
          <select className="field !w-auto !py-1 !px-2 !text-[10.5px] font-mono" value={rate} onChange={(e) => setRate(Number(e.target.value))}>
            {[1, 2, 5, 10, 20, 50].map((r) => <option key={r} value={r}>{r} Hz</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-[10.5px] text-subink">
          时间窗
          <select className="field !w-auto !py-1 !px-2 !text-[10.5px] font-mono" value={windowSec} onChange={(e) => setWindowSec(Number(e.target.value))}>
            {[5, 10, 30, 60].map((w) => <option key={w} value={w}>{w} s</option>)}
          </select>
        </label>
        <button
          className={`${running ? 'btn-soft' : 'btn-primary'} !py-1.5 !px-3 !text-[11px]`}
          onClick={() => setRunning((v) => !v)}
        >
          {running ? <><IconPause size={11} />暂停采样</> : <><IconPlay size={11} />开始采样</>}
        </button>
        <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={clearSamples}>清空</button>
        <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={exportCsv} title="导出所有通道采样数据为 CSV"><IconDownload size={11} />导出 CSV</button>
        <button
          className={`${selectMode ? 'btn-primary' : 'btn-soft'} !py-1 !px-2.5 !text-[10.5px]`}
          onClick={() => { setSelectMode((v) => !v); setSelRange(null); }}
          title="在波形上拖动框选一段区间，可让 AI 分析波形 / 继续提问"
        >
          {selectMode ? '框选中…' : '框选提问'}
        </button>
        <div className="ml-auto flex items-center gap-1.5">
          <StatPill label="通道" value={visibleChannels.length + '/' + channels.length} tone="blue" />
          <StatPill label="采样点" value={totalPoints} />
          {waitingTarget && <span className="chip bg-[#ff9f0a]/10 text-[#b06a00]">目标变量需先连接探针</span>}
        </div>
      </div>

      {/* 波形区 */}
      <div className="ui-card p-3.5 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5 mb-2.5 min-h-[24px]">
          {channels.length === 0 ? (
            <span className="text-[10.5px] text-subink/60">还没有通道：在下方添加「串口数值 / 目标变量」后开始采样（纯文本 CSV 串口数据也可在「设备」页用协议波形查看）</span>
          ) : channels.map((c) => {
            const v = latestOf(c.id);
            return (
              <button
                key={c.id}
                onClick={() => updateChannel(c.id, { visible: !c.visible })}
                title={c.visible ? '点击隐藏该通道（仍继续采样）' : '点击显示该通道'}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-[3px] text-[10.5px] transition-all ${
                  c.visible ? 'bg-white border-black/[0.08] text-ink shadow-[0_1px_2px_rgba(0,0,0,0.03)]' : 'bg-black/[0.02] border-dashed border-black/[0.1] text-subink/45'
                }`}
              >
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: c.color, opacity: c.visible ? 1 : 0.35 }} />
                <span className="font-medium max-w-[130px] truncate">{c.name}</span>
                <span className="mono-num text-subink/80">{fmtValue(v)}</span>
              </button>
            );
          })}
        </div>
        <LineChart
          series={chartSeries}
          windowMs={windowSec * 1000}
          height={300}
          emptyHint={running ? '正在等待采样数据…（目标变量需先连接探针；串口数值需串口有数字输出）' : '点击「开始采样」滚动显示实时波形'}
          selectable={selectMode}
          selection={selRange}
          onSelectRange={(r) => { setSelRange(r); if (r) setSelectMode(false); }}
        />
        {selStats && selRange && (
          <div className="mt-2.5 rounded-[12px] border border-accent/25 bg-accent/[0.045] px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="chip bg-accent/[0.12] text-accent">已框选 {(selStats.durMs / 1000).toFixed(2)}s</span>
              <span className="text-[10px] text-subink/75 mono-num">{new Date(selStats.t0).toLocaleTimeString('zh-CN', { hour12: false })} → {new Date(selStats.t1).toLocaleTimeString('zh-CN', { hour12: false })}</span>
              {selStats.items.map((it) => (
                <span key={it.ch.id} className="inline-flex items-center gap-1 text-[10px] text-ink/80 rounded-full bg-white/80 border border-black/[0.06] px-2 py-[2px]">
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: it.ch.color }} />
                  <span className="max-w-[110px] truncate">{it.ch.name}</span>
                  <span className="mono-num text-subink/75">min {fmtNum(it.min)} · max {fmtNum(it.max)}{it.freqHz != null ? ` · ≈${fmtNum(it.freqHz)}Hz` : ''}</span>
                </span>
              ))}
              <button className="ml-auto text-[10px] text-subink hover:text-ink" onClick={() => { setSelRange(null); setSelectMode(false); }}>清除选区</button>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                className="field !py-1.5 !px-2.5 !text-[11px] flex-1 min-w-[180px]"
                placeholder="针对这段波形提问（例如：这段周期性抖动是什么原因？）；留空则让 AI 分析异常与趋势"
                value={selQuestion}
                onChange={(e) => setSelQuestion(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); askSelection(true); } }}
              />
              <button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => askSelection(true)}>问 AI</button>
              <button className="btn-soft !py-1.5 !px-2.5 !text-[11px]" onClick={() => askSelection(false)} title="把选区统计与数据摘录填入输入框，稍后自己补充问题再发送">填入输入框</button>
            </div>
          </div>
        )}
        <div className="mt-2 flex items-center justify-between gap-2 text-[9.5px] text-subink/55">
          <span>采样仅来自真实数据：目标内存轮询 / 串口文本数值；点「框选提问」可在波形上拖选区间，把统计与数据摘录发给 AI。</span>
          {sampleErr && <span className="text-[#b06a00] truncate max-w-[320px]" title={sampleErr}>{sampleErr}</span>}
          {serialStatus.open && <span className="shrink-0">串口 {serialStatus.path} @ {serialStatus.baud}</span>}
        </div>
      </div>

      {/* 通道配置 */}
      <div className="ui-card p-3.5 shrink-0">
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <div className="flex items-center gap-2">
            <h3 className="section-title">通道配置</h3>
            <span className="text-[10px] text-subink/55">配置保存在本机；最多建议 6 个通道以保证采样率</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button className="btn-soft !py-1 !px-2 !text-[10.5px]" onClick={() => addChannel('serial')}><IconPlus size={10} />串口数值</button>
            <button className="btn-soft !py-1 !px-2 !text-[10.5px]" onClick={() => addChannel('target')}><IconPlus size={10} />目标变量</button>
          </div>
        </div>

        <datalist id="ea-scope-symbols">
          {symbols.map((s) => <option key={s.name} value={s.name}>{'0x' + s.addr.toString(16).toUpperCase()} · {s.size}B</option>)}
        </datalist>

        {channels.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-black/[0.1] px-3 py-5 text-center text-[11px] text-subink/65">
            还没有通道，点击右上角按钮添加。
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {channels.map((c) => (
              <div key={c.id} className="ui-card-soft px-2.5 py-2 flex flex-wrap items-center gap-2">
                <button
                  className="w-4 h-4 rounded-full border border-black/[0.1] shrink-0"
                  style={{ background: c.color }}
                  title="点击切换显隐"
                  onClick={() => updateChannel(c.id, { visible: !c.visible })}
                />
                <input
                  className="field !w-[128px] !py-1 !text-[11px] font-medium"
                  value={c.name}
                  onChange={(e) => updateChannel(c.id, { name: e.target.value.slice(0, 30) })}
                />
                <select
                  className="field !w-auto !py-1 !px-2 !text-[10.5px]"
                  value={c.source}
                  onChange={(e) => updateChannel(c.id, { source: e.target.value as ScopeChannel['source'] })}
                >
                  <option value="serial">{sourceLabel('serial')}</option>
                  <option value="target">{sourceLabel('target')}</option>
                </select>

                {c.source === 'serial' && (
                  <>
                    <input
                      className="field !w-[110px] !py-1 !px-2 !text-[10.5px] font-mono"
                      placeholder="键名（可选）"
                      title="按 key=123 / key: 123 匹配；留空则按序号取数字"
                      value={c.serialKey || ''}
                      onChange={(e) => updateChannel(c.id, { serialKey: e.target.value })}
                    />
                    <label className="flex items-center gap-1 text-[10px] text-subink">第
                      <input className="field !w-[48px] !py-1 !px-1.5 !text-[10.5px] font-mono" type="number" min={0} value={c.serialIndex ?? 0} onChange={(e) => updateChannel(c.id, { serialIndex: Math.max(0, Number(e.target.value) || 0) })} />
                      个数字
                    </label>
                    {!serialStatus.open && <span className="text-[10px] text-[#b06a00]">串口未打开（去「设备」页打开）</span>}
                  </>
                )}

                {c.source === 'target' && (
                  <>
                    <input
                      className="field !w-[170px] !py-1 !px-2 !text-[10.5px] font-mono"
                      list="ea-scope-symbols"
                      placeholder="ELF 变量名或 0x 地址"
                      value={c.symbol || ''}
                      onChange={(e) => onSymbolChange(c.id, e.target.value)}
                      title="从 ELF 变量中选择（需先构建生成调试信息），或直接填写 0x 地址"
                    />
                    <select className="field !w-auto !py-1 !px-2 !text-[10.5px] font-mono" value={c.type || 'u32'} onChange={(e) => updateChannel(c.id, { type: e.target.value as SampleValueType })}>
                      {VALUE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                    <span className={`text-[9.5px] font-mono ${c.address ? 'text-subink/70' : 'text-[#b06a00]'}`}>
                      {c.address || (c.symbol ? '未在 ELF 中找到该符号' : '未选择变量')}
                    </span>
                  </>
                )}

                <button
                  className="ml-auto w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-bad hover:bg-[#ff3b30]/[0.07] transition-colors shrink-0"
                  title="删除通道"
                  onClick={() => removeChannel(c.id)}
                >
                  <IconTrash size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {ctx.project && symbols.length > 0 && (
          <div className="mt-2 text-[9.5px] text-subink/55">已从 ELF 载入 {symbols.length} 个可观测变量（按名称搜索）；带 0x 地址可直接填写。</div>
        )}
      </div>
    </div>
  );
}
