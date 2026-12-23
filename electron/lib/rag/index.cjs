/* 手册检索索引（P2-2）：按页分块 + 词项倒排 + 轻量 BM25 打分。
 * 只做“定位原文并给出处”，不做摘要式生成；检索不到就返回 no_answer，避免编造寄存器/勘误。
 * 索引落工程 .kittybro/rag/index.json（已随 .kittybro 忽略），可随时重建。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { extractFile, detectPdfTool } = require('./extract.cjs');

const CHUNK_SIZE = 700;
const CHUNK_OVERLAP = 120;
const MAX_CHUNKS_PER_PAGE = 60;

function sha1(s) { return crypto.createHash('sha1').update(String(s)).digest('hex'); }

function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const out = [];
  for (const m of s.matchAll(/[a-z0-9_]{2,}/g)) out.push(m[0]);
  // CJK 二元组：中文手册没有空格，按二字切分
  const cjk = s.match(/[\u4e00-\u9fff]+/g) || [];
  for (const seg of cjk) {
    if (seg.length === 1) out.push(seg);
    for (let i = 0; i + 1 < seg.length; i++) out.push(seg.slice(i, i + 2));
  }
  return out;
}

function chunkPage(text, page) {
  const clean = String(text || '').replace(/[ \t]+/g, ' ').trim();
  if (!clean) return [];
  const chunks = [];
  let start = 0;
  while (start < clean.length && chunks.length < MAX_CHUNKS_PER_PAGE) {
    let end = Math.min(start + CHUNK_SIZE, clean.length);
    if (end < clean.length) {
      const nl = clean.lastIndexOf('\n', end);
      if (nl > start + CHUNK_SIZE * 0.5) end = nl;
    }
    const body = clean.slice(start, end).trim();
    if (body.length > 30) chunks.push({ p: page, t: body });
    if (end >= clean.length) break;
    start = Math.max(end - CHUNK_OVERLAP, start + 1);
  }
  return chunks;
}

function walkDocs(dir, out, depth) {
  if (depth > 4 || out.length >= 120) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }
  for (const e of entries) {
    if (out.length >= 120) return;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (/^(node_modules|\.git|build|dist|out|\.kittybro)$/i.test(e.name)) continue;
      walkDocs(abs, out, depth + 1);
    } else if (/\.(pdf|txt|md|markdown|rst|html?)$/i.test(e.name)) out.push(abs);
  }
}

function createRagIndex({ getProject }) {
  function dirs() {
    const p = getProject();
    if (!p || !p.dir) throw new Error('尚未打开工程');
    return { projectDir: p.dir, indexFile: path.join(p.dir, '.kittybro', 'rag', 'index.json') };
  }
  function load() {
    const { indexFile } = dirs();
    if (!fs.existsSync(indexFile)) return null;
    try { return JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch (_e) { return null; }
  }

  /** 建/重建索引：paths 为空时自动扫 docs/、datasheets/、.kittybro/docs/ */
  function build(opts) {
    const o = opts || {};
    const { projectDir, indexFile } = dirs();
    const roots = Array.isArray(o.paths) && o.paths.length
      ? o.paths.map((x) => path.resolve(projectDir, x))
      : ['docs', 'datasheets', 'datasheet', '手册', '.kittybro/docs'].map((d) => path.join(projectDir, d)).filter((d) => fs.existsSync(d));
    const files = [];
    for (const r of roots) {
      if (!fs.existsSync(r)) continue;
      if (fs.statSync(r).isFile()) files.push(r);
      else walkDocs(r, files, 0);
    }
    const maxFiles = Math.min(Math.max(Number(o.max_files) || 40, 1), 120);
    const picked = files.slice(0, maxFiles);
    if (!picked.length) {
      return { ok: false, status: 'blocked', error: '没有找到可索引的文档', hint: '把 PDF/txt/md 放到工程 docs/ 或 datasheets/，或传 paths；PDF 需要 pdftotext/mutool。', pdf_tool: detectPdfTool() ? detectPdfTool().bin : null, searched: roots.map((r) => path.relative(projectDir, r).replace(/\\/g, '/')) };
    }
    const docs = [];
    const chunks = [];
    const df = new Map();
    const failures = [];
    for (const file of picked) {
      const rel = path.relative(projectDir, file).replace(/\\/g, '/');
      const ex = extractFile(file);
      if (!ex.ok) { failures.push({ path: rel, error: ex.error || '抽取失败', blocked: !!ex.blocked }); continue; }
      const docChunks = [];
      for (const pg of ex.pages) for (const c of chunkPage(pg.text, pg.page)) docChunks.push(c);
      if (!docChunks.length) { failures.push({ path: rel, error: '抽取成功但没有可用文本（可能是扫描件）' }); continue; }
      const di = docs.length;
      docs.push({ id: sha1(rel).slice(0, 12), title: path.basename(file, path.extname(file)), path: rel, pages: ex.pages.length, chunks: docChunks.length, tool: ex.tool, ...(ex.warning ? { warning: ex.warning } : {}) });
      const seenTerms = new Set();
      for (const c of docChunks) {
        chunks.push({ d: di, p: c.p, t: c.t });
        for (const tk of tokenize(c.t)) seenTerms.add(tk);
      }
      for (const tk of seenTerms) df.set(tk, (df.get(tk) || 0) + 1);
    }
    if (!docs.length) {
      return { ok: false, status: 'blocked', error: '所有文档都无法索引', failures, pdf_tool: detectPdfTool() ? detectPdfTool().bin : null };
    }
    const index = { version: 1, built_at: new Date().toISOString(), docs, chunks, df: Object.fromEntries(df), n: chunks.length };
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    fs.writeFileSync(indexFile, JSON.stringify(index), 'utf8');
    return {
      ok: true, index_file: path.relative(projectDir, indexFile).replace(/\\/g, '/'),
      docs: docs.map((d) => ({ path: d.path, pages: d.pages, chunks: d.chunks, tool: d.tool, ...(d.warning ? { warning: d.warning } : {}) })),
      failures, chunks: chunks.length, terms: df.size, pdf_tool: detectPdfTool() ? detectPdfTool().bin : null,
      note: '索引只记录原文与页码，不做摘要；回答时必须引用 citation。',
    };
  }

  function search(opts) {
    const o = opts || {};
    const q = String(o.query || '').trim();
    if (!q) return { ok: false, error: '需要 query' };
    const index = load();
    if (!index) return { ok: false, status: 'blocked', error: '还没有文档索引', hint: '先 datasheet_index 建索引（docs/ 或 datasheets/ 下的 PDF/txt/md）。' };
    const topK = Math.min(Math.max(Number(o.top_k) || 5, 1), 10);
    const qTerms = Array.from(new Set(tokenize(q)));
    if (!qTerms.length) return { ok: false, error: '查询里没有可检索的词（太短或全是符号）' };
    const N = index.n || index.chunks.length || 1;
    const df = index.df || {};
    // 寄存器/型号这类标识符（含下划线或数字）是问题的主锚点：
    // 若查询里的标识符在索引里一个都找不到，就直接 no_answer，避免被“寄存器/错误”等泛化二元组带出假命中。
    const idTerms = qTerms.filter((t) => /^[a-z][a-z0-9_]{2,}$/.test(t) && /[0-9_]/.test(t));
    const missingIds = idTerms.filter((t) => !(Number(df[t]) > 0));
    if (idTerms.length && missingIds.length === idTerms.length) {
      return {
        ok: false, status: 'no_answer',
        error: `索引里没有 ${idTerms.join(', ')} 的原文`,
        missing_terms: missingIds, query: q,
        hint: '确认型号/寄存器名拼写，或补充对应手册后重建索引；不要用相似名字猜参数。',
        index_built_at: index.built_at,
      };
    }
    const idf = new Map();
    for (const t of qTerms) {
      const d = Number(df[t]) || 0;
      idf.set(t, Math.log(1 + (N - d + 0.5) / (d + 0.5)));
    }
    const scored = [];
    for (let i = 0; i < index.chunks.length; i++) {
      const c = index.chunks[i];
      if (o.doc && String(c.d) !== String(o.doc)) continue;
      const lower = c.t.toLowerCase();
      let score = 0;
      let hits = 0;
      for (const t of qTerms) {
        const tf = lower.split(t).length - 1;
        if (!tf) continue;
        hits++;
        score += (idf.get(t) || 0) * (tf / (tf + 1.2));
      }
      if (score > 0) scored.push({ i, score, hits });
    }
    scored.sort((a, b) => (b.hits - a.hits) || (b.score - a.score));
    const passages = scored.slice(0, topK).map((s) => {
      const c = index.chunks[s.i];
      const doc = index.docs[c.d] || {};
      const lower = c.t.toLowerCase();
      let at = -1;
      for (const t of qTerms) { const k = lower.indexOf(t); if (k >= 0 && (at < 0 || k < at)) at = k; }
      const from = Math.max(0, (at < 0 ? 0 : at) - 160);
      const snippet = (from > 0 ? '…' : '') + c.t.slice(from, from + 420) + (c.t.length > from + 420 ? '…' : '');
      return {
        doc: doc.path || String(c.d), title: doc.title || '', page: c.p,
        score: Number(s.score.toFixed(3)), matched_terms: s.hits,
        citation: `${doc.path || c.d} p.${c.p}`,
        snippet,
      };
    });
    const covered = passages.length ? Math.min(1, passages[0].matched_terms / qTerms.length) : 0;
    return {
      ok: passages.length > 0,
      ...(passages.length ? { passages } : { status: 'no_answer', error: '索引里没有命中该问题的原文', hint: '换更具体的型号/寄存器名，或补充对应手册后重建索引。' }),
      query: q, terms: qTerms.slice(0, 20), coverage: Number(covered.toFixed(2)),
      index_built_at: index.built_at,
      note: '片段为原文摘录（未改写）；页码来自文档分页符/PDF 页序，引用时保留 citation。',
    };
  }

  function stats() {
    const index = load();
    if (!index) return { ok: false, status: 'blocked', indexed: false };
    return { ok: true, indexed: true, built_at: index.built_at, docs: index.docs.map((d) => ({ path: d.path, pages: d.pages, chunks: d.chunks })), chunks: index.chunks.length };
  }

  return { build, search, stats, indexPath: () => dirs().indexFile };
}

module.exports = { createRagIndex, tokenize, chunkPage };
