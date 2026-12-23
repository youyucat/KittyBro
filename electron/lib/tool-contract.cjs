/* 工具契约表（P0-4）：把风险/只读/能力前置/成本/不可信结果从散落的 if 链收敛成元数据。
 * - 内置工具按分组给出默认契约，单个工具只在例外处覆盖；
 * - 厂商引擎工具（stm32_/esp32_/firmware_）与 MCP 工具由各自规则派生；
 * - 能力表（capabilities）由运行时状态求值，工具用 requires 引用能力名，避免在 listForModel 里堆 if。
 * 注意：本文件只描述“契约”，不执行任何硬件/文件操作。 */

const GROUPS = {
  meta: { group: 'meta', risk: 'low', readonly: false, cost: 'small' },
  web: { group: 'web', risk: 'low', readonly: true, cost: 'medium', untrusted: true },
  memory: { group: 'knowledge', risk: 'low', readonly: false, cost: 'small' },
  project: { group: 'project', risk: 'low', readonly: true, cost: 'small' },
  code: { group: 'code', risk: 'low', readonly: true, cost: 'medium' },
  knowledge: { group: 'knowledge', risk: 'low', readonly: true, cost: 'small' },
  build: { group: 'build', risk: 'medium', readonly: false, cost: 'large' },
  serial: { group: 'serial', risk: 'low', readonly: false, cost: 'small' },
  debug: { group: 'debug', risk: 'low', readonly: true, cost: 'medium' },
  flash: { group: 'flash', risk: 'high', readonly: false, cost: 'large' },
  verify: { group: 'verify', risk: 'low', readonly: true, cost: 'large' },
  instrument: { group: 'instrument', risk: 'medium', readonly: false, cost: 'medium' },
  bench: { group: 'bench', risk: 'medium', readonly: false, cost: 'medium' },
  knowledge_write: { group: 'knowledge', risk: 'medium', readonly: false, cost: 'small' },
};

/* 工具 -> 契约。risk 可为字符串或 (args) => 字符串；requires 引用能力表键名。 */
const TOOL_CONTRACTS = {
  /* 元/协作 */
  update_plan: { base: 'meta' },
  delegate_task: { base: 'meta', cost: 'medium' },
  ask_user: { base: 'meta' },
  memory: { base: 'memory' },

  /* 外部资料：结果一律标记不可信 */
  web_fetch: { base: 'web', result: { schema: 'web.page.v1', maxBytes: 24000 } },
  web_search: { base: 'web', result: { schema: 'web.search.v1', maxBytes: 12000 } },

  /* 工程与文件 */
  workspace_info: { base: 'project' },
  project_update: { base: 'project', risk: 'medium', readonly: false },
  list_dir: { base: 'code' },
  read_file: { base: 'code', result: { schema: 'file.content.v1', maxBytes: 60000 } },
  search_text: { base: 'code' },
  code_map: { base: 'code', cost: 'large' },
  inspect_artifact: { base: 'project' },
  list_artifacts: { base: 'project' },
  project_overview: { base: 'project', cost: 'medium' },

  /* 语义（P0-1）：可降级，因此不设能力前置 */
  semantic_query: { base: 'code', cost: 'medium', result: { schema: 'semantic.query.v1', maxBytes: 20000 } },
  impact_analysis: { base: 'code', cost: 'medium' },
  active_implementation: { base: 'code' },

  /* 代码写入 */
  edit_file: { base: 'code', risk: 'high', readonly: false },
  write_file: { base: 'code', risk: 'high', readonly: false },
  restore_backup: { base: 'code', risk: (a) => (a && a.id ? 'high' : 'low'), readonly: false },
  run_command: { base: 'code', risk: 'high', readonly: false, cost: 'large' },

  /* 构建/诊断 */
  build_project: { base: 'build' },
  diagnose_build: { base: 'build' },
  diagnose_fault: { base: 'verify' },
  static_check: { base: 'verify' },
  config_audit: { base: 'verify' },
  verify_all: { base: 'verify', risk: (a) => (a && a.build === false ? 'low' : 'medium'), readonly: false },

  /* 产物/内存/符号 */
  analyze_memory: { base: 'verify' },
  symbol_lookup: { base: 'verify', requires: ['artifact_elf'] },
  vector_table: { base: 'verify', requires: ['artifact_elf'] },
  struct_layout: { base: 'verify', requires: ['artifact_elf'] },
  backtrace_decode: { base: 'verify', requires: ['artifact_elf'] },
  linker_audit: { base: 'verify' },
  stack_usage: { base: 'verify' },
  board_config: { base: 'verify' },

  /* 芯片/外设 */
  chip_info: { base: 'knowledge' },
  register_lookup: { base: 'knowledge' },
  peripheral_calc: { base: 'knowledge' },
  schematic_analyze: { base: 'knowledge' },
  schematic_review: { base: 'knowledge' },
  firmware_doctor: { base: 'verify', cost: 'medium' },
  ioc_inspect: { base: 'project' },
  ioc_plan: { base: 'project' },
  ioc_apply: { base: 'project', risk: 'high', readonly: false },
  ioc_restore: { base: 'project', risk: (a) => (a && a.backup_id ? 'high' : 'low'), readonly: false },

  /* 工具链/探针 */
  toolchain_doctor: { base: 'build', risk: (a) => (a && a.apply ? 'medium' : 'low'), readonly: false },
  probe_list: { base: 'debug' },
  target_info: { base: 'debug', cost: 'medium' },
  flash_firmware: { base: 'flash' },
  target_memory: { base: 'debug' },

  /* 在线调试 */
  target_connect: { base: 'debug' },
  target_disconnect: { base: 'debug' },
  target_registers: { base: 'debug', requires: ['probe_connected'] },
  target_control: { base: 'debug', risk: 'medium', readonly: false, requires: ['probe_connected'] },
  target_memory_write: { base: 'debug', risk: 'high', readonly: false, requires: ['probe_connected'] },
  watch_variables: { base: 'debug', requires: ['probe_connected'], cost: 'medium' },
  rtt_start: { base: 'debug' },
  rtt_read: { base: 'debug', requires: ['rtt_running'] },
  rtt_write: { base: 'debug', risk: 'high', readonly: false, requires: ['rtt_running'] },
  rtt_stop: { base: 'debug', requires: ['rtt_running'] },
  debug_script_list: { base: 'debug' },
  debug_script_get: { base: 'debug' },

  /* 多后端调试工作流（P1-1） */
  debug_session_start: { base: 'debug', risk: 'low', readonly: false, cost: 'medium' },
  debug_snapshot: { base: 'debug', risk: (a) => (a && a.halt ? 'medium' : 'low'), readonly: false, cost: 'medium' },
  diagnose_crash: { base: 'debug', risk: 'low', readonly: false, cost: 'medium' },

  /* 串口 */
  serial_list_ports: { base: 'serial', readonly: true },
  serial_open: { base: 'serial' },
  serial_close: { base: 'serial' },
  serial_write: { base: 'serial', risk: 'high', readonly: false },
  serial_recent: { base: 'serial', readonly: true },
  wait_serial: { base: 'serial', readonly: true },
  serial_capture: { base: 'serial', risk: (a) => (a && a.send ? 'high' : 'low'), readonly: false, cost: 'medium', result: { schema: 'serial.capture.v1', maxBytes: 16000 } },
  serial_timeline: { base: 'serial', risk: (a) => (a && a.send ? 'high' : 'low'), readonly: false, cost: 'medium' },

  /* 知识/技能 */
  list_skills: { base: 'knowledge' },
  read_skill: { base: 'knowledge' },
  get_project_guide: { base: 'knowledge' },
  init_project_protocol: { base: 'knowledge_write' },
  skill_lint: { base: 'knowledge' },
  skill_promote: { base: 'knowledge_write' },

  /* 验证/判定（P0-2） */
  test_plan_validate: { base: 'verify' },
  test_run: { base: 'flash', group: 'verify', risk: 'high', readonly: false, cost: 'large' },
  test_report: { base: 'verify' },
  audit_verify: { base: 'verify', cost: 'small' },

  /* 构建事实（P1-3） */
  build_plan: { base: 'build', risk: 'low', readonly: true, cost: 'small' },
  facts_read: { base: 'knowledge' },
  facts_write: { base: 'knowledge_write' },

  /* 仪器与协议解码（P2-1） */
  instrument_list: { base: 'instrument', risk: 'low', readonly: true, cost: 'small' },
  instrument_capture: { base: 'instrument' },
  protocol_decode: { base: 'instrument', risk: 'low' },
  power_measure: { base: 'instrument' },

  /* 手册/勘误（P2-2） */
  datasheet_index: { base: 'knowledge', risk: 'low', readonly: false, cost: 'medium' },
  datasheet_query: { base: 'knowledge' },
  errata_query: { base: 'knowledge' },
  errata_add: { base: 'knowledge_write' },

  /* 远程 bench（P2-4） */
  bench_submit: { base: 'bench' },
  bench_status: { base: 'bench', risk: 'low', readonly: true, cost: 'small' },

  /* Git */
  git_status: { base: 'project', requires: ['git_repo'] },
  git_diff: { base: 'code', requires: ['git_repo'] },
  git_commit: { base: 'project', risk: 'high', readonly: false, requires: ['git_repo'] },
  git_clone: { base: 'project', risk: 'high', readonly: false, cost: 'large' },
};

const VENDOR_TOOL_RE = /^(stm32_|esp32_|firmware_)/;

function contractFor(name, def) {
  const n = String(name || '');
  if (n.startsWith('mcp__')) {
    return { group: 'mcp', risk: 'medium', readonly: false, cost: 'medium', untrusted: true, requires: [], next: [] };
  }
  if (VENDOR_TOOL_RE.test(n)) {
    return {
      group: 'debug',
      risk: null, // 由 firmware.cjs 的 vendorRisk 决定
      readonly: false,
      cost: 'medium',
      untrusted: false,
      requires: [/^stm32_/.test(n) ? 'vendor_stm32' : /^esp32_/.test(n) ? 'vendor_esp32' : 'vendor_family'],
      next: [],
    };
  }
  const spec = TOOL_CONTRACTS[n];
  const base = spec && spec.base ? GROUPS[spec.base] || {} : {};
  const out = {
    group: (spec && spec.group) || base.group || 'other',
    risk: spec && spec.risk !== undefined ? spec.risk : (base.risk || 'medium'),
    readonly: spec && spec.readonly !== undefined ? spec.readonly : !!base.readonly,
    requires: (spec && Array.isArray(spec.requires)) ? spec.requires : [],
    cost: (spec && spec.cost) || base.cost || 'small',
    untrusted: spec && spec.untrusted !== undefined ? spec.untrusted : !!base.untrusted,
    result: (spec && spec.result) || { schema: 'generic.v1', maxBytes: 16000 },
    next: (spec && spec.next) || [],
  };
  // 工具定义里显式声明的契约字段优先（便于新工具就地声明）
  if (def && typeof def === 'object') {
    if (def.group) out.group = def.group;
    if (def.risk !== undefined) out.risk = def.risk;
    if (def.readonly !== undefined) out.readonly = !!def.readonly;
    if (Array.isArray(def.requires)) out.requires = def.requires;
    if (def.cost) out.cost = def.cost;
    if (def.untrusted !== undefined) out.untrusted = !!def.untrusted;
    if (def.result) out.result = def.result;
  }
  return out;
}

/** 运行时能力表：只做布尔求值，不触发连接/构建等副作用 */
function evaluateCapabilities(ctx) {
  const c = ctx || {};
  const caps = {};
  const p = typeof c.getProject === 'function' ? (() => { try { return c.getProject(); } catch (_e) { return null; } })() : c.project || null;

  caps.project_open = !!p;
  let hasElf = false;
  try {
    const arts = c.projectStore && p ? (c.projectStore.refreshArtifacts(p.dir) || []) : [];
    hasElf = arts.some((a) => ['elf', 'axf', 'out'].includes(String(a.ext || '').toLowerCase()));
  } catch (_e) { hasElf = false; }
  caps.artifact_elf = hasElf;

  try {
    const fs = require('fs');
    const path = require('path');
    caps.git_repo = !!(p && fs.existsSync(path.join(p.dir, '.git')));
  } catch (_e) { caps.git_repo = false; }

  try { caps.probe_connected = !!(c.probe && c.probe.status && c.probe.status().ready); } catch (_e) { caps.probe_connected = false; }
  try { caps.rtt_running = !!(c.rtt && c.rtt.state && c.rtt.state().running); } catch (_e) { caps.rtt_running = false; }
  try { caps.serial_open = !!(c.serial && c.serial.state && c.serial.state().open); } catch (_e) { caps.serial_open = false; }

  const kind = String((p && p.kind) || '');
  const mcu = String((p && p.mcu) || '');
  const isEsp = !!p && (kind === 'esp-idf' || /esp32|esp-idf/i.test(mcu));
  let looksStm32 = !!p && (kind === 'stm32cubeide' || /stm32/i.test(mcu));
  if (p && !looksStm32) {
    try {
      const fs = require('fs');
      const path = require('path');
      looksStm32 = fs.existsSync(path.join(p.dir, 'dsh-stm32.conf'))
        || fs.readdirSync(p.dir).some((n) => /\.ioc$/i.test(n));
    } catch (_e) { looksStm32 = false; }
  }
  caps.vendor_stm32 = looksStm32;
  caps.vendor_esp32 = isEsp;
  caps.vendor_family = isEsp || looksStm32;

  try { caps.compiledb_ready = !!(c.semindex && c.semindex.ready && c.semindex.ready()); } catch (_e) { caps.compiledb_ready = false; }
  try { caps.mcp_servers = c.mcp && c.mcp.status ? (c.mcp.status().servers || []).some((s) => s.status === 'ready') : false; } catch (_e) { caps.mcp_servers = false; }
  return caps;
}

function satisfies(requires, caps) {
  for (const r of requires || []) if (!caps[r]) return false;
  return true;
}

/** 统一风险判定：契约优先，厂商工具回落到 firmware.vendorRisk；无法判定按 medium */
function classifyRiskWithContract(name, args, contract) {
  const n = String(name || '');
  if (n.startsWith('mcp__')) return 'medium';
  if (VENDOR_TOOL_RE.test(n)) {
    try {
      const { vendorRisk } = require('./firmware.cjs');
      return vendorRisk(n, args || {});
    } catch (_e) { return 'medium'; }
  }
  const c = contract || contractFor(n);
  const r = c && c.risk;
  if (typeof r === 'function') {
    try {
      const v = r(args || {});
      if (['low', 'medium', 'high'].includes(v)) return v;
    } catch (_e) { /* fall through */ }
    return 'medium';
  }
  return ['low', 'medium', 'high'].includes(r) ? r : 'medium';
}

/** 给工具定义补齐契约字段（不改变 handler/inputSchema） */
function attachContracts(defs) {
  const list = Array.isArray(defs) ? defs : [];
  for (const d of list) {
    if (!d || !d.name) continue;
    const c = contractFor(d.name, d);
    if (d.group === undefined) d.group = c.group;
    if (d.readonly === undefined) d.readonly = c.readonly;
    if (d.cost === undefined) d.cost = c.cost;
    if (d.untrusted === undefined) d.untrusted = c.untrusted;
    if (d.result === undefined) d.result = c.result;
    if (d.requires === undefined) d.requires = c.requires;
  }
  return list;
}

module.exports = {
  GROUPS,
  TOOL_CONTRACTS,
  contractFor,
  evaluateCapabilities,
  satisfies,
  classifyRiskWithContract,
  attachContracts,
};
