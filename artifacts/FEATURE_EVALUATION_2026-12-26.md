# KittyBro 软件增强功能评估（2026-12-26）

版本：`0.2.0-beta.1`（本地增强，未推送 GitHub）

## 1. 结论摘要

本日软件侧非实机目标已形成可构建、可运行、可回归的版本：

- 长期记忆：session_search、写入安全扫描、stale 检测、role 便签 UI、auto_draft_event（build-diagnose/capture/verdict/manual_evidence）完成；
- 任意嵌入式工程：工程探测/能力卡/Profiles/构建命令按多生态泛化，完成 Zephyr、ESP-IDF、Pico SDK、PlatformIO + STM32 的真实样本探测与静态测试；
- 文档/图片/会话体验：安全 Markdown 渲染、代码复制、表格/任务列表/引用/链接、工程内图片受限预览/元数据/灯箱、工具卡与会话动画完成；
- 研究：直接抓取公开论文/文档/README 形成 `docs/RESEARCH_2026-12-26.md` 并映射到已落地能力与未落地边界；
- 自动化验证：Rust 27 项通过；前端 `tsc + vite build` 通过；release 运行时 CDP 冒烟通过。

**未验证/未实施的能力在下方第 5 节明确列出**，不计入完成项。

## 2. 自动测试结果

### 2.1 Rust 全量

命令：`cargo test --manifest-path src-tauri/Cargo.toml`

结果：**27 passed; 0 failed; 0 ignored**（20.18s）。

新增/相关覆盖：

- memory（6 项）：blocks 上限/冻结；证据化事实、验证、采纳、晋升、跨工程隔离；提示注入/凭据/远程脚本/不可见 Unicode 拦截；session_search 增量索引与片段；stale 变化/恢复；auto_draft_event 证据门槛/幂等/仅 draft；
- project（2 项）：PlatformIO/Arduino/ESP-IDF/Zephyr/Keil/IAR/Make 探测；真实上游样本扫描（Zephyr、ESP-IDF、Pico、PlatformIO）；
- embedded（新增 1 项 + 既有）：图片预览 magic/尺寸/越界/SVG 拒绝；build-diagnose GCC 实测；sidecar/静态验证/串口只读等；
- 原有 Core/团队/验证门 11 项继续通过。

### 2.2 前端构建

`npm run build` 通过（tsc --noEmit + vite build）：

- JS：`dist/assets/index-BII3pTLV.js` 332.69 kB（gzip 103.65 kB）
- CSS：`dist/assets/index-C8OaT98q.css` 67.86 kB（gzip 14.46 kB）
- 构建耗时约 0.45–0.47s；无新增重型 UI 依赖（仍仅 React 19）。

## 3. release 运行时冒烟（真实 Tauri WebView2，非截图伪造）

1. 现代码打包 release：`KittyBro.exe` 16,318,976 bytes，SHA256 `8D11C13B1DFD333ED000656A1DA50A1C6AC8ABCAB325507CB83AC31F9DEC9DB7`。
2. 使用独立临时数据目录启动，CDP 调用真实 Tauri 命令：
   - `memory_call create_thread` 成功创建测试帖；
   - 重新加载并点击 Rail“工程吧”：标题 `RM-JIT-RC 工程吧`、1 张帖子卡、无 inline error；
   - 打开帖子后 DOM 验证：
     - 标题 `运行测试 · Markdown 渲染`；
     - `.md-heading` = `CAN 无波形排查`；
     - 表格 2 行（含表头）；
     - 代码块内容 `int main(void) { return 0; }`；
     - 任务列表 `☑` / `☐`；
     - 引用含“提示：这是运行测试草稿。”；
     - 链接 `https://example.com/docs`；
   - `read_project_image` 读取 `src-tauri/icons/icon.png`：PNG 512×512、122,589 bytes、data URL 生成；
   - `read_project_image` 对 `../Windows/win.ini` 返回 `图片预览只接受工程内相对路径`；
3. 恢复正式数据目录启动：PID `34992`，运行正常；工程吧渲染正常，工作记忆 blocks 加载，无错误。
4. CSSOM 验证：`toolCardIn`、`toolScan` keyframes 存在；`.md-code` 相关规则 6 条。当前测试环境 `prefers-reduced-motion: reduce` 为 true，动画按设计被关闭；普通动画的视觉效果需要在非 reduced-motion 环境人工观察。

## 4. 多工程适配与性能测量

详见 `artifacts/ADAPTATION_REPORT_2026-12-26.md` 与 `artifacts/adaptation-matrix.json`：

| 样本 | sidecar 识别 | MCU | 扫描 | 耗时 |
|---|---|---|---:|---:|
| RM-JIT-RC | CMake | STM32F407IGH6 | 486 files / 41 findings | 1272 ms |
| Zephyr example-application | CMake | 未识别 | 7 / 0 | 82 ms |
| ESP-IDF blink | ESP-IDF | ESP32 | 1 / 0 | 75 ms |
| Pico SDK blink 子集 | CMake | RP2040 | 1 / 0 | 68 ms |
| PlatformIO wiring-blink | PlatformIO | uno | 1 / 0 | 69 ms |

Rust 工程卡（RM-JIT 实际运行 DOM，截图式文本摘录）：显示 `RM`、工程名 `RM-JIT-RC`、路径、`heavy`、分支 `016184a`、13 项能力地图（Git、AGENTS 契约、项目策略、任务卡、Skills、CMake Presets、CMake、Profile 构建、CubeMX、Make、固件制品、Tests、Actions）、3 个 profiles（infantry/sentry/heavy）与文档清单。泛化项目测试断言 PlatformIO env `uno/featheresp32/teensy31`、ESP-IDF/ESP32、Zephyr、Pico SDK/RP2040 等识别。

注意：以上是单次测量，不是严格 benchmark；未与修改前做同条件统计对照。

## 5. 边界与未完成项

### 5.1 实机/SDK 限制

- 未做硬件在环：串口写入、烧录、RTT/探针、板上外设验证未执行；
- 未安装 ESP-IDF、Zephyr SDK、Pico SDK、PlatformIO 平台包；上游样本未做真实固件构建/烧录，仅工程探测、配置/源码静态扫描、上下文实测；
- Pico SDK 样本是官方仓库的完整子集（完整 tar 下载被截断），不是完整 pico-examples；
- `rust-embedded/cortex-m-quickstart` 已弃用、归档仅 README，未作为 Rust 可运行样本；
- Zephyr example-application 未自动推断 MCU/board，仍需显式 board。

### 5.2 功能边界

- 未实现 embedding/向量检索、图数据库、多跳记忆链接/自动演化、LLM 自动抽取/合并、自动 Skill 提炼与自改进；
- 未实现会话自动摘要/compaction UI；
- Markdown 为轻量 CommonMark 子集（标题/列表/任务/引用/表格/围栏代码/常见内联/链接/本地图片），不是完整 CommonMark+GFM；无语法高亮；HTML 不渲染；
- 本地图片仅栅格 PNG/JPEG/GIF/WebP/BMP ≤6MB，经 base64 JSON IPC（大图内存开销较高），SVG 被拒绝；
- 安全扫描为启发式（关键词/模式/Unicode 区间），存在误报/漏报；只覆盖记忆写入文本字段，不替代完整内容安全系统；
- stale 检测基于文件 mtime（秒）+ 大小、git commit 存在性；同秒内等大小修改可能漏检；commit 只校验对象存在，不校验其树内容是否改变；
- `auto_draft_event` 是人工触发草稿，不是从 build-diagnose/capture 事件自动触发后台任务；capture 草稿摘要取最近分片；
- 团队模式本轮主要增强为共享记忆/角色 blocks/跨会话检索/验证门保持；未重写总管调度算法，也未引入无审批全自动团队；
- 未推送 GitHub、未创建 git commit（项目目录无 `.git`）；上游样本保存在 `E:\Data\kittybro-samples`，不随仓库提交。

## 6. 产物清单

- 记忆与测试：`src-tauri/src/memory.rs`、`docs/MEMORY_SYSTEM.md`
- 泛化：`src-tauri/src/project.rs`、`embedded/kittybro-embedded.cjs`、`src-tauri/src/embedded.rs`、`src/App.tsx` 能力标签/Profile
- 基础体验：`src/Markdown.tsx`、`src/MemoryView.tsx`、`src/styles.css`、`src-tauri/src/commands.rs`、`src/api.ts`
- 调研与计划：`docs/RESEARCH_2026-12-26.md`、`docs/EXECUTION_PLAN_2026-12-26.md`
- 评估：`artifacts/ADAPTATION_REPORT_2026-12-26.md`、`artifacts/adaptation-matrix.json`、本文件
- release：`release/KittyBro.exe`、`release/kittybro-agent.exe`

## 7. 追加（用户反馈后：AI 写 blocks + 真实 ESP-IDF v5.3.x 工作区）

- 用户指出 blocks 应主要由 AI 写：已新增 `propose_block` / `block_proposals` / `accept_block_proposal` / `reject_block_proposal`；AI 只能写 pending 提议（需 worker token、reason、证据、上限与安全扫描），工程吧侧栏显示待审卡片，人类点击“采纳并更新”后 memory_blocks 更新且 version+1。新增 memory 测试 1 项（memory 共 7 项，Rust 共 27 项通过）。
- 独立临时数据 release 实测（通过 WebView2 CDP）：创建 pending 提议 → 工程吧显示 1 张提议卡（84/4000、原因、证据）→ 点击“采纳并更新” → 提议清零、`project_core` 更新为 84 字符 v2、updatedBy=user、提示“当前会话快照保持不变，新会话生效”，无 inline error。
- 用户真实项目 `F:\qianrushi\xiangmu\ESP-IDF(v5.3.x)` 实测：根目录无单一 CMakeLists/sdkconfig，实为多工程工作区；Rust `scan_project` 与 sidecar 均识别为 `ESP-IDF 工作区（多工程）`，sidecar 输出 ESP32-S3、37 个子工程、1118 扫描文件、40 findings、约 2984 ms；工程卡实际显示 ESP-IDF/ESP32/多工程工作区/ESP-IDF 工作区能力与 37 个 profiles（含 00_basic/01_led/04_uart/25_1_camera），每个 profile 构建命令为 `idf.py -C "<子目录>" build`。新增 `target-esp32s3` 能力并由单测验证（前端映射为 `MCU ESP32-S3`）；project 测试 3 项通过。
- 最新 release：16,331,264 bytes，SHA256 `72C0CA7FEA8F915B4DE06C3047E9A5571CF33F603E53B400412656DD710C3D77`，运行 PID `44976`。
- 未执行该 ESP-IDF 工程的固件构建/烧录/串口操作；未安装/初始化工具链；AI 仍不直接覆盖 blocks，必须由人在工程吧采纳（这是设计上的 prompt 注入防护，不是故障）；若 AI 从未调用 `propose_block`，blocks 仍会为空白。

## 8. 追加（用户反馈：工程卡模板感、导入方式、发消息无人回复）

### 8.1 根因

- 用户从桌面导入的 `C:\Users\Administrator\Desktop\gd32f407_ball_balance` 实际为**空目录**（仅含同名空子目录，0 文件）；旧扫描器只给出通用“工程工作区”+ 缺少 Git/README 两条套话，没有明确说明空目录，导致像模板。
- 真实 GD32 工程位于 `F:\Project\26H\gd32f407_ball_balance`（Git 分支 feat/car-line-follow，Keil MDK-ARM + MDK-ARM/.uvprojx、README/ARCHITECTURE/HANDOFF/TESTING、releases 固件、tools Python 脚本、MPU6050/OLED/巡线等模块）。
- 欢迎页原先只有路径输入框，无系统文件夹选择、无拖拽处理。
- 群聊绑定外部 DSH Agent（worker-1a2ac3e0a3d-6FCK），该 worker 的 inbox 有 **23 条 pending 未拉取**；gd32 会话被置 running 后消息一直排队，外部 Agent 没运行 inbox，所以没人回复。

### 8.2 修复与实测

- `ProjectSnapshot.highlights` 专属摘要已加入工程卡；临时数据目录通过 Tauri 事件 `kittybro://project-drop` 发送真实 GD32 路径后实际打开，卡片 DOM 显示：`芯片/生态：GD32F407（GigaDevice，ARM Cortex-M4 系列）`、`构建线索：Keil MDK-ARM`、`源码规模：C 48 个 · H 90 个`、`IMU/MPU6050 · OLED 显示 · 灰度/巡线传感 · 巡线控制 · 串口 · I²C · DMA · Flash/存储 · 编码器`、README 首行 `# GD32F407 桌面稳球（BallBalance V1.0.0）`，含 5 篇权威文档；空桌面目录单测识别为“空工程目录（未发现源码）”并给空目录警告；单包装目录自动展开且披露。
- 欢迎页新增 `从资源管理器选择文件夹…`（rfd 原生 pick_folder）和拖拽覆盖层/事件监听；实测新数据欢迎页可见按钮与“也可以直接把工程文件夹拖进窗口”，Tauri 拖放事件触发打开工程。原生系统对话框的真实鼠标点击未自动化点击（会阻塞自动化），已编译接入。
- 离线兜底：消息进入外部 inbox 5 秒仍在 pending 时，Core 输出确定性工程摘要并将会话恢复 ready；启动恢复最近 30 分钟内未拉取消息。实测 gd32 会话 status 从 running → ready，日志 seq 186 为干净的 `agent.message` 本地兜底（用户原文开头），seq 187 状态说明；无写入/烧录。注意这是 **Core 本地确定性回复，不是外部 LLM**；真实 AI 回复仍需外部 Agent 运行 inbox/保持在线。
- 追加修复：启动恢复改用 `tauri::async_runtime::spawn`（避免无 Tokio reactor panic）；恢复回复提取真正用户文本（不再把 skills/outbound prompt 当首行）。

### 8.3 最终验证

- Rust 全量：**28 passed; 0 failed**（18.30s）；前端构建通过。
- 最新 release：16,462,848 bytes，SHA256 `79F10D6DFC50C8F2FB170FE764C1C068229065046C5E57733D77E540BCFAD80E`；正常运行 PID `50752`。
- 待人工确认：在真实桌面上用系统选择框打开 `F:\Project\26H\gd32f407_ball_balance`（不要打开桌面的空目录），以及真正用鼠标把文件夹拖入窗口做一次端到端体验确认；连接真实外部 Agent 后让其运行 inbox 拉取。

## 9. 追加（招聘状态不刷新、切应用弹窗关闭、开除 Agent、招聘/应聘命名）

### 9.1 根因

- `gateway/workers` 中实际已有 `宝宝 / WorkBuddy`（idle）与 `阿智 / ZCode`（idle），团队也有对应成员；外部 connect 成功。但 InviteModal 只在本地保存生成时的 invite，从未轮询 used/worker 状态，所以界面永远显示“等待宝宝接入”。
- InviteModal 挂在顶部是一个普通 React 状态；旧 backdrop 的 `onMouseDown` 会在点击遮罩时关闭，且打开状态未持久化；切换应用到 WorkBuddy/ZCode 时极易误触/丢失。
- 原没有任何删除外部 Agent 的 Tauri/Core 能力。

### 9.2 修复与实测

- 招聘文案：TeamView 顶部“招聘 Agent”，岗位动作“应聘”，Agent 页面改“Agent 招聘面”、复制指令式招聘；InviteModal 标题“招聘已有 Agent”、步骤“生成一次性招聘指令 / 把招聘指令发给 Agent / 自动到岗”、按钮“生成招聘指令 / 复制招聘指令 / 重新招聘 / 已到岗，返回团队”。
- 状态同步：新增 `pairing_invite_status`（返回 pending/connected/expired、workerId、workerName、toolName、connectedAt，不返回 token）；InviteModal 每 1.4 秒轮询，connected 时绿色“已到岗 ✓ 姓名（工具）”及员工编号，并刷新团队/Agents；invite 持久化到 localStorage；去掉背景点击关闭，仅 X/完成按钮关闭，重新打开可恢复未过期招聘。
- 开除：新增 `remove_member` + `revoke_worker`；团队页新增人才库（已招聘待命 Agent，含开除按钮），岗位卡片上的外部 Agent 也有“开除”。确认弹窗说明撤销凭证/归档收件箱/岗位空缺/不删工程与历史。仅可开除 remote-copy 外部 Agent；当前总管需先由他人接任；内置模板与受管适配器不可开除。
- 独立临时数据运行时实测（WebView2 CDP + 真实 release CLI connect）：点击“招聘 Agent”→ 弹窗文案/步骤正确；生成招聘码 `KX-NW7U-9ZYF`，pending 文案“等待 DSH Agent 执行招聘指令…”且 localStorage 已存；运行 `kittybro-agent connect --data TEMP --code ... --name "DSH Agent" --tool dsh` 成功；约 2 秒后弹窗自动变“已到岗 ✓ DSH Agent（dsh）”+员工编号 `worker-1a2b08145b6-3BHH`；触发 window blur 后弹窗仍打开、状态仍 connected；点“已到岗，返回团队”→ 人才库显示 DSH Agent 待命；点“开除”→ 确认弹窗“开除「DSH Agent」？”→ 确认后人才库清零、worker 文件清除、remote 成员为空、无 inline error。测试临时数据已清理。
- 全量 Rust：28 passed；前端构建通过。
- 最新 release：16,497,152 bytes，SHA256 `365D81814F777CCB444E93FF7935ED4298D998C4E29850BAD475163BBBB13CFA`；正常实例 PID `22768`。

## 10. 追加：像素风嵌入式公司大厅前端重设计

- 安装并验证：`modern-web-guidance@1.0.5`（GoogleChrome；全局 npm + `C:\Users\Administrator\.agents\skills\modern-web-guidance`，共 16,719,675 bytes）；安装 `motion@15.0.3`、`pixelarticons@2.4.2`、`@fontsource/press-start-2p@6.0.0`、`@fontsource/vt323@6.0.0`。
- 按 Modern Web Guidance 直接检索并读取 motion/card/dialog 指南：动画仅动 transform/opacity，动画在 `prefers-reduced-motion: no-preference` 下启用，提供显式暂停/恢复控制；工位使用 `<article>` 语义；招聘弹窗禁止背景误关。未将其它既有模态整体改写为原生 `<dialog>`，列为后续。
- 新前端：`src/OfficeView.tsx`（默认首页）、`src/office.css`（像素主题 + 工位 + 动画 + 全局覆盖）；Rail 改为公司/工位终端/招聘/工程吧；欢迎页、招聘页、招聘弹窗、工程吧、工作台同步像素材质（深海军蓝网格、2px 边框、偏移硬阴影、薄荷绿/琥珀/像素蓝配色、像素字体、像素图标）。
- 公司大厅内容：像素 Logo 与实验室标题；5 个实时统计（在岗员工/工位忙碌/待命人才/进行中任务/实验室时间）；当前工程信号条；9 个岗位工位（总管、固件/BSP、独立验证、调试/可靠性、硬件、应用/控制、发布评审、工程文档、自定义功耗调优），每工位有岗位专属标题/图标/道具/装备标签/像素机器人/显示器/桌面；员工状态=忙碌/待命中/等待应聘，取自真实 team-member/status 与任务/会话；员工实时状态名册、待命人才库、工程速报、公司价值观面板；招聘/团队/工程吧/工位终端入口真实可用。
- 运行时 CDP（正式 dev 数据，打开 `F:\Project\26H\gd32f407_ball_balance`）：默认 office 视图，h1“把工程师放进同一间实验室。”、9 个 `.workstation`、6 名真实成员 roster、岗位标签与专属元素全部渲染；点击“暂停动画”后 `.office-paused=true` 且按钮变“恢复动画”，等待 200ms 后确认，再点击恢复 false；无横向溢出。截图：`artifacts/office-lobby.png`、`artifacts/recruitment-team.png`、`artifacts/recruitment-modal.png`。
- 构建：`npm run build` 通过；JS 466.25 kB（gzip 151.63 kB，含 motion + 图标 + React）；CSS 108.01 kB（gzip 26.53 kB）。Rust 后端本轮未改动，前次全量 28 项通过。
- 最新 release：16,653,824 bytes，SHA256 `C6193812E2E1C7B4A2B41F0930BFB9753F963EB57BF170C89D66B3B056DF30DC`；运行 PID `52148`。未推送 GitHub。
## 11. 追加：Minecraft 字体与群聊协作

- 字体：安装 `@fontsource/monocraft@6.0.0`（Minecraft 风格拉丁/数字/编程字体）和 `@fontsource/unifont@6.0.0`（Unifont 像素 CJK，覆盖中文）；卸载 `@fontsource/press-start-2p`、`@fontsource/vt323`。`src/main.tsx` 导入 Monocraft 400/700 与 Unifont 400；`styles.css` 与 `office.css` 中全部字体栈替换为 `"Monocraft", "Unifont", "Microsoft YaHei UI", monospace` 风格。运行时 `document.fonts.check('12px Monocraft')=true`、`document.fonts.check('16px Unifont','中文像素')=true`，Unifont 24 个字面中已加载 23 个；截图 `artifacts/office-minecraft-font.png`、`artifacts/workbench-minecraft-font.png`。
- 复制：新增 Rust Tauri 命令 `copy_to_clipboard(text)`（`arboard 3.7.0`，`default-features=false`）并注册到 `invoke_handler`；`api.copyToClipboard` 封装；前端 `copyText` 优先调用原生剪贴板，再退回 `navigator.clipboard.writeText` 与 `execCommand('copy')`。临时数据 CDP 实测点击消息“复制”后 toast 为“已复制消息原文”。
- 引用：`EventRow` 新增 `MessageActions`，用户与助手消息显示“复制 / 引用 / 转发到工程吧”；引用打开输入框上方 `.composer-quote`（作者、#seq、时间、截断预览、取消按钮）；发送时 `send()` 将引用拼为 Markdown blockquote 前缀并随消息提交；切换会话清理 quote。CDP 实测引用卡片显示“引用 你 / #191 · 12:07:52”。
- @ 提及：`Markdown.tsx` 的 inline parser 识别 `@名字/岗位` 并输出 `.md-mention`；输入框支持直接输入 `@` 触发候选列表，或点“@ 提及”按钮；候选来自真实团队成员（排除内置占位）与岗位 shortTitle；选中后插入 `@名字 ` 并定位光标；CDP 实测候选包含 KittyProbe、Claude 工程师、宝宝、阿智、大肥鱼、总管、固件/BSP 等，选中后 textarea 值为 `@阿智 `、候选关闭。说明：群聊路由逻辑保持不变——用户消息仍由总管接收，@ 提及用于明确指代成员/岗位并在消息中高亮，总管据此决定派工；未伪造直派成员。
- 转发到工程吧：消息操作调用真实 `api.memoryCall("create_thread", {root, scope:"project", board:"general", title:"群聊转发 · 任务标题", body, tags:["群聊转发","任务协作"], source_kind:"group_chat", source_ref: sessionId#seq})`；正文保留来源会话类型、作者、时间、事件 #、原文与“未做真实性验证”标记。临时数据（复制自 dev 数据）实测 toast “已转发到工程吧 · T-1a2b0d26d7f1”，`memory_call list_threads` 查到对应 thread（board=general，source_kind=group_chat，正文含原文）。
- 修复：Node 补丁时 Composer 的 textarea/工具条一度位置错误，已用完整 JSX 重建并复测：textarea 存在、占位符正确、单一工具条；修复 @ 插入丢失 @ 的 bug。截图 `artifacts/chat-collaboration.png`（引用卡片、@候选、消息操作、Minecraft 字体）。
- 测试与构建：`npm run build` 通过（JS 471.34 kB / gzip 153.48 kB）；`cargo check --release` 通过；`cargo test` 32 passed / 0 failed（15.84s）；`scripts/package.ps1` 成功。最新 release：17,806,848 bytes，SHA256 `ECC057AA5AAC40FB8748F8C66C9C374065A28CD81DBB5D6FECE397584336280A`；正常 dev 实例 PID `46032`（已打开真实 GD32 工程并停留公司大厅）。未推送 GitHub。