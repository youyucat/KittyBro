/* 插件系统（万物皆插件）+ DSH（DeepSeek Harness / Cordis）插件兼容适配层。
 * 原生插件：userData/plugins/<id>/kittybro-plugin.json（或 plugin.json）
 *   { id, name, version, description, contributions: { skills:["skills"], commands:["commands"], mcpServers:{...}, hooks:[...], wallpaper:"assets/bg.png" } }
 * DSH 插件：package.json 含 "dsh" 字段（Cordis bundle + dsh-client slots）。因依赖 @deepseek-ai/cordis 与 DSH Web 运行时，无法原样执行；
 *   这里做“部分适配”：识别壁纸/皮肤/主题类插件并提取其图片/视频静态资源供直接应用，其余标记为需要 DSH 运行时。
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const IMG = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;
const VID = /\.(mp4|webm|mov|m4v)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', '.pnpm-store', 'dist', 'build', 'coverage', '.cache']);

function safeResolve(base, rel) {
  const abs = path.resolve(base, String(rel || ''));
  const norm = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  if (norm(abs) !== norm(path.resolve(base)) && !norm(abs).startsWith(norm(path.resolve(base)) + path.sep)) return '';
  return abs;
}

function createPluginManager({ getUserDataPath, projectDirGetter }) {
  const rootDir = () => path.join(getUserDataPath(), 'plugins');
  const stateFile = () => path.join(getUserDataPath(), 'plugins-state.json');
  function readState() {
    try { const r = JSON.parse(fs.readFileSync(stateFile(), 'utf8')); return { disabled: Array.isArray(r.disabled) ? r.disabled : [] }; } catch (_e) { return { disabled: [] }; }
  }
  function writeState(s) { try { fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s, null, 2), 'utf8'); } catch (_e) { /* ignore */ } }
  function isEnabled(id) { return !readState().disabled.includes(String(id)); }

  function scanAssets(dir, maxDepth, out, depth) {
    const d = depth === undefined ? 0 : depth;
    if (d > (maxDepth || 2) || out.length >= 18) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }
    for (const ent of ents) {
      if (out.length >= 18) break;
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) scanAssets(abs, maxDepth, out, d + 1);
      else if (IMG.test(ent.name) || VID.test(ent.name)) {
        out.push({ name: ent.name, path: abs, kind: VID.test(ent.name) ? 'video' : 'image', url: pathToFileURL(abs).href, size: (() => { try { return fs.statSync(abs).size; } catch (_e) { return 0; } })() });
      }
    }
  }

  function inspectPluginDir(dir) {
    let id = path.basename(dir);
    let pkg = null;
    try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch (_e) { pkg = null; }
    let manifest = null;
    for (const f of ['kittybro-plugin.json', 'plugin.json']) {
      try { const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); if (m && typeof m === 'object') { manifest = m; break; } } catch (_e) { /* ignore */ }
    }
    const isDsh = !!(pkg && pkg.dsh);
    if (!manifest && !isDsh) return null;
    if (manifest) {
      id = String(manifest.id || manifest.name || id).replace(/[^A-Za-z0-9._-]/g, '-');
      const contrib = manifest.contributions && typeof manifest.contributions === 'object' ? manifest.contributions : {};
      const skillsDir = contrib.skills ? safeResolve(dir, Array.isArray(contrib.skills) ? contrib.skills[0] : contrib.skills) : '';
      const commandsDir = contrib.commands ? safeResolve(dir, Array.isArray(contrib.commands) ? contrib.commands[0] : contrib.commands) : '';
      const wallpaperPath = contrib.wallpaper ? safeResolve(dir, typeof contrib.wallpaper === 'string' ? contrib.wallpaper : (contrib.wallpaper.image || contrib.wallpaper.path || '')) : '';
      const assets = [];
      if (wallpaperPath && fs.existsSync(wallpaperPath)) assets.push({ name: path.basename(wallpaperPath), path: wallpaperPath, kind: VID.test(wallpaperPath) ? 'video' : 'image', url: pathToFileURL(wallpaperPath).href });
      if (contrib.mcp && typeof contrib.mcp === 'object') { /* mcp servers object supported */ }
      return {
        id, name: String(manifest.name || pkg && pkg.name || id), version: String(manifest.version || pkg && pkg.version || '1.0.0'),
        description: String(manifest.description || (pkg && pkg.description) || ''), surface: 'kittybro', dshCompat: 'native',
        enabled: isEnabled(id), dir,
        contributions: {
          skills: skillsDir && fs.existsSync(skillsDir) ? path.relative(dir, skillsDir) : '',
          commands: commandsDir && fs.existsSync(commandsDir) ? path.relative(dir, commandsDir) : '',
          mcpServers: (contrib.mcpServers && typeof contrib.mcpServers === 'object') ? contrib.mcpServers : ((contrib.mcp && contrib.mcp.servers && typeof contrib.mcp.servers === 'object') ? contrib.mcp.servers : {}),
          hooks: Array.isArray(contrib.hooks) ? contrib.hooks : [],
          wallpaper: wallpaperPath && fs.existsSync(wallpaperPath) ? path.relative(dir, wallpaperPath) : '',
        },
        assets,
        note: 'KittyBro 原生插件：可贡献技能/命令/MCP 工具/Hooks/壁纸资源。',
      };
    }
    // DSH 插件部分适配
    const keywords = Array.isArray(pkg.keywords) ? pkg.keywords.join(' ') : '';
    const desc = String(pkg.description || '');
    const nameText = `${pkg.name || ''} ${desc} ${keywords}`.toLowerCase();
    const isWallpaper = /wallpaper|background|skin|theme|壁纸|皮肤|主题/.test(nameText);
    const assets = [];
    if (isWallpaper) scanAssets(dir, 2, assets);
    // 只保留壁纸位图/视频，避免把图标/logo 也当壁纸（优先 preview/assets 路径）
    const wallpaperAssets = isWallpaper ? assets.filter((a) => a.kind === 'video' || /preview|wallpaper|bg|background|assets/i.test(a.path)).slice(0, 12) : [];
    const dshId = String(pkg.name || id).replace(/^@/, '').replace(/[^A-Za-z0-9._-]/g, '-');
    return {
      id: dshId, name: String(pkg.name || id), version: String(pkg.version || ''),
      description: desc, surface: 'dsh', dshCompat: isWallpaper && wallpaperAssets.length ? 'partial-wallpaper' : 'runtime-required',
      enabled: isEnabled(dshId), dir,
      contributions: { skills: '', commands: '', mcpServers: {}, hooks: [], wallpaper: '' },
      assets: wallpaperAssets,
      dsh: { inject: pkg.dsh.client && pkg.dsh.client.inject || [], engines: pkg.engines && pkg.engines.dsh || '' },
      note: isWallpaper && wallpaperAssets.length
        ? `DSH 壁纸/皮肤插件：原始代码依赖 DSH Cordis/UI Slots，不能在 KittyBro 原样运行；已提取 ${wallpaperAssets.length} 个可复用壁纸资源，可直接应用。KittyBro 也内置了等效的本地/Wallpaper Engine 壁纸功能。`
        : '检测到 DSH（DeepSeek Harness）插件：它依赖 @deepseek-ai/cordis 与 DSH Web UI Slots/Runtime，无法直接加载；可将技能/命令/壁纸/MCP 资源按 KittyBro 插件格式（kittybro-plugin.json）封装，或使用原生壁纸/MCP/Hooks 替代。',
    };
  }

  function listPlugins() {
    const out = [];
    let ents = [];
    try { ents = fs.readdirSync(rootDir(), { withFileTypes: true }); } catch (_e) { return out; }
    for (const ent of ents) {
      if (!ent.isDirectory()) continue;
      const info = inspectPluginDir(path.join(rootDir(), ent.name));
      if (info) out.push(info);
    }
    return out;
  }

  function enabledNative() { return listPlugins().filter((p) => p.enabled && p.surface === 'kittybro'); }

  function skillDirs() {
    return enabledNative().map((p) => p.contributions.skills ? safeResolve(p.dir, p.contributions.skills) : '').filter((d) => d && fs.existsSync(d));
  }
  function commandDirs() {
    return enabledNative().map((p) => p.contributions.commands ? safeResolve(p.dir, p.contributions.commands) : '').filter((d) => d && fs.existsSync(d));
  }
  function extraMcpServers() {
    const out = {};
    for (const p of enabledNative()) {
      const servers = p.contributions.mcpServers || {};
      for (const [name, cfg] of Object.entries(servers)) {
        if (!cfg || typeof cfg !== 'object') continue;
        const resolved = { ...cfg };
        if (resolved.cwd) resolved.cwd = safeResolve(p.dir, resolved.cwd) || p.dir;
        if (Array.isArray(resolved.args)) resolved.args = resolved.args.map((a) => {
          if (typeof a !== 'string') return a;
          return (a.startsWith('./') || a.startsWith('../')) ? (safeResolve(p.dir, a) || a) : a;
        });
        out[name] = resolved;
      }
    }
    return out;
  }
  function extraHooks() {
    const out = [];
    for (const p of enabledNative()) {
      for (const h of (p.contributions.hooks || [])) {
        if (!h || typeof h !== 'object' || !h.command) continue;
        out.push({ ...h, event: h.event || 'post_tool', matcher: h.matcher || '.*', cwd: p.dir });
      }
    }
    return out;
  }
  function wallpaperAssets() {
    const out = [];
    for (const p of listPlugins()) {
      if (!p.enabled) continue;
      for (const a of (p.assets || [])) out.push({ ...a, pluginId: p.id, pluginName: p.name });
    }
    return out;
  }

  function toggle(id, enabled) {
    const s = readState();
    const pid = String(id || '');
    if (enabled) s.disabled = s.disabled.filter((x) => x !== pid);
    else if (!s.disabled.includes(pid)) s.disabled.push(pid);
    writeState(s);
    return { ok: true, plugins: listPlugins() };
  }

  function installFromFolder(srcDir, opts) {
    const src = path.resolve(String(srcDir || ''));
    if (!src || !fs.existsSync(src) || !fs.statSync(src).isDirectory()) return { ok: false, error: '插件文件夹不存在' };
    const info = inspectPluginDir(src);
    if (!info) return { ok: false, error: '未识别为插件：需要 kittybro-plugin.json / plugin.json，或含 dsh 字段的 package.json（DSH 插件）' };
    const targetName = info.id || path.basename(src);
    const target = path.join(rootDir(), targetName);
    if (fs.existsSync(target)) return { ok: false, error: `插件 ${targetName} 已安装；请先删除旧版本` };
    try {
      fs.mkdirSync(rootDir(), { recursive: true });
      fs.cpSync(src, target, { recursive: true, force: true, filter: (p) => { const base = path.basename(p); return base !== 'node_modules' && base !== '.git'; } });
    } catch (e) { return { ok: false, error: '复制插件失败：' + String(e && e.message ? e.message : e) }; }
    return { ok: true, id: targetName, plugin: inspectPluginDir(target), note: info.surface === 'dsh' ? '已导入 DSH 插件（按兼容层解析，见说明）' : '已安装 KittyBro 原生插件' };
  }

  function remove(id) {
    const pid = String(id || '').replace(/[^A-Za-z0-9._-]/g, '');
    if (!pid) return { ok: false, error: '缺少插件 id' };
    const target = path.join(rootDir(), pid);
    if (!fs.existsSync(target)) return { ok: false, error: '插件不存在' };
    try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
    const s = readState(); s.disabled = s.disabled.filter((x) => x !== pid); writeState(s);
    return { ok: true, plugins: listPlugins() };
  }

  return { rootDir, listPlugins, skillDirs, commandDirs, extraMcpServers, extraHooks, wallpaperAssets, toggle, installFromFolder, remove, inspectPluginDir };
}

module.exports = { createPluginManager };
