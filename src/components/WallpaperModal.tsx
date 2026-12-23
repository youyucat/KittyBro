import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { WallpaperSettings, WeWallpaperItem } from '../lib/types';
import { IconRefresh, IconPlay, IconStop, IconTrash } from './Icons';
import WallpaperLayer from './WallpaperLayer';

type WeFilter = 'all' | 'playable' | 'gif' | 'static';

function kindLabel(it: WeWallpaperItem): string {
  if (it.limited) return it.animatedGif ? '动态预览' : '仅静态预览';
  if (it.renderKind === 'video') return '视频';
  if (it.renderKind === 'web') return '网页动态';
  return '图片';
}

export default function WallpaperModal({ open, wallpaper, onChange, onClose, toast }: {
  open: boolean;
  wallpaper: WallpaperSettings | null;
  onChange: (w: WallpaperSettings) => void;
  onClose: () => void;
  toast: (m: string) => void;
}) {
  const [local, setLocal] = useState<WallpaperSettings | null>(wallpaper);
  const [items, setItems] = useState<WeWallpaperItem[]>([]);
  const [weNote, setWeNote] = useState('');
  const [searched, setSearched] = useState<string[]>([]);
  const [weFilter, setWeFilter] = useState<WeFilter>('all');
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [busy, setBusy] = useState(false);
  const debRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { if (open) { setLocal(wallpaper); setItems([]); setWeNote(''); setSearched([]); setScanned(false); setWeFilter('all'); } }, [open, wallpaper]);

  const commit = async (patch: Record<string, any>) => {
    setBusy(true);
    try {
      const r = await window.api.wallpaperSet(patch);
      if (!r || !r.ok) { toast((r && r.error) || '壁纸设置失败'); return false; }
      if (r.wallpaper) { setLocal(r.wallpaper); onChange(r.wallpaper); }
      return true;
    } finally { setBusy(false); }
  };
  const live = (patch: Partial<WallpaperSettings>) => {
    setLocal((prev) => (prev ? { ...prev, ...patch } : prev));
    if (debRef.current) clearTimeout(debRef.current);
    debRef.current = setTimeout(async () => {
      const r = await window.api.wallpaperSet(patch);
      if (r && r.ok && r.wallpaper) { setLocal(r.wallpaper); onChange(r.wallpaper); }
      else if (r && r.error) toast(r.error);
    }, 160);
  };
  const pickFile = async () => {
    const r = await window.api.wallpaperPickFile();
    if (!r || r.canceled) return;
    if (!r.ok) { toast((r && r.error) || '选择壁纸失败'); return; }
    if (r.wallpaper) { setLocal(r.wallpaper); onChange(r.wallpaper); toast('已应用本地壁纸'); }
  };
  const clear = async () => {
    const r = await window.api.wallpaperClear();
    if (r && r.wallpaper) { setLocal(r.wallpaper); onChange(r.wallpaper); toast('已关闭壁纸'); }
  };
  const scanWe = async () => {
    setScanning(true);
    try {
      const r = await window.api.wallpaperScanWe();
      setScanned(true);
      if (r && r.ok) { setItems(r.items || []); setWeNote(r.note || ''); setSearched(r.searched || []); }
      else setWeNote((r && r.error) || '扫描失败');
    } finally { setScanning(false); }
  };
  const pickWeFolder = async () => {
    setScanning(true);
    try {
      const r = await window.api.wallpaperPickWeFolder();
      if (!r || r.canceled) return;
      setScanned(true);
      if (r.ok) { setItems(r.items || []); setWeNote(r.note || ''); setSearched(r.searched || []); }
      else setWeNote((r && r.error) || '扫描失败');
    } finally { setScanning(false); }
  };
  const applyWe = async (it: WeWallpaperItem) => {
    const ok = await commit({
      path: it.renderPath, name: it.title, source: 'wallpaper-engine',
      limited: !!it.limited, sourceType: it.type,
      fit: it.limited ? 'smart' : 'cover',
    });
    if (!ok) return;
    if (it.limited && it.animatedGif) toast(`已应用动态预览 GIF：${it.title}（场景壁纸无法完整运行，此为作者提供的动图预览）`);
    else if (it.limited) toast(`已应用静态预览图：${it.title}（scene 场景脚本无法在 KittyBro 中播放）`);
    else if (it.renderKind === 'web') toast(`已应用网页动态壁纸：${it.title}`);
    else toast(`已应用 Wallpaper Engine 壁纸：${it.title}`);
  };

  const counts = useMemo(() => ({
    all: items.length,
    playable: items.filter((x) => x.playable).length,
    gif: items.filter((x) => x.limited && x.animatedGif).length,
    static: items.filter((x) => x.limited && !x.animatedGif).length,
  }), [items]);
  const filteredItems = useMemo(() => items.filter((it) => {
    if (weFilter === 'playable') return !!it.playable;
    if (weFilter === 'gif') return !!it.limited && !!it.animatedGif;
    if (weFilter === 'static') return !!it.limited && !it.animatedGif;
    return true;
  }), [items, weFilter]);

  if (!open || !local) return null;
  const en = local.enabled && local.url;
  const kindText = local.kind === 'video' ? '视频' : local.kind === 'web' ? '网页' : '图片';
  return (
    <div className="fixed inset-0 z-[70] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => { if (!busy) onClose(); }}>
      <div className="w-[780px] max-w-[95vw] max-h-[88vh] overflow-y-auto scroll-area rounded-[18px] bg-white border border-black/[0.08] shadow-float p-5 event-enter" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="w-10 h-10 rounded-[12px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconPlay size={18} /></span>
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold">壁纸与外观</h3>
              <p className="mt-0.5 text-[11.5px] text-subink leading-relaxed">支持本地图片/视频/动态 GIF 与 Wallpaper Engine 壁纸（video/web 类型可直接播放与渲染）；设置仅保存在本机，不发送给模型、不消耗 token。</p>
            </div>
          </div>
          <button className="btn-soft !px-3 !py-1.5 shrink-0" onClick={onClose}>关闭</button>
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-[280px_minmax(0,1fr)] gap-4">
          {/* 预览 */}
          <div>
            <div className="rounded-[14px] border border-black/[0.07] bg-[#f5f6f8] overflow-hidden aspect-[4/3] relative flex items-center justify-center">
              {local.configured && local.exists ? (
                <WallpaperLayer wallpaper={{ ...local, enabled: true, opacity: 1, blur: 0, dim: 0, surface: 1 }} preview />
              ) : (
                <div className="text-[11px] text-subink/60 text-center px-4">未选择壁纸<br />支持图片 (png/jpg/gif/webp/svg)、视频 (mp4/webm/mov) 与 html 网页壁纸</div>
              )}
            </div>
            <div className="mt-2 text-[10.5px] text-subink/70 truncate" title={local.path}>{local.configured ? `${kindText}${local.limited ? ' · 预览' : ''} · ${local.name || local.path}` : '当前没有配置壁纸'}</div>
            {local.configured && !local.exists && <div className="text-[10.5px] text-bad mt-1">壁纸文件已不存在，请重新选择。</div>}
            {local.configured && local.limited && (
              <div className="mt-1.5 rounded-[8px] border border-[#ff9f0a]/30 bg-[#fffaf0] px-2 py-1 text-[10px] text-[#8a5200] leading-relaxed">
                当前是 {local.sourceType || 'scene'} 类型的{local.kind === 'image' && /\.gif$/i.test(local.path) ? '动态预览 GIF' : '静态预览图'}：Wallpaper Engine 场景脚本无法在 KittyBro 中运行，不是完整场景效果。
              </div>
            )}
            <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
              <button className="btn-primary !py-1.5 !px-3 !text-[11.5px]" onClick={() => void pickFile()} disabled={busy}>选择本地图片/视频</button>
              <button className={`btn-soft !py-1.5 !px-2.5 !text-[11px] ${en ? '' : 'opacity-70'}`} onClick={() => void commit({ enabled: !en })} disabled={busy || !local.configured}>
                {en ? <><IconStop size={10} />关闭壁纸</> : <><IconPlay size={10} />启用壁纸</>}
              </button>
              <button className="btn-ghost !py-1.5 !px-2 !text-[11px]" onClick={() => void clear()} disabled={busy || !local.configured}><IconTrash size={10} />清除</button>
            </div>
          </div>

          {/* 调整 */}
          <div className="rounded-[14px] border border-black/[0.07] bg-[#fbfbfd] p-3.5">
            <div className="text-[12px] font-semibold mb-2">壁纸效果</div>
            {[
              { key: 'opacity' as const, label: '壁纸不透明度', min: 0.05, max: 1, step: 0.05, fmt: (v: number) => `${Math.round(v * 100)}%` },
              { key: 'blur' as const, label: '背景模糊', min: 0, max: 30, step: 1, fmt: (v: number) => `${v} px` },
              { key: 'dim' as const, label: '暗化遮罩', min: 0, max: 0.85, step: 0.05, fmt: (v: number) => `${Math.round(v * 100)}%` },
              { key: 'surface' as const, label: '界面面板不透明度', min: 0.25, max: 0.95, step: 0.05, fmt: (v: number) => `${Math.round(v * 100)}%` },
            ].map((row) => (
              <label key={row.key} className="block mb-2.5">
                <div className="flex items-center justify-between text-[10.5px] text-subink mb-1">
                  <span>{row.label}</span><span className="mono-num text-ink/75">{row.fmt(Number(local[row.key]))}</span>
                </div>
                <input type="range" min={row.min} max={row.max} step={row.step} value={Number(local[row.key])}
                  onChange={(e) => live({ [row.key]: Number(e.target.value) } as any)} className="w-full accent-[#0071e3]" />
              </label>
            ))}
            <label className="flex items-center gap-2 text-[10.5px] text-subink mt-1">
              填充方式
              <select className="field !w-auto !py-1 !px-2 !text-[10.5px]" value={local.fit} onChange={(e) => void commit({ fit: e.target.value })}>
                <option value="smart">smart（智能适配：完整显示 + 深色底）</option>
                <option value="cover">cover（铺满裁切）</option>
                <option value="contain">contain（完整显示，留黑边）</option>
                <option value="fill">fill（拉伸）</option>
              </select>
            </label>
            <label className="mt-2 flex items-start gap-2 text-[10.5px] text-subink cursor-pointer">
              <input type="checkbox" className="mt-[1px] accent-accent" checked={local.autoContrast !== false} onChange={(e) => void commit({ autoContrast: e.target.checked })} />
              <span className="leading-snug"><b className="text-ink font-medium">自动适配壁纸明暗</b>：深色壁纸自动切换深色玻璃面板 + 浅色文字；浅色/花哨壁纸用浅色玻璃并适度提高不透明度，兼顾壁纸可见与文字清晰。</span>
            </label>
            <div className="mt-2 text-[9.5px] text-subink/55 leading-relaxed">面板不做整屏模糊，壁纸保持清晰；视频/网页壁纸静音循环，窗口隐藏时暂停。方形/非 16:9 的预览图建议用 smart 适配（完整显示、不裁切、不模糊）。</div>
          </div>
        </div>

        {/* Wallpaper Engine */}
        <div className="mt-4 rounded-[14px] border border-black/[0.07] bg-[#fbfbfd] p-3.5">
          <div className="flex items-center gap-2 flex-wrap">
            <div>
              <div className="text-[12px] font-semibold">Wallpaper Engine 壁纸</div>
              <div className="text-[10px] text-subink/65">自动扫描 Steam 库中 Wallpaper Engine（AppID 431960）：video 视频直接循环播放、web 网页壁纸直接渲染、图片直接显示；scene 场景脚本无法在 KittyBro 中运行，只能回退到作者提供的预览 GIF/静态图。</div>
            </div>
            <button className="btn-soft !py-1.5 !px-2.5 !text-[11px] ml-auto shrink-0" onClick={() => void scanWe()} disabled={scanning}><IconRefresh size={10} />{scanning ? '扫描中…' : '扫描本机 WE 壁纸'}</button>
            <button className="btn-ghost !py-1.5 !px-2.5 !text-[11px] shrink-0" onClick={() => void pickWeFolder()} disabled={scanning}>选择 WE 项目文件夹…</button>
          </div>
          {weNote && <div className="mt-2 text-[10.5px] text-subink/75 leading-relaxed">{weNote}</div>}
          {scanned && searched.length > 0 && <div className="mt-1 text-[9.5px] text-subink/50 font-mono truncate" title={searched.join('\n')}>扫描路径：{searched.join(' ; ')}</div>}
          {items.length > 0 && (
            <>
              <div className="mt-2.5 flex flex-wrap items-center gap-1">
                {([
                  { key: 'all' as WeFilter, label: '全部', n: counts.all },
                  { key: 'playable' as WeFilter, label: '可播放', n: counts.playable },
                  { key: 'gif' as WeFilter, label: '动态预览', n: counts.gif },
                  { key: 'static' as WeFilter, label: '仅静态预览', n: counts.static },
                ]).map((c) => (
                  <button key={c.key} onClick={() => setWeFilter(c.key)}
                    className={`px-2.5 py-1 rounded-full text-[10px] font-medium border transition-colors ${
                      weFilter === c.key ? 'bg-ink text-white border-ink' : 'bg-white text-subink border-black/[0.07] hover:bg-black/[0.03]'
                    }`}>
                    {c.label}<span className="ml-1 opacity-60 mono-num">{c.n}</span>
                  </button>
                ))}
              </div>
              <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 max-h-[260px] overflow-y-auto scroll-area pr-1">
                {filteredItems.map((it) => {
                  const label = kindLabel(it);
                  const badgeCls = !it.limited
                    ? 'bg-[#34c759]/85 text-white'
                    : it.animatedGif ? 'bg-accent/85 text-white' : 'bg-[#ff9f0a]/90 text-white';
                  return (
                    <button key={it.id + it.projectDir} onClick={() => void applyWe(it)} disabled={busy}
                      className="text-left rounded-[10px] overflow-hidden border border-black/[0.07] bg-white hover:border-accent/40 hover:shadow-pill transition-all group">
                      <div className="aspect-video bg-black/5 overflow-hidden relative">
                        {it.previewUrl ? <img src={it.previewUrl} alt="" loading="lazy" className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform" /> : <div className="w-full h-full flex items-center justify-center text-[10px] text-subink/50">{label}</div>}
                        <span className={`absolute left-1 top-1 text-[8.5px] px-1.5 py-[1px] rounded ${badgeCls}`}>{label}</span>
                      </div>
                      <div className="px-2 py-1.5">
                        <div className="text-[10.5px] font-medium truncate" title={it.title}>{it.title}</div>
                        <div className="text-[9px] text-subink/55 truncate" title={it.note}>{it.type}{it.limited ? (it.animatedGif ? ' · GIF 预览' : ' · 静态预览') : ''}</div>
                      </div>
                    </button>
                  );
                })}
                {filteredItems.length === 0 && (
                  <div className="col-span-full rounded-[10px] border border-dashed border-black/[0.1] px-3 py-4 text-center text-[10.5px] text-subink">该分类下没有壁纸，切换其他分类看看。</div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
