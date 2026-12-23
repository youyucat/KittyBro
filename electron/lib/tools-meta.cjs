/* 通用嵌入式工具风险分级与审批摘要（不绑定任何具体项目） */

const LOW_RISK = new Set([
  'ask_user', 'memory', 'update_plan', 'delegate_task', 'web_fetch', 'web_search', 'git_status', 'git_diff', 'workspace_info', 'list_dir', 'read_file', 'search_text',
  'build_project', 'list_artifacts', 'inspect_artifact',
  'serial_list_ports', 'serial_open', 'serial_close', 'serial_recent', 'wait_serial',
  'list_skills', 'read_skill', 'get_project_guide',
  // 专属嵌入式只读/计算类工具
  'code_map', 'schematic_analyze', 'debug_script_list', 'debug_script_get', 'project_overview', 'chip_info', 'register_lookup', 'analyze_memory',
  'symbol_lookup', 'diagnose_fault', 'static_check', 'config_audit',
  // 探针只读查询
  'probe_list', 'target_info',
  // 深度嵌入式只读分析
  'vector_table', 'linker_audit', 'stack_usage', 'board_config', 'struct_layout', 'backtrace_decode',
  'target_memory', 'peripheral_calc',
  // 在线调试只读
  'target_connect', 'target_disconnect', 'target_registers', 'watch_variables', 'rtt_start', 'rtt_read', 'rtt_stop',
]);

function classifyRisk(name, args) {
  const a = args || {};
  if (String(name || '').startsWith('mcp__')) return 'medium'; // 外部 MCP 工具默认按 medium
  if (name === 'serial_write') return 'high';            // 串口可能驱动真实执行器，需人工确认
  if (name === 'edit_file' || name === 'write_file' || name === 'run_command') return 'high'; // 改写工程文件 / 执行任意命令
  if (name === 'restore_backup') return a.id ? 'high' : 'low'; // 列出备份只读；恢复会覆盖文件
  if (name === 'flash_firmware') return 'high';          // 改写真实芯片 Flash
  if (name === 'target_memory_write') return 'high';     // 直接改写目标内存/外设寄存器
  if (name === 'rtt_write') return 'high';               // 向目标输入通道发送数据，可能驱动真实执行器
  if (name === 'git_commit') return 'high';              // 修改本地 Git 历史（需审批确认提交范围与信息）
  if (name === 'git_clone') return 'high';               // 下载外部仓库并写入本地磁盘
  if (name === 'target_control') return 'medium';        // 暂停/恢复/复位目标内核
  if (name === 'toolchain_doctor') return a.apply ? 'medium' : 'low';
  if (name === 'verify_all') return a.build === false ? 'low' : 'medium'; // 默认会执行构建
  if (name === 'init_project_protocol') return 'medium'; // 只写模板文件，且默认不覆盖已有文件
  if (name === 'build_project') return 'medium';         // 会执行工程配置的构建命令
  if (name === 'diagnose_build') return 'medium';        // 默认会执行构建命令（run=false 时只读，但保守按 medium）
  if (LOW_RISK.has(name)) return 'low';
  if (name === 'serial_open' && !a.port) return 'low';
  return 'medium';
}

function shortArgs(args) {
  try {
    const s = JSON.stringify(args || {});
    return s.length > 220 ? s.slice(0, 220) + '…' : s;
  } catch (_e) { return '{}'; }
}
function clip(s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n); }

function approvalSummary(name, args) {
  const a = args || {};
  if (String(name || '').startsWith('mcp__')) return `调用外部 MCP 工具：${name} ${shortArgs(a)}`;
  if (name === 'serial_write') return `向串口发送数据${a.hex ? '（HEX 字节）' : ''}：${String(a.text || '').slice(0, 160)}`;
  if (name === 'edit_file') return `编辑 ${a.path}："${clip(a.old_string, 60)}" → "${clip(a.new_string, 60)}"${a.dry_run ? '（仅预览）' : ''}`;
  if (name === 'write_file') return `写入文件 ${a.path}（mode=${a.mode || 'auto'}，${String(a.content || '').length} 字符${a.dry_run ? '，仅预览' : ''}）`;
  if (name === 'restore_backup') return `恢复备份 ${a.id} 到工程内对应文件（当前内容会先另存备份）`;
  if (name === 'run_command') return `执行命令（${a.cwd || '工程根'}）：${clip(a.command, 200)}`;
  if (name === 'flash_firmware') return `烧录固件到真实芯片（高风险）：method=${a.method || 'auto'}${a.port ? ' port=' + a.port : ''}${a.file ? ' file=' + a.file : ''}`;
  if (name === 'git_commit') return `Git 本地提交（高风险）："${clip(a.message, 120)}"${a.all ? ' · 暂存全部' : Array.isArray(a.files) && a.files.length ? ` · 文件 ${a.files.slice(0, 6).join(', ')}` : ' · 仅提交已暂存'}${a.dry_run ? '（仅预览）' : ''}`;
  if (name === 'git_clone') return `克隆 Git 仓库到本地工作区（高风险）：${clip(a.url, 140)}${a.name ? ' → ' + a.name : ''}`;
  if (name === 'target_memory_write') return `写入目标内存（高风险）：${a.symbol || a.address || '?'}${a.offset ? '+(' + a.offset + ')' : ''} width=${a.width || 32} values=${clip(JSON.stringify(a.values || a.value || ''), 80)}`;
  if (name === 'rtt_write') return `向目标 RTT 输入通道发送数据（高风险）：通道 ${a.write_channel ?? 1} "${String(a.text || '').slice(0, 120)}"`;
  if (name === 'target_control') return `控制目标内核：${a.action || '?'}${String(a.action || '').startsWith('reset') ? '（会复位重启芯片）' : ''}`;
  if (name === 'toolchain_doctor' && a.apply) return '把推荐构建命令写入当前工程配置';
  return `${name} ${shortArgs(a)}`;
}

module.exports = { classifyRisk, approvalSummary, shortArgs };
