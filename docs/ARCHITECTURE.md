# KittyBro v0.1 架构决策

## ADR-001 自营 Embedded ADE，外部 Agent 可替换

KittyBro 拥有项目/任务/派工/消息/审批/评审与证据的产品层；模型推理与工具循环交给外部 worker。首版不整体 fork Orca/Codex/DSH，也不做 DSH 插件。

## ADR-002 Rust 核心 + Tauri WebView UI

- Rust/Tokio 处理项目扫描、任务/会话、事件日志、Agent 进程监督、取消和持久化。
- Tauri 2 复用系统 WebView2，初始化与分发比 Electron 轻。
- React/TypeScript/Vite 只渲染投影、收集输入、派发命令。
- Node 仅用于前端开发和构建，不进入最终程序运行时。

## ADR-003 轻量事件日志先于 SQLite/证据库

v0.1 的权威写入是 JSON 任务/会话与追加 JSONL 事件。每次事件写入 `logs/<sessionId>.jsonl`，同时尝试广播；写入失败时仍给 UI 广播并留待后续错误处理（当前限只读小规模，生产前补）。

重启时扫描所有日志的最大 seq 后继续。事件是运行轨迹；任务/会话是可变目录。后续：

- SQLite WAL 保存可利用 `expectedRevision` 更新的任务/派工/租约，避免直接覆盖整个 JSON；
- 原始证据为不可变内容寻址 blob；事件只引用 manifest；
- 每个写入 schema 有版本与迁移；
- fsync/检查点语义按副作用等级提升，不每事件强制刷盘。

## ADR-004 批量事件投影

Core 向 Tokio broadcast 发送事件（容量 4096）。Tauri 桥在独立任务接收并累积，达到 **128 条**或 **28 ms** 即向 WebView emit `kittybro://events`。Lag 时给一个 `stream.lagged` 通知，磁盘完整日志仍可回查。

前端：

- 只保留最近 1400 条；
- 以 seq 去重，处理批中多条状态变化；
- 当前会话事件与全局任务状态分开更新；
- 日志加载用 `list_events`，不依赖 React state 做恢复。

注意：1400 是 UI 投影上限，不是日志保留上限。

## ADR-005 项目只读感知，先不写参考工程

`project.rs` 只读扫描，耗时操作在 `spawn_blocking`，不占 UI 线程。首版识别：

- Git 分支与 HEAD；
- README/AGENTS/docs/policy/skills；
- `.agents/state/tasks/**`；
- `.embedded_ai/contracts/*.json`；
- CMakePresets/build.ps1/CMakeLists/platformio/CubeMX/Keil/tests 等标记。

不扫描 `target/build/node_modules` 大目录，不读取 `.env`、私有记忆或本机凭据。后续 ProjectAdapterRegistry 会把适配器独立，并加入缓存/失效/指纹。

## ADR-006 外部 Agent 接入是适配器，不是核心

统一 `AgentProfile` 描述 id/name/kind/availability/path/description/safety。内置 demo 是确定性只读 worker；Claude 只读适配器经进程 stdout stream-json 解析文本与只读工具；DSH/Codex 未完成的 profile 明示 unavailable。取消通过 watch 信号；外部子进程 kill_on_drop，取消后等待收尾。后续要把工作目录、MCP 配置、权限令牌绑定到 Dispatch。

复制指令接入是另一种路径：外部 Agent 用 `kittybro-agent connect` 消费一次性码，写 worker 身份；Core watcher 生成 `remote:<workerId>` profile。消息写入本地 `gateway/inbox`，外部 Agent 以 CLI `inbox/reply/done` 回传 outbox；Core 归一化到相同事件日志。外部 Agent 由用户进程管理、权限未强制，凭据撤销和细粒度 grant 是下一步。详见 [AGENT_ONBOARDING.md](AGENT_ONBOARDING.md)。

## 当前目录

```text
UI → Tauri command → Core → (project / supervisor)
                         ├→ data files
                         └→ broadcast → batching bridge → WebView events
Supervisor → external process (stdout/stderr) → Core events
```

## 下一步架构门槛

### v0.2 已落地：团队成员、岗位与总管工具面

- `Core` 维护 `team-members.json` 与内存投影：本机可用工具成员自动登记，文件邮箱远程 worker 由 watcher 同步为 `TeamMember`（外部自管，不冒充受管）；岗位模板在 `core::role_templates()`，用户通过 Tauri command 任命。
- 总管由用户在 Team 页指定（`chief_of_staff`，唯一），其仍是外部 Agent 成员；总管通过 `kittybro-agent team` 读取花名册、`assign` 写结构化 outbox 事件。Core watcher 校验总管岗位、目标岗位在岗、禁止自审/派给总管，然后创建 Task/Session 并入目标 worker 的 inbox；拒绝原因进入总管会话并回传收件箱。
- `Task` 记录 `role_id/assigned_member_id/manager_worker_id/manager_session_id/dispatch_reason`，`Session` 记录 `member_id`；目标 `done` 更新 Task 状态并以 `notify_manager_task_done` 将摘要回投总管收件箱。总管会话 UI 将 `team.dispatch` 事件渲染成调度卡。
- 预算：`Task` 记录 `budget_secs/deadline_at`；`manager_assign` 强制 30–3600 秒范围与每总管至多 4 个活动派工。watcher 每轮调用 `expire_overdue_tasks`：到期的 `in_progress` 任务变 `timed_out`、目标 session 变 `failed` 并通知总管。`is_dispatch_open` 阻止迟到 `done` 覆盖已关闭派工。
- 外观自改：成员 `selfEditIdentity` 开关仅控制显示名/Emoji/图片/强调色；`identity_update` outbox 经 Core 校验并审计事件，不影响岗位、权限、来源和稳定 memberId。
- 仍待补：结构化 `task.plan` 先审后派、任务依赖 DAG、对受管内置适配器派工、worktree 与独立验证、凭据哈希/撤销、SQLite 事务化。

### v0.2 第二轮修正：Task 主题 / Session 专属协作 / 岗位制 Team

- `Task` 现在表示主题，不绑定默认岗位/Agent；`create_task` 只由用户填主题，`task.goal=title`、`role="待总管调度"`、`status="open"`。`manager_assign` 要求总管会话带 `task_id`，只在该 Task 下创建 `Session{kind:"specialist",goal,role_id,role_title,budget_secs,deadline_at,member_id}`；Task 的 `session_id` 仅指向最新会话供兼容，真实归属以 `Session.task_id` 为准。
- 前端维护 `selectedTaskId`，侧栏会话列表严格过滤 `session.taskId === selectedTaskId`；切换主题切换专属会话。新建任务模态框只有一个主题输入，不再选择岗位/Profile/Agent。
- `team-roles.json` 持久化全部岗位（8 个内置 + 用户新增）；`team-members.json` 为岗位成员。新建或首次启动时为每个岗位确保默认内置模板成员（`builtin:<roleId>`，UI 标“占位/内置模板”，不冒充真实模型）。用户可替换为待命 Agent、编辑姓名头像、开启 remote 成员外观自改。`create_custom_role` 校验使命/能力/边界并带默认模板成员；`replace_role_agent` 保证一岗一人且真实 Agent 不跨岗重复。
- 移除 Agents 独立视图与 Rail 入口；接入邀请入口移到 Team。`notify_manager_task_done` 只处理 specialist 会话，总管自己的 `done` 不会触发岗位回传或改变 Task。
- UI 修复：`.shell` 单行 `minmax(0,1fr)`、`.stage overflow:hidden; min-height:0`、`.transcript flex:1 1 0; overflow-y:auto`，真实 WebView 中验证 transcript scrollHeight > clientHeight 且 scrollTop 可改变。

1. 把 Core 任务/会话从整文件写升级为 schema/事务/版本保护。
2. Task → Dispatch；从 `base_branch/base_sha` 建 worktree，与参考工程隔离。
3. worker runner 接收工作目录/环境/能力令牌；完成后收集 diff/commit；人审与合并。
4. 验证者独立会话、只读被测产物、冻结 experiment spec，写单独 Verdict。
5. Device Runtime/bench lease 与 EmberProbe Bridge/MCP；运行期禁止暂停核心的 memory.read/debug.evaluate。
