<p align="center">
  <img src="public/icon.png" width="128" alt="KittyBro icon" />
</p>

<h1 align="center">KittyBro · 小猫工程师</h1>

<p align="center">
  面向嵌入式开发者的桌面 AI Agent 工作台：让 AI 像工程师一样读工程、改代码、编译、烧录、调串口、查资料。<br/>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-lightgrey.svg" />
  <img alt="Version" src="https://img.shields.io/badge/version-0.1.0--beta.1-orange.svg" />
  <img alt="Status" src="https://img.shields.io/badge/status-beta-yellow.svg" />
</p>

> **当前版本：`v0.1.0-beta.1`（首个公开测试版）**  
> 仅提供 Windows 10/11 x64 安装包，未做代码签名，Windows SmartScreen 可能提示“未知发布者”，请核对 Release 页的 SHA256 校验值后安装。

---

## KittyBro 是什么

KittyBro 是一个基于 Electron + React + TypeScript 的桌面端嵌入式 AI 工作台。它不绑定某个固定工程，而是通过内置工具让 AI Agent 直接理解并操作你的嵌入式项目：

- 识别 Keil / IAR / CMake / PlatformIO / ESP-IDF / Zephyr / Arduino / Makefile 等工程；
- 读写源码与配置、定位函数/中断/寄存器/引脚、分析链接脚本/向量表/栈/内存；
- 编译、构建诊断、烧录（高风险操作需确认）、串口收发与实时波形观测；
- Git 分支 / worktree / 提交，以及 GitHub Device Flow 登录后的仓库克隆、推送、拉取；
- 带长期记忆、执行计划、子代理、技能（Skills）、Hooks、MCP 与插件系统的完整 Agent 体验。

## 核心特性

### 嵌入式工作台
- **串口终端**：HEX/文本收发、时间戳、过滤、自动滚动、日志保存与最近输出回放。
- **构建与烧录**：多工具链检测与自选编译命令、构建日志、错误诊断、烧录前确认与产物校验。
- **调试**：串口数值示波器、实时变量、内存 HEX 读写、RTT 日志、GDB/pyOCD/OpenOCD/J-Link 脚本库。
- **工程识别**：自动识别工程类型、MCU、Flash/RAM、构建与烧录方式，可手动编辑并重新识别。

### AI Agent
- **工具调用**：文件读写/精确编辑（自动备份与恢复）、搜索、代码地图（Rust 原生并行引擎）、Git、构建、串口、探针、芯片/寄存器/原理图/外设分析等。
- **执行计划**：`update_plan` 维护任务步骤，面板实时更新；任务完成自动收尾。
- **长期记忆**：区分用户全局偏好与工程专属事实，跨会话持久化；支持记忆检索。
- **子代理 / Skills / Hooks / MCP**：只读子代理分工调研，内置与工程级技能，工具前后钩子，接入外部 MCP 工具。
- **Web 搜索与抓取**：Bing / DuckDuckGo 搜索、GitHub 仓库搜索与 README/raw 抓取，走系统代理与证书。
- **上下文与 Token 统计**：多步任务累计 Token/缓存命中/耗时统计，上下文占用显示最近一次请求的 prompt 大小；大上下文模型下保持前缀稳定以减少重复读取、提升提示缓存命中。
- **代码预览与改动记录**：时间线以红绿 `+新增/-删除` 展示文件改动，点击即可在右侧分栏预览 Markdown/源码（支持多标签、拖动调宽、源码渲染切换、自动刷新）。

### Git / GitHub
- **GitHub 登录**：默认使用 **GitHub Device Flow（设备验证码）**——点击登录后自动打开 GitHub 授权页并显示 8 位验证码，输入确认即可，无需自建 OAuth App 或填写 Client Secret。
- 高级用户仍可使用自建 OAuth App 网页授权或 Personal Access Token。
- 账号级仓库管理：列出/新建仓库、克隆并打开工程、发布当前工程、推送/拉取当前分支、账号专属提交署名与默认克隆目录。

### 外观与扩展
- 透明玻璃 UI、自定义图片/视频壁纸（支持扫描 Wallpaper Engine 本地壁纸）与深色壁纸自适应。
- 本地插件系统，支持安装本地插件文件夹，并对 DSH 插件做有限兼容（静态资源/壁纸提取等，不保证所有第三方 DSH 插件可用）。

## 下载与安装

1. 前往 [GitHub Releases](https://github.com/youyucat/KittyBro/releases) 下载最新的 `KittyBro-Setup-0.1.0-beta.1.exe` 与 `SHA256SUMS.txt`。
2. 校验 SHA256 后运行安装包（支持自定义安装目录，自动创建桌面/开始菜单快捷方式）。
3. 首次启动后在输入框下方「模型」菜单添加并选择一个模型。

> 仅支持 Windows 10/11 x64。macOS / Linux 尚未适配。

## 快速开始

### 1. 配置模型
点击输入框底部「模型」→「添加模型」，填写任意 OpenAI 兼容接口：

- **OpenCode Go**：`https://opencode.ai/zen/go/v1`
- **DeepSeek**：`https://api.deepseek.com/v1`
- **OpenAI / OpenRouter / 硅基流动 / Moonshot / 智谱 / DashScope / Groq / Together / xAI**
- **本地 Ollama / LM Studio**：如 `http://127.0.0.1:11434/v1`
- **Magpie 本机网关**：`http://127.0.0.1:3425/v1`（需先启动本机 Magpie）

API Key 仅保存在本机主进程配置文件中，不会写入日志或回传到界面。支持「获取模型列表」与「测试连接」；可在模型菜单中调整思考强度与上下文长度。

### 2. 打开或导入工程
左侧工作区点击文件夹图标选择工程目录，或把工程目录拖入/通过「克隆 Git / GitHub 仓库」导入。工程识别结果可在「工程」页查看和编辑。

### 3. 登录 GitHub（Device Flow）
点击左下角「登录 GitHub」：

1. 点击「使用 GitHub 登录」；
2. 浏览器自动打开 GitHub 设备授权页，界面显示 8 位验证码（如 `ABCD-1234`）；
3. 在浏览器输入验证码并确认授权；
4. 应用自动完成登录，可开始使用 GitHub 中心（克隆/推送/拉取/新建仓库）。

> 若提示“当前 GitHub OAuth App 未启用 Device Flow”，说明维护者的公开 OAuth App 尚未开启该选项；可暂时在「高级」里改用 Personal Access Token（需 `read:user`、`user:email`，私有仓库需 `repo` 权限）。
> 环境变量 `KITTYBRO_GITHUB_CLIENT_ID` 可覆盖内置公开 Client ID。

### 4. 开始对话/任务
在输入框描述目标即可，例如：

- “先体检当前工程：调用 project_overview，汇总构建/内存/风险项”
- “帮我定位 CAN 引脚配置并核对官方例程”
- “把 A 板热量守卫接回去，构建 A/C 两板并补写 DEVLOG”
- 输入 `/` 调出斜杠命令，`@` 引用工程文件。

## 安全与隐私

- **密钥本地化**：模型 API Key 与 GitHub Token 仅保存在本机用户数据目录（Windows 默认 `%APPDATA%\KittyBro`）；GitHub OAuth 凭据使用系统安全存储加密。
- **进程隔离**：渲染进程启用 `contextIsolation`、禁用 `nodeIntegration`，通过 preload 暴露受限 IPC；主进程负责所有网络、文件与命令执行。
- **高风险操作确认**：`run_command`、文件写入/编辑、串口写入、烧录、内存写入等高风险工具在「安全模式」下会弹出确认卡片；只读模式会阻止非只读工具。
- **危险命令拦截**：对格式化磁盘、强制推送、系统关机等破坏性命令有基础拦截策略。
- **无遥测**：当前版本不收集使用数据、不上传工程内容或 API Key。
- **硬件风险**：烧录、驱动执行器、串口写入可能影响真实设备；请先在安全环境下验证。构建通过不等于真机通过。

更多安全细节与漏洞上报方式见 [SECURITY.md](SECURITY.md)。

## 从源码构建

### 环境要求
- Node.js 20 LTS（>= 18）
- npm 10+
- Rust stable（仅构建原生引擎 `ea-engine.exe` 需要；Windows 使用 MSVC 工具链）
- Windows 10/11 x64

### 开发运行
```bash
npm install
npm run engine:build   # 构建 native/ea-engine/target/release/ea-engine.exe
npm run electron:dev   # 构建前端 + 启动 Electron
```
也可以直接双击 `启动KittyBro.bat`（首次会自动安装依赖并构建前端）。

### 检查与打包
```bash
npm run typecheck      # TypeScript 类型检查
npm run build          # 构建前端 (dist/)
npm run dist           # 构建前端 + 生成 Windows NSIS 安装包 (release/)
```
> 打包前需确保已执行 `npm run engine:build`，安装包会通过 `extraResources` 附带 `ea-engine.exe`。

### 目录结构
```
electron/               Electron 主进程、preload 与 Agent 核心（工具、循环、记忆、GitHub、串口、插件等）
src/                    React 渲染层（聊天/预览面板/串口/构建/调试/设置等）
native/ea-engine/       Rust 原生引擎（并行搜索 + 代码结构索引）
public/ build/          图标与安装包资源
.github/                CI / Release 工作流与 Issue 模板
```

## 已知限制（v0.1.0-beta.1）

- 仅 Windows x64；安装包未签名；暂无自动更新与崩溃上报。
- 语言界面为中文；暂无英文 UI。
- 模型能力依赖所接入的 OpenAI 兼容服务；不同服务的工具调用、推理参数、提示缓存与 Token 统计上报存在差异。
- DSH 插件仅兼容静态资源/壁纸提取等有限能力，不保证与所有 DSH 插件通用。
- GitHub Device Flow 依赖公开 OAuth App 已开启 Enable Device Flow；若不可用可切换 PAT。
- 烧录/串口/在线调试依赖本机工具链与硬件驱动，使用前请自行确认工具链与目标芯片匹配。
- 旧版会话历史中未保存的 Token 用量无法追溯补全，会话统计从具备统计能力的轮次开始累计。
- 本项目处于快速迭代阶段，接口、插件格式与配置可能变化。

## 贡献

欢迎提交 Issue、功能建议或 Pull Request。开发约定与提交流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全漏洞请勿公开提 Issue，按 [SECURITY.md](SECURITY.md) 私下上报。

## 免责声明

- 本项目与 DJI、RoboMaster、STMicroelectronics、ARM、Keil、IAR、Espressif 等厂商无关联，相关商标归各自所有者。
- 使用本工具修改、构建、烧录固件或控制真实设备所产生的任何直接或间接后果由使用者自行承担；请遵守当地法律法规与所在团队的安全规范。
- 本项目按 MIT 许可证“按现状”提供，不附带任何明示或默示担保。

## License

[MIT](LICENSE) © 2026 KittyBro Contributors

---

## English Summary

**KittyBro** is an open-source desktop AI workbench for embedded development (Windows x64 beta). It combines an autonomous AI agent with embedded tooling: project detection, code reading/editing with side-by-side preview and colored diff records, build/flash diagnostics, serial monitor/oscilloscope/RTT debugging, Git branch/worktree and GitHub Device Flow integration, long-term memory, skills, subagents, MCP and a local plugin system. Built with Electron, React, TypeScript and a Rust native engine.

Download the latest beta from [GitHub Releases](https://github.com/youyucat/KittyBro/releases). Bring your own OpenAI-compatible model API key. Licensed under MIT; provided “as is”, without warranty.
