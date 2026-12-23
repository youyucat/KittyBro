# Changelog

本项目遵循语义化版本（预发布版本带 `-beta.N` 后缀）。

## [0.1.0-beta.1] - 2026-12-23

首个公开测试版（Windows x64，未签名安装包）。

### 新增与核心能力
- **嵌入式工作台**：串口终端、实时示波器/内存/RTT 调试、构建与烧录、工程识别与配置、多工具链检测。
- **AI Agent**：工具调用循环、执行计划（实时更新 + 自动收尾）、只读子代理、长期记忆（用户/工程分层）、Skills、Hooks、MCP、Web 搜索/抓取（Bing + GitHub API + DuckDuckGo 兜底）。
- **代码编辑与预览**：精确 `edit_file/write_file` + 自动备份恢复；右侧分栏文件预览（多标签、Markdown 渲染/源码切换、代码行号与高亮、拖动调宽、自动刷新）；时间线红绿 `+/-` 改动记录，点击打开预览。
- **Git / GitHub**：分支切换/worktree、`git_status/git_diff/git_commit`、GitHub 账号管理（仓库列表/新建/克隆打开/发布/推送/拉取/账号专属提交署名与克隆目录）。
- **GitHub 登录**：默认使用 **Device Flow（设备验证码）**，内置公开 Client ID，普通用户无需创建 OAuth App；保留高级自建 OAuth App 网页授权与 PAT 登录。
- **上下文与统计**：会话累计 Token / 缓存命中 / 步数 / 耗时统计；上下文占用按最近一次请求的 `prompt_tokens` 计算；实时推送运行中用量；无 usage 时按字符估算并标注。
- **性能与稳定性**：`run_command` 改为异步非阻塞、流式 IPC 批量推送、会话落盘防抖、消息组件 memo 化与流式更新节流、工具结果按上下文预算压缩、重复读取拦截、`search_text` 自动识别 `|` 正则、`git_diff/git_status` 只读缓存。
- **外观与扩展**：玻璃 UI、自定义图片/视频壁纸（含 Wallpaper Engine 本地扫描）、本地插件系统（DSH 静态资源/壁纸有限兼容）、模型思考强度动效与上下文长度设置。

### 开源发布准备
- 添加 MIT License、README、SECURITY、CONTRIBUTING、CHANGELOG。
- 包名与版本更新为 `kittybro@0.1.0-beta.1`；清理可见的 EmbedAgent 旧品牌残留（保留旧数据迁移逻辑）。
- 新增 GitHub Actions CI / Release 工作流与 `.gitignore`（忽略依赖、构建产物、原生 target、日志与本地数据）。

### 已知限制
- 仅 Windows 10/11 x64；安装包未签名；暂无自动更新与崩溃上报；中文界面。
- DSH 插件仅有限兼容（静态资源/壁纸提取等），不保证全部第三方 DSH 插件可用。
- 模型兼容性、推理参数与提示缓存行为取决于所接入的 OpenAI 兼容服务。
- 旧版本未持久化的历史轮次 Token 用量无法追溯补全。
