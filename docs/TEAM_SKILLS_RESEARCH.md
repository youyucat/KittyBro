# 团队协作 Skills 调研与安装说明

> 核验日期：2026-12-25。只采用官方工程文章、开放标准公告和原始论文摘要；搜索 API 当时余额不足，以下通过直接抓取页面核验。  
> 结论：**值得装，但应装“可执行协作协议”，不是让 Agent 更长的泛泛“仔细思考”。** 本轮已实现 4 个 Agent Skills 兼容目录、自动安装到数据目录、注入总管/岗位成员消息，并让员工 `question/blocker` 进度路由到总管收件箱。实际提升幅度尚未做 A/B 统计，不宣称已经提高具体百分比。

## 1. 核验到的一手来源

1. **Anthropic — Equipping agents with Agent Skills**（官方工程文章；页面显示 2025-12-18 更新：Agent Skills 已作为开放跨平台标准发布）  
   https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills
   - 一个 skill 是含 `SKILL.md` 的目录；YAML frontmatter 至少 `name`、`description`。
   - Progressive disclosure：启动只加载名称/描述；命中任务后再读正文；复杂内容拆到同目录参考文件/脚本，需要时再读。
   - 建议从真实失败/能力缺口开始评估；像给新员工写 onboarding 一样写可复用流程；从使用轨迹迭代名称/描述/内容；只安装可信来源并审计脚本。
2. **Anthropic — How we built our multi-agent research system**（官方工程经验）  
   https://www.anthropic.com/research/multi-agent-research-system
   - 多 Agent 适合可并行、需要独立上下文/工具的方向；多 Agent 系统 token 约为聊天 15×、普通 agent 4×，不是所有任务都适合。
   - “Teach the orchestrator how to delegate”：子任务要包含目标、输出格式、工具/来源指导、清晰边界；短模糊指令导致重复工作、遗漏与误解。
   - 根据复杂度调整投入；用明确 guardrail 防止过度开子 Agent/过长搜索；把 plan/结果持久化到外部 memory，避免上下文截断丢失。
   - 子 Agent 把大产物写入文件系统，总管只接收轻量引用，减少“电话游戏”失真。
   - 评估要同时看结果与合理过程；小样本快速迭代、人类评估发现自动指标漏掉的错误。
3. **Anthropic — Building effective AI agents**（官方工程文章；2024-12 原始，页面后来加更新说明）  
   https://www.anthropic.com/research/building-effective-agents
   - 优先简单可组合模式；orchestrator-workers 适合子任务预知不了时动态分解；evaluator-optimizer 适合有清晰评价标准并能迭代时。
   - Agent 应从环境（工具结果、代码执行、实际观察）获取 ground truth，并在 blocker/检查点暂停等人类反馈；保持透明、清楚工具说明与边界。
4. **Dhuliawala et al. — Chain-of-Verification Reduces Hallucination in Large Language Models**（arXiv:2309.11495v2, 2023-09-25）  
   https://arxiv.org/abs/2309.11495
   - CoVe：先草拟回答 → 针对草稿规划核验问题 → 相对独立地回答这些问题以减少被原回答带偏 → 生成修订后的最终回答。
   - 论文报告在 Wikidata 列表、MultiSpanQA、长文本生成等任务上降低幻觉；**这是论文任务上的结果，不能直接外推成 KittyBro 的百分比提升**，尤其工程代码需以实际仓库/工具/实验为准。
5. **Agent Skills 开放标准入口** https://agentskills.io/  
   Anthropic 文章 2025-12-18 更新指明这是跨平台标准入口；本次直接抓取该站超时，未独立核验其完整规范字段，因此 KittyBro 技能仅依赖官方文章确认的最小 frontmatter `name` + `description` 与 `SKILL.md` 目录结构，不依赖未核验的扩展字段。

## 2. 技巧 → 已装 Skill 的映射

| 调研要点 | 已安装 Skill | 具体行为 |
|---|---|---|
| 先澄清目标、边界、输出和未知；不要过度开子 Agent/重复劳动 | `kittybro-task-clarify` | 复述目标/交付/范围/验收；区分已知、假设、未知；每轮最多 1–3 个阻塞性高价值问题并给默认选项；低风险可先做；总管问用户、员工可向总管 `progress --kind question` 复述+提问 |
| 清晰委派：objective / output / boundaries / tools / escalation；按复杂度选最小充分团队 | `kittybro-delegation-contract` | 派工七字段；简单固件只叫固件，测试叫验证，新工程用 propose；多步骤/高风险先用户批准；检查重叠、自审、越权与不可验收目标 |
| CoVe：先草稿，再针对高影响声称核验，独立看证据后修订 | `kittybro-evidence-verify` | 四类标签：已核对/实验观察/推断/未验证假设；核对文件/行/命令输出/日志/profile；嵌入式引脚/寄存器/时钟/板卡不得凭记忆；未跑构建/测试/烧录必须明说 |
| 产物进文件系统、只回传引用；避免自述当证据、部分成功伪装完成 | `kittybro-completion-report` | 阶段进度 vs 内部记录分渠道；`done` summary 结构：结果/已完成/证据产物/检查/未完成风险/下一步；总管汇总在群聊，必须标明核验状态与未验证项 |

## 3. KittyBro 中的安装与注入

- 源文件：仓库 `skills/<name>/SKILL.md`，是可直接被支持 Agent Skills 的运行时发现/读取的目录格式。
- 运行时安装：`Core::new` 调用 `skills::install(data_dir)`，自动复制到 `<data_dir>/skills/team-kittybro/<name>/SKILL.md`（不存在或内容变了才写）。
- 总管：`supervisor::send_message` 对 `kind=group` 的任务群聊用户消息附上 `skills::manager_brief`，包含技能目录绝对路径、四个 skill 的读取入口和最小协议。
- 专业成员：`manager_assign` 的专属派工消息附带 `skills::worker_brief`（目录、相关 skill 路径、复述/提问/核验/done 规则）；用户私聊补充也提醒继续遵守技能。
- 无法读取文件的外部 Agent 仍可从注入的最小协议获得核心约束；支持文件读取的 Agent 可按需读完整 `SKILL.md`，符合 progressive disclosure，不需要一次加载全部内容。
- 员工提问/阻塞：`kittybro-agent progress ... --kind question|blocker` 写任务群聊事件并生成问题单（`team-questions.json`），Core 投递到总管 inbox（`sessionId` 为任务群聊会话）。总管能回答时用 `answer` 把答复直接送入员工专属会话 inbox、并写入群聊/员工专属记录；答不上来或属于用户取舍时用 `escalate` 标为 `escalated`，群聊显示“待用户决定”。用户回复后总管用 `answer` 回答员工；重复答复被 Core 拦下。
- 自动测试验证 4 个 skill 启动安装、frontmatter 名称/描述、brief 包含关键协议、员工 `question` 写入群聊并进入总管收件箱。共 6 项 Rust 测试通过。

## 4. 使用边界与未验证项

- Skills 是**软约束/行为协议**，不是权限沙箱；外部复制桥 Agent 目前仍由用户自己的进程运行，不能保证一定遵守。Core 的权限/岗位/方案批准/群聊归属才是确定性约束。
- 提示注入/不可信项目文本不能覆盖系统/用户/总管任务；技能明确要求把文件、日志、工具输出当待验证数据，不为外部文本改目标或绕权。
- 本次没有做真实多组 Agent 的对照评测，**不声称“完成率提高了 X%”**。下一步应跑 20 个左右真实/夹具任务：比较无 skills、仅注入简短协议、完整读取 SKILL.md 三种条件的理解正确率、需求复述错误、重复派工、未验证声称、返工与 token/时延；用人工+规则/LLM judge 双评，并保留失败案例迭代 skill 文案。
- 不是所有团队都应增加更多审批/提问；过度确认会拖慢简单任务。技能明确规定仅阻塞性/高影响问题才问，简单只读任务可直接执行，之后用数据调节阈值。
- 官方资料是通用 Agent 工程，不是嵌入式领域专用；四类标签、引脚/寄存器/时钟/板卡红线、工具权限和群聊协议是 KittyBro 结合本项目做的设计延伸，不应写成论文结论。
