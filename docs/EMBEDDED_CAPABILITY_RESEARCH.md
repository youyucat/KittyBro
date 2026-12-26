# KittyBro 嵌入式能力深度调研（2026-12-25）

## 结论

前版 `embedagent/kittybro@0.1.0-beta.1` 的嵌入式专精不是单一“串口工具”，而是五层能力栈：

1. **静态工程理解**：芯片库、SVD、ELF/DWARF、HardFault、外设计算、CubeMX/DTS、C/C++ 静态规则、链接脚本、栈/结构体/回溯。
2. **构建与固件诊断**：43 项工具链探测矩阵、构建计划、固件体检、`.ioc` 只读审计/计划、原理图与引脚冲突检查。
3. **在线目标访问**：探针枚举、OpenOCD 只读连接、目标内存/寄存器读取、GDB-MI/pyOCD/probe-rs/J-Link 调试后端、RTT、defmt 解码。
4. **仪器与测试**：仪器采集、I2C/SPI/UART 协议解码、功耗积分、YAML 测试计划、三态判定与证据包、串口时间线。
5. **固件引擎与语义层**：STM32CubeMX/ESP32 固件工具、`vendor/dsh-firmware`、semindex/code_map/impact_analysis、原理图/资料 RAG/errata、远程 HIL bench。

当前 Tauri 0.2.0-beta.1 已经真实恢复第 1 层主体与第 2 层的只读诊断工具，并打通第 3 层中的真实串口通道与持续采集；其余在线/仪器/固件引擎仍待迁移。

## 前版工具清单（按工厂）

| 前版工厂 | 定义的工具数 | 类别 |
|---|---:|---|
| `tools-embedded.cjs` | 11 | 工程概览、芯片/寄存器、构建诊断、内存、符号、Fault、静态检查、配置审计、外设计算 |
| `tools-deep.cjs` | 6 | 向量表、链接脚本、栈、板级配置、结构体布局、回溯解码 |
| `tools-toolchain.cjs` | 5 | 工具链矩阵、探针/串口枚举、OpenOCD 目标连接、烧录、目标内存读取 |
| `tools-firmware.cjs` | 6 | 固件体检、.ioc 审计/计划/应用/恢复、原理图审查 |
| `tools-build.cjs` | 3 | 构建计划与 facts 读写 |
| `tools.cjs` | 28 | 基础文件/搜索/网页/记忆/计划/AskUser/code_map/原理图/串口/技能/验证 |
| `tools-debug.cjs` | 12 | 探针连接、寄存器、目标控制、内存写入、变量观察、RTT、调试脚本 |
| `tools-debug-session.cjs` | 3 | 调试会话、快照、崩溃诊断 |
| `tools-instruments.cjs` | 4 | 仪器列表/采集、协议解码、功耗 |
| `tools-test.cjs` | 5 | 测试计划校验/运行/报告、串口捕获/时间线 |
| `tools-coding.cjs` / `tools-bench.cjs` / `tools-docs.cjs` / `tools-git.cjs` / `tools-knowledge.cjs` / `tools-prepared.cjs` / `tools-semantic.cjs` | 4/2/4/4/2/2/3 | 编码、远程 bench、手册/errata、Git、技能质量、预处理、语义查询 |

仅 `tools*.cjs` 定义约 104 个命名工具；`vendor/dsh-firmware` 内还有独立固件命令集，不在此计数内。

## 当前已适配（本地增强版）

兼容注册表 `embedded/legacy/registry.cjs` 现有 **31 个工具，25 可用、6 明确阻塞**。

### 已真实可用（25）

- 静态嵌入/深度分析（15）：`project_overview`、`chip_info`、`register_lookup`、`analyze_memory`、`symbol_lookup`、`diagnose_fault`、`static_check`、`config_audit`、`peripheral_calc`、`vector_table`、`linker_audit`、`stack_usage`、`board_config`、`struct_layout`、`backtrace_decode`。
- 工具链与目标只读（4）：`toolchain_doctor`、`probe_list`、`target_info`、`target_memory`（依赖 OpenOCD 与真实探针；无探针时返回真实错误，不伪造）。
- 固件/硬件配置只读（4）：`firmware_doctor`、`ioc_inspect`、`ioc_plan`、`schematic_review`。
- 构建只读计划（2）：`build_plan`、`facts_read`。

### 明确阻塞（6）

| 工具 | 原因 | 下一步 |
|---|---|---|
| `diagnose_build` | 旧版构建运行器未迁移 | 接入受管构建适配器，把 builder 状态/日志桥接到 Core |
| `register_read` | 在线探针后端未迁移 | 接入 probe/OpenOCD 只读内存读取并复用 `target_memory` |
| `flash_firmware` | 旧烧录运行器未迁移；不能绕过人工确认 | 专用烧录适配器 + 风险分级 + 人工确认 + 审计 |
| `ioc_apply` / `ioc_restore` | 会写工程文件，尚未接受管 worktree/备份链 | 在隔离 worktree 上执行，保留 diff/备份/恢复 |
| `facts_write` | 写工程缓存 | 接入托管工作区后再开放写 |

## 本轮新增并验证的能力

1. 迁入 `tools-toolchain.cjs`、`tools-firmware.cjs`、`tools-build.cjs` 及 `probe.cjs`、`ioc.cjs`、`schematic.cjs`、`facts.cjs`。
2. `probe_list` 真实使用 vendored `serialport` 枚举端口；本机返回 `COM9`、`COM10`，OpenOCD 可用，未检测到探针。
3. `toolchain_doctor` 在 RM-JIT-RC 上真实输出 43 项工具矩阵，其中 13 项可用（Arm GCC、clang、CMake、Ninja、Make、pio、OpenOCD 等按机器实况）。
4. `firmware_doctor` 真实通过 7 项检查：发现 `build_heavy_c/basic_framework.elf`（约 1418.7 KB）、CMake 构建通路、OpenOCD 烧录工具、SWD 引脚 PA13/PA14、KeepUserCode、无残留进程等。
5. `ioc_plan` 能对 `.ioc` 生成只读变更计划（例如 set PB0=GPIO_Output）并做安全/存在性检查，不修改文件。
6. Core `embedded_context_brief` 现在自动附带：可用/阻塞旧工具、工具链体检摘要、固件体检摘要、自动识别的构建计划；总管与岗位 brief 均自动获得。
7. 自动测试 15 项通过（新增工具链矩阵、固件医生、`.ioc` 只读计划、阻塞写工具拒绝等断言）。

## 关键差距（按价值排序）

1. **RTT/探针在线会话**：`probe.cjs`、`rtt.cjs`、`debug/*` 尚未接线；前端 RTT 卡片仍是明确占位。需要把 OpenOCD TCL RPC/pyOCD/probe-rs 作为持久 sidecar 会话接入，并沿用 `captures/<panel>/rtt.log|rtt.ndjson|meta.json` 落盘与 AI 被动读取。
2. **专用调试会话**：`debug_session_start`/`debug_snapshot`/`diagnose_crash`、变量观察、寄存器读取、defmt 解码。应在独立运行时与审计链中实现，不允许 AI 直接伪造成功。
3. **语义代码地图**：`tools-semantic.cjs`/semindex（compile_commands + clangd 可降级）与 `code_map`、impact_analysis，是提升 AI 改嵌入式代码准确率的最大静态杠杆。
4. **仪器/测试计划**：协议解码与功耗积分可先做纯离线解码；测试计划 YAML/三态判定/证据包需要受管执行器与串口时间线合并。
5. **固件引擎厂商事务**：CubeMX `ioc_apply/restore`、STM32/ESP32 工具链与 `vendor/dsh-firmware` 仍需按“只在隔离 worktree 写入 + 人工确认”接入。
6. **其余通用工具**：文件/网页/Git/记忆/技能类应按当前 Tauri 已有能力去重，不直接复活前版 Electron IPC 权限模型。

## 工程判断

- 本轮之后，嵌入式专精从“静态 + 串口”提升为“静态 + 工具链/固件诊断 + 构建计划 + 串口采集”，可支撑真实 STM32F4 工程的分析、体检与调试准备。
- 对真实芯片写入类工具（烧录、在线寄存器写、`.ioc` 应用）保持**未接入即明确阻塞**，比开放一个未经审计的半成品更可靠。
- 下一步最优先做 RTT/探针只读会话与 semantic/code_map；它们分别补齐“能看到运行期数据”和“AI 能准确找到代码影响面”两个核心短板。

## 从“数量”转向“好用”：高频工作流强化（第三轮）

这一轮不再增加注册工具数量，只打磨两个高频路径：

### 1. 编译失败 → 可执行修复建议（AI 与人类共用）

- 新增 sidecar `build-diagnose`：自动读取 `build_plan` 的构建命令（或调用方显式给 `command`），在工程根运行并捕获 stdout/stderr，使用前版 `builddiag.parseBuildLog` 识别 GCC/Clang/Keil/CMake/ld/ESP-IDF 常见格式。
- 返回精简结构化结果：`buildPassed/exitCode/timedOut/durationMs/summary{errorCount,warningCount,categories,envIssues,undefinedSymbols,multipleDefinitions,regionOverflows}/errors[{category,message,file,line,hint}]/outputTail/next`；默认最多 8 条错误，保留输出尾部 10 行，避免原始巨量日志灌入模型上下文。
- 错误类别自动附带行动建议：缺头文件、未定义符号、重复定义、链接区域溢出、工具链/PATH 环境、语法、类型；`next` 指出先修哪一类或下一步用 `linker_audit` / `analyze_memory` / `toolchain_doctor`。
- 支持 `timeoutMs`（5s~300s，默认 120s）；超时会终止进程树并返回 `timedOut=true`，不把超时当成功。
- 人类 `/build` 面板：命令非 0 退出时自动把原始输出交给本地 `parse-build-log`（不重复执行构建、不调用模型），在卡片里额外显示结构化错误、类别标签、文件行号和下一步；原始输出仍可查看。
- 在普通 GCC 工程测试夹具上验证：坏 C 文件返回 `buildPassed=false`、解析到错误并给出 hint/next；好 C 文件 `buildPassed=true/exitCode=0`。这避免只对 STM32/特定模板有效。

### 2. 减少 AI 工具调用成本

- `legacy-tools-list` 默认返回**精简目录**：name/risk/available/summary（最多 150 字）/args（参数名）/required；需要完整 `inputSchema` 才显式传 `full:true`。AI 不再为发现工具读取数十 KB schema。
- `embedded_context_brief` 不再把 25 个可用工具全部塞进每个 prompt；只给精选高频工具清单、阻塞项和 `build-diagnose` 首选路径，并提示“按当前问题只选 1~2 个，完整清单才调 `legacy-tools-list`”。
- 工程 brief 已有工具链/固件/构建摘要；按工程缓存，避免每轮重复探测。

### 自动测试

- Rust 测试 16 项通过：新增 `build_diagnose_works_on_a_plain_gcc_project_with_compact_actionable_errors`，以及精简/完整工具列表切换、brief 精简提示断言。

### 3. 软件响应速度与缓存（第四轮）

实测原实现：总管首次派工若同步构建完整 brief，会串行执行 `project-context`(442ms)、`legacy-tools-list`(1531ms)、`toolchain_doctor`(4011ms)、`firmware_doctor`(3601ms)、`build_plan`(6881ms)，累计约 **16 秒**才会发出 worker prompt，明显拖慢派工。

- **快速首轮 + 后台预热**：`context_brief_fast` 只做一次 `project-context` 静态扫描（实测约 0.44s），立即返回 MCU/ELF/静态发现/高频工具索引；Core 随后后台运行完整诊断，完成后原子替换缓存。总管与岗位不会等待 43 项工具链探测。
- **stale-while-revalidate**：Core 缓存记录 `(text, Instant, enhanced)`；180 秒 TTL 到期后先返回旧上下文，同时后台刷新；并发刷新由 `embedded_context_pending` 去重，避免同一工程重复启动探测。完整诊断首次预热完成后下次调用自动升级。
- **并发探测**：`context_brief` 将 toolchain/firmware/build_plan 三路只读 sidecar 放入独立线程并发执行，从串行累加改为取最慢一路；brief 不再为了可用数调用 `legacy-tools-list`，改用内置高频索引。
- **跨进程工具链缓存**：`toolchain_doctor` 结果按 root 写临时目录缓存 10 分钟，后续 `legacy-tool-call` 复用时返回 `_cache:{hit:true,ageMs}`；显式 `refresh:true` 强制重探测并刷新缓存，兼顾速度与可控刷新。
- **根因聚类**：`build-diagnose` 在精简 errors 基础上附带 `firstCause` 与最多 4 个 `clusters`（kind/key/count/advice），多错误时先给根因方向，减少 AI 逐条猜测。
- 以上不改变工具数量，也不改变 AI 调用接口；属于纯软件性能/上下文工程质量优化。自动测试 16 项继续通过（新增 fast brief 不触发慢工具链探测断言）。

### 4. 软件极限优化二：剖析到每一毫秒（第五轮）

- Node 侧剖析：`createRegistry` 约 1.43s 中 `store.open` 的 `detectToolchains()`（where/reg/VS 搜索）占绝大部分，构建全部 31 个工具定义本身仅约 2ms。
- `listTools` 改为只用静态工厂构造元数据（不打开工程），实测 `legacy-tools-list` **1531ms → 110~137ms**。
- 迁入的前版 `project.cjs` 的 `detectToolchains()` 增加 60s 磁盘缓存（where/reg 探测结果），加速 `store.open` 后的工具调用。
- 常驻 warm sidecar：Tauri `embedded_tool` 对静态/只读命令走 `EmbeddedRuntime.call("embedded-tools", ...)` 复用 Node 进程；sidecar 内 registry 按 root 缓存 60s，重复调用不复现项目扫描。
- `EmbeddedRuntime` 从全局单锁改为每会话 `Arc<Mutex<SidecarSession>>`：长时间工具链/固件探测不再阻塞串口轮询或其他独立 sidecar 会话。
- 恢复语义理解：新增 `semantic_query`、`impact_analysis`、`active_implementation`（前版 semindex：compile_commands + clangd 优先，缺失时正则降级并标记 `confidence=low`）；索引元数据写入用户数据目录而非项目 `.kittybro`。在 RM-JIT-RC 上 `semantic_query {symbol:"main"}` 返回 `boards/a_board/Src/main.c` 的 fallback 定义，`impact_analysis` 返回 caller 数据；兼容层现 **34 项、28 可用、6 阻塞**。
