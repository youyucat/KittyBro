# KittyBro 开发计划

> 更新：2026-12-25  
> 主线：用户负责接入成员、任命岗位和选择总管；总管根据用户请求选择专家、拆解并派工；KittyBro Core 校验和执行；专业成员交付；独立验证后用证据判定。  
> 相关设计：[总管调度与多 Agent 工程班组](CHIEF_OF_STAFF_DESIGN.md) · [团队协作评估](TEAM_COLLABORATION_PLAN.md) · [外部 Agent 接入](AGENT_ONBOARDING.md) · [当前架构](ARCHITECTURE.md)

## 0. 产品原则与不做的事

**KittyBro 要交付的是可验证的嵌入式工程结果，不是多 Agent 聊天/角色扮演。**

- 用户只说明目标；**不要求用户为每个任务手动选岗位/成员**。总管选择最小充分专家集合；用户可显式 @ 某成员/岗位覆盖。
- 用户决定团队：接入哪些 Agent、把谁任命到哪个岗位、谁担任总管、成员名字/头像。总管只能从当前在岗且具备资格的成员中调度。
- 简单固件修改只叫固件/BSP 工程师；测试任务只叫独立验证工程师；全新工程/跨硬件软件任务才拉齐相关岗位。验证属于质量门禁，作者不能自签。
- 总管（Chief of Staff Agent）负责理解/规划/选择/汇总；KittyBro Coordinator 是确定性代码，负责校验、任务 DAG、派发、预算、权限、worktree、台架和验证门。
- 论坛/规范/私信/头像仅为支撑界面；社交信息流（关注、热榜、涨粉）不做；首版不先做论坛。
- 通用 Agent 循环不重写，外部 Agent 作为 worker；嵌入式设备/证据/岗位治理是 KittyBro 的护城河。

## 1. 已完成基线：v0.1.1 只读接入切片

- [x] Rust + Tauri 2 + Tokio + React/TypeScript/Vite 桌面工程骨架。
- [x] RM-JIT-RC 只读工程卡：heavy 分支/profile、构建 presets、Skills、既有任务/合同、烧录限制。
- [x] KittyBro 自己的任务/会话/JSONL 事件日志、启动恢复 seq、取消信号、批量 UI 流。
- [x] 内置只读确定性 worker；Claude Code `print + stream-json` 只读适配代码及可用性探测。
- [x] 复制指令接入已有 Agent：10 分钟一次性码 → DSH 对话运行 `kittybro-agent connect` → 自动出现在 Agents → 文件邮箱 `inbox/reply/done` 回传；已做真实 release 验收。
- [x] 用户消息右侧、其他成员消息左侧；系统事件居中；恢复原 EmbedAgent 图标。
- [x] 真实 release、自动测试、WebView2 调试验收脚本与截图。
- [ ] 未实现：总管派工、岗位资格、独立验证门、worktree 修改、设备/证据层。

## 2. 目标闭环

```text
用户对总管说目标
  → 总管读取工程卡/花名册/岗位
  → 总管提案：涉及角色、成员、任务 DAG、预算、验收/证据
  → Core 校验岗位资格/冲突/预算；必要时用户确认
  → Task/Dispatch 派给选中的成员（只选需要的人）
  → 成员执行并回传产物/事件（后续：隔离 worktree/台架）
  → 独立验证门（按风险/策略触发）→ Verdict/证据
  → 总管汇总；失败/缺口回派或升级用户
```

**用户与总管再与成员之间的关系：**

- 用户和总管默认在主对话/团队频道中沟通；用户可说“@固件工程师 只读分析 X”直接覆盖调度。
- 总管的回复需显示调度卡：选了谁/哪个岗位、为什么、任务/预算/状态；用户可停、补充约束、要求缩小范围或重新调度。
- 公开群聊/私信是入口；正式干活的 Task 有验收、状态、预算、产物与证据，不靠聊天记录判定完成。

## 3. 里程碑与退出标准

### v0.2 总管与岗位驱动调度（下一阶段，优先）

> **进度（2026-12-25）：第一段可运行闭环已实现，仍属 v0.2 开发中。**
> 已落地：成员/岗位/任命的持久化与用户 UI；总管由用户单独任命；远程成员自动同步；头像 Emoji/图片、显示名与“允许自改外观”；`kittybro-agent team` 花名册、`assign` 总管派工、`identity` 外观自改；Core 校验总管身份、岗位空缺、自审冲突；派工自动创建 Task/Session 并投递目标成员文件邮箱；目标 `done` 后自动回传总管；总管对话调度卡与页面事件刷新。**预算硬校验：** 每任务 30–3600 秒（默认 600 秒），每总管最多 4 个同时进行中的派工；超时由 watcher 标记 `timed_out`、关闭会话并通知总管；迟到的 `done` 不覆盖超时结果。
> 尚未完成：总管先给用户看计划再确认的结构化 `task.plan/wait/owner.escalate` 全协议、任务依赖 DAG、多候选人选择策略、私信转任务、目标为内置 demo/Claude 的派工、MCP 工具面（当前为 CLI）。已用真实 DSH 成员完成“总管只派固件工程师 → 固件工程师 inbox/reply/done → 回传总管 → 总管 reply”与 30 秒预算真实超时验收。

> **模型修正（2026-12-25 第二轮，已实现）：** Task 是纯主题（只填主题即可创建，状态 `open`，不预分配岗位/Profile/Agent）；Session 是具体协作，归属于 Task。总管在某个 Task 主题的专用会话里对接，`assign` 不再新建 Task，只在当前主题下创建带岗位/成员/预算/期限的 specialist 会话；同一主题可同时有总管会话与多个专业成员会话。侧栏按所选 Task 只显示其专属会话，切换 Task 即切换专属会话列表。Team 只保留一个界面：8 个内置岗位各有默认内置模板成员，用户可逐岗位“更换 Agent / 编辑形象”，可“添加新岗位”（使命、能力、边界同标准）并自动带默认成员；Agents 独立页面与左栏入口已移除。聊天滚动容器已修复并实机验证。旧 Agents 数据与旧无 Task 归属的会话仅保留在磁盘，不再出现在任务过滤视图。

> **模型修正（2026-12-25 第三轮，已实现）：**
> - 每个 Task 自动创建第一个会话 `kind="group"`「任务群聊」：总管和各岗位成员共处一个群；用户在群里发的消息**只路由给当前总管**，不再由员工直接接收。总管在群里回复与派工；员工在各自 specialist 会话里工作，用 `kittybro-agent progress --session <群聊会话> --text ...` 把关键进度/阻塞/结果发到群里；员工 `done` 的完成摘要由 Core 自动汇报到群聊。
> - 除群聊外，每个被派工岗位拥有自己的 specialist 专属会话：保存内部工作记录/过程输出，同时用户在此会话直接发消息即为一对一私聊/补充上下文，不进入群聊。
> - **取消 30–3600 秒任务时间上限、默认 600 秒自动超时、到期直接关闭/判失败、总管并发 4 个硬拒绝**。Agent 会话像 DSH/Codex/Claude 一样可以长时工作、等待或迭代；Core 不自动关闭未完成任务。只有明确取消或 Agent 自己最终 `done` 才结束；需要治理时可后续做非致命停滞提醒/软预算，而不是杀掉运行中的会话。
> - 旧开发数据中已存在 `timed_out` 历史记录仅作遗留状态，新会话不再生成。

> **v0.2 进展（2026-12-25 第四轮，已实现）：** 新增总管结构化方案 `task.plan` 第一段：`kittybro-agent propose --session <任务群聊> --file plan.json` → Core 校验总管/群聊/步骤岗位并生成 `pending_approval` 方案卡 → 用户在群聊点击“批准并派出 N 个岗位”才实际 `assign`，拒绝则零派工；批准后所有 specialist 会话仍归属原任务主题。新增 `examples/plan-example.json`、`plans.json` 持久化、6 项 Rust 测试（含方案未批准不派工/拒绝/批准/防重复批准）。仍未完成：步骤间依赖 DAG、执行中动态改派/取消整份计划、owner.escalate 独立卡片、自然语言任务自动识别是否走 plan（目前由总管自行调用 propose 或 assign）。

> **v0.2 进展（2026-12-25 第五轮，已实现）：** 调研并安装四类 Agent Skills 兼容团队协议：`kittybro-task-clarify`、`kittybro-delegation-contract`、`kittybro-evidence-verify`、`kittybro-completion-report`。启动自动复制到 `<data>/skills/team-kittybro`；群聊用户消息注入总管 brief，派工消息注入成员 brief；`progress --kind question|blocker` 写入群聊并投递总管收件箱。来源与未验证边界见 `docs/TEAM_SKILLS_RESEARCH.md`；下一步用 20 个左右真实/夹具任务做无 skills / 精简协议 / 完整 SKILL.md 三组对照，不提前宣称提升百分比。

> **v0.2 进展（2026-12-25 第六轮，已实现）：** 员工问题有可追踪问题单 `team-questions.json`（open → escalated → answered）；总管新增 `answer` 直接答复员工（写入群聊、员工专属记录并投递专属会话 inbox）与 `escalate` 正式升级“待用户决定”（群聊 `team.question` 记录）。用户答复后总管用 `answer` 把决定送回员工；校验总管身份、任务归属、已回答不可重复。自动测试覆盖回答、升级、消息入员工 inbox、防重复答复。

> **v0.2 进展（2026-12-25 第七轮，已实现）：** `task.plan` 增加 `dependsOn` 步骤依赖 DAG：Core 校验索引/自依赖/循环依赖；用户批准后方案 `running`，仅自动派出依赖完成的步骤；spec 的专属会话完成后自动推进依赖步骤（固件 → 独立验证）；无依赖根步骤可并行；失败/取消让依赖步骤保持未派出，最终标 failed/blocked，全部完成标 completed；方案卡显示每步状态、依赖与专属会话 ID；`plans.json` 持久化 stepStatuses/stepSessionIds。自动测试 7 项（新增固件→验证顺序、循环拒绝）。仍未做：执行中动态改派/取消整份计划、预算治理、owner.escalate 独立 UI、worktree/写代码/验证证据。示例 `examples/plan-dag-example.json`。

> **v0.3 进展（2026-12-25 第八轮，已实现第一段）：** Worktree Manager：按任务从 Git HEAD 创建 detached worktree，Task 保存 worktreePath/baseSha/baseBranch；`WorkspaceModal` 支持创建、刷新 changed files/相对基线的文本 diff、240KB 截断提示、二次确认丢弃；Tauri commands prepare_worktree/workspace_diff/discard_worktree。`assign --write` 仅用于非验证岗位，自动确保任务 worktree 存在并在派工消息写明唯一允许改动目录/基线，外部复制桥仍为路径隔离+行为契约，Core 尚未强制其文件工具；保留/丢弃不自动合并到主分支。真实 RM-JIT-RC 创建→worktree 内写 smoke 文件（主工程不存在）→丢弃已验证，HEAD 与主工程状态未变；Rust 测试 8 项通过（新增 git fixture 隔离/diff/discard）。下一步：受管写工具/权限沙箱、冻结产物给独立验证、人审接受/拒绝与补丁留档、独立验证调用现有测试脚本保存原始证据。

> **v0.3 进展（2026-12-25 第九轮，已实现第二段）：** 写任务 `done succeeded` 自动将 detached worktree 冻结为提交并保存二进制补丁/指纹到 evidence；独立验证工程师专属会话通过 `kittybro-agent verify --adapter rm-electrical-basic|rm-profile-host` 调用 RM-JIT-RC 已有验证入口，Core 校验验证岗位身份/specialist 会话/冻结提交与 HEAD 一致，保存 exitCode/timedOut/durationMs/stdout/stderr/verdict/evidencePath 证据 JSON，并把结果发到验证员专属记录、任务群聊与总管收件箱。真实 RM-JIT-RC 验收：固件写任务冻结 commit 31b1d8153690 + 286B patch → 独立验证工程师“阿验”执行 rm-electrical-basic，exit=0、PASS、837ms、UTF-8 原始输出含兵种守卫/文档链接 PASS；丢弃 worktree 后主工程 HEAD 仍 016184a22f76、无 smoke 文件；证据保留。仍缺：受管写工具权限沙箱、人审接受/拒绝/补丁留档合并、冻结提交 authenticity 签名、更多验证适配器与失败回派自动化（目前验证结果靠 agent 回传，Core 不自动判整个任务验证通过）。

> **v0.3 进展（2026-12-25 第十轮，已实现第三段）：** `kittybro-agent verdict --outcome pass|fail|inconclusive --summary … --evidence … [--unresolved …]`：只有 verification 岗位自己的 specialist 会话可提交；Core 校验证据存在、同任务、同当前 frozenCommit，pass 必须有证据、全部 pass/exit=0/不超时且无 unresolved；Verdict 持久化 verdicts.json，并写入验证员会话、群聊、总管 inbox。人审门：WorkspaceModal 显示最新 Verdict，提供备注与退回修改/人审接受；Core 要求接受前存在当前 commit 的 PASS Verdict，worktree HEAD 偏离冻结提交时阻止接受；接受只记录冻结产物决定，不自动合并/提交主分支。重新冻结清空旧人审状态。自动测试 9 项通过（新增伪造证据/无证据阻止、Verdict 绑定当前校验、人审接受门）。下一步：更完整的失败回派/重验证流程、人审接受后可选的受控合并/PR、受管写工具沙箱。

> **v0.3 进展（2026-12-25 第十一轮，已实现第四段）：** 失败返工闭环：`kittybro-agent rework --session GROUP --verdict VERDICT_ID --notes …` 由总管依据当前 frozenCommit 的 fail/inconclusive Verdict 回派原实现岗位/原成员，在同一隔离 worktree 创建 write specialist 会话，派工消息带 Verdict 摘要/未解决项/证据与返工重点；Task 记录 reworkCount/lastReworkVerdictId，清空旧人审状态；返工期间存在 running 的写 specialist 时阻止人审接受；返工完成后新冻结提交与原 Verdict 失效，需重新独立验证；已接受产物、PASS Verdict 不可回派。测试 10 项通过（新增返工目标为原实现者、同 worktree、返工中阻止人审、新冻结后旧 Verdict 不再满足 PASS 门）；前端工作区显示返工次数。下一步：受管写工具权限沙箱、人审接受后的受控补丁应用/合并/PR、自动触发重新验证与会话级证据索引。

> **v0.3 进展（2026-12-25 第十二轮，已实现第五段）：** 人审后受控交接：`publish_review_branch(taskId, branchName)` / 工作区 UI “发布本地审阅分支”。仅当 review_status=accepted 且当前 frozenCommit 有 PASS Verdict；仅允许 `kittybro/` 前缀与合法分支名；主仓库只执行 `git branch name frozenCommit`，不切换当前分支/HEAD、不改主工作区、不合并、不推送；同名分支指向同一提交幂等，指向其他提交拒绝；Task 记录 reviewBranch/reviewBranchCreatedAt；冻结补丁与证据保留。测试仍 10 项（扩展人审测试验证未接受拒绝、本地分支指向冻结提交、HEAD/主工作区未变、非法前缀拒绝）。下一步：受管写工具权限沙箱、自动重新验证、会话级证据索引与更多适配器；远端 PR/合并/应用主工作区仍需单独显式设计。

> **v0.3 进展（2026-12-25 第十三轮，已实现第六段）：** 返工后自动重新验证：`request_rework` 设置 awaitingReverify；返工完成新冻结后 Core 自动向 verification 岗位派发只读 specialist 任务“重新验证 · 返工 #N”，派工消息带新 frozenCommit/依据 Verdict，要求新证据与新 Verdict；成功后清标记并记 lastAutoReverifySessionId，群聊/总管收到 team.reverify；验证岗位缺失时发 agent.error 与总管收件箱提示手动 assign，不假装重验。工作区显示最新自动重新验证会话 ID。测试 10 项全部通过（返工测试新增断言自动重验证会话为 verification specialist、只读、标题正确）。下一步：受管写工具权限沙箱、会话级证据索引、更多适配器；远端 PR/合并仍单独显式设计。

> **v0.3 进展（2026-12-25 第十四轮，已实现第七段）：** 证据索引与适配器扩展：Core `list_verification_evidence(taskId)` 扫描 evidence-*.json 并映射验证员/会话/提交/耗时/退出码；Tauri `list_evidence` 与工作区 EVIDENCE INDEX 面板展示全部历史证据并可刷新；固定适配器增加 `rm-fwk-tests`（verify.py --tests）与 `rm-heavy-host`（run_heavy_tests.ps1），仍只读冻结工作区、不烧录不控制硬件；新增适配器尚未在本轮真实运行，仅注册与编译验证，已有 rm-electrical-basic 真实证据保留。测试 10 项全部通过（证据索引映射断言加入 Verdict 测试）。下一步：受管写工具权限沙箱、结构化证据详情/导出、独立重试与更多真实适配器验证；远端 PR/合并仍单独显式设计。

> **v0.3 进展（2026-12-25 第十五轮，已实现第八段）：** 受管写入与真实权限沙箱落地：新增 `claude-managed-write` 受管适配器并自动 seed 待命成员；`assign --write` 允许选择该受管成员，Core 自动启动受管 Claude 进程。进程以 `--tools ""` 关闭全部内置工具、`--strict-mcp-config` 只加载 KittyBro MCP，仅允许 `mcp__kittybro_ws__list_files/read_file/write_file/replace_text`；MCP 服务在 `kittybro-agent mcp-workspace --root worktree` 中做相对路径、真实 canonicalize 根边界、符号链接逃逸、父目录与大小限制，拒绝绝对路径/..；无 Bash/网络/删除工具。受管完成后自动冻结并回传总管参与既有验证闭环。测试 12 项通过（沙箱越界/协议 2 项新增）；最终 release MCP 进程越界写入实测拒绝，真实 Claude 受管参数 init 仅出现 4 个 MCP 工具且成功 list_files。外部复制桥仍为行为契约，不冒充沙箱。下一步：受管进程真实写任务端到端 API 验收与失败的自动回派、结构化证据导出、更多真实适配器验证。

> **v0.3 进展（2026-12-25 第十六轮，继续收尾）：** 受管写入真实端到端验收通过：最终 release 中 Claude 受管成员经 MCP write_file 创建文件 → 自动冻结 `af1e6c8f…` → 独立验证 `rm-electrical-basic` PASS（evidence-1a2ad322a49-7）→ Verdict PASS → 人审 accepted → 本地审阅分支 `kittybro/managed-e2e-smoke` 精确指向冻结提交；主工作区无该文件、HEAD 仍 heavy `016184a2…`；worktree 已丢弃、固件岗位恢复外部成员。新增：方案取消 `cancel_plan`（取消后不再派依赖步骤，已完成/运行中真实状态保留）；Task `maxRework=2` 返工预算与 `retryExhausted`/`team.escalation` 用户升级；`team.question` / `team.escalation` 独立待决卡；`export_evidence` 导出证据包（证据/补丁/Verdict 历史/任务快照/manifest）。真实运行 `rm-fwk-tests`：证据 `evidence-1a2ad3b5c39-a` FAIL exit=1，原因清晰为干净 worktree 缺 `build/basic_framework.elf`，如实记录；`rm-heavy-host`/`rm-profile-host` 尚未真实运行。测试 12 项通过（新增取消不偷跑、预算耗尽升级、导出包内容断言）。仍未完成：验证失败自动回派（当前仍由总管 rework；返工后自动重验已做）、动态改派步骤、Skills 20 任务 A/B、受管进程独立 OS 账户/网络隔离与孤儿回收实测、更多适配器真实归档。这些仍是进入 v0.4 前的欠项。

> **v0.3 进展（2026-12-25 第十七轮，继续收尾）：** 验证失败自动回派：Gateway 在 fail/inconclusive Verdict 被接受后调用 `auto_rework_after_verdict`，预算内且无运行中写会话时自动向原实现者派返工（标题“自动返工 · …”），预算耗尽转 `team.escalation` 并通知总管；`request_rework` 增加活跃写会话保护防重复派工。返工测试改为验证自动 helper + 预算耗尽，仍 12 项全部通过。真实运行 `rm-heavy-host`：证据 `evidence-1a2ad3f7b65-4` PASS、exit=0、5063ms；stdlib 输出含 Heavy 50W/N20/board link 全通过；证据包导出到 `exports/task-1a2ad3a5ee0-1-1798202966770/`，worktree 已丢弃。仍未完成：动态改派方案步骤、Skills 20 任务 A/B、受管进程独立 OS 账户/网络隔离与孤儿回收实测、`rm-profile-host` 真实归档；这些仍是进入 v0.4 前的欠项。

> **v0.3 进展（2026-12-25 第十八轮，继续收尾）：** `rm-profile-host` 真实运行 PASS：`evidence-1a2ad410e1d-4`、exit=0、9133ms，stdout 含 Sentry autoaim、SI、DBUS、导航和 NV C/Python 字节一致性通过；四种固定适配器均已有真实运行证据（basic PASS、heavy PASS、profile PASS、fwk 因缺预编译产物 FAIL 且如实记录）；证据包导出 `exports/task-1a2ad3a5ee0-1-1798203068975/`，worktree 已丢弃。MCP 沙箱加固：拒绝 `.git` 元数据组件、Windows 保留设备名、尾随点/空格与冒号流写法，新增自动测试覆盖；Rust 12 项全部通过。受管 E2E、自动回派/预算、取消/待决卡、证据导出与适配器实测均已有证据；独立 OS 账户/网络隔离、动态步骤改派、Skills 20 任务 A/B 仍为未实施的增强项。

> **v0.3 进展（2026-12-25 第十九轮，非硬件功能收尾）：** 方案待派步骤动态改派：Core `reassign_plan_step`/`manager_reassign_step`、CLI `reassign`、Tauri `reassign_plan_step`、方案卡岗位下拉；仅 pending_approval 或运行中仍 pending 的步骤可改派，已派出步骤拒绝；DAG 测试新增待批准改派/运行中 pending 改派/已派步骤拒绝断言，Rust 12 项通过。新增 Skills A/B 评测脚手架 `scripts/eval-team-skills.mjs`（20 任务 × none/compact/full；dry-run 已生成 60 行报告；live 模式尚未运行，不报告效果百分比）。仍属硬件/系统后续：独立 OS 账户与网络隔离、孤儿进程强杀实测；live A/B 需要模型调用，不在本轮自动执行。

> **v0.4 前路线修正（2026-12-25 第二十轮）：以当前 Tauri Core 为基础恢复嵌入式专精。** 发现前版 `embedagent/kittybro@0.1.0-beta.1` 本就有丰富嵌入式工具链（串口/探针/RTT/烧录/firmware engine/ELF/故障/仪器/测试计划/原生 ea-engine），当前重写时未迁入。本轮先恢复纯静态内核：`embedded/` Node sidecar 迁入前版 MIT 芯片库、SVD、ELF、HardFault、外设计算、静态检查、CubeMX/DTS 解析；Core 自动生成并按工程缓存嵌入式工程 brief，注入总管与员工消息；新增 `embedded-static` 验证适配器（高严重度 ISR 规则发现导致 FAIL，证据走现有冻结/Verdict 链）；新增嵌入式工具面板/Tauri 命令。测试 14 项通过（新增 sidecar/上下文/验证策略夹具测试）。未恢复：探针/RTT/串口/烧录、dsh-firmware STM32/ESP32 引擎、仪器/测试计划、原生代码地图、原理图；后续按“以当前流程为骨架、逐模块接入为受管工具”推进，不重走独立 Electron 工具台。

> **v0.4 前路线修正（2026-12-25 第二十一轮）：对话内嵌入式工具面板。** 按“工具给 AI 用、人也能用”的方向新增 `tool.panel` 事件与对话内交互卡片：人类在输入框 `/serial /rtt /build /flash /embedded` 直接打开，不经过模型、不要求会话空闲；AI 用 `kittybro-agent panel ...` 在同一会话打开同一卡片，可预填参数但 build/flash 只有人类点击才执行。串口面板为真实功能：Rust `EmbeddedRuntime` 管理每面板 Node 交互 sidecar，清单/打开/状态/文本/HEX 发送/关闭均可用（迁入 serialport 12 N-API，无需 Electron）；build/flash 卡片在工程根运行用户命令并展示 stdout/stderr/退出码；RTT 卡片已占位并明确后端未迁移。新增命令 open_tool_panel/panel_tool/panel_close/run_project_command；测试 14 项通过（含真实串口枚举）。下一步：RTT/探针由前版 rtt/probe 模块以同样受管交互 sidecar 接入。

> **v0.4 前路线修正（2026-12-25 第二十二轮）：前版工具兼容层第一批。** 迁入 legacy project store 与 `tools-embedded.cjs`/`tools-deep.cjs`，`registry.cjs` 暴露 17 个前版静态工具（15 可用：project_overview/chip_info/register_lookup/analyze_memory/symbol_lookup/diagnose_fault/static_check/config_audit/peripheral_calc/vector_table/linker_audit/stack_usage/board_config/struct_layout/backtrace_decode；diagnose_build/register_read 明确标注后端未接入）。Tauri embedded_tool 与 CLI `embedded-tool` 可列/调；静态工具接入 Core 工程 brief；测试 14 项通过（registry 17 项/chip_info 调用/不可用工具拒绝）。下一步继续适配其余 tools*.cjs 及 vendor/dsh-firmware；前版约 100+ 工具（含固件引擎更多工具）尚未全部迁完，不宣称已全部适配。

> **v0.4（2026-12-25 第二十三轮）：串口持续采集落盘 + AI 被动读取。** `EmbeddedRuntime` 注入数据目录 captures 路径；sidecar `serial-open` 实时追加 `serial.log`/`serial.ndjson`/`meta.json`；React 面板卸载不再关闭串口，显式关闭才停止并 flush；重挂自动 reattach。新增只读 `kittybro-agent capture --data DIR [--panel] [--tail]`，AI 可按需读实时日志尾部而无需主动调用串口。测试 15 项通过。RTT 真实后端、探针、烧录专用后端、固件引擎与其余旧工具仍待适配。

> **v0.4（2026-12-25 第二十四轮）：嵌入式能力深度增强（本地未发布）。** 在 17 个 embedded/deep 静态工具基础上接入前版 toolchain/firmware/build 工厂：兼容注册表达到 31 项（25 可用、6 阻塞）。新增 `toolchain_doctor`（43 项工具链矩阵，本机 13 可用）、`probe_list`（真实串口枚举，本机 COM9/COM10，OpenOCD 可用、无探针）、`target_info`/`target_memory`（只读 OpenOCD 连接/内存，无探针返回真实错误）、`firmware_doctor`（RM-JIT-RC 真实 7 项 pass，发现 ELF 1418.7KB）、`ioc_inspect`/`ioc_plan`/`schematic_review`、`build_plan`/`facts_read`。Core 工程 brief 自动加入工具链可用性/缺口、固件体检摘要、构建计划。阻塞写/运行器工具：diagnose_build、register_read、flash_firmware、ioc_apply、ioc_restore、facts_write。新增 `docs/EMBEDDED_CAPABILITY_RESEARCH.md`（前版约 104 个 tools*.cjs 工具清单与优先级）。测试 15 项通过。下一步优先 RTT/探针在线会话、semantic/code_map、仪器与测试计划。

> **v0.4（2026-12-25 第二十五轮）：从数量转向好用（本地未发布）。** 新增 `build-diagnose`：自动读取构建计划或指定 command 运行，解析为精简结构化错误（category/file/line/hint/next、超时终止进程树、默认最多 8 条、输出尾 10 行），覆盖 GCC/Clang/Keil/CMake/ld/ESP-IDF 常见日志。人类 `/build` 失败自动显示结构化诊断（`parse-build-log`，不重复执行）。`legacy-tools-list` 默认精简 schema，`full:true` 才返回完整；Core brief 只保留高频精选工具与阻塞项，降低上下文密度。普通 GCC 工程夹具验证失败/成功路径；Rust 测试 16 项通过。下一步仍优先 RTT/探针在线会话与 semantic/code_map，但以质量和真实环境验证为准，不以工具数量为目标。

> **v0.4（2026-12-25 第二十六轮）：软件性能优化到极致之一（本地未发布）。** 实测旧 brief 串行约 16s（project-context 442ms、tools-list 1.5s、toolchain 4s、firmware 3.6s、build_plan 6.9s）。改为快速首轮（~0.5s）+ 后台预热完整诊断；Core 缓存 TTL 180s、stale-while-revalidate、pending 去重；完整 brief 并发三路探测；`toolchain_doctor` 10 分钟跨进程磁盘缓存，`refresh:true` 强制刷新；`build-diagnose` 增加 firstCause/clusters 根因聚类。不增工具数量；测试 16 项通过。下一步继续软件侧：RTT/探针后端只读会话、semantic 代码地图与诊断准确性。

> **v0.4（2026-12-25 第二十七轮）：软件极限优化二 + 语义代码理解（本地未发布）。** 剖析发现 `store.open` 的 `detectToolchains` 占 1428ms：工具目录改为静态元数据构造，`legacy-tools-list` 1531ms→~110ms；工具链探测 60s 磁盘缓存；Tauri 静态/只读命令走常驻 warm sidecar 且 registry 60s 复用；`EmbeddedRuntime` 每会话独立锁（串口轮询不被静态探测阻塞）。迁入前版 `tools-semantic.cjs`/semindex：新增 `semantic_query`、`impact_analysis`、`active_implementation`，无可执行 clangd/编译库时低置信度正则降级并明示，索引缓存移出工程源码树。兼容层 34 项（28 可用、6 阻塞），Rust 测试 16 项通过。

> **v0.4（2026-12-26 第二十八轮）：项目长期记忆 + 工程吧 MVP（本地未发布）。** 新增 `src-tauri/src/memory.rs`（rusqlite bundled，WAL+FTS5）与 `src/MemoryView.tsx`。实现三 scope（user/team/project）、有界 blocks（1600/4000/1600，显式 memory_full，冻结快照并注入总管/岗位 prompt）、Facts（证据、status/confidence、conditions、valid_from/valid_to/superseded_by）、threads/replies/accept_reply/verify_fact/promote_thread（project→team 需人工改写并复制已验证事实）、AI CLI `memory`（只读或 propose 强制 draft+证据+token）、Tauri `memory_call` 与 Rail“工程吧”页面。用户 acceptance 自动生成任务草稿帖+draft fact（证据：task/commit/verdict）；memory 测试 2 项通过，Rust 共 18 项通过。未实现：session_search、写入安全扫描、embedding、stale 自动检测、更多自动沉淀事件。详见 `docs/MEMORY_SYSTEM.md`。

> **v0.4（2026-12-26 第二十九轮）：长期记忆收尾一（本地未发布）。** 实现 session_search（logs/*.jsonl 增量索引 FTS5、真实片段/角色/session/seq、无 LLM 摘要）；写入安全扫描（提示注入/凭据/远程脚本/不可见 Unicode 拒绝并标记 memory_security_blocked）；stale_check（file mtime+size 基线、commit 存在性、变化标 stale 退出默认检索、重新 verify 恢复并刷新基线）；工程吧增加过期检查与 role 便签创建入口；memory CLI 增加结构化 flags 与 args-file/stdin。memory 测试 5 项通过；全量待跑。详见 `docs/MEMORY_SYSTEM.md`。

> **v0.4（2026-12-26 第三十轮）：任意嵌入式工程泛化 + 上游样本实测（本地未发布）。** `project.rs` 增加 ESP-IDF/ESP32、Zephyr、Pico SDK/RP2040、Arduino、IAR、Make、Rust 嵌入式、STM32CubeIDE 检测；PlatformIO `[env:*]` 解析为 profiles；README/docs 纳入多生态配置；capability 标签与 Profile 构建命令按生态化。sidecar `project-context` 接入前版 `detectProject`，brief 输出通用工程探测行。新增 project 测试 2 项；真实下载并测试 Zephyr example-application、ESP-IDF blink（原始文件）、Pico SDK blink 官方子集、PlatformIO wiring-blink；记录在 `artifacts/ADAPTATION_REPORT_2026-12-26.md`。未安装各 SDK，未声称完成固件构建/烧录。

> **v0.4（2026-12-26 第三十一轮）：Markdown/图片/动画/文档 + 自动沉淀扩展 + 文献调研（本地未发布）。** 新增 `Markdown.tsx` 安全渲染与 memo 化并接入会话/工程吧/文件预览；Tauri `read_project_image` 栅格图片读取/校验/尺寸/base64 与前端灯箱；CSS 工具卡入场、busy 扫描线、串口分块动画、content-visibility 与 reduced-motion；`auto_draft_event` 与构建/串口草稿按钮；`docs/RESEARCH_2026-12-26.md` 汇总 Hermes/Letta/Graphiti/A-MEM/Mem0/Anthropic context engineering/Zephyr West 等直接抓取资料。新增 embedded 测试 1、memory 测试 1；前端构建通过，全量回归待跑。

> **v0.4（2026-12-26 第三十二轮）：AI 写工作记忆 blocks + 真实 ESP-IDF v5.3.x 多工程工作区适配（本地未发布）。** 新增 `memory_block_proposals` 与 `propose_block`（证据/原因/上限/安全扫描/去重，仅 pending）、`block_proposals`、`accept_block_proposal`、`reject_block_proposal`；工程吧侧栏 AI 提议卡片，人采纳后 version+1；CLI 支持 `--label/--content-file/--reason`。新增 ESP-IDF 多工程工作区识别（`esp-idf-workspace` / `embedded-workspace`，子工程转 profiles，`idf.py -C "<subdir>" build`）；sidecar 识别真实项目 `F:\qianrushi\xiangmu\ESP-IDF(v5.3.x)` 为工作区、ESP32-S3、37 子工程、1118 文件/40 findings/约 3s；project 工作区测试通过、memory 7 项通过；全量待跑。

> **v0.4（2026-12-26 第三十三轮）：工程卡专属摘要 + 原生导入 + 外部 Agent 离线兜底（本地未发布）。** `ProjectSnapshot.highlights` + GD32/GigaDevice/STM32/Keil/Python 工具/releases 固件制品/项目文档识别；空工程目录提示与单包装目录自动展开；实测真实 GD32 工程 `F:\Project\26H\gd32f407_ball_balance` 卡片显示 GD32F407、Keil MDK-ARM、48 C/90 H、IMU/OLED/巡线/串口/I²C/DMA/Flash/编码器、README 首行；桌面同名导入目录实测为空，现明确提示。欢迎页新增 rfd 文件夹选择、Tauri 拖拽事件/覆盖层；拖拽事件运行实测打开真实 GD32 工程。外部 Agent 未拉取时 5 秒 Core 本地兜底回复、会话恢复 ready；启动时恢复最近 30 分钟 pending；gd32 会话实测干净回复并解锁。Rust 28 项通过，前端构建通过，release SHA256 `79F10D6DFC50C8F2FB170FE764C1C068229065046C5E57733D77E540BCFAD80E`，PID 50752。

> **v0.4（2026-12-26 第三十四轮）：招聘/应聘/开除 Agent + 招聘状态实时同步（本地未发布）。** 接入文案改招聘、更换 Agent 改应聘；InviteModal 轮询招聘状态（pending/connected/expired）并持久化 localStorage、禁止背景点击误关；修复 WorkBuddy/ZCode 已 connect 而 UI 仍等待的问题。新增 `pairing_invite_status`、`revoke_worker`、`remove_member`、人才库、开除确认弹窗；开除撤销 worker 凭证并移除成员。运行时完整验证 pending→connect→connected→blur 保留→到岗返回→人才库→开除清除；Rust 28 项通过；release SHA256 `365D81814F777CCB444E93FF7935ED4298D998C4E29850BAD475163BBBB13CFA`，PID `22768`。

**目标：先验证“用户说目标，总管按需点名，Core 只让有资格的人接单”，暂不开放写代码/设备。**

工作包：

1. **成员与岗位**
   - 持久化 `TeamMember`：接入的 Agent 实例（显示名/头像/工具/连接方式/受管性/状态）；用户可改名/换头像。
   - 持久化 `RoleTemplate`、`RoleAppointment`：用户任命成员到岗位；总管不能改任命。
   - 初始岗位：Chief of Staff、固件/BSP 工程师、独立验证工程师、调试/可靠性工程师；硬件、应用/控制、文档、发布按需扩展。
   - 外部复制桥成员显式标“外部自管 · 约定岗位”；受管成员标“受管/可强制能力边界”。
2. **总管席位与通信**
   - 用户从一个已接入的成员中指定 Chief of Staff；管理器角色使用该成员的会话/工具通道，不自研模型循环。
   - 总管工具协议 v0：`team.roster`、`team.roles`、`task.plan`、`task.create`、`task.dispatch`、`task.wait`、`message.send`、`owner.escalate`（先做最小集并保存调用日志）。
   - 总管输出结构化调度提案；Core 校验候选成员是否在岗、岗位是否匹配、禁止自审/超预算；冲突明确的请求拒绝并说明。
3. **请求/计划/任务模型**
   - 用户请求 `UserRequest` → 总管 `CoordinatorPlan`（角色集合、成员选择理由、任务、依赖、预算、是否需要用户确认）。
   - 总管派生的 Task 记录 `roleId`、`assignedMemberId`、验收、预期产物、依赖；用户不逐任务手选岗位。
   - 没有合适在岗成员时总管升级给用户请任命；不自动造人/假扮岗位。
4. **Team/调度界面（最小）**
   - Team 页面：成员、用户任命岗位、总管选择、头像/改名；总管对话中的调度卡显示“谁在做什么/为什么/当前状态”；通知/未处理升级。
   - 私信可作为单独沟通与派活入口：“转为任务卡”生成目标/验收；消息本身不是正式完成证据。
5. **真实验收（先只读）**
   - 用 RM-JIT-RC 工程和已接入的 DSH/其他成员：请求“只读分析固件 MPU 初始化风险” → 总管只调度固件/BSP 工程师；请求“只读检查 heavy profile 的验证入口” → 只调度独立验证工程师；请求“新板 bring-up 规划” → 总管给出涉及硬件/固件/验证的计划而不是全员乱聊。
   - 验证：命令行/UI 日志显示派工对象、岗位资格、预算/拒绝原因；总管不能给自己或实现者签独立验证；用户 @ 覆盖生效。

**退出标准：** 3 个示例请求的调度结果正确且有可追溯调度理由；未任命成员/重复自审请求被 Core 拒绝；用户无需手动选岗位即可完成只读任务；团队界面能改成员名/头像/任命岗位。未达到前不进入自动写代码。

### v0.3 隔离实现与独立验证闭环

- Task/Dispatch 完整模型、base_branch/base_sha、role/member/attempt/budget/capability/resource。
- Worktree Manager：从任务基线切独立 worktree，脏基线/取消/清理安全；diff 收集、人审后保留/丢弃；参考工程主工作区零改动。
- 受管 worker runner：cwd/env/能力令牌/轮次与 token/墙钟预算、取消、孤儿回收；外部复制桥继续走 inbox/reply/done，不假称系统托管。
- 独立验证：实现者与验证者不同成员/会话；冻结提交/产物，验证脚本适配（RM-JIT `verify.py`、主机测试、CMake preset）；Evidence Envelope/Verifier Verdict；失败回派实现者、重试预算、人工升级。
- 总管只能通过 Core 调度/汇总；验证者和实现者均不能绕过 gate；真实双臂对照：单 Agent vs 实现+独立验证，目标是更少假成功/返工。

**退出标准：** 在 RM-JIT-RC 的独立 worktree 完成一个低风险文档/测试改动 → 实现成员提交 diff → 独立验证成员跑现有测试并给 Verdict → 人审后可丢弃/保留；主工作区零修改；取消后无悬空进程；验证者发现注入的失败样本。

### v0.4 证据与设备只读

- Experiment Spec / Evidence Envelope / 内容寻址存储/保留策略。
- EmberProbe Bridge/MCP 适配：ELF/固件一致性、计划确认、单探针所有权、只读采集与实验元数据。
- Bench lease/台架排期；RTT/后台变量采样证据；运行期禁止会暂停核心的 `memory.read/debug.evaluate`；采集引入的控制时序影响作为验收硬指标。
- 只读证据闭环：总管/验证工程师通过证据包判断；不先开放烧录/控制/生产写入。

### v0.5 团队体验、知识公共空间与多 Harness

- 成员外观自改（可选权限开关、审计、反复冒用保护）；用户/总管/成员统一聊天投影与任务线程。
- 私信 1:1（Owner 可审计）、转为 Task/Dispatch；Agent 间私信后置且审计。
- 技术讨论区最小版：Topic/Reply、RFC/故障复盘/经验；版本化 Rule/Plan/ADR 文档与批准/生效/supersede；系统生成活动流。禁止热榜/涨粉/默认 Agent 刷动态。
- WorkBuddy/ZCode/Trae：先复制桥实测，再决定是否标记已验证；原生适配优先 DSH ACP/SDK、Codex app-server、Claude SDK；不写脆弱屏幕自动化。
- DSH 自动唤醒/hook 或队列 worker，减少手动运行 inbox；凭据撤销、scoped grant、MCP/HTTPS 等授权增强。

### v1.0 及以后

- SQLite/事务/迁移、稳定 schema、版本兼容；发布安装、签名、更新/升级回滚。
- 原生 Device Runtime 多消费者采集总线/跨仪器适配；跨平台 Windows/Linux。 
- 更多真实工程/台架评测、HIL/模拟/安全红队/恢复故障注入；发布门与权限矩阵默认收紧。
- 开源 adapter/插件/技能包生态；企业部署/审计/保留策略按需求加入。

## 4. 当前迭代安排（v0.2 建议工作顺序）

1. **角色/成员数据与 UI**：先做 TeamMember、RoleTemplate、RoleAppointment 的持久化、用户任命岗位、改名/头像；总管先由用户选定一个可用成员承担。
2. **总管调度协议**：最小 `task.plan`/`task.create`/`task.dispatch`/`owner.escalate`，优先让已接入的 DSH 或 Claude 通过结构化 CLI/工具调用；所有调度意图先展示并落日志。
3. **只读示例验收**：固件只读风险请求、测试/验证请求、新工程规划请求；检查总管没有无谓拉人、没有越权/自审、用户覆盖有效。
4. **再开写权限**：worktree、worker runner、diff 人审；独立验证与证据适配。
5. **最后做体验**：公开讨论/规范/私信/头像自改/更多 Harness；它们不能阻塞总管派工/验证主线。

**本轮（v0.2 开始前）不做：** 先写论坛/社交 feed；让总管自行任命/招人；未做权限就自动写代码/烧录；所有任务固定全员；把用户逐任务绑定岗位重新塞回 UI。

## 5. 衡量计划是否有效的指标

- **路由正确性**：总管选择的最小充分岗位集合是否正确；漏叫关键验证/硬件导致返工的次数；无谓拉人次数/额外成本。
- **用户负担**：用户每次请求手动选岗位/成员的次数（目标 0；覆盖或微调除外）；关键决定升级次数/响应时间。
- **任务质量**：完成率、假成功/假通过、验证器发现缺陷、返工、证据完整性、根因准确。
- **隔离与安全**：主工作区被越界改动次数、未授权动作、设备冲突、取消后孤儿进程、重复/未知副作用。
- **成本/响应**：每任务 token/时间/人工审批；界面帧时间与事件积压；不要只报总 token 而掩盖错误率。
- **团队体验（后置）**：成员名/头像识别、私信派活转任务比例、规则/决定复用的减少重复提问；若只增加 chatter/成本则不做更多社交功能。

## 6. 参考项目对本计划的影响

- **Orca**：Run/Task/Dispatch/Message/Gate、worktree worker、决策门；外部复制桥、worker 通信协议与可审阅调度。参考或接入但不整体替换。
- **OpenMausBot**：Chief of Staff 目标导向、把任务交给合适 bot、群聊 responder/“Let MausBot choose”、Auto routing 失败回退 lead、成员/部门/团队模板；启发总管选择与不 @ 时路由。KittyBro 增加确定性权限/验证/嵌入式证据门，不照搬其全部社交/个人助理功能。
- **T3 Code**：coding-agent 控制面、每线程 worktree、diff/commit/PR、审批/远程、多 provider/ACP；启发受控执行/审阅、外部 Agent 接口和高性能 UI。
- **DSH/SWE-agent/OpenHands/Codex 等**：harness、上下文/检查点/工具/取消/安全、评测；用于设计 Core 与 worker 接口。
- **RM-JIT-RC/LineFollow/EmberProbe 等自有工程**：首个验收对象与构建/工具链/探针/测试/证据规则；不得修改参考工程。

> 版本状态：v0.1.1 已实现；v0.2 及以后为计划，不是既成功能。代码进度以当前实现与测试为准，每完成一项在此勾选并保留验收证据。

> **v0.4（2026-12-26 第三十五轮）：像素风嵌入式公司大厅 · 全新默认前端（本地未发布）。** 安装 modern-web-guidance 1.0.5（全局 + agent skill；检索 motion/card/dialog）、motion 15.0.3、pixelarticons 2.4.2、Press Start 2P、VT323。新增 `OfficeView.tsx` + `office.css`；默认视图 office；Rail 改公司/工位终端/招聘/工程吧；9 岗位像素工位各有专属道具与机器人动画，实时状态来自团队成员/任务会话；名册、人才库、工程速报、暂停/恢复动画、reduced-motion；全局像素主题覆盖招聘/应聘/工程吧/工作台/欢迎页/弹窗。CDP 实测标题/9 工位/6 名成员、暂停↔恢复、无横向溢出；截图 `artifacts/office-lobby.png`、`recruitment-team.png`、`recruitment-modal.png`；release SHA256 `C6193812E2E1C7B4A2B41F0930BFB9753F963EB57BF170C89D66B3B056DF30DC`，PID `52148`。
> **v0.4（2026-12-26 第三十六轮）：Minecraft 字体 + 群聊复制/引用/@/转发工程吧（本地未发布）。** 安装 `@fontsource/monocraft@6.0.0` + `@fontsource/unifont@6.0.0`，移除 Press Start 2P/VT323，全局字体栈切到 Minecraft 风格像素字体；新增 Rust `copy_to_clipboard`（arboard，含前端回退）；群聊消息新增复制、引用、@提及（成员/岗位候选+高亮）与转发到工程吧（真实 memory thread）；CDP 临时数据实测通过，Rust 32 passed；release SHA256 `ECC057AA5AAC40FB8748F8C66C9C374065A28CD81DBB5D6FECE397584336280A`，PID `46032`。
> **v0.2.1-beta（2026-12-26）：像素风嵌入式公司 · Minecraft 字体 · 群聊协作 · 员工调岗（GitHub 发布）。** 公司大厅默认视图、9 岗位专属像素工位与实时状态；Monocraft + Unifont；复制/引用/@/转发工程吧；调岗允许跨岗位移动并释放原岗位，总管先交接；宽屏招聘页居中与表单/侧栏排版修复。`npm run build` 通过，Rust 32 passed，全视图 CDP 回归零异常。release SHA256 `4CE041796AA0F0BDEFAE06BD078E13F78923223DE8E743D68476794FA9473D10`。