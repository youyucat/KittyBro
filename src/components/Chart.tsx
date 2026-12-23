import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface ChartPoint {
  t: number;
  v: number;
}

export interface ChartSeries {
  key: string;
  name?: string;
  color: string;
  points: ChartPoint[];
}

function useWidth<T extends HTMLElement>(initial: number) {
  const ref = useRef<T | null>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = () => {
      const next = Math.max(160, Math.round(el.getBoundingClientRect().width));
      setW((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    };
    apply();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(apply);
      ro.observe(el);
    }
    window.addEventListener('resize', apply);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener('resize', apply);
    };
  }, []);
  return { ref, width: w };
}

function fmtTick(v: number, span: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (a >= 1e3 && span >= 1000) return (v / 1e3).toFixed(1) + 'k';
  if (span >= 100) return v.toFixed(0);
  if (span >= 10) return v.toFixed(1);
  if (span >= 1) return v.toFixed(2);
  return v.toFixed(3);
}

/** 在按时间排序的点列里找离 t 最近的点 */
function nearestPoint(points: ChartPoint[], t: number): ChartPoint | null {
  if (!points.length) return null;
  let lo = 0, hi = points.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pt = points[mid];
    if (!Number.isFinite(pt.t)) { lo = mid + 1; continue; }
    if (pt.t < t) lo = mid + 1; else hi = mid - 1;
  }
  const cands = [points[Math.max(0, Math.min(points.length - 1, hi))], points[Math.max(0, Math.min(points.length - 1, lo))]];
  let best: ChartPoint | null = null;
  for (const c of cands) {
    if (!c || !Number.isFinite(c.t) || !Number.isFinite(c.v)) continue;
    if (!best || Math.abs(c.t - t) < Math.abs(best.t - t)) best = c;
  }
  return best;
}

/**
 * 轻量实时折线图（SVG，无第三方依赖）：
 * 固定时间窗滚动显示，自动 Y 轴量程，多通道不同颜色。
 * 交互：滚轮缩放时间轴、拖动平移回看、双击复位、悬停十字线读数。
 */
export const LineChart = React.memo(function LineChart({ series, windowMs, height = 280, emptyHint, selectable, selection, onSelectRange }: {
  series: ChartSeries[];
  windowMs: number;
  height?: number;
  emptyHint?: string;
  selectable?: boolean;
  selection?: { t0: number; t1: number } | null;
  onSelectRange?: (r: { t0: number; t1: number } | null) => void;
}) {
  const { ref, width } = useWidth<HTMLDivElement>(820);
  const padL = 54;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const plotW = Math.max(20, width - padL - padR);
  const plotH = Math.max(40, height - padT - padB);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState(0);
  const [hover, setHover] = useState<{ x: number; y: number; t: number; items: { key: string; name: string; color: string; v: number }[] } | null>(null);
  const dragRef = useRef<{ x: number; offset: number; moved: boolean } | null>(null);
  const selRef = useRef<{ x0: number; t0: number; t1: number; moved: boolean } | null>(null);
  const [dragSel, setDragSel] = useState<{ t0: number; t1: number } | null>(null);
  const effWindow = Math.max(100, windowMs * zoom);

  /* 滚轮缩放（非 passive，阻止页面滚动） */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) < 1) return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.2 : 1 / 1.2;
      setZoom((z) => {
        const nz = Math.max(0.02, Math.min(20, z * factor));
        if (Math.abs(nz - 1) < 0.03) { setOffset(0); return 1; }
        return nz;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref]);

  const geo = useMemo(() => {
    let maxT = 0;
    let count = 0;
    for (const s of series) {
      for (const p of s.points) {
        if (Number.isFinite(p.t) && p.t > maxT) maxT = p.t;
        if (Number.isFinite(p.v)) count++;
      }
    }
    if (!maxT || !count) return null;
    const tEnd = Math.max(1, maxT - offset);
    const tStart = tEnd - effWindow;
    let yMin = Infinity;
    let yMax = -Infinity;
    let visibleCount = 0;
    const visible: { key: string; name: string; color: string; pts: { t: number; v: number }[] }[] = [];
    for (const s of series) {
      const pts: { t: number; v: number }[] = [];
      for (const p of s.points) {
        if (!Number.isFinite(p.t) || !Number.isFinite(p.v)) continue;
        if (p.t < tStart || p.t > tEnd + 1e-6) continue;
        pts.push(p);
        visibleCount++;
        if (p.v < yMin) yMin = p.v;
        if (p.v > yMax) yMax = p.v;
      }
      visible.push({ key: s.key, name: s.name || s.key, color: s.color, pts });
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || !visibleCount) return null;
    if (yMax - yMin < 1e-12) {
      const pad = Math.max(Math.abs(yMax) * 0.1, 1);
      yMin -= pad; yMax += pad;
    } else {
      const pad = (yMax - yMin) * 0.08;
      yMin -= pad; yMax += pad;
    }
    const span = yMax - yMin || 1;
    const xOf = (t: number) => padL + Math.max(0, Math.min(1, (t - tStart) / effWindow)) * plotW;
    const yOf = (v: number) => padT + (1 - (v - yMin) / span) * plotH;
    const lines = visible.map((s) => ({
      key: s.key,
      name: s.name,
      color: s.color,
      d: s.pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' '),
      last: s.pts.length ? s.pts[s.pts.length - 1] : null,
    }));
    return { tStart, tEnd, yMin, yMax, span, effWindow, xOf, yOf, lines, count, visibleCount };
  }, [series, effWindow, offset, plotW, plotH]);

  const yTicks = geo ? [0, 0.25, 0.5, 0.75, 1].map((f) => ({ f, y: padT + f * plotH, v: geo.yMax - f * geo.span })) : [];
  const xTicks = geo ? [0, 0.25, 0.5, 0.75, 1].map((f) => ({ f, x: padL + f * plotW })) : [];

  const resetView = () => { setZoom(1); setOffset(0); setHover(null); };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!geo || e.button !== 0) return;
    if (selectable && onSelectRange) {
      const el = e.currentTarget as HTMLElement;
      const rect = el.getBoundingClientRect();
      const x = Math.max(padL, Math.min(padL + plotW, e.clientX - rect.left));
      const t = geo.tStart + ((x - padL) / plotW) * geo.effWindow;
      selRef.current = { x0: x, t0: t, t1: t, moved: false };
      setDragSel({ t0: t, t1: t });
      setHover(null);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
      return;
    }
    dragRef.current = { x: e.clientX, offset, moved: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!geo) return;
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    if (selRef.current) {
      const s = selRef.current;
      const x = Math.max(padL, Math.min(padL + plotW, e.clientX - rect.left));
      if (Math.abs(x - s.x0) > 2) s.moved = true;
      const t = geo.tStart + ((x - padL) / plotW) * geo.effWindow;
      s.t1 = t;
      setDragSel({ t0: Math.min(s.t0, t), t1: Math.max(s.t0, t) });
      setHover(null);
      return;
    }
    if (dragRef.current) {
      const dx = e.clientX - dragRef.current.x;
      if (Math.abs(dx) > 1) dragRef.current.moved = true;
      const dMs = -dx * (geo.effWindow / plotW);
      setOffset(Math.max(0, dragRef.current.offset - dMs));
      setHover(null);
      return;
    }
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (x < padL || x > padL + plotW || y < padT || y > padT + plotH) { if (hover) setHover(null); return; }
    const t = geo.tStart + ((x - padL) / plotW) * geo.effWindow;
    const items: { key: string; name: string; color: string; v: number }[] = [];
    for (const s of series) {
      const pt = nearestPoint(s.points, t);
      if (pt && Math.abs(pt.t - t) <= geo.effWindow * 0.08) {
        items.push({ key: s.key, name: s.name || s.key, color: s.color, v: pt.v });
      }
    }
    setHover({ x, y, t, items });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (selRef.current) {
      const s = selRef.current;
      selRef.current = null;
      setDragSel(null);
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
      if (onSelectRange) {
        const t0 = Math.min(s.t0, s.t1), t1 = Math.max(s.t0, s.t1);
        const minSpan = geo ? Math.max(20, geo.effWindow * 0.005) : 20;
        if (s.moved && t1 - t0 > minSpan) onSelectRange({ t0, t1 });
        else onSelectRange(null);
      }
      return;
    }
    if (!dragRef.current) return;
    const moved = dragRef.current.moved;
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
    if (moved) setHover(null);
  };

  const activeSel = (dragSel || selection) && geo ? (dragSel || selection) : null;
  const viewActive = zoom !== 1 || offset > 1;
  const tipLeft = hover ? Math.max(padL, Math.min(width - 168, hover.x + 12)) : 0;
  const tipTop = hover ? Math.max(4, Math.min(height - 70, hover.y - 8)) : 0;

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {!geo ? (
        <div className="absolute inset-0 rounded-[12px] border border-dashed border-black/[0.09] bg-[#fbfbfd] flex flex-col items-center justify-center text-center text-[11px] text-subink/60 gap-1">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-50"><path d="M3 12h3l2-6 4 12 3-8 2 2h4" /></svg>
          <span>{emptyHint || '暂无采样数据：开始采样后这里滚动显示实时波形'}</span>
        </div>
      ) : (
        <>
          <svg
            width={width}
            height={height}
            className={`block select-none overflow-visible ${selectable ? 'cursor-col-resize' : 'cursor-crosshair'}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => { if (!dragRef.current) setHover(null); }}
            onDoubleClick={resetView}
          >
            {/* 网格 */}
            {yTicks.map((t) => (
              <g key={`y${t.f}`}>
                <line x1={padL} x2={padL + plotW} y1={t.y} y2={t.y} stroke="#000" strokeOpacity={t.f === 1 ? 0.12 : 0.06} strokeDasharray={t.f === 0 || t.f === 1 ? undefined : '2 3'} />
                <text x={padL - 6} y={t.y + 3} textAnchor="end" fontSize={9.5} fill="#8a8a8e" className="mono-num">{fmtTick(t.v, geo.span)}</text>
              </g>
            ))}
            {xTicks.map((t) => (
              <g key={`x${t.f}`}>
                <line x1={t.x} x2={t.x} y1={padT} y2={padT + plotH} stroke="#000" strokeOpacity={0.045} />
                <text x={t.x} y={height - 7} textAnchor={t.f === 0 ? 'start' : t.f === 1 ? 'end' : 'middle'} fontSize={9} fill="#98989d" className="mono-num">
                  {t.f === 1 ? (viewActive ? '回看' : '现在') : `-${(((1 - t.f) * effWindow) / 1000).toFixed(effWindow >= 10000 ? 0 : 1)}s`}
                </text>
              </g>
            ))}
            {/* 选区高亮（框选区间 → 问 AI） */}
            {activeSel && (() => {
              const sx0 = geo.xOf(activeSel.t0);
              const sx1 = geo.xOf(activeSel.t1);
              if (sx1 - sx0 < 1) return null;
              const dur = Math.max(0, (activeSel.t1 - activeSel.t0) / 1000);
              return (
                <g pointerEvents="none">
                  <rect x={sx0} y={padT} width={sx1 - sx0} height={plotH} fill="#0071e3" fillOpacity={0.10} />
                  <line x1={sx0} x2={sx0} y1={padT} y2={padT + plotH} stroke="#0071e3" strokeWidth={1.3} strokeDasharray="3 2" />
                  <line x1={sx1} x2={sx1} y1={padT} y2={padT + plotH} stroke="#0071e3" strokeWidth={1.3} strokeDasharray="3 2" />
                  <rect x={Math.min(sx0 + 4, width - 110)} y={padT + 4} width={104} height={17} rx={8} fill="#0071e3" fillOpacity={0.92} />
                  <text x={Math.min(sx0 + 4, width - 110) + 52} y={padT + 16} textAnchor="middle" fontSize={9.5} fill="#fff" className="mono-num">
                    选中 {dur >= 10 ? dur.toFixed(1) : dur.toFixed(2)}s
                  </text>
                </g>
              );
            })()}
            {/* 波形 */}
            {geo.lines.map((l) => (
              <g key={l.key}>
                {l.d && <path d={l.d} fill="none" stroke={l.color} strokeWidth={1.7} strokeLinejoin="round" strokeLinecap="round" />}
                {l.last && <circle cx={geo.xOf(l.last.t)} cy={geo.yOf(l.last.v)} r={2.8} fill="#fff" stroke={l.color} strokeWidth={1.8} />}
              </g>
            ))}
            {/* 悬停十字线 */}
            {hover && (
              <g pointerEvents="none">
                <line x1={hover.x} x2={hover.x} y1={padT} y2={padT + plotH} stroke="#8e8e93" strokeOpacity={0.5} strokeDasharray="3 3" />
                <line x1={padL} x2={padL + plotW} y1={hover.y} y2={hover.y} stroke="#8e8e93" strokeOpacity={0.25} strokeDasharray="3 3" />
                {hover.items.map((it) => {
                  const s = series.find((x) => x.key === it.key);
                  const pt = s ? nearestPoint(s.points, hover.t) : null;
                  if (!pt || pt.v < geo.yMin || pt.v > geo.yMax) return null;
                  return <circle key={it.key} cx={geo.xOf(pt.t)} cy={geo.yOf(pt.v)} r={3} fill={it.color} stroke="#fff" strokeWidth={1.2} />;
                })}
              </g>
            )}
          </svg>
          {/* 悬停读数 */}
          {hover && (
            <div
              className="pointer-events-none absolute z-10 rounded-[8px] bg-white/95 border border-black/[0.08] shadow-[0_4px_14px_rgba(0,0,0,0.08)] px-2 py-1.5 text-[10px] leading-relaxed backdrop-blur"
              style={{ left: tipLeft, top: tipTop, minWidth: 120, maxWidth: 190 }}
            >
              <div className="text-subink/60 mono-num">t - {(geo.tEnd - hover.t).toFixed(0)}ms</div>
              {hover.items.length === 0 ? (
                <div className="text-subink/50">该时刻无采样点</div>
              ) : hover.items.map((it) => (
                <div key={it.key} className="flex items-center gap-1.5 justify-between">
                  <span className="inline-flex items-center gap-1 min-w-0">
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: it.color }} />
                    <span className="truncate max-w-[78px]">{it.name}</span>
                  </span>
                  <span className="mono-num font-medium">{fmtTick(it.v, geo.span)}</span>
                </div>
              ))}
            </div>
          )}
          {/* 缩放/回看提示与复位 */}
          <div className="absolute top-1 right-2 flex items-center gap-1.5 text-[9.5px] text-subink/55 select-none">
            {viewActive ? (
              <>
                <span className="mono-num">×{zoom < 0.1 ? zoom.toFixed(2) : zoom.toFixed(1)}{offset > 1 ? ` · 回看 ${(offset / 1000).toFixed(1)}s` : ''}</span>
                <button type="button" onClick={resetView} className="px-1.5 py-[1px] rounded bg-black/[0.05] hover:bg-black/[0.09] text-subink hover:text-ink">复位</button>
              </>
            ) : (
              <span className={selectable ? 'text-accent/80' : 'opacity-0 hover:opacity-100 transition-opacity'}>
                {selectable ? '框选模式：拖动选择区间' : '滚轮缩放 · 拖动回看 · 双击复位'}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
});
