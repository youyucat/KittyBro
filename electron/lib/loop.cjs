/* 通用 Agent 循环：模型 → 工具调用 → 结果回传 → 继续，直到最终回答或达到步数上限。 */
const { chatCompletion } = require('./llm.cjs');

/* 有状态/会话类工具即使风险为 low 也不并行（避免并发打开探针/串口或互相等待） */
const NON_PARALLEL_TOOLS = new Set([
  'target_connect', 'target_disconnect', 'target_control', 'target_memory_write',
  'rtt_start', 'rtt_stop', 'rtt_write', 'serial_open', 'serial_close', 'serial_write',
  'wait_serial', 'run_command', 'build_project', 'diagnose_build', 'flash_firmware', 'ask_user',
  'git_commit', 'git_clone',
]);

function truncateForContext(text, max) {
  const s = String(text == null ? '' : text);
  return s.length > max ? s.slice(0, max) + `…（已截断，共 ${s.length} 字符）` : s;
}

/* 写入跨轮记忆前压缩工具参数（避免 write_file 大段内容占满记忆） */
function compactArgsForMemory(args) {
  if (!args || typeof args !== 'object') return '';
  const clone = {};
  for (const [k, v] of Object.entries(args)) {
    if (['content', 'new_string', 'old_string', 'patch', 'data'].includes(k) && typeof v === 'string') clone[k] = `<${v.length} chars>`;
    else if (typeof v === 'string') clone[k] = v.length > 90 ? v.slice(0, 90) + '…' : v;
    else clone[k] = v;
  }
  let s = '';
  try { s = JSON.stringify(clone); } catch (_e) { s = ''; }
  return s.length > 240 ? s.slice(0, 240) + '…' : s;
}

function excerptForMemory(text, max) {
  const s = String(text == null ? '' : text).replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

/* 从工具返回中提取关键摘录：压缩旧结果时保留核心内容，避免模型因丢失细节反复读取同一文件/文档 */
function digestToolResult(name, rawText) {
  const text = String(rawText == null ? '' : rawText);
  let obj = null;
  try { obj = JSON.parse(text); } catch (_e) { obj = null; }
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    if (obj.path && typeof obj.content === 'string') {
      const s = Number(obj.start_line) || 1;
      const e = s + (Number(obj.returned_lines) || 0) - 1;
      return `读取 ${obj.path}（第 ${s}~${e} 行 / 共 ${obj.total_lines || '?'} 行）\n${obj.content.slice(0, 3200)}`;
    }
    if (Array.isArray(obj.matches)) {
      const lines = obj.matches.slice(0, 24).map((m) => `${m.file || ''}:${m.line || ''} ${String(m.text || '').slice(0, 160)}`).join('\n');
      return `搜索「${obj.query || ''}」命中 ${obj.matches.length} 处${obj.truncated ? '（已截断）' : ''}\n${lines}`;
    }
    if (typeof obj.stdout === 'string' && obj.exitCode !== undefined) {
      const out = [obj.stdout, obj.stderr].filter(Boolean).join('\n');
      return `命令输出（退出码 ${obj.exitCode}）：\n${out.slice(0, 2400)}`;
    }
    if (typeof obj.text === 'string') {
      return `${obj.title || obj.url || ''}\n${obj.text.slice(0, 2800)}`.trim();
    }
    if (Array.isArray(obj.results)) {
      const lines = obj.results.slice(0, 8).map((r) => `${r.title || ''} ${r.url || ''}\n  ${String(r.snippet || '').slice(0, 140)}`).join('\n');
      return `搜索结果：\n${lines}`;
    }
    if (Array.isArray(obj.entries)) {
      const lines = obj.entries.slice(0, 60).map((e) => `${e.name || e.path || ''}${e.isDir ? '/' : ''}`).join('  ');
      return `目录 ${obj.base || '.'}：${lines}`;
    }
  }
  return text.slice(0, 2600);
}

function canonicalArgs(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalArgs).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonicalArgs(v[k])).join(',') + '}';
}

function toOpenAiTools(list) {
  return (list || []).map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: String(t.description || '').slice(0, 1024),
      parameters: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
    },
  }));
}

/* 上下文压缩：较早的工具结果只保留摘要，最近 keep 条保留全文。
 * 每次模型调用都会重发全部历史，压缩旧结果可显著减少输入 token（省钱）而不丢关键线索。 */
function compactToolResults(messages, records, keep, minChars, digestChars) {
  const keepN = keep === undefined ? 6 : keep;
  const minLen = minChars === undefined ? 400 : minChars;
  const dMax = digestChars === undefined ? 1000 : digestChars;
  let saved = 0;
  if (records.length <= keepN) return saved;
  const oldCount = records.length - keepN;
  for (let i = 0; i < oldCount; i++) {
    const rec = records[i];
    const msg = messages[rec.index];
    if (!msg || msg.role !== 'tool') continue;
    const content = String(msg.content || '');
    if (content.length <= minLen) continue;
    if (content.includes('"_compacted":true')) continue;
    // 保留关键摘录（读取到的行/搜索结果/网页正文/命令输出），压缩后仍能复用，避免重复 read_file
    const digest = String(rec.digest || '').slice(0, dMax);
    const replacement = JSON.stringify({
      _compacted: true,
      note: '较早的工具结果已压缩以节省上下文；以下保留关键摘录，请直接复用，不要重复读取相同文件/区间或重复确认已得结论。确需未展示的细节时只读取缺失范围。',
      summary: rec.summary || '',
      digest,
      original_chars: content.length,
    });
    msg.content = replacement;
    saved += Math.max(0, content.length - replacement.length);
  }
  return saved;
}

/* 历史上下文预算：单条过长先截头留尾，再按总字符预算从最新往前保留。
 * 避免长会话每轮重复发送大量旧回复（省钱），同时保留最近上下文。 */
function trimHistory(history, budgetChars, maxMessageChars) {
  const budget = Math.max(2000, Number(budgetChars) || 20000);
  const perMax = Math.max(500, Number(maxMessageChars) || 4000);
  const items = [];
  for (const m of (history || [])) {
    const raw = String(m && m.text != null ? m.text : '');
    if (!raw.trim()) continue;
    let text = raw;
    if (text.length > perMax) {
      const head = perMax - 900;
      const tail = 800;
      text = text.slice(0, head) + `\n…（历史消息过长，已省略 ${text.length - head - tail} 字符）…\n` + text.slice(-tail);
    }
    items.push({ role: m.role, content: text });
  }
  let used = 0;
  const kept = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const len = items[i].content.length;
    if (kept.length && used + len > budget) break;
    kept.push(items[i]);
    used += len;
  }
  kept.reverse();
  return kept;
}

function createAgentLoop(deps) {
  const {
    getConfig, getHistory, getSystemPrompt, listTools, callTool,
    askApproval, classifyRisk, approvalSummary, emitDelta, emitStatus, addAssistantMessage,
    addReasoningMessage, emitReasoning, emitProgress, addMemoryMessage, summarizeTool, getToolStats, getSessionId, getRuntimeContext,
  } = deps;

  let current = null;
  let runCounter = 0;

  function abort() {
    if (!current) return false;
    try { current.controller.abort(); } catch (_e) { /* ignore */ }
    return true;
  }
  function isRunning() { return !!current; }

  async function run(userText) {
    if (current) return { ok: false, error: 'Agent 正在运行中，请先停止当前任务' };
    const cfg = getConfig();
    // 上下文预算自适应：大上下文模型（如 1M）保留更多历史消息与工具结果，避免频繁压缩导致反复重读同一文件
    const activeModel = (cfg.models || []).find((m) => m.id === cfg.activeModelId) || (cfg.models || []).find((m) => m.active) || (cfg.models || [])[0] || null;
    const ctxLen = Math.max(8000, Number(cfg.contextLength || (activeModel && activeModel.contextLength) || 0) || 128000);
    const bigCtx = ctxLen >= 400000;
    const histBudget = Number(cfg.historyBudgetChars) || Math.min(150000, Math.max(20000, Math.round(ctxLen * 0.3)));
    const histMsgMax = Number(cfg.historyMessageMaxChars) || Math.min(10000, Math.max(4000, Math.round(histBudget / 14)));
    const toolKeepN = Number(cfg.toolKeepResults) > 0 ? Number(cfg.toolKeepResults) : (bigCtx ? 20 : ctxLen >= 200000 ? 12 : 6);
    const toolDigestChars = bigCtx ? 6000 : ctxLen >= 200000 ? 3000 : 1400;
    // 仅在请求总字符接近上下文预算时才压缩旧工具结果；大上下文（如 1M）常规任务不压缩，保持前缀稳定以命中提示缓存
    const ctxCharsBudget = Math.min(2400000, Math.max(120000, Math.round(ctxLen * 3.2 * 0.55)));
    const toolResultMaxChars = bigCtx ? 48000 : 16000;
    const runId = ++runCounter;
    let chatSessionId = '';
    try { chatSessionId = getSessionId ? String(getSessionId() || '') : ''; } catch (_e) { /* ignore */ }
    const controller = new AbortController();
    current = { runId, controller };

    const emit = (delta) => { try { emitDelta(runId, delta); } catch (_e) { /* ignore */ } };
    const status = (st) => { try { emitStatus({ ...st, runId }); } catch (_e) { /* ignore */ } };
    let step = 0;
    const runStartedAt = Date.now();
    const toolTrace = [];
    let memorySaved = false;
    const persistMemory = () => {
      if (memorySaved || !toolTrace.length || !addMemoryMessage) return;
      memorySaved = true;
      try {
        const reqBrief = String(userText || '').replace(/\s+/g, ' ').slice(0, 160);
        const lines = toolTrace.slice(-36).map((t, i) => `${i + 1}. ${t.tool}(${t.args || ''}) => ${t.summary || 'ok'}${t.excerpt ? '\n   结果摘录: ' + t.excerpt : ''}`);
        let body = lines.join('\n');
        if (body.length > 6500) body = body.slice(0, 6500) + '\n…（记忆已截断）';
        addMemoryMessage(`【第 ${step} 步任务】用户请求：${reqBrief}\n${body}`);
      } catch (_e) { /* ignore */ }
    };
    const abortRun = () => { persistMemory(); return { ok: true, aborted: true, text: '' }; };

    try {
      status({ state: 'thinking' });
      const allHistory = getHistory() || [];
      // 跨轮记忆：之前轮次自动保存的工具调用与结果摘要，附到系统提示里，避免下一轮重复查同一处
      const memoryMsgs = allHistory.filter((m) => m && m.role === 'memory' && String(m.text || '').trim()).slice(-2);
      const rawHistory = allHistory
        .filter((m) => m && (m.role === 'user' || (m.role === 'assistant' && !m.intermediate)) && String(m.text || '').trim())
        .slice(-28);
      const history = trimHistory(rawHistory, histBudget, histMsgMax);
      const memoryBlock = memoryMsgs.length
        ? '# 会话记忆（之前轮次实际执行过的工具与关键结果）\n'
          + memoryMsgs.map((m) => String(m.text || '').slice(0, 4000)).join('\n---\n')
          + '\n说明：上面是之前轮次真实工具返回的结论；若用户未要求修改或刷新，不要重复 read_file / search_text / list_dir 同一个位置，直接复用已有结论；只有需要最新精确内容或怀疑文件已变化时才重新调用工具。'
        : '';
      // 用户只说“继续/接着”时：明确要求模型沿着上次停下的位置续做，而不是从最初请求重头开始
      const isContinuation = /^(请|你|帮我)?\s*(继续|接着|往下|续上|continue|resume|go\s*on)[^\n]{0,12}$/i.test(String(userText || '').trim());
      let resumeBlock = '';
      if (isContinuation) {
        const hasInterrupted = memoryMsgs.some((m) => String(m.text || '').includes('【中断恢复】'));
        resumeBlock = hasInterrupted
          ? '# 中断恢复（最高优先级）\n用户本轮说「继续」，而上一轮任务是在工具执行中被应用关闭/中断的。请严格从被中断的工具步骤接着做：先检查现场确认该步骤是否已完成，已完成则跳过，未完成或结果未知再重试，然后继续剩余步骤；不要回到最初请求重写已经完成的代码，也不要重复已完成的工具步骤。'
          : '# 继续上一轮任务\n用户本轮说「继续」：请基于对话历史和上面的会话记忆，从上次停下的步骤继续完成原任务，不要从最初请求重头开始，也不要重复已经完成的步骤。';
      }
      let runtimeContext = '';
      try { runtimeContext = typeof getRuntimeContext === 'function' ? String(getRuntimeContext() || '') : ''; } catch (_e) { runtimeContext = ''; }
      const dynamicContext = [runtimeContext, memoryBlock, resumeBlock].filter(Boolean).join('\n\n');
      // 前缀缓存优化：system + tools 保持稳定，把会变化的会话记忆/恢复指令附在最后一条 user 消息里，
      // 避免 system prompt 每轮变化导致整段前缀缓存失效（显著省 token / 提速）。
      const messages = [{ role: 'system', content: getSystemPrompt({ config: cfg }) }];
      for (const m of history) messages.push({ role: m.role, content: m.content });
      if (!messages.some((m) => m.role === 'user' && m.content === userText)) {
        messages.push({ role: 'user', content: String(userText) });
      }
      if (dynamicContext) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === 'user') {
            messages[i].content = `${messages[i].content}\n\n${dynamicContext}`;
            break;
          }
        }
      }

      const startStats = getToolStats ? getToolStats() : { calls: 0, cacheHits: 0, savedChars: 0 };
      const toolRecords = [];
      let toolCallsCount = 0;
      let compactedChars = 0;
      let finalText = '';
      let streamed = false;
      const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_cache_hit_tokens: 0 };
      let usageSeen = false;
      // 生成速度统计（用于底部状态栏显示 token/s）
      let outputTokens = 0;
      let genMs = 0;
      // 当前上下文占用：取最近一次模型请求的 prompt_tokens（不是多步累计值）
      let liveContextTokens = 0;
      // 重复调用 / 重复读取抑制：同一任务内相同只读调用且期间无修改时提示模型直接复用
      const READONLY_REPEATABLE = new Set([
        'read_file', 'search_text', 'list_dir', 'workspace_info', 'project_overview', 'code_map', 'chip_info',
        'list_skills', 'read_skill', 'get_project_guide', 'git_status', 'git_diff', 'list_artifacts', 'inspect_artifact',
      ]);
      const MUTATION_TOOLS = new Set([
        'edit_file', 'write_file', 'restore_backup', 'run_command', 'build_project', 'flash_firmware', 'git_commit',
        'git_clone', 'init_project_protocol', 'project_update', 'serial_write', 'target_memory_write', 'rtt_write',
        'ioc_apply', 'ioc_restore',
      ]);
      const callSeen = new Map();
      const readPathEpoch = new Map();
      const readRanges = new Map();
      const skippedReadKeys = new Set();
      let mutationEpoch = 0;
      let planActive = false;
      let planIdleSteps = 0;
      // 接口未返回 usage 时的估算累计（多步累加），保证底部 Token 统计不会是 0
      const estUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_cache_hit_tokens: 0 };
      const recordToolResult = ({ name, args, id, rawText, summary }) => {
        const key = `${name}|${canonicalArgs(args)}`;
        const prev = callSeen.get(key);
        let reminder = '';
        if (prev && READONLY_REPEATABLE.has(name) && prev.epoch === mutationEpoch) {
          reminder += `\n\n[重复调用提示] 你在第 ${prev.step} 步已用相同参数调用过 ${name}，期间文件未修改，结果完全相同。请直接使用以上结果继续，不要再次读取同一内容。`;
        }
        if (name === 'read_file' && args && args.path && READONLY_REPEATABLE.has(name)) {
          const pathKey = String(args.path);
          const last = readPathEpoch.get(pathKey);
          const rangeRec = readRanges.get(pathKey);
          const covered = rangeRec && rangeRec.epoch === mutationEpoch ? rangeRec.ranges : [];
          if (!prev && last !== undefined && last === mutationEpoch) {
            const desc = covered.length ? `（已读行：${covered.slice(-10).map(([s, e]) => `${s}-${e}`).join('、')}）` : '';
            reminder += `\n\n[已读提示] 文件 ${pathKey} 在本次任务中已读取过且未被修改${desc}；请直接复用已有内容，确需补充时只读取尚未覆盖的区间，不要重复读取相同行。`;
          }
          try {
            const o = JSON.parse(rawText);
            const s = Number(o && o.start_line) || 1;
            const e = s + (Number(o && o.returned_lines) || 0) - 1;
            if (e >= s) {
              const next = (rangeRec && rangeRec.epoch === mutationEpoch ? rangeRec.ranges : []).concat([[s, e]]);
              const total = Number(o && o.total_lines) || (rangeRec && rangeRec.total_lines) || 0;
              readRanges.set(pathKey, { epoch: mutationEpoch, ranges: next.slice(-40), total_lines: total });
            }
          } catch (_e) { /* ignore */ }
          readPathEpoch.set(pathKey, mutationEpoch);
        }
        callSeen.set(key, { step, epoch: mutationEpoch });
        if (MUTATION_TOOLS.has(name)) mutationEpoch++;
        // 执行计划同步提醒：创建了未完成计划后，长时间不更新则提醒模型调用 update_plan 保持面板实时
        if (name === 'update_plan') {
          const sts = args && Array.isArray(args.steps) ? args.steps : [];
          planActive = sts.some((x) => x && x.status !== 'completed');
          planIdleSteps = 0;
        } else if (planActive) {
          planIdleSteps++;
          if (planIdleSteps >= 6) {
            reminder += `\n\n[计划同步提示] 当前执行计划已连续 ${planIdleSteps} 步未更新；请调用 update_plan 把已完成步骤标为 completed、当前步骤标为 in_progress（只保留一个 in_progress），让界面执行计划实时反映进度。`;
            planIdleSteps = 0;
          }
        }
        const modelText = String(rawText || '') + reminder;
        const digest = digestToolResult(name, rawText);
        toolRecords.push({ index: messages.length, step, summary: String(summary || '').slice(0, 220), digest });
        toolTrace.push({ tool: name, args: compactArgsForMemory(args), summary: String(summary || '').slice(0, 160), excerpt: excerptForMemory(rawText, 600) });
        messages.push({ role: 'tool', tool_call_id: id, content: truncateForContext(modelText, toolResultMaxChars) });
      };
      // 重复读取保护：同一文件区间在本次任务中已读过且未修改、且上下文尚未压缩时，直接复用上方已有内容（第一次提示，再次坚持则放行）
      const callToolWithGuard = async (name, args) => {
        if (name === 'read_file' && args && args.path && compactedChars === 0) {
          const pathKey = String(args.path);
          const rec = readRanges.get(pathKey);
          if (rec && rec.epoch === mutationEpoch && Array.isArray(rec.ranges) && rec.ranges.length) {
            const start = Math.max(1, Number(args.start_line) || 1);
            const maxLines = Math.min(Math.max(Number(args.max_lines) || 200, 1), 600);
            const total = Number(rec.total_lines) || 0;
            const end = start + maxLines - 1;
            const actualEnd = total > 0 ? Math.min(end, total) : end;
            const actualStart = total > 0 ? Math.min(start, total) : start;
            const covered = rec.ranges.some(([s, e]) => actualStart >= s && actualEnd <= e);
            const key = `${pathKey}|${start}|${maxLines}`;
            if (covered && !skippedReadKeys.has(key)) {
              skippedReadKeys.add(key);
              return {
                ok: true, path: pathKey, start_line: actualStart,
                returned_lines: Math.max(0, actualEnd - actualStart + 1), total_lines: total || undefined, truncated: false,
                _already_read: true,
                note: `该文件区间（第 ${actualStart}~${actualEnd} 行）已在本次任务中读取过且文件未修改，内容就在上方对话里；请直接复用，不要重复读取。`,
              };
            }
          }
        }
        return await callTool(name, args);
      };

      // 不设步数上限：一直执行到模型给出最终回答、用户点击停止或发生错误
      while (true) {
        if (controller.signal.aborted) return abortRun();
        step++;
        if (step > 1 && toolRecords.length > toolKeepN) {
          // 只在总字符接近上下文预算时才压缩旧结果（保持前缀稳定、提升缓存命中；大上下文下通常不触发）
          let totalChars = 0;
          for (const m of messages) totalChars += String(m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
          if (totalChars > ctxCharsBudget) {
            const prevStepCount = toolRecords.filter((r) => r.step === step - 1).length;
            compactedChars += compactToolResults(messages, toolRecords, Math.max(toolKeepN, prevStepCount + 3), 800, toolDigestChars);
          }
        }
        status({ state: 'thinking', step });
        let stepReasoning = '';
        const stepStartedAt = Date.now();
        let liveChunks = 0;
        let lastLiveEmit = 0;
        // 每步重新生成工具列表：构建/连接探针/RTT 后，新的可用工具（如 ELF 分析、target_*、rtt_*）会立即出现
        const stepTools = toOpenAiTools(listTools());
        const res = await chatCompletion({
          config: cfg, messages, tools: stepTools, signal: controller.signal, sessionId: chatSessionId,
          onDelta: (text) => { streamed = true; emit(text); },
          onReasoning: (text) => { stepReasoning += text; if (emitReasoning) emitReasoning(runId, text); },
          onProgress: (p) => {
            if (!emitProgress || !p) return;
            const now = Date.now();
            if (now - lastLiveEmit < 250) return;
            lastLiveEmit = now;
            liveChunks = Number(p.streamedTokens) || liveChunks;
            try { emitProgress(runId, { step, tokens: liveChunks, tokensPerSec: Number(p.tokensPerSec) || 0, elapsedMs: Number(p.elapsedMs) || 0 }); } catch (_e) { /* ignore */ }
          },
        });
        if (res && res.usage) {
          usageSeen = true;
          for (const k of Object.keys(usage)) {
            const v = Number(res.usage[k]);
            if (Number.isFinite(v)) usage[k] += v;
          }
        }
        const timing = res && res.timing;
        const stepGenMs = timing ? Math.max(1, timing.endAt - timing.startAt) : Math.max(1, Date.now() - stepStartedAt);
        genMs += stepGenMs;
        const completionExact = res && res.usage && Number.isFinite(Number(res.usage.completion_tokens)) ? Number(res.usage.completion_tokens) : 0;
        outputTokens += completionExact > 0 ? completionExact : ((timing && timing.streamedTokens) || liveChunks || 0);
        // 推理内容单独落盘（界面展示为可折叠的「思考」），不混入最终回答
        const reasoningText = String((res && res.reasoning) || stepReasoning || '').trim();
        // Token 估算：接口未返回 usage（或 usage 全为 0）时按本次请求字符数估算并累计
        try {
          const promptChars = messages.reduce((n, m) => n + String(m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
          const completionChars = String((res && res.content) || '').length + reasoningText.length;
          const estPrompt = Math.ceil(promptChars / 3.4);
          const estCompletion = Math.max(Math.ceil(completionChars / 2.2), (timing && timing.streamedTokens) || liveChunks || 0);
          estUsage.prompt_tokens += estPrompt;
          estUsage.completion_tokens += estCompletion;
          estUsage.total_tokens += estPrompt + estCompletion;
          // 上下文占用 = 本次请求的 prompt 大小（优先用服务返回的 prompt_tokens，避免估算偏差）
          const exactPrompt = res && res.usage && Number(res.usage.prompt_tokens) > 0 ? Number(res.usage.prompt_tokens) : 0;
          liveContextTokens = exactPrompt > 0 ? exactPrompt : estPrompt;
        } catch (_e) { /* ignore */ }
        // 运行中实时推送累计 Token 用量（每步完成即更新，底部状态栏不再一直显示 0）
        try {
          if (emitProgress) {
            const exactNow = usageSeen && (Number(usage.prompt_tokens) > 0 || Number(usage.completion_tokens) > 0 || Number(usage.total_tokens) > 0);
            const liveUsage = exactNow ? { ...usage } : { ...estUsage };
            emitProgress(runId, {
              step, elapsedMs: Date.now() - runStartedAt,
              liveStats: {
                steps: step, toolCalls: toolCallsCount, cacheHits: 0, savedChars: 0, compactedChars, modelMs: genMs,
                ...(outputTokens > 0 ? { outputTokens } : {}),
                ...(liveContextTokens > 0 ? { contextTokens: liveContextTokens } : {}),
                usage: liveUsage,
                ...(exactNow ? {} : { usageEstimated: true }),
              },
            });
          }
        } catch (_e) { /* ignore */ }
        if (reasoningText && addReasoningMessage) {
          try { addReasoningMessage(reasoningText, step); } catch (_e) { /* ignore */ }
        }
        const toolCalls = (res && res.toolCalls) || [];
        const stepContent = String((res && res.content) || '');
        if (!toolCalls.length) {
          finalText = stepContent;
          break;
        }
        // 伴随工具调用的过程说明单独保存，最终回答另存，避免多步文本混在一起
        if (stepContent.trim() && addAssistantMessage) {
          try { addAssistantMessage(stepContent, { intermediate: true, step }); } catch (_e) { /* ignore */ }
        }
        messages.push({
          role: 'assistant',
          content: stepContent,
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id, type: 'function',
            function: { name: tc.name, arguments: tc.arguments || '{}' },
          })),
        });

        // 解析本轮全部工具调用；若整轮都是互不依赖的低风险只读工具，则并行执行（省时）
        const parsedCalls = toolCalls.map((tc) => {
          let args = {};
          try { args = tc.arguments ? JSON.parse(tc.arguments) : {}; } catch (_e) { args = {}; }
          const risk = classifyRisk ? classifyRisk(tc.name, args) : 'medium';
          return { tc, args, risk };
        });
        const canParallel = parsedCalls.length > 1 && parsedCalls.every((p) => p.risk === 'low' && !NON_PARALLEL_TOOLS.has(p.tc.name));

        if (canParallel) {
          const outputs = await Promise.all(parsedCalls.map(async (p) => {
            try {
              const out = await callToolWithGuard(p.tc.name, p.args);
              return { ok: true, out, text: typeof out === 'string' ? out : JSON.stringify(out) };
            } catch (e) {
              const errObj = { ok: false, error: String(e && e.message ? e.message : e) };
              return { ok: false, out: errObj, text: JSON.stringify(errObj) };
            }
          }));
          if (controller.signal.aborted) return abortRun();
          parsedCalls.forEach((p, i) => {
            const o = outputs[i];
            toolCallsCount++;
            let summary = '';
            try { summary = summarizeTool ? summarizeTool(p.tc.name, p.args, o.out) : ''; } catch (_e) { summary = ''; }
            recordToolResult({ name: p.tc.name, args: p.args, id: p.tc.id, rawText: o.text, summary });
          });
        } else {
          for (const p of parsedCalls) {
            const { tc, args, risk } = p;
            if (controller.signal.aborted) return abortRun();
            const perm = cfg.permission || (cfg.approvalMode === 'auto' ? 'full' : 'safe');
            let allowed = true;
            let deniedReason = '';
            if (perm === 'readonly' && risk !== 'low') {
              allowed = false;
              deniedReason = `当前为只读模式，工具 ${tc.name}（风险等级 ${risk}）未执行；请用户把权限切到「安全模式」或「允许完全访问」后再试。`;
            } else if (perm === 'safe' && risk === 'high') {
              status({ state: 'waiting_approval', tool: tc.name });
              try {
                allowed = await askApproval({
                  tool: tc.name, args, risk,
                  summary: approvalSummary ? approvalSummary(tc.name, args) : tc.name,
                  runId,
                });
              } catch (_e) { allowed = false; }
              if (controller.signal.aborted) return abortRun();
              status({ state: 'thinking', step });
            }
            let resultText;
            let resultObj = null;
            if (!allowed) {
              resultObj = { ok: false, error: deniedReason || '用户在界面拒绝了该操作，未执行', denied: true };
              resultText = JSON.stringify(resultObj);
            } else {
              try {
                const out = await callToolWithGuard(tc.name, args);
                resultObj = out;
                resultText = typeof out === 'string' ? out : JSON.stringify(out);
              } catch (e) {
                resultObj = { ok: false, error: String(e && e.message ? e.message : e) };
                resultText = JSON.stringify(resultObj);
              }
            }
            toolCallsCount++;
            let summary = '';
            try { summary = summarizeTool ? summarizeTool(tc.name, args, resultObj) : ''; } catch (_e) { summary = ''; }
            recordToolResult({ name: tc.name, args, id: tc.id, rawText: resultText, summary });
            if (controller.signal.aborted) return abortRun();
          }
        }
      }

      const clean = String(finalText || '').trim();
      if (clean) {
        if (!streamed) emit(clean);
        addAssistantMessage(clean);
      }
      // 保存跨轮记忆（工具调用 + 结果摘录），供下一句对话复用，避免重复查询
      persistMemory();
      const endStats = getToolStats ? getToolStats() : startStats;
      const tokensPerSec = outputTokens > 0 && genMs > 0 ? Math.round((outputTokens / (genMs / 1000)) * 10) / 10 : undefined;
      // usage 兜底：服务未返回 usage 或值全为 0 时使用估算累计，保证底部 Token 统计可用
      let finalUsage = null;
      let usageEstimated = false;
      const exactOk = usageSeen && (Number(usage.prompt_tokens) > 0 || Number(usage.completion_tokens) > 0 || Number(usage.total_tokens) > 0);
      if (exactOk) {
        finalUsage = { ...usage };
        if (!(Number(finalUsage.completion_tokens) > 0) && outputTokens > 0) finalUsage.completion_tokens = outputTokens;
        if (!(Number(finalUsage.total_tokens) > 0)) finalUsage.total_tokens = (Number(finalUsage.prompt_tokens) || 0) + (Number(finalUsage.completion_tokens) || 0);
        if (finalUsage.prompt_cache_hit_tokens === undefined) finalUsage.prompt_cache_hit_tokens = 0;
      } else if (estUsage.prompt_tokens > 0 || estUsage.completion_tokens > 0) {
        finalUsage = { ...estUsage };
        usageEstimated = true;
      }
      const stats = {
        steps: step,
        toolCalls: toolCallsCount,
        cacheHits: Math.max(0, (endStats.cacheHits || 0) - (startStats.cacheHits || 0)),
        savedChars: Math.max(0, (endStats.savedChars || 0) - (startStats.savedChars || 0)),
        compactedChars,
        ...(outputTokens > 0 ? { outputTokens, modelMs: genMs } : {}),
        ...(tokensPerSec ? { tokensPerSec } : {}),
        ...(liveContextTokens > 0 ? { contextTokens: liveContextTokens } : {}),
        ...(finalUsage ? { usage: finalUsage, ...(usageEstimated ? { usageEstimated: true } : {}) } : {}),
      };
      status({ state: 'done', text: clean, steps: step, stats });
      return { ok: true, text: clean, steps: step, stats };
    } catch (e) {
      if (controller.signal.aborted || (e && e.code === 'ABORTED')) {
        status({ state: 'done', aborted: true, text: '' });
        return abortRun();
      }
      persistMemory();
      const msg = `模型调用失败：${e && e.message ? e.message : e}`;
      status({ state: 'error', error: msg });
      return { ok: false, error: msg };
    } finally {
      current = null;
    }
  }

  return { run, abort, isRunning };
}

module.exports = { createAgentLoop, truncateForContext, compactToolResults, trimHistory };
