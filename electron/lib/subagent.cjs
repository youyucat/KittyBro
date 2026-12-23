/* 只读子代理：独立上下文完成调查/审查/证据收集，只把结论返回主对话（省主上下文 token、减少串扰）。
 * 所有子代理仅允许只读工具（不改工程/不烧录/不写串口/不提交 Git）。 */
const { chatCompletion } = require('./llm.cjs');

const ROLE_TOOLS = {
  explorer: ['project_overview', 'workspace_info', 'list_dir', 'read_file', 'search_text', 'code_map', 'chip_info', 'register_lookup', 'register_read', 'schematic_analyze', 'schematic_review', 'board_config', 'ioc_inspect', 'ioc_plan', 'firmware_doctor', 'list_skills', 'read_skill', 'get_project_guide', 'git_status', 'git_diff', 'debug_script_list', 'debug_script_get', 'memory', 'web_search', 'web_fetch', 'semantic_query', 'impact_analysis', 'active_implementation', 'test_plan_validate', 'test_report', 'skill_lint'],
  reviewer: ['project_overview', 'workspace_info', 'code_map', 'search_text', 'read_file', 'analyze_memory', 'static_check', 'config_audit', 'linker_audit', 'stack_usage', 'vector_table', 'symbol_lookup', 'diagnose_fault', 'backtrace_decode', 'chip_info', 'firmware_doctor', 'ioc_inspect', 'ioc_plan', 'schematic_review', 'list_artifacts', 'inspect_artifact', 'git_status', 'git_diff', 'memory', 'web_search', 'web_fetch', 'semantic_query', 'impact_analysis', 'active_implementation', 'test_plan_validate', 'test_report', 'skill_lint'],
  debugger: ['project_overview', 'code_map', 'search_text', 'read_file', 'serial_list_ports', 'serial_recent', 'probe_list', 'target_info', 'target_registers', 'target_memory', 'register_lookup', 'register_read', 'firmware_doctor', 'diagnose_fault', 'backtrace_decode', 'debug_script_list', 'debug_script_get', 'rtt_read', 'git_status', 'git_diff', 'memory', 'web_search', 'web_fetch', 'semantic_query', 'impact_analysis', 'active_implementation', 'test_plan_validate', 'test_report', 'skill_lint'],
  general: ['project_overview', 'workspace_info', 'list_dir', 'read_file', 'search_text', 'code_map', 'chip_info', 'register_lookup', 'register_read', 'schematic_analyze', 'schematic_review', 'board_config', 'ioc_inspect', 'ioc_plan', 'firmware_doctor', 'analyze_memory', 'static_check', 'config_audit', 'linker_audit', 'stack_usage', 'vector_table', 'symbol_lookup', 'diagnose_fault', 'backtrace_decode', 'list_artifacts', 'inspect_artifact', 'serial_list_ports', 'serial_recent', 'probe_list', 'target_info', 'target_registers', 'target_memory', 'rtt_read', 'debug_script_list', 'debug_script_get', 'list_skills', 'read_skill', 'get_project_guide', 'git_status', 'git_diff', 'memory', 'web_search', 'web_fetch', 'semantic_query', 'impact_analysis', 'active_implementation', 'test_plan_validate', 'test_report', 'skill_lint'],
};

const ROLE_PROMPT = {
  explorer: '只读代码/工程探索子代理：用 project_overview / code_map / search_text / read_file / schematic / register 等工具快速定位事实；不要修改任何文件。',
  reviewer: '只读审查子代理：从内存账、静态风险、配置/链接/向量表/栈、git diff 等角度审查工程与改动；不要修改任何文件或执行构建/烧录。',
  debugger: '只读调试辅助子代理：基于最近串口日志、探针只读查询、故障寄存器/回溯解码收集证据；不要发送串口命令、不要写内存、不要烧录。',
  general: '通用只读分析子代理：只使用提供的只读工具查证问题；不要修改工程、不要执行构建/烧录/串行写操作。',
};

function clip(s, max) {
  const t = String(s == null ? '' : s);
  return t.length > max ? t.slice(0, max) + `…（截断，共 ${t.length} 字符）` : t;
}

function createSubagentRunner({ getConfig, tools, classifyRisk }) {
  return async function runSubagent(input) {
    const i = input || {};
    const role = String(i.role || 'general').toLowerCase();
    const roleKey = ROLE_TOOLS[role] ? role : 'general';
    const task = String(i.task || '').trim();
    if (!task) return { ok: false, error: '缺少子任务描述 task' };
    const cfg = getConfig ? getConfig() : null;
    if (!cfg || !cfg.model || !cfg.baseUrl) return { ok: false, error: '模型未配置，无法运行子代理' };
    const maxSteps = Math.max(1, Math.min(16, Number(i.max_steps) || 8));
    const allow = new Set(ROLE_TOOLS[roleKey]);
    // 只把当前实际可用（动态隐藏后）的只读工具交给子代理
    const visible = (tools.listForModel ? tools.listForModel() : []).filter((d) => allow.has(d.name) && !String(d.name).startsWith('mcp__'));
    const apiTools = visible.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: String(t.description || '').slice(0, 900),
        parameters: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
      },
    }));
    const messages = [
      {
        role: 'system',
        content: `你是 KittyBro 的只读子代理（role=${roleKey}）。${ROLE_PROMPT[roleKey]}
任务由主 Agent 分配。要求：
- 只使用可用只读工具查证，禁止修改文件/执行破坏性命令/烧录/写串口/写内存/提交 git。
- 同一工具不要重复相同参数；同一文件/事实只查一次，已确认的结论直接复用，不要反复验证；优先一次拿全的结构化工具（project_overview / code_map / search_text / read_file）。
- 达到步数上限前（最后 1~2 步）必须输出已有结论，不要空手结束。
- 中文输出精炼证据报告（不超过 1500 字）：结论 + 关键证据（文件:行/工具摘要/数据，标注 [实测]/[理论]/[待实测]）+ 未确认点/建议主代理下一步。
- 不编造事实；找不到就说明缺什么。`,
      },
      { role: 'user', content: task },
    ];
    const used = [];
    const trace = [];
    let lastText = '';
    try {
      for (let step = 1; step <= maxSteps; step++) {
        const res = await chatCompletion({
          config: cfg, messages, tools: apiTools, sessionId: `subagent-${roleKey}`,
        });
        const text = String((res && res.content) || '').trim();
        const calls = (res && res.toolCalls) || [];
        if (text) lastText = text;
        if (!calls.length) {
          return { ok: true, role: roleKey, summary: clip(text || lastText, 6000), steps: step, tools_used: Array.from(new Set(used)) };
        }
        if (text) messages.push({ role: 'assistant', content: text, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } })) });
        else messages.push({ role: 'assistant', content: '', tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } })) });
        for (const c of calls) {
          let args = {};
          try { args = c.arguments ? JSON.parse(c.arguments) : {}; } catch (_e) { args = {}; }
          const name = c.name;
          let out;
          if (!allow.has(name) || String(name).startsWith('mcp__')) {
            out = { ok: false, error: `子代理不允许调用工具 ${name}（只读白名单）` };
          } else {
            try {
              out = await tools.run(name, args);
              used.push(name);
              let sum = '';
              try { sum = tools.summarize(name, out); } catch (_e) { sum = ''; }
              trace.push(`${name}(${JSON.stringify(args).slice(0, 120)}) => ${String(sum || '').slice(0, 140)}`);
            } catch (e) {
              out = { ok: false, error: String(e && e.message ? e.message : e) };
            }
          }
          let outText = typeof out === 'string' ? out : JSON.stringify(out);
          messages.push({ role: 'tool', tool_call_id: c.id, content: clip(outText, 5000) });
        }
        // 压缩较早子代理工具输出，避免子代理自身上下文过长
        if (step >= 2) {
          const toolIdx = [];
          messages.forEach((m, idx) => { if (m.role === 'tool') toolIdx.push(idx); });
          for (const idx of toolIdx.slice(0, Math.max(0, toolIdx.length - 4))) {
            if (messages[idx].content.length > 500 && !String(messages[idx].content).includes('_compacted')) {
              const raw = String(messages[idx].content || '');
              let digest = raw.slice(0, 800);
              try {
                const o = JSON.parse(raw);
                if (o && typeof o === 'object') {
                  if (o.path && typeof o.content === 'string') digest = `读取 ${o.path}（第 ${o.start_line || 1}~${(Number(o.start_line) || 1) + (Number(o.returned_lines) || 0) - 1} 行）\n${o.content.slice(0, 900)}`;
                  else if (Array.isArray(o.matches)) digest = `搜索命中 ${o.matches.length} 处\n` + o.matches.slice(0, 10).map((m) => `${m.file || ''}:${m.line || ''} ${String(m.text || '').slice(0, 140)}`).join('\n');
                  else if (typeof o.text === 'string') digest = `${o.title || o.url || ''}\n${o.text.slice(0, 900)}`;
                  else if (typeof o.stdout === 'string') digest = `命令输出：\n${o.stdout.slice(0, 800)}`;
                }
              } catch (_e) { /* keep raw slice */ }
              messages[idx].content = JSON.stringify({ _compacted: true, note: '子代理较早工具结果已压缩，保留关键摘录，请直接复用，勿重复读取', digest });
            }
          }
        }
      }
      return {
        ok: true, role: roleKey,
        summary: clip(lastText || '子代理达到步数上限，尚未形成完整结论。已执行：\n' + trace.slice(-8).join('\n'), 6000),
        steps: maxSteps, tool_calls: trace.length, tools_used: Array.from(new Set(used)),
        note: '已达子代理步数上限；可让主代理继续聚焦更小的问题。',
      };
    } catch (e) {
      return { ok: false, role: roleKey, error: `子代理执行失败：${String(e && e.message ? e.message : e)}`, steps: trace.length, tools_used: Array.from(new Set(used)) };
    }
  };
}

module.exports = { createSubagentRunner, ROLE_TOOLS };
