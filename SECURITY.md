# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` (beta) | ✅ 当前测试版 |

## Reporting a Vulnerability

**请勿在公开 Issue 中披露未修复的安全漏洞。**

请通过 GitHub 仓库的 **Security → Report a vulnerability**（Private vulnerability reporting）提交，内容尽量包含：

- 影响版本与操作系统；
- 复现步骤或 PoC（如涉及敏感信息请脱敏）；
- 影响范围（任意命令执行 / 凭据泄露 / 越权文件访问 / XSS 等）；
- 你建议的修复方向。

维护者会尽快确认并回复；修复发布后会在 CHANGELOG / Release Notes 中致谢（如你愿意）。

## 安全模型（概要）

KittyBro 是本地桌面应用，但具备**执行命令、读写文件、访问网络、控制串口/探针/烧录**等能力，安全边界如下：

### 进程与凭据
- 渲染进程：`contextIsolation: true`、`nodeIntegration: false`，通过 preload 暴露受限 IPC；CSP 限制脚本仅来自应用自身。
- 主进程：所有文件访问、命令执行、网络请求与密钥读取均在主进程完成。
- 模型 API Key、GitHub Token 仅保存在本机用户数据目录（默认 `%APPDATA%\KittyBro`）；GitHub 凭据使用 Electron `safeStorage` 加密存储（系统不支持时退化为本地编码存储，请自行保护系统账户安全）。
- 不上传遥测、使用统计或工程源码。

### 高风险能力
- `run_command`：执行终端命令。安全模式下需审批；对明显破坏性命令有拦截规则，但**拦截列表不是完整沙箱**，请只让 Agent 操作你信任的工程目录。
- `edit_file / write_file / restore_backup`：修改工程文件，自动备份可恢复（仍建议使用 Git 管理）。
- `flash_firmware` / 串口写入 / 探针内存写入：会影响真实硬件；默认需用户确认。
- `web_fetch / web_search`：访问公开 URL；请勿让 Agent 访问内网敏感地址或携带凭据的 URL。
- **插件 / MCP / Hooks**：本地插件、MCP 服务与工程 Hooks 可能在主进程或本机运行外部代码/命令；只安装与信任来源明确的插件和 MCP 服务。
- **打开不可信工程**：工程目录中的 `.embedagent/`、`.claude/`、`AGENTS.md` 等约定文件会被读取并可能影响 Agent 行为，请先检查来源。

### 网络
- `web_search / web_fetch` 走主进程网络栈（系统代理与证书）。
- GitHub Device Flow 使用公开 OAuth App Client ID 与 GitHub 官方端点 `github.com/login/device`、`github.com/login/oauth/access_token`。

### 安装包
- v0.1.0-beta.1 安装包未进行代码签名；请从 GitHub Releases 下载并核对 `SHA256SUMS.txt`，不要运行来源不明的二次打包版本。

## 已知安全限制（beta）
- 未启用自动更新与签名校验链。
- 危险命令拦截为模式匹配，不构成强隔离；不具备恶意插件/恶意提示词的完整防护。
- 建议在受控开发机使用；不要在存放高价值生产密钥的账户下无审查运行未知插件或未知仓库。

## 依赖与第三方
- 第三方模型服务、GitHub、MCP 服务器、插件及嵌入式工具链由其各自提供方负责；本项目不对其安全性作担保。
