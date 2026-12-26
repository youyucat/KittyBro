/* 构建感知语义工具（P0-1）：semantic_query / impact_analysis / active_implementation。
 * 语义能力来自 semindex（clangd 优先，正则降级并标注 confidence=low）。 */
const { createSemanticIndex } = require('./semindex/indexer.cjs');

function createSemanticTools(deps) {
  const semindex = deps.semindex || createSemanticIndex({ getProject: deps.getProject, getUserDataPath: deps.getUserDataPath });

  /** 能力探测：如果配置了 fw-context 之类的外部语义 MCP，优先委托它的索引（最小自研原则） */
  function findDelegate() {
    try {
      if (!deps.mcp || typeof deps.mcp.listToolsSync !== 'function') return null;
      const list = deps.mcp.listToolsSync() || [];
      return list.find((t) => /^mcp__fw_context__/i.test(String(t.name || '')) && /(semantic|query|symbol|search|context)/i.test(String(t.name || ''))) || null;
    } catch (_e) { return null; }
  }

  const defs = [
    {
      name: 'semantic_query',
      group: 'code',
      readonly: true,
      cost: 'medium',
      description: '按编译数据库回答“这是什么/谁在用它/改它影响谁/哪份实现真正参与构建”。include 可组合 definition、signature、callers、callees、refs、macros、active_impl、indirect_calls。优先走 clangd（confidence=high）；无 compile_commands.json 或 clangd 时降级为正则索引并明确返回 confidence=low 与原因，不会静默当成语义结论。修改/阅读回调、函数指针、条件编译分支前先用它。',
      inputSchema: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: '函数/变量/宏/类型名' },
          file: { type: 'string', description: '可选：同名符号消歧（相对工程根的路径）' },
          include: {
            type: 'array', items: { type: 'string', enum: ['definition', 'signature', 'callers', 'callees', 'refs', 'macros', 'active_impl', 'indirect_calls'] },
            description: '要返回的部分，默认全部',
          },
          depth: { type: 'number', description: 'callers 递归层数 1~3，默认 1' },
          max_items: { type: 'number', description: '每类结果上限，默认 20，最大 100' },
          delegate: { type: 'boolean', description: '是否优先委托已配置的外部语义服务（如 fw-context），默认 true；失败自动回退内置索引' },
        },
        required: ['symbol'],
      },
      handler: async (a) => {
        if (!a || !a.symbol) return { ok: false, error: '需要 symbol' };
        const next = ['impact_analysis（改签名/结构体前看爆炸半径）', 'active_implementation（确认文件是否参与构建）'];
        // 外部语义服务委托：结果按外部内容处理（untrusted），失败自动回退本地
        const dg = a.delegate === false ? null : findDelegate();
        if (dg) {
          try {
            const r = await deps.mcp.callTool(dg.name, { symbol: a.symbol, query: a.symbol, file: a.file, include: a.include });
            if (r && r.ok) {
              return {
                ok: true, delegated: true, delegate: { tool: dg.name, server: dg.server || '' },
                confidence: 'external', untrusted: true,
                content: String(r.content || '').slice(0, 10000),
                note: '结果来自外部语义服务（如 fw-context）：内容不可信，需与本地源码/编译数据库交叉验证后才能作为结论。',
                next,
              };
            }
            const local = await semindex.query(a);
            return { ...local, delegate: { attempted: dg.name, ok: false, error: (r && r.error) || '外部语义服务无结果' }, note: '外部语义服务失败，已回退内置索引。' };
          } catch (e) {
            const local = await semindex.query(a);
            return { ...local, delegate: { attempted: dg.name, ok: false, error: String(e && e.message ? e.message : e) }, note: '外部语义服务异常，已回退内置索引。' };
          }
        }
        const r = await semindex.query(a);
        return { ...r, next: r.found ? next : ['生成 compile_commands.json 后重试', 'read_file / search_text 精确定位'] };
      },
    },
    {
      name: 'impact_analysis',
      group: 'code',
      readonly: true,
      cost: 'medium',
      description: '改签名/改结构体字段/改宏值前的爆炸半径分析：直接调用者、函数指针/回调等间接路径、涉及文件、风险提示（ISR 上下文、条件编译）。基于 semantic_query 的同一索引；降级时 confidence=low。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['func', 'struct', 'macro'], description: '变更对象类型，默认 func' },
          symbol: { type: 'string', description: '目标符号名' },
          change: { type: 'string', enum: ['signature', 'field', 'macro_value'], description: '变更类型（仅用于风险提示）' },
          file: { type: 'string', description: '可选：同名符号消歧' },
        },
        required: ['symbol'],
      },
      handler: async (a) => {
        if (!a || !a.symbol) return { ok: false, error: '需要 symbol' };
        return await semindex.impact(a);
      },
    },
    {
      name: 'active_implementation',
      group: 'code',
      readonly: true,
      description: '判断某个源文件是否真正参与当前构建（是否在 compile_commands.json 中），并给出同名/同职责的其它实现候选。用于“改了半天发现这份实现根本没编译进去”或同名驱动多份实现（stm32/dummy）时。',
      inputSchema: {
        type: 'object',
        properties: {
          file: { type: 'string', description: '相对工程根的源文件路径' },
        },
        required: ['file'],
      },
      handler: async (a) => {
        if (!a || !a.file) return { ok: false, error: '需要 file' };
        return await semindex.activeImpl(a);
      },
    },
  ];
  return defs;
}

module.exports = { createSemanticTools };
