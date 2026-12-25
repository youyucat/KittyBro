# KittyBro · Embedded ADE

KittyBro 的独立嵌入式 Agent Development Environment（ADE）新实现。它不重写模型或通用 Agent，而是拥有任务、工程上下文、Agent 进程、工作区、审批、实验与证据的外层工作台；DSH、Claude Code、Codex 等是可替换 worker。

当前是 **v0.2.0-beta.1（Tauri 2 重写版）**：Rust/Tokio 桌面核心 + React 工作台，保留任务群聊、总管派工、受管 worktree、独立验证、证据导出与 Skills，并恢复前版嵌入式静态核心、真实串口与串口持续采集。嵌入式能力通过对话内工具卡与 AI CLI/命令调用，静态工具箱弹窗已移除。

> 0.2.0 是 beta 版：串口、构建/烧录命令卡与嵌入式静态兼容层已真实可运行；RTT/探针后端、前版全部固件工具与其余旧工具仍在逐步适配。

![KittyBro 工作台](artifacts/ui-chat-brand.png)

## 技术选型

| 层 | 技术 | 原因 |
|---|---|---|
| 桌面壳 | Tauri 2 | 使用系统 WebView2，避免 Electron 常驻 Node 运行时和大体量分发 |
| 核心 | Rust + Tokio | 非 GC、异步 IO、事件日志/进程监督不阻塞 UI 线程 |
| 前端 | React 19 + TypeScript + Vite | 轻量渲染；当前生产 JS gzip 约 78 kB |
| 数据互通 | Tauri commands + 批量事件 | 每 28 ms 或 128 条批量投递，完整日志在磁盘，不依赖 UI 保存历史 |
| 首版数据 | JSON + JSONL 日志 | 快速验证权威事件；SQLite/内容寻址证据库在后续里程碑引入 |

性能目标是可测预算：WebView 不执行构建/扫描/文件 IO；重活全部在 Rust；流式输出批量投影；列表有上限；无每事件全页持久化。**绝对“任何硬件上永不卡顿”不是可验证承诺**；见 [性能与响应性](docs/PERFORMANCE.md) 和实测结果。

## 运行

开发环境：Windows x64、Node 24、Rust 1.100、WebView2、VS 2022 C++ 工具链。本机依赖安装使用 `npm` 镜像与 Cargo sparse 镜像，见 `.cargo/config.toml`；公开网络环境可按自身 registry 调整。

```powershell
# 首次安装前端依赖
npm install

# 前端类型检查与生产构建
npm run build

# Rust 核心测试
npm run test:core

# 构建并启动桌面应用（debug）
npm run tauri:dev

# 构建 release 可执行文件
npm run tauri:build

# 复制为 release\KittyBro.exe
powershell -ExecutionPolicy Bypass -File scripts\package.ps1
```

开发启动时可指定启动即打开的参考工程：

```powershell
$env:KITTYBRO_BOOTSTRAP_PROJECT='F:\Project\robomaster\RM-JIT-RC'
.\release\KittyBro.exe
```

普通使用：启动后在欢迎页输入工程路径或点击最近工程。应用数据默认在可执行文件旁的 `.kittybro-data/`（开发时可用 `KITTYBRO_DATA_DIR` 指向项目数据目录）。该目录保存 `recent.json`、`tasks.json`、`sessions.json`、`team-members.json`、`logs/<sessionId>.jsonl` 与 `gateway/` 本机 Agent 邮箱。

## 首版已实现

- **工程卡**：在 Rust 阻塞线程池扫描真实工程；读取 Git 分支/HEAD、README/AGENTS/policy、任务卡、`.embedded_ai` Change Contract、CMake/Keil/PlatformIO/CMake presets 标记、项目技能数与风险提示。不修改参考工程。
- **RM-JIT-RC 验收**：识别 `heavy`、导入 1 个既有 `DEV-*` 任务、16 个技能目录、3 个 profile；生成“文档包含烧录限制”提醒。冷扫描本次约 158–166 ms。
- **任务/会话**：KittyBro 自己的任务与会话独立持久化；从任务创建带角色/profile 的会话；关联任务状态。
- **确定性 worker**：内置只读 `KittyProbe` worker，流式计划/消息/完成；不调用模型、不写工程。
- **取消与恢复**：watch 取消信号；事件 JSONL 追加日志跨进程重启保持；启动时扫描最后 seq 继续编号。
- **真实 worker 适配**：探测本机 `claude.exe`；Claude Code 只读适配器使用 `print + stream-json`、Plan、工具白名单（Read/Glob/Grep）和禁用写工具。DSH 桌面已探测但 ACP/SDK 适配器尚未接入，Codex 不在本机。Claude 适配器未在自动测试中实际调用，避免未经确认消耗账号额度。
- **复制指令让已有 Agent 自己接入**：Agents → 接入已有 Agent 生成 10 分钟有效、一次性接入码与可复制指令；将指令粘贴到 DSH 等有 Shell 能力的对话，Agent 运行 `kittybro-agent connect` 后出现在 Agents；任务经本机文件邮箱派发，Agent 使用 `inbox / reply / done` 回传。无需网络监听端口。详见 [复制指令接入](docs/AGENT_ONBOARDING.md) 与 `artifacts/ui-invite.png`、`artifacts/ui-external-agent.png`。
- **团队与总管调度（v0.2 第一段）**：Team 页列出已接入成员，用户可改显示名/头像、任命岗位、指定总管（Chief of Staff）；总管通过 `kittybro-agent team` 查看岗位在岗情况，用 `assign` 向对应岗位成员派工。Core 校验总管身份、岗位资格、禁止自审、岗位空缺后创建 Task/Session 并投递文件邮箱，成员 `done` 后自动回传总管；总管会话显示调度卡。真实链路验收见 [总管调度设计](docs/CHIEF_OF_STAFF_DESIGN.md) 与 `artifacts/ui-team-v02.png`、`artifacts/ui-manager-dispatch-v02.png`。
- **团队协作 Skills**：启动自动安装需求复述/最小澄清、总管派工契约、CoVe 风格证据核验、完成回传四个 Agent Skills 兼容技能，并注入总管与岗位成员消息；员工 `progress --kind question|blocker` 路由给总管。调研与限制见 [团队 Skills 调研](docs/TEAM_SKILLS_RESEARCH.md)。
- **隔离工作区与 Diff 人审（v0.3 第一段）**：任务页“工作区”可从当前 Git HEAD 创建 detached worktree，查看 changed files/diff，二次确认丢弃；`assign --write` 为可写任务绑定唯一隔离目录，验证岗位保持只读。外部复制桥 Agent 仍是路径/行为契约；Claude「受管写入」适配器走真实 MCP 沙箱（见下）。不自动合并或提交主分支。见 `artifacts/ui-worktree-v06.png`。
- **冻结产物与独立验证证据（v0.3 第二段）**：写任务成功后自动冻结为 detached commit + 二进制补丁；独立验证工程师通过 `kittybro-agent verify --adapter rm-electrical-basic|rm-profile-host` 在冻结 worktree 上运行 RM-JIT-RC 已有验证入口，Core 保存命令、退出码、耗时、stdout/stderr/Verdict 证据 JSON，并写入验证员会话、任务群聊与总管收件箱。真实 RM-JIT-RC 基础检查已 PASS；仍只读验证，不自动合并主分支。
- **独立 Verdict 与用户人审门（v0.3 第三段）**：验证工程师用 `verdict --outcome pass|fail|inconclusive --evidence …` 提交结论，Core 强制它与当前冻结提交、真实证据一致；用户在工作区模态框查看 Verdict 并填备注，选择退回修改或人审接受冻结产物。接受前必须有当前冻结提交的 PASS Verdict；接受只记录决定，不自动合并主分支。
- **失败返工闭环（v0.3 第四段）**：总管可根据 fail/inconclusive Verdict 用 `rework --verdict ID --notes …` 回派原实现成员，在同一隔离 worktree 修正；Task 记录返工次数；返工期间阻止人审接受；返工完成重新冻结后旧 Verdict 失效，必须重新独立验证。
- **人审后受控审阅分支（v0.3 第五段）**：人审接受后可在工作区把冻结提交发布为本地 `kittybro/…` 分支，只创建分支指针，不切换工作区、不合并、不推送；分支已存在且指向其他提交时拒绝覆盖。补丁与证据继续保留。
- **返工后自动独立重新验证（v0.3 第六段）**：返工完成并再次冻结后，Core 自动向独立验证岗位派发只读的“重新验证 · 返工 #N”任务，要求基于新冻结提交重新收集证据并提交新 Verdict；旧 Verdict 继续失效。验证岗位缺失时会在总管会话与收件箱中明确报错。
- **证据索引与更多适配器（v0.3 第七段）**：工作区模态框展示任务全部历史原始证据（成员、会话、提交、耗时、退出码、证据 ID），Core `list_verification_evidence` 从证据文件构建索引；固定适配器新增 `rm-fwk-tests` 与 `rm-heavy-host`，仍只读、不烧录、不控制硬件。
- **受管写入适配器与真实权限沙箱（v0.3 第八段）**：Team 自动加入 `Claude 受管写入` 成员；总管 `assign --write` 可派给该受管成员。Core 启动本机 Claude Code 时用 `--tools ""` 关闭全部内置工具，仅允许 KittyBro MCP 的 `list_files/read_file/write_file/replace_text`；MCP 服务按真实 canonicalize 路径把访问限制在任务 worktree 内，拒绝 `..`、绝对路径与符号链接逃逸，无 Bash/网络/删除工具。受管完成后自动冻结并进入验证闭环。外部复制桥成员仍为行为契约，不冒充沙箱。
- **真实端到端验收与治理收尾（v0.3 后续）**：最终 release 中 Claude 受管写入经 MCP 创建文件 → 自动冻结 → 独立验证 `rm-electrical-basic` PASS → Verdict PASS → 人审接受 → 本地审阅分支。新增方案取消（停止后续派工）、返工预算 2 次耗尽升级给用户、独立待决问题/升级卡、证据包导出（证据 JSON + 补丁 + Verdict 历史 + manifest）。`rm-fwk-tests` 真跑记录为 FAIL（干净 worktree 缺预编译构建产物），如实入库。
- **验证失败自动回派与 rm-heavy-host 真跑（v0.3 第十七轮）**：独立验证提交 fail/inconclusive 后，Core 在预算内且无运行中写会话时自动回派原实现者返工；预算耗尽转用户升级。真实 RM-JIT-RC 上 `rm-heavy-host` PASS（exit=0，约 5.1 秒），证据已导出；`rm-profile-host`、动态步骤改派、Skills 20 任务 A/B 与 OS 级额外隔离仍是后续欠项。
- **rm-profile-host 真跑与沙箱加固（v0.3 第十八轮）**：`rm-profile-host` 在真实 RM-JIT-RC 隔离冻结 worktree 上 PASS（exit=0、9133ms）；四种固定适配器均有真实运行证据。MCP 路径沙箱新增拒绝 `.git` 元数据、Windows 保留设备名、尾随点/空格和冒号流别名；独立 OS 账户/网络隔离、动态步骤改派、Skills 20 任务 A/B 仍是后续增强项。
- **非硬件功能收尾（v0.3 第十九轮）**：方案卡/CLI 支持动态改派尚未派出的步骤（已派出步骤拒绝）；新增 `scripts/eval-team-skills.mjs` 20 任务 × 三模式评测脚手架，默认 dry-run 已验证 60 行矩阵，live 结果需运行 `--live` 后查看报告。
- **嵌入式核心恢复（以当前功能为基础接入前版静态内核）**：把前版纯 Node 嵌入式模块作为本机 sidecar 接回，并接入当前 Core：工程上下文提取 `.ioc`/MCU/芯片库/ELF/静态检查结果，自动注入群聊总管与岗位员工 brief；新增验证适配器 `embedded-static`（把高严重度 ISR 规则发现作为独立验证 FAIL 依据并写入既有证据 JSON/Verdict 链）。静态工具通过 AI CLI `embedded-tool` 与 Tauri API 使用，不再设置单独静态工具箱弹窗。sidecar 为纯只读静态分析，不包含前版探针、串口、烧录或任意进程工具；需要本机 PATH 中的 Node.js（可用 `KITTYBRO_NODE` 指定）。
- **对话内嵌入式工具面板**：聊天输入 `/serial`、`/rtt`、`/build`、`/flash` 即可直接在对话流打开交互卡片，不发给模型；AI 也可用 `kittybro-agent panel` 打开同一卡片。串口面板真实可用（端口枚举/打开/日志接收/文本与 HEX 发送/关闭，sidecar 管理），并自动把文本流、原始字节流 NDJSON 与元数据持续写入 `<数据目录>/captures/<panel>/`；面板卸载或切换会话不会停止采集，AI 用 `kittybro-agent capture --data DATA [--tail N]` 直接读取实时文件尾部，不经过串口操作。编译与烧录卡片在工程根执行用户输入的命令并展示输出，烧录需手动确认；RTT 面板壳已打开，探针/RTT 后端待迁入。
- **前版静态工具兼容层（第一批 17 项）**：迁入前版 project store 与 embedded/deep 工具工厂，15 个静态工具可用（project_overview、chip_info、register_lookup、analyze_memory、symbol_lookup、diagnose_fault、static_check、config_audit、peripheral_calc、vector_table、linker_audit、stack_usage、board_config、struct_layout、backtrace_decode），diagnose_build/register_read 明确标注后端待接入；AI CLI `embedded-tool` 与工具箱可选择 legacy-tools-list/legacy-tool-call。
- **响应式 UI**：工程工作台、工程卡、任务/会话、Agent 视图、事件批量流式展示。

## 目前没有假装完成的事

- 还没有真正从 Task 的 `base_branch/base_sha` 创建/回收 Git worktree，也没有给 worker 分配独立写目录。
- 还不会修改代码、提交 diff、合并或创建 PR；内置与 Claude 首版均为只读分析。
- 还没有第二个独立验证 Agent 和 Verifier Gate；右侧导入的旧任务/合同仅只读展示。
- 还没有原生设备运行时、台架租约、仪器采集；EmberProbe/MCP 适配在后续阶段。
- `.agents/state` 与 `.embedded_ai` 仅只读导入，不同时写入，避免双事实源。
- 尚未接入 DSH ACP/SDK 或 Codex app-server 的原生托管会话；复制指令接入的外部 Agent 属于拉取式、外部自管，只读是契约约定而非宿主强制权限。Claude 受管写入目前强制执行 MCP 文件工具路径沙箱；更细粒度 OS 账户/网络隔离仍未实现，受管进程真实写任务的完整 UI 端到端验收与失败自动回派为下一步。

## 目录

```text
src/                         React/TypeScript 工作台
src-tauri/src/core.rs        Core：任务/会话/事件日志/持久化/取消句柄
src-tauri/src/project.rs     只读工程扫描 adapter
src-tauri/src/supervisor.rs  Agent profiles + Demo/Claude worker 监督
src-tauri/src/commands.rs    Tauri invoke 边界
src-tauri/src/models.rs      RPC 数据契约
src-tauri/src/gateway.rs     一次性接入、文件邮箱、远程 worker watcher、CLI 实现
src-tauri/src/bin/           kittybro-agent.exe 入口
docs/                        架构/性能/路线
artifacts/                   本次真实验收截图
scripts/                     构建/打包与性能冒烟脚本
```

## 设计边界

- Agent Hosts（DSH/Codex/Claude）负责推理和其自身工具循环；KittyBro 负责外层任务、工作区、权限、评审、实验和用户。
- WebView 不读文件系统、不扫描工程、不运行进程。前端仅调用类型化命令、订阅批量事件。
- 参考工程当前只读；未来实现写入时先做 worktree、权限令牌、取消/子进程回收与 diff，再谈代码修改。
- 真实硬件动作永远经过独立能力策略；首版没有设备控制路径。

详见 [架构](docs/ARCHITECTURE.md)、[性能](docs/PERFORMANCE.md)、[开发计划](docs/ROADMAP.md)、[总管调度模型](docs/CHIEF_OF_STAFF_DESIGN.md)。
