/* 技能质量门（P0-3）：内置工具 skill_lint 与 scripts/skill-lint.mjs 共用。
 * 依据：IoT-SkillsBench（专家技能：一技能一外设/框架、少贴代码、写死完成判据）
 * 与 13.8 万 SKILL.md 可复用性分析（缺元数据/单仓库/篇幅失控）。 */
const fs = require('fs');
const path = require('path');
const { parseFrontmatter } = require('./skills.cjs');

const MAX_BODY_BYTES = 8 * 1024;
const MAX_CODE_BLOCKS = 3;
const MAX_CODE_LINES = 20;
const MAX_SKILL_FILES = 400;

function splitBody(text) {
  const m = String(text || '').match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/);
  if (!m) return { frontmatter: '', body: String(text || '') };
  return { frontmatter: m[0], body: String(text || '').slice(m[0].length) };
}

function asArr(v) {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (v === undefined || v === null || v === '') return [];
  return String(v).split(/[,;、]/).map((x) => x.trim()).filter(Boolean);
}

function looksOld(verifiedOn) {
  const m = String(verifiedOn || '').match(/(20\d{2})[-/.年](\d{1,2})/);
  if (!m) return false;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, 1).getTime();
  if (!Number.isFinite(t)) return false;
  return Date.now() - t > 365 * 24 * 3600 * 1000;
}

function shingles(text, n) {
  const clean = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/[^\w\u4e00-\u9fa5]+/g, ' ').trim().toLowerCase();
  const arr = clean.split(/\s+/).filter(Boolean);
  const set = new Set();
  for (let i = 0; i + n <= arr.length; i++) set.add(arr.slice(i, i + n).join(' '));
  return set;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function lintFile(file, opts) {
  const errors = [];
  const warnings = [];
  const o = opts || {};
  let text = '';
  try {
    const st = fs.statSync(file);
    if (st.size > 256 * 1024) errors.push('文件超过 256KB，无法作为技能加载');
    text = fs.readFileSync(file, 'utf8');
  } catch (_e) {
    return { name: path.basename(path.dirname(file)), file, errors: ['文件不可读'], warnings, stats: {} };
  }
  const { body } = splitBody(text);
  const meta = parseFrontmatter(text);
  const name = String(meta.name || path.basename(path.dirname(file)));
  if (!meta.name) errors.push('frontmatter 缺少 name');
  if (!meta.description) errors.push('frontmatter 缺少 description');
  const platforms = asArr(meta.platforms);
  const families = asArr(meta.mcu_family);
  const peripherals = asArr(meta.peripherals);
  const appliesWhen = String(meta.applies_when || '').trim();
  if (!platforms.length && !families.length) errors.push('缺少 platforms 或 mcu_family（用于按工程检索）');
  if (!peripherals.length && !appliesWhen) errors.push('缺少 peripherals 或 applies_when（说明何时该用）');
  if (!meta.verified_on) errors.push('缺少 verified_on（最后验证的板卡/时间）');
  else if (looksOld(meta.verified_on)) warnings.push(`verified_on=${meta.verified_on} 已超过 12 个月，建议重新验证`);
  if (meta.confidence && !['high', 'medium', 'low'].includes(String(meta.confidence))) warnings.push('confidence 建议为 high/medium/low');
  if (meta.version !== undefined && !Number.isFinite(Number(meta.version))) warnings.push('version 建议为整数');

  const bodyBytes = Buffer.byteLength(body, 'utf8');
  if (bodyBytes > MAX_BODY_BYTES) warnings.push(`正文 ${bodyBytes} 字节，超过建议上限 ${MAX_BODY_BYTES}（专家技能宜短；长平台文档建议拆到 references/ 或工具输出）`);
  const blocks = [...body.matchAll(/```[\s\S]*?```/g)];
  if (blocks.length > MAX_CODE_BLOCKS) warnings.push(`代码块 ${blocks.length} 段，建议不超过 ${MAX_CODE_BLOCKS} 段`);
  blocks.forEach((b, i) => {
    const lines = b[0].split(/\r?\n/).length - 2;
    if (lines > MAX_CODE_LINES) warnings.push(`第 ${i + 1} 段代码 ${lines} 行，建议不超过 ${MAX_CODE_LINES} 行（少贴代码、多写判断依据）`);
  });
  if (!/^##\s*完成判据/m.test(body)) errors.push('缺少 "## 完成判据" 一节（把验证条件写死，否则无法判定收工）');

  const secretPatterns = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '疑似私钥'],
    [/\bsk-[A-Za-z0-9]{16,}\b/, '疑似 API Key'],
    [/(?:password|passwd|pwd)\s*[:=]\s*\S+/i, '疑似明文口令'],
    [/\b(?:C:\\Users\\|\/home\/)[^\s"'`)]+/, '包含本机绝对路径（应改为工程相对路径）'],
  ];
  for (const [re, why] of secretPatterns) if (re.test(text)) errors.push(`${why}：禁止把凭据/内部路径写入技能`);

  if (o.checkDuplicates !== false) {
    // 由调用方做跨文件相似度
  }
  return {
    name, file, scope: o.scope || '', errors, warnings,
    stats: { body_bytes: bodyBytes, code_blocks: blocks.length, has_completion: /^##\s*完成判据/m.test(body), platforms, peripherals },
    meta,
  };
}

function listSkillFiles(root, scope) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch (_e) { return out; }
  for (const ent of ents) {
    if (!ent.isDirectory()) continue;
    const f = path.join(root, ent.name, 'SKILL.md');
    if (fs.existsSync(f)) out.push({ file: f, scope });
    if (out.length >= MAX_SKILL_FILES) break;
  }
  return out;
}

/**
 * 校验一组技能目录。
 * opts: { builtinDir, projectDir, includeDrafts, checkDuplicates }
 */
function lintTargets(opts) {
  const o = opts || {};
  const entries = [];
  if (o.builtinDir) entries.push(...listSkillFiles(path.join(o.builtinDir), 'builtin'));
  if (o.projectDir) entries.push(...listSkillFiles(path.join(o.projectDir, 'skills'), 'project'));
  if (o.includeDrafts && o.projectDir) entries.push(...listSkillFiles(path.join(o.projectDir, '.kittybro', 'skills-draft'), 'draft'));

  const results = entries.map((e) => lintFile(e.file, { scope: e.scope }));
  // 同名重复（工程覆盖内置是允许的，只在同为 project/draft 时提示）
  const byName = new Map();
  for (const r of results) {
    if (!byName.has(r.name)) byName.set(r.name, []);
    byName.get(r.name).push(r);
  }
  for (const [name, list] of byName) {
    if (list.length <= 1) continue;
    const scopes = new Set(list.map((x) => x.scope));
    if (scopes.size === 1 && list[0].scope !== 'builtin') {
      for (const r of list) r.errors.push(`同名技能 ${name} 在 ${r.scope} 中重复定义（${list.length} 份）`);
    }
  }
  // 相似度（正文 shingles），用于发现“换个名字重复贴一遍”
  if (o.checkDuplicates !== false) {
    const sets = results.map((r) => {
      try { return shingles(splitBody(fs.readFileSync(r.file, 'utf8')).body.slice(0, 4000), 3); } catch (_e) { return new Set(); }
    });
    for (let i = 0; i < results.length; i++) {
      for (let j = i + 1; j < results.length; j++) {
        if (results[i].name === results[j].name) continue;
        const sim = jaccard(sets[i], sets[j]);
        if (sim > 0.7) {
          results[i].warnings.push(`与技能 ${results[j].name} 正文相似度 ${(sim * 100).toFixed(0)}%，建议合并或明确差异`);
        }
      }
    }
  }
  const errors = results.reduce((n, r) => n + r.errors.length, 0);
  const warnings = results.reduce((n, r) => n + r.warnings.length, 0);
  return {
    ok: errors === 0,
    summary: { skills: results.length, errors, warnings, by_scope: results.reduce((m, r) => { m[r.scope || 'unknown'] = (m[r.scope || 'unknown'] || 0) + 1; return m; }, {}) },
    results,
  };
}

module.exports = { lintFile, lintTargets, splitBody, parseFrontmatter, MAX_BODY_BYTES };
