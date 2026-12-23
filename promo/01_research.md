# 01 · 搜集与事实核查（Step 1）

> 原则：只使用能查到出处的事实；查不到出处或无法验证的卖点直接删掉。

## 事实清单（有出处）

| 事实 | 出处 |
| --- | --- |
| 项目名：KittyBro（小猫工程师） | `README.md`、`package.json` |
| 定位：面向嵌入式开发者的桌面 AI Agent 工作台 | `README.md` |
| 开源协议：MIT | `LICENSE`、`package.json` |
| 当前版本：`v0.1.0-beta.1`（首个公开测试版） | `package.json`、`CHANGELOG.md` |
| 公开仓库：https://github.com/youyucat/KittyBro | GitHub 仓库（公开） |
| 发布页：https://github.com/youyucat/KittyBro/releases/tag/v0.1.0-beta.1 | GitHub Release |
| 平台：Windows 10/11 x64（未签名安装包） | `README.md`、`SECURITY.md` |
| 技术栈：Electron + React + TypeScript + Tailwind，原生引擎为 Rust | `README.md`、`package.json`、`native/ea-engine` |
| 串口终端、示波器/实时变量、内存 HEX、RTT、构建/烧录、工程识别 | `README.md`“嵌入式工作台” |
| AI Agent：工具调用、执行计划、长期记忆、只读子代理、Skills、Hooks、MCP、Web 搜索 | `README.md`“AI Agent” |
| 代码精确编辑、自动备份恢复、右侧分栏预览、时间线红绿改动记录 | `README.md`、`src/components/PreviewPane.tsx`、`src/components/ToolRow.tsx` |
| GitHub Device Flow 设备验证码登录（无需普通用户自建 OAuth App） | `README.md`、`electron/lib/account.cjs` |
| Git 分支 / worktree、GitHub 仓库克隆 / 推送 / 拉取 | `README.md`、`electron/lib/github.cjs` |
| 模型 API Key 仅保存在本机；GitHub 凭据使用系统安全存储加密 | `SECURITY.md`、`electron/lib/account.cjs` |
| 无遥测，不上传工程内容与 API Key | `SECURITY.md` |
| 本地插件系统、自定义壁纸、玻璃 UI | `README.md` |
| 只支持 Windows；DSH 插件仅有限兼容；无自动更新/崩溃上报/代码签名 | `README.md` 已知限制 |

## 主动删除/不使用的说法（无依据或过度承诺）

- ❌ “缓存命中 99%”“支持所有 DSH 插件”“全平台支持”“自动更新”“已签名”
- ❌ 任何未实测的性能数字、用户数量、下载量
- ❌ 个人 GitHub 账号、私有仓库、本机工程名等信息
- ❌ 未授权的外部图片/截图；本片所有画面均为程序化绘制或使用项目自带图标

## 背景音乐

- 用户提供本地文件：`F:\迅雷下载\耳朵驿站+-+We+Never.mp3`
- 时长 03:10，节拍约 112.8 BPM（周期约 0.532s）
- 选用片段：123.0s – 167.0s（44s），保留自然尾奏并叠加淡出
- 版权说明：音乐版权归原权利人所有，本片按用户要求用于其 KittyBro 宣传片；若公开发布/商用请自行确认授权。

## Vibe知识大赏 6 步方法（用户提供）

1. 搜集：上网/资料查清楚，查不到出处的直接删
2. 编排：改成一幕一幕的视频文案
3. 找图：列出能用的图，写清出处
4. 定样式、写分镜：先出三个样式挑一个，明确写 avoid
5. 检查分镜：字读得完、年份/数字对、节奏不拖
6. 直出：先只做开头 10 秒，满意后再做整条

## 成片规格

- 横屏 16:9，1920 × 1080，30fps，H.264 + AAC
- 时长 44 秒（目标 30–45 秒）
- 9 幕，转场对齐 112.8 BPM 节拍网格（0.34s + k × 0.532s）
- 无旁白，采用大字号动态字幕 + 背景音乐
