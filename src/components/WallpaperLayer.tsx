import React, { useEffect, useRef, useState } from 'react';
import type { WallpaperSettings } from '../lib/types';

export default function WallpaperLayer({ wallpaper, preview = false }: { wallpaper: WallpaperSettings | null; preview?: boolean }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoErr, setVideoErr] = useState(false);
  const enabled = !!(wallpaper && wallpaper.enabled && wallpaper.url);
  const kind = wallpaper?.kind || 'image';
  const isVideo = kind === 'video';
  const isWeb = kind === 'web';
  const fit = wallpaper?.fit || 'cover';

  useEffect(() => {
    setVideoErr(false);
  }, [wallpaper?.url]);

  useEffect(() => {
    if (!isVideo || !enabled) return;
    const tryPlay = () => {
      const v = videoRef.current;
      if (!v) return;
      try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (_e) { /* ignore */ }
    };
    tryPlay();
    const t = setTimeout(tryPlay, 350);
    const onVis = () => {
      const v = videoRef.current;
      if (!v) return;
      if (document.hidden) { try { v.pause(); } catch (_e) { /* ignore */ } }
      else tryPlay();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', onVis); };
  }, [isVideo, enabled, wallpaper?.url]);

  if (!enabled || !wallpaper) return null;

  const blurStyle = !preview && wallpaper.blur > 0
    ? { filter: `blur(${wallpaper.blur}px)`, transform: `scale(${1 + wallpaper.blur / 80})` }
    : {};
  const opacity = preview ? 1 : wallpaper.opacity;

  // 智能适配：完整显示主体 + 深色纯底（不做模糊铺底，避免任何糊感），适合方形预览图/异形比例壁纸
  if (fit === 'smart' && !isVideo && !isWeb && (!preview && wallpaper.blur > 0 ? false : true)) {
    const bg = preview
      ? 'radial-gradient(circle at 50% 35%, #2a2b31, #131417 72%)'
      : 'radial-gradient(circle at 50% 30%, #24262c, #101114 75%)';
    return (
      <div className={preview ? 'relative w-full h-full overflow-hidden' : 'fixed inset-0 z-0 pointer-events-none overflow-hidden'} style={{ background: bg }} aria-hidden="true">
        <img src={wallpaper.url} alt="" draggable={false}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', opacity, transition: 'opacity 0.2s ease' }} />
        {!preview && wallpaper.dim > 0 && (
          <div className="absolute inset-0" style={{ background: `rgba(0,0,0,${wallpaper.dim})` }} />
        )}
      </div>
    );
  }

  const mediaStyle: React.CSSProperties = preview
    ? { width: '100%', height: '100%', objectFit: fit === 'smart' ? 'cover' : fit, display: 'block', opacity: 1 }
    : { width: '100%', height: '100%', objectFit: fit === 'smart' ? 'cover' : fit, opacity, ...blurStyle, transition: 'opacity 0.2s ease, filter 0.2s ease' };

  return (
    <div className={preview ? 'w-full h-full relative overflow-hidden' : 'fixed inset-0 z-0 pointer-events-none overflow-hidden bg-[#141416]'} aria-hidden="true">
      {isVideo ? (
        <>
          <video
            key={wallpaper.url}
            ref={videoRef}
            src={wallpaper.url}
            autoPlay
            muted
            loop
            playsInline
            preload="auto"
            disablePictureInPicture
            style={mediaStyle}
            onLoadedData={() => { const v = videoRef.current; if (v) { try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (_e) { /* ignore */ } } }}
            onError={() => setVideoErr(true)}
          />
          {videoErr && preview && (
            <div className="absolute inset-0 flex items-center justify-center text-center px-3 text-[10.5px] text-subink bg-black/5">
              视频无法播放（编码不受支持或文件损坏）
            </div>
          )}
        </>
      ) : isWeb ? (
        <iframe
          key={wallpaper.url}
          src={wallpaper.url}
          title="壁纸"
          tabIndex={-1}
          sandbox="allow-scripts allow-same-origin"
          style={preview
            ? { border: 0, width: '100%', height: '100%', pointerEvents: 'none', display: 'block' }
            : { border: 0, width: '100%', height: '100%', pointerEvents: 'none', opacity, transition: 'opacity 0.2s ease', ...blurStyle }}
        />
      ) : (
        <img key={wallpaper.url} src={wallpaper.url} alt="" style={mediaStyle} draggable={false} />
      )}
      {!preview && wallpaper.dim > 0 && (
        <div className="absolute inset-0" style={{ background: `rgba(0,0,0,${wallpaper.dim})` }} />
      )}
    </div>
  );
}
