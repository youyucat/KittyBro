import React, { useEffect, useMemo, useState } from 'react';
import type { DebugScript, DebugScriptMeta, EmbedCtx } from '../lib/types';
import { IconBook } from './Icons';

/** 内置嵌入式调试脚本库：GDB / pyOCD / OpenOCD / J-Link / 串口 / Fault 解码 */
export default function ScriptsPanel({ ctx }: { ctx: EmbedCtx }) {
  const [scripts, setScripts] = useState<DebugScriptMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [cat, setCat] = useState('all');
  const [activeId, setActiveId] = useState('');
  const [detail, setDetail] = useState<DebugScript | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void window.api.debugScriptsList().then((r) => {
      if (cancelled) return;
      const list = (r && r.scripts) || [];
      setScripts(list);
      setLoading(false);
      if (list.length && !activeId) setActiveId(list[0].id);
    }).catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    setDetail(null);
    setCopied(false);
    void window.api.debugScriptGet(activeId).then((d) => { if (!cancelled) setDetail(d); });
    return () => { cancelled = true; };
  }, [activeId]);

  const cats = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const s of scripts) {
      const prev = map.get(s.category);
      if (prev) prev.count++;
      else map.set(s.category, { key: s.category, label: s.categoryLabel || s.category, count: 1 });
    }
    return [{ key: 'all', label: '全部', count: scripts.length }, ...Array.from(map.values())];
  }, [scripts]);

  const shown = useMemo(
    () => (cat === 'all' ? scripts : scripts.filter((s) => s.category === cat)),
    [scripts, cat],
  );

  const copyScript = async () => {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.content);
      setCopied(true);
      ctx.toast(`已复制脚本：${detail.filename}`);
      setTimeout(() => setCopied(false), 1800);
    } catch (_e) {
      ctx.toast('复制失败，请手动选择脚本内容复制');
    }
  };

  const saveScript = async () => {
    if (!detail || busy) return;
    if (!ctx.project) { ctx.toast('请先打开工程，再保存脚本'); return; }
    setBusy(true);
    try {
      const r = await window.api.debugScriptSave(detail.id);
      if (r && r.ok) ctx.toast(`已保存到 ${r.path}`);
      else ctx.toast((r && r.error) || '保存失败');
    } catch (_e) {
      ctx.toast('保存失败');
    } finally { setBusy(false); }
  };

  return (
    <div className="flex-1 min-h-0 flex gap-3">
      {/* 左：分类 + 脚本列表 */}
      <div className="w-[292px] shrink-0 ui-card p-3 flex flex-col min-h-0">
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-[9px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconBook size={14} /></span>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-ink leading-tight">内置调试脚本</div>
              <div className="text-[10px] text-subink/60 mt-0.5">{scripts.length} 个脚本 · 可复制或保存到工程</div>
            </div>
          </div>
          <span className="kbd shrink-0">Ctrl+7</span>
        </div>
        <div className="mt-2.5 flex items-center gap-1 flex-wrap">
          {cats.map((c) => (
            <button
              key={c.key}
              onClick={() => setCat(c.key)}
              className={`px-2 py-[3px] rounded-full text-[10px] border transition-colors ${
                cat === c.key
                  ? 'bg-accent/10 text-accent border-accent/20 font-medium'
                  : 'bg-white/70 text-subink border-black/[0.06] hover:text-ink'
              }`}
            >
              {c.label}<span className="ml-0.5 opacity-60">{c.count}</span>
            </button>
          ))}
        </div>
        <div className="mt-2.5 flex-1 min-h-0 overflow-y-auto scroll-area pr-0.5 space-y-1">
          {loading && <div className="text-[11px] text-subink/60 px-2 py-4">加载脚本库…</div>}
          {shown.map((s) => {
            const active = activeId === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setActiveId(s.id)}
                className={`w-full text-left rounded-[10px] px-2.5 py-2 border transition-all ${
                  active
                    ? 'bg-accent/[0.06] border-accent/20 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                    : 'bg-white/55 border-transparent hover:bg-white hover:border-black/[0.06]'
                }`}
              >
                <div className={`text-[11.5px] font-medium leading-snug ${active ? 'text-ink' : 'text-ink/85'}`}>{s.name}</div>
                <div className="mt-1 flex items-center gap-1.5 text-[9.5px] text-subink/60">
                  <span className={`px-1.5 py-[1px] rounded-full ${active ? 'bg-accent/10 text-accent' : 'bg-black/[0.04] text-subink'}`}>{s.categoryLabel || s.category}</span>
                  <span className="font-mono truncate">{s.filename}</span>
                  <span className="ml-auto shrink-0">{s.lines} 行</span>
                </div>
              </button>
            );
          })}
          {!loading && !shown.length && <div className="text-[11px] text-subink/60 px-2 py-4">该分类暂无脚本</div>}
        </div>
        <div className="mt-2 pt-2 border-t border-black/[0.05] text-[9.5px] text-subink/55 leading-relaxed px-1">
          模型也可以在对话里用 <span className="font-mono text-ink/70">debug_script_list</span> / <span className="font-mono text-ink/70">debug_script_get</span> 查找并保存这些脚本。
        </div>
      </div>

      {/* 右：脚本详情 */}
      <div className="flex-1 min-w-0 ui-card p-4 flex flex-col min-h-0">
        {!detail ? (
          <div className="flex-1 flex items-center justify-center text-[11px] text-subink/55">
            {loading ? '加载中…' : '从左侧选择一个调试脚本查看内容与用法'}
          </div>
        ) : (
          <>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold text-ink tracking-[-0.01em] leading-snug">{detail.name}</div>
                <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-[10px] text-subink">
                  <span className="chip bg-accent/10 text-accent border border-accent/20">{detail.categoryLabel || detail.category}</span>
                  <span className="chip bg-black/[0.035] text-subink border border-black/[0.05] font-mono">{detail.filename}</span>
                  <span className="chip bg-black/[0.035] text-subink border border-black/[0.05]">{detail.language}</span>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button onClick={() => void copyScript()} className="btn-soft !text-[11px] !py-[6px] !px-3 whitespace-nowrap">
                  {copied ? '已复制' : '复制脚本'}
                </button>
                <button onClick={() => void saveScript()} disabled={busy} className="btn-primary !text-[11px] !py-[6px] !px-3 whitespace-nowrap disabled:opacity-40">
                  {busy ? '保存中…' : '保存到工程'}
                </button>
              </div>
            </div>

            <div className="mt-2.5 text-[11.5px] text-subink leading-relaxed">{detail.description}</div>

            <div className="mt-3 grid grid-cols-1 gap-2">
              <div className="rounded-[10px] bg-[#f7f9fb] border border-black/[0.05] px-3 py-2">
                <div className="text-[9.5px] uppercase tracking-wider text-subink/55 font-semibold">依赖工具</div>
                <div className="text-[11px] text-ink/85 mt-0.5">{detail.tool}</div>
              </div>
              <div className="rounded-[10px] bg-[#f7f9fb] border border-black/[0.05] px-3 py-2">
                <div className="text-[9.5px] uppercase tracking-wider text-subink/55 font-semibold">用法</div>
                <pre className="mt-1 text-[10.5px] font-mono text-ink/80 whitespace-pre-wrap break-all leading-[1.6]">{detail.usage}</pre>
              </div>
            </div>

            <div className="mt-3 flex-1 min-h-0 flex flex-col">
              <div className="flex items-center justify-between mb-1.5">
                <span className="section-title">脚本内容 · {detail.lines} 行</span>
                <span className="text-[9.5px] text-subink/50">保存位置：工程 .embedagent/scripts/{detail.filename}</span>
              </div>
              <pre className="flex-1 min-h-0 overflow-auto scroll-area rounded-[10px] bg-[#fbfcfd] border border-black/[0.055] p-3 font-mono text-[10.8px] leading-[1.6] text-ink/85 whitespace-pre select-text">{detail.content}</pre>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
