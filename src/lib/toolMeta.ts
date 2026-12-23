export interface ToolMeta {
  label: string;
  hint: string;
  tone: 'blue' | 'green' | 'orange' | 'purple' | 'gray';
  icon: 'workspace' | 'folder' | 'file' | 'search' | 'hammer' | 'box' | 'inspect' | 'usb' | 'plug' | 'unplug' | 'send' | 'list' | 'wait' | 'book' | 'read' | 'guide' | 'protocol' | 'question' | 'git';
}

export const TOOL_META: Record<string, ToolMeta> = {
  ask_user: { label: '询问用户', hint: '弹出结构化选项，让用户决定关键取舍', tone: 'blue', icon: 'question' },
  update_plan: { label: '更新计划', hint: '结构化任务计划 / 待办清单（界面实时显示）', tone: 'purple', icon: 'list' },
  delegate_task: { label: '子代理', hint: '只读子代理独立调查并返回摘要（explorer/reviewer/debugger）', tone: 'purple', icon: 'workspace' },
  web_fetch: { label: '抓取网页', hint: '读取公开文档/芯片手册/GitHub 页面为纯文本', tone: 'blue', icon: 'search' },
  web_search: { label: '网络搜索', hint: '搜索公开资料（结果再 web_fetch 读取）', tone: 'blue', icon: 'search' },
  memory: { label: '长期记忆', hint: '用户记忆（全局偏好）/ 工程记忆（按项目隔离）', tone: 'purple', icon: 'book' },
  git_status: { label: 'Git 状态', hint: '分支/未提交改动/最近提交/GitHub 远程', tone: 'gray', icon: 'git' },
  git_diff: { label: 'Git 差异', hint: 'working/staged/all/last 结构化 diff（自动截断）', tone: 'blue', icon: 'git' },
  git_commit: { label: 'Git 提交', hint: '高风险：本地 git commit（不 push，需审批）', tone: 'orange', icon: 'git' },
  git_clone: { label: '克隆仓库', hint: '克隆 Git/GitHub 仓库并导入为工程', tone: 'orange', icon: 'git' },
  workspace_info: { label: '查看工程概况', hint: '工程类型 / MCU / 工具链 / 产物 / 串口', tone: 'gray', icon: 'workspace' },
  project_update: { label: '更新工程配置', hint: 'MCU / 构建与烧录命令 / 串口 / 重新识别', tone: 'purple', icon: 'guide' },
  list_dir: { label: '列出目录', hint: '查看工程文件结构', tone: 'gray', icon: 'folder' },
  read_file: { label: '读取文件', hint: '按行号读取工程内的文本文件', tone: 'blue', icon: 'file' },
  search_text: { label: '搜索文本', hint: 'Rust 并行引擎检索工程内宏、配置、引脚等', tone: 'blue', icon: 'search' },
  code_map: { label: '代码地图', hint: '粗略结构（正则级）；编译感知请用 semantic_query', tone: 'blue', icon: 'workspace' },
  schematic_analyze: { label: '分析原理图', hint: '精准识别 MCU 引脚分配、外围连接与外设分类，交叉校验固件', tone: 'purple', icon: 'inspect' },
  debug_script_list: { label: '调试脚本库', hint: 'GDB / pyOCD / OpenOCD / J-Link / 串口脚本清单', tone: 'blue', icon: 'book' },
  debug_script_get: { label: '获取调试脚本', hint: '读取脚本内容，可保存到工程 .embedagent/scripts', tone: 'blue', icon: 'book' },
  build_project: { label: '构建工程', hint: '执行工程配置的构建命令', tone: 'orange', icon: 'hammer' },
  list_artifacts: { label: '列出产物', hint: 'ELF / HEX / BIN / MAP', tone: 'gray', icon: 'box' },
  inspect_artifact: { label: '检查产物', hint: '大小、SHA-256、ELF 段、HEX 行尾', tone: 'purple', icon: 'inspect' },
  serial_list_ports: { label: '列出串口', hint: '枚举本机可用串口', tone: 'gray', icon: 'usb' },
  serial_open: { label: '打开串口', hint: '开始接收设备日志', tone: 'green', icon: 'plug' },
  serial_close: { label: '关闭串口', hint: '结束本次串口观测', tone: 'gray', icon: 'unplug' },
  serial_write: { label: '发送串口数据', hint: '高风险：文本或 HEX 字节发送，可能驱动真实执行器', tone: 'orange', icon: 'send' },
  serial_recent: { label: '读取串口日志', hint: '最近收到的串口行', tone: 'blue', icon: 'list' },
  wait_serial: { label: '等待串口事件', hint: '等待指定文本或正则出现', tone: 'green', icon: 'wait' },
  list_skills: { label: '列出技能', hint: '内置 + 工程自带技能（含平台/外设标签，可按 task 排序）', tone: 'gray', icon: 'book' },
  read_skill: { label: '读取技能', hint: '加载 SKILL.md 全文', tone: 'blue', icon: 'read' },
  skill_lint: { label: '技能质量门', hint: 'frontmatter/篇幅/完成判据/重复度检查', tone: 'purple', icon: 'guide' },
  skill_promote: { label: '技能转正', hint: '草稿通过质量门后写入工程 skills/', tone: 'purple', icon: 'protocol' },
  semantic_query: { label: '语义查询', hint: '编译数据库/clangd：定义、调用者、活跃实现、间接调用', tone: 'blue', icon: 'search' },
  impact_analysis: { label: '影响面分析', hint: '改签名/结构体/宏前的爆炸半径与风险提示', tone: 'purple', icon: 'inspect' },
  active_implementation: { label: '活跃实现', hint: '判断文件是否真正参与当前构建', tone: 'blue', icon: 'inspect' },
  test_plan_validate: { label: '校验测试计划', hint: '只校验 YAML 计划，不碰硬件', tone: 'green', icon: 'protocol' },
  test_run: { label: '执行测试计划', hint: '高风险：烧录/复位/串口激励 → 断言 → 证据包', tone: 'orange', icon: 'wait' },
  test_report: { label: '测试报告', hint: '最近一次 pass/fail/blocked 与证据链', tone: 'green', icon: 'list' },
  serial_capture: { label: '串口条件捕获', hint: '发送→等待截止→带 tMs 的帧与断言', tone: 'green', icon: 'send' },
  serial_timeline: { label: '串口时间线', hint: '固定窗口帧间隔与抖动统计', tone: 'blue', icon: 'wait' },
  get_project_guide: { label: '读取工程协议', hint: 'AGENTS.md / ai/contract.md', tone: 'purple', icon: 'guide' },
  init_project_protocol: { label: '生成工程协议模板', hint: '写入 AGENTS.md、ai/contract.md 与通用技能', tone: 'purple', icon: 'protocol' },
  project_overview: { label: '工程全貌', hint: '类型 / MCU / 工具链 / 关键文件 / Git / 产物', tone: 'gray', icon: 'workspace' },
  chip_info: { label: '芯片资料', hint: '内核 / 主频 / Flash / RAM / 文档 / SVD 线索', tone: 'purple', icon: 'inspect' },
  register_lookup: { label: '寄存器检索', hint: 'SVD / CMSIS 头文件 → 寄存器与位域', tone: 'blue', icon: 'search' },
  register_read: { label: '回读寄存器', hint: '按外设/寄存器名读目标真实值 + 位域解码 + 多次采样', tone: 'green', icon: 'inspect' },
  firmware_doctor: { label: '固件体检', hint: '产物 / .ioc SWD / 残留调试进程 / 调试端口', tone: 'purple', icon: 'inspect' },
  ioc_inspect: { label: '检查 .ioc', hint: '解析 CubeMX 引脚/外设/SWD/KeepUserCode', tone: 'blue', icon: 'file' },
  ioc_plan: { label: '规划 .ioc', hint: '差异预览 + 安全校验 + plan_sha（不写盘）', tone: 'blue', icon: 'protocol' },
  ioc_apply: { label: '写入 .ioc', hint: '高风险：事务写入，自动备份并校验 SWD/KeepUserCode', tone: 'orange', icon: 'file' },
  ioc_restore: { label: '回滚 .ioc', hint: '高风险：恢复 .ioc 备份（当前文件先另存）', tone: 'orange', icon: 'protocol' },
  schematic_review: { label: '原理图评审', hint: '引脚矩阵 + .ioc 交叉校验 + .ioc 草案建议', tone: 'purple', icon: 'inspect' },
  diagnose_build: { label: '构建诊断', hint: '结构化错误分类 + 源码上下文 + 候选位置', tone: 'orange', icon: 'hammer' },
  analyze_memory: { label: '内存账', hint: 'Flash/RAM 占用（ELF/MAP/.m51/build.log/HEX）', tone: 'purple', icon: 'box' },
  symbol_lookup: { label: '符号/地址', hint: 'ELF 符号、addr2line、反汇编', tone: 'blue', icon: 'list' },
  diagnose_fault: { label: '故障解码', hint: 'CFSR/HFSR 解码 + PC/LR 映射源码', tone: 'orange', icon: 'wait' },
  static_check: { label: '风险扫描', hint: 'ISR 阻塞/RTOS API/临界区/大局部数组', tone: 'green', icon: 'guide' },
  config_audit: { label: '配置审查', hint: 'RTOS 堆栈/assert / 链接脚本 heap&stack / 构建配置', tone: 'blue', icon: 'protocol' },
  edit_file: { label: '编辑文件', hint: '精确替换 + diff 预览 + 自动备份（高风险需批准）', tone: 'blue', icon: 'file' },
  write_file: { label: '写入文件', hint: '新建/整文件写入 + diff + 备份（高风险需批准）', tone: 'blue', icon: 'file' },
  restore_backup: { label: '恢复备份', hint: '列出或恢复 edit_file/write_file 的自动备份', tone: 'gray', icon: 'protocol' },
  run_command: { label: '执行命令', hint: '在工程目录执行 shell 命令（高风险需批准）', tone: 'orange', icon: 'list' },
  toolchain_doctor: { label: '工具链体检', hint: '主流工具链/探针检测 + 构建/烧录/调试方案', tone: 'purple', icon: 'inspect' },
  probe_list: { label: '探针列表', hint: '枚举调试探针与串口（只读）', tone: 'green', icon: 'usb' },
  target_info: { label: '目标连接', hint: 'OpenOCD 只读连接目标（init/targets）', tone: 'green', icon: 'plug' },
  flash_firmware: { label: '烧录固件', hint: '高风险：写真实芯片 Flash，需双确认与界面批准', tone: 'orange', icon: 'send' },
  vector_table: { label: '向量表审计', hint: '中断向量表 Handler 映射 / SP / 对齐 / Default_Handler', tone: 'purple', icon: 'inspect' },
  linker_audit: { label: '链接脚本审计', hint: 'MEMORY 区域 / 栈顶 / 堆栈预算 / .data LMA / 重叠', tone: 'purple', icon: 'protocol' },
  stack_usage: { label: '栈使用分析', hint: '.su 栈帧 Top / 高风险函数 / dynamic 与 unbounded', tone: 'orange', icon: 'box' },
  board_config: { label: '板级配置', hint: 'STM32CubeMX .ioc 引脚表 / Zephyr DTS 节点与属性', tone: 'green', icon: 'workspace' },
  struct_layout: { label: '结构体布局', hint: 'GDB ptype /o：字段偏移/大小/padding', tone: 'blue', icon: 'box' },
  backtrace_decode: { label: '回溯解码', hint: 'Backtrace/栈转储地址 → 符号与源码行', tone: 'orange', icon: 'list' },
  verify_all: { label: '全链路验证', hint: '构建→内存→静态→配置→链接→向量表→栈帧 评分卡', tone: 'green', icon: 'guide' },
  peripheral_calc: { label: '外设计算', hint: 'UART BRR / CAN 位定时与采样点 / 定时器 PSC·ARR', tone: 'blue', icon: 'search' },
  target_memory: { label: '读取目标内存', hint: 'OpenOCD 只读读符号/地址（mdw/mdh/mdb）', tone: 'purple', icon: 'inspect' },
  target_connect: { label: '连接目标探针', hint: '建立持久 OpenOCD TCL-RPC 会话（内存/寄存器/RTT 共用）', tone: 'green', icon: 'plug' },
  target_disconnect: { label: '断开目标探针', hint: '结束探针会话（不复位目标）', tone: 'gray', icon: 'unplug' },
  target_registers: { label: '读取内核寄存器', hint: 'R0~R15 / xPSR / MSP / PSP 快照', tone: 'purple', icon: 'inspect' },
  target_control: { label: '控制目标内核', hint: 'halt / resume / reset_run / reset_halt', tone: 'orange', icon: 'send' },
  target_memory_write: { label: '写入目标内存', hint: '高风险：写内存/外设寄存器（confirm=WRITE + 回读校验）', tone: 'orange', icon: 'file' },
  watch_variables: { label: '变量波形采样', hint: '软件示波器：采样序列 + min/max/avg/delta', tone: 'blue', icon: 'wait' },
  rtt_start: { label: '启动 RTT', hint: '定位 _SEGGER_RTT 控制块并启动实时日志通道', tone: 'green', icon: 'plug' },
  rtt_read: { label: '读取 RTT 日志', hint: '读取最近日志或等待关键字', tone: 'blue', icon: 'list' },
  rtt_write: { label: '发送 RTT 输入', hint: '高风险：写入 RTT 下行通道（可能驱动设备）', tone: 'orange', icon: 'send' },
  rtt_stop: { label: '停止 RTT', hint: '关闭 RTT 通道（不影响探针会话）', tone: 'gray', icon: 'unplug' },
  /* 固件引擎（dsh-firmware 移植层）：高频工具给中文标签，其余按前缀回退 */
  firmware_build: { label: '固件编译', hint: '按工程自动分派 STM32 / ESP32 编译，返回错误行与内存占用', tone: 'orange', icon: 'hammer' },
  firmware_flash: { label: '固件烧录', hint: '高风险：program + verify + reset，烧完立刻释放探针', tone: 'orange', icon: 'hammer' },
  firmware_debug_run: { label: '烧录并抓现场', hint: '停在 main 取寄存器/调用栈/局部变量后恢复运行', tone: 'orange', icon: 'inspect' },
  firmware_debug_session: { label: '开启调试会话', hint: '占用探针的长会话，供 firmware_debug_eval 连续使用', tone: 'orange', icon: 'plug' },
  firmware_debug_eval: { label: '调试会话读写', hint: '在会话里执行 gdb 命令：变量、寄存器、调用栈、内存', tone: 'blue', icon: 'inspect' },
  firmware_debug_stop: { label: '释放探针', hint: '关闭调试会话与 RTT，把探针还回去', tone: 'gray', icon: 'unplug' },
  firmware_serial: { label: '串口交互', hint: 'list / open / read / send / transact / status / close', tone: 'green', icon: 'usb' },
  firmware_pdf_read: { label: '读 PDF 手册', hint: '正文 / 表格 / 图注 / 曲线 / 页面渲染', tone: 'blue', icon: 'read' },
  firmware_datasheet_fetch: { label: '抓器件手册', hint: '按立创编号或型号抓厂商 PDF 并缓存', tone: 'blue', icon: 'search' },
  firmware_datasheet_lookup: { label: '手册参数定位', hint: '直接翻到电气特性 / 引脚定义等章节', tone: 'blue', icon: 'search' },
  firmware_datasheet_list: { label: '手册缓存列表', hint: '已缓存哪些手册、占用多少空间', tone: 'gray', icon: 'list' },
  firmware_part_search: { label: '器件检索', hint: '按型号或参数查价格 / 库存 / 封装 / 手册地址', tone: 'blue', icon: 'search' },
  firmware_project_export: { label: '导出工程', hint: '打包 zip（默认排除 build / 状态目录 / node_modules）', tone: 'gray', icon: 'box' },
  stm32_doctor: { label: 'STM32 体检', hint: '四项能力逐项列出缺件、安装位置与安装方式', tone: 'purple', icon: 'inspect' },
  stm32_ioc_inspect: { label: '解析 .ioc', hint: '型号 / 引脚 / 时钟 / 中断 / 风险提示（只读）', tone: 'purple', icon: 'inspect' },
  stm32_ioc_plan: { label: '生成 .ioc 计划', hint: '逐键差异，不写盘：引脚 / 外设预设 / 中断 / 时钟', tone: 'blue', icon: 'list' },
  stm32_ioc_apply: { label: '写入 .ioc', hint: '高风险：校验 → 备份 → 原子替换（可回滚）', tone: 'orange', icon: 'hammer' },
  stm32_ioc_verify: { label: '校验 .ioc', hint: '让 CubeMX 回读，指出被静默丢弃的外设', tone: 'purple', icon: 'inspect' },
  stm32_generate: { label: '无头生成代码', hint: 'CubeMX 重新生成到 Core/，USER CODE 按标签搬回', tone: 'orange', icon: 'hammer' },
  stm32_code_patch: { label: '写入 USER CODE', hint: '只改 USER CODE 块，块外逐字节保留（写前备份）', tone: 'orange', icon: 'file' },
  stm32_project_create: { label: '新建 STM32 工程', hint: 'HAL 模板或寄存器路线，自带 openocd.cfg 与 launch.json', tone: 'orange', icon: 'folder' },
  stm32_regs_read: { label: '读外设寄存器', hint: '符号名或物理地址，读时短暂暂停、读完继续运行', tone: 'green', icon: 'inspect' },
  stm32_watch: { label: '观察点采样', hint: '表达式采样与差值；可装硬件观察点', tone: 'blue', icon: 'wait' },
  stm32_rtt: { label: 'RTT 通道', hint: '经 openocd 读 SEGGER RTT，带级别与时间戳', tone: 'green', icon: 'plug' },
  stm32_canvas: { label: '画布', hint: '读摘要 / ELF 变量检索 / 写入节点与连线 / 撤销', tone: 'purple', icon: 'workspace' },
  stm32_route_plan: { label: '路线评估', hint: 'HAL 与寄存器两种路线的代价与风险对比', tone: 'purple', icon: 'guide' },
  stm32_env_install: { label: '安装工具链', hint: 'MSYS2 + gcc/gdb/openocd/cmake/ninja，默认只出计划', tone: 'orange', icon: 'hammer' },
  stm32_firmware_install: { label: '安装固件包', hint: '下载并组装 STM32Cube 固件包（默认只出计划）', tone: 'orange', icon: 'box' },
  stm32_assets: { label: '资源缓存', hint: '运行期从官方上游派生的族事实缓存：查看/校验/清理', tone: 'gray', icon: 'box' },
  stm32_dfp: { label: 'CMSIS DFP', hint: '按型号下载并缓存设备支持包（SVD/启动文件/Flash 算法）', tone: 'gray', icon: 'box' },
  stm32_sch_read: { label: '读原理图', hint: '图纸树 / 元件 / 网络 / 模块框图（KiCad）', tone: 'purple', icon: 'inspect' },
  stm32_sch_pins: { label: '主控引脚矩阵', hint: '每个脚的网络名、类型、是否悬空与候选信号', tone: 'purple', icon: 'inspect' },
  stm32_sch_check: { label: '原理图对账', hint: '与 .ioc、.kicad_pcb 对账：缺值/缺封装/SWD 缺失', tone: 'purple', icon: 'inspect' },
  stm32_sch_to_ioc: { label: '原理图转 .ioc 草案', hint: '引脚建议信号与置信度，只读不写盘', tone: 'purple', icon: 'protocol' },
  stm32_sch_review: { label: '原理图一键评审', hint: '读图 + 规则检查 + .ioc 草案，只给结论', tone: 'purple', icon: 'inspect' },
  esp32_doctor: { label: 'ESP32 体检', hint: 'ESP-IDF 工具链与工程状态', tone: 'purple', icon: 'inspect' },
  esp32_probe: { label: 'ESP32 探板', hint: '读真实板卡事实（芯片型号 / Flash / MAC）', tone: 'green', icon: 'usb' },
  esp32_build: { label: 'ESP32 编译', hint: 'idf.py 构建，返回 size 与错误', tone: 'orange', icon: 'hammer' },
  esp32_flash: { label: 'ESP32 烧录', hint: '高风险：按实际串口烧录并校验', tone: 'orange', icon: 'hammer' },
  esp32_logs: { label: 'ESP32 串口日志', hint: '串口日志与 apptrace', tone: 'green', icon: 'usb' },
  esp32_partition: { label: '分区表', hint: '分区规划与校验', tone: 'blue', icon: 'list' },
  esp32_ota_package: { label: 'OTA 清单', hint: 'OTA 镜像清单生成与验证', tone: 'blue', icon: 'box' },
  esp32_crash_decode: { label: '崩溃符号化', hint: 'Xtensa/RISC-V 崩溃回溯符号化', tone: 'purple', icon: 'inspect' },
};

export function toolLabel(name: string): string {
  const hit = TOOL_META[name];
  if (hit) return hit.label;
  // 固件引擎工具名按前缀给出可读标签（78 项不必逐条登记元数据）
  const m = /^(stm32|esp32|firmware)_(.+)$/.exec(String(name || ''));
  if (m) {
    const vendor = m[1] === 'esp32' ? 'ESP32' : m[1] === 'stm32' ? 'STM32' : '固件';
    return `${vendor} ${m[2].replace(/_/g, ' ')}`;
  }
  return name;
}

export function fmtClock(ts: number, withMs = false): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  const base = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  return withMs ? `${base}.${String(d.getMilliseconds()).padStart(3, '0')}` : base;
}

export function fmtShortTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fmtRelative(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分`;
  const d = new Date(ts);
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return '昨天';
  if (diff < 30 * 86400000) return `${Math.floor(diff / 86400000)}天`;
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(2)} MB`;
}

export function argDigest(tool: string, args: Record<string, any> | undefined): string {
  const a = args || {};
  if (tool === 'memory') return [a.scope === 'user' ? '用户记忆' : '工程记忆', a.action || 'list', a.category || '', a.query ? `"${a.query}"` : '', a.id || ''].filter(Boolean).join(' · ');
  if (tool === 'update_plan') return `${Array.isArray(a.steps) ? a.steps.length : 0} 个步骤`;
  if (tool === 'delegate_task') return [a.role || 'general', String(a.task || '').replace(/\s+/g, ' ').slice(0, 60)].filter(Boolean).join(' · ');
  if (tool === 'web_fetch') return String(a.url || '').slice(0, 90);
  if (tool === 'web_search') return String(a.query || '').slice(0, 80);
  if (tool === 'git_status') return '分支 / 改动 / 最近提交 / 远程';
  if (tool === 'git_diff') return [a.target || 'working', a.path ? String(a.path) : ''].filter(Boolean).join(' · ');
  if (tool === 'git_commit') return [String(a.message || '').slice(0, 60), a.all ? '全部' : Array.isArray(a.files) && a.files.length ? `${a.files.length} 个文件` : '', a.dry_run ? '预览' : ''].filter(Boolean).join(' · ');
  if (tool === 'git_clone') return [String(a.url || '').slice(0, 70), a.name || ''].filter(Boolean).join(' → ');
  if (tool === 'ask_user') {
    const qs = Array.isArray(a.questions) ? a.questions : [];
    const first = qs[0] && String(qs[0].question || '').replace(/\s+/g, ' ').slice(0, 60);
    return qs.length > 1 ? `${qs.length} 个问题 · ${first || ''}` : (first || '向用户确认需求');
  }
  if (tool === 'read_file') return String(a.path || '');
  if (tool === 'list_dir') return String(a.path || '.') + (a.max_depth ? ` · 深度 ${a.max_depth}` : '');
  if (tool === 'search_text') return `"${a.query || ''}"${a.path ? ' @ ' + a.path : ''}`;
  if (tool === 'code_map') return [Array.isArray(a.focus) && a.focus.length ? '聚焦 ' + a.focus.join('/') : '', a.max_functions ? `函数 ${a.max_functions}` : ''].filter(Boolean).join(' · ') || '全工程结构索引';
  if (tool === 'project_update') return [a.mcu ? `MCU=${a.mcu}` : '', a.buildCommand ? '构建命令' : '', a.flashCommand ? '烧录命令' : '', a.redetect ? '重新识别' : ''].filter(Boolean).join(' · ') || '更新工程配置';
  if (tool === 'schematic_analyze') return [a.path ? String(a.path) : '自动搜索原理图/网表', a.mcu_ref ? `MCU=${a.mcu_ref}` : ''].filter(Boolean).join(' · ');
  if (tool === 'debug_script_list') return a.category ? `分类：${a.category}` : '全部内置调试脚本';
  if (tool === 'debug_script_get') return `${a.id || ''}${a.save ? ' · 保存到工程' : ''}`;
  if (tool === 'inspect_artifact') return String(a.path || '（最新产物）');
  if (tool === 'serial_open') return [a.port, a.baud].filter((x) => x !== undefined && x !== '').join(' @ ');
  if (tool === 'serial_write') return (a.hex ? 'HEX ' : '') + String(a.text || '').slice(0, 80);
  if (tool === 'serial_recent') return a.lines ? `最近 ${a.lines} 行` : '最近 100 行';
  if (tool === 'wait_serial') return [a.contains ? `包含 "${a.contains}"` : '', a.pattern ? `正则 ${a.pattern}` : '', a.timeout_ms ? `${a.timeout_ms}ms` : ''].filter(Boolean).join(' · ');
  if (tool === 'read_skill') return String(a.name || '');
  if (tool === 'init_project_protocol') return a.force ? '覆盖已有文件' : '不覆盖已有文件';
  if (tool === 'chip_info') return String(a.mcu || '工程识别到的 MCU');
  if (tool === 'register_lookup') return [a.peripheral, a.register, a.query ? `含 "${a.query}"` : ''].filter(Boolean).join(' · ');
  if (tool === 'register_read') return [a.peripheral && a.register ? `${a.peripheral}.${a.register}` : '', a.field ? `位域 ${a.field}` : '', a.samples > 1 ? `${a.samples} 次采样` : ''].filter(Boolean).join(' · ');
  if (tool === 'firmware_doctor') return a.path ? String(a.path) : '烧录前只读体检';
  if (tool === 'ioc_inspect') return a.path ? String(a.path) : '自动搜索 .ioc';
  if (tool === 'ioc_plan' || tool === 'ioc_apply') {
    const ops = [a.serial_wire ? '补 SWD' : '', a.keep_user_code ? 'KeepUserCode' : '', a.set ? `set ${Object.keys(a.set).length}` : '', Array.isArray(a.remove) && a.remove.length ? `remove ${a.remove.length}` : ''].filter(Boolean).join('+');
    return [a.path ? String(a.path).split(/[\\/]/).pop() : '.ioc', ops || '查看参数'].join(' · ');
  }
  if (tool === 'ioc_restore') return a.backup_id ? String(a.backup_id) : '列出备份';
  if (tool === 'schematic_review') return [a.path ? String(a.path) : '自动搜索原理图', a.mcu_ref ? `MCU=${a.mcu_ref}` : ''].filter(Boolean).join(' · ');
  if (tool === 'diagnose_build') return a.run === false ? '分析上次构建' : `构建并诊断${a.max_errors ? ` · 前 ${a.max_errors} 条` : ''}`;
  if (tool === 'analyze_memory') return a.artifact_path ? String(a.artifact_path) : '最新产物（ELF/MAP/.m51/HEX）';
  if (tool === 'symbol_lookup') return [a.query ? `"${a.query}"` : '', a.address ? String(a.address) : '', a.disassemble_lines ? `反汇编 ${a.disassemble_lines} 行` : ''].filter(Boolean).join(' · ') || '占用最大的符号';
  if (tool === 'diagnose_fault') return a.text ? String(a.text).replace(/\s+/g, ' ').slice(0, 60) : (a.registers ? Object.keys(a.registers).map((k) => k.toUpperCase()).join(' / ') : '最近串口日志');
  if (tool === 'static_check') return [a.path || '全工程', Array.isArray(a.rules) && a.rules.length ? a.rules.join(',') : ''].filter(Boolean).join(' · ');
  if (tool === 'config_audit') return a.path || '全工程配置';
  if (tool === 'edit_file') return `${a.path || ''}${a.dry_run ? ' · 预览' : ''}`;
  if (tool === 'write_file') return `${a.path || ''}${a.mode ? ' · ' + a.mode : ''}${a.dry_run ? ' · 预览' : ''}`;
  if (tool === 'restore_backup') return a.id ? String(a.id) : '列出备份';
  if (tool === 'run_command') return String(a.command || '').slice(0, 90);
  if (tool === 'toolchain_doctor') return a.apply ? '探测并应用推荐构建命令' : '探测工具链与构建/烧录方案';
  if (tool === 'probe_list') return '';
  if (tool === 'target_info') return [a.interface, a.target, a.openocd_cfg].filter(Boolean).join(' · ') || '自动（按工程 MCU）';
  if (tool === 'flash_firmware') return [a.method || 'auto', a.port, a.file].filter(Boolean).join(' · ');
  if (tool === 'vector_table') return a.elf_path || '最新 ELF 向量表';
  if (tool === 'linker_audit') return 'MEMORY / 栈顶 / 堆栈预算 / LMA';
  if (tool === 'stack_usage') return `.su 栈帧 Top ${a.top || 15}`;
  if (tool === 'board_config') return a.query ? `查询 "${a.query}"` : '概览（.ioc / .dts）';
  if (tool === 'struct_layout') return String(a.type || '');
  if (tool === 'backtrace_decode') return String(a.text || '').replace(/\s+/g, ' ').slice(0, 70);
  if (tool === 'verify_all') return [a.build === false ? '分析上次构建' : '构建并全链路验证', Array.isArray(a.skip) && a.skip.length ? `跳过 ${a.skip.join(',')}` : ''].filter(Boolean).join(' · ');
  if (tool === 'peripheral_calc') return [a.kind, a.clock_hz ? `${a.clock_hz}Hz` : '', a.baud || a.bitrate || a.target_hz || a.period_us || ''].filter(Boolean).join(' · ');
  if (tool === 'target_memory') return [a.symbol || a.address, a.count ? `×${a.count}` : '', a.width ? `${a.width}bit` : ''].filter(Boolean).join(' · ');
  if (tool === 'target_connect' || tool === 'target_disconnect') return [a.interface, a.target, a.openocd_cfg].filter(Boolean).join(' · ') || '按工程 MCU 自动';
  if (tool === 'watch_variables') return [Array.isArray(a.items) ? a.items.map((x: any) => typeof x === 'string' ? x : (x.symbol || x.address)).join(', ') : (Array.isArray(a.symbols) ? a.symbols.join(', ') : ''), a.duration_ms ? `${a.duration_ms}ms` : ''].filter(Boolean).join(' · ');
  if (tool === 'target_registers') return '内核寄存器快照';
  if (tool === 'target_control') return String(a.action || '');
  if (tool === 'target_memory_write') return [a.symbol || a.address, a.width ? `${a.width}bit` : '', a.values ? `← ${JSON.stringify(a.values).slice(0, 40)}` : ''].filter(Boolean).join(' · ');
  if (tool === 'watch_variables') return [Array.isArray(a.items) ? `${a.items.length} 个变量` : (Array.isArray(a.symbols) ? `${a.symbols.length} 个变量` : ''), a.duration_ms ? `${a.duration_ms}ms` : '', a.interval_ms ? `每 ${a.interval_ms}ms` : ''].filter(Boolean).join(' · ');
  if (tool === 'rtt_start') return [a.address || '自动定位控制块', a.channel !== undefined ? `CH${a.channel}` : '', a.mode].filter(Boolean).join(' · ');
  if (tool === 'rtt_read') return [a.contains ? `包含 "${a.contains}"` : '', a.pattern || '', a.lines ? `${a.lines} 行` : ''].filter(Boolean).join(' · ') || '最近 100 行';
  if (tool === 'rtt_write') return String(a.text || '').slice(0, 80);
  if (tool === 'rtt_stop') return '';
  if (tool === 'project_overview') return '关键文件 / 工具链 / Git / 产物';
  try {
    const s = JSON.stringify(a);
    if (s === '{}') return '';
    return s.length > 100 ? s.slice(0, 100) + '…' : s;
  } catch { return ''; }
}
