/* 自定义壁纸 + 本机 Wallpaper Engine 库适配（参考 dsh-wallpaper/dsh-custom-wallpaper 的本地壁纸与 WE 集成思路）。
 * 支持：本地图片 / 本地视频 / Wallpaper Engine 项目（video/image 直接渲染；scene/web 使用 preview 静态回退）。
 * 设置保存在 userData/wallpaper.json，仅主进程读取本地路径，不发送给模型、不消耗 token。 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;
const HTML_EXT = /\.html?$/i;

function clamp(n, lo, hi, d) { const v = Number(n); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; }
function extKind(file) { return VIDEO_EXT.test(file) ? 'video' : (IMAGE_EXT.test(file) ? 'image' : (HTML_EXT.test(file) ? 'web' : '')); }
function toUrl(p) { try { return p && fs.existsSync(p) ? pathToFileURL(p).href : ''; } catch (_e) { return ''; } }

function createWallpaperManager({ getUserDataPath }) {
  const settingsPath = () => path.join(getUserDataPath(), 'wallpaper.json');
  const DEFAULTS = { enabled: false, kind: 'image', path: '', name: '', opacity: 0.6, blur: 0, dim: 0.12, surface: 0.62, fit: 'cover', source: 'file', limited: false, sourceType: '', autoContrast: true };

  function read() {
    try {
      const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
      const merged = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
      // 兼容旧版设置：WE 的 preview.* 属于静态/动态预览，不是真实场景渲染
      if (merged.source === 'wallpaper-engine' && /^preview\.(jpe?g|png|webp|gif)$/i.test(path.basename(merged.path || '')) && raw && raw.limited === undefined) {
        merged.limited = true;
        if (!/\.gif$/i.test(merged.path || '') && merged.fit === 'cover') merged.fit = 'smart';
        try { const dir = path.dirname(merged.path); const pj = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')); merged.sourceType = String(pj.type || ''); } catch (_e) { /* ignore */ }
      }
      return merged;
    } catch (_e) { return { ...DEFAULTS }; }
  }
  function write(s) {
    try { fs.mkdirSync(path.dirname(settingsPath()), { recursive: true }); fs.writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf8'); } catch (_e) { /* ignore */ }
  }
  function view(s) {
    const st = s || read();
    const exists = !!st.path && fs.existsSync(st.path);
    const ext = path.extname(st.path || '').toLowerCase();
    const kind = HTML_EXT.test(ext) || st.kind === 'web' ? 'web' : (VIDEO_EXT.test(ext) ? 'video' : (IMAGE_EXT.test(ext) ? 'image' : (st.kind === 'video' ? 'video' : 'image')));
    return {
      enabled: !!(st.enabled && exists),
      configured: !!st.path,
      exists,
      kind,
      name: st.name || (st.path ? path.basename(st.path) : ''),
      path: st.path || '',
      url: exists ? toUrl(st.path) : '',
      opacity: clamp(st.opacity, 0.05, 1, 0.6),
      blur: clamp(st.blur, 0, 30, 0),
      dim: clamp(st.dim, 0, 0.85, 0.12),
      surface: clamp(st.surface, 0.25, 0.95, 0.62),
      fit: ['cover', 'contain', 'fill', 'smart'].includes(st.fit) ? st.fit : 'cover',
      source: st.source || 'file',
      limited: !!st.limited,
      sourceType: st.sourceType || '',
      autoContrast: st.autoContrast !== false,
      updatedAt: st.updatedAt || 0,
    };
  }
  function get() { return view(); }
  function set(patch) {
    const cur = read();
    const p = patch || {};
    const next = { ...cur };
    if (typeof p.enabled === 'boolean') next.enabled = p.enabled;
    if (typeof p.path === 'string') {
      const abs = path.resolve(p.path);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return { ok: false, error: '壁纸文件不存在或不是文件：' + p.path };
      const k = extKind(abs);
      if (!k) return { ok: false, error: '不支持的壁纸文件类型（支持 png/jpg/gif/webp/svg/bmp、mp4/webm/mov 与 html 网页壁纸）' };
      next.path = abs;
      next.kind = k;
      next.name = String(p.name || path.basename(abs)).slice(0, 120);
      next.enabled = p.enabled !== false;
      next.source = String(p.source || 'file');
      next.limited = !!p.limited;
      next.sourceType = String(p.sourceType || '');
    }
    if (p.opacity !== undefined) next.opacity = clamp(p.opacity, 0.05, 1, cur.opacity);
    if (p.blur !== undefined) next.blur = clamp(p.blur, 0, 30, cur.blur);
    if (p.dim !== undefined) next.dim = clamp(p.dim, 0, 0.85, cur.dim);
    if (p.surface !== undefined) next.surface = clamp(p.surface, 0.25, 0.95, cur.surface);
    if (p.fit !== undefined && ['cover', 'contain', 'fill', 'smart'].includes(p.fit)) next.fit = p.fit;
    if (p.limited !== undefined) next.limited = !!p.limited;
    if (p.sourceType !== undefined) next.sourceType = String(p.sourceType || '');
    if (p.autoContrast !== undefined) next.autoContrast = !!p.autoContrast;
    next.updatedAt = Date.now();
    write(next);
    return { ok: true, wallpaper: view(next), settings: next };
  }
  function clear() {
    const next = { ...DEFAULTS };
    write(next);
    return { ok: true, wallpaper: view(next) };
  }

  function steamRoots() {
    const roots = new Set();
    const add = (p) => { try { if (p && fs.existsSync(p)) roots.add(path.resolve(p)); } catch (_e) { /* ignore */ } };
    const common = [
      'C:/Program Files (x86)/Steam', 'C:/Program Files/Steam', 'D:/Steam', 'D:/SteamLibrary', 'E:/Steam', 'E:/SteamLibrary',
      'C:/Steam', 'C:/SteamLibrary',
    ];
    try {
      const r = spawnSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', timeout: 2000, windowsHide: true });
      const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(r.stdout || '');
      if (m && m[1]) common.push(m[1].trim().replace(/\\/g, '/'));
    } catch (_e) { /* ignore */ }
    for (const base of common) add(base);
    const libs = new Set();
    for (const base of Array.from(roots)) {
      libs.add(base);
      try {
        const vdf = path.join(base, 'steamapps', 'libraryfolders.vdf');
        if (!fs.existsSync(vdf)) continue;
        const text = fs.readFileSync(vdf, 'utf8');
        const re = /"path"\s+"([^"]+)"/gi;
        let m;
        while ((m = re.exec(text))) { const p = m[1].replace(/\\\\/g, '\\').replace(/\\/g, '/'); add(p); libs.add(path.resolve(p)); }
      } catch (_e) { /* ignore */ }
    }
    return Array.from(libs);
  }

  function projectToEntry(projectDir, source) {
    const pj = path.join(projectDir, 'project.json');
    if (!fs.existsSync(pj)) return null;
    try {
      const data = JSON.parse(fs.readFileSync(pj, 'utf8'));
      const title = String(data.title || path.basename(projectDir)).slice(0, 80);
      const type = String(data.type || '').toLowerCase();
      const fileRel = String(data.file || '').trim();
      const fileAbs = fileRel ? path.resolve(projectDir, fileRel) : '';
      let renderPath = '';
      let renderKind = '';
      let limited = false;
      let animatedGif = false;
      if (fileAbs && fs.existsSync(fileAbs) && fs.statSync(fileAbs).isFile()) {
        const k = extKind(fileAbs);
        if (k === 'video' || k === 'image' || k === 'web') { renderPath = fileAbs; renderKind = k; }
      }
      // 预览图：优先作者提供的动态 GIF，其次静态图
      let preview = '';
      const cands = ['preview.gif', data.preview, 'preview.webp', 'preview.png', 'preview.jpg', 'preview.jpeg'];
      for (const cand of cands) {
        if (!cand) continue;
        const abs = path.resolve(projectDir, String(cand));
        if (fs.existsSync(abs) && IMAGE_EXT.test(abs)) {
          if (!preview) preview = abs;
          if (/\.gif$/i.test(abs)) { preview = abs; break; }
        }
      }
      if (!renderPath && preview) { renderPath = preview; renderKind = 'image'; limited = true; animatedGif = /\.gif$/i.test(preview); }
      if (!renderPath) {
        try {
          for (const name of fs.readdirSync(projectDir)) {
            const abs = path.join(projectDir, name);
            if (!fs.statSync(abs).isFile()) continue;
            const k = extKind(abs);
            if (k) { renderPath = abs; renderKind = k; break; }
          }
        } catch (_e) { /* ignore */ }
      }
      if (!renderPath) return null;
      const id = path.basename(projectDir);
      const playable = renderKind === 'video' || renderKind === 'web' || (renderKind === 'image' && !limited);
      let note = '';
      if (renderKind === 'web') note = '网页壁纸：使用内置浏览器直接渲染（禁用鼠标交互）';
      else if (limited && animatedGif) note = '场景/网页类壁纸：显示作者提供的动态预览 GIF（无法运行 WE 场景脚本，非完整场景渲染）';
      else if (limited) note = `类型 ${type || 'unknown'}（场景/网页壁纸）：仅能显示静态预览图，无法播放 WE 场景动画`;
      return {
        id, title, type: type || renderKind, source,
        projectDir, renderPath, renderKind, previewPath: preview || (renderKind === 'image' ? renderPath : ''),
        url: toUrl(renderPath), previewUrl: toUrl(preview || (renderKind === 'image' ? renderPath : '')),
        limited, animatedGif, playable,
        note,
      };
    } catch (_e) { return null; }
  }

  function scanDir(baseDir, source, out, seen, depth) {
    const d = Math.max(0, depth === undefined ? 3 : depth);
    if (!baseDir || !fs.existsSync(baseDir)) return;
    const projectDir = path.join(baseDir);
    if (fs.existsSync(path.join(projectDir, 'project.json'))) {
      const real = path.resolve(projectDir);
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (!seen.has(key)) { seen.add(key); const e = projectToEntry(real, source); if (e) out.push(e); }
      return;
    }
    if (d <= 0) return;
    let ents = [];
    try { ents = fs.readdirSync(baseDir, { withFileTypes: true }); } catch (_e) { return; }
    for (const ent of ents) {
      if (!ent.isDirectory()) continue;
      scanDir(path.join(baseDir, ent.name), source, out, seen, d - 1);
    }
  }

  function scanWallpaperEngine(extraDirs) {
    const out = [];
    const seen = new Set();
    const roots = steamRoots();
    const searched = [];
    for (const root of roots) {
      const ws = path.join(root, 'steamapps', 'workshop', 'content', '431960');
      if (fs.existsSync(ws)) { searched.push(ws); scanDir(ws, 'workshop', out, seen, 1); }
      for (const sub of ['defaultprojects', 'myprojects']) {
        const dir = path.join(root, 'steamapps', 'common', 'wallpaper_engine', 'projects', sub);
        if (fs.existsSync(dir)) { searched.push(dir); scanDir(dir, sub, out, seen, 1); }
      }
    }
    for (const d of (Array.isArray(extraDirs) ? extraDirs : (extraDirs ? [extraDirs] : []))) {
      if (!d) continue;
      searched.push(d);
      scanDir(d, 'custom', out, seen, 3);
    }
    const rank = (x) => (x.playable ? 0 : x.animatedGif ? 1 : 2);
    out.sort((a, b) => (rank(a) - rank(b)) || String(a.title).localeCompare(String(b.title)));
    const playableCount = out.filter((x) => x.playable).length;
    const animatedCount = out.filter((x) => x.animatedGif).length;
    const previewOnly = out.filter((x) => x.limited && !x.animatedGif).length;
    return {
      ok: true, items: out.slice(0, 180), total: out.length, searched,
      playable: playableCount, animated: animatedCount, previewOnly,
      note: out.length
        ? `共发现 ${out.length} 个壁纸：可播放 ${playableCount}（视频/网页/图片）、动态 GIF 预览 ${animatedCount}、仅静态预览 ${previewOnly}（scene 场景脚本无法在 KittyBro 运行）。已按可播放优先排序。`
        : '未在本机 Steam/Wallpaper Engine 目录发现壁纸。可点「选择 WE 项目文件夹」手动指定 Wallpaper Engine 的 workshop/content/431960 或 myprojects 目录。',
    };
  }

  return { get, set, clear, scanWallpaperEngine, file: settingsPath };
}

module.exports = { createWallpaperManager };
