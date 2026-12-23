/* 官方/生态 MCP 预设（P2-3）：以“数据”形式给出 ST / ESP / fw-context 的接入方式，
 * 默认 disabled:true，不自动拉起外部进程；用户在 mcp.json 或界面里改 disabled 即可启用。
 * 预设只提供命令与文档，不硬编码任何厂商私有协议。 */

const PRESETS = [
  {
    name: 'stm32cube-agentic',
    title: 'STM32Cube for Agentic AI',
    command: 'npx',
    args: ['-y', '@st/mcp-server-stm32'],
    disabled: true,
    docs: 'https://www.st.com/content/st_com/en/stm32-mcu-developer-zone/stm32-cube-for-agentic-ai.html',
    note: 'ST 官方：skills + MCP servers + 手册/参考代码 RAG + Errata hunter，模块化安装。命令名与参数以官方安装器为准。',
  },
  {
    name: 'esp-idf-tools',
    title: 'ESP-IDF Tools MCP',
    command: 'idf.py',
    args: ['mcp-server'],
    disabled: true,
    docs: 'https://docs.espressif.com/projects/esp-idf/en/latest/',
    note: 'ESP-IDF v6 Tools local MCP server（需已 export IDF_PATH 并在 IDF 终端中运行）。',
  },
  {
    name: 'espressif-docs',
    title: 'Espressif Documentation MCP',
    command: 'npx',
    args: ['-y', 'espressif-docs-mcp'],
    disabled: true,
    docs: 'https://docs.espressif.com/',
    note: 'Espressif 文档检索 MCP；具体包名以官方发布为准，可改 command/args。',
  },
  {
    name: 'fw-context',
    title: 'fw-context 语义服务',
    command: 'fw-context',
    args: ['mcp'],
    disabled: true,
    docs: 'https://github.com/turbyho/fw-context-mcp',
    note: '如果本机已装 fw-context，启用后 semantic_query 会优先委托它的索引，未启用则用内置语义层。',
  },
];

function listPresets() {
  return PRESETS.map((p) => ({ ...p, args: p.args.slice() }));
}

/** 把预设合并进 mcp.json 配置：用户已有同名配置时以用户为准 */
function mergePresets(config) {
  const out = { mcpServers: { ...((config && config.mcpServers) || {}) } };
  for (const p of PRESETS) {
    if (!out.mcpServers[p.name]) {
      out.mcpServers[p.name] = { command: p.command, args: p.args.slice(), disabled: p.disabled, docs: p.docs, note: p.note, preset: true };
    }
  }
  return out;
}

module.exports = { PRESETS, listPresets, mergePresets };
