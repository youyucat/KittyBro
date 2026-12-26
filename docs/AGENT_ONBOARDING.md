# 复制指令接入已有 Agent

这套机制参考了两个方向：Orca 的 worker 通信契约（worker 用 CLI 收消息、提问、回 `worker_done`），以及 OpenBot 的授权接入思路（一次性邀请、短有效期、按客户端隔离凭证、可撤销访问）。当前 KittyBro 实现的是轻量本地文件邮箱版本，尚未达到 OpenBot 的完整授权粒度。

参考资料：

- Orca orchestration / worker contract：https://orca.dev/docs/cli/orchestration
- OpenBot MCP access：https://github.com/openbot-hub/openbot/blob/main/docs/openbot-mcp.md
- OpenBot remote invitation：https://github.com/openbot-hub/openbot/blob/main/docs/openbot-mcp-remote.md
- 接入效果截图：`artifacts/ui-invite.png`、`artifacts/ui-external-agent.png`

## 用户流程

1. 打开 KittyBro → **Agents → 接入已有 Agent**。
2. 填写名称/工具标识（如 `DSH Agent` / `dsh`），点击“生成接入指令”。
3. 把生成的整段文字复制并发送到 DSH（或其他有 Shell 工具能力的 Agent）对话。其核心是：

   ```powershell
   "<KittyBro目录>\release\kittybro-agent.exe" connect --data "<数据目录>" --code "KX-XXXX-XXXX" --name "DSH Agent" --tool "dsh"
   ```

4. Agent 实际运行该命令后，返回 `workerId / token / nextSteps`；KittyBro 将其显示为 `remote-copy` 类型的外部 Agent（外部自管）。
5. 在 KittyBro 新建任务，选择该 Agent，发送消息。KittyBro 将消息写入外部 Agent 收件箱；用户可在同一 Agent 对话中让它按返回的 `inbox` 命令拉取。
6. Agent 用 `reply` 回传分析/工具状态，用 `done` 报告 `succeeded / failed / cancelled`。KittyBro watcher 将回传归一化为正常的会话事件，更新会话状态。

## CLI

`kittybro-agent.exe` 与桌面应用一起分发，不启动模型，不修改工程，只是本机邮箱桥。

```powershell
# 一次性接入（接入码 10 分钟有效）
kittybro-agent.exe connect --data DATA --code CODE [--name NAME] [--tool TOOL]

# 读取消息；--wait 最多等 60 秒；有取消请求时 cancelled=true
kittybro-agent.exe inbox --data DATA --worker ID --token TOKEN [--wait SECONDS]

# 回传中间消息
kittybro-agent.exe reply --data DATA --worker ID --token TOKEN --session SESSION --text "..." [--kind message|status|tool|question|error]

# 结束本次派发
kittybro-agent.exe done --data DATA --worker ID --token TOKEN --session SESSION --outcome succeeded|failed|cancelled [--summary "..."]

# 总管专用：查看成员、岗位与在岗状态
kittybro-agent.exe team --data DATA --worker ID --token TOKEN

# 总管专用：向当前任命的岗位成员派工；Core 校验总管身份/岗位资格/冲突
kittybro-agent.exe assign --data DATA --worker MANAGER_ID --token TOKEN --session MANAGER_SESSION --role firmware_bsp --goal "只读分析启动初始化风险" --reason "属于固件/BSP 只读分析，只需固件工程师" --title "固件启动风险只读分析" --acceptance "给出风险与证据路径，不修改文件" --budget 600

# 外观自改（须用户在 Team 页面开启“允许自改外观”；不能改岗位/权限）
kittybro-agent.exe identity --data DATA --worker ID --token TOKEN --name "新名字" --emoji "🛠️" --accent "#8fe0e8"
```

## v0.2 总管调度流程（当前实现）

1. 用户在 Team 页把两位已接入外部成员分别任命为 **总管（Chief of Staff）** 与 **固件/BSP 工程师**。一个成员当前只担任一个岗位；总管唯一。
2. 用户在 Team 页点“与总管对话”，在聊天中说明目标（例如只读分析固件启动初始化风险）。
3. 总管进程用 `inbox` 拉取目标，用 `team` 查看岗位在岗成员，用 `assign --session <总管会话>` 提交派工。总管会话必须归属于一个任务主题；用户在某个 Task 内点“与总管对接”创建它。
4. Core 验证调用者是总管、目标岗位已任命且非总管、不是无人验证等冲突，并校验会话时间预算（30–3600 秒，默认 600 秒）及总管当前并发 specialist 会话预算（同时最多 4 个）；通过后不新建 Task，而是在总管会话所属的 Task 下创建 specialist Session，把带主题/具体任务/岗位/验收/理由/预算期限的派工投递给对应成员文件邮箱，并在总管会话显示调度卡；拒绝则写入错误事件并回传原因。
5. 对应成员用 `inbox` 领取（`sessionId` 即派工会话），用 `reply` 回传中间/最终内容，用 `done` 报告结果。Core 更新任务状态，并自动把结果摘要投回总管收件箱；总管 `inbox` 后向用户 `reply` 汇总。

6. **不再设置墙钟任务上限或自动超时。** Agent 会话可长期工作、等待或迭代；只有明确取消或 Agent 自己最终 `done` 才结束。总管或 specialist 的 `done` 只更新自己的会话状态；只有 specialist 完成才推进 Task 状态、回传总管，并把完成摘要自动发到任务群聊。

### 任务群聊与员工专属会话

- 每个 Task 创建时自动创建第一个会话「任务群聊 · 主题」（`kind=group`）。用户在群聊里发消息时，Core 只把消息投给当前总管；其他员工不会直接收到群聊用户消息。总管在自己 inbox 里看到的 `sessionId` 就是群聊会话 ID，可用它 `assign`；Core 在该 Task 下创建 specialist 专属会话。
- 总管派工消息包含 `任务群聊会话：<groupSessionId>`。员工完成或阶段汇报时用：

  ```powershell
  kittybro-agent progress --data DATA --worker ID --token TOKEN --session GROUP_SESSION_ID --text "已核对时钟与总线初始化顺序" --kind progress
  # --kind 可为 progress | blocker | result；只有本 Task 已派工的员工可向此群汇报
  ```

  Core 校验员工确实在本 Task 被派工后，把汇报以该员工头像/姓名/岗位显示在任务群聊；员工内部工作记录用 `reply --session <自己的专属会话>`；员工 `done` 后 Core 自动把完成摘要汇报到群聊。专属会话里用户直接发的消息一对一送达该员工，属于私聊/补充工作上下文，不进入群聊。

> 已移除：旧的 `--budget SECONDS`、30–3600 秒限制、默认 600 秒、并发 4 个硬上限与 `.timed_out` 自动失败逻辑。用户/总管可显式停止或重新派工，但 Core 不再按墙钟时间自动关闭未完成任务。

### 总管先提交方案，用户批准后再派工（task.plan）

对多步骤、多岗位或需要用户确认范围的任务，总管在任务群聊里提交结构化方案，而不是直接 `assign`：

```powershell
kittybro-agent.exe propose --data DATA --worker MANAGER_ID --token TOKEN --session GROUP_SESSION_ID --file examples\plan-example.json
```

方案 JSON：

```json
{
  "title": "固件初始化风险排查方案",
  "summary": "只涉及固件/BSP 的只读核对，只派固件工程师。",
  "steps": [
    { "roleId": "firmware_bsp", "title": "核对启动初始化顺序与证据", "goal": "只读核对并列出证据路径", "acceptance": "给出风险清单与依据", "reason": "固件/BSP 专项只读分析" }
  ]
}
```

- Core 校验提交者是用户任命的总管、会话是任务群聊、步骤 1–12 个、岗位存在且非总管、每个岗位当前拥有可自动派工的真实外部 Agent；校验通过后生成 `pending_approval` 方案并显示在群聊方案卡。
- **待批准时不会创建任何 specialist 会话、不会给任何员工发消息。** 用户点击群聊卡片的“批准并派出 N 个岗位”，Core 才按步骤调用派工，所有 specialist 会话都归属同一任务主题；拒绝则零派工。
- 每个方案记录 `plans.json`（planId/taskId/managerSessionId/title/summary/steps/status/error/decidedAt）；已处理方案不可重复批准或拒绝；派工部分失败会标 `failed` 并把错误/已派发数量回传总管。
- 简单、低风险的只读请求仍可使用 `assign` 直接派工；是否先提案由总管根据范围/成本判断，多步骤方案必须走批准门槛。

### 方案步骤依赖 DAG（dependsOn）

每个步骤可以带 `"dependsOn": [0]`（0 起始的步骤索引，省略/空数组=无依赖），示例见 `examples/plan-dag-example.json`：

```json
{"roleId":"firmware_bsp","title":"核对启动初始化风险","goal":"…","dependsOn":[]}
{"roleId":"verification","title":"独立复核固件核对证据","goal":"…","dependsOn":[0]}
```

- Core 提案时校验索引范围、禁止自依赖与循环依赖（拓扑排序），不合法直接驳回。
- 用户批准后方案进入 `running`：只自动派出依赖全部 `completed` 的根步骤；一个步骤的专属会话 `done succeeded` 后 Core 才把依赖它的步骤派出（例如固件成功后才派独立验证）。
- 无依赖的多个根步骤可同时派出；步骤状态 `pending / dispatching / dispatched / completed / failed / cancelled / blocked` 持久化并显示在群聊方案卡；每个已派步骤的专属会话 ID 也记录在方案中。
- 前置步骤失败/取消时，依赖它的后续步骤保持未派出；当没有其他活动步骤时，方案标 `failed`（有失败步骤）或 `blocked`（仅被未完成依赖阻塞），错误回传总管，不伪装完成。
- 所有步骤成功完成后方案标 `completed`，Core 通知总管汇总。旧版没有 stepStatuses 的已批准方案按已完成迁移；旧流程不追溯重跑。

### 隔离工作区（assign --write）与 Diff 人审

- 任务级隔离工作区默认不创建；用户在 KittyBro 任务页点“工作区”可从当前 Git HEAD 创建 detached worktree（位于 `<dataDir>/worktrees/<taskId>`，保存 baseSha/baseBranch）。非 Git 工程会得到明确错误。
- 总管派发可写任务时在 `assign` 后加 `--write`（不允许用于独立验证岗位）；Core 自动确保该任务的 worktree 存在，在派工消息里写明**唯一允许改动目录**、基线提交与分支，并把 `writeEnabled/workspacePath` 写入 specialist 会话。未加 `--write` 的任务仍是只读契约。
- **边界诚实说明：** 外部复制桥成员仍由用户自己的进程运行，worktree 路径和禁写主工作区对它们属于行为契约，Core 尚未强制其文件工具权限。真正被 Core 强制的是 Claude「受管写入」适配器（见下一节）：它由 KittyBro 启动，关闭全部内置工具，只开放 MCP 文件工具，MCP 服务按真实路径拒绝 worktree 外访问。现阶段人类仍要审 diff、自己决定保留或丢弃，不自动合并、不提交主分支。

### Claude 受管写入适配器与真实权限沙箱（v0.3 第八段，已实现）

- Team 启动时会探测本机 Claude Code；可用时自动加入待命成员 `Claude 受管写入`（agentId=`claude-managed-write`，connectionMode=`external-cli`）。用户可在 Team 岗位卡把它换到某个岗位；总管用 `assign --write --role <ROLE_ID>` 派工时，Core 允许受管写入成员作为写任务目标（只读 assign/验证岗位不会选它），自动创建工作区/会话并发起受管进程。未加 `--write` 时不会派给该适配器。
- 进程启动方式：受管适配器以任务 worktree 为 cwd，使用 Claude Code `--print --output-format stream-json`；关键参数 `--tools ""`（关闭全部内置工具）、`--strict-mcp-config` + `--mcp-config ...`（只加载 KittyBro 工作区 MCP）、`--allowedTools mcp__kittybro_ws__list_files,mcp__kittybro_ws__read_file,mcp__kittybro_ws__write_file,mcp__kittybro_ws__replace_text`（仅四个工具）、`--disallowedTools Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,NotebookEdit,Task,Agent`、`--setting-sources user`、`--no-session-persistence`。
- 真实权限边界由 MCP 服务 `kittybro-agent.exe mcp-workspace --root <worktree>` 执行：只接受 worktree 内相对路径；拒绝空路径、绝对路径、盘符/根/前缀、`..` 等非 Normal 组件；对已存在目标或最近存在父目录做 `canonicalize` 后验证仍在根内，从而拦截符号链接逃逸；`write_file` 写入前再次校验父目录在根内，单次写入最大 1MB，读取最大 256KB，列目录上限 2000 项。只暴露 `list_files/read_file/write_file/replace_text`，无 Bash、网络或删除工具。
- 受管写完：进程成功结束后 Core 自动冻结 worktree 为新的提交，并走现有的总管回传/群聊/独立验证/返工闭环；受管进程不会自动验证自己，独立验证仍由用户任命的 verification 成员执行。
- 实机验证（本轮）：
  - Rust 单元测试 12 项通过；新增沙箱测试验证 `../outside.txt`、绝对路径、`src/../../escaped2.txt` 均被拒绝，外部文件未改变；合法相对路径可写入/读取/替换/列目录；MCP `tools/list` 只含四个文件工具，无 bash/shell。
  - 直接运行最终 release 的 `kittybro-agent.exe mcp-workspace --root ...`：initialize/tools/list 正常；在 worktree 写入 `inside.txt` 成功；`../escaped.txt` 与 `C:/Windows/Temp/kittybro-should-not-exist.txt` 均返回 `isError=true`，文件未创建。
  - 用本机真实 Claude Code 按同样参数做 Managed 调用冒烟：init 事件中的 `tools` 列表只有 `mcp__kittybro_ws__list_files/read_file/replace_text/write_file`，模型实际调用 `mcp__kittybro_ws__list_files` 并拿到 `inside.txt`，退出码 0。该冒烟不修改 KittyBro 任务数据。

### 受管写入真实端到端验收（2026-12-25，通过）

- 在最终 release 中把 Team 的固件岗位临时换成 `Claude 受管写入`，总管 `assign --write` 派发“只通过 MCP write_file 创建 KITTYBRO_MANAGED_E2E.md”：
  - 实际日志：`受管写入适配器启动：仅 KittyBro MCP 文件工具` → `Claude Code 已初始化` → `调用工具：mcp__kittybro_ws__write_file` → `调用工具：mcp__kittybro_ws__read_file` → 会话 completed；
  - Core 自动冻结 commit `af1e6c8fe4bae0b7f91eb843a98eff4dd6d7f79f`；主工程 `F:\Project\robomaster\RM-JIT-RC` 无 `KITTYBRO_MANAGED_E2E.md`，HEAD 仍 `016184a22f76…`；
  - 独立验证工程师“阿验”执行 `rm-electrical-basic`，证据 `evidence-1a2ad322a49-7`：PASS / exit=0 / 绑定上述 commit / stdout 含兵种守卫 PASS、文档链接 PASS；
  - 验证员提交 Verdict `verdict-1a2ad32584b-a`：PASS，引用该证据；
  - 用户人审 `accepted`，随后发布本地审阅分支 `kittybro/managed-e2e-smoke`，`git rev-parse refs/heads/kittybro/managed-e2e-smoke` 精确指向 `af1e6c8f…`，主仓库 HEAD 仍 heavy `016184a2…`；
  - 验收后丢弃任务 worktree，恢复固件岗位为原外部成员“小林师傅”。验收摘要见 `artifacts/managed-write-e2e-acceptance.json`。

### 方案取消、返工预算与人工升级、证据导出

- `cancel_plan(planId, reason)` / 方案卡“取消方案（停止后续派工）”：允许取消 `pending_approval`（等价拒绝并停止）、`running`、`dispatching`、`approved` 的方案；未派步骤标 `cancelled`，已派出/运行中的步骤保持真实状态，不伪造取消；之后即使运行中步骤完成，`advance_plans_for_session` 与派工循环都会跳过非运行方案，不再派后续步骤；Core 给总管写入取消通知。
- 返工预算：Task 默认 `maxRework=2`（旧数据读取默认 2），`rework_count` 达到预算后 `request_rework` 返回明确错误、设置 `retryExhausted=true`，在任务群聊产生 `team.escalation` 结构化升级事件（前端显示需要用户决定卡），不再回派返工。返工成功后 `retryExhausted` 清除。用户可在群聊决定新建任务/调整范围/接受现状。
- 待决问题卡：`team.question` 与 `team.escalation` 在消息流中渲染为独立高亮卡片，显示来源员工/岗位、问题原文、总管给用户的说明与待决定状态，并提示直接在群聊回复；总管随后用 `answer` 把决定送回员工。此前仅为普通系统行。
- 证据导出：`export_evidence(taskId)` / 工作区“导出证据包”把 `<data>/evidence/<taskId>` 下的证据 JSON 与冻结补丁复制到 `<data>/exports/<taskId>-<timestamp>/`，并附带 `verdicts.json`（该任务 Verdict 历史）、`task.json`（任务快照，不含凭证）与 `manifest.json`（bundleVersion/taskId/title/exportedAt/frozenCommit/frozenSha/reviewStatus/reviewBranch/files）；返回导出路径与文件清单。
- 真实导出验收：运行 `rm-fwk-tests` 后调用 `export_evidence` 得到 `exports/task-1a2ad3a5ee0-1-1798202693327`，内含 `evidence-…json`、`verdicts.json`、`task.json`、`manifest.json`；随后丢弃 worktree。

### 新增适配器真实运行记录（部分）

- `rm-fwk-tests` 已在最终 release、真实 RM-JIT-RC 隔离冻结 worktree（commit `016184a2…`）上运行：`evidence-1a2ad3b5c39-a`，exitCode=1、verdict=fail、timedOut=false、durationMs=1547。原始输出显示兵种守卫 PASS、文档链接 PASS；`run_fwk_tests.ps1` 的 `nm` 检查因干净 worktree 没有预编译 `build/basic_framework.elf` 而失败。证据如实记录 FAIL，没有伪装 PASS；说明该适配器运行前需要准备对应构建产物或先运行构建适配器。`rm-heavy-host` 与 `rm-profile-host` 尚未做真实运行归档。
- `rm-heavy-host` 已在最终 release、真实 RM-JIT-RC 隔离冻结 worktree（commit `016184a2…`）上运行：`evidence-1a2ad3f7b65-4`，exitCode=0、verdict=pass、timedOut=false、durationMs=5063；stdout 包含 `heavy chassis power (50W): all cases passed`、`heavy n20 gate: all cases passed`、`heavy_link tests passed`、`RESULT: PASS - heavy 2027 host simulation (50W power + N20 gate + board link)`。该轮证据包已导出到 `exports/task-1a2ad3a5ee0-1-1798202966770/`。
- `rm-profile-host` 也已在真实 RM-JIT-RC 隔离冻结 worktree 上运行：`evidence-1a2ad410e1d-4`，exitCode=0、verdict=pass、timedOut=false、durationMs=9133；stdout 含 `sentry autoaim tests passed`、多组 SI/DBUS/导航测试 PASS、`feedback-only` 与 `drive-enabled` 的 C/Python NV 字节一致性通过。此轮导出目录 `exports/task-1a2ad3a5ee0-1-1798203068975/` 内含 `rm-fwk-tests`（FAIL，缺预编译产物）、`rm-heavy-host`（PASS）、`rm-profile-host`（PASS）三份证据、Verdict/task/manifest。

### MCP 路径沙箱进一步加固

- `safe_path` 现在除相对路径、`..`、绝对路径与 canonicalize 根校验外，还拒绝：路径中任何 `.git` 组件（含大小写变体、`src/.git/HEAD`），防止受管写工具篡改 Git 元数据/hooks；Windows 保留设备名（`CON/PRN/AUX/NUL/COM1..COM9/LPT1..LPT9` 及带扩展名形式）；尾随点/尾随空格；包含 `:` 的别名/备用数据流写法。所有拒绝都发生在任何文件系统操作之前；自动测试覆盖 `.git/config`、`.GIT/hooks/pre-commit`、`src/.git/HEAD`、`CON`、`aux.txt`、`COM1.log`、`trailing.`、`trailing `、`file.txt:stream`，全部返回“拒绝”。

### 方案步骤动态改派（不依赖实机）

- Core 新增 `reassign_plan_step(planId, stepIndex, roleId)` 与 `manager_reassign_step`（总管权限 + 群聊归属校验）。仅允许改派尚未派出的步骤：
  - `pending_approval` 方案可改派任意步骤；
  - `running / dispatching` 方案仅可改派 `stepStatuses[i] == "pending"` 的步骤；
  - 已 `dispatched / completed / failed / cancelled` 的步骤拒绝改派，并提示取消整份方案后新建；
  - 目标岗位必须存在且不能是 `chief_of_staff`。
- 改派会更新 `plans.json` 中该步骤 `roleId`，下次依赖满足时 `manager_assign` 自动使用新岗位；发 `team.plan.updated` 并通知总管收件箱。
- CLI：`kittybro-agent reassign --data DIR --worker MANAGER --token TOKEN --session GROUP_SESSION --plan PLAN_ID --step INDEX_0_BASED --role ROLE_ID`；Tauri command `reassign_plan_step`；方案卡在待批准/执行中方案的可改派步骤上显示岗位下拉选择。
- 自动测试在 DAG 测试中验证：待批准步骤改派成功、运行中 pending 步骤改派成功、已 dispatched 步骤改派被拒。

### Skills A/B 评测脚本（离线可验证，live 需模型调用）

- `scripts/eval-team-skills.mjs`：20 个协议任务 × 3 种模式（`none` 无技能、`compact` 精简协议、`full` 加载 `skills/` 四个完整 SKILL.md），每个任务按 3 条协议信号评分，结果写入 `artifacts/skills-ab-report.json`。
- 默认 dry-run 零成本验证矩阵与技能文件读取；已运行得到 20 任务 × 3 模式 = 60 行报告（`mode: dry-run`，不声称 A/B 效果）。
- `node scripts/eval-team-skills.mjs --live [--limit N] [--report PATH]` 会逐任务调用本机 `claude -p`（空工具白名单，仅评协议输出），计算各模式 signalRate 与 taskErrors；这是协议信号评分，不是硬件正确率或任务完成率。live 尚未运行，不宣称技能提升百分比。

### 嵌入式核心恢复：前版静态内核 sidecar 接入当前 Core

为恢复嵌入式专精且不破坏当前 Task/群聊/独立验证/证据链，新增 `embedded/` 本机 sidecar（纯 Node，只读静态分析，不含前版 IPC、探针/串口/烧录/进程工具）：

- `embedded/legacy/` 迁入前版 MIT 模块：`chips.cjs`（111 个 MCU 系列/条目的芯片资料与调试线索）、`svd.cjs`（CMSIS-SVD/CMSIS 头寄存器解析）、`elf.cjs`（ELF32 符号/段/entry）、`fault.cjs`（Cortex-M CFSR/HFSR/DFSR/SHCSR 解码）、`calc.cjs`（UART BRR、CAN 位定时、定时器 PSC/ARR）、`staticcheck.cjs`（9 条确定性 C/C++ 静态规则）、`boardconfig.cjs`（CubeMX `.ioc`/DTS/SysConfig 解析）、`numexpr.cjs`；来源与范围见 `embedded/legacy/ATTRIBUTION.md`。
- sidecar 协议：`node embedded/kittybro-embedded.cjs <command> --json '<args>'` 或 `--stdin`；命令：`status/project-context/chips-lookup/fault-decode/calc/ioc-parse/staticcheck/elf-inspect/svd-lookup`。Rust `embedded_tool` 只允许这 9 个命令，通过 stdin/stdout JSON 调用，stderr 不泄露给协议。
- Core 集成：
  - `Core::embedded_context_brief(project_root)` 调用 `project-context` 并按工程缓存；包含 `.ioc` MCU/封装/家族/引脚数/IP 数、芯片库匹配、最多 3 个 ELF 的 machine/bits/entry/section/symbol 摘要、C/C++ 静态扫描源文件数/发现总数/前几条发现。该上下文自动追加到群聊总管 brief、岗位专属会话派工 prompt 与用户补充消息中。
  - 新验证适配器 `embedded-static`：`verify::run` 在冻结 worktree 上调 sidecar `staticcheck`，证据 stdout 保存完整 JSON 与策略摘要；若发现任一 `high` 严重度规则（如 ISR 中 `printf`/`HAL_Delay`/`malloc`）则 Verdict 强制 fail，否则 pass；`exitCode` 保留 sidecar 进程真实退出码并注明策略判定。它复用现有 evidence JSON、冻结提交绑定、独立验证员身份与 Verdict 门。
  - Tauri commands：`embedded_status`、`embedded_tool(command,args)`、`embedded_project_context(project_root)`；工作区顶部新增“嵌入式工具”面板，提供静态体检当前工程、MCU 芯片查询、HardFault 解码、外设计算、ELF 解析、SVD 查询、`.ioc` 解析的模板化调用与结果 JSON 展示。
- 自动测试（14 项通过）：Rust `embedded::tests` 验证 sidecar 静态命令可用、芯片条目 ≥100、UART 计算正确、HardFault 解码非空、非法命令被拒绝；验证 `context_brief` 在真实 RM-JIT-RC 上包含 `STM32F407IGHx` 与 C/C++ 静态大纲；用含 `TIM2_IRQHandler` 的夹具文件验证 `embedded-static` 对 `isr-print`/`isr-block` 高严重度发现返回 FAIL（sidecar exit=0 但策略 fail），干净 C 文件 PASS，并保存真实证据文件。
- 边界：当前恢复的是“静态/主机侧嵌入式核心”；前版真实探针、串口、RTT、烧录、固件引擎、仪器/测试计划、原生 ea-engine 代码地图和原理图工具尚未接入当前 Core；这些需要后续单独移植/做成独立受管模块，不在本轮冒充已完成。

### 对话内嵌入式工具面板（AI 与用户共用，不经过模型）

- Core 新增 `post_tool_panel(session_id, tool, params)`：在指定会话日志写入 `tool.panel` 事件，数据包含 `panelId/tool/params/projectRoot`；支持 `serial | rtt | build | flash | embedded`。工具面板是会话日志的一部分，重启后仍能按事件重放。
- 人类入口：聊天输入框直接输入斜杠命令，立即在对话流打开卡片，不发给总管/模型、不要求会话空闲：`/serial` 或 `/串口`（串口终端）、`/rtt`、`/build` 或 `/编译`（可跟命令：`/build cmake --build build`）、`/flash` 或 `/烧录`（可跟命令，执行前需手动点确认按钮）。静态工具不再有弹窗入口，使用 AI CLI `embedded-tool` / Tauri `embedded_tool`。
- AI 入口：`kittybro-agent panel --data DIR --worker ID --token TOKEN --session SESSION --tool serial|rtt|build|flash [--params JSON]`；CLI 写 outbox `ui.tool.panel`，watcher 调 Core `post_tool_panel`，在 AI 当前会话中打开同一张交互卡。AI 可以预填 `--params '{"command":"..."}'`，但 build/flash 命令不会自动执行，只有人类在卡片上点击按钮才运行。
- 对话内卡片：
  - `InlineSerialPanel`：真实串口后端。列出本机端口，选择端口/波特率打开，持续轮询接收数据显示在卡片日志区；支持文本发送（CRLF 可开关）与 HEX 发送，关闭/离开组件释放串口。后端为每面板独立 Node 交互 sidecar，Rust `EmbeddedRuntime` 管理 stdin/stdout JSON 会话；使用迁入的 serialport 12.0.0 N-API 预编译绑定，不经过模型。测试验证 `serial-list` 在本机返回数组。
  - `InlineCommandPanel`（build/flash）：在工程根目录运行用户输入的命令（Windows `cmd /C`），输出 stdout/stderr/exitCode/durationMs 直接显示在对话卡片；flash 用危险样式并需点击“确认执行烧录命令”。Tauri `run_project_command`；不自动把输出发给模型。
  - `InlineRttPanel`：对话内 RTT 面板壳已打开，但探针/RTT 后端尚未从前版迁入，界面明确标注“后端待接入”，不伪造日志。
- Rust/Tauri：`open_tool_panel`、`panel_tool`（仅 serial-list/serial-open/serial-state/serial-write/serial-close）、`panel_close`、`run_project_command`；最终 release 打包 `release/embedded/`（含 `vendor/node_modules` 串口运行库）。
- 自动测试 14 项全部通过（embedded 测试新增持久化交互 sidecar `serial-list` 调用的真实返回验证）；前端 typecheck/build 通过。

### 串口持续采集与 AI 被动读取

- `panel_tool(serial-open)` 时 Rust `EmbeddedRuntime` 自动注入 `captureDir=<dataDir>/captures/<panelKey>`；Node sidecar 在打开串口后持续写：
  - `serial.log`：可读文本流，真实时间顺序追加；
  - `serial.ndjson`：结构化 `{ts, bytes, text}` 分块；
  - `meta.json`：`status=capturing|closed`、端口、波特率、dataBits/stopBits/parity、起止时间、累计字节数、文件路径。
- 串口采集生命周期归 Tauri 运行时管理，不归 React 面板：切换会话、滚动对话流、卸载/重挂卡片都不会关闭串口或停止采集；重挂同一面板会自动 `serial-state` reattach 显示。只有用户显式点“关闭串口”才关闭端口并终止该 sidecar，关闭前 flush 完日志与元数据。
- AI 无需调用串口/RTT 控制工具，也不轮询界面；需要时只读尾部：`kittybro-agent capture --data DIR [--panel PANEL_KEY] [--tail 80]`，返回 `{captureRoot, captures:[{name,status,port,baudRate,bytes,updatedAt,logPath,ndjsonPath,tail}]}`；也可直接读 `captures/<panel>/serial.log`。该命令只读磁盘文件，不打开硬件、不写寄存器和串口。
- 自动测试 15 项全部通过（新增 `passive_capture_reader_returns_live_log_tail_without_touching_serial_port`，验证只读尾部、状态过滤，不触碰真实串口）；前端 typecheck/build 通过。
- 边界：RTT 真实采集仍未迁移（RTT 卡片是待接入占位）；本轮实现的是串口采集落盘的运行时模式，RTT 接入时沿用同一 `captures/<panel>/` 生命周期与只读读取入口，不将未实现的 RTT 标成可用。

### 前版工具兼容注册表（第一批：17 个静态工具）

- 迁入前版 `tools-embedded.cjs`、`tools-deep.cjs`、`project.cjs` 及其纯依赖，新增 `embedded/legacy/registry.cjs`；使用真实 legacy project store 扫描工程，硬件/构建相关缺少后端的工具以明确 stub 标注不可用，不伪造结果。
- `legacy-tools-list` 返回 17 项：
  - 可用 15 项：`project_overview`、`chip_info`、`register_lookup`、`analyze_memory`、`symbol_lookup`、`diagnose_fault`、`static_check`、`config_audit`、`peripheral_calc`、`vector_table`、`linker_audit`、`stack_usage`、`board_config`、`struct_layout`、`backtrace_decode`；
  - 暂不可用 2 项：`diagnose_build`（旧构建运行器未接入，用对话内 `/build`）、`register_read`（探针在线读取未接入）。
- `legacy-tool-call {root, name, args}` 调用前版真实 handler；实测 RM-JIT-RC：`project_overview` 识别 CMake / STM32F407IGH6、`chip_info` 返回 STM32F407 / Cortex-M4F / 168MHz、`static_check` 扫描 210 文件并返回发现、`linker_audit` 识别 RAM 192KB / CCMRAM 64KB / FLASH；上下文 brief 自动附带可用旧工具清单。
- 入口：Tauri `embedded_tool(command=legacy-tools-list|legacy-tool-call, ...)`；工具箱下拉新增两项；AI CLI `kittybro-agent embedded-tool --data ... --worker ... --token ... --command legacy-tool-call --project ROOT --args '{"name":"chip_info","args":{"mcu":"STM32F407IGH6"}}'`（`legacy-tools-list` 只需 `--project ROOT`）。鉴权复用已接入 worker token。
- 自动测试 14 项通过（embedded 测试新增 registry 数量 ≥17、chip_info 调用、diagnose_build 明确拒绝断言）。
- 仍待适配的前版工具类别：其余 `tools.cjs` 基础文件/搜索/网页/记忆/plan、`tools-toolchain`、`tools-coding`、`tools-build`、`tools-firmware`、`tools-debug*/instruments/testplan`、`tools-bench/docs/git/knowledge/prepared/semantic/meta`，以及 `vendor/dsh-firmware` 的 STM32/ESP32 全套工具。下一步按依赖分批接入，不把缺失后端标成已完成。

### 前版工具兼容注册表扩展（第三轮：34 项，28 可用、6 阻塞）

- 新增迁入 `tools-toolchain.cjs`、`tools-firmware.cjs`、`tools-build.cjs`、`probe.cjs`、`ioc.cjs`、`schematic.cjs`、`facts.cjs`；registry 现在聚合 embedded(11)+deep(6)+toolchain(5)+firmware(6)+build(3) = 31 项。
- 新增可用：`toolchain_doctor`（真实探测 43 项工具链，本机 13 可用）、`probe_list`（真实 serialport 枚举，本机 COM9/COM10；OpenOCD 可用、当前未检测到探针）、`target_info`/`target_memory`（OpenOCD 只读连接/内存读取，无探针时返回真实错误）、`firmware_doctor`（RM-JIT-C 工程真实 7 项检查通过，发现 `build_heavy_c/basic_framework.elf`）、`ioc_inspect`、`ioc_plan`（只读变更计划不落盘）、`schematic_review`、`build_plan`、`facts_read`。
- 明确阻塞（不可冒充成功）：`diagnose_build`（旧构建运行器）、`register_read`（在线探针）、`flash_firmware`（旧烧录运行器/需人工确认）、`ioc_apply`/`ioc_restore`（写入 .ioc，须先接受管 worktree 与备份）、`facts_write`（写工程缓存）。
- Core `embedded_context_brief` 自动追加：旧工具可用/阻塞清单、工具链体检（可用数/总数/关键工具名/建议缺口）、固件体检（status/pass/warn/fail/产物）、构建计划（config/command）。这些均进入总管与岗位派工 brief，不需要 AI 手动调用即可获知。
- 调研结论与后续优先级见 `docs/EMBEDDED_CAPABILITY_RESEARCH.md`：前版 `tools*.cjs` 约 104 个工具；最大缺口依次是 RTT/探针在线会话、semantic/code_map、仪器/测试计划、写入型固件引擎。自动测试 15 项通过。
- 新增 `semantic_query`、`impact_analysis`、`active_implementation`（前版 semindex/clangd 优先，缺 clangd/compile_commands 时明确 confidence=low 正则降级；索引元数据缓存移到用户数据目录，不污染工程源码树）。

### 高频嵌入式体验强化（第三轮）

- **编译失败首选**：`kittybro-agent embedded-tool ... --command build-diagnose --project ROOT`（默认自动用 `build_plan` 推断命令；可 `--args '{"command":"gcc -c src/main.c","timeoutMs":120000,"maxErrors":8}'`）。返回 `buildPassed/exitCode/timedOut/durationMs/summary/errors(含 category/file/line/hint)/outputTail/next`，最多 20 条错误、默认 8 条，超时 5s~300s 并杀进程树。支持 GCC/Clang/Keil/CMake/ld/ESP-IDF 常见日志格式。
- 人类在 `/build` 面板运行命令失败时，同一张卡片自动用 `parse-build-log` 显示结构化诊断（不重复执行构建、不发给模型）。
- **工具发现默认精简**：`legacy-tools-list` 返回 name/summary/args/required/available；需要完整 schema 才传 `full:true`。Core brief 只列高频精选工具和阻塞项，提示按问题选 1~2 个工具，避免上下文膨胀。
- 自动测试 16 项通过（新增普通 GCC 工程故障/成功夹具、精简/完整 schema 断言）。
- **软件性能优化**：Core 首次注入的嵌入式 brief 只同步做 `project-context`（约 0.5s），工具链/固件/构建计划摘要在后台预热后自动升级缓存；缓存 180s TTL，过期先返回旧值并后台刷新；同一工程刷新去重。`context_brief` 完整版三路诊断并发。`toolchain_doctor` 10 分钟磁盘缓存（`refresh:true` 强制重探测）。`build-diagnose` 输出新增 `firstCause`/`clusters`，多错误先看根因聚类。
- **软件极限优化二**：`legacy-tools-list` 只用静态工厂元数据、不打开工程，实测 1531ms → ~110ms；前版项目工具链探测缓存 60s；Tauri 的纯静态/只读命令走常驻 warm sidecar，registry 60s 复用；`EmbeddedRuntime` 每会话独立锁，长时间静态探测不阻塞串口轮询；语义工具接入并走本地/低置信度降级。

### 项目长期记忆与工程吧（AI 使用方式）

- 工作记忆 blocks 自动注入：`user_profile`（全局 1600 字符）、`project_core`（当前工程 4000 字符）、`role:<roleId>`（岗位 1600 字符）。每会话/任务派工冻结快照；写入即落盘但当前快照不变；超限返回 `memory_full`，不静默截断。
- 需要回忆工程经验时只用少量工具：
  - `kittybro-agent memory --data DIR --action search --project ROOT --query 关键词 --limit 6`（默认只返回 verified + 当前有效；`--include-drafts` 才把草稿当线索；`--temporal history` 查历史；复杂参数用 `--args-file JSON` 或 `--args-stdin`）
  - `memory get/history/list_facts` 查看单条证据和历史替代链。
- 只有 `propose` 可写：必须带 `evidence_refs`，强制 project scope + `draft`；不能 verify、不能 reply/accept/promote（这些只能在工程吧由人完成）。AI 提议不得冒充已验证结论。
- 事实检索默认包含当前工程 + 团队公共技术吧；用户偏好在工作记忆里。团队公共知识来自人工 `promote_thread` 审核后的概念化正文与已验证事实，不会自动从工程泄露。
- 自动沉淀：用户人审 accepted 且 PASS 的任务由 Core 生成 draft 帖 + draft 事实（证据含 task/commit/verdict）；需要人工在工程吧补充后验证。
- 详细数据模型、Tauri/CLI 接口和未实现边界见 `docs/MEMORY_SYSTEM.md`。
- **session_search**：`kittybro-agent memory --data DIR --action session_search --query "HardFault" [--session-id ...] [--limit 8]` 只读；从 `<data>/logs/*.jsonl` 增量索引到 FTS5，返回真实消息片段（sessionId/seq/tsMs/kind/role/text/snippet），不做 LLM 摘要。`--args-file`/`--args-stdin` 可替代 `--args` 避免 PowerShell 引号问题。
- 写入安全扫描与 stale：任何记忆写入命中提示注入/凭据/token/私钥/远程脚本/不可见 Unicode 会被 `memory_security_blocked` 拒绝；verified 事实的文件证据变化或 commit 不存在时由 `stale_check` 标 stale 并退出默认检索，人工重新 verify 后恢复。
- 人工显式自动沉淀：`auto_draft_event`（仅 Tauri 人操作）支持 `build_diagnose`（必须 `build_passed:true`）、`capture`、`verdict`、`manual_evidence`，需 `source_ref`、title、claim、至少一条 evidence_refs；按来源去重；结果只进 draft。构建面板先失败后 exit 0、串口采集面板有日志时提供一键“沉淀为工程吧草稿”。
- 文档/图片：Markdown 消息/帖子/文件预览由安全 React 渲染组件处理（HTML 不执行；链接白名单；代码块可复制；本地图片走 Tauri `read_project_image`，仅工程内 PNG/JPEG/GIF/WebP/BMP ≤6MB）；会话和工具卡动画遵守 reduced-motion。
- **写工作记忆 blocks**：AI 用 `kittybro-agent memory --data DIR --action propose_block --project ROOT --worker ID --token TOKEN --label project_core --content-file core.md --reason "..." --evidence "session::S" [--evidence "file::path"]`（或 `propose_block` + `--args-file`）。AI 只能写 pending 提议，不可直接改 blocks；必须给 reason 与证据；超限 memory_full；人类在工程吧侧栏采纳/拒绝；`accept_block_proposal`/`reject_block_proposal` CLI 不允许调用。`user_profile` 也可提议（scope user）。
- ESP-IDF 工作区：若根目录下有多个独立子工程（各自 CMakeLists.txt+sdkconfig），KittyBro 识别为 `ESP-IDF 工作区（多工程）`，子工程列为 profiles；构建用 `idf.py -C "<子工程>" build`，先初始化 ESP-IDF 环境；sidecar 从子工程 sdkconfig 推断目标（如 ESP32-S3）。

### 验证失败自动回派（自动 rework）

- 验证员通过 `kittybro-agent verdict --outcome fail|inconclusive` 提交后，watcher 在 Verdict 被 Core 接受后会调用 `auto_rework_after_verdict`：在任务尚未人审接受、返工预算未耗尽且没有运行中的写 specialist 会话时，Core 自动向原实现成员派发返工任务（标题“自动返工 · …”，依据该 Verdict），并通知验证员与群聊。实现者完成后仍自动冻结并自动派发独立重新验证。
- 若已有写 specialist 处于 running，`request_rework` 拒绝重复派工（避免两个实现者同时改同一 worktree）；若返工次数已达 `maxRework`，自动回派转为 `team.escalation` 等待用户决定，并写总管收件箱；这两种情况不再派新返工会话。测试在返工闭环测试中直接验证 `auto_rework_after_verdict` 的自动派发、预算耗尽与旧 Verdict 失效。
- 用户在“工作区”模态框可查看 changed files 与相对 HEAD 的文本 diff（未跟踪新文件列在 changed files；大 diff 240KB 截断），可“丢弃工作区”（git worktree remove --force，未提交改动一起丢弃，二次确认）。保留工作区不会自动改变主工程。
- 真实 RM-JIT-RC 验收：从 heavy/HEAD 创建 worktree → 在 worktree 写入未跟踪 smoke 文件（主工程没有该文件）→ 刷新/丢弃 → worktree 目录移除、git worktree list 不再含它、主工程原未跟踪目录与 HEAD 016184a22f76 保持不变。隔离 fixture 测试覆盖 modified + untracked diff、主工作区零改动、HEAD 不动、discard 清理。

### 产物冻结与独立验证证据（已实现）

1. 写任务（`assign --write`）的专属会话由员工 `done --outcome succeeded` 后，Core 自动冻结该任务 worktree：
   - 在 detached worktree 上 `git add -A` 并提交 `KittyBro freeze: <taskId>`（不移动主分支、不改主工作区）；
   - 将 `<baseSha>..<frozenCommit>` 的二进制补丁保存到 `<dataDir>/evidence/<taskId>/freeze-<commit>.patch`，记录 `frozenCommit/frozenPatch/frozenSha/frozenAt`；无改动时冻结提交等于基线、补丁为空。
   - 冻结失败会在员工专属会话报错并通知总管，不把该任务当作已有冻结产物。
2. 独立验证工程师由总管用 `assign --role verification` 派出，在自己的 specialist 会话里调用固定适配器（仅验证岗位可调用）：

   ```powershell
   kittybro-agent.exe verify --data DATA --worker VERIFIER --token TOKEN --session VERIFIER_SPECIALIST_SESSION --adapter rm-electrical-basic
   # 可选适配器：
   # rm-electrical-basic = python .agents/skills/rm-electrical-dev/scripts/verify.py  （兵种守卫 + 文档链接，默认不编译/不烧录）
   # rm-profile-host     = powershell -NoProfile -ExecutionPolicy Bypass -File tests/run_profile_tests.ps1 （已有 Profile 主机测试）
   # rm-fwk-tests        = python .agents/skills/rm-electrical-dev/scripts/verify.py --tests （基础检查 + run_fwk_tests.ps1）
   # rm-heavy-host       = powershell -NoProfile -ExecutionPolicy Bypass -File tests/run_heavy_tests.ps1 （Heavy 主机测试）
   ```

3. Core 校验：调用者是用户任命的 `verification` 岗位成员；会话属于该成员的 specialist 会话；任务已有 `frozenCommit`；工作区当前 HEAD 必须等于冻结提交，否则拒绝并要求重新冻结，避免验证对象漂移。
4. 验证在冻结 worktree 中实际执行，保存证据 JSON：adapter、完整 command、cwd、commitSha/baseSha、exitCode、timedOut、durationMs、stdout/stderr（200KB/100KB 截断标记）、verdict（pass/fail/timeout）、evidencePath。Core 把结果写入验证员专属会话 `verification.result`、任务群聊 `[结果]` 汇报，并把摘要分别送入验证员与总管收件箱；PASS 只覆盖该适配器检查范围，不代表硬件或其他验收项通过。
5. 真实验收：固件写任务在隔离 worktree 创建 `KITTYBRO_WRITE_SMOKE.md` → done succeeded 自动冻结为 detached commit `31b1d8153690`，生成 286 字节 patch；独立验证工程师 `验证工程师·阿验` 运行 `rm-electrical-basic`，证据 JSON verdict=pass、exit=0、durationMs=837、UTF-8 stdout 包含“兵种守卫 PASS、文档链接 PASS、RESULT: ALL PASS”；随后丢弃工作区，主工程没有 smoke 文件、HEAD 仍为 016184a22f76。两次验证证据文件保留在数据目录 evidence/task-…-7/。

### 独立 Verdict 与用户人审门（已实现）

- 验证工程师运行适配器并拿到证据 ID 后，在自己的 specialist 会话提交结构化 Verdict：

  ```powershell
  kittybro-agent.exe verdict --data DATA --worker VERIFIER --token TOKEN --session VERIFIER_SPECIALIST_SESSION --outcome pass --summary "兵种守卫与文档链接在当前冻结提交上均通过；仅覆盖该适配器范围。" --evidence evidence-1a2acf59d58-1
  # --outcome 可选 pass | fail | inconclusive
  # 多条证据用逗号分隔：--evidence id1,id2；未解决项用 | 分隔：--unresolved "项A|项B"
  ```

- Core 校验：调用者为 `verification` 岗位；使用自己的 specialist 会话；任务已有 frozenCommit；每个证据 ID 存在、属于该任务且 commitSha 等于当前冻结提交。`pass` 必须至少引用一条证据、所有证据 verdict=pass/exitCode=0/未超时、unresolved 为空；`fail`/`inconclusive` 可引用证据或不引用。Verdict 持久化到 `verdicts.json`，写入验证员专属会话、任务群聊 `[独立 Verdict]` 与总管收件箱。
- 用户人审：工作区模态框显示当前冻结提交的最新 Verdict，可填写人审备注并“退回修改”或“人审接受冻结产物”。Core 要求接受前存在针对当前 frozenCommit 的 PASS Verdict；若 worktree 仍在且 HEAD 已偏离冻结提交，会要求重新冻结并验证；工作区已丢弃时只按冻结 commit/证据与补丁记录审查。接受/退回写入 Task `review_status/review_note/reviewed_at`，只记录决定，不自动合并主分支、不自动提交主分支。
- 重新冻结会自动清空旧的人审状态；旧 commit 的 Verdict 仍保留在 verdicts.json 历史中，但最新 Verdict/人审门只匹配当前冻结提交。实现者与总管均无提交 Verdict 的权限，Core 防止自签。

### 验证未通过后的结构化返工（rework）

当验证工程师提交 `fail` / `inconclusive` 且用户尚未人审接受时，总管可在任务群聊会话发起返工：

```powershell
kittybro-agent.exe rework --data DATA --worker MANAGER --token TOKEN --session GROUP_SESSION_ID --verdict VERDICT_ID --notes "请补齐边界说明，并保持改动最小；补充对应证据。"
```

- Core 校验：调用者是总管；使用任务群聊会话；存在对应当前任务、当前 `frozenCommit` 的 `fail` / `inconclusive` Verdict；任务未被人审接受；任务有原写任务实现会话。
- Core 自动查找最近一个写任务实现会话（`writeEnabled=true` 的 specialist），向**原实现成员**派发新的 `write` 任务（同一 worktree、原岗位）；返工派工消息包含 Verdict ID、结果、摘要、未解决项、证据 ID 与总管返工重点。任务 `rework_count` 加一，`last_rework_verdict_id` 记录依据；人审状态被清空。
- 返工期间，若仍有写任务 specialist 处于 `running`，用户人审“接受”会被 Core 阻止；返工完成后自动冻结产生新的 `frozenCommit`，旧 Verdict 仍作为历史保留但不再匹配当前提交，必须由独立验证工程师重新运行适配器、重新提交新 Verdict，不能沿用旧的 PASS/FAIL。
- 已被用户人审接受的产物不自动回派返工；继续修改需要新建任务主题或后续显式重开机制。`PASS` Verdict 不可作为返工依据。

### 人审接受后的受控审阅分支（publish_review_branch）

- 工作区模态框在 `review_status=accepted` 时出现“发布本地审阅分支”，默认名 `kittybro/<taskId 后缀>`；Core 要求：
  - 任务已被人审接受；
  - 当前冻结提交存在有效 PASS Verdict；
  - 分支名必须以 `kittybro/` 开头，且通过 `git check-ref-format --branch`；
  - 若同名分支已存在且指向同一冻结提交则幂等成功；指向其他提交则拒绝，不覆盖已有分支。
- 发布只是主仓库执行 `git branch <name> <frozenCommit>`：主机当前分支/HEAD 不切换，主工作区文件不改，不合并、不推送、不创建远端 PR。Task 记录 `reviewBranch/reviewBranchCreatedAt`；冻结补丁与证据仍保留在 evidence 目录。
- Core 测试验证：未人审接受时发布被拒；接受后 `refs/heads/kittybro/test-review` 指向冻结提交；主仓库 HEAD 仍为原分支、README 未改；非 `kittybro/` 分支名被拒。

### 返工后的自动独立重新验证（已实现）

- `request_rework` 设置 Task `awaitingReverify=true`；实现者完成后 `freeze_task_worktree` 产生新的冻结提交，随后 Core 自动用任务当前总管会话向 `verification` 岗位派发只读的“重新验证 · 返工 #N”任务（不使用 `--write`），任务目标写明新 frozenCommit、返工次数与依据 Verdict，并要求重新运行适配器、保存绑定新提交的新证据、提交新 Verdict；旧 Verdict/旧证据不算新轮次。
- 派发成功：Task 清除 `awaitingReverify`，记录 `lastAutoReverifySessionId`，任务群聊/总管会话产生 `team.reverify` 事件；验证员的收件箱收到新派工。测试验证新会话为 verification specialist、非可写、标题为“重新验证 · 返工 #1”。
- 自动派发失败（例如验证岗位没有在岗成员）：Core 不悄悄假装已重验；清除等待标记，在总管会话发 `agent.error` 并写入总管收件箱，要求总管手动 `assign verification`。自动重新验证不会用于已人审接受产物；首次实现后的验证仍由总管按需求派发。

### 证据索引（list_evidence）

- Core 新增 `list_verification_evidence(task_id)`，读取 `<dataDir>/evidence/<taskId>/evidence-*.json`，返回按时间倒序的证据摘要：id、taskId、sessionId、sessionTitle、memberId、memberName（从 Team 成员映射）、adapterId、adapterTitle、commitSha、verdict、exitCode、timedOut、durationMs、evidencePath、createdAt。冻结补丁文件（freeze-*.patch）不混入证据列表。
- Tauri command `list_evidence(taskId)` 与工作区模态框的 EVIDENCE INDEX 面板展示所有历史轮次证据（含成员、会话、提交、耗时、退出码、证据 ID）；可点击“刷新证据”。验证员与总管仍从自己的会话/收件箱获取新证据通知；证据 ID 可交给 `verdict --evidence` 使用。测试在 Verdict 测试中写入夹具证据并断言索引能发现且正确映射成员与会话。

### 已安装团队 Skills（需求复述/澄清、派工契约、证据核验、完成回传）

- 源码目录 `skills/` 下四个 Agent Skills 兼容技能：`kittybro-task-clarify`（复述需求/最小澄清）、`kittybro-delegation-contract`（总管派工契约）、`kittybro-evidence-verify`（CoVe 风格核验防幻觉）、`kittybro-completion-report`（完成回传与汇总）。
- KittyBro 启动时自动安装到 `<data_dir>/skills/team-kittybro/<name>/SKILL.md`，并在任务群聊用户消息中注入总管 brief，在派工消息中注入专业成员 brief；能读文件的 Agent 请按需读取绝对路径 SKILL.md，不能读文件的 Agent 遵守注入的最小协议。
- 员工向总管复述后如需提问或报告阻塞：

  ```powershell
  kittybro-agent progress --data DATA --worker ID --token TOKEN --session GROUP_SESSION --kind question --text "复述：我理解我的岗位任务是…。需要总管澄清：1)… 2)…；默认假设是…"
  ```

  `--kind question|blocker` 会显示在任务群聊并由 Core 投递到总管收件箱。`question` 用于复述后发现的关键歧义；非阻塞假设写入自己的专属会话，不必刷群。
- 调研依据、每个来源对应到哪条协议、未做 A/B 实测的边界见 [TEAM_SKILLS_RESEARCH.md](TEAM_SKILLS_RESEARCH.md)。

### 员工问题单：总管答复 / 升级用户（已实现）

员工 `progress --kind question|blocker` 时，Core 会创建可追踪的 `team-questions.json` 问题单（`questionId`、任务、群聊、提问员工的 specialist 会话、原文、状态 open/escalated/answered）。总管 inbox 收到的通知带该 questionId：

```powershell
# 总管能从项目证据或既有授权回答：直接答复员工；Core 写入群聊和员工专属记录，并把答复送入员工专属会话 inbox
kittybro-agent.exe answer --data DATA --worker MANAGER --token TOKEN --session GROUP_SESSION --question QUESTION_ID --text "根据工程卡与你的岗位只读约定，本轮只读分析包含中断优先级；保持不修改文件。"

# 总管没有足够信息、问题超出授权或影响很大：不能再猜，正式升级给用户
kittybro-agent.exe escalate --data DATA --worker MANAGER --token TOKEN --session GROUP_SESSION --question QUESTION_ID --text "员工问是否把中断优先级纳入验收。这是验收范围取舍，请你决定：A 纳入本轮只读范围；B 仅列为后续风险。"
```

- `escalate` 在任务群聊生成“待用户决定”记录，问题状态 `escalated`；总管向用户提问后可以 `done` 结束当前群聊回合，让你方便回复。
- 你在群聊回复决定后，总管重新 `inbox` 收到你的答复，再用 `answer` 把最终决定送回员工（问题状态 `answered`）；员工在其专属会话 inbox 收到答复、在专属记录与群聊看到答复事件。重复回答同一问题会被 Core 拦下。
- `answer` / `escalate` 校验：调用者是总管、问题属于该任务群聊、总管是该任务的当前总管、文本非空、已回答问题不可再升级/重复回答。问题单和状态持久化，重启不丢。

已实测：总管 DSH Agent 派工给固件工程师小林，固件工程师回传完成摘要，总管收到岗位回传并回复用户；非总管调用 `assign` 被 Core 拒绝；验证岗位空缺时总管派工被 Core 拒绝并提示用户任命独立验证工程师；30 秒预算任务真实到期后 `timed_out`、session `failed`、总管收到预算超时通知。当前只读阶段只接受 `remote-copy` 外部成员为派工目标，内置 demo/Claude 适配器与总管 DAG 仍需后续补齐。

## 本机文件邮箱

位于数据目录 `gateway/`：

```text
pairing/<code>.json      一次性接入码（Core 创建）
used/<code>.json         已被消费的接入码
workers/<id>.json        worker 身份、工具、token、最近活动
inbox/<id>/pending/      Core 写给 Agent 的消息
inbox/<id>/delivered/    CLI 已取走的消息
outbox/                  Agent 回传事件（Core watcher 消费）
processed/               已处理的回传事件
control/<id>/cancel.json Core 写入的取消请求
```

Rust Core 每 140ms 检查注册与 outbox；`connect` 用原子 rename 消费接入码，防止同码被两个进程同时使用。CLI 回传事件由 Core 归一化后进入与内置 worker 相同的会话事件日志和 UI 批流。方案无需监听网络端口，凭证与数据只存在本机数据目录。

## 安全边界（必须如实显示）

- **外部自管**：kittybro-agent 是用户在现有 Agent 对话里运行的桥；KittyBro 不托管 DSH 的进程、工具或文件权限。“只读分析”是复制指令中的契约约定，不是宿主强制沙箱。
- **任意本机脚本可注册**：拿到有效接入码与数据目录的本机进程可以注册 worker。接入码短时、一次性；仍应只粘贴到可信 Agent。截图中的旧码已使用/过期，不作为凭证。
- **token 保存**：v0.1 将 token 存在本机数据目录的 worker 记录中，未做 OS 凭证库加密；适合当前本地可信用户原型，生产前迁移到系统凭据库/哈希校验，并避免命令行长驻暴露。
- **当前未实现**：UI 撤销/过期凭证管理、按动作/资源的 scoped grant、每工具调用服务端强制、远程 HTTPS/MCP、原生 DSH ACP 唤醒。下一步应将这些补齐，而不是把当前只读约定包装为强权限。
- **运行时唤醒**：外部 Agent 是拉取式，发任务后需 Agent 在其对话中运行 `inbox`；后续可接 DSH hooks/ACP 或后台轮询脚本实现自动唤醒。

## 已完成的真实链路验收

2026-12-25 在 release 构建上通过 WebView2 调试接口完成：生成一次性接入指令 → 用 `kittybro-agent.exe connect` 注册 DSH Agent → UI 自动出现外部 Agent 卡片 → 新建任务选择它 → 发送只读请求 → CLI `inbox` 取得派发 → `reply` 发送“当前活动 profile 是 heavy。” → `done succeeded` → KittyBro 会话显示两条外部 Agent 消息并变为 completed。对应截图：`artifacts/ui-external-agent.png`。
