/* 手册/勘误知识工具（P2-2）：datasheet_index / datasheet_query / errata_query / errata_add。
 * 原则：只返回原文片段与出处（doc + page），没有命中就说 no_answer；不自研 PDF 解析器，不自造寄存器事实。 */
const { createRagIndex } = require('./rag/index.cjs');
const errata = require('./errata.cjs');

function createDocTools(deps) {
  const { getProject } = deps;
  const rag = createRagIndex({ getProject });

  function requireProject() {
    const p = getProject ? getProject() : null;
    if (!p || !p.dir) throw new Error('尚未打开工程');
    return p;
  }

  const defs = [
    {
      name: 'datasheet_index',
      description: '建立/重建本地手册检索索引：扫描工程 docs/、datasheets/（或指定 paths）下的 PDF/txt/md/html，按页分块写入 .kittybro/rag/index.json。PDF 需要 pdftotext 或 mutool，缺失时明确 blocked 并提示导出 txt；扫描件会提示需要 OCR。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['build', 'stats'], description: '默认 build' },
          paths: { type: 'array', items: { type: 'string' }, description: '相对工程根的文件/目录（默认自动找 docs、datasheets）' },
          max_files: { type: 'number', description: '最多索引文件数，默认 40，上限 120' },
        },
      },
      handler: async (a) => {
        const p = requireProject();
        if (String((a && a.action) || 'build') === 'stats') return rag.stats();
        return rag.build(a || {});
      },
    },
    {
      name: 'datasheet_query',
      description: '在已索引的手册里检索寄存器/时序/电气参数等原文，返回片段与出处（文件路径 + 页码）。只摘录不改写，检索不到返回 no_answer；引用时必须保留 citation，不要把它扩展成手册没写的结论。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '问题或关键词（含型号/寄存器名/参数名更准）' },
          top_k: { type: 'number', description: '返回片段数 1~10，默认 5' },
          doc: { type: 'string', description: '可选：限定某个文档（索引里的编号）' },
        },
        required: ['query'],
      },
      handler: async (a) => {
        requireProject();
        if (!a || !a.query) return { ok: false, error: '需要 query' };
        const r = rag.search(a);
        return r.ok ? { ...r, next: ['若片段不足，换寄存器名/型号再查', '用 errata_query 查该芯片勘误'] } : r;
      },
    },
    {
      name: 'errata_query',
      description: '查芯片勘误/已知问题：按 chip、module、keyword、severity 过滤，返回症状、规避方法与出处（文档页码或 URL）。没有出处的条目不作为结论（列在 excluded_no_source）。include_docs=true 时同时检索手册原文片段。',
      inputSchema: {
        type: 'object',
        properties: {
          chip: { type: 'string', description: '芯片型号（模糊匹配）' },
          module: { type: 'string', description: '外设/模块，如 USART / USB / Flash' },
          keyword: { type: 'string', description: '症状或关键词' },
          severity: { type: 'string', enum: ['high', 'medium', 'low', 'info'] },
          include_docs: { type: 'boolean', description: '同时检索手册片段（需已建索引）' },
          top_k: { type: 'number', description: '最多返回条数，默认 10' },
        },
      },
      handler: async (a) => {
        const p = requireProject();
        return await errata.queryErrata(p.dir, a || {}, rag);
      },
    },
    {
      name: 'errata_add',
      description: '新增一条带出处的芯片勘误（source.doc + source.page，或 source.url 二者必填其一）。用于把手册勘误表/官方 errata 文档里的条目固化，后续 errata_query 可直接引用；缺少出处的条目会被拒绝。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '稳定 id，如 STM32F103-USB-01' },
          chip: { type: 'string', description: '芯片型号' },
          module: { type: 'string', description: '外设/模块' },
          title: { type: 'string', description: '一句话标题' },
          symptom: { type: 'string', description: '现象/触发条件' },
          workaround: { type: 'string', description: '规避方法' },
          severity: { type: 'string', enum: ['high', 'medium', 'low', 'info'] },
          source: {
            type: 'object',
            properties: {
              doc: { type: 'string', description: '工程内文档路径或文档名' },
              page: { type: 'number', description: '页码（必填，除非给 url）' },
              url: { type: 'string', description: '官方文档 URL（没有本地文档时）' },
            },
          },
          verified: { type: 'string', description: '验证日期/环境，如 2026-12-01 / 实测板上复现' },
        },
        required: ['id', 'title'],
      },
      handler: async (a) => {
        const p = requireProject();
        return errata.addErrata(p.dir, a || {});
      },
    },
  ];
  return { defs, rag };
}

module.exports = { createDocTools };
