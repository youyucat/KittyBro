# KittyBro 项目长期记忆与工程吧（0.2.0-beta 本地实现）

## 定位

Project Memory = **有界工作记忆 + 证据化事实 + 工程吧（论坛视图）+ 分域晋升**。
默认以工程专属为边界；用户偏好单独在用户层；只有经过人工去项目化审核的工程知识才进入团队公共技术吧。

## 已实现

### 1. SQLite 本地存储

- 数据库：`<KITTYBRO_DATA_DIR>/memory.db`，WAL 模式、foreign keys、busy timeout。
- 表：`memory_blocks / memory_block_snapshots / memory_threads / memory_replies / memory_facts / memory_evidence / memory_audit / memory_fts`。
- `memory_fts` 是 FTS5 索引（`unicode61`），写入 fact/thread 时同步；搜索优先 FTS5，中文子串/特殊输入回退到 Rust 文本匹配。
- 审计记录：块保存、帖子/回复、AI propose、验证、采纳、晋升、事实替代均写 `memory_audit`。

### 2. 工作记忆 Blocks（冻结核快照 + 硬上限）

| block | 作用域 | 上限 | 说明 |
|---|---|---:|---|
| `user_profile` | user 全局 | 1600 字符 | 用户长期偏好 |
| `project_core` | 当前工程 | 4000 字符 | 工程核心事实/硬约束，默认只读共享给本项目岗位 |
| `role:<roleId>` | 当前工程 | 1600 字符 | 岗位工作便签，仅注入对应岗位会话 |

- 写入超限返回明确 `memory_full: ...`，不静默截断。
- `frozen_brief(snapshot_key, project_root, role_id)`：首次读取时把三个块的内容写入 `memory_block_snapshots`；同一 session/task 后续读取使用冻结快照，即使块已更新也不改变当前会话。新会话/新派工才捕获新版本。
- 当前已注入：
  - `Core::manager_assign` 的岗位派工 prompt（snapshot key = `sessionId:taskId`，role_id = 岗位）；
  - `supervisor::send_message` 对远程总管/岗位的 outbound prompt（snapshot key = `sessionId:taskId` 或 sessionId）。

### 3. 证据化事实 Facts 与有效时间

`memory_facts` 关键字段：

- `scope`: project / team / user；
- `project_key`: 规格化工程路径 hash（Windows 忽略大小写，slash 规范化）；
- `subject / predicate / value / title / details / conditions / mcu / board`；
- `status`: draft / verified / superseded / stale / contested；
- `confidence`: low / high（AI propose 只能 low+draft）；
- `valid_from / valid_to / superseded_by`：被替代事实保留历史并设 `valid_to` + `superseded_by`；
- `origin_project / source_kind / source_ref / created_by / verified_by / verified_at`；
- `memory_evidence(fact_id, kind, ref, note)`：文件、任务、commit、verdict、capture、URL、帖子引用等。

规则：

- `propose` 必须至少有一条 `evidence_refs`；只创建 `draft` 帖子 + `draft` 事实，不自动 verified。
- `verify_fact` 要求已有证据，人工调用后才变为 `verified/high`。
- `accept_reply` 从回复创建 verified fact；若帖子来源、回复证据、参数证据都为空则拒绝。
- `supersede_fact` 保留旧事实并设 `valid_to=now`、`status=superseded`、`superseded_by=new_id`，新事实 `verified`；证据复制并追加。
- 默认 search 只返回 `verified` 且未过期（`valid_to IS NULL OR valid_to > now`）的 project/team（scope 未指定时另包括 user）事实；`include_drafts=true` 才返回草稿；`temporal=history|all` 可查历史。

### 4. 工程吧 Threads / Replies

- 分区 boards：general / fault / board / toolchain / experience / decision。
- 作用域：`project`（当前工程）与 `team`（公共技术吧）。普通发帖只创建 project scope；`promote_thread` 只能从 project 帖子提升，要求人工改写标题/通用正文，保留 `origin_project` 与 `source_ref`。
- 帖子状态：open / discussing / draft / solved / archived。
- 回复支持 evidence_refs。
- `accept_reply`：创建 verified fact、把 thread 设为 solved、accepted_reply_id/accepted_fact_id、essence=1。
- `promote_thread`：在 team scope 创建公共帖；若原帖已有 accepted fact，会复制为 team scope verified fact（证据复制、保留 origin_project/source_ref），并返回 `fact`。
- 重复提升同一帖子返回 `alreadyPromoted: true`，不重复建帖。

### 5. AI 入口（少量工具）

CLI（通过 worker token 认证）：

```powershell
# 只读：搜索 / 获取 / 历史 / 列表（不需要 token；结构化参数避免 PowerShell JSON 引号问题）
kittybro-agent.exe memory --data DATA --action search --project ROOT --query CAN1_TX --limit 6
kittybro-agent.exe memory --data DATA --action search --project ROOT --query CAN1_TX --include-drafts
kittybro-agent.exe memory --data DATA --action get --project ROOT --fact-id F-...
kittybro-agent.exe memory --data DATA --action history --project ROOT --fact-id F-...

# 写：仅 propose；必须带 worker/token，且强制 project scope + draft
kittybro-agent.exe memory --data DATA --action propose --project ROOT --worker WORKER_ID --token TOKEN `
  --title "CAN 无波形根因" --claim "PA12 需配置为 AF9" --evidence "file::Core/Src/main.c:120"

# 需要 conditions / session_id 等复杂参数时用文件（推荐）或 stdin：
kittybro-agent.exe memory --data DATA --action propose --project ROOT --worker WORKER_ID --token TOKEN `
  --args-file memory-proposal.json
# 或 --args-stdin，从 stdin 读 JSON 对象
```

`--evidence` 使用 `kind::ref`（如 `file::Core/Src/main.c:120`、`task::T-xxx`、`commit::abc123`、`verdict::evidence-id`），避免 Windows 盘符冒号歧义。

CLI 不接受 reply / accept_reply / verify_fact / promote_thread / create_thread，这些必须由人在工程吧/ Tauri 中完成，避免 AI 自证。

Tauri 命令：`memory_call(action, args)`，actor 固定为 `user`。前端 `src/MemoryView.tsx` 提供：

- 左侧 Rail 新增“工程吧”；
- 本工程吧 / 公共技术吧切换，板块过滤，搜索（FTS5 + 回退）；
- 发帖、回复（支持证据行）、采纳为答案、人工验证 draft fact、提升为公共经验（可编辑标题/正文）；
- 右侧工作记忆 blocks 编辑，显示字符数/上限/版本；保存超限显示明确错误；
- 帖子详情显示事实状态、条件、证据、有效期、验证人；已采纳答案高亮。

### 6. 自动草稿

- `Core::review_task` 用户 accepted 时（且当前冻结提交有 PASS verdict）自动调用 `auto_draft_task`；
- 创建一条 project scope 草稿帖（board=experience，source_kind=task_accept，source_ref=task.id）和一条 `draft` fact，证据包含 task id、frozen commit、PASS verdict summary/evidence ids；
- 不自动 verified；人工可在工程吧补充/验证/采纳；
- 同一 task 重复 accepted 不重复创建（按 source_kind+source_ref 查重）。

## 尚未实现 / 下一步

- `session_search` FTS5 历史会话检索（当前只实现记忆事实/帖子搜索；现有会话日志仍为 JSONL）。
- 安全写入扫描（提示注入/凭据外泄/不可见 Unicode）尚未加入；当前靠 scope、证据要求、人工验证门槛与来源字段控制风险。
- 语义检索/embedding 尚未接入；当前是 FTS5 + 结构化过滤 + 中文回退。
- `stale` 自动检测（文件/commit/.ioc hash 失效）尚未实现；已有字段和状态预留。
- 自动沉淀目前仅覆盖 accepted task；`build-diagnose` 已修复、capture 异常等自动草稿待接。
- 工作记忆角色便签在派工时注入，但前端尚未提供 role 便签创建入口（可通过 API/后续 UI）。

## 追加实现（2026-12-26）

- **session_search**：`memory_session_events` + `memory_session_index` 增量索引 `<dataDir>/logs/*.jsonl`；`session_search(query[,session_id])` 通过 FTS5（中文回退文本匹配）返回真实 `{sessionId,seq,tsMs,kind,role,text,snippet}`，不做 LLM 摘要；CLI `memory --action session_search --query ... [--session-id ...]` 只读可用；未变化日志不会重复解析。
- **写入安全扫描**：blocks / threads / replies / propose / supersede / promote 的正文、标题、claim、details、value 统一扫描：提示注入短语、凭据/私钥/token 模式、远程脚本下载指令、不可见 Unicode；命中返回 `memory_security_blocked: ...` 并拒绝写入。
- **stale 检测**：verified 事实的 `file` 证据按工程 root 解析（去掉 `:line`/`#Lline`），首次建立 mtime+size 基线；文件变化/缺失或 commit 不再存在时标 `stale` 并退出默认检索，写审计；`verify_fact` 重新确认后恢复 verified 并刷新基线。工程吧工具栏有“检查过期证据”按钮；`stale_check` 也可通过 Tauri `memory_call` 调用。
- **role 便签 UI**：工程吧右侧可从团队岗位列表添加 `role:<roleId>` block（仅没有便签的岗位可选），内容可编辑；仅对应岗位会话冻结快照注入。
- 新增测试：安全扫描拒绝、session_search 增量索引/片段、stale 检测/重验证恢复；memory 测试共 5 项。
- **auto_draft_event**：人工从 build-diagnose / capture / verdict / manual_evidence 显式沉淀 draft。`build_diagnose` 必须带 `build_passed=true` 且至少一条证据，才可记录“先失败后修复成功”的经验；按 `(scope, project_key, source_kind, source_ref)` 去重；仍是 draft，不进入默认 verified 检索。UI：构建面板先失败后 exit 0 时显示“沉淀为工程吧草稿”；串口面板有采集文件时显示同名按钮。新增 auto_draft_event 测试。

### AI 写入工作记忆 Blocks（propose_block）

工作记忆不再只能人工编辑：

- AI CLI（worker token）可调用 `memory --action propose_block`，参数：`label`（`user_profile` / `project_core` / `role:<id>`）、`content`（或 `--content-file`）、`reason`、至少一条 `evidence_refs`；
- 只创建 `memory_block_proposals` 表中的 `pending` 提议，**不直接修改 memory_blocks**；超限 `memory_full`、写入安全扫描同样生效、相同 pending 内容去重；
- 工程吧右侧显示 “AI PROPOSALS · 待你采纳”，含提议者、原因、字符数/上限、证据、当前版本与 baseVersion 不一致提示；人类点击“采纳并更新”才写入 block 并递增 version/更新 updatedBy=user，或点击“拒绝”；
- 人工仍可直接编辑保存（`set_block`）；采纳后当前会话冻结快照不变，新会话生效；
- CLI 只读 `block_proposals` 可查看 pending；`accept_block_proposal` / `reject_block_proposal` 仅 Tauri 人工调用，CLI 不可用。

示例：

```powershell
kittybro-agent.exe memory --data DATA --action propose_block --project ROOT --worker ID --token TOKEN `
  --label project_core --content-file memory-core.md --reason "整理近期已验证的工程硬约束" --evidence "session::sess-123" --evidence "file::Core/Src/main.c"
```

新增测试：待审/不直接改 blocks、证据必填、上限、安全扫描、去重、人类采纳后 version+1/updatedBy=user、拒绝不改 blocks；memory 测试共 7 项。
