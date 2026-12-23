/* 芯片勘误知识库（P2-2）：结构化条目 + 强制出处（文档+页码 或 URL）。
 * 存工程 .kittybro/errata.json；没有出处的条目不参与“结论”，只以 low_confidence 提示。
 * 只做“按芯片/模块/关键词检索并给出处”，不做自由生成。 */
const fs = require('fs');
const path = require('path');

const SEVERITIES = new Set(['high', 'medium', 'low', 'info']);

function errataFile(projectDir) { return path.join(projectDir, '.kittybro', 'errata.json'); }

function readDb(projectDir) {
  const file = errataFile(projectDir);
  if (!fs.existsSync(file)) return { ok: true, file, entries: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = Array.isArray(raw) ? raw : (Array.isArray(raw && raw.entries) ? raw.entries : []);
    return { ok: true, file, entries };
  } catch (e) {
    return { ok: false, file, error: `errata.json 解析失败：${String(e && e.message ? e.message : e)}`, entries: [] };
  }
}

function hasSource(e) {
  const s = e && e.source;
  if (!s) return false;
  if (s.url) return true;
  return !!(s.doc && Number(s.page) > 0);
}

function sourceText(e) {
  const s = (e && e.source) || {};
  if (s.doc && Number(s.page) > 0) return `${s.doc} p.${s.page}`;
  if (s.url) return s.url;
  return '';
}

function validateEntry(e) {
  const errs = [];
  if (!e || typeof e !== 'object') return ['条目必须是对象'];
  if (!e.id) errs.push('缺少 id');
  if (!e.title) errs.push('缺少 title');
  if (!e.symptom && !e.workaround) errs.push('至少需要 symptom 或 workaround');
  if (!hasSource(e)) errs.push('缺少出处：source.doc + source.page（或 source.url）');
  if (e.severity && !SEVERITIES.has(String(e.severity))) errs.push(`severity 需为 ${Array.from(SEVERITIES).join('/')}`);
  return errs;
}

function scoreEntry(e, terms) {
  const hay = [e.id, e.chip, e.module, e.title, e.symptom, e.workaround, e.notes].filter(Boolean).join(' ').toLowerCase();
  let hits = 0;
  for (const t of terms) if (hay.includes(t)) hits++;
  return hits;
}

async function queryErrata(projectDir, opts, rag) {
  const o = opts || {};
  const db = readDb(projectDir);
  if (!db.ok) return { ok: false, error: db.error };
  const chip = String(o.chip || '').toLowerCase();
  const module = String(o.module || '').toLowerCase();
  const severity = String(o.severity || '').toLowerCase();
  const terms = String(o.keyword || o.query || '').toLowerCase().split(/[\s,，、;；]+/).filter(Boolean);
  let list = db.entries.slice();
  if (chip) list = list.filter((e) => String(e.chip || '').toLowerCase().includes(chip));
  if (module) list = list.filter((e) => String(e.module || '').toLowerCase().includes(module));
  if (severity) list = list.filter((e) => String(e.severity || '').toLowerCase() === severity);
  if (terms.length) {
    const scored = list.map((e) => ({ e, s: scoreEntry(e, terms) })).filter((x) => x.s > 0);
    scored.sort((a, b) => b.s - a.s);
    list = scored.map((x) => x.e);
  }
  const topK = Math.min(Math.max(Number(o.top_k) || 10, 1), 50);
  const kept = [];
  const invalid = [];
  for (const e of list) {
    if (!hasSource(e)) { invalid.push({ id: e.id, title: e.title, reason: '缺少出处，未纳入结论' }); continue; }
    kept.push({
      id: e.id, chip: e.chip || '', module: e.module || '', title: e.title,
      symptom: e.symptom || '', workaround: e.workaround || '',
      severity: e.severity || 'info', source: e.source, citation: sourceText(e),
      ...(e.verified ? { verified: e.verified } : {}),
    });
    if (kept.length >= topK) break;
  }
  let docs = null;
  if (o.include_docs && rag) {
    const r = rag.search({ query: o.keyword || o.query || o.chip || '', top_k: Math.min(Number(o.top_k) || 3, 5) });
    if (r && r.ok) docs = r.passages;
  }
  return {
    ok: kept.length > 0 || !!(docs && docs.length),
    ...(kept.length ? { entries: kept } : {}),
    ...(invalid.length ? { excluded_no_source: invalid } : {}),
    ...(docs ? { datasheet_passages: docs } : {}),
    ...(kept.length || docs ? {} : { status: 'no_answer', hint: '换芯片/模块关键词，或用 errata_add 补充带出处的条目（source.doc+page）。' }),
    total: db.entries.length, file: path.relative(projectDir, db.file).replace(/\\/g, '/') || db.file,
    note: '每条结论都带 citation；没有出处的条目不会作为结论给出。',
  };
}

function addErrata(projectDir, entry) {
  const errs = validateEntry(entry);
  if (errs.length) return { ok: false, error: `条目校验失败：${errs.join('；')}` };
  const db = readDb(projectDir);
  if (!db.ok) return { ok: false, error: db.error };
  const list = db.entries.slice();
  const id = String(entry.id);
  if (list.some((e) => String(e.id) === id)) return { ok: false, error: `已存在同 id 条目：${id}` };
  const clean = {
    id, chip: entry.chip || '', module: entry.module || '', title: String(entry.title),
    symptom: entry.symptom || '', workaround: entry.workaround || '',
    severity: entry.severity || 'info', source: entry.source,
    ...(entry.verified ? { verified: entry.verified } : {}),
    added_at: new Date().toISOString(),
  };
  list.push(clean);
  try {
    fs.mkdirSync(path.dirname(db.file), { recursive: true });
    fs.writeFileSync(db.file, JSON.stringify({ version: 1, entries: list }, null, 2), 'utf8');
  } catch (e) {
    return { ok: false, error: `写入失败：${String(e && e.message ? e.message : e)}` };
  }
  return { ok: true, id, citation: sourceText(clean), total: list.length, file: path.relative(projectDir, db.file).replace(/\\/g, '/') };
}

module.exports = { queryErrata, addErrata, readDb, validateEntry, hasSource };
