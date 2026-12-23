# Contributing to KittyBro

感谢愿意参与 KittyBro 的开发与测试！当前项目处于 `v0.1.0-beta.1` 快速迭代阶段，欢迎提交 Issue、功能建议与 Pull Request。

## 开发环境

- Windows 10/11 x64
- Node.js 20 LTS（>= 18）
- npm 10+
- Rust stable（构建 `native/ea-engine` 原生引擎时需要；Windows 使用 MSVC 工具链）

```bash
npm install
npm run engine:build    # 构建 Rust 原生引擎
npm run electron:dev    # 构建前端并启动 Electron
```

## 提交前检查

```bash
npm run typecheck       # TypeScript 类型检查
npm run build           # 前端构建
cargo build --release --manifest-path native/ea-engine/Cargo.toml
```

涉及界面/交互的改动请附上截图或录屏（可放在 PR 描述中；请不要把大体积临时文件提交到仓库）。

## 代码约定

- 渲染层使用 React + TypeScript + Tailwind CSS；主进程与工具代码使用 CommonJS（`electron/**/*.cjs`）。
- 不要提交 `node_modules/`、`dist/`、`release/`、`native/ea-engine/target/`、日志与本地用户数据。
- 不要硬编码 API Key、Token、OAuth Client Secret 或个人绝对路径。
- 新增工具时：在 `electron/lib/tools*.cjs` 中声明 `name / description / inputSchema / risk / handler`，并为高风险操作提供审批摘要；只读工具优先复用缓存。
- 修改 Agent 循环或上下文策略时，注意保持请求前缀稳定（避免每步改动历史消息导致提示缓存失效）以及大上下文下的重复读取问题。
- 界面文案以中文为主；代码注释可中文或英文，但同一文件内保持一致。

## Pull Request 流程

1. Fork 仓库并从 `main` 创建分支（如 `feat/short-description`、`fix/issue-123`）。
2. 保持改动聚焦，一个 PR 解决一个明确问题。
3. 填写 PR 模板：改了什么、为什么、如何验证、已知限制/风险。
4. 确认 CI（typecheck / build / native engine）通过。
5. 涉及硬件（烧录/串口/探针）的功能请说明测试环境与安全影响。

## Issue 反馈

请使用 Issue 模板并尽量提供：
- 版本号（如 `v0.1.0-beta.1`）与 Windows 版本；
- 复现步骤、期望结果与实际结果；
- 相关日志/截图（**请先脱敏 API Key、Token、邮箱、私有路径**）。

安全漏洞请不要公开提 Issue，按 [SECURITY.md](SECURITY.md) 私下上报。

## 许可证

提交贡献即表示你同意你的贡献按本项目 [MIT License](LICENSE) 发布，并确认你有权提交相关代码与素材。
