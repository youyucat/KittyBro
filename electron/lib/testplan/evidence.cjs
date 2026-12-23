/* 证据包（P0-2）：.kittybro/evidence/<run-id>/ + SHA-256 链。
 * 判定可复核的最低要求：计划、原始帧、寄存器/内存读数、产物哈希都在同一目录且可校验。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256Buf(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function sha256File(file) {
  try { return sha256Buf(fs.readFileSync(file)); } catch (_e) { return ''; }
}
function safeName(s) {
  return String(s || 'run').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) || 'run';
}

function createRunDir(projectDir, name) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
  const id = `${ts}-${safeName(name)}`;
  const dir = path.join(projectDir, '.kittybro', 'evidence', id);
  fs.mkdirSync(dir, { recursive: true });
  return { id, dir };
}

function artifactInfo(file) {
  if (!file) return null;
  try {
    const st = fs.statSync(file);
    return { path: file, size: st.size, sha256: sha256File(file), mtime: st.mtime.toISOString() };
  } catch (_e) {
    return { path: file, error: '文件不存在或不可读' };
  }
}

/** 写入证据文件并生成哈希链；返回 manifest 条目（run.json 先写占位、最后回填判定） */
function writeFiles(dir, files) {
  const entries = [];
  for (const f of files || []) {
    if (!f || !f.name) continue;
    const abs = path.join(dir, f.name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const buf = Buffer.isBuffer(f.content) ? f.content : Buffer.from(String(f.content == null ? '' : f.content), 'utf8');
    fs.writeFileSync(abs, buf);
    entries.push({ file: f.name, sha256: sha256Buf(buf), size: buf.length });
  }
  return entries;
}

function writeManifest(dir, entries) {
  let prev = '0'.repeat(64);
  const lines = [];
  for (const e of entries) {
    const link = crypto.createHash('sha256').update(`${prev}|${e.file}|${e.sha256}`).digest('hex');
    lines.push(JSON.stringify({ file: e.file, sha256: e.sha256, size: e.size, prev, link }));
    prev = link;
  }
  const manifestFile = path.join(dir, 'manifest.sha256');
  fs.writeFileSync(manifestFile, lines.join('\n') + '\n', 'utf8');
  return { file: manifestFile, head: prev, entries: lines.length };
}

/** 校验目录内哈希链；返回 {ok, errors[], head} */
function verifyManifest(dir) {
  const file = path.join(dir, 'manifest.sha256');
  const errors = [];
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch (_e) { return { ok: false, errors: ['manifest.sha256 不存在'] }; }
  let prev = '0'.repeat(64);
  for (const line of lines) {
    let e = null;
    try { e = JSON.parse(line); } catch (_err) { errors.push('manifest 行不是 JSON'); continue; }
    const link = crypto.createHash('sha256').update(`${prev}|${e.file}|${e.sha256}`).digest('hex');
    if (link !== e.link) errors.push(`${e.file}: 链不连续`);
    let actual = '';
    try { actual = sha256File(path.join(dir, e.file)); } catch (_err) { actual = ''; }
    if (!actual || actual !== e.sha256) errors.push(`${e.file}: 文件哈希不匹配（可能被修改）`);
    prev = e.link;
  }
  return { ok: errors.length === 0, errors, head: prev };
}

module.exports = { createRunDir, artifactInfo, writeFiles, writeManifest, verifyManifest, sha256File, sha256Buf };
