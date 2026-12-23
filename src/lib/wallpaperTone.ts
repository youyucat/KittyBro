import type { WallpaperSettings } from './types';

export interface WallpaperToneInfo {
  tone: 'light' | 'dark';
  avg: number;
  busy: number;
}

function statsFromCanvas(ctx: CanvasRenderingContext2D, w: number, h: number): WallpaperToneInfo | null {
  try {
    const d = ctx.getImageData(0, 0, w, h).data;
    let sum = 0; let sum2 = 0; let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 16) continue;
      const l = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      sum += l; sum2 += l * l; n += 1;
    }
    if (!n) return null;
    const avg = sum / n;
    const busy = Math.sqrt(Math.max(0, sum2 / n - avg * avg));
    return { tone: avg < 0.5 ? 'dark' : 'light', avg, busy };
  } catch (_e) { return null; }
}

function drawSource(src: CanvasImageSource, sw: number, sh: number): WallpaperToneInfo | null {
  try {
    const c = document.createElement('canvas');
    c.width = 48; c.height = 48;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    if (sw > 0 && sh > 0) ctx.drawImage(src, 0, 0, sw, sh, 0, 0, 48, 48);
    else ctx.drawImage(src, 0, 0, 48, 48);
    return statsFromCanvas(ctx, 48, 48);
  } catch (_e) { return null; }
}

function sampleImage(url: string): Promise<WallpaperToneInfo | null> {
  return new Promise((resolve) => {
    const im = new Image();
    let done = false;
    const finish = (r: WallpaperToneInfo | null) => { if (done) return; done = true; resolve(r); };
    const timer = setTimeout(() => finish(null), 5000);
    im.onload = () => {
      clearTimeout(timer);
      const w = im.naturalWidth || im.width; const h = im.naturalHeight || im.height;
      finish(drawSource(im, w, h));
    };
    im.onerror = () => { clearTimeout(timer); finish(null); };
    im.src = url;
  });
}

function sampleVideo(url: string): Promise<WallpaperToneInfo | null> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    let done = false;
    const finish = (r: WallpaperToneInfo | null) => {
      if (done) return; done = true;
      try { v.removeAttribute('src'); v.load(); } catch (_e) { /* ignore */ }
      resolve(r);
    };
    const timer = setTimeout(() => finish(null), 6000);
    let drawn = false;
    const draw = () => {
      if (drawn) return; drawn = true;
      const r = v.videoWidth > 0 ? drawSource(v, v.videoWidth, v.videoHeight) : null;
      clearTimeout(timer); finish(r);
    };
    v.onloadeddata = () => {
      try {
        const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
        const target = Math.min(0.6, Math.max(0.05, dur * 0.2));
        if (Math.abs(v.currentTime - target) < 0.02 && v.readyState >= 2) { draw(); return; }
        const fallback = setTimeout(draw, 1500);
        v.onseeked = () => { clearTimeout(fallback); draw(); };
        v.currentTime = target;
      } catch (_e) { draw(); }
    };
    v.onerror = () => { clearTimeout(timer); finish(null); };
    v.src = url;
  });
}

export async function detectWallpaperTone(wp: WallpaperSettings | null): Promise<WallpaperToneInfo> {
  if (!wp || !wp.url) return { tone: 'light', avg: 0.7, busy: 0.1 };
  if (wp.kind === 'web') {
    // 网页壁纸无法跨文档安全采样；默认按浅色玻璃 + 高不透明度保证可读
    return { tone: 'light', avg: 0.7, busy: 0.12 };
  }
  const r = wp.kind === 'video' ? await sampleVideo(wp.url) : await sampleImage(wp.url);
  return r || { tone: 'light', avg: 0.7, busy: 0.1 };
}
