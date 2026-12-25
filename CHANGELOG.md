# Changelog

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