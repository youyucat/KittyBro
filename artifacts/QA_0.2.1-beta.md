# KittyBro 0.2.1-beta 前端回归与发布检查

日期：2026-12-26 · 平台：Windows x64 · Tauri 2 / React 19 / Vite 7

## 自动与构建检查

- `npm run build`：通过（TypeScript `tsc --noEmit` + Vite）。
- `cargo test --manifest-path src-tauri/Cargo.toml`：**32 passed / 0 failed**（19.54s）。
- `cargo check --release`：通过。
- 版本：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`Cargo.lock`、`package-lock.json` 均为 `0.2.1-beta`；Rail 页脚显示 `v0.2.1-beta`。
- 最终 release：`KittyBro.exe` 17,807,360 bytes，SHA256 `4CE041796AA0F0BDEFAE06BD078E13F78923223DE8E743D68476794FA9473D10`。

## 真实运行回归（release + 临时数据副本，不污染真实 dev 数据）

### 欢迎页（空数据，1480×940）
- 标题与打开/选择文件夹按钮渲染正常；2 个可见按钮均有可访问名称，图片均有 alt。
- 无横向溢出、无控制台异常/错误日志；Monocraft 与 Unifont（中文）均加载成功。
- 截图：`artifacts/qa-welcome-0.2.1.png`。

### 公司大厅（1480×940 与 1100×820）
- 默认视图正确显示 h1「把工程师放进同一间实验室。」、9 个岗位工位（`.workstation`）、6 名真实成员名册。
- 暂停动画 → 再恢复：`.office-paused` 状态与按钮标签正确切换；`prefers-reduced-motion: reduce` 下 `.pixel-logo .logo-led` 的 `animation-name` 为 `none`。
- 24 个可见按钮全部有可访问名称；图片 alt 正常；页面无横向溢出；1100 宽下自动变为更少列但工位完整。
- 注：像素装饰件（Logo 指示灯、芯片引脚）有意伸出父盒 5px，严格位于场景内部，不造成页面溢出或裁切。
- 截图：`artifacts/qa-office-0.2.1.png`、`artifacts/qa-office-1100-0.2.1.png`。

### 工位终端 / 群聊（1480×940）
- 群聊读取 13 条事件，21 个消息操作按钮；无横向溢出、无运行时异常；页面版本显示 `v0.2.1-beta`。
- 复制：toast「已复制消息原文」（Rust `copy_to_clipboard` / arboard 可用）。
- 引用：显示引用卡片，点击取消后卡片消失。
- @ 提及：弹出 12 个真实候选（含 `@阿智`、`@固件/BSP` 等），选中后输入框为 `@阿智 `，弹层关闭。
- 转发到工程吧：toast「已转发到工程吧 · T-1a2b0dea5301」；`memory_call` 创建真实 thread。
- 修复回归：侧栏项目名 `gd32f407_ball_balance` 单行完整显示（12.5px），分支 `feat/car-line-follow` 与 `profile · default` 完整显示，`.side-tools` 不再溢出（scrollWidth 239 = clientWidth 239）。
- 截图：`artifacts/qa-workbench-0.2.1.png`、`artifacts/chat-collaboration.png`。

### 招聘 / 应聘 / 调岗 / 弹窗
- 1480×940 与 1920×1014：9 张岗位卡片；宽屏下头部与卡片网格式居中，最大宽度 1280px，左右边距约 282/291px，无横向溢出；3 列布局。
- 招聘弹窗：标题「招聘已有 Agent」；`.invite-fields` scrollWidth 628 = clientWidth 628，输入框不再越界；关闭按钮 `aria-label="关闭招聘弹窗"`。
- 其他弹窗均检查无未命名按钮、无表单横向溢出：应聘「总管」、编辑成员形象、开除「大肥鱼」？、添加自定义岗位。
- 调岗（实测临时数据）：在「硬件」岗位点击应聘，候选列出 `阿智`（标签「从 固件 / BSP 调岗」）、`KittyProbe`（从功耗调优）、`Claude 工程师`（从调试/可靠性）、`宝宝`（从独立验证）等；`大肥鱼`（总管）显示为禁用并提示「总管需先接任」。点击阿智后 `list_team` 返回：阿智 roleId=`hardware`、roleTitle=`硬件`；原 `firmware_bsp` 岗位不再有真实成员（自动释放）。
- 后端测试覆盖：`member-demo` 先到自定义岗位，再调岗到 `firmware_bsp` 成功，旧自定义岗位释放；当前总管直接被调离返回「当前总管不能直接调离…」。
- 截图：`artifacts/qa-team-wide-0.2.1.png`、`artifacts/qa-invite-0.2.1.png`、`artifacts/qa-team-0.2.1.png`、`artifacts/qa-memory-0.2.1.png`。

### 工程吧
- 线程列表与详情打开正常（1 条线程、详情区出现）；无横向溢出；无未命名按钮/无运行时错误。

## 结论与边界

- 发布候选在以上所有视图、交互、弹窗、字体、宽屏/窄窗与 reduced-motion 检查中 **无阻断性前端问题、无控制台异常**。
- 本轮未进行真实硬件串口/烧录与外部 Agent 在线服务的端到端联调；相关按钮仍走真实 Tauri API，不包含伪造成功。发布物为 Windows x64 构建。