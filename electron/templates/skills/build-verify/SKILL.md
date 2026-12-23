---
name: build-verify
description: Use when 需要构建嵌入式工程、判读编译错误/警告、核对 ELF/HEX/BIN/MAP 产物与 Flash/RAM 占用，或整理可复现的发布包与校验值。
platforms: [any]
applies_when: 构建失败、需要确认产物与 Flash/RAM 占用、发布前验证时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# build-verify：构建、产物与发布（通用）

## 何时用

- 用户要求编译、修复构建错误、检查尺寸/内存占用、整理发布固件。
- 不用于烧录（由人执行）；不用于调控制参数（走 `control-loop-tuning`）。

## 构建

1. 先看工程类型与构建命令（工具 `workspace_info`；必要时 `read_file` 读 `CMakePresets.json` / `platformio.ini` / `.uvprojx` / `Makefile`）。
2. 用 `build_project` 执行，读取返回：`exitCode`、`errors`、`warnings`、`errorLines`、`tail`。
3. **先读首个 error**：区分工具链/路径/环境问题 与 源码问题；不要删 build 目录掩盖原因。
4. 判绿：0 error，第一方 0 warning（第三方库可单独降级）；有遗留 warning 必须明确列出。

## 产物与尺寸

- 用 `list_artifacts` 找最新 ELF/HEX/BIN/MAP；`inspect_artifact` 取大小、SHA-256，ELF 尽量用 `arm-none-eabi-size` 看各段。
- 内存核对：`FLASH = .text + .rodata + .data(load)`，`RAM = .data + .bss + 堆 + 栈`；对照链接脚本/芯片手册容量，给百分比与余量。
- 注意：静态分析不代表运行期栈/堆峰值；必要时看 map 或编译器栈分析。

## 发布打包

- 命名带版本号与目标（如 `<project>_<board>_vX.Y.Z.hex`），目录按版本归档。
- 记录：hex/bin/elf 路径、大小、SHA-256 或 MD5、编译器版本、构建时间、对应 git commit（若有）。
- 目标烧录器有格式要求（如 hex 行尾 CRLF）时先校验再交付。
- **烧录由人执行**：汇报时给出明确文件路径、校验值和“请用 XX 工具烧录”的提示，不声称已烧录。

## 证据等级

- `[实测]`：本次构建的退出码、错误/警告统计、产物大小与哈希。
- `[理论]`：根据 map/链接脚本推导的余量。
- `[待实测]`：烧录后运行行为；未跑项写原因。

## 完成判据

- 构建退出码 0 且日志无新增 error；产物路径/大小/SHA-256 已记录。
- 关键 warning 已解释或修掉，内存账无 overflow。
