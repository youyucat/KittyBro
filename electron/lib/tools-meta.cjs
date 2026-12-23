/* 通用嵌入式工具风险分级与审批摘要（不绑定任何具体项目）。
 * 风险等级已改为元数据驱动（见 tool-contract.cjs）：本文件只保留审批摘要的人话描述。 */
const { contractFor, classifyRiskWithContract } = require('./tool-contract.cjs');

/** 兼容旧调用：风险由工具契约表决定，厂商工具交给 firmware.vendorRisk */
function classifyRisk(name, args) {
  return classifyRiskWithContract(name, args || {}, contractFor(name));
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
  if (name === 'serial_capture') {
    const send = a.send && (a.send.text || a.send.hex) ? clip(a.send.text || a.send.hex, 80) : '（只收不发）';
    return `串口条件捕获：发送 ${send}${a.stop ? ` · 截止 ${Object.keys(a.stop).join('/')}` : ''}`;
  }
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
  if (name === 'ioc_apply') return `写入 CubeMX .ioc（高风险）：${a.path || '自动 .ioc'} · set ${a.set ? Object.keys(a.set).length : 0} 项 / remove ${Array.isArray(a.remove) ? a.remove.length : 0} 项${a.serial_wire ? ' · 补 Serial Wire' : ''}${a.keep_user_code ? ' · KeepUserCode' : ''}${a.plan_sha ? ' · plan_sha=' + String(a.plan_sha).slice(0, 10) : ''}`;
  if (name === 'ioc_restore') return `回滚 .ioc 到备份 ${a.backup_id}（当前 .ioc 会先另存备份）`;
  if (name === 'toolchain_doctor' && a.apply) return '把推荐构建命令写入当前工程配置';
  if (name === 'test_run') {
    const t = a.target || {};
    return `执行硬件测试计划（高风险）：${a.name || a.path || '计划'}${t.artifact ? ` · 烧录 ${t.artifact}` : ''}${t.serial && t.serial.port ? ` · 串口 ${t.serial.port}` : ''}${t.probe ? ` · 探针 ${t.probe}` : ''}`;
  }
  if (name === 'skill_promote') return `把草稿技能 ${a.name} 从 .kittybro/skills-draft 提升到工程 skills/（先跑质量门）`;
  // 固件引擎移植层：把「要动真东西」的动作说清，避免只显示一串参数
  if (name === 'firmware_flash' || name === 'stm32_flash' || name === 'esp32_flash') {
    return `向真实芯片烧录固件（高风险）：${a.elfPath || a.file || '自动推断产物'}${a.port ? ' · ' + a.port : ''}${a.backend ? ' · backend=' + a.backend : ''}${a.dryRun !== undefined ? ' · dryRun=' + a.dryRun : ''}`;
  }
  if (name === 'firmware_build' || name === 'stm32_build' || name === 'esp32_build') {
    return `编译工程：${a.projectDir || '当前工程'}${a.clean ? ' · 先全清' : ''}${a.target ? ' · target=' + a.target : ''}`;
  }
  if (name === 'stm32_generate') return `无头运行 STM32CubeMX 重新生成代码（会重写 Core/ 生成区，USER CODE 按标签搬回）${a.dryRun ? '（仅计划）' : ''}`;
  if (name === 'stm32_project_create' || name === 'esp32_project_create') {
    return `在 ${a.targetDir || a.projectDir || '指定目录'} 新建固件工程（${a.mcu || a.chip || a.target || '按参数'}）`;
  }
  if (name === 'stm32_code_patch') return `按 USER CODE 块写入代码：${a.file || ''} · 块 ${a.block || '(列出)'}`;
  if (name === 'stm32_ioc_apply') return `写入 CubeMX .ioc（高风险）：planId=${a.planId || '?'}`;
  if (name === 'stm32_env_install' || name === 'esp32_env_install') {
    const real = a.confirm === true && a.dryRun === false;
    return `${real ? '下载并安装' : '生成安装计划' + '（未确认，不下载）'}：${name}${a.targets ? ' · ' + JSON.stringify(a.targets).slice(0, 120) : ''}`;
  }
  if (name === 'stm32_firmware_install') return `下载并组装 STM32Cube 固件包（默认只出计划）：${a.family || a.package || ''}`;
  if (name === 'firmware_serial' || name === 'stm32_serial') return `串口动作 ${a.action || '?'}${a.port ? ' · ' + a.port : ''}${a.text ? ' · ' + String(a.text).slice(0, 80) : ''}`;
  if (name === 'firmware_debug_session' || name === 'stm32_debug_session' || name === 'esp32_debug_session') {
    return `开启在线调试会话并占用探针：${a.projectDir || '当前工程'}`;
  }
  if (name === 'firmware_debug_eval' || name === 'stm32_debug_eval' || name === 'esp32_debug_eval') {
    return `在调试会话中执行 GDB 命令：${String(JSON.stringify(a.commands || a.command || '')).slice(0, 160)}`;
  }
  if (name === 'esp32_project_ops') return `ESP-IDF 工程事务：${a.action || '?'}`;
  if (name === 'esp32_config') return `修改 sdkconfig：${a.action || '?'}`;
  if (name === 'esp32_partition') return `分区表操作：${a.action || '?'}`;
  if (name === 'esp32_ota_package') return '生成/校验 OTA 镜像清单';
  return `${name} ${shortArgs(a)}`;
}

module.exports = { classifyRisk, approvalSummary, shortArgs };
