# KittyBro · Embedded ADE

KittyBro 的独立嵌入式 Agent Development Environment（ADE）新实现。它不重写模型或通用 Agent，而是拥有任务、工程上下文、Agent 进程、工作区、审批、实验与证据的外层工作台；DSH、Claude Code、Codex 等是可替换 worker。

当前是 **v0.2.1-beta（Tauri 2 重写版 · 像素风嵌入式公司）**：Rust/Tokio 桌面核心 + React 工作台，默认进入像素风公司大厅；Minecraft 风格 Monocraft + 中文 Unifont 字体；保留任务群聊、总管派工、受管 worktree、独立验证、证据导出与 Skills，并恢复前版嵌入式静态核心、真实串口与串口持续采集。群聊支持复制、引用、@ 提及与转发工程吧，员工支持跨岗位调岗。嵌入式能力通过对话内工具卡与 AI CLI/命令调用，静态工具箱弹窗已移除。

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
- **前版工具兼容层（34 项，28 可用、6 明确阻塞）**：在 embedded/deep 静态 17 项基础上新增 toolchain/firmware/build/semantic 四类 17 项，包括 `toolchain_doctor`（43 项工具链矩阵）、`probe_list`、`target_info`、`target_memory`、`firmware_doctor`、`ioc_inspect`、`ioc_plan`、`schematic_review`、`build_plan`、`facts_read`、`semantic_query`、`impact_analysis`、`active_implementation`（后三者在无 clangd/编译数据库时诚实降级为低置信度正则索引，并明确告知）。写入/强依赖运行器的 `diagnose_build`、`register_read`、`flash_firmware`、`ioc_apply`、`ioc_restore`、`facts_write` 明确阻塞；Core 工程 brief 自动附带工具链体检、固件体检与构建计划摘要。详见 `docs/EMBEDDED_CAPABILITY_RESEARCH.md`。
- **高频体验强化（不增数量）**：新增 `build-diagnose`（自动/指定命令构建 → 结构化错误类别、文件行号、hint、next；超时终止进程树）；人类 `/build` 失败时自动显示结构化诊断。`legacy-tools-list` 默认精简（summary+args+required，`full:true` 才带完整 schema）；Core brief 只保留高频工具与阻塞项，降低 AI 上下文负担。
- **软件响应优化**：Core 嵌入式上下文改为“快速静态首轮（约 0.5s）+ 后台预热完整工具链/固件/构建诊断”，带 180s TTL 的 stale-while-revalidate 与并发刷新去重；`toolchain_doctor` 跨进程缓存 10 分钟（`refresh:true` 可强制刷新）；`build-diagnose` 增加 `firstCause`/`clusters` 根因聚类。
- **软件极限优化二**：`legacy-tools-list` 不再重扫工程，实测 1531ms → 约 110ms；工程工具链探测加 60s 磁盘缓存；Tauri 静态/只读工具走常驻 warm sidecar，registry 在进程内缓存 60s；EmbeddedRuntime 改为每会话独立锁，串口轮询不再被静态工具探测阻塞；新增前版语义工具 `semantic_query`、`impact_analysis`、`active_implementation`（语义缓存移到用户数据目录，不写进源码树）。
- **项目长期记忆与工程吧（MVP）**：新增 SQLite 本地记忆库（WAL + FTS5），工作记忆 blocks（user_profile 1600 / project_core 4000 / role:* 1600 字符硬上限，显式 memory_full，不静默截断；会话冻结快照并注入总管/岗位 prompt）；证据化 Facts 带 status/confidence/conditions/valid_from/valid_to/superseded_by，支持 AI `memory propose`（仅 draft，必须带证据）、人工 verify、accept reply、supersede、promote 到团队公共技术吧；工程吧 UI 支持发帖/回复/证据/采纳/验证/提升/工作记忆编辑；用户人审 accepted 任务自动生成草稿帖与 draft fact（带 task/commit/verdict 证据，不自动 verified）。详见 `docs/MEMORY_SYSTEM.md`。
- **记忆安全与检索**：新增 `session_search`（从 logs/*.jsonl 增量索引到 FTS5，返回真实消息片段，不做 LLM 摘要）；记忆写入扫描提示注入/凭据外泄/远程脚本/不可见 Unicode；`stale_check` 核对 verified 事实的文件 mtime/size 或 commit，变化则标 stale，重验证恢复；工程吧 UI 增加“检查过期证据”和岗位便签 role:<id> 创建入口。
- **多工程泛化**：工程扫描新增 ESP-IDF/ESP32、Zephyr、Pico SDK/RP2040、Arduino、IAR、Make、Rust 嵌入式、STM32CubeIDE 等识别；PlatformIO `[env:*]` 自动生成 profiles；`.ioc`/`.uvprojx` 等支持浅层子目录；docs 自动纳入 `sdkconfig.defaults`、`prj.conf`、`west.yml`、`README.rst` 等；sidecar `project-context` 调用前版 `detectProject` 返回通用工程类型/MCU/构建命令，brief 输出工程探测摘要；能力地图/Profile 点击按生态生成构建命令。真实下载了 Zephyr/ESP-IDF/Pico/PlatformIO 样本并实测（见 `artifacts/ADAPTATION_REPORT_2026-12-26.md`），未安装各家 SDK，未声称完成固件构建。
- **Markdown / 图片 / 会话体验**：新增安全 React Markdown 渲染组件（标题、粗体/斜体/删除线、行内代码、围栏代码块+语言标签+复制、表格、列表/任务列表、引用、分隔线、白名单链接、自动链接；不执行 HTML，不用 innerHTML），用于用户/Agent 消息、工程吧正文/回复、Markdown 文件预览；本地图片按工程内相对路径通过 Tauri 受限读取（PNG/JPEG/GIF/WebP/BMP，≤6MB，magic 校验、尺寸解析、base64 data URL），点击放大，拒绝 SVG/HTML 与越界路径；会话事件 `content-visibility`、Markdown memo 化、工具卡入场/忙碌扫描线/串口分块淡入动画并尊重 `prefers-reduced-motion`。
- **扩展自动沉淀**：`auto_draft_event` 支持 build_diagnose/capture/verdict/manual_evidence；只创建 draft、强制证据、按来源去重；构建面板（先失败后 exit 0）与串口采集面板可一键沉淀到工程吧。
- **文献调研**：已完成直接抓取的公开文献/技术文档调研并写入 `docs/RESEARCH_2026-12-26.md`（Hermes Agent、Letta memory blocks、Graphiti/Zep、A-MEM、Mem0、Anthropic context engineering、Zephyr West 等）。
- **AI 写工作记忆 blocks**：新增 `propose_block`（CLI 需 worker token，强制 reason+证据、超限与安全扫描），AI 只生成 pending 提议，工程吧侧栏“AI PROPOSALS · 待你采纳”由人一键采纳/拒绝；采纳后 memory_blocks 更新并 version+1，当前会话冻结快照不变、新会话生效。新增测试 1 项（memory 测试共 7 项）。
- **ESP-IDF 多工程工作区**：支持根目录下包含多个独立 ESP-IDF 子工程的教程/工作区（例如用户的 `ESP-IDF(v5.3.x)`）；`scan_project` 识别 `esp-idf-workspace` / `embedded-workspace`，将每个子工程列为 profiles，构建命令 `idf.py -C "<subdir>" build`；sidecar 识别工作区类型、子工程列表、从子工程 sdkconfig 推断目标 MCU（实测 ESP32-S3，37 个子工程，1118 个源文件，40 条静态发现，约 3s）。
- **工程卡专属化 + 导入体验 + 外部 Agent 真实自动应答**：`ProjectSnapshot.highlights` 按真实文件生成项目专属摘要（芯片/生态/构建线索/源码规模/模块外设线索/README 首行/目录整理）；新增 GD32/STM32/GigaDevice、Keil、源码计数、Python 工具、releases 固件制品、ARCHITECTURE/HANDOFF/TESTING/docs 文档识别；空目录明确显示“空工程目录（未发现源码）”并提示真实根目录，外层单包装目录自动展开。欢迎页支持原生文件夹选择（rfd）与 Tauri 原生拖拽（project-drag/project-drop 事件、拖入高亮覆盖层）。外部 Agent 的收件箱消息持久保留；`auto_runner.rs` 会为已识别的 DSH / ZCode（以及已配置可用 CLI 登录态的 WorkBuddy）唤起真实无界面 Agent，由其自行 `inbox → reply → done`。旧版“5 秒未拉取由 Core 本地兜底并标记 expired”的假回复路径已移除；自动唤起失败会显示真实错误并释放会话，不再冒充 Agent 回复。
- **招聘 / 应聘 / 开除 Agent**：所有接入相关文案改为“招聘”（Agent 招聘面、招聘已有 Agent、生成招聘指令、招聘码），岗位换人改为“应聘”。招聘弹窗改为每 1.4 秒轮询 `pairing_invite_status`：pending → connected/expired，显示已到岗姓名/工具/员工编号；当前招聘保存在 localStorage，背景点击不再关闭弹窗，切到 WorkBuddy/ZCode 再回来不会丢状态。新增“开除”外部 Agent：撤销 worker 凭证、归档收件箱、移除团队成员并释放岗位；当前总管须先由他人接任，内置模板/受管适配器不可开除。团队页新增人才库展示已招聘待命 Agent 及开除按钮。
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

- **像素风嵌入式公司大厅（全新默认首页）**：安装 GoogleChrome `modern-web-guidance@1.0.5`（全局 + agent skill），按 motion/card/dialog 指南落地；新增 `OfficeView.tsx` + `office.css`，默认视图改为公司大厅：像素 Logo、实验室时钟、公司实时统计、当前工程信号条、9 类岗位像素工位（总管/固件 BSP/验证/调试/硬件/应用/发布/文档/自定义），每个工位有对应岗位元素（任务板、芯片、示波器、探针、电路板、控制曲线、发布箱、文档堆）、像素机器人、员工实时状态走廊、待命人才库、工程速报；状态来自真实团队/任务/会话；引入 `motion`、`pixelarticons`、`@fontsource/press-start-2p`、`@fontsource/vt323`，并提供暂停/恢复动画控制；像素主题同时覆盖招聘、应聘、工程吧、工位终端、模态框与欢迎页。

- **Minecraft 风格字体**：移除 Press Start 2P/VT323，改用 `@fontsource/monocraft@6.0.0`（Minecraft 风格拉丁/数字/编程字体）+ `@fontsource/unifont@6.0.0`（中文像素字形）；全局 CSS 字体栈与 `--mono` 同步更新，公司大厅、招聘、工位终端、工程吧、欢迎页与弹窗均使用该字体栈。
- **群聊协作**：消息气泡新增“复制 / 引用 / 转发到工程吧”。复制优先走新增 Rust 命令 `copy_to_clipboard`（arboard 写系统剪贴板，WebView 失焦时也可靠），并有浏览器剪贴板/execCommand 回退；引用会在输入框显示引用卡片，发送时自动生成 Markdown 引用块；输入 `@` 或点“@ 提及”弹出真实成员/岗位列表，选中后插入 `@名字`，消息气泡中高亮为 mention 标签；转发会调用现有 `memory_call create_thread` 在当前工程的“工程总吧”创建真实帖子，保留来源会话、事件编号、作者与时间戳，并标注“未做真实性验证”。