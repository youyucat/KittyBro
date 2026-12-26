/* 语义索引编排（P0-1）：编译数据库 → clangd LSP（首选）/ 正则降级（诚实标注 low）。
 * 对外只有 query / impact / activeImpl / ready 四个入口，由 tools-semantic.cjs 暴露成工具。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { findCompileDb, candidatePaths, isFileInDb, collectDefines } = require('./compiledb.cjs');
const { createClangdClient, findClangd, pathOf } = require('./lsp-client.cjs');
const fallback = require('./fallback.cjs');

function flattenSymbols(items, out) {
  for (const it of items || []) {
    if (!it) continue;
    if (Array.isArray(it.children)) {
      out.push(it);
      flattenSymbols(it.children, out);
    } else out.push(it);
  }
  return out;
}

function lineRangeToText(text, range) {
  if (!range || !range.start) return '';
  const lines = text.split(/\r?\n/);
  const s = Math.max(1, Number(range.start.line) + 1);
  const e = Math.min(lines.length, Number(range.end ? range.end.line : range.start.line) + 1);
  return lines.slice(s - 1, e).join('\n').slice(0, 4000);
}

function createSemanticIndex({ getProject, getUserDataPath }) {
  const state = {
    dir: '', db: null, dbKey: '', client: null, clientKey: '', error: '', fallbackIndex: null, fallbackKey: '',
  };

  function projectDir() {
    const p = typeof getProject === 'function' ? getProject() : getProject;
    return p && p.dir ? String(p.dir) : '';
  }

  function db(force) {
    const dir = projectDir();
    if (!dir) return { ok: false, error: '尚未打开工程', entries: [] };
    if (!force && state.db && state.dir === dir && state.dbKey) {
      // 复用 30s 内的结果，避免每条语义查询都读 JSON
      if (Date.now() - state.db.at < 30000) return state.db;
    }
    const found = findCompileDb(dir);
    const d = { ...found, at: Date.now() };
    state.dir = dir;
    state.db = d;
    state.dbKey = `${dir}|${d.hash || ''}|${d.path || ''}`;
    return d;
  }

  function ready() {
    const dir = projectDir();
    if (!dir) return false;
    // 便宜的能力查询：不解析 JSON、不遍历源码树
    try {
      if (candidatePaths(dir).some((p) => fs.existsSync(p))) return true;
    } catch (_e) { /* ignore */ }
    return !!findClangd();
  }

  function writeIndexMeta(d, backend, extra) {
    try {
      const dir = projectDir();
      if (!dir) return '';
      const key = crypto.createHash('sha1').update(`${dir}|${d && d.hash ? d.hash : 'none'}|${backend}`).digest('hex').slice(0, 12);
      // KittyBro Tauri compatibility: keep semantic cache out of the user's project tree.
      const cacheBase = typeof getUserDataPath === 'function' ? getUserDataPath() : path.join(os.tmpdir(), 'kittybro-semantic');
      const outDir = path.join(cacheBase, 'semantic-index', key);
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify({
        backend, generatedAt: new Date().toISOString(),
        compiledb: d && d.path ? d.path : '', approximate: !!(d && d.approximate),
        ...(extra || {}),
      }, null, 2), 'utf8');
      return outDir;
    } catch (_e) { return ''; }
  }

  function ensureFallback(d) {
    const dir = projectDir();
    const key = `${dir}|${d && d.hash ? d.hash : 'none'}`;
    if (state.fallbackIndex && state.fallbackKey === key) return state.fallbackIndex;
    const idx = fallback.buildIndex(dir, d);
    state.fallbackIndex = idx;
    state.fallbackKey = key;
    writeIndexMeta(d, 'regex', { files_indexed: idx.files.length });
    return idx;
  }

  function lspErrorHint(e) {
    const msg = String(e && e.message ? e.message : e);
    return `clangd 不可用或请求失败（${msg}）：已降级为正则索引，confidence=low。`;
  }

  async function ensureClient(d) {
    if (!d || !d.ok || d.approximate) return null;
    const found = findClangd();
    if (!found) return null;
    const key = `${projectDir()}|${d.path}|${d.hash}`;
    if (state.client && state.clientKey === key) return state.client;
    try { if (state.client) state.client.stop(); } catch (_e) { /* ignore */ }
    const c = createClangdClient({ rootDir: projectDir(), compileDbDir: d.dir || projectDir() });
    await c.start();
    state.client = c;
    state.clientKey = key;
    return c;
  }

  function symbolLocation(sym) {
    const loc = sym && (sym.location || (Array.isArray(sym.locations) ? sym.locations[0] : null));
    if (!loc || !loc.uri) return null;
    return { uri: loc.uri, range: loc.range || { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, file: pathOf(loc.uri) };
  }

  async function clangdQuery(c, d, args) {
    const symbol = String(args.symbol || '').trim();
    const wantFile = String(args.file || '').trim().replace(/\\/g, '/');
    const include = new Set(Array.isArray(args.include) && args.include.length ? args.include
      : ['definition', 'signature', 'callers', 'callees', 'refs', 'macros', 'active_impl', 'indirect_calls']);
    const maxItems = Math.min(Math.max(Number(args.max_items) || 20, 1), 100);
    const depth = Math.min(Math.max(Number(args.depth) || 1, 1), 3);

    let syms = await c.workspaceSymbol(symbol);
    syms = syms.filter((s) => s && s.name && (s.name === symbol || s.name.toLowerCase() === symbol.toLowerCase()));
    if (!syms.length) syms = await c.workspaceSymbol(symbol);
    if (!syms.length) return null;
    let picked = syms[0];
    if (wantFile) {
      const hit = syms.find((s) => {
        const l = symbolLocation(s);
        return l && (l.file.replace(/\\/g, '/').endsWith('/' + wantFile) || l.file.replace(/\\/g, '/') === wantFile);
      });
      if (hit) picked = hit;
    }
    const loc = symbolLocation(picked);
    if (!loc || !loc.file) return null;
    await c.openFile(loc.file);
    const pos = loc.range.start;

    const result = {
      ok: true, found: true, symbol, kind: String(picked.kind || '').toLowerCase(),
      file: path.relative(projectDir(), loc.file).replace(/\\/g, '/') || loc.file,
    };

    if (include.has('definition') || include.has('signature')) {
      let defLoc = loc;
      try {
        const defs = await c.definition(loc.uri, pos);
        const arr = Array.isArray(defs) ? defs : (defs && defs.uri ? [defs] : []);
        if (arr.length) defLoc = { uri: arr[0].uri, range: arr[0].range || loc.range, file: pathOf(arr[0].uri) };
      } catch (_e) { /* keep workspace symbol location */ }
      let body = '';
      let fullRange = defLoc.range;
      try {
        const text = fs.readFileSync(defLoc.file, 'utf8');
        const symbols = flattenSymbols(await c.documentSymbol(defLoc.uri), []);
        const enclosing = symbols.find((s) => s.range && s.range.start && s.range.end
          && (s.range.start.line < defLoc.range.start.line || (s.range.start.line === defLoc.range.start.line && s.range.start.character <= defLoc.range.start.character))
          && s.range.end.line >= defLoc.range.start.line);
        if (enclosing) fullRange = enclosing.range;
        body = lineRangeToText(text, fullRange);
      } catch (_e) { /* body optional */ }
      let hoverText = '';
      try {
        const h = await c.hover(defLoc.uri, defLoc.range.start);
        const v = h && h.contents;
        hoverText = typeof v === 'string' ? v : (v && (v.value || (Array.isArray(v) ? v.map((x) => x.value || x).join('\n') : ''))) || '';
      } catch (_e) { /* ignore */ }
      result.definition = {
        file: path.relative(projectDir(), defLoc.file).replace(/\\/g, '/') || defLoc.file,
        range: [Number(fullRange.start.line) + 1, Number(fullRange.end.line) + 1],
        signature: String(hoverText || picked.containerName || symbol).replace(/```[a-z]*/gi, '').trim().slice(0, 600),
        body,
        ifdef_active: true,
      };
    }

    if (include.has('active_impl')) {
      const rel = result.file;
      const inBuild = isFileInDb(d.entries, path.resolve(projectDir(), rel), projectDir());
      const sameName = syms.filter((s) => s !== picked).map((s) => {
        const l = symbolLocation(s);
        return l ? path.relative(projectDir(), l.file).replace(/\\/g, '/') : '';
      }).filter(Boolean);
      result.active_impl = {
        selected: rel,
        excluded: sameName.filter((f) => !isFileInDb(d.entries, path.resolve(projectDir(), f), projectDir())),
        in_build: inBuild,
        reason: inBuild ? 'in-compile-commands' : 'not-in-compile-commands',
      };
    }

    let chItem = null;
    if (include.has('callers') || include.has('callees') || include.has('indirect_calls')) {
      try {
        const items = await c.prepareCallHierarchy(loc.uri, pos);
        chItem = Array.isArray(items) && items.length ? items[0] : null;
      } catch (_e) { chItem = null; }
    }
    if (include.has('callers') && chItem) {
      try {
        const collected = [];
        let frontier = await c.incomingCalls(chItem);
        for (let level = 1; level <= depth && Array.isArray(frontier) && frontier.length && collected.length < maxItems; level++) {
          const next = [];
          for (const x of frontier) {
            const from = x.from || {};
            const uri = from.uri || '';
            collected.push({
              symbol: from.name || '', file: uri ? path.relative(projectDir(), pathOf(uri)).replace(/\\/g, '/') : '',
              line: from.selectionRange ? Number(from.selectionRange.start.line) + 1 : (from.range ? Number(from.range.start.line) + 1 : 0),
              via: 'direct', depth: level, snippet: '',
            });
            if (collected.length >= maxItems) break;
            if (level < depth && uri && from.selectionRange) {
              try {
                const items = await c.prepareCallHierarchy(uri, from.selectionRange.start);
                if (Array.isArray(items) && items.length) next.push(...(await c.incomingCalls(items[0]) || []));
              } catch (_e) { /* ignore this branch */ }
            }
          }
          frontier = next;
        }
        result.callers = collected;
      } catch (_e) { /* ignore */ }
    }
    if (include.has('callees') && chItem) {
      try {
        const calls = await c.outgoingCalls(chItem);
        result.callees = (Array.isArray(calls) ? calls : []).slice(0, maxItems).map((x) => {
          const to = x.to || {};
          return { symbol: to.name || '', line: to.selectionRange ? Number(to.selectionRange.start.line) + 1 : 0 };
        });
      } catch (_e) { /* ignore */ }
    }
    if (include.has('refs')) {
      try {
        const refs = await c.references(loc.uri, pos, true);
        result.refs = (Array.isArray(refs) ? refs : []).slice(0, maxItems).map((r) => ({
          file: path.relative(projectDir(), pathOf(r.uri)).replace(/\\/g, '/'),
          line: Number(r.range.start.line) + 1,
          snippet: '',
        }));
      } catch (_e) { /* ignore */ }
    }
    if (include.has('macros')) {
      const defs = collectDefines(d.entries.flatMap((e) => e.arguments || []));
      result.macros = Object.entries(defs).slice(0, maxItems).map(([name, value]) => ({ name, value, source: 'compile-command -D' }));
    }
    result.confidence = 'high';
    result.index = {
      backend: 'clangd', compiledb: d.path, compiledb_age_s: d.age_s,
      approximate: false, clangd: c.info().version,
    };
    return result;
  }

  function withDb(promise) {
    // 统一兜底：任何异常都降级，不允许把降级结果标成 high
    return promise.catch((e) => ({ __error: String(e && e.message ? e.message : e) }));
  }

  async function query(args) {
    const dir = projectDir();
    if (!dir) return { ok: false, error: '尚未打开工程' };
    const d = db();
    if (!d.ok) {
      const idx = ensureFallback(d);
      const r = fallback.query(idx, d, args);
      return {
        ...r,
        hint: d.hint || r.hint,
        generation: d.generation || [],
        index: { ...(r.index || {}), compiledb: '', system: d.system || '' },
      };
    }
    let client = null;
    try { client = await ensureClient(d); } catch (e) { state.error = String(e && e.message ? e.message : e); client = null; }
    if (client) {
      try {
        const r = await withDb(clangdQuery(client, d, args));
        if (r && !r.__error && r.found) return r;
        if (r && !r.__error && !r.found) {
          // clangd 明确查不到：再给一次降级索引机会（宏/生成代码 clangd 也可能看不到）
          const idx = ensureFallback(d);
          const fb = fallback.query(idx, d, args);
          if (fb.found) return { ...fb, note: fb.note + '（clangd 未命中，此结论来自降级索引）' };
          return { ...(r || fb), confidence: 'high', index: { backend: 'clangd', compiledb: d.path, compiledb_age_s: d.age_s } };
        }
        state.error = (r && r.__error) || 'clangd 查询无结果';
      } catch (e) { state.error = String(e && e.message ? e.message : e); }
    }
    const idx = ensureFallback(d);
    const fb = fallback.query(idx, d, args);
    return { ...fb, note: `${state.error ? lspErrorHint(state.error) + ' ' : ''}${fb.note || ''}`, index: { ...(fb.index || {}), lsp_error: state.error || '' } };
  }

  async function impact(args) {
    const dir = projectDir();
    if (!dir) return { ok: false, error: '尚未打开工程' };
    const d = db();
    if (!d.ok) {
      const idx = ensureFallback(d);
      const r = fallback.impact(idx, d, args);
      return { ...r, hint: d.hint || r.hint, generation: d.generation || [] };
    }
    const q = await query({ symbol: args.symbol, file: args.file, include: ['definition', 'callers', 'callees', 'refs', 'indirect_calls'], max_items: 100 });
    if (!q.found) return { ok: true, found: false, symbol: args.symbol, target: args.target || 'func', confidence: q.confidence || 'low', note: q.note, index: q.index };
    const callers = q.callers || [];
    const files = Array.from(new Set([q.file, ...callers.map((c) => c.file), ...(q.refs || []).map((r) => r.file)].filter(Boolean)));
    const risk = [];
    const isr = callers.filter((c) => /_IRQHandler$|_Handler$|Handler$/.test(String(c.symbol || '')));
    if (isr.length) risk.push(`ISR 上下文调用：${isr.map((c) => c.symbol).join('、')}（注意阻塞/可重入）`);
    if ((q.refs || []).length > (q.callers || []).length) risk.push('存在非调用引用（函数指针/回调注册/取地址）：改签名可能编译通过但运行期跳错');
    if (q.confidence === 'low') risk.push('降级索引：影响面可能不完整，建议先用 compile_commands.json + clangd 复核');
    return {
      ok: true, found: true, symbol: args.symbol, target: args.target || 'func',
      direct_callers: callers.filter((c) => c.via === 'direct').slice(0, 50),
      indirect_paths: callers.filter((c) => c.via !== 'direct').slice(0, 50),
      files: files.slice(0, 50),
      tests_or_asserts_affected: [],
      risk_notes: risk,
      confidence: q.confidence,
      note: q.note,
      index: q.index,
    };
  }

  async function activeImpl(args) {
    const dir = projectDir();
    if (!dir) return { ok: false, error: '尚未打开工程' };
    const file = String(args.file || '').trim().replace(/\\/g, '/');
    if (!file) return { ok: false, error: '需要 file' };
    const d = db();
    const idx = ensureFallback(d);
    return fallback.activeImpl(idx, d, { file });
  }

  function dispose() {
    try { if (state.client) state.client.stop(); } catch (_e) { /* ignore */ }
    state.client = null;
    state.clientKey = '';
  }

  return { query, impact, activeImpl, ready, dispose, findCompileDb: () => db(true) };
}

module.exports = { createSemanticIndex };
