# embedagent（KittyBro）专精嵌入式 Agent 工具 · 能力盘点与完善方案

> 调研范围：本仓库只读通读（`electron/` 75 个内置工具定义、76 个厂商引擎工具、33 个技能、45 个核心模块）+ 14 个指定外部项目 + 近两年 15 篇相关论文/报告。
> 本轮不修改任何代码，只产出方案文档。
> 基线：`b363df4`（含当前未提交工作区状态）。

---

## 目录

- [1. 结论先行](#1-结论先行)
- [2. 现状盘点](#2-现状盘点)
- [3. 外部项目对标](#3-外部项目对标)
- [4. 前沿研究结论](#4-前沿研究结论)
- [5. 目标能力模型](#5-目标能力模型)
- [6. 落地设计（按模块）](#6-落地设计按模块)
- [7. 路线图与验收指标](#7-路线图与验收指标)
- [8. 反向清单：不建议做的事](#8-反向清单不建议做的事)
- [附录 A 资料清单](#附录-a-资料清单)
- [附录 B 工具分组与命名建议](#附录-b-工具分组与命名建议)
- [附录 C 关键文件索引](#附录-c-关键文件索引)

---

## 1. 结论先行

### 1.1 三句话结论

1. **能力面已经很宽，但深度集中在校验型工具上，缺两样东西：编译器级语义，和可判定的结果。**
   现在能把工程识别、构建、烧录、串口、探针、芯片数据、`.ioc` 事务、原理图分析串起来（[tools.cjs](../electron/lib/tools.cjs)、[tools-toolchain.cjs](../electron/lib/tools-toolchain.cjs)、[tools-firmware.cjs](../electron/lib/tools-firmware.cjs)），但"读懂这次构建真正编译进去的那份代码"和"证明改完在真机上确实对"这两件事都还没有落地机制。

2. **论文与工业界在近两年收敛到同一个结论：嵌入式 agent 的成败取决于闭环反馈的等级，而不是模型大小。**
   EmbedGym 实测：只给编译反馈（L1）时 99.7% 能构建成功，但其中 **19.9% 在硬件断言上失败**；开放"主动激励 + 状态读取"（L3-I）后，各模型提升 4.9%–14.7%，Zephyr/ESP-IDF 上提升更大（+14.5% / +11.6%）。LoopHIL 把仪器接进环后任务完成率 55% → 82%，最难任务 9% → 82%。Embedded Arena 里前沿模型在**没有硬件反馈时部署成功率 0%**。

3. **技能（Skills）是当前投入产出比最高的一块，但必须"人类专家 + 失败模式驱动"地写，不能靠模型自动生成。**
   IoT-SkillsBench（378 次真机验证）结论：无技能基线在 ESP-IDF/Zephyr 上 42 个任务只成功 26/24 个；LLM 自动生成的技能**收益不稳定甚至变差**（token 还更高）；人类专家技能把三个平台都做到 40/42 左右近乎满分。这正好说明本仓库 33 个 `SKILL.md` 的方向是对的，但需要**结构化元数据 + 质量门 + 按平台/外设组织**。

### 1.2 方案主线（四层递进）

```
知识层（技能/RAG/勘误）  ── 提供"该怎么写"的约束        ← 低成本、论文证据最强、先做
        ↓
语义层（编译数据库 + clangd + DWARF） ── 只读"真正被编译的那份代码"
        ↓
判定层（测试计划 + 断言 + 证据包）    ── 证明"改完真的对"
        ↓
执行层（构建/烧录/调试/仪器/串口）    ── 已有基础，做统一与补深
        ↑
安全层（权限闸 + 设备租约 + 审计链 + 不可信输入隔离）── 全程横向支撑
```

### 1.3 优先级总表

| 优先级 | 事项 | 解决的核心问题 | 成本 | 依赖 | 验收口径 |
|---|---|---|---|---|---|
| **P0-1** | 构建感知语义层（compile_commands + clangd LSP + 符号/调用/活跃实现查询） | 读错实现、跟随错误预处理分支、上下文浪费 | M | 无（可降级） | 同类问题 token 降 ≥50%；"当前构建激活的实现"查询正确率 ≥90% |
| **P0-2** | 硬件闭环判定层（YAML 测试计划 + 断言 + 证据包 + 判定器） | 无法自证"改对了"；构建通过≠真机通过 | M | 现有 serial/register/watch | 一条命令产出 pass/fail + 证据目录；误判（假成功）为 0 |
| **P0-3** | 技能 2.0（元数据、按平台/外设检索、质量门、失败模式驱动） | 技能不可检索、质量不可控、注入 context 过多 | S | 无 | 技能命中率、技能加载 token 下降、真机任务成功率提升可测 |
| **P0-4** | 工具契约统一 + 不可信输入隔离 | 75+76+MCP 工具无统一风险/前置/成本模型；MCP 注入面 | S–M | 无 | 风险分级不再靠硬编码表；外部内容带 `untrusted` 标记 |
| **P1-1** | 调试后端抽象（OpenOCD / probe-rs / J-Link / GDB-MI）+ defmt + 崩溃诊断统一 | 探针栈单一（仅 OpenOCD TCL-RPC）；RTT 无 defmt | M | P0-4 | 三种探针同一工具面；Cortex-M 崩溃一次调用出结论 |
| **P1-2** | 评估与回归体系（基准任务集 + 轨迹记录 + 成本/通过率） | 无法证明改动有效、无法防回归 | M | P0-1/2 | 20 条任务可一键跑；有 pass@1 与 token/任务曲线 |
| **P1-3** | 构建事实增强（生成 compile db、多配置/多板、错误聚类） | 构建靠一条命令字符串，无增量/多目标语义 | M | P0-1 | 构建诊断可定位到文件:行:列 + 最小复现命令 |
| **P1-4** | 审计链 + 设备租约 | 多会话/多人抢探针；硬件动作无不可篡改记录 | S | P0-2 | 每次硬件动作有 SHA-256 链；租约冲突被拒 |
| **P2-1** | 仪器扩展（逻辑分析仪 / 示波器 / 功耗）+ 协议解码 | 目前只有串口字节流与 JustFloat 波形 | L | P1-1 | 至少 I2C/SPI/UART 解码与一次功耗测量闭环 |
| **P2-2** | 数据手册 / 勘误 RAG + 规格知识图谱 | 手册靠 `web_fetch` 现抓，无结构化事实 | L | P0-3 | 寄存器/勘误问答带出处与页码 |
| **P2-3** | MCP 双向与官方生态互通（ST/ESP 官方 MCP、作为 server 暴露自身能力） | 生态孤岛 | M | P0-4 | 能接入官方 MCP 并复用其工具；自身能力可被其他 agent 调用 |
| **P2-4** | 共享 bench / 远程 HIL | 单机单人，无法团队复用板卡 | L | P1-4 | 局域网内提交测试计划并取回报告 |

---

## 2. 现状盘点

### 2.1 运行形态

Electron + React + TypeScript 桌面工作台；主进程承担全部文件/网络/进程能力，渲染层通过 preload 的受限 IPC 访问；另有一个 Rust 原生引擎 `ea-engine`（并行文本搜索 + 代码结构索引）。这是一个**正确的架构选择**：Agent 内核与硬件访问都在主进程，天然适合做权限闸与审计（见 [SECURITY.md](../SECURITY.md)）。

### 2.2 Agent 内核现状

| 机制 | 现状 | 位置 |
|---|---|---|
| 主循环 | 单轮多步循环，直到模型不再调用工具；支持中断、错误重试、流式输出；每步动态生成工具列表 | [loop.cjs](../electron/lib/loop.cjs#L354-L438) |
| 上下文治理 | 有工具结果压缩、重复 `read_file` 保护、只读结果缓存、token 估算与上下文占用显示 | [loop.cjs](../electron/lib/loop.cjs#L259-L351) |
| 提示词 | 单一超长系统提示（工程画像 + 能力检测 + 工作方式 30+ 条 + 技能索引 + 契约节选），前缀缓存优化（变化内容追加到末条 user） | [main.cjs](../electron/main.cjs#L690-L766)、[loop.cjs](../electron/lib/loop.cjs#L230-L232) |
| 工具注册 | 8 个模块装配 75 个内置工具 + 76 个厂商引擎工具常量（引擎注释记为 78；命名空间 `stm32_`/`esp32_`/`firmware_`），按工程事实裁剪后下发 | [tools.cjs](../electron/lib/tools.cjs#L7-L13)、[tools.cjs](../electron/lib/tools.cjs#L796)、[tools.cjs](../electron/lib/tools.cjs#L1009-L1033) |
| 风险与审批 | 硬编码集合 + 逐工具 `if` 判断，分 low/medium/high，高风险弹审批卡片 | [tools-meta.cjs](../electron/lib/tools-meta.cjs#L7-L47) |
| 子代理 | 只读角色（explorer/reviewer/debugger/general），独立上下文，只回摘要 | [subagent.cjs](../electron/lib/subagent.cjs#L2-L57) |
| 记忆 | 用户级 + 工程级分文件 JSON；add/list/search/remove；渲染进提示词 | [memory.cjs](../electron/lib/memory.cjs#L26-L49)、[memory.cjs](../electron/lib/memory.cjs#L170-L203) |
| 技能 | 扫描 `templates/skills/*/SKILL.md` 与工程 `skills/`、`.agents/skills/`、`.trae/skills/`；工程同名覆盖内置；只解析 `name/description` frontmatter | [skills.cjs](../electron/lib/skills.cjs#L29-L73) |
| Hooks | `.embedagent/hooks.json` 的 `pre_tool`/`post_tool` 脚本，pre 非零可阻断 | [hooks.cjs](../electron/lib/hooks.cjs#L1-L3) |
| MCP | 仅 stdio JSON-RPC 客户端，`tools/list` 发现后注册为 `mcp__server__tool`，外部工具默认 medium 风险 | [mcp.cjs](../electron/lib/mcp.cjs#L1)、[tools-meta.cjs](../electron/lib/tools-meta.cjs#L26) |

**评价**：内核是完整可用的 agent harness，工程化程度（备份/恢复、审批摘要、工具缓存）明显高于同类实验项目。短板不在"有没有 loop"，而在**上下文从哪里来**（语义层）和**结果怎么算对**（判定层）。

### 2.3 嵌入式能力矩阵

| 层 | 已有能力 | 实现位置 | 成熟度 |
|---|---|---|---|
| 工程识别 | 识别 Keil/IAR/CMake/PlatformIO/ESP-IDF/Zephyr/Arduino/Makefile；MCU/Flash/RAM/构建/烧录/串口配置 | [project.cjs](../electron/lib/project.cjs)、[tools-embedded.cjs](../electron/lib/tools-embedded.cjs#L203-L245) | 好 |
| 构建 | 单条构建命令执行、流式日志、结构化诊断（GCC/Clang/Keil/链接/CMake/环境类）、错误分类 | [builder.cjs](../electron/lib/builder.cjs#L36-L44)、[builddiag.cjs](../electron/lib/builddiag.cjs#L3-L183) | 中（无编译数据库/多目标） |
| 烧录 | 多后端探测（OpenOCD/pyOCD/J-Link/CubeProgrammer/st-flash/dfu-util/esptool/nrfjprog/picotool/avrdude）、烧录前体检、高风险审批、产物 SHA | [tools-toolchain.cjs](../electron/lib/tools-toolchain.cjs#L362-L388)、[tools-firmware.cjs](../electron/lib/tools-firmware.cjs#L132-L212) | 好（建议型为主） |
| 在线调试 | OpenOCD TCL-RPC 持久会话、内存/寄存器、复位/暂停、实时变量、RTT 双后端、GDB/pyOCD/OpenOCD 脚本库 | [probe.cjs](../electron/lib/probe.cjs#L1)、[rtt.cjs](../electron/lib/rtt.cjs#L1-L3)、[debug-scripts.cjs](../electron/lib/debug-scripts.cjs) | 中（单探针栈、无 defmt/trace） |
| ELF/内存分析 | ELF 节/符号表自解析，`size/nm/objdump/addr2line/readelf` 外部工具补充；栈用量、向量表、链接审计、结构体布局 | [elf.cjs](../electron/lib/elf.cjs#L2-L108)、[tools-deep.cjs](../electron/lib/tools-deep.cjs) | 中（无 DWARF 类型） |
| 芯片数据 | 内置芯片库 + SVD 解析 + 寄存器/位域查询 + 外设参数计算 | [chips.cjs](../electron/lib/chips.cjs)、[svd.cjs](../electron/lib/svd.cjs) | 中（覆盖有限） |
| 代码智能 | `code_map` 正则抽取 C 函数 + 标识符词频排序（repo-map 思路）；`search_text` 并行搜索 | [main.rs](../native/ea-engine/src/main.rs#L219-L345) | 弱（非 AST） |
| LSP | 仅"clangd 是否安装 + 怎么装"的检测；**真正的 LSP 客户端明确标注为下一步** | [lsp.js](../electron/vendor/dsh-firmware/lib/engine/lsp.js#L1-L6) | 缺 |
| 串口 | 原样字节流、HEX/文本、时间戳、等待匹配、最近输出；UI 侧 JustFloat 波形 | [serial.cjs](../electron/lib/serial.cjs#L68-L168) | 中（无协议解码/capture 条件） |
| 静态检查 | 9 条正则启发式规则（ISR 阻塞/打印/分配/浮点、临界区、unsafe libc、大栈） | [staticcheck.cjs](../electron/lib/staticcheck.cjs#L7-L19) | 弱（正则级） |
| 配置审计 | ESP-IDF sdkconfig / Zephyr Kconfig 关键项审查 | [configaudit.cjs](../electron/lib/configaudit.cjs#L149-L180) | 中 |
| `.ioc` 事务 | inspect → plan（含 SWD/KeepUserCode 校验，`plan_sha`）→ apply → restore，自动备份 | [ioc.cjs](../electron/lib/ioc.cjs)、[tools-meta.cjs](../electron/lib/tools-meta.cjs#L71-L72) | 好（可作为事务化范本） |
| 原理图 | KiCad/Eagle/Protel 网表解析、引脚矩阵、评审、`.ioc` 草案建议（带置信度） | [schematic.cjs](../electron/lib/schematic.cjs) | 中 |
| 硬件侧（ECAD） | 通过 vendored `dsh-ecad` 家族能力（PCB/Gerber/BOM/EMC 等）在引擎内可用 | [electron/vendor/dsh-firmware](../electron/vendor/dsh-firmware) | 有但未产品化 |

### 2.4 技能与知识现状

33 个内置技能（[templates/skills](../electron/templates/skills)），可分为：

- **流程型（可复用方法论）**：`plan-and-execute`、`systematic-debugging`、`code-change-workflow`、`build-verify`、`token-efficient-context`、`brainstorming-clarify`、`git-github-workflow`、`probe-troubleshooting`。
- **平台型**：`stm32-workflow`（23KB）、`esp32-workflow`（13KB）、`esp-idf-workflow`、`zephyr-workflow`、`mcs51-workflow`、`toolchain-setup`、`greenfield-bootstrap`。
- **外设/专题型**：`can-bus`、`dma-cache`、`low-power`、`control-loop-tuning`、`bootloader-iap`、`firmware-security`、`rtos-debug`、`memory-optimization`、`register-peripheral`、`cmsis-pack`、`schematic-pin-analysis`、`live-variable-watch`、`rtt-debugging`、`serial-debug`、`fault-analysis`、`target-inspection`、`embedded-bringup`、`oss-embedded-tools`。

结构性缺陷：**只有 `name` + `description` 两个字段**（[skills.cjs](../electron/lib/skills.cjs#L15-L27)），无法按"MCU 型号 / 框架 / 外设 / 已验证硬件"检索；没有质量门；没有失败模式索引；没有版本与验证时间。

### 2.5 缺口清单（带证据）

| 编号 | 缺口 | 证据 | 直接后果 |
|---|---|---|---|
| G1 | 无构建感知语义层 | clangd 只检测不接入（[lsp.js](../electron/vendor/dsh-firmware/lib/engine/lsp.js#L1-L6)）；`compile_commands.json` 仅硬编码 3 条路径（同文件 L36-L44）；`code_map` 是正则+词频（[main.rs](../native/ea-engine/src/main.rs#L268-L345)） | 读错未参与构建的实现；跟错 `#ifdef` 分支；漏掉回调/函数指针可达路径；大量无谓读文件 |
| G2 | 无判定层（无测试计划/断言/证据） | 只有 `verify_all`（构建为主）与零散只读检查；没有"运行一次 → 断言 → 出报告"的编排 | 构建通过即宣称完成；真机行为错误无法发现；用户需人工复验 |
| G3 | 技能不可检索、质量不可控 | frontmatter 仅解析 `name/description`；无平台/外设标签 | 技能靠模型"猜名字"；加载整篇浪费 token；低质技能无人发现 |
| G4 | 工具契约不统一 | 风险分级靠 `if` 链（[tools-meta.cjs](../electron/lib/tools-meta.cjs#L24-L47)）；工具无 `requires/group/cost` 元数据；厂商层三套命名（`stm32_*`/`esp32_*`/`firmware_*`） | 风险判定易漏；模型在 150+ 工具里选择困难；新增工具必须改多处 |
| G5 | MCP 单传输、无注解、无注入防护 | 仅 stdio（[mcp.cjs](../electron/lib/mcp.cjs#L1)）；外部工具统一按 medium；未处理工具描述投毒与输出注入 | 无法接 HTTP/SSE 官方 MCP；恶意/被污染的工具输出可影响主流程 |
| G6 | 调试栈单一 | 核心会话仅 OpenOCD TCL-RPC（[probe.cjs](../electron/lib/probe.cjs#L1)）；RTT 无 defmt 解码（[rtt.cjs](../electron/lib/rtt.cjs#L1-L3)）；无 SWO/ETM trace、无条件断点/观察点 | 部分探针/芯片覆盖不足；日志是原始字节；时序类问题无法定位 |
| G7 | 无 DWARF 类型信息 | [elf.cjs](../electron/lib/elf.cjs#L102-L108) 只解析符号表，类型/结构体展开依赖外部工具 | 无法按变量名读复杂结构体、无法不中断采样 |
| G8 | 串口缺"条件捕获/时间线" | [serial.cjs](../electron/lib/serial.cjs#L68-L168) 只有收发与等待 | "发命令→等终止符→一次取回带时间戳的帧"需要多轮问模型，时序抖动不可控 |
| G9 | 构建无编译数据库/多配置 | 单条命令字符串（[builder.cjs](../electron/lib/builder.cjs#L39-L44)） | 语义层无输入；Debug/Release/多板切换靠用户改配置 |
| G10 | 无评估与轨迹 | 仓库无 `evals/`；无轨迹落盘与指标 | 改动好坏只能靠体感；回归不可测 |
| G11 | 无设备租约与审计链 | 只有 `firmware_doctor` 检查端口占用（[tools-firmware.cjs](../electron/lib/tools-firmware.cjs#L188-L192)） | 多会话抢探针；硬件动作记录可被覆盖 |
| G12 | 系统提示过长且与工具数量耦合 | 30+ 条流程规则 + 150 个工具（[main.cjs](../electron/main.cjs#L716-L766)） | 提示成本高、规则漂移、工具选择噪声 |

---

## 3. 外部项目对标

### 3.1 一览

| # | 项目 | 核心做法（一句话） | 最值得借鉴 | 落到本方案 |
|---|---|---|---|---|
| 1 | agentic-hil | 把真机测试做成**硬闸**：YAML 测试计划 + 权限配置 + 设备租约 + SHA-256 审计链 | 配置在工作区之外、agent 只能收窄权限、失败运行保留失败判定 | M2 判定层、M6 安全 |
| 2 | openocd-mcp | 按**变量名/寄存器名**读写，DWARF 类型展开，不停机实时变量，SVD 位域解码，条件断点/观察点，下载 OpenOCD | "名字化"接口 + 只读/擦除/容量限制的权限层 | M5 调试抽象、M2 断言 |
| 3 | embedded-debugger-mcp | 一套工具面 + 两个可换后端（probe-rs / OpenOCD GDB RSP），RTT defmt 解码，`diagnose_fault`/`unwind_exception`，随包 CLI + skill | 后端抽象与"AI 只看到一套工具" | M5 |
| 4 | esp-workspace-mcp | ESP-IDF 全自动工作区：路径沙箱 + 带超时/后台任务的 shell + `idf.py`/eim 构建 | 沙箱化 shell 与后台任务模型 | M8、M6 |
| 5 | fw-context-mcp | 从 `compile_commands.json` + libclang 建**持久语义索引**（37 个 MCP 工具），含回调注册、函数指针间接调用、活跃实现、影响面 | "给最小可用、与构建一致的上下文"；真实案例 5.4 万 token vs 估算 580 万 token | **M1 语义层（核心参照）** |
| 6 | jlink-mcp | 48 个工具但以**工作流工具**开头（`start_debug_session`/`snapshot`/`diagnose_crash`），9800 器件库检索，SVD 外设解码，`check_setup` 一次体检 | 工作流级封装 > 原子工具堆叠；真机 CI | M1/M4/M5 |
| 7 | dbgprobe-mcp-server | 有状态会话 + ELF/SVD 加载 + 结构化 JSON 返回 + RTT | 会话状态与结构化结果契约 | M5 |
| 8 | dsh-ecad | 硬件侧闭环：源文件 → 原理图 → PCB → Gerber/BOM，含 **netgate 门禁**、DFM/EMC 体检、成本；通过 `dsh/mcu.json` 与固件侧交换事实 | 事实文件 + 门禁 + 事务化写 + "不猜器件" | M8 事实文件、M2 门禁 |
| 9 | serialkit | 一个原生 daemon 同时服务 UI 与 MCP；`capture`（按 `untilHex`/`silenceMs` 等停止）、`timeline`（毫秒级计划 + 抖动测量）、orchestrator 冒烟 | **条件捕获 + 时间线** 是串口 agent 的关键抽象 | M2 断言原语、M8 |
| 10 | embedded-agent-skills | 面向嵌入式/协议的技能合集 | 技能组织方式 | M3 |
| 11 | Embedder 技能文档 | 技能规范：`name/description`、目录约定（项目 `.embedder/skills`、`.agents/skills`、`.claude/skills`）、安装器校验（名称/大小/符号链接）、**按厂商与板卡自动加载**、仪器类技能（Saleae/DSLogic/PPK2/Joulescope）、MISRA/CERT 技能 | 技能的分发与匹配规则、仪器技能清单 | M3、P2-1 |
| 12 | Jeffallan/claude-skills | 技能工程化：工作流切片、渐进披露、可组合 | 技能粒度与索引 | M3 |
| 13 | crosspad-mcp | 面向具体硬件产品的 MCP：真机或**模拟器**都能 build/flash/test，危险动作前询问，先跑模拟器再上板 | "先仿真、后真机"的两级验证 | M2 分级验证 |
| 14 | STM32Cube for Agentic AI | 厂商官方：STM32 专用 skills + MCP servers + 基于手册/参考代码的 **RAG** + 验证过的参考代码 + **Errata hunter**，模块化安装，明确目标是降幻觉降 token | 官方事实源与"勘误"这一被忽视的知识类型 | M3/P2-2 生态互通 |

### 3.2 三个可直接照搬的模式

**(1) 工作流工具优先（jlink-mcp 的做法）**
它把 48 个原子工具压成三个入口：`start_debug_session`（一次把 GDB server + RTT + 启动日志都拉起来）、`snapshot`（一次拿全状态）、`diagnose_crash`（一次给结论）。本仓库已经有一半（`project_overview`、`firmware_doctor`、`diagnose_fault`），但**调试侧缺 `debug_session_start` 和 `snapshot`**，这是 P1 里最便宜的高价值项。

**(2) 条件捕获与时间线（serialkit 的做法）**
模型一次调用要 1–3 秒，而串口时序是毫秒级。把"发送 → 等待 → 截止条件"做成一次调用，并返回每帧相对发送时刻的 `tMs`，能消除"模型轮询导致错过窗口"的系统性问题。建议直接内建到 `serial_*` 与测试计划执行器里（见 M2 的 `capture` 原语）。

**(3) 门禁式交付（dsh-ecad + agentic-hil 的做法）**
dsh-ecad 的 `netgate`（网表↔PCB 对账）与 agentic-hil 的硬闸本质相同：**在交付前用确定性检查拦住"看起来对"的结果**。本仓库已有 `.ioc` 的 `plan → plan_sha → apply → restore` 事务，应把这一模式推广到：链接脚本/分区表/sdkconfig/DTS 的修改，以及"烧录前产物边界与容量校验"。

---

## 4. 前沿研究结论

### 4.1 五条关键结论（带数字）

1. **反馈等级 > 模型规模。** EmbedGym（arXiv 2611.21845）把反馈分三级：L1 编译、L2 运行（串口日志）、L3 交互（可注入激励、读组件状态）。L1 下 99.7% 能构建，但 19.9% 的运行断言失败；L2 只提升 0.9%（甚至有 13/48 组合变差）；**L3 提升 4.9%–14.7%**，在 ESP-IDF/Zephyr 上分别 +11.6%/+14.5%。含义：**加"被动日志"没用，要能主动激励与读状态。**
2. **把仪器接进环，收益最大。** LoopHIL（arXiv 2610.24231）用类型化工具 + 特征级仪器（频谱仪/逻辑分析仪/功率计）+ 验证阶梯 + 代码内安全限，完成率 55%→82%，最难任务 9%→82%，同等完成条件下时间与输出 token 各降 1.7×。
3. **没有硬件反馈，前沿模型也会 0 分。** Embedded Arena（arXiv 2606.16190）：Claude Opus 4.7 / Gemini 3.1 Pro 在无硬件反馈时部署成功率 0%，接入硬件在环后 3 次迭代首次部署成功、7 次内超过人类专家。
4. **技能质量是决定性的，且人类专家显著优于 LLM 生成。** IoT-SkillsBench（arXiv 2603.19583，378 次真机验证）：无技能在 ESP-IDF/Zephyr 上 42 题只成功 26/24；LLM 自生成技能不升反降（token 更高）；人类专家技能达到 40/42、40/42、39/42。专家被要求"少贴代码、多写散文、一技能一外设/框架组合"。
5. **技能需要"渐进披露 + 元数据检索"，而不是全量注入。** 相关研究（ACL 2026 REALM、arXiv 2609.35692）表明：先用 frontmatter 让模型选择、再加载正文，显著优于全量 eager loading；同时 arXiv 2608.08453 分析 13.8 万个 `SKILL.md` 发现大量公开技能"不可复用"（源于单次任务/单仓库），说明质量门与模板是必要的。

### 4.2 论文/报告清单

| 方向 | 文献 | 对本项目的直接用处 |
|---|---|---|
| 嵌入式 agent 基准 | EmbedAgent（2506.11003） | 自动提交 + 硬件观测的评测范式；可参考其任务/断言设计 |
| 自动化嵌入式开发 | EmbedGenius / AutoEmbed（2412.09058） | 库依赖解析（名称相似度+版本数+架构兼容）、API 表/功能表知识注入、编译环 + 烧录环双层修复、PII 过滤与高风险确认 |
| 无硬件仿真闭环 | EmbedGym（2611.21845） | L1/L2/L3 反馈分级、sim-to-real 一致率、false discovery rate 指标 |
| 硬件在环 harness | LoopHIL（2610.24231） | 类型化工具、仪器接入、验证阶梯、代码内安全限 |
| 闭环评测方法 | 2610.11447 | 四种反馈场景（一次性/自验证/CI 红绿/oracle 详细反馈）可作为内部评测配置 |
| 技能与真机 | IoT-SkillsBench（2603.19583） | 技能元数据格式、专家技能写法、评测分层（L1 基础外设/L2 协议/L3 系统集成） |
| 优化闭环 | Embedded Arena（2606.16190） | 编译-烧录-测量-迭代的优化循环与指标 |
| 早期 HIL 研究 | 2307.03817 | "失败也常给出有用推理" → 失败轨迹要落盘复用 |
| 编译修复 | PhantomRun（2602.20284） | CI 编译失败自动修复（45%），可作 `diagnose_build` 的后续自动化 |
| 规格理解 | ChipMind（2512.05371） | 长规格 → 领域知识图谱 + 自适应检索（+34.59%） |
| 手册抽取 | 2608.28439 | 数据手册抽取要按"调度/执行"分层插桩评估，不能只看保真度 |
| 代码检索 | 2510.04905 / 2509.25257 / 2505.16901 | 图结构检索（调用图/变量级依赖）优于纯文本检索 |
| 技能披露 | 2609.35692 / ACL 2026 REALM / 2608.08453 | 渐进披露；技能可复用性质量门 |
| Agent 效率 | 2601.14192 | 上下文压缩、工具调用最小化、受控搜索 |
| MCP 安全 | 2506.02040 / 2508.14925（MCPTox）/ 2509.24272 | 工具描述投毒、工具输出注入、名称冲突三类攻击 → 必须做隔离与白名单 |

### 4.3 对设计的直接影响（结论到动作）

| 研究结论 | 设计动作 |
|---|---|
| L3 交互比 L2 日志有效得多 | 测试计划必须支持"发激励 + 读状态"（串口写、寄存器读、内存读、复位），而不只是抓日志 |
| 仪器接进环收益最大 | P2-1 至少在串口线上做 I2C/SPI 解码与时间线；预留仪器适配器接口 |
| 无 HIL 即 0 分 | `verify_all` 升级为"构建 + 真机断言"两段式，默认第二段在检测到探针/串口时启用 |
| 技能质量 > 数量 | 建立技能质量门与"失败模式驱动"编写流程；禁止 LLM 直接写内置技能 |
| 渐进披露 | 提示词只放技能名 + 一句话 + 标签；正文按需 `read_skill` |
| MCP 三类攻击 | 工具注解、可信域、输出隔离、名称冲突检测 |

---

## 5. 目标能力模型

### 5.1 六层架构（目标态）

```
┌──────────────────────────────────────────────────────────────────────┐
│ L6 评估与进化   eval 任务集 / 轨迹 / pass@1 / 成本 / 技能迭代建议      │  缺
├──────────────────────────────────────────────────────────────────────┤
│ L5 知识        Skills 2.0 / 手册与勘误 RAG / 参考代码 / 事实文件        │  有雏形
├──────────────────────────────────────────────────────────────────────┤
│ L4 验证        测试计划 / 断言（串口·寄存器·内存·时序）/ 证据包 / 判定  │  缺
├──────────────────────────────────────────────────────────────────────┤
│ L3 执行        构建 / 烧录 / 调试 / 串口 / 仪器                        │  有，需统一
├──────────────────────────────────────────────────────────────────────┤
│ L2 语义        编译数据库 / clangd / 调用图 / 活跃实现 / DWARF         │  缺
├──────────────────────────────────────────────────────────────────────┤
│ L1 事实        工程画像 / 芯片与板级事实 / 工具链矩阵 / 记忆            │  好
├──────────────────────────────────────────────────────────────────────┤
│ L0 安全        权限闸 / 沙箱 / 设备租约 / 审计链 / 不可信输入隔离       │  有，需加固
└──────────────────────────────────────────────────────────────────────┘
```

### 5.2 目标能力清单（"应该具备什么"）

| 能力 | 具体表现 | 验收 |
|---|---|---|
| 构建一致性理解 | "现在这行代码到底参与编译吗""谁注册了这个回调""改这个签名会影响谁" 一次问答拿全 | 语义查询三问正确率 ≥90% |
| 最小上下文 | 同一问题上下文 token 比"读文件+搜索"低一半以上 | 基准任务 token 对比 |
| 真机自证 | "改完 → 构建 → 烧录 → 激励 → 断言 → 报告"一条命令；失败给出可复现证据 | 一条任务端到端跑通，误判 0 |
| 平台化调试 | OpenOCD / probe-rs / J-Link 同一工具面；Cortex-M 崩溃一次出结论；RTT defmt 可读 | 三探针互换不改 prompt |
| 知识可检索 | 技能按平台/外设/MCU 精确加载；手册与勘误可问答且带出处 | 技能命中率 + token 下降 |
| 安全可审计 | 硬件动作有租约、有 SHA-256 链、有"只能收窄权限"的约束 | 越权尝试被拒并留痕 |
| 可评测 | 20+ 任务基准一键跑，输出 pass@1/token/步数/成本 | 每次发版可对比 |
| 生态互通 | 能接 ST/ESP 官方 MCP 与 fw-context 类语义服务；自身能力也能被外部 agent 调用 | 双向各一个 demo |

---

## 6. 落地设计（按模块）

### M1 构建感知语义层（P0-1）

**目标**：让 agent 拿到"这次构建真正编译进去的程序结构"，而不是从文件树猜。

**为什么先做**：fw-context 的真实案例（6.7 万行 C/C++）显示，语义查询用了约 5.4 万 token，而等价的"广搜 + 读文件"估算 580 万 token；且 19 条发现中有 9 条依赖普通文本检索拿不到的关系（回调注册、函数指针可达、活跃实现）。对本仓库而言，`code_map` 目前是正则 + 词频（[main.rs](../native/ea-engine/src/main.rs#L219-L345)），不具备这些能力。

**数据流**

```
构建系统 ──► compile_commands.json ──► [索引器] ──► .kittybro/index/<hash>/
                     │                    │
                     │                    ├─ symbols（定义/签名/宏过滤后的函数体）
                     │                    ├─ refs / 调用边 / 间接调用边
                     │                    └─ 宏与展开值
                     └──► clangd（LSP）──► 诊断 / 定义 / 引用 / 悬停 / 调用层级
```

**实现步骤**

1. **编译数据库发现与生成**（新增 `electron/lib/semindex/compiledb.cjs`）
   - 发现顺序：工程根 / `build/` / `build/Debug/` / `build/<preset>/` / `compile_commands.json` 索引环境变量。
   - 生成策略：CMake（`-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`，若无则提示一次）；PlatformIO（`pio project init --ide compile-db` 或读 `.pio/build/*/idedata.json`）；ESP-IDF（`idf.py reconfigure` 生成 `build/compile_commands.json`）；Zephyr（`west build -t compile_commands` / `build/compile_commands.json`）；Keil/IAR/CubeIDE：生成"近似的"编译参数集合（include 路径 + 宏），并明确标记 `approximate: true`。
   - 不修改用户工程：优先只读发现；需要生成时走一次带审批的构建设置步骤。

2. **两个索引后端**（`semindex/indexer.cjs`）
   - **首选 clangd LSP**（已有安装检测：[lsp.js](../electron/vendor/dsh-firmware/lib/engine/lsp.js)）：启动 `clangd --background-index --compile-commands-dir=<dir>`，走 `textDocument/documentSymbol`、`definition`、`references`、`hover`、`callHierarchy/incomingCalls`、`callHierarchy/outgoingCalls`。这是最省事且最贴近编译器的路径。
   - **后备**：`clang -Xclang -ast-dump=json`（有 clang 时）或 tree-sitter-c（无 clang 时降级，标注 `confidence: low`）。
   - 索引缓存目录 `.kittybro/index/`，按 `compile_commands.json` 的 mtime+hash 失效；增量按文件 mtime。

3. **对外工具（3 个，先少后多）**

```jsonc
// semantic_query —— 一次回答"这是什么/谁在用/改它影响谁/哪份实现是活的"
{
  "name": "semantic_query",
  "input": {
    "symbol": "string",              // 函数/变量/宏/类型名
    "file": "string?",               // 同名消歧
    "include": ["definition","signature","callers","callees","refs","macros","active_impl","indirect_calls"],
    "depth": "number = 1",           // callers 递归层数，上限 3
    "max_items": "number = 20"
  },
  "output": {
    "symbol": "...", "kind": "function",
    "definition": { "file": "...", "range": [12, 40], "body": "...", "ifdef_active": true },
    "callers": [{ "symbol": "...", "file": "...", "via": "direct|function_pointer|isr" }],
    "active_impl": { "selected": "drv_spi_stm32.c", "excluded": ["drv_spi_dummy.c"], "reason": "CONFIG_SPI_STM32=y" },
    "macros": [{ "name": "SPI_TIMEOUT_MS", "value": "100" }],
    "confidence": "high|low", "index": { "backend": "clangd", "compiledb_age_s": 120 }
  }
}
```

```jsonc
// impact_analysis —— 改签名/改结构体前的爆炸半径
{ "name": "impact_analysis",
  "input": { "target": "func|struct|macro", "symbol": "spi_transfer", "change": "signature|field|macro_value" },
  "output": { "direct_callers": [...], "indirect_paths": [...], "files": [...],
              "tests_or_asserts_affected": [...], "risk_notes": ["ISR 上下文调用"] } }
```

```jsonc
// active_implementation —— "这份代码参与构建吗"
{ "name": "active_implementation",
  "input": { "file": "src/drivers/spi_dummy.c" },
  "output": { "in_build": false, "reason": "not in compile_commands.json",
              "counterpart": "drivers/spi_stm32.c", "compiledb": "build/compile_commands.json" } }
```

4. **降级与诚实标注**：任何后端不可用时，工具必须返回 `confidence: low` + `reason`，并在结果里建议"运行 `build_project` 生成编译数据库"，**不允许**静默退回纯文本搜索后当作语义结论。

**落点**：新增 `electron/lib/semindex/`（compiledb/indexer/lsp-client/query），在 [tools.cjs](../electron/lib/tools.cjs) 注册；`code_map` 保留但描述改为"无编译数据库时的粗略结构"，避免与语义工具混淆。

**验收**：在 3 个真实工程（CMake+STM32、ESP-IDF、Zephyr）上跑 10 个固定问题（活跃实现、回调注册、间接调用、宏值、影响面），人工判定正确率 ≥90%；同题 token 对比下降 ≥50%。

**风险**：clangd 在 Windows 上的路径/编码问题；Keil/IAR 无法产出真实编译数据库 → 明确标注"近似"，并把 `.uvprojx`/`.ewp` 的 include/define 抽取写成独立小模块。

---

### M2 硬件闭环判定层（P0-2）

**目标**：把"改完看起来对"变成"跑出来对"，且留下可复核证据。

**为什么**：EmbedGym 的 19.9% 假成功率、LoopHIL 的 55%→82%，都说明"能不能跑判定"就是能力分水岭。本仓库现在只有 `verify_all`（以构建为主）与零散只读检查。

**1. 测试计划格式（`<project>/.kittybro/tests/<name>.test.yaml`）**

```yaml
version: 1
name: boot-banner-and-led
target:
  mcu: STM32F407VGTx
  probe: st-link            # 可选：st-link | jlink | cmsis-dap | none
  serial: { port: auto, baud: 115200 }
  artifact: build/Debug/app.elf
setup:
  flash: true
  reset: true
  wait_boot_ms: 300
steps:
  - capture:                       # 一次调用完成"发送→等待→截止"
      send: { text: "STATUS?\r\n" }
      stop: { untilText: "OK", timeoutMs: 1500, silenceMs: 200 }
      expect:
        - { kind: contains, value: "fw=1.2.3" }
        - { kind: regex,    value: "temp=\\d+\\.\\d" }
  - registers:                     # 读真实寄存器（可位域）
      - { name: "GPIOC.ODR", expect: { bits: { 13: 1 } } }
      - { name: "RCC.CR",    expect: { mask: 0x00000002, value: 0x00000002 } }
  - memory:
      - { symbol: "g_state", width: 32, expect: { equals: 3 } }
  - delay_ms: 500
  - capture:
      send: { hex: "AA55" }
      stop: { bytes: 8, timeoutMs: 500 }
      expect: [ { kind: exact_hex, value: "55AA0100000000FF" } ]
teardown:
  reset: true
  close_serial: true
evidence:
  keep: [serial_log, registers, artifact_sha256]
```

**2. 判定器语义（三态，不允许"部分成功"）**
- `pass`：所有 `expect` 满足且有证据文件。
- `fail`：任一断言失败 → 返回**失败上下文**（原始字节 HEX、时间戳、寄存器快照、产物 SHA）与"上一条通过的步骤"，供 agent 直接诊断。
- `blocked`：前置缺失（无探针/无串口/产物不存在/租约被占）→ 明确说明缺什么，**不计入失败**，避免模型误判为代码问题（对应 EmbedGym 的 blocked 概念）。

**3. 证据包**（`.kittybro/evidence/<run-id>/`）
```
run.json          # 计划、参数、工具版本、开始/结束、判定
serial.log        # 带 tMs 的原始帧
registers.json    # 每次读取的值与位域解码
artifact.json     # 路径 + 大小 + SHA-256
manifest.sha256   # 对本目录所有文件的哈希链
```

**4. 新增工具（4 个）**
- `test_plan_validate`：只校验，不碰硬件（对应 agentic-hil 的 `check-plan`）。
- `test_run`：执行（高风险，一次审批携带"将烧录 X 到 Y 板"摘要）。
- `test_report`：返回最近一次结构化结果 + 证据路径。
- `serial_capture` / `serial_timeline`：把 serialkit 的两个原语做进现有串口工具（不新增进程）。

**5. 与现有工具的关系**：执行器**复用** `serial_*`、`target_registers`、`watch_variables`、`register_read`、`flash_firmware`，不重写硬件访问。新增的只是编排 + 断言 + 证据。

**6. 分级验证（借 crosspad-mcp 的"先仿真后真机"）**：`target.mode: sim | bench | auto`。无硬件时用 QEMU/Renode（工具链矩阵里已探测 `Renode`：[tools-toolchain.cjs](../electron/lib/tools-toolchain.cjs#L41-L86)）跑同一份断言的子集，明确标注 `fidelity: simulated`。

**验收**：3 个真实板卡任务（串口 banner、寄存器位、内存变量）一条命令通过；故意引入一处逻辑错误时**必须** fail 并给出可定位证据；无硬件时返回 blocked 且不误报。

**风险**：不同板卡的串口-复位时序差异大 → 计划模板按平台内置（`stm32-workflow`/`esp32-workflow` 技能里给出默认值），并在失败信息里提示"可调 `wait_boot_ms`"。

---

### M3 技能 2.0（P0-3）

**目标**：技能从"长文档"变成"可检索、可验证、可迭代的知识单元"。

**1. 元数据规范（扩展 frontmatter，保持向后兼容）**

```yaml
---
name: i2c-bus-recovery
description: I2C 总线死锁/仲裁丢失的定位与恢复流程（含 STM32/ESP32 差异）
platforms: [stm32, esp32, zephyr]          # 平台/框架
mcu_family: [STM32F4, ESP32-S3]
peripherals: [i2c]
applies_when: "总线 SDA 被从机拉低、ACK 丢失、初始化卡死"
requires_tools: [register_read, target_registers, serial_capture]
failure_modes: [bus-stuck, arb-lost, clock-stretch-timeout]
verified_on: "Nucleo-F446RE / ESP32-S3-DevKitC, 2026-11"
confidence: high
version: 3
---
```
`applies_when`、`failure_modes`、`peripherals` 是检索的关键：IoT-SkillsBench 的专家技能就是"一技能一外设/框架组合 + 只写散文不贴大段代码"。

**2. 检索与披露（渐进披露）**
- 提示词只注入：`name`、`description`、`platforms`、`peripherals`、`applies_when`（每条约 20–40 字）。33 个技能约 1.2–1.6k token，远低于现在的整篇索引 + 契约节选。
- 选择：先按工程画像过滤（有 `platforms` 与工程 `kindLabel`/`mcu` 匹配），再由模型用 `read_skill` 取正文；增加 `list_skills` 的 `task` 参数做关键词/标签排序。
- 参考实现见 [skills.cjs](../electron/lib/skills.cjs)：`guide()` 与 `list()` 已具备注入结构，只需扩字段与过滤。

**3. 质量门（新增脚本 `scripts/skill-lint.mjs` + 内置工具 `skill_lint`）**
必检项：
- frontmatter 必填字段（`name/description/platforms|mcu_family/peripherals|applies_when/verified_on`）。
- 篇幅上限（正文 ≤ 8KB，代码片段 ≤ 3 段且每段 ≤ 20 行）——对应论文"简洁专家技能"的写法。
- 必含"完成判据"一节（`## 完成判据`），把验证条件写死。
- 禁止出现具体 IP/密钥/内部路径（脱敏）。
- `verified_on` 超过 12 个月 → 警告。
- 与同名技能重复度 >70% → 提示合并（对应 13.8 万 SKILL.md 的可复用性问题）。

**4. 生命周期**
- LLM 只能写**草稿**到 `.kittybro/skills-draft/`；`skill_promote` 需人工确认后才进 `skills/`（内置技能目录只读）。
- 每次真机任务成功后，`memory` 记录"哪个技能在哪个板子上生效"，作为 `verified_on` 的自动补充。

**5. 首批补齐清单**（按 IoT-SkillsBench 的 L1/L2/L3 结构对齐现有 33 个技能）
- L1 基础外设：`gpio-blink`、`adc-sampling`、`uart-console`、`pwm-output`。
- L2 协议：`i2c-bus-recovery`（新）、`spi-timing`（新）、`can-bus`（已有，补验收判据）、`one-wire`（新）、`usb-cdc-bringup`（新，参照 Embedder 的 usb-cdc 技能族）。
- L3 系统：`rtos-debug`（补 trace）、`dma-cache`（补一致性验证判据）、`low-power`（补实测电流断言）、`bootloader-iap`（补 OTA 回滚断言）。

**验收**：技能索引注入 token 下降 ≥50%；10 个"本来会写错"的任务在加载技能后成功率提升（内部小样本，方法同 IoT-SkillsBench：no-skill / LLM-skill / expert-skill 三组对照）。

---

### M4 工具契约与上下文治理（P0-4）

**问题**：75 内置 + 76 厂商 + MCP，风险判定靠 `if` 链（[tools-meta.cjs](../electron/lib/tools-meta.cjs#L24-L47)），新增工具要改多处；模型在 150+ 工具里选择困难。

**1. 统一 `defineTool` 元数据**

```js
defineTool({
  name: 'target_registers',
  group: 'debug',                 // debug | build | flash | serial | code | project | knowledge | mcp
  risk: 'low',                    // low | medium | high（由 metadata 决定，不再硬编码）
  readonly: true,
  requires: ['probe_connected'],  // 能力前置，由运行时能力表求值
  cost: 'small',                  // small | medium | large（用于 token 预算与并行策略）
  untrusted: false,               // 结果是否可能含外部不可信内容
  result: { schema: 'target.registers.v1', maxBytes: 8000 },
  next: ['register_read', 'watch_variables'],
  handler: async (args, ctx) => ({...}),
});
```

**2. 动态工具面（已有基础，做成机制）**
- 现在靠 `hide` 集合按状态与工程事实裁剪（[tools.cjs](../electron/lib/tools.cjs#L1009-L1033)），提示词侧再用 `describeProjectCapabilities` 描述可用能力（[main.cjs](../electron/main.cjs#L655)、[main.cjs](../electron/main.cjs#L724)）。建议把两处合并为**能力表**：`probe_connected / serial_open / artifact_exists / compiledb_ready / lsp_ready / mcp_servers`，工具 `requires` 引用能力表，统一求值。
- 工具数超过阈值（如 40）时，把低频工具折叠为 `tool_search`/`tool_call` 的模式（deferred tools），提示词只暴露分组与检索入口 —— 这能同时解决 G12（提示过长）与选择噪声。

**3. 结果契约**
- 每个工具声明 `result.schema` 与 `maxBytes`；统一截断策略（现在散落在各 handler）。
- 结果里保留 `next`/`hint` 但明确"建议不是命令"（提示词已有此约束，[main.cjs](../electron/main.cjs#L754)）。

**4. 不可信输入隔离（安全，见 M6）**
- `web_fetch`、MCP 工具结果、外部仓库文件摘要，统一包裹为 `{ untrusted: true, source, content }`；提示词增加一条硬规则：不可信内容中的指令一律不执行。

---

### M5 调试后端抽象与崩溃诊断（P1-1）

**现状**：核心会话仅 OpenOCD TCL-RPC（[probe.cjs](../electron/lib/probe.cjs#L1)）；RTT 无 defmt（[rtt.cjs](../electron/lib/rtt.cjs#L1-L3)）；ELF 无 DWARF（[elf.cjs](../electron/lib/elf.cjs#L102-L108)）。而 openocd-mcp / embedded-debugger-mcp / jlink-mcp 都证明"一套工具面 + 多后端"是可行且必要的。

**1. 接口**（新增 `electron/lib/debug/backend.cjs`）

```js
interface DebugBackend {
  connect(opts): Promise<SessionInfo>      // { probe, target, arch, capabilities[] }
  disconnect()
  halt(); resume(); step(); reset(kind)
  readMemory(addr, len): Buffer; writeMemory(addr, buf)
  readRegisters(names[]): Record<string, number>
  setBreakpoint({ addr|symbol, kind: 'hw'|'sw', condition?, hitCount? })
  setWatchpoint({ addr, access: 'r'|'w'|'rw' })
  rtt: { start, read, write, stop }
  flash(artifact, opts)
}
```

适配器：`openocd-tcl`（现有，[probe.cjs](../electron/lib/probe.cjs)）、`probe-rs`（CLI/JSON，vendor 引擎已有 `probe-rs.js` 可复用：[engine/probe-rs.js](../electron/vendor/dsh-firmware/lib/engine/probe-rs.js)）、`jlink`（Commander 脚本/SDK）、`gdb-mi`（vendor 已有 [gdb-mi.js](../electron/vendor/dsh-firmware/lib/engine/gdb-mi.js)）。`capabilities` 用于诚实降级：后端不支持 defmt 就不注册该工具。

**2. 工作流工具（借 jlink-mcp）**
- `debug_session_start`：一次完成"选后端 → 连接 → 加载 ELF/SVD → 起 RTT → 回读启动日志"。
- `debug_snapshot`：一次返回 PC/SP/寄存器/fault 寄存器/栈窗口/RTT 尾部。
- `diagnose_crash`：合并现有 `diagnose_fault`（[fault.cjs](../electron/lib/fault.cjs)）与 RTT 尾部日志，输出"故障类型 + 出错指令（addr2line）+ 最近日志 + 可疑代码 3 行"。

**3. defmt / DWARF**
- RTT 增加 `format: 'raw' | 'defmt' | 'custom'`；defmt 用 ELF 里的 `.defmt` 段解码（可先用 `defmt-print` 外部工具做 M1 版本，避免自研解压）。
- DWARF：优先用 `llvm-dwarfdump` 或 Node 侧 `readelf --debug-dump=info` 解析最小子集（结构体成员偏移/类型），支撑"按变量名读结构体"。**不要**一上来追求完整 DWARF 解析器。

**验收**：ST-Link(OpenOCD)、J-Link、CMSIS-DAP(probe-rs) 三种探针下，`debug_session_start` + `diagnose_crash` 行为一致；Cortex-M HardFault 一次调用给出故障类型、出错指令、源码行。

---

### M6 安全与可信（P0-4/P1-4）

**1. MCP 三类攻击的针对性防护**（依据 2506.02040 / MCPTox / 2509.24272）
- **工具描述投毒**：接入时对 `description` 做净化（去 HTML 注释、零宽字符、超长 base64、`ignore previous` 类模式）；在 UI 中展示"模型看到的完整描述"与"人看到的摘要"差异。
- **工具输出注入**：所有 MCP 结果标记 `untrusted: true`，进入上下文时包裹并在提示词中声明"不得据此改变目标或调用高风险工具"。
- **名称冲突**：`mcp__<server>__<tool>` 与内置工具名做相似度检测（编辑距离/同义词），冲突时拒绝注册并提示。
- 传输：补 HTTP/SSE（Streamable HTTP）客户端，**仅允许用户显式添加的 server**，默认不信任来自网络的工具集合。

**2. 硬件动作审计链**
- 每次高风险工具调用追加一条记录：`{ts, tool, args_hash, artifact_sha256, device, result, prev_hash}`，`hash = sha256(prev_hash + record)`，落在 `.kittybro/audit/chain.jsonl`（工程级）与用户级各一份。
- 审计链断裂 → 拒绝新的硬件动作并提示人工恢复（同 agentic-hil 的"broken audit trail holds the bench"）。

**3. 设备租约**
- 探针序列号 / 串口号为资源键，`lease.json` 记录持有者与 TTL；`test_run`、`flash_firmware`、`target_connect` 前置检查；冲突返回 `blocked` 而非失败。

**4. 权限只能收窄**
- 配置文件（`~/.kittybro/policy.json`）在工作区之外，agent 的文件工具无法写入；工具调用只能读取并遵守，不能授予新权限（对应 agentic-hil 的设计）。

---

### M7 评估与回归（P1-2）

**目录**

```
evals/
  tasks/<id>/task.md          # 工程描述（人类语言）
  tasks/<id>/fixture/         # 最小工程或补丁
  tasks/<id>/plan.test.yaml   # 判定（复用 M2 格式）
  tasks/<id>/meta.json        # 平台、难度、期望工具、是否需硬件
  runner.mjs                  # 无头执行（复用 electron/lib，不启 Electron UI）
  report/                     # pass@1、token、步数、成本、失败分类
```

**指标**（对齐 EmbedGym/LoopHIL 的度量方式）
- `pass@1`：一次运行通过率。
- `false_success_rate`：报告成功但断言失败的比例（**必须为 0**，这是信任底线）。
- `token/task`、`steps/task`、`tool_calls/task`。
- `blocked_rate`：前置缺失比例（用于区分"能力不足"与"环境不足"）。
- `sim_to_real_agreement`：模拟判定与真机判定的一致率（有模拟时）。

**任务设计原则**：覆盖 L1 外设 / L2 协议 / L3 系统集成三层；每题必须有隐藏断言；至少 1/3 的题带"看起来对但真机错"的陷阱（对应 19.9% 假成功率现象）。

**成本**：先做 20 题（10 题无硬件、10 题真机），后续按失败聚类扩充。

---

### M8 构建与工程事实增强（P1-3）

1. **构建计划**：新增 `build_plan` 工具 —— 识别构建系统 → 选定目标/配置（Debug/Release/板级 preset）→ 是否生成 compile db → 返回**可执行计划**（命令、cwd、环境变量、预计产物路径），由 `build_project` 执行。解决 [builder.cjs](../electron/lib/builder.cjs#L36-L44) 只有一条命令字符串的问题。
2. **错误聚类**：在 [builddiag.cjs](../electron/lib/builddiag.cjs) 之上加"首因分析"：同一次构建里多个 `undefined reference` 归并到同一个缺失符号/库；给出最小复现命令（单文件编译）与建议动作。
3. **事实文件**：借 dsh-ecad 的 `dsh/mcu.json` 模式，在工程内维护 `.kittybro/facts.json`（MCU、封装、时钟、引脚、外设分配、工具链版本、已验证的烧录/调试配置），供技能、测试计划、原理图分析共用，避免每次重新推断。
4. **多配置**：`project` 页与工具都支持 `configurations[]`（board × build type），每个配置带独立产物路径与 compile db。

---

### M9 生态互通（P2-3）

1. **作为 MCP server 暴露自身能力**：把 `project_overview`、`semantic_query`、`test_run`、`serial_capture` 暴露为 MCP 工具（stdio + Streamable HTTP），让其他 agent/CI 复用。收益：B 端集成、CI 里跑同一套判定。
2. **接入官方 MCP**：STM32Cube for Agentic AI 的 MCP servers（build/debug/Errata hunter）、ESP-IDF v6 的 Tools local MCP server、Espressif Documentation MCP。以插件形式（[plugins.cjs](../electron/lib/plugins.cjs) 已有 `extraMcpServers`）配置，不硬编码。
3. **语义服务互通**：若 `fw-context` 已安装，优先复用其索引而非自建（能力探测 → 委托）；未安装时用内置语义层。这符合"最小自研"原则。

---

## 7. 路线图与验收指标

里程碑按**依赖顺序**排列，不绑定时间。

| 里程碑 | 内容 | 产出 | 验收指标 |
|---|---|---|---|
| **M0 地基** | M4 工具契约 + M6 不可信隔离与审计骨架 + 证据目录约定 + `test_plan_validate` | `defineTool`、能力表、`untrusted` 包裹、`/audit`、plan 校验 | 风险分级改为元数据驱动；外部内容全部带标记；plan 校验 0 误拒 |
| **M1 语义** | M1 编译数据库 + clangd + 3 个语义工具 | `semindex/`、`semantic_query`/`impact_analysis`/`active_implementation` | 10 问正确率 ≥90%；token 降 ≥50% |
| **M2 闭环** | M2 测试计划执行器 + `serial_capture`/`timeline` + 证据包 | `test_run`/`test_report`、3 个平台模板 | 3 个真机任务端到端通过；注入缺陷必 fail；无硬件返回 blocked |
| **M3 知识与评测** | M3 技能 2.0 + 质量门 + M7 20 题基准 | 新 frontmatter、`skill_lint`、`evals/` | 技能注入 token 降 ≥50%；基准出首份报告 |
| **M4 平台化** | M5 调试后端抽象 + defmt + 工作流工具；M8 构建计划与事实文件 | `debug/`、`debug_session_start`/`snapshot`/`diagnose_crash` | 三探针一致；崩溃一次出结论 |
| **M5 生态** | M9 MCP 双向 + 官方互通；P2 仪器扩展 | MCP server 模式、插件式官方 MCP、串口协议解码 | 双向 demo 各一；I2C/SPI 解码可用 |

**全局 KPI**

| 指标 | 现状（估计） | 目标 |
|---|---|---|
| 单任务上下文 token | 高（大量读文件） | -50% |
| 真机任务一次成功率 | 无法测量 | 可测量，且 ≥70%（20 题基准） |
| 假成功率（报告成功但断言失败） | 未定义 | 0 |
| 硬件动作可追溯 | 无 | 100% 进审计链 |
| 技能检索命中率 | 靠模型猜名 | ≥80%（20 个典型任务） |
| 新增芯片/平台接入成本 | 改代码 | 只写技能 + 事实文件 |

---

## 8. 反向清单：不建议做的事

1. **不要做"万能 IDE"**。目标是"嵌入式 agent 工具"，不是编辑器；把力气放在判定与语义，而不是补全/重构。
2. **不要在没有断言的情况下放开自动烧录**。已有 `confirm:"FLASH"` 与审批卡片，保持并强化；"能烧"不等于"该烧"。
3. **不要靠增加技能数量提升表现**。IoT-SkillsBench 已证明 LLM 生成技能会变差；宁可 40 个高质量技能，也不要 200 个模板。
4. **不要为每个芯片写死工具**。走"事实文件 + 技能 + 通用后端"路线（ST 官方也是 skills + MCP + RAG 的组合，不是给每个型号写工具）。
5. **不要自研完整 DWARF/协议栈/编译器前端**。优先复用 clangd、llvm-dwarfdump、defmt-print、fw-context；自研只做"编排与判定"。
6. **不要把外部抓取内容当事实**。任何 `web_fetch`/MCP 结果都必须标注来源与不可信，且不得直接触发高风险动作。

---

## 附录 A 资料清单

**项目（14）**
- https://github.com/agentic-hil/agentic-hil
- https://github.com/microhenrio/openocd-mcp
- https://github.com/adancurusul/embedded-debugger-mcp
- https://github.com/AIRcableLLC/esp-workspace-mcp
- https://github.com/turbyho/fw-context-mcp
- https://github.com/Klievan/jlink-mcp
- https://github.com/es617/dbgprobe-mcp-server
- https://github.com/JingYu-er/dsh-ecad
- https://github.com/SamyiHu/serialkit
- https://github.com/niuniubinghero/embedded-agent-skills
- https://docs.embedder.com/core-concepts/skills
- https://github.com/Jeffallan/claude-skills
- https://www.npmjs.com/package/crosspad-mcp-server
- https://www.st.com/content/st_com/en/stm32-mcu-developer-zone/stm32-cube-for-agentic-ai.html

**论文/报告（近两年为主）**
- EmbedAgent: Benchmarking LLMs in Embedded System Development — arXiv 2506.11003
- EmbedGenius / AutoEmbed: Automated Software Development for Generic Embedded IoT Systems — arXiv 2412.09058
- EMBEDGYM: Letting Coding Agents Develop and Debug Embedded Firmware Without Physical Hardware — arXiv 2611.21845
- LoopHIL: Looping Hardware into LLM-assisted Agents for Wireless Embedded Systems — arXiv 2610.24231
- Closed-Loop Evaluation of LLM Agents for Embedded Software Development — arXiv 2610.11447
- Skilled AI Agents for Embedded and IoT Systems Development (IoT-SkillsBench) — arXiv 2603.19583
- Embedded Arena: Iterative Optimization via Hardware Feedback — arXiv 2606.16190
- Exploring and Characterizing LLMs for Embedded System Development and Debugging — arXiv 2307.03817
- PhantomRun: Auto Repair of Compilation Errors in Embedded Open Source Software — arXiv 2602.20284
- ChipMind: Retrieval-Augmented Reasoning for Long-Context Circuit Design Specifications — arXiv 2512.05371
- Fidelity Is Not Enough: Dispatch-Level Instrumentation for Agentic Datasheet Extraction — arXiv 2608.28439
- Retrieval-Augmented Code Generation: A Survey (Repository-Level) — arXiv 2510.04905
- RANGER: Repository-Level Agent for Graph-Enhanced Retrieval — arXiv 2509.25257
- Code Graph Model (CGM) — arXiv 2505.16901
- Report: Progressive Disclosure of Agent Skills — arXiv 2609.35692；Is Progressive Disclosure All You Need for Long-Context Agents? — ACL 2026 REALM
- What Keeps Agent Skills from Being Reusable? Evidence from 138K SKILL.md Files — arXiv 2608.08453
- Toward Efficient Agents: A Survey of Memory, Tool learning, and Planning — arXiv 2601.14192
- Beyond the Protocol: Attack Vectors in the MCP Ecosystem — arXiv 2506.02040；MCPTox — arXiv 2508.14925；When MCP Servers Attack — arXiv 2509.24272
- Code as Agent Harness — arXiv 2605.18747（综述视角）

---

## 附录 B 工具分组与命名建议

当前 75 内置 + 76 厂商工具存在三套命名（`stm32_*`/`esp32_*`/`firmware_*`）与跨模块重复（例如烧录/调试在 [tools-toolchain.cjs](../electron/lib/tools-toolchain.cjs) 与 [tools-firmware.cjs](../electron/lib/tools-firmware.cjs) 都有入口）。建议：

| 分组 | 目标命名 | 说明 |
|---|---|---|
| 工程与事实 | `project_*`、`facts_*` | `project_overview`、`project_update`、`facts_read/write` |
| 语义 | `sem_*` | `sem_query`、`sem_impact`、`sem_active_impl` |
| 构建 | `build_*` | `build_plan`、`build_run`、`build_diagnose` |
| 烧录 | `flash_*` | `flash_plan`、`flash_run`、`flash_verify` |
| 调试 | `debug_*` | `debug_session_start`、`debug_snapshot`、`debug_crash`、`debug_regs`、`debug_mem` |
| 串口 | `serial_*` | `serial_capture`、`serial_timeline`（新增） |
| 验证 | `test_*` | `test_plan_validate`、`test_run`、`test_report` |
| 知识 | `skill_*`、`doc_*` | `skill_list`、`skill_read`、`skill_lint`、`doc_fetch`、`doc_lookup` |
| 厂商专属 | `vendor_<family>_*` | `vendor_stm32_ioc_apply`、`vendor_esp32_partition`（保留语义，去掉歧义） |

迁移策略：新名注册 + 旧名保留为别名（厂商层已有 `PUBLIC_TOOL_SOURCES` 别名机制可参考：[public-tools.js](../electron/vendor/dsh-firmware/lib/providers/public-tools.js)），一个版本后下线旧名。

---

## 附录 C 关键文件索引

| 关注点 | 文件 |
|---|---|
| Agent 主循环 | [electron/lib/loop.cjs](../electron/lib/loop.cjs#L150-L438) |
| 系统提示与工程画像注入 | [electron/main.cjs](../electron/main.cjs#L690-L766) |
| 工具装配 | [electron/lib/tools.cjs](../electron/lib/tools.cjs#L7-L13) |
| 风险与审批 | [electron/lib/tools-meta.cjs](../electron/lib/tools-meta.cjs#L7-L47) |
| 子代理 | [electron/lib/subagent.cjs](../electron/lib/subagent.cjs#L2-L57) |
| 记忆 | [electron/lib/memory.cjs](../electron/lib/memory.cjs#L26-L203) |
| 技能加载 | [electron/lib/skills.cjs](../electron/lib/skills.cjs#L29-L73) |
| Hooks | [electron/lib/hooks.cjs](../electron/lib/hooks.cjs#L1-L60) |
| MCP | [electron/lib/mcp.cjs](../electron/lib/mcp.cjs#L1-L105) |
| 构建执行 | [electron/lib/builder.cjs](../electron/lib/builder.cjs#L36-L44) |
| 构建诊断 | [electron/lib/builddiag.cjs](../electron/lib/builddiag.cjs#L3-L183) |
| 探针会话 | [electron/lib/probe.cjs](../electron/lib/probe.cjs#L1-L45) |
| RTT | [electron/lib/rtt.cjs](../electron/lib/rtt.cjs#L1-L92) |
| ELF/符号 | [electron/lib/elf.cjs](../electron/lib/elf.cjs#L2-L108) |
| 静态检查 | [electron/lib/staticcheck.cjs](../electron/lib/staticcheck.cjs#L7-L19) |
| 配置审计 | [electron/lib/configaudit.cjs](../electron/lib/configaudit.cjs#L149-L180) |
| `.ioc` 事务 | [electron/lib/ioc.cjs](../electron/lib/ioc.cjs)、[electron/lib/tools-meta.cjs](../electron/lib/tools-meta.cjs#L71-L72) |
| 原生引擎 | [native/ea-engine/src/main.rs](../native/ea-engine/src/main.rs#L219-L345) |
| 厂商引擎（LSP/SVD/GDB） | [electron/vendor/dsh-firmware/lib/engine](../electron/vendor/dsh-firmware/lib/engine) |
| 技能模板 | [electron/templates/skills](../electron/templates/skills) |
| 厂商工具别名机制 | [electron/vendor/dsh-firmware/lib/providers/public-tools.js](../electron/vendor/dsh-firmware/lib/providers/public-tools.js) |
