/* OpenAI 兼容 Chat Completions 适配：SSE 流式 + tool_calls 汇总（DeepSeek / OpenAI / Ollama / OpenCode Go 等） */
const crypto = require('crypto');

let APP_VERSION = '0.2.0';
try { APP_VERSION = require('../../package.json').version || APP_VERSION; } catch (_e) { /* ignore */ }
const USER_AGENT = `KittyBro/${APP_VERSION}`;

function makeError(message, code) {
  const e = new Error(message);
  e.code = code || 'LLM_ERROR';
  return e;
}

function isOpenCodeUrl(url) {
  return /^https?:\/\/([^/]*\.)?opencode\.ai(\/|$)/i.test(String(url || ''));
}

/* OpenCode Go 要求每个对话带稳定的 x-opencode-session（用于路由与提示缓存）。
 * 由会话 ID 派生不透明的固定值；无会话 ID 时退化为进程内固定 UUID。 */
const fallbackOpenCodeSession = 'ea-' + crypto.randomUUID();
function opencodeSessionId(sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) return fallbackOpenCodeSession;
  return 'ea-' + crypto.createHash('sha256').update(`embedagent:${sid}`).digest('hex').slice(0, 32);
}

/* OpenCode 的 Base URL 可能只写到 /zen/go 或 /inference/go，实际接口在 /v1 下 */
function normalizeOpenCodeBase(base) {
  let b = String(base || '').replace(/\/+$/, '');
  b = b.replace(/\/chat\/completions$/i, '');
  if (/\/v\d+$/i.test(b)) return b;
  return `${b}/v1`;
}

function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const num = (v) => (v !== undefined && v !== null && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const prompt = num(u.prompt_tokens) ?? num(u.input_tokens);
  const completion = num(u.completion_tokens) ?? num(u.output_tokens);
  const out = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: num(u.total_tokens) ?? (prompt !== undefined || completion !== undefined ? (prompt || 0) + (completion || 0) : undefined),
  };
  let cacheHit = num(u.prompt_cache_hit_tokens);
  if (cacheHit === undefined && u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens !== undefined) {
    cacheHit = num(u.prompt_tokens_details.cached_tokens);
  }
  if (cacheHit === undefined && u.cache_read_input_tokens !== undefined) cacheHit = num(u.cache_read_input_tokens);
  if (cacheHit === undefined && u.cached_tokens !== undefined) cacheHit = num(u.cached_tokens);
  if (cacheHit !== undefined) out.prompt_cache_hit_tokens = cacheHit;
  if (u.prompt_cache_miss_tokens !== undefined) out.prompt_cache_miss_tokens = num(u.prompt_cache_miss_tokens);
  const relevant = out.prompt_tokens !== undefined || out.completion_tokens !== undefined || out.total_tokens !== undefined || out.prompt_cache_hit_tokens !== undefined;
  return relevant ? out : null;
}

function normalizeToolCalls(map) {
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([idx, tc], i) => ({
      id: tc.id || `call_${idx}_${i}`,
      name: (tc.name || '').trim(),
      arguments: tc.arguments || '{}',
    }))
    .filter((tc) => tc.name);
}

/* 推理模型（DeepSeek / OpenCode Go / OpenRouter 等）的思考内容字段 */
function pickReasoning(obj) {
  if (!obj || typeof obj !== 'object') return '';
  if (typeof obj.reasoning_content === 'string') return obj.reasoning_content;
  if (typeof obj.reasoning === 'string') return obj.reasoning;
  if (typeof obj.thinking === 'string') return obj.thinking;
  return '';
}

async function chatCompletion({ config, messages, tools, signal, onDelta, onReasoning, onProgress, sessionId }) {
  const reqStart = Date.now();
  let base = String(config.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw makeError('未配置模型接口地址（baseUrl）', 'CONFIG');
  if (isOpenCodeUrl(base)) base = normalizeOpenCodeBase(base);
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json', 'User-Agent': USER_AGENT };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  // OpenCode Go 必须携带会话头，否则返回 HTTP 400 MissingSessionID
  if (isOpenCodeUrl(base)) headers['x-opencode-session'] = opencodeSessionId(sessionId);

  const body = {
    model: config.model,
    messages,
    temperature: Number.isFinite(Number(config.temperature)) ? Number(config.temperature) : 0.2,
    stream: true,
  };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  // 思考强度：仅对支持 reasoning_effort 的服务/模型发送，避免不支持的服务报 400
  if (config.reasoningEffort && /^(low|medium|high|xhigh)$/.test(String(config.reasoningEffort))) {
    const base = String(config.baseUrl || '');
    const model = String(config.model || '');
    const supports = /(opencode\.ai|openrouter\.ai)/i.test(base)
      || /(^|[\/_-])(o[134]|gpt-5|codex|reasoner|r1|thinking|deepseek-v4|deepseek-reasoner|gemini|claude)/i.test(model);
    if (supports) body.reasoning_effort = config.reasoningEffort;
  }
  // 仅对已知支持 stream_options 的 OpenAI 兼容服务请求用量统计（用于展示 token 与提示缓存命中）
  // OpenCode Go 也支持 stream_options.include_usage（不发送时流式响应不带 usage，界面会一直显示 0 tok）
  if (config.streamUsage !== false && /(opencode\.ai|deepseek|openai|dashscope|moonshot|siliconflow|bigmodel|openrouter|groq|together|x\.ai|mistral|perplexity)/i.test(String(config.baseUrl || ''))) {
    body.stream_options = { include_usage: true };
  }

  // 不限制总时长：长思考 / 长任务可一直流式输出，只有用户点击停止（外部 signal）才会中断
  const ctrl = new AbortController();
  const onExternalAbort = () => { try { ctrl.abort(); } catch (_e) { /* ignore */ } };
  if (signal) {
    if (signal.aborted) onExternalAbort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const cleanup = () => {
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const maxRetries = Math.min(Math.max(Number(config.maxRetries ?? 2), 0), 4);
  let resp = null;
  let lastNetErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    } catch (e) {
      lastNetErr = e;
      if (signal && signal.aborted) { cleanup(); throw makeError('已取消', 'ABORTED'); }
      if (attempt < maxRetries) { await sleep(500 * (attempt + 1)); continue; }
      cleanup();
      const cause = e && e.cause ? (e.cause.code || e.cause.message || '') : '';
      throw makeError(`无法连接模型接口 ${url}${cause ? `（${cause}）` : ''}：${e && e.message ? e.message : e}`, 'NETWORK');
    }
    if (resp.ok) break;
    // 429 / 5xx 临时错误：退避重试（否则继续走下面 HTTP 错误处理）
    if ((resp.status === 429 || resp.status >= 500) && attempt < maxRetries) {
      try { if (resp.body && resp.body.cancel) await resp.body.cancel(); } catch (_e) { /* ignore */ }
      if (signal && signal.aborted) { cleanup(); throw makeError('已取消', 'ABORTED'); }
      await sleep(600 * (attempt + 1));
      continue;
    }
    break;
  }
  if (!resp) {
    cleanup();
    throw makeError(`无法连接模型接口 ${url}：${lastNetErr && lastNetErr.message ? lastNetErr.message : '未知错误'}`, 'NETWORK');
  }

  if (!resp.ok) {
    let text = '';
    try { text = await resp.text(); } catch (_e) { /* ignore */ }
    cleanup();
    const clipped = String(text || '').replace(/\s+/g, ' ').slice(0, 400);
    throw makeError(`模型接口返回 HTTP ${resp.status}${clipped ? `：${clipped}` : ''}`, 'HTTP');
  }

  const ct = String(resp.headers.get('content-type') || '');
  try {
    if (!ct.includes('text/event-stream')) {
      const data = await resp.json();
      const msg = (data && data.choices && data.choices[0] && data.choices[0].message) || {};
      const content = typeof msg.content === 'string' ? msg.content : '';
      if (content && onDelta) onDelta(content);
      const reasoning = pickReasoning(msg);
      if (reasoning && onReasoning) onReasoning(reasoning);
      const toolCalls = Array.isArray(msg.tool_calls)
        ? msg.tool_calls.map((tc, i) => ({
          id: tc.id || `call_${i}`,
          name: (tc.function && tc.function.name) || '',
          arguments: (tc.function && tc.function.arguments) || '{}',
        })).filter((tc) => tc.name)
        : [];
      const finish = (data && data.choices && data.choices[0] && data.choices[0].finish_reason) || 'stop';
      const usage = normalizeUsage(data && data.usage);
      const now = Date.now();
      return { content, toolCalls, finishReason: finish, usage, reasoning, timing: { startAt: reqStart, firstTokenAt: reqStart, endAt: now, streamedTokens: 0 } };
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let content = '';
    let reasoning = '';
    let finishReason = 'stop';
    let usage = null;
    const tcMap = new Map();
    // 生成速度统计：以流式分片近似 token 数（最终以 usage.completion_tokens 为准）
    let firstTokenAt = 0;
    let streamedTokens = 0;
    let lastProgressAt = 0;
    const reportProgress = () => {
      if (!onProgress) return;
      const now = Date.now();
      if (now - lastProgressAt < 250) return;
      lastProgressAt = now;
      const elapsedMs = Math.max(1, now - (firstTokenAt || reqStart));
      const tps = streamedTokens > 0 ? streamedTokens / (elapsedMs / 1000) : 0;
      try { onProgress({ streamedTokens, elapsedMs, tokensPerSec: Math.round(tps * 10) / 10 }); } catch (_e) { /* ignore */ }
    };

    const handleData = (payload) => {
      if (!payload || payload === '[DONE]') return;
      let data;
      try { data = JSON.parse(payload); } catch (_e) { return; }
      // usage 可能出现在 choices 为空数组的最后一个分片里
      if (data && data.usage) {
        const u = normalizeUsage(data.usage);
        if (u) usage = u;
      }
      const choice = data && data.choices && data.choices[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta || {};
      let gotToken = false;
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        gotToken = true;
        if (onDelta) onDelta(delta.content);
      }
      const reasonDelta = pickReasoning(delta);
      if (reasonDelta) {
        reasoning += reasonDelta;
        gotToken = true;
        if (onReasoning) onReasoning(reasonDelta);
      }
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
        gotToken = true;
        for (const tc of delta.tool_calls) {
          const idx = Number.isFinite(tc.index) ? tc.index : 0;
          const entry = tcMap.get(idx) || { id: '', name: '', arguments: '' };
          if (tc.id) entry.id = tc.id;
          const fn = tc.function || {};
          if (typeof fn.name === 'string' && fn.name) {
            if (!entry.name) entry.name = fn.name;
            else if (!entry.name.endsWith(fn.name)) entry.name += fn.name;
          }
          if (typeof fn.arguments === 'string') entry.arguments += fn.arguments;
          tcMap.set(idx, entry);
        }
      }
      if (gotToken) {
        if (!firstTokenAt) firstTokenAt = Date.now();
        streamedTokens++;
        reportProgress();
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        handleData(line.slice(5).trim());
      }
    }
    if (buf.trim().startsWith('data:')) handleData(buf.trim().slice(5).trim());

    return {
      content, toolCalls: normalizeToolCalls(tcMap), finishReason, usage, reasoning,
      timing: { startAt: reqStart, firstTokenAt: firstTokenAt || reqStart, endAt: Date.now(), streamedTokens },
    };
  } catch (e) {
    if (signal && signal.aborted) throw makeError('已取消', 'ABORTED');
    if (e && e.code && ['ABORTED', 'TIMEOUT', 'HTTP', 'NETWORK', 'CONFIG'].includes(e.code)) throw e;
    throw makeError(`读取模型响应失败：${e && e.message ? e.message : e}`, 'STREAM');
  } finally {
    cleanup();
  }
}

module.exports = { chatCompletion, normalizeUsage };
