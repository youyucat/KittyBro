/* 模型配置：userData/agent-config.json，API Key 只留在主进程。
 * 支持多个模型档案（下拉列表切换 + 添加模型）与权限等级（readonly / safe / full）。 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  permission: 'safe', // 'readonly' = 只读；'safe' = 高风险需确认；'full' = 允许完全访问
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: '',
  temperature: 0.2,
  maxSteps: 16,
  requestTimeoutMs: 0, // 0 = 不限制模型请求/流式时长（支持长思考与长任务）
  models: [],
  activeModelId: '',
};

const PERMISSIONS = ['readonly', 'safe', 'full'];
const REASONING_LEVELS = ['low', 'medium', 'high', 'xhigh'];

function normReasoning(v) {
  const s = String(v || '').trim().toLowerCase();
  return REASONING_LEVELS.includes(s) ? s : '';
}
function normContextLen(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(10000000, Math.max(1024, Math.round(n)));
}

function maskKey(key) {
  const k = String(key || '');
  if (!k) return '';
  return k.length <= 8 ? '••••••••' : `${k.slice(0, 3)}••••${k.slice(-4)}`;
}
function isLocalUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(String(url || ''));
}
function newModelId() {
  return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

function createAgentConfig(getUserDataPath) {
  const filePath = () => path.join(getUserDataPath(), 'agent-config.json');

  function readRaw() {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch (_e) { return {}; }
  }

  function normalize(raw) {
    const c = { ...DEFAULTS, ...(raw || {}) };
    if (!PERMISSIONS.includes(c.permission)) {
      c.permission = raw && raw.approvalMode === 'auto' ? 'full' : 'safe';
    }
    c.models = Array.isArray(c.models)
      ? c.models.filter((m) => m && typeof m === 'object').map((m) => ({
        id: String(m.id || newModelId()),
        label: String(m.label || m.model || '模型'),
        baseUrl: String(m.baseUrl || DEFAULTS.baseUrl),
        model: String(m.model || DEFAULTS.model),
        apiKey: String(m.apiKey || ''),
        reasoningEffort: normReasoning(m.reasoningEffort),
        contextLength: normContextLen(m.contextLength),
      }))
      : [];
    // 老配置（没有 models 字段）自动建立默认模型；用户主动删光所有模型时保留空列表
    const hasModelsField = !!(raw && Object.prototype.hasOwnProperty.call(raw, 'models'));
    if (!c.models.length && !hasModelsField) {
      c.models.push({
        id: 'default',
        label: String(c.model || '默认模型'),
        baseUrl: String(c.baseUrl || DEFAULTS.baseUrl),
        model: String(c.model || DEFAULTS.model),
        apiKey: String(c.apiKey || ''),
        reasoningEffort: '',
        contextLength: 0,
      });
      c.activeModelId = 'default';
    }
    if (!c.models.length) {
      c.activeModelId = '';
      c.baseUrl = '';
      c.model = '';
      c.apiKey = '';
      c.reasoningEffort = '';
      c.contextLength = 0;
    } else {
      if (!c.activeModelId || !c.models.some((m) => m.id === c.activeModelId)) {
        c.activeModelId = c.models[0].id;
      }
      const active = c.models.find((m) => m.id === c.activeModelId);
      c.baseUrl = active.baseUrl;
      c.model = active.model;
      c.apiKey = active.apiKey;
      c.reasoningEffort = active.reasoningEffort || '';
      c.contextLength = active.contextLength || 0;
    }
    c.temperature = Number.isFinite(Number(c.temperature)) ? Math.min(2, Math.max(0, Number(c.temperature))) : DEFAULTS.temperature;
    c.maxSteps = Number.isFinite(Number(c.maxSteps)) ? Math.min(40, Math.max(1, Math.round(Number(c.maxSteps)))) : DEFAULTS.maxSteps;
    return c;
  }

  function writeFull(c) {
    const disk = {
      permission: c.permission,
      baseUrl: c.baseUrl,
      model: c.model,
      apiKey: c.apiKey,
      temperature: c.temperature,
      maxSteps: c.maxSteps,
      requestTimeoutMs: c.requestTimeoutMs,
      models: c.models,
      activeModelId: c.activeModelId,
    };
    fs.mkdirSync(path.dirname(filePath()), { recursive: true });
    fs.writeFileSync(filePath(), JSON.stringify(disk, null, 2), 'utf8');
  }

  function readFull() {
    return normalize(readRaw());
  }

  function publicView(full) {
    const c = normalize(full || readRaw());
    const active = c.models.find((m) => m.id === c.activeModelId) || c.models[0] || null;
    if (!active) {
      return {
        baseUrl: '', model: '', apiKeySet: false, apiKeyHint: '',
        temperature: c.temperature, maxSteps: c.maxSteps, permission: c.permission,
        reasoningEffort: '', contextLength: 0,
        models: [], activeModelId: '',
        localEndpoint: false, ready: false, configPath: filePath(),
      };
    }
    const local = isLocalUrl(active.baseUrl);
    return {
      baseUrl: active.baseUrl,
      model: active.model,
      apiKeySet: !!active.apiKey,
      apiKeyHint: maskKey(active.apiKey),
      temperature: c.temperature,
      maxSteps: c.maxSteps,
      permission: c.permission,
      reasoningEffort: active.reasoningEffort || '',
      contextLength: active.contextLength || 0,
      models: c.models.map((m) => ({
        id: m.id, label: m.label, model: m.model, baseUrl: m.baseUrl,
        apiKeySet: !!m.apiKey, apiKeyHint: maskKey(m.apiKey),
        reasoningEffort: m.reasoningEffort || '', contextLength: m.contextLength || 0,
        active: m.id === active.id,
      })),
      activeModelId: active.id,
      localEndpoint: local,
      ready: !!active.apiKey || local,
      configPath: filePath(),
    };
  }

  function update(patch) {
    const cur = normalize(readRaw());
    const p = patch || {};

    if (PERMISSIONS.includes(p.permission)) cur.permission = p.permission;
    if (p.approvalMode === 'auto') cur.permission = 'full';
    else if (p.approvalMode === 'safe' && !PERMISSIONS.includes(p.permission)) cur.permission = 'safe';
    if (Number.isFinite(Number(p.temperature))) cur.temperature = Math.min(2, Math.max(0, Number(p.temperature)));
    if (Number.isFinite(Number(p.maxSteps))) cur.maxSteps = Math.min(40, Math.max(1, Math.round(Number(p.maxSteps))));

    if (typeof p.activeModelId === 'string' && cur.models.some((m) => m.id === p.activeModelId)) {
      cur.activeModelId = p.activeModelId;
    }

    if (p.modelProfile && typeof p.modelProfile === 'object') {
      const mp = p.modelProfile;
      const editId = typeof mp.id === 'string' && mp.id ? mp.id : '';
      const idx = editId ? cur.models.findIndex((m) => m.id === editId) : -1;
      const old = idx >= 0 ? cur.models[idx] : null;
      const id = old ? old.id : newModelId();
      const nextModel = String(mp.model || (old && old.model) || DEFAULTS.model).trim();
      const entry = {
        id,
        label: String(mp.label || (old && old.label) || nextModel || '模型').trim() || '模型',
        baseUrl: String(mp.baseUrl || (old && old.baseUrl) || DEFAULTS.baseUrl).trim(),
        model: nextModel,
        apiKey: (typeof mp.apiKey === 'string' && mp.apiKey.trim() !== '') ? mp.apiKey.trim() : (old ? old.apiKey : ''),
        reasoningEffort: mp.reasoningEffort !== undefined ? normReasoning(mp.reasoningEffort) : (old ? old.reasoningEffort || '' : ''),
        contextLength: mp.contextLength !== undefined ? normContextLen(mp.contextLength) : (old ? old.contextLength || 0 : 0),
      };
      if (idx >= 0) cur.models[idx] = entry; else cur.models.unshift(entry);
      cur.activeModelId = id;
    }

    /* 快捷修改任意模型的字段（思考强度 / 上下文长度），不切换当前模型 */
    if (p.modelPatch && typeof p.modelPatch === 'object') {
      const mp = p.modelPatch;
      const target = cur.models.find((m) => m.id === String(mp.id || ''));
      if (target) {
        if (mp.reasoningEffort !== undefined) target.reasoningEffort = normReasoning(mp.reasoningEffort);
        if (mp.contextLength !== undefined) target.contextLength = normContextLen(mp.contextLength);
      }
    }
    /* 直接 patch 顶层：作用于当前激活模型 */
    if (!p.modelProfile && cur.models.length && (p.reasoningEffort !== undefined || p.contextLength !== undefined)) {
      const idx = Math.max(0, cur.models.findIndex((m) => m.id === cur.activeModelId));
      const m = { ...cur.models[idx] };
      if (p.reasoningEffort !== undefined) m.reasoningEffort = normReasoning(p.reasoningEffort);
      if (p.contextLength !== undefined) m.contextLength = normContextLen(p.contextLength);
      cur.models[idx] = m;
    }

    if (p.deleteModelId && typeof p.deleteModelId === 'string') {
      cur.models = cur.models.filter((m) => m.id !== p.deleteModelId);
      if (cur.activeModelId === p.deleteModelId) cur.activeModelId = cur.models[0] ? cur.models[0].id : '';
    }

    /* 兼容旧的直接 patch 顶层字段（直接改当前激活模型）；没有模型时不创建幽灵模型 */
    if (!p.modelProfile && cur.models.length) {
      const idx = Math.max(0, cur.models.findIndex((m) => m.id === cur.activeModelId));
      const m = { ...cur.models[idx] };
      if (typeof p.baseUrl === 'string' && p.baseUrl.trim()) m.baseUrl = p.baseUrl.trim();
      if (typeof p.model === 'string' && p.model.trim()) {
        const oldModel = m.model;
        m.model = p.model.trim();
        if (!m.label || m.label === oldModel) m.label = m.model;
      }
      if (typeof p.apiKey === 'string' && p.apiKey.trim() !== '') m.apiKey = p.apiKey.trim();
      if (p.clearApiKey === true) m.apiKey = '';
      cur.models[idx] = m;
    }

    const active = cur.models.find((m) => m.id === cur.activeModelId) || cur.models[0] || null;
    cur.activeModelId = active ? active.id : '';
    cur.baseUrl = active ? active.baseUrl : '';
    cur.model = active ? active.model : '';
    cur.apiKey = active ? active.apiKey : '';
    writeFull(cur);
    return publicView(cur);
  }

  return { readFull, publicView, update, filePath };
}

module.exports = { createAgentConfig, DEFAULTS, PERMISSIONS };
