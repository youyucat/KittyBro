/* 工程事实文件（P1-3）：<工程>/.kittybro/facts.json
 * 统一存放“已验证/可复用”的工程事实（MCU、时钟、引脚、外设分配、工具链版本、已验证的烧录/调试配置），
 * 供技能、测试计划、原理图分析共用，避免每次重新推断。
 * 合并规则：对象深合并一层、数组整体替换、sources 取并集；带 updated_at 与来源。 */
const fs = require('fs');
const path = require('path');

const FACTS_REL = path.join('.kittybro', 'facts.json');

function fileOf(dir) { return path.join(dir, FACTS_REL); }

function emptyFacts() {
  return {
    version: 1,
    updated_at: '',
    mcu: {},
    memory: {},
    pins: [],
    peripherals: [],
    toolchain: {},
    build: {},
    flash: {},
    debug: {},
    verified: {},
    sources: [],
  };
}

function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

/** 由工程识别结果生成初始事实（只填已知字段，不猜） */
function seedFromProject(project) {
  const p = project || {};
  const f = emptyFacts();
  if (p.mcu) f.mcu = { model: String(p.mcu) };
  if (p.flashKb || p.ramKb) f.memory = { ...(p.flashKb ? { flash_kb: Number(p.flashKb) } : {}), ...(p.ramKb ? { ram_kb: Number(p.ramKb) } : {}) };
  if (p.kind || p.buildCommand) f.build = { ...(p.kind ? { system: String(p.kind), system_label: p.kindLabel || '' } : {}), ...(p.buildCommand ? { command: String(p.buildCommand) } : {}) };
  if (p.serial && p.serial.port) f.debug = { serial: { port: String(p.serial.port), baud: Number(p.serial.baud) || 115200 } };
  if (Array.isArray(p.configurations) && p.configurations.length) f.build.configurations = p.configurations;
  f.sources = ['project-detection'];
  f.updated_at = new Date().toISOString();
  return f;
}

function load(dir) {
  const file = fileOf(dir);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isPlainObject(raw)) return { ok: false, exists: false, facts: emptyFacts(), error: 'facts.json 不是对象' };
    return { ok: true, exists: true, facts: { ...emptyFacts(), ...raw }, file };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, exists: false, facts: emptyFacts(), file };
    return { ok: false, exists: true, facts: emptyFacts(), file, error: String(e && e.message ? e.message : e) };
  }
}

function mergeFacts(base, patch) {
  const out = { ...(base || emptyFacts()) };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined) continue;
    if (Array.isArray(v)) out[k] = v;
    else if (isPlainObject(v)) out[k] = { ...(isPlainObject(out[k]) ? out[k] : {}), ...v };
    else out[k] = v;
  }
  return out;
}

/** 写入/合并事实；source 会记入 sources，便于追溯“谁写入的” */
function merge(dir, patch, opts) {
  const o = opts || {};
  const cur = load(dir);
  if (!cur.ok) return { ok: false, error: cur.error, file: cur.file };
  const facts = mergeFacts(cur.facts, patch || {});
  if (o.source) {
    const set = new Set([...(facts.sources || []), String(o.source)]);
    facts.sources = Array.from(set).slice(-20);
  }
  facts.version = 1;
  facts.updated_at = new Date().toISOString();
  try {
    const file = fileOf(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(facts, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, file, facts };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/** 读取事实：不存在时用工程识别结果生成一份（不落盘，除非 seed=true） */
function read(dir, project, opts) {
  const o = opts || {};
  const cur = load(dir);
  if (cur.exists) return { ok: true, exists: true, facts: cur.facts, file: cur.file };
  const seeded = seedFromProject(project);
  if (o.save) {
    const w = merge(dir, seeded, { source: o.source || 'project-detection' });
    return w.ok ? { ok: true, exists: false, seeded: true, facts: w.facts, file: w.file } : w;
  }
  return { ok: true, exists: false, seeded: true, facts: seeded, file: cur.file };
}

module.exports = { FACTS_REL, fileOf, load, merge, read, seedFromProject, mergeFacts };
