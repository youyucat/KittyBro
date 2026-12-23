/* 硬件动作审计链（P1-4）：每次高风险工具调用追加一条不可篡改记录。
 * 落点：<工程>/.kittybro/audit/chain.jsonl（工程级）+ 用户级各一份。
 * 记录：{v, ts, tool, risk, args_hash, artifact_sha256, device, result, prev_hash, hash}
 * hash = sha256(JSON(record 去掉 hash))，形成链；链断裂时拒绝新的硬件动作。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const CHAIN_REL = path.join('.kittybro', 'audit', 'chain.jsonl');

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function hashArgs(args) {
  try {
    const canonical = (v) => {
      if (v === null || v === undefined) return 'null';
      if (typeof v !== 'object') return JSON.stringify(v);
      if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
      return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
    };
    return sha256(canonical(args || {}));
  } catch (_e) { return sha256(String(args || '')); }
}

function chainFile(dir) {
  return path.join(dir, CHAIN_REL);
}

function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '');
  } catch (_e) { return []; }
}

/** 读取并校验链：任何一条的 hash 与重算不一致即视为断裂 */
function verifyChain(dir) {
  const file = chainFile(dir);
  const lines = readLines(file);
  if (!lines.length) return { ok: true, empty: true, count: 0, head: '' };
  let prev = '';
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    let rec;
    try { rec = JSON.parse(lines[i]); } catch (_e) { return { ok: false, count, head: prev, broken_at: i, error: `第 ${i + 1} 行不是合法 JSON` }; }
    if (String(rec.prev_hash || '') !== prev) return { ok: false, count, head: prev, broken_at: i, error: `第 ${i + 1} 行 prev_hash 与上一条不一致（链被改写/插入）` };
    const { hash, ...rest } = rec;
    if (sha256(JSON.stringify(rest)) !== hash) return { ok: false, count, head: prev, broken_at: i, error: `第 ${i + 1} 行 hash 校验失败（记录被修改）` };
    prev = hash;
    count++;
  }
  return { ok: true, count, head: prev, broken_at: null };
}

function lastRecord(dir) {
  const file = chainFile(dir);
  const lines = readLines(file);
  if (!lines.length) return null;
  try { return JSON.parse(lines[lines.length - 1]); } catch (_e) { return null; }
}

/** 追加一条审计记录；append 失败不抛（由调用方决定是否提示） */
function append(dir, record) {
  const rec = {
    v: 1,
    ts: new Date().toISOString(),
    tool: String(record.tool || ''),
    risk: String(record.risk || 'high'),
    args_hash: String(record.args_hash || ''),
    artifact_sha256: String(record.artifact_sha256 || ''),
    device: String(record.device || os.hostname()),
    result: String(record.result || ''),
    prev_hash: '',
    hash: '',
  };
  const file = chainFile(dir);
  let prev = '';
  try {
    const last = lastRecord(dir);
    prev = last ? String(last.hash || '') : '';
  } catch (_e) { prev = ''; }
  rec.prev_hash = prev;
  const { hash: _h, ...rest } = rec;
  rec.hash = sha256(JSON.stringify(rest));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8');
    return { ok: true, record: rec };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/** 最近 N 条记录（默认 20） */
function tail(dir, n) {
  const lines = readLines(chainFile(dir));
  const k = Math.max(1, Math.min(Number(n) || 20, 200));
  return lines.slice(-k).map((l) => { try { return JSON.parse(l); } catch (_e) { return { raw: l }; } });
}

module.exports = { CHAIN_REL, sha256, hashArgs, verifyChain, append, tail, lastRecord, chainFile };
