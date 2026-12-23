/* 通用嵌入式技能/协议加载器：
 * - 内置通用模板：electron/templates/（AGENTS.md、ai/contract.md、skills/*）
 * - 工程自带知识：<project>/AGENTS.md、<project>/ai/contract.md、<project>/skills/*、.agents/skills/*
 * 工程自己的同名技能优先于内置模板；工具只读取，不硬编码任何项目协议。 */
const fs = require('fs');
const path = require('path');

function readLimited(file, max) {
  try {
    const s = fs.readFileSync(file, 'utf8');
    if (s.length <= max) return s;
    return s.slice(0, max) + '\n…（内容过长已截断）';
  } catch (_e) { return ''; }
}

/* 解析 SKILL.md frontmatter：兼容旧版 name/description，并支持数组与块列表
 * （platforms / mcu_family / peripherals / applies_when / requires_tools / failure_modes /
 *   verified_on / confidence / version）。 */
function parseFrontmatter(text) {
  const meta = {};
  const m = String(text || '').match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/);
  if (!m) return meta;
  let curKey = '';
  for (const raw of m[1].split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && curKey) {
      if (!Array.isArray(meta[curKey])) meta[curKey] = [];
      meta[curKey].push(String(item[1]).trim().replace(/^["']|["']$/g, ''));
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const value = kv[2].trim();
    if (!value) { meta[key] = []; curKey = key; continue; }
    curKey = '';
    if (/^\[.*\]$/.test(value)) {
      const body = value.slice(1, -1).trim();
      meta[key] = body ? body.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : [];
    } else if (/^(true|false)$/i.test(value)) meta[key] = /^true$/i.test(value);
    else if (/^\d+$/.test(value)) meta[key] = Number(value);
    else meta[key] = value.replace(/^["']|["']$/g, '');
  }
  // 空数组字段（写成了 platforms: 但没有列表项）清掉，避免误判
  for (const k of Object.keys(meta)) if (Array.isArray(meta[k]) && !meta[k].length) delete meta[k];
  return meta;
}

function asArr(v) {
  if (Array.isArray(v)) return v.map((x) => String(x)).filter(Boolean);
  if (v === undefined || v === null || v === '') return [];
  return String(v).split(/[,;、]/).map((x) => x.trim()).filter(Boolean);
}

function skillMetaOut(meta, fallbackName) {
  return {
    name: meta.name || fallbackName,
    description: meta.description || '',
    platforms: asArr(meta.platforms),
    mcu_family: asArr(meta.mcu_family),
    peripherals: asArr(meta.peripherals),
    applies_when: String(meta.applies_when || ''),
    requires_tools: asArr(meta.requires_tools),
    failure_modes: asArr(meta.failure_modes),
    verified_on: String(meta.verified_on || ''),
    confidence: String(meta.confidence || ''),
    version: Number(meta.version) || undefined,
  };
}

function listSkillDir(dir, scope) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return out; }
  for (const ent of ents) {
    if (!ent.isDirectory()) continue;
    const file = path.join(dir, ent.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const text = readLimited(file, 8000);
    const meta = parseFrontmatter(text);
    out.push({ ...skillMetaOut(meta, ent.name), scope, path: file });
  }
  return out;
}

function createSkills({ templatesDir, getProjectDir, getDisabled, getPluginSkillDirs }) {
  function disabledSet() {
    try { return getDisabled ? getDisabled() : new Set(); } catch (_e) { return new Set(); }
  }
  function builtinList() {
    const out = templatesDir ? listSkillDir(path.join(templatesDir, 'skills'), 'builtin') : [];
    try {
      for (const dir of (getPluginSkillDirs ? getPluginSkillDirs() : [])) {
        for (const s of listSkillDir(dir, 'builtin')) out.push({ ...s, plugin: true });
      }
    } catch (_e) { /* ignore */ }
    return out;
  }
  function projectList() {
    const dir = getProjectDir();
    if (!dir) return [];
    const out = [];
    for (const sub of ['skills', path.join('.agents', 'skills'), path.join('.trae', 'skills')]) {
      for (const s of listSkillDir(path.join(dir, sub), 'project')) out.push(s);
    }
    return out;
  }
  /** Agent 可见的技能（工程同名覆盖内置，且已按用户开关过滤） */
  function list() {
    const map = new Map();
    for (const s of builtinList()) map.set(s.name, s);
    for (const s of projectList()) map.set(s.name, s); // 工程同名覆盖内置
    const disabled = disabledSet();
    return Array.from(map.values())
      .filter((s) => !disabled.has(s.name))
      .map((s) => ({
        name: s.name, description: s.description, scope: s.scope,
        platforms: s.platforms || [], mcu_family: s.mcu_family || [],
        peripherals: s.peripherals || [], applies_when: s.applies_when || '',
        failure_modes: s.failure_modes || [], requires_tools: s.requires_tools || [],
        verified_on: s.verified_on || '', confidence: s.confidence || '', version: s.version,
      }));
  }

  /** 工程匹配分：平台/MCU 命中优先；无标签的通用技能居中；明显不匹配的排最后 */
  function matchScore(s, proj) {
    const platforms = asArr(s.platforms).map((x) => x.toLowerCase());
    const families = asArr(s.mcu_family).map((x) => x.toLowerCase());
    const kind = String((proj && proj.kind) || '').toLowerCase();
    const kindLabel = String((proj && proj.kindLabel) || '').toLowerCase();
    const mcu = String((proj && proj.mcu) || '').toLowerCase();
    const tokens = new Set([kind, kindLabel, mcu].filter(Boolean));
    // 常见别名（工程 kind -> 技能里的 platform 词）
    const alias = {
      'esp-idf': ['esp32', 'esp-idf', 'idf'],
      stm32cubeide: ['stm32', 'cubemx'],
      platformio: ['platformio'],
      cmake: ['cmake'],
      keil: ['keil', 'mcs51', '8051'],
      iar: ['iar'],
      arduino: ['arduino'],
    };
    for (const a of alias[kind] || []) tokens.add(a);
    let score = 0;
    if (!platforms.length && !families.length) score = 1; // 通用流程技能
    for (const p of platforms) {
      if (['all', 'any', 'generic', '通用'].includes(p) || p === '跨平台') { score = Math.max(score, 1); continue; }
      for (const t of tokens) if (t.includes(p) || p.includes(t)) score = Math.max(score, 3);
    }
    for (const f of families) {
      if (mcu && f && (mcu.startsWith(f.toLowerCase()) || f.toLowerCase().startsWith(mcu.slice(0, 5)))) score = Math.max(score, 3);
    }
    if (score === 0 && (platforms.length || families.length)) score = -1;
    return score;
  }

  /** 提示词用：只注入紧凑元数据，按工程匹配排序并过滤明显不匹配项 */
  function listForPrompt(proj, opts) {
    const all = list();
    const max = Math.max(1, Number(opts && opts.max) || 20);
    const scored = all.map((s) => ({ s, score: matchScore(s, proj) }));
    const keep = scored.filter((x) => x.score >= 0);
    const pool = (keep.length ? keep : scored).sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name));
    return pool.slice(0, max).map(({ s, score }) => ({
      name: s.name, description: s.description, scope: s.scope,
      platforms: s.platforms, peripherals: s.peripherals,
      applies_when: s.applies_when, matched: score > 1,
    }));
  }
  /** 插件与技能页用：返回内置 + 工程的全部技能（含被停用的），并标注来源与覆盖关系 */
  function listAll() {
    const bmap = new Map(builtinList().map((s) => [s.name, s]));
    const pmap = new Map(projectList().map((s) => [s.name, s]));
    const disabled = disabledSet();
    const names = Array.from(new Set([...bmap.keys(), ...pmap.keys()]));
    return names.map((name) => {
      const b = bmap.get(name);
      const p = pmap.get(name);
      const chosen = p || b;
      return {
        name,
        description: chosen.description || '',
        scope: p ? 'project' : 'builtin',
        source: p && b ? 'both' : (p ? 'project' : 'builtin'),
        hasBuiltin: !!b,
        hasProject: !!p,
        overridesBuiltin: !!(p && b),
        disabled: disabled.has(name),
        platforms: chosen.platforms || [],
        mcu_family: chosen.mcu_family || [],
        peripherals: chosen.peripherals || [],
        applies_when: chosen.applies_when || '',
        verified_on: chosen.verified_on || '',
        confidence: chosen.confidence || '',
        version: chosen.version,
      };
    }).sort((x, y) => {
      const ax = x.hasBuiltin ? 0 : 1;
      const ay = y.hasBuiltin ? 0 : 1;
      if (ax !== ay) return ax - ay;
      return x.name.localeCompare(y.name);
    });
  }
  function read(name, opts) {
    const n = String(name || '').trim();
    if (!/^[A-Za-z0-9._-]+$/.test(n) || n.includes('..')) throw new Error('非法技能名: ' + name);
    const allowDisabled = !!(opts && opts.allowDisabled);
    if (!allowDisabled && disabledSet().has(n)) {
      throw new Error(`技能「${n}」已被用户停用；可在左侧「插件与技能」页重新启用。`);
    }
    const all = [...projectList(), ...builtinList()];
    const hit = all.find((s) => s.name === n);
    if (!hit) {
      const known = list().map((s) => s.name).join(', ');
      throw new Error(`没有技能「${n}」。可用技能：${known || '无'}`);
    }
    return {
      name: hit.name, scope: hit.scope, description: hit.description,
      platforms: hit.platforms || [], mcu_family: hit.mcu_family || [], peripherals: hit.peripherals || [],
      applies_when: hit.applies_when || '', verification: hit.verified_on || '', confidence: hit.confidence || '',
      content: readLimited(hit.path, 24000),
    };
  }
  function guide() {
    const dir = getProjectDir();
    const projectAgents = dir ? path.join(dir, 'AGENTS.md') : '';
    const projectContract = dir ? path.join(dir, 'ai', 'contract.md') : '';
    const hasAgents = !!(projectAgents && fs.existsSync(projectAgents));
    const hasContract = !!(projectContract && fs.existsSync(projectContract));
    return {
      project_dir: dir || null,
      agents_md: hasAgents ? { path: projectAgents, content: readLimited(projectAgents, 8000) } : null,
      contract: hasContract ? { path: projectContract, content: readLimited(projectContract, 8000) } : null,
      skills: list(),
      builtin_contract: templatesDir ? readLimited(path.join(templatesDir, 'ai', 'contract.md'), 6000) : '',
      hint: hasAgents
        ? '已读取工程自带 AGENTS.md；按任务用 read_skill 取具体技能。'
        : '该工程还没有 AGENTS.md；内置通用嵌入式技能仍可用，也可调用 init_project_protocol 把通用协议模板写入工程（不会覆盖已有文件）。',
    };
  }
  function renderTemplate(text, meta) {
    const vars = {
      PROJECT_NAME: (meta && meta.name) || 'this-project',
      MCU: (meta && meta.mcu) || '（待填写：如 STM32F407 / ESP32-S3 / GD32F407）',
      BUILD_COMMAND: (meta && meta.buildCommand) || '（待填写：本工程的构建命令）',
      BUILD_KIND: (meta && meta.kindLabel) || '（待填写）',
      DATE: new Date().toISOString().slice(0, 10),
    };
    return String(text).replace(/\{\{([A-Z_]+)\}\}/g, (_m, k) => (vars[k] !== undefined ? vars[k] : _m));
  }
  function initProtocol(projectDir, projectMeta, opts) {
    if (!projectDir) throw new Error('还没有打开工程');
    if (!templatesDir || !fs.existsSync(templatesDir)) throw new Error('内置协议模板目录不存在');
    const force = !!(opts && opts.force);
    const written = [];
    const skipped = [];
    const copyFile = (src, destRel) => {
      const dest = path.join(projectDir, destRel);
      if (fs.existsSync(dest) && !force) { skipped.push(destRel); return; }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const raw = fs.readFileSync(src, 'utf8');
      const isTemplate = /\.md$/i.test(src) && !/[\\/]skills[\\/]/.test(src);
      fs.writeFileSync(dest, isTemplate ? renderTemplate(raw, projectMeta) : raw, 'utf8');
      written.push(destRel);
    };
    const walkTpl = (dir, relBase) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name);
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        if (ent.isDirectory()) walkTpl(abs, rel);
        else if (ent.isFile()) copyFile(abs, rel);
      }
    };
    for (const top of ['AGENTS.md', path.join('ai', 'contract.md')]) {
      const src = path.join(templatesDir, top);
      if (fs.existsSync(src)) copyFile(src, top.replace(/\\/g, '/'));
    }
    const skillsSrc = path.join(templatesDir, 'skills');
    if (fs.existsSync(skillsSrc)) {
      for (const ent of fs.readdirSync(skillsSrc, { withFileTypes: true })) {
        if (ent.isDirectory()) {
          const skillSrc = path.join(skillsSrc, ent.name);
          for (const f of fs.readdirSync(skillSrc)) {
            const abs = path.join(skillSrc, f);
            if (fs.statSync(abs).isFile()) copyFile(abs, `skills/${ent.name}/${f}`);
          }
        } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
          copyFile(path.join(skillsSrc, ent.name), `skills/${ent.name}`);
        }
      }
    }
    return { ok: true, dir: projectDir, written, skipped };
  }
  return { list, listAll, listForPrompt, matchScore, read, guide, initProtocol, builtinList, projectList };
}

module.exports = { createSkills, parseFrontmatter };
