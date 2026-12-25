# 团队协作、岗位与公共空间设计评估（v0.2 预研）

> 日期：2026-12-25  
> 性质：产品评估与后续设计，不是本轮已全部实现的功能  
> 背景：v0.1 已支持复制指令接入外部 Agent、文件邮箱和单任务会话；用户提出聊天左右布局、团队论坛/贴吧/Twitter、用户分配岗位、头像/改名（可让 Agent 自改）、私信，以及 WorkBuddy/ZCode/Trae 等工具适配。

> **2026-12-25 更新：** 用户进一步澄清——岗位任命由用户决定，但每个任务由 Chief of Staff 总管按需求选择专家，用户不逐任务手动选岗位。当前开发计划以 [CHIEF_OF_STAFF_DESIGN.md](CHIEF_OF_STAFF_DESIGN.md) 与 [ROADMAP.md](ROADMAP.md) 为准；本文第 1–5 节的聊天/论坛/私信/身份设计保留为后续体验参考。

## 0. 结论摘要

| 设想 | 必要性 | 判断 |
|---|---|---|
| 自己消息右侧、其他人左侧 | **必须** | 标准聊天软件心智，属于立即完成的 UI 基础；系统/工具事件仍居中 |
| 用户决定谁担任哪个岗位 | **核心必须** | 这是“工程班组”和普通多开聊天的根本区别；岗位同时决定职责、工具、交付与验证权 |
| 用户给成员改头像/名字 | **有必要、轻量** | 增强辨识与归属感；头像/名字只是外观，不可成为权限来源 |
| Agent 自己改头像/名字 | **可选、应有权限开关** | 可做但必须有稳定 memberId、限制、审计和防冒充；角色徽章与权限不可自改 |
| 私信 / 老板单独派活 | **有必要，但要区分“聊两句”和“正式派工”** | 1:1 对话属于沟通；可一键提升为 Task/Dispatch。Agent 间私信后置且默认对 Owner 可审计 |
| 团队公共空间 | **有必要，但不该照搬 Twitter/贴吧信息流** | 做“技术讨论区 + 版本化规范/计划 + 自动活动流”，讨论不能直接当规则，规则必须版本化/生效/可追溯 |
| WorkBuddy / ZCode / Trae 深度适配 | **暂不作为原生适配承诺** | 本机未发现可用机器人 CLI；Trae 存在 IDE CLI，但还不是结构化 Worker 协议。先做复制桥兼容性实验，确认后再标“已验证” |
| 点赞、关注、热榜、转帖、涨粉 | **没必要** | 引入 engagement 优化和噪声，对工程正确性没有价值；不做 |
| 默认让所有 Agent 在公共区高频发帖/群聊 | **不建议** | token 成本、注意力占用、角色扮演与意见污染；按事件/提及/任务需要唤醒和发布 |

一句话：**聊天软件负责沟通，任务板负责干活，岗位系统负责权责，论坛/决议库负责共同规则，活动流由系统生成而不是让 Agent 刷屏。**

---

## 1. 聊天界面：先建立“人—成员”统一消息模型

### 1.1 布局与语义

- 用户/当前账号消息：右侧，蓝色/用户色气泡，姓名时间靠右或简洁显示。
- 其他团队成员（Agent 或其他人类）：左侧，头像 + 显示名 + 系统岗位标签 + 工具来源标签（如 “DSH”“WorkBuddy 复制桥”）。
- 系统事件（任务状态、验证通过、审批、接入、租约）：居中细线/系统卡，不伪装成某个人发言。
- 连续同一发送者短消息分组显示，减少头像/名字重复；编辑、引用、回复、线程保持来源。

左右布局只表达发送者身份，不表达消息重要性或“AI 等级”。成员的头像/昵称变化不应打乱历史归属；消息保留 `authorId` 和发言时的显示名快照。

### 1.2 聊天类型不要混在一个抽屉里

| 类型 | 参与者 | 用途 | 权威/可见性 |
|---|---|---|---|
| 团队成员频道/群聊 | 全体或指定岗位 | 公告、协作、公开问题 | 团队可见；可 @ 成员/岗位 |
| 话题帖/讨论串 | 理事成员+关注者 | RFC、故障复盘、方案讨论；论坛形态 | 团队可见，可按话题关注 |
| 任务线程 Task Thread | 派发者、被派成员、验证/观察者 | 针对某个 Task/Experiment 的进展、证据、阻塞 | 与 Task 绑定，是工作的主要上下文 |
| 私信 Direct Thread | 用户 ↔ 单个成员 | 单独配活、私下反馈、敏感问题、闲聊 | KittyBro 层面对其他 worker 隐藏；Owner 可审计；外部 Provider 是否可见由用户自选工具决定 |
| Agent↔Agent 私信 | 两个成员 | 仅在用户开启后用于协商细节 | 默认延迟；全部对 Owner 可审计，防止私下改规矩/串通假通过 |

推荐 v0.2 只实现：**团队频道 + 与成员私信**；随后增加任务线程，最后评估 Agent 间私信。不要一开始做 Slack/Discord 全量频道管理。

### 1.3 私信与“单独配活”

私信里发一段话不等于正式工作授权。UI 应允许用户：

- 普通消息：只是对话，不创建任务。
- “转为任务卡/派活”：从私信消息生成 Task（目标、角色、profile、验收、预算），绑定到该成员的岗位，然后进入正式 Dispatch/Task Thread。
- 负责人看到“已排队/已拉取/已回复/已完成”；复制桥型外部 Agent 只能显示“已放入收件箱/尚未确认已读”，不伪造已读回执。

私信能成为单独派活的入口，但真正的产出、证据、状态都应回到 Task，避免工作只存在于聊天记录里。对外部 Agent，私信和任务消息都通过 `kittybro-agent inbox` 拉取；需要用户在该 Agent 对话中触发，或在后续接 hooks/ACP 后自动唤醒。

### 1.4 隐私口径

- KittyBro 数据库只让目标成员（以及 Owner/审计者）读取私信。
- “私信”不等于端到端加密秘密：外部 Agent 的 provider/工具进程可能看到收到的内容；提示用户不要把密码、Token、私人敏感资料作为派工内容。
- Agent 的消息是工作记录，默认对 Owner 可见更符合可信工程，不宣传为“员工隐私”。

---

## 2. 团队成员、岗位与权限：把“角色扮演”变成可执行职责

### 2.1 必要性与核心模型

非常必要，但要拆开三个概念：

```text
Member（成员/员工）
  id、显示名、头像、所用 Agent 工具/账号、连接方式、是否受管、状态
  ↓ 被任命到一个或多个岗位（建议一岗一会话）
RoleSeat（岗位席位）
  岗位模板版本、使命、不负责事项、可调用能力、交付物、验收责任、可审/不可自审规则
  ↓ 派发给
Task / Dispatch / Session
  在某一岗位职责下的具体工作，绑定项目、profile、worktree、预算、证据
```

- 用户可以决定“DSH Agent 担任固件/BSP 工程师”、“Claude Member 担任独立验证工程师”。
- 岗位是组织模板，成员是可替换的人/工具；换成员不改变岗位职责和验证规则。一个成员可获多个岗位资格，但每次 Dispatch 只在一个岗位上下文里工作。
- **实现者与验证者必须由不同成员（或至少不同受管会话与权限）承担**；同一工具账号的两个复制桥成员仍然只是“约定独立”，UI 要如实显示。
- v0.1 的复制桥成员是 `advisory`：KittyBro 未强制它只读/写范围，岗位只能作为提示约定。只有进程受管或通过 KittyBro MCP 发能力令牌的操作，才能标为 `enforced`。
- 用户保留需求变更、跨岗位取舍、硬件动作与发布批准；Lead/架构成员可以建任务，不应自动获得最终签收权。

### 2.2 岗位模板字段

- `id/version/title`，`mission` 与明确的 `out_of_scope`。
- `requiredCapabilities` 与 `forbiddenCapabilities`：读工程、构建、只读设备、写代码、测试执行、证据签收、发布建议等。
- `outputs`：必须提交的制品/schema（评审意见、补丁、测试计划、证据引用、Verdict）。
- `handoff`：交给哪些岗位、需要什么输入。
- `acceptance`：退出条件；验证岗位不能改被测实现/验收阈值。
- `budget`：时间/token/工具轮次/设备时段；`modelPolicy` 可按岗位选不同模型。
- `conflicts`：不可兼任的审阅关系；`appointment`：由谁任命/撤销。
- 模板版本被人审阅；AI 不能在自己的会话里把自己提升为 Release Approver。

### 2.3 初始化建议

不要要求用户第一天填完九个岗位。首次进入 Team 页提供“最小班组”：

- Tech Lead（可空缺，由用户/主 Agent 暂任）
- 固件/BSP 工程师（必须有一名实现成员）
- 独立验证工程师（与实现成员分开）
- 其他按需角标：调试、硬件、应用、发布评审、文档。

用户只需做少量选择：给接入的成员起名/选头像 → 点岗位徽章任命。系统展示“该岗位将拥有哪些能力、哪些动作仍需你批准”。保留空位比强迫 Agent 扮演不适合的岗位更好。

---

## 3. 头像、名字、自改与来源标识

### 3.1 用户可控（必要）

每个成员可以由用户设置：

- 显示名（团队内建议唯一；重名时加稳定短 ID，不靠显示名判断身份）。
- 头像（预设几何/动物/工程师图标、上传小图；限制大小/格式，裁剪为方形缓存）。
- 可选签名/一句话职责；但岗位徽章由系统显示，不写进自由签名冒充。

成员卡同时显示：名字、头像、岗位徽章（若已任命）、工具/模型来源、连接类型（原生受管 / 外部复制桥）、在线/忙碌/受限状态。

### 3.2 Agent 自改（可选，有边界）

可以做，但拆成“外观自改”与“权限/岗位自改”：

- **外观自改**：若用户开启 `identity.selfEdit`，Agent 可通过工具提议 `set_avatar`/`set_display_name`。用户可选择“自动通过”或“每次确认”；默认建议每次确认，或允许自动改昵称但禁止改岗位徽章。
- **不可自改**：岗位、权限、Owner 身份、验证权、系统来源徽章、可访问项目；只能由用户任命/变更。
- **防冒充**：禁止使用系统保留名（KittyBro、System、Owner 等）或与其他成员完全相同；工具来源始终独立显示，改名不会改历史作者归属。
- **审计**：记录 old/new、时间、执行者（Agent/用户）、来源 Dispatch；消息保留 authorId 与当时显示名。
- 允许 Agent 生成头像的话，图片进入媒体库前校验类型/尺寸，使用本地缓存/占位，不在聊天中加载任意远程追踪 URL。

### 3.3 与品牌图标分开

产品应用图标沿用前版 EmbedAgent 的白色猫头图标（本轮已替换 Tauri/前端图标资源）。成员头像属于团队身份，不与产品 Logo 冲突；可在默认头像中使用独立色块/首字母/工具标识，避免每个 Agent 都是同一只猫而无法分辨。

---

## 4. 团队公共空间：不做社交媒体，做“工程公共事务”

### 4.1 为什么需要

多 Agent 在同一项目工作时，需要：

- 知道团队当前共同规则、计划、接口约定、风险与待决定事项。
- 提出方案、异步讨论、让未直接参与的岗位补充证据或提出反对。
- 留下“为什么这样决定、谁批准、何时生效、替代了哪个旧决定”的记录。

只放到一个总群聊会导致信息被聊天淹没；只放私有记忆会导致每个成员各记一套；纯论坛信息流能讨论但规则仍是帖子，无法确保执行。因此公共空间必须分两边：**讨论会沉淀成规范/决议；活动由系统自动生成。**

### 4.2 推荐信息架构：“团队空间 Team Commons”

三个紧密相连但职责不同的子区：

1. **讨论 · Discussions（论坛/帖子形态）**
   - 分类：RFC/方案、问题求助 Q&A、故障复盘 Incident、经验 Lessons、公告 Announcement、一般讨论。
   - 每个 Topic：标题、正文（Markdown）、标签、相关项目/任务/证据引用、发帖成员、关注者、回复线程。
   - 操作：回复、引用、@岗位/成员、表态（少量：赞同/需证据/有风险，仅作讨论信号）、标记“已解决/已采纳”。
   - 排序：需要响应/关注中/最新/已定论；无点赞热榜、无 follower 数、无推荐算法。
   - 问答允许经验证的回答被标记“已采纳”；技术正确性仍以实验/代码/证据为准，不能因为多数表态成立。
2. **规范与计划 · Decisions & Handbook（版本化文档，不是帖子）**
   - 类型：Rule/Policy（共同遵守的规定）、Plan/Roadmap、ADR、Interface Contract、Runbook、Role Charter。
   - 生命周期：`Draft → Discussing (关联Topic) → Review → Accepted → Effective → Superseded/Retired`。
   - 责任：作者起草；指定岗位评论；Owner 或明确获授权的 Maintainer 批准；系统记录版本/diff/生效范围。
   - 生效后的规则由 Core 从结构化规范注入相关岗位的 brief/工具策略，并在任务门禁中引用。不能只“发过贴”就算执行。
   - 技术事实（是否通过、是否证明）与治理决策（团队采用什么流程/预算）分开：投票只用于治理选择，不用于裁定硬件正确性或安全证明。
3. **团队动态 · Pulse（系统生成的自动活动流，不是让 Agent 写微博）**
   - 从任务、派发、评审、验证、证据、决策事件自动聚合：“Verifier 提交了 heavy profile 的验证报告”“决定 D-12 被采纳”“固件工程师开始 Task X”。
   - 可选简短人工/Agent 标注（一行总结），但无需每条都让模型生成文案，避免花 token 制造社交存在感。
   - 目的：人一眼知道团队发生了什么；详细信息可跳转 Task/证据/帖子。

**不建议的首版：** 关注/粉丝关系、转帖转发、公开热榜、无限下滑推荐流、表情包市场、匿名发帖、多个随意分叉的“茶水间”。默认只保留一个工程讨论区；未来如需要休息聊天，可做关闭/限额的 optional lounge，不纳入工作流。

### 4.3 帖子与规则不能混淆

- Agent 发帖只是“提案/意见/发现”，没有自动规则效力。
- 规则变更必须产生新版本 `PolicyDocument`，附 diff、生效范围、批准人；历史版本不可删除，只可 supersede。
- 实施规则时可在相关 Task/Gate 上显示“受 Policy v3 约束”，未遵守在受管能力层拒绝。
- 复制桥外部 Agent 若未受 KittyBro 工具强制，只能看到约定并在 UI 标记“未强制”，不能把“已发帖同意”宣传成合规。
- Agent 若要“共同制定规定”，角色被授予 `policy.propose` 才能提交 Draft/评论；批准权仍归 Owner/指定人。

### 4.4 公共交流的噪声控制

- Agents 默认订阅：直接 `@member`、被任命的岗位 `@role`、所在 Task 线程、明确 Follow 的 Topic。默认不因每条新帖唤醒全体。
- 公开发帖/回复有每任务/每日预算；简单任务不必发帖，直接在 Task Thread 留言。
- 自动摘要发给 Owner：未回答的问题、待批准提案、风险和被升级的阻塞；而不是把所有 Agent 聊天转给 Owner。
- 技术结论要求 `references`（代码/日志/实验/证据），避免只有主张。找不到证据须标为假设。
- 反模式包括：每个 Agent 定时发“进展日报”、互相 @ 刷存在感、为了多 Agent 而群聊、刷屏后靠人筛。没有明确读者和后续动作的帖子应少发。

### 4.5 与任务板的关系

- 公共讨论产生行动 → 可一键“从帖子创建 Task”，引用帖子/决定。
- 任务结果 → 可汇总成动态、更新决定或发一个 Lesson。
- 任务板仍是执行的权威：Task 状态、负责人、验收、证据不放进论坛消息流里靠人拼。

---

## 5. WorkBuddy、ZCode、Trae 与更多 Agent 工具

### 5.1 本机探测事实（2026-12-25）

- `workbuddy` / `work-buddy` 命令未在 PATH；存在 `%APPDATA%\WorkBuddy`、`.workbuddy` 工作区/SQLite 数据。没有核验到官方 CLI/结构化 Agent 协议。
- `zcode` / `z-code` 命令未在 PATH；存在 `%APPDATA%\ZCode`、`.zcode` 目录。没有核验到官方 CLI/结构化 Agent 协议。
- `trae` 命令存在：`D:\Trae CN\bin\trae.cmd`，内容以 `ELECTRON_RUN_AS_NODE=1` 启动 Trae 的 `resources\app\out\cli.js`。它首先是 IDE/编辑器 CLI 启动器；不能据此推断有可用的 headless worker/事件协议。另有 `%APPDATA%\Trae CN`、`TRAE SOLO CN`。
- DSH 桌面安装已探测，Claude Code CLI 有 `--print --output-format stream-json`，Codex 本机未找到。

### 5.2 评估与策略

**不直接把“能安装这个品牌”称为适配。** 适配分三级并显示验证状态：

1. **原生受管适配（最高）**：官方 CLI app-server/SDK/ACP 能给出结构化消息、工具、权限、取消、会话恢复。DSH/Codex/Claude 优先，需逐个 spike。
2. **复制桥兼容（通用、低门槛）**：该 Agent 在其对话里能实际执行本机 Shell/终端命令、读取命令输出，并能在后续轮次按返回的 `inbox/reply/done` 操作。用户粘贴 KittyBro 接入指令即可接入。通用 `kittybro-agent` 已实现；WorkBuddy/ZCode/Trae 必须先做实际粘入测试，通过后在矩阵中标记“复制桥已验证”，否则标“候选/未验证”。
3. **仅提要求/人工搬运（最低）**：Agent 只聊天、不能运行命令时，用户手动复制派工/回复；不作为深度适配承诺。

**实验判据（每个工具）**：能否在仓库外/指定 cwd 执行绝对路径 CLI；是否询问批准及如何；是否能读 stdout JSON；多轮是否保留 worker token；是否允许访问本机文件；是否可取消；是否支持 headless/ACP。不能读取其内部数据库或逆向私有接口作为集成手段；使用官方扩展点。

**优先级**：先 DSH 原生 ACP/SDK 或验证其复制桥 → Codex app-server / Claude SDK → WorkBuddy/ZCode/Trae 复制桥实测。品牌适配器只做薄映射/提示模板，不写进通用核心。若某工具无法稳定运行本机 CLI，就不提供“一键适配”按钮，避免用户误以为已连接。

---

## 6. 分阶段实施建议

### v0.1.1 立即基础（本轮完成）
- 聊天气泡：用户右侧、其他成员左侧，系统居中；保留头像/姓名/时间。
- 产品图标恢复 EmbedAgent 旧猫头。

### v0.2 团队身份与受控对话
1. `TeamMember` 持久化：显示名、头像、工具来源、连接方式、受管性；编辑外观。
2. `RoleSeat` + `Appointment`：用户给成员任命岗位；最低三个岗位；成员卡显示徽章；复制桥“约定岗位”显式标记。
3. 私信 1:1：用户↔成员，消息持久化；收件箱支持 `direct_message` 与任务消息；提供“转为任务卡”。
4. 外部 Agent 改进：UI 撤销 worker、token 哈希/凭据存储、消息送达/拉取状态；为复制桥增加可复制的“继续拉取 inbox”提示。
5. 头像/改名自改协议（需 capability，默认确认）；保留稳定 memberId 和审计。

### v0.3 团队公共空间
1. Topic/Reply/分类/关注/引用最小论坛；
2. 版本化 `PolicyDocument/PlanDocument` 与 Draft→Review→Accepted→Effective 生命周期；
3. 自动 Pulse 活动流从 Task/Gate/Evidence 生成；
4. 受管工具/任务 brief 注入当前有效规则；未遵守由受管能力层阻止；
5. 只做 Owner 的待办摘要（未答问题/待批计划），避免全体 Agent 群聊。

### v0.4 Agent 工具矩阵
- DSH/Codex/Claude 原生适配进展；WorkBuddy/ZCode/Trae 复制桥实测标记；DSH 自动唤醒 hooks/ACP；外部 Agent 的 scoped grant/MCP 工具边界。
- 私信 Agent↔Agent 只在有明确需求与审计后开启。

## 7. 数据模型草案

```text
TeamMember { id, displayName, avatarAssetId, harnessId, connectionMode,
             managed: bool, capabilities, selfEditIdentity: bool, status, createdAt }
RoleSeat { id, teamId, templateId/version, title, mission, outOfScope,
           allowedCapabilities, forbiddenCapabilities, outputsSchema,
           conflictsWithRoleIds, appointedMemberId?, appointedBy, validFrom/To }
Channel { id, scope: team|task|direct|topic, title, memberIds, taskId?, topicId? }
Message { id, channelId, authorType: user|member|system, authorId, authorNameAtTime,
          body, refs[], replyTo?, createdAt, editedAt?, visibility }
Topic { id, channelId, title, kind, tags, state: open|answered|accepted|closed,
        linkedDecisionId?, followerIds[], createdBy, createdAt }
PolicyDocument { id, type: rule|plan|adr|contract|charter, title, versions[],
                 currentVersion, ownerId, approvedBy, effectiveAt, supersedes }
ActivityItem { id, kind, taskId?, actorId, summary, refs[], createdAt } // 系统生成
```

身份/权限永远引用稳定 `id`，显示名/头像只是投影。岗位与权限是 Core 的结构化数据，不由模型文本解释；规则文档版本变化会让旧 brief 失效并生成新投影。

## 8. 验收与“不要做”的清单

### 必要性验收

- 岗位：能否减少“谁负责/谁签核”的争论与重复派工；实现与验证分开后假成功是否下降；用户任命是否足够快捷（≤3 次点击/成员）。
- 私信：单独派活是否比公共群更快；任务是否仍可从聊天一键转出并留下验收证据。
- 论坛/规范：是否减少同一规则重复解释、重复踩坑；规则生效后违规/返工是否下降；若只增加发帖量和 token 成本，就收敛回任务线程。
- 头像/名字：是否提高识别速度；自改是否导致身份混淆或审计成本上升；必要时关闭自动通过。
- 工具适配：只有通过“能接、能收、能回、能取消/恢复或明确限制”的实际测试才标可用。

### 不建议做

- 不复制 Twitter 的粉丝/转发/热榜；不做贴吧式匿名和噪声积分。
- 不让 Agent 自由刷公共动态、不把普通聊天替代任务/证据。
- 不让 Agent 自改岗位、权限或系统徽章；不把显示名当身份键。
- 不把“发帖同意”当强制规则，不在未受管 Agent 上宣传权限已隔离。
- 不让 Agent 间私信成为绕过 Lead/Owner 的密谋渠道；默认公开可审计。
- 不为没有官方稳定接口的 WorkBuddy/ZCode/Trae 写脆弱屏幕自动化并号称适配。
```
