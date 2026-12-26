# Changelog

## 0.2.1-beta — 2026-12-26

- **像素风嵌入式公司大厅**：默认首页改为公司大厅，9 个岗位工位、像素机器人/外设/示波器/芯片/文档等岗位元素，实时员工状态名册、人才库、工程速报、实验室时钟；Custom roles 映射到通用工位；等待应聘的工位显示虚线空位。
- **Minecraft 风格字体**：拉丁/数字/代码使用 Monocraft 6.0.0，中文使用 Unifont 6.0.0；移除 Press Start 2P / VT323；全站字体栈统一，包含公司大厅、招聘、工位终端、工程吧、欢迎页与弹窗。
- **群聊协作**：消息操作新增复制（Rust `copy_to_clipboard` + arboard 原生剪贴板 + 前端回退）、引用（引用卡片与 Markdown 引用块）、@ 提及（成员/岗位候选、插入 `@名字`、气泡高亮）与转发到工程吧（真实 `memory_call create_thread`，保留来源会话/事件/作者/时间并标注未验证）。
- **员工调岗**：修复员工占岗后只能开除的问题。打开目标岗位的“应聘”，即可从其他岗位员工中选择；后端 `replace_role_agent` 调岗时自动释放原岗位。当前总管需先由另一位 Agent 接任总管后才能调离；内置模板/受管适配器仍不可被开除。
- **宽屏与排版修复**：招聘页在 1920 宽屏下居中显示（最大 1280px）；侧栏项目名/分支/profile 完整换行不裁切；招聘表单输入框适配像素字体宽度；图标关闭按钮补 aria-label；toast 增加 `role=status`/`aria-live`；动画仅在 `prefers-reduced-motion: no-preference` 下启用，并提供暂停/恢复。
- 验证：`npm run build` 通过；`cargo test` 32 passed / 0 failed；全视图 CDP 回归通过（公司大厅/工位终端/招聘/应聘/新增岗位/编辑形象/开除确认/工程吧/欢迎页），无运行时异常、无横向溢出；调岗实测固件/BSP 阿智 → 硬件成功；当前总管调岗被阻止。最终本地 release：17,807,360 bytes，SHA256 `4CE041796AA0F0BDEFAE06BD078E13F78923223DE8E743D68476794FA9473D10`。发布到 GitHub main + tag/release `v0.2.1-beta`。
## Unreleased（本地增强，基于 0.2.0-beta.1）
- 外部 Agent 真实应答修复：移除“5 秒未拉取就本地兜底并移入 expired”的假回复路径，收件箱消息持久保留；新增 `auto_runner.rs`，检测到 pending 消息时为同一外部 Agent 工具启动无界面 CLI（DSH headless 复用桌面已配的 opencode-go 凭据引用；ZCode `-p` 自动设置内置 provider 路径；WorkBuddy 使用自带 CodeBuddy CLI，认证由本机 CLI 登录态/`KITTYBRO_WORKBUDDY_API_KEY` 提供，当前桌面加密登录态尚未打通），由真实 Agent 自行调用 `inbox → reply → done`，失败显示真实诊断并解锁会话。`kittybro-agent connect` 的 inbox 建议等待改为 60 秒；Rust 全量 31 项测试通过（auto_runner 新增 3 项）；最终发布版端到端实测 DSH 与 ZCode 均在约 27 秒内完成真实 `inbox/reply/done`、会话 completed、收件箱 delivered、运行器 exit 0。最终本地 release `KittyBro.exe` SHA256 `A7B3A9A69C0180BDE18D5F7C15CD383D3396A13704D749724618348677533E40`。
- 前版兼容注册表从 17 项扩展到 **31 项**（25 可用、6 明确阻塞）：新增 `toolchain_doctor`、`probe_list`、`target_info`、`target_memory`、`firmware_doctor`、`ioc_inspect`、`ioc_plan`、`schematic_review`、`build_plan`、`facts_read` 等 14 项。
- `probe_list` 接入真实 serialport 枚举；`toolchain_doctor` 真实检测本机 43 项工具链（本机 13 项可用）；`firmware_doctor` 对 RM-JIT-RC 真实通过 7 项体检；`ioc_plan` 生成只读 `.ioc` 变更计划；`build_plan` 自动识别构建配置。
- Core `embedded_context_brief` 自动附加工具链可用性/缺口、固件体检摘要与构建计划，注入总管和岗位 brief。
- 写入/在线依赖工具 `diagnose_build`、`register_read`、`flash_firmware`、`ioc_apply`、`ioc_restore`、`facts_write` 明确阻塞，不伪造成功。
- 新增深度调研报告 `docs/EMBEDDED_CAPABILITY_RESEARCH.md`；自动测试 15 项通过。
- 高频体验强化：新增 `build-diagnose`（构建失败结构化诊断：类别/文件行号/hint/next、超时终止）与 `parse-build-log`；人类 `/build` 卡片失败时自动显示结构化诊断。`legacy-tools-list` 默认精简，`full:true` 才返回完整 schema；Core brief 精简为高频工具。普通 GCC 夹具回归通过，自动测试 16 项。
- 软件响应优化：首次嵌入式上下文从约 16s 串行探测改为约 0.5s 快速静态首轮 + 后台预热完整摘要；缓存 TTL 180s/stale-while-revalidate/并发刷新去重；完整 brief 并发执行 toolchain/firmware/build_plan；`toolchain_doctor` 10 分钟跨进程缓存（`refresh:true` 强制刷新）；`build-diagnose` 增加 `firstCause` 与 `clusters` 根因聚类。
- 软件极限优化二：`legacy-tools-list` 元数据不再打开工程，实测 1531ms → 约 110ms；`detectToolchains` 增加 60s 磁盘缓存；Tauri 静态/只读工具改走常驻 warm sidecar 且 registry 进程内缓存 60s；`EmbeddedRuntime` 改为每会话独立锁避免串口轮询被长工具调用阻塞；新增 3 个语义工具（`semantic_query`、`impact_analysis`、`active_implementation`，无 clangd/编译库时低置信度正则降级，不写源码树），兼容层共 34 项（28 可用、6 阻塞）。Rust 测试 16 项通过。
- 项目长期记忆与工程吧 MVP：SQLite（WAL/FTS5）分域记忆库；有界 working memory blocks + 会话冻结快照（注入总管/岗位 prompt）；证据化 facts + 有效时间/替代链；AI CLI `memory` 只读或 propose（强制 draft+project+token，且必须带证据）；Tauri `memory_call` + 工程吧 UI（发帖/回复/采纳/验证/提升/block 编辑）；任务人审 accepted 自动生成 draft 帖与 draft fact（带证据，不自动 verified）；新增 memory 测试 2 项，Rust 共 18 项通过。详见 `docs/MEMORY_SYSTEM.md`。
- 记忆安全/检索收尾：session_search 增量索引 logs/*.jsonl（FTS5，返回真实消息）；写入安全扫描（prompt injection / 凭据 / 远程脚本 / 不可见 Unicode）；stale_check 文件 mtime+size/commit 检测、stale 退回默认检索、重验证恢复并刷新基线；role:<id> 便签 UI；新增 memory 测试 3 项；memory CLI 支持结构化参数（--query/--fact-id/--title/--claim/--evidence/--args-file/--args-stdin）。memory 测试共 5 项。
- 多工程泛化：project.rs 增加 ESP-IDF/ ESP32 / Zephyr / Pico SDK / RP2040 / Arduino / IAR / Make / Rust 嵌入式 / STM32CubeIDE 检测与 PlatformIO env profiles；sidecar project-context 接入前版 detectProject 并输出工程类型/MCU/构建命令；能力地图/Profile 按生态预填构建命令。下载 Zephyr example-application、ESP-IDF blink、Pico SDK blink 子集、PlatformIO wiring-blink 做真实探测与静态扫描；新增 project 测试 2 项；详见 `artifacts/ADAPTATION_REPORT_2026-12-26.md`。
- Markdown / 图片 / 会话体验：`Markdown.tsx` 安全轻量渲染（表格、代码块复制、列表、引用、链接、任务列表、无 HTML 注入）、memo 化；消息/工程吧/文件预览接入；Tauri `read_project_image` 只读工程内栅格图片（≤6MB、magic 校验、尺寸、base64）与越界/SVG 拒绝，前端图片灯箱；事件 content-visibility、工具卡入场/忙碌扫描线/串口分块动画 + reduced-motion；新增 embedded 图片预览测试 1 项。
- 自动沉淀扩展：`auto_draft_event` + 构建面板/串口采集面板草稿按钮（强制证据、build_passed=true、去重、仅 draft）；新增 memory 测试 1 项；调研报告 `docs/RESEARCH_2026-12-26.md`。
- AI 写 blocks：新增 memory_block_proposals 表与 `propose_block` / `block_proposals` / `accept_block_proposal` / `reject_block_proposal`；CLI `--label/--content/--content-file/--reason`；工程吧侧栏 pending 提议卡片（原因、证据、版本变化提示、采纳/拒绝）；新测试 1 项（memory 共 7 项）。
- ESP-IDF 多工程工作区：`project.rs` 识别 esp-idf-workspace，子工程转 profiles、警告给出 `idf.py -C <子工程> build` 与 export.ps1 提示；App 能力标签/Profile 构建命令支持；sidecar project-context 返回工作区/MCU/子工程；真实项目 `F:\qianrushi\xiangmu\ESP-IDF(v5.3.x)` 实测 37 子工程、ESP32-S3、1118 文件/40 findings/约 2984ms；新增 project 工作区测试。
- 用户反馈修复：工程卡新增 highlights 专属摘要（GD32F407/Keil MDK-ARM/48 C·90 H/IMU·OLED·巡线·编码器等实测 GD32 项目），空目录识别 + 单包装目录自动展开，GD32/STM32/Keil/Python-tools/releases 文档增强；原生文件夹选择 rfd + Tauri 拖拽事件和覆盖层；外部 Agent 未拉取时 5 秒离线兜底回复+最近未拉取消息启动恢复；修复启动恢复使用错误 runtime 的崩溃与兜底文本误取 outbound prompt；Rust 28 项通过，release `79F1...D80E`。
- 招聘/应聘/开除：`pairing_invite_status` Tauri 命令（pending/connected/expired + worker 信息）、`revoke_worker`、`remove_member`；InviteModal 1.4s 轮询 + localStorage 持久化 + 去掉背景点击关闭；文案统一改为招聘/应聘/招聘码/招聘指令/到岗；TeamView 人才库、应聘按钮、开除确认弹窗；开除撤销 worker 并移出团队（总管需先由他人接任，内置/受管适配器不可开除）。运行时实测 pending→CLI 招聘→connected→blur 后弹窗仍在→到岗返回团队→人才库→开除成功且 worker/成员清除；Rust 28 项通过；release SHA256 `365D81814F777CCB444E93FF7935ED4298D998C4E29850BAD475163BBBB13CFA`，PID 22768。

## 0.2.0-beta.1 — Tauri 2 重写版（首个公开 beta）

### 架构
- 桌面壳从 Electron 切换为 Tauri 2（Rust/Tokio Core + React 19/TypeScript/Vite）。
- 保留任务、群聊、总管派工、DAG 方案、问题单/升级、Skills、受管 worktree、冻结提交、独立验证证据、Verifier Verdict 与人审接受。

### 嵌入式核心
- 迁入前版 MIT 静态内核为 `embedded/kittybro-embedded.cjs` sidecar：芯片库（111 项）、SVD、ELF、HardFault、外设计算、静态检查、CubeMX `.ioc`/DTS 解析、工程上下文与 `embedded-static` 验证适配器。
- 前版兼容注册表：17 个静态工具（15 个真实可用；`diagnose_build`、`register_read` 明确标为后端待接入）；附加 AI CLI `embedded-tool`。
- 对话内工具卡：`/serial`、`/rtt`、`/build`、`/flash`；AI 可用 `kittybro-agent panel` 打开同一卡片。静态工具箱弹窗与 `/embedded` 假入口已移除。
- 真实串口：枚举、打开、波特率、实时接收、文本/HEX 发送、关闭；串口持续采集自动落盘到 `<数据目录>/captures/<panelKey>/`（`serial.log`、`serial.ndjson`、`meta.json`）；切换会话/卸载面板不停止，AI 通过 `kittybro-agent capture` 只读实时日志尾部。
- 能力地图、Profile、权威入口均改为真实可点击：打开对话内工具卡或只读文件预览，选中高亮同步切换。

### 已知边界
- RTT 真实后端/探针会话尚未迁移（面板壳明确标注“后端待接入”）。
- 构建/烧录目前是通用命令控制台，不是前版专用固件引擎/烧录工具链。
- 前版其余工具与 `vendor/dsh-firmware` 固件引擎仍在后续版本适配。

- 像素公司大厅前端重设计：安装 modern-web-guidance 1.0.5（全局 + skill）并检索 motion/card/dialog 指南；安装 motion 15.0.3、pixelarticons 2.4.2、Press Start 2P、VT323；新增 `OfficeView.tsx` 与 `office.css`，默认进入公司大厅，9 岗位专属像素工位/机器人/显示器/外设道具/实时名册/人才库/工程速报；员工状态由真实团队与任务会话推导；提供暂停/恢复动画并尊重 reduced-motion；全局像素主题覆盖招聘、应聘、工程吧、工作台、欢迎页与弹窗。默认视图改为 office，Rail 改为 公司/工位终端/招聘/工程吧。运行时验证 9 工位、6 名真实成员名册、暂停→恢复状态切换、无横向溢出；截图 `artifacts/office-lobby.png`、`recruitment-team.png`、`recruitment-modal.png`。release SHA256 `C6193812E2E1C7B4A2B41F0930BFB9753F963EB57BF170C89D66B3B056DF30DC`，PID 52148。

- 字体换成 Minecraft 风格：Monocraft 6.0.0（拉丁/数字）+ Unifont 6.0.0（中文像素字形），移除 Press Start 2P、VT323；全部 CSS 字体栈更新，实测 Monocraft 与中文 Unifont 加载成功。
- 群聊消息操作：复制（新增 Rust `copy_to_clipboard`，arboard 系统剪贴板，含浏览器回退）、引用（引用卡片 + 发送 Markdown 引用块）、@ 提及（@ 按钮/直接输入 @，真实成员与岗位候选列表，插入 `@名字`，气泡中高亮）、转发到工程吧（真实调用 `memory_call create_thread`，board=general，source_kind=group_chat，保留来源会话/事件/作者/时间并标记未验证）。修复 Composer 中 textarea/重复工具条结构。临时数据实测复制成功、引用卡片、@阿智 插入、转发得到 T-1a2b0d26d7f1 工程吧帖子；Rust 测试 32 passed；release SHA256 `ECC057AA5AAC40FB8748F8C66C9C374065A28CD81DBB5D6FECE397584336280A`，PID 46032。