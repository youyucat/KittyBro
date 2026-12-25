# 总管调度模型与多 Agent 工程班组

> 日期：2026-12-25。用于修正前一版“用户给每个任务手动绑定岗位”的理解偏差。  
> 参考：OpenMausBot（Chief of Staff、rooms/responder rules、Auto routing、bots together）与 T3 Code（coding-agent 控制面、线程/worktree/审批/交接）。  
> 性质：产品与架构设计，不是已经全部实现的功能。

## 1. 澄清后的产品模型

**用户负责组队和任命，总管负责按需求调兵。**

```text
用户：目标是建立/修改/测试一个嵌入式工程，不是先决定“叫谁”
              │
              ▼
总管 Chief of Staff（由用户从已接入成员中任命的协调 Agent）
  理解目标 → 判定所需能力/岗位 → 选择当前在岗成员 → 建任务图/派工
              │                         │
              │                         ├─ 固件工程师：实现/构建/自测
              │                         ├─ 独立验证工程师：测试/原始证据/Verdict
              │                         ├─ 硬件工程师：引脚/电源/原理图/板级
              │                         ├─ 调试工程师：复现/根因/RTT/探针
              │                         └─ 其他按需角色
              ▼
KittyBro 确定性调度层（代码强制：岗位资格、权限、预算、依赖、设备租约、验证门）
              │
              ▼
各成员在自己的会话/worktree/台架里执行 → 产物/消息/证据回到总管与用户
```

- **不要求每个任务手动选岗位。** Task 的职责/执行成员可由总管分析后指派；用户在需要时可干预、@某成员/岗位或重新分配。
- **不让用户一次把全员拉进群聊。** 总管应该选择最小充分集合；跨硬件/软件/验证的新建项目才拉多岗位。
- 岗位不是纯粹显示头衔：用户任命成员到岗位，意味着该成员有资格接受该类工作并使用该岗位的职责/工具/交付模板。总管只能从当前在岗且具备资格的人里调度。

## 2. 总管从哪里来

### 2.1 两种角色必须分开

1. **总管 Agent（认知/规划）**
   - 是用户任命的成员，由一个强规划/工具调用 Agent 担任（例如 DSH Agent、Claude 或以后配置的模型）。
   - 看用户原始请求、当前项目卡、团队花名册、岗位目录、当前任务/预算/阻塞；决定“要谁参与、各做什么、交付什么、哪些可并行”。
   - 对用户汇总结果，必要时升级提问；不直接替代专业岗位做所有细节。

2. **KittyBro Coordinator/Scheduler（确定性代码）**
   - 不调用模型；校验总管的调度请求：目标成员是否存在/在岗、岗位能力是否允许、任务/预算/并发限制、是否同一成员自审、台架是否冲突。
   - 创建 Task/Dispatch、维护依赖 DAG/状态/队列、发送结构化消息、处理取消、失败/超时、租约与 checkpoint；负责唤醒被 @ 的人/升级给 Owner。
   - 总管不能靠一句“让所有人一起做”绕过权限/依赖/预算；所有正式工作必须变成 Task/Dispatch。

**总管不是另一个单独自研的大模型循环，而是 KittyBro 内外层中的 Chief-of-Staff 岗位 + 工具接口。**

### 2.2 总管可用的工具（设计草案）

总管只通过结构化工具/命令调度，不直接操作其他 Agent 的终端或私信界面：

```text
team.roster()                   查看成员、岗位、在岗/忙碌/离线与能力
team.roles()                    查看岗位模板/职责/不可自审等约束
task.plan(goal, acceptance)     提议任务图与所需岗位（可选先给用户预览）
task.create(spec)               创建有验收项/产物/预算的任务
task.dispatch(taskId, memberId) 派给当前在岗成员（Core 校验资格/冲突）
task.wait(taskIds, timeout)     等待结果/阻塞/提问，不阻塞 UI
message.send(to, kind, body)    结构化交接/提问/升级（不是群聊刷屏）
gate.run(taskId, kind)          请求验证门/政策检查
owner.escalate(question)        需要用户决定/补充资源/权限时升级
```

实现可先走 KittyBro 内部命令/CLI，再提供 MCP 工具；外部复制桥总管通过同一套权限检查执行，不能用“老板说全员上”绕开受管约束。

### 2.3 总管不能做的事

- 不能任命自己或撤换成员：那是 Owner 的用户职责。总管可以说“当前没有人担任独立验证工程师，请任命/补充”，由用户决定。
- 不能给自己或实现者签独立验证；不能修改岗位权限/审批阈值绕过门禁。
- 不能无上限创建成员、无限重试/群发；预算和嵌套/并发上限由 Core 强制。
- 不能把普通闲聊直接当作有约束的正式 Task；需要创建任务并记录验收/证据。
- 不能在需求不清/成本很高时盲动；可以问一个精确问题或给用户一份简短计划确认（具体阈值按配置）。

## 3. 按需求调度的规则

总管不是固定“每次都喊所有岗位”，也不是只按关键词路由；先理解目标、范围、风险，再选择最小充分团队。

| 用户请求例子 | 总管应先叫谁 | 后续按需升级/门禁 |
|---|---|---|
| “新建一个全新 STM32 工程/新板电控项目” | 需求和系统架构、硬件（如涉及板卡/引脚/电源）、固件/BSP、验证；必要时应用/控制、文档 | 先建架构/接口/验收，再并行设计/实现，再独立验证；不是所有人无序群聊。总管可先给用户看人员与任务图 |
| “只改固件中 MPU6050 初始化时序” | 固件/BSP 工程师 | 若问题涉及供电、引脚或重启波形，拉硬件/调试；代码要合并/交付时，按验证门禁再叫独立验证（轻量任务可配置简化门） |
| “给 heavy profile 跑回归测试” | 独立验证工程师 | 测试失败且有缺陷 → 总管派固件工程师修 → 验证重跑；不要一开始就拉实现者 |
| “只读分析为什么启动失败” | 调试/可靠性工程师；需要协议/板级分析时拉固件或硬件 | 只读阶段不授权写/烧录；提出最小实验，再按权限执行 |
| “改寄存器位域含义/原理图新增外设” | 硬件工程师 + 固件/BSP | 验证引脚/配置/实验证据；更新接口文档 |
| “解释一个宏定义” | 总管可直接回答，或只叫固件工程师 | 无需启动完整班组/任务图 |

补充规则：

- **显式 @成员/@岗位/@everyone 是用户覆盖**：被点名的成员优先；总管不能吞掉用户明确指令。用户没有 @ 时由总管选。
- **只读/低风险问题**：总管可自己答或叫一个最相关成员，不必为每个问题创建多任务。
- **代码修改**：实现主体通常只叫固件/BSP 工程师。独立验证属于质量门禁：是否升级为强制验证由风险、变更范围和项目政策决定，但“实现者可自行签通过”不成立。
- **验证失败**：验证者只交失败证据；总管重派实现者修复，再看是否重验证；不能要求验证者顺手改被测实现。
- **缺口/不确定**：没有合适在岗成员 → 总管升级给用户请求任命，不自动假冒某人或把工作硬塞给不匹配岗位。

## 4. 与 OpenMausBot、T3 Code 的对照

### 4.1 OpenMausBot（最接近总管模式）

已核验其公开 README/文档的产品机制：

- **Chief of Staff（MausBot）** 带 crown 位于侧栏顶部，用户把整个目标交给它：“Tell it what you want to end up with. You don’t have to say who does what.” 它把各部分分给合适 bot 并汇总回答；如果没有 bot 合适，它会创建一个并告知用户，提供 Undo。
- **Bots together**：一个 bot 可让另一个 bot 帮忙（@name）；群聊可设 Who responds（某个 bot、Everyone、Only @mentioned、Let MausBot choose）、共享 Instructions/Working folder/Members；可 “Finish together” 持续推进直到完成。
- **Decision model / Auto routing**：对未 @ 的消息，基于房间名、成员、最近消息等选择谁回答；“several members” 可让多人回答；不确定时回退房间 lead 或第一个成员。该分类/路由模型只决定谁答，不替代被选中的 bot 工作。
- **Channels/Departments**：共享上下文、成员名单、部门级暂停/设置、部门协调限制。
- 它是通用个人/团队 bot 产品，能力总结/创建者能力不是嵌入式验证、DUT/台架/实验证据治理的证明。

**借到 KittyBro：** 总管目标导向、成员描述/岗位驱动选人、@覆盖、房间/任务有明确 responder/routing、没有合适人时升级/建议、多 bot 协同汇总；但 KittyBro 要把“能否自审、设备租约、验证证据、worktree、预算”放在 Core 确定性层，不能仅靠总管提示。

### 4.2 T3 Code（受控执行面参考）

- 开源 coding-agent 控制面：Claude Code、Codex、OpenCode、Grok Build、Antigravity 等；桌面/Web/移动端共享线程；每个线程可独用 worktree，审 diff 后 commit/push/PR；签名订阅由本机已有账号提供。
- README 提到“每线程自有 worktree、审阅/提交/PR、模型中途切换、让 Claude 把任务交给 Codex”；文档有 external agents MCP/ACP、权限模式、远程访问。
- 它更偏“运行/控制/审阅-agent 线程”，不强调 OpenMausBot 式 Chief-of-Staff 从自然语言目标自主选择团队成员。

**借到 KittyBro：** 受控 thread/worker runtime、worktree/审批/diff/git 门、清晰权限、外部 agent 连接协议、性能作为一等质量。总管可以复用这些受控动作，但最终还要加嵌入式证据/设备层。

### 4.3 KittyBro 的差异定位

```text
OpenMausBot：Chief of Staff + personal/team bots + channels + routing
T3 Code：快速控制面 + threads/worktrees + provider/ACP/MCP
KittyBro：Chief of Staff + 工程岗位 + 受管/外部 worker
          + 任务/验证门 + 嵌入式工具 + 台架/硬件证据
```

不复制它们全部聊天/社交/云功能；核心是**目标 → 总管选人/建图 → 专业成员执行 → 独立验证/证据 → 人决策**。

## 5. 用户、总管、成员的权限与界面

### 5.1 用户界面

- 主界面新增“总管对话/团队频道”，用户默认对总管输入目标；用户消息右侧，总管/成员左侧。 
- 总管回复应能显示**调度卡**：选择了哪些岗位/成员、理由（例如“固件修改，只涉及 BSP”）、各自任务/状态/预算；用户可停止、改派、@指定成员、要求缩小范围。
- 团队页展示成员、用户任命的岗位、是否在岗/忙碌/受管/外部约定；可改组队，不能由总管自改。
- 私信入口用于用户找某成员单独沟通/派活；正式执行仍走 Task/Dispatch。“老板单独配活”不绕过全局预算/权限/证据门。
- 不默认显示所有成员的私聊或思维链；显示可审计任务/消息/产物/证据与需要决定的事项。

### 5.2 数据模型（修正）

```text
TeamMember { id, displayName, avatar, harnessId, connectionMode, managed, status }
RoleTemplate { id, version, title, mission, capabilities, forbidden, outputs, gates }
RoleAppointment { roleId, memberId, appointedBy=user, validFrom/To }

UserRequest { id, conversationId, authorId=user, text, projectId, createdAt }
CoordinatorPlan { id, requestId, managerMemberId, summary, rationale,
                  tasks[], requiredRoleIds[], budget, status } // 总管提案/决定
Task { id, planId, goal, acceptance[], roleId, assignedMemberId,
       inputs[], expectedOutputs[], dependencies[], budget, status, evidence[] }
Dispatch { id, taskId, memberId, roleId, attempt, cwd/worktree, capabilityToken, status }
```

关键变化：

- 用户创建的是 **UserRequest/目标**；`Task.roleId` 和 `assignedMemberId` 由总管经 Core 校验后决定，或用户显式覆盖。 
- RoleAppointment 由用户创建/修改；总管只能读并选择，不能写。
- 团队花名册/岗位版本参与路由上下文；成员名字/头像是显示，`memberId` 是稳定身份。
- 规则/计划版本化文档仍可作为公共知识，但当前阶段先服务总管/任务，不先做社交界面。

### 5.3 路由决策可审计性

每个任务保存：`requestId`、总管选择理由/证据、为什么没叫其他岗位、岗位资格、是否用户覆盖、成本预算。这样才能判断总管是否过度拉人/漏叫关键岗位；用户可反馈纠正并形成案例，不直接把一次反馈固化进角色提示。

## 6. 实施顺序（修正）

1. **总管最小闭环（下一阶段核心）**
   - 用户任命一个已接入 Agent 为总管；定义最小岗位模板并给用户任命成员（通过 Team 页）。
   - 用户对总管发请求；总管通过工具输出 `task.create/dispatch` 提案（先不自动大范围执行，显示计划卡让用户确认或小预算自动执行）。
   - Core 校验岗位/成员资格和预算；单角色任务分派到对应成员（复制桥走 inbox/reply/done）。
   - 实现固件改写任务只派固件工程师；测试任务只派验证工程师；由实际截图/日志证明路由正确。
2. **多角色并行新工程**
   - 总管可生成有依赖的任务 DAG（如架构/硬件/固件/验证），并行/串行执行；独立验证门。
3. **任务/验证闭环**
   - worktree、验证脚本适配、证据/Verdict、失败回派和预算；总管只负责选择/汇总，门禁归 Core。
4. **团队体验**
   - 成员头像/改名、私信、调度卡/通知；再考虑论坛/版本化规范。
5. **更多 Harness**
   - DSH/Codex/Claude 原生，WorkBuddy/ZCode/Trae 复制桥实测后再标兼容。

**不做：** 用户逐任务手选岗位；所有人默认 @everyone；总管凭提示词越权/自建人员/自审；纯论坛代替任务；无证据宣称多 Agent 已可用。

## 7. 参考来源

- OpenMausBot README：https://github.com/milind-soni/OpenMausBot
- Bots that work together：https://github.com/milind-soni/OpenMausBot/blob/main/apps/docs/content/docs/bots/together.mdx
- Decision model / room routing：https://github.com/milind-soni/OpenMausBot/blob/main/docs/decision-model.md
- T3 Code README：https://github.com/pingdotgg/t3code
- T3 Code docs index：https://github.com/pingdotgg/t3code/blob/main/docs/README.md
