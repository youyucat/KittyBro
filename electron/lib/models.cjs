/* 远程模型列表获取（OpenAI 兼容 /models）：
 * - 支持 DeepSeek / OpenAI / Ollama / OpenCode Go / OpenCode Zen 等兼容接口
 * - OpenCode Go 官方 OpenAI 兼容 Base URL: https://opencode.ai/zen/go/v1
 *   模型列表：GET https://opencode.ai/zen/go/v1/models（公开可读；带 API Key 时返回工作区可用模型）
 *   备用目录：https://opencode.ai/inference/go/v1/models
 */

function trimBase(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

/** 构建候选 /models 地址（兼容用户只填 host、填了 /chat/completions、或 OpenCode 多种路径） */
function candidateUrls(baseUrl) {
  let base = trimBase(baseUrl);
  if (!base) return [];
  base = base.replace(/\/chat\/completions$/i, '');
  const list = [];
  const push = (u) => { if (u && !list.includes(u)) list.push(u); };
  push(`${base}/models`);
  if (!/\/v\d+$/i.test(base)) push(`${base}/v1/models`);
  // OpenCode 官方目录（Go 模型公开可列，无需 Key）
  if (/opencode\.ai/i.test(base)) {
    push('https://opencode.ai/zen/go/v1/models');
    push('https://opencode.ai/inference/go/v1/models');
  }
  return list;
}

function normalizeModel(it) {
  if (!it || typeof it !== 'object') return null;
  const id = String(it.id || it.model || it.slug || '').trim();
  if (!id) return null;
  const cap = (it.capabilities && typeof it.capabilities === 'object') ? it.capabilities : {};
  const limit = (it.limit && typeof it.limit === 'object') ? it.limit : {};
  const modalities = (it.modalities && typeof it.modalities === 'object') ? it.modalities : {};
  const cost = (it.cost && typeof it.cost === 'object') ? it.cost : {};
  const priceIn = cost.text && cost.text.input && Number.isFinite(Number(cost.text.input.price)) ? Number(cost.text.input.price) : undefined;
  const priceOut = cost.text && cost.text.output && Number.isFinite(Number(cost.text.output.price)) ? Number(cost.text.output.price) : undefined;
  return {
    id,
    name: String(it.name || it.display_name || id),
    description: String(it.description || '').slice(0, 220),
    type: String(it.type || 'chat'),
    provider: String(it.owned_by || ''),
    context: Number(limit.context || it.context_length || it.context_window || 0) || null,
    maxOutput: Number(limit.output || it.max_output_tokens || 0) || null,
    tools: cap.tools && typeof cap.tools === 'object' ? !!cap.tools.supported : (it.tool_call !== false),
    reasoning: cap.reasoning && typeof cap.reasoning === 'object' ? !!cap.reasoning.supported : undefined,
    inputModalities: Array.isArray(modalities.input) ? modalities.input.slice(0, 6) : undefined,
    priceIn,
    priceOut,
  };
}

function extractList(json) {
  const arr = Array.isArray(json)
    ? json
    : (json && Array.isArray(json.data) ? json.data
      : (json && Array.isArray(json.models) ? json.models : null));
  if (!arr) return null;
  const out = [];
  const seen = new Set();
  for (const it of arr) {
    const m = normalizeModel(it);
    if (!m || seen.has(m.id)) continue;
    // 过滤非对话类模型（embedding/tts/whisper/moderation，以及 OpenCode 的 decision 等非 chat 类型）
    const type = String(m.type || 'chat').toLowerCase();
    if (type !== 'chat' && type !== 'llm' && type !== 'text' && type !== 'model') continue;
    if (/embed|whisper|tts|moderation|rerank|transcribe/i.test(m.id) && type !== 'chat') continue;
    seen.add(m.id);
    out.push(m);
    if (out.length >= 300) break;
  }
  return out;
}

async function fetchJson(url, apiKey, timeoutMs) {
  const headers = { Accept: 'application/json', 'User-Agent': 'KittyBro/0.1.0-beta.1' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (_e) { /* ignore */ } }, timeoutMs || 12000);
  try {
    const resp = await fetch(url, { method: 'GET', headers, signal: ctrl.signal });
    const text = await resp.text();
    if (!resp.ok) {
      let msg = text;
      try { const j = JSON.parse(text); msg = (j && (j.error && (j.error.message || j.error) || j.message || j.detail)) || text; } catch (_e) { /* ignore */ }
      const e = new Error(`HTTP ${resp.status}${msg ? '：' + String(msg).replace(/\s+/g, ' ').slice(0, 180) : ''}`);
      e.status = resp.status;
      throw e;
    }
    try { return JSON.parse(text); } catch (_e) { throw new Error('接口返回不是有效 JSON'); }
  } finally {
    clearTimeout(timer);
  }
}

/** 获取远程模型列表：逐个候选端点尝试，返回结构化结果 */
async function fetchModelList(opts) {
  const baseUrl = trimBase(opts && opts.baseUrl);
  const apiKey = String((opts && opts.apiKey) || '').trim();
  if (!baseUrl) return { ok: false, error: '请先填写 Base URL' };
  if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: 'Base URL 需以 http:// 或 https:// 开头' };
  const urls = candidateUrls(baseUrl);
  const tried = [];
  let lastErr = null;
  for (const url of urls) {
    try {
      const json = await fetchJson(url, apiKey, 12000);
      const models = extractList(json);
      if (models && models.length) {
        return { ok: true, endpoint: url, count: models.length, models };
      }
      if (models && models.length === 0) {
        tried.push({ url, error: '返回空模型列表' });
        lastErr = new Error('接口返回了空模型列表（请检查 Base URL 或 API Key 权限）');
        continue;
      }
      tried.push({ url, error: '响应格式不支持（未找到 data/models 数组）' });
      lastErr = new Error('响应格式不支持');
    } catch (e) {
      const msg = String(e && e.message ? e.message : e);
      tried.push({ url, error: msg });
      lastErr = e;
      // 401/403 换端点无意义（同一 Key），但 OpenCode 公用目录在无 Key 时会成功，所以继续尝试
      if (e && (e.status === 404 || e.status === 405)) continue;
    }
  }
  return {
    ok: false,
    error: (lastErr && lastErr.message) || '获取模型列表失败',
    tried,
  };
}

/* ------------------------------ 额度查询（OpenCode Go /zen/go/v1/usage） ------------------------------ */
function normalizeUsageWindow(w) {
  if (!w || typeof w !== 'object') return null;
  let used = Number(w.percent);
  if (!Number.isFinite(used) && w.used_percent !== undefined) used = Number(w.used_percent);
  if (!Number.isFinite(used)) return null;
  used = Math.max(0, Math.min(100, used));
  return {
    status: String(w.status || 'ok'),
    percentUsed: Math.round(used * 10) / 10,
    percentLeft: Math.max(0, Math.round((100 - used) * 10) / 10),
    resetsAt: w.resetsAt || w.resets_at || w.reset_at || undefined,
  };
}

/**
 * 查询模型剩余额度：
 * - OpenCode Go: GET https://opencode.ai/zen/go/v1/usage（Bearer Key），返回 rolling / weekly / monthly 三窗口
 * - 其他 OpenAI 兼容服务如提供 `${base}/usage` 也可尝试
 */
async function fetchUsage(opts) {
  const baseUrl = trimBase(opts && opts.baseUrl);
  const apiKey = String((opts && opts.apiKey) || '').trim();
  if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: 'Base URL 无效' };
  if (!apiKey) return { ok: false, error: '未配置 API Key' };
  const urls = [];
  const push = (u) => { if (u && !urls.includes(u)) urls.push(u); };
  if (/opencode\.ai/i.test(baseUrl)) {
    push('https://opencode.ai/zen/go/v1/usage');
    push('https://opencode.ai/inference/go/v1/usage');
  } else {
    push(`${baseUrl.replace(/\/chat\/completions$/i, '')}/usage`);
  }
  let lastErr = null;
  for (const url of urls) {
    try {
      const json = await fetchJson(url, apiKey, 10000);
      const raw = (json && (json.usage || json)) || {};
      const windows = {
        rolling: normalizeUsageWindow(raw.rolling || raw.five_hour || raw['5h']),
        weekly: normalizeUsageWindow(raw.weekly || raw.week),
        monthly: normalizeUsageWindow(raw.monthly || raw.month),
      };
      if (windows.rolling || windows.weekly || windows.monthly) {
        return { ok: true, endpoint: url, windows };
      }
      lastErr = new Error('额度接口响应格式无法识别');
    } catch (e) { lastErr = e; }
  }
  return { ok: false, error: (lastErr && lastErr.message) || '查询额度失败' };
}

module.exports = { fetchModelList, fetchUsage, candidateUrls, normalizeModel, extractList };
