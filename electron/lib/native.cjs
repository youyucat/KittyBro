/* Rust 原生引擎桥接（ea-engine.exe）：并行搜索 + repo-map 代码索引。
 * 找不到二进制时优雅降级，不阻塞主流程。 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

let cachedPath = null;

function engineCandidates() {
  const root = path.resolve(__dirname, '..', '..');
  const exe = process.platform === 'win32' ? 'ea-engine.exe' : 'ea-engine';
  const list = [];
  if (process.env.EA_ENGINE_PATH) list.push(process.env.EA_ENGINE_PATH);
  if (process.resourcesPath) {
    list.push(path.join(process.resourcesPath, 'native', exe));
    list.push(path.join(process.resourcesPath, exe));
    list.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'native', 'ea-engine', 'target', 'release', exe));
  }
  list.push(path.join(root, 'native', 'ea-engine', 'target', 'release', exe));
  return list;
}

function resolveEngine() {
  if (cachedPath !== null) return cachedPath;
  const found = engineCandidates().find((p) => {
    try { return !!p && fs.existsSync(p); } catch (_e) { return false; }
  });
  cachedPath = found || '';
  return cachedPath;
}

function engineInfo() {
  const bin = resolveEngine();
  return { available: !!bin, path: bin, platform: process.platform, arch: process.arch };
}

function runEngine(args, opts) {
  const bin = resolveEngine();
  if (!bin) return Promise.resolve({ ok: false, error: 'ea-engine 未找到' });
  const o = opts || {};
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile(bin, args, {
      timeout: o.timeout || 20000,
      maxBuffer: 24 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      const ms = Date.now() - t0;
      if (err) {
        resolve({ ok: false, error: String(stderr || err.message || err).trim().slice(0, 400), ms });
        return;
      }
      try {
        resolve({ ok: true, data: JSON.parse(String(stdout || '').trim()), ms });
      } catch (e) {
        resolve({ ok: false, error: '引擎输出解析失败: ' + String(e && e.message ? e.message : e).slice(0, 160), ms });
      }
    });
  });
}

/** 并行文本搜索（Rust）：结果结构与 tools.cjs search_text 兼容 */
async function searchProject(root, query, opts) {
  if (!resolveEngine()) return { ok: false, error: 'ea-engine 未找到' };
  const o = opts || {};
  const args = ['search', '--root', String(root), '--query', String(query)];
  if (o.regex) args.push('--regex');
  if (o.caseSensitive) args.push('--case-sensitive');
  if (Array.isArray(o.include) && o.include.length) args.push('--include', o.include.join(','));
  args.push('--max', String(Math.min(Math.max(Number(o.maxResults) || 30, 1), 1000)));
  args.push('--max-files', String(Math.min(Math.max(Number(o.maxFiles) || 2500, 10), 20000)));
  return runEngine(args, { timeout: 15000 });
}

/** 工程结构索引（Rust）：函数/中断回调/外设/引用热度，生成紧凑 repo map */
async function codeMap(root, opts) {
  if (!resolveEngine()) return { ok: false, error: 'ea-engine 未找到' };
  const o = opts || {};
  const args = ['code-map', '--root', String(root)];
  args.push('--max-files', String(Math.min(Math.max(Number(o.maxFiles) || 400, 10), 3000)));
  args.push('--max-functions', String(Math.min(Math.max(Number(o.maxFunctions) || 120, 10), 800)));
  const focus = Array.isArray(o.focus) ? o.focus.filter(Boolean).slice(0, 8) : [];
  if (focus.length) args.push('--focus', focus.join(','));
  return runEngine(args, { timeout: 25000 });
}

module.exports = { resolveEngine, engineInfo, runEngine, searchProject, codeMap };
