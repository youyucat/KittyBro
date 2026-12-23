---
name: systematic-debugging
description: Use when 排查任何嵌入式异常（编译失败、跑飞、HardFault、串口乱码/无输出、外设不工作、时序/采样异常、烧录失败）：先复现与收集证据→缩小范围→验证假设→最小修复→回归验证，禁止无证据猜着改。
platforms: [any]
applies_when: 故障排查需要先复现、收集证据、定位根因再最小修复时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# systematic-debugging：先找根因，再改代码

参考开源方法论：obra/superpowers 的调试纪律 + 嵌入式“先量后改、先时序后算法、先失效后功能”。

## 四阶段流程

### 1. 复现与收集证据（不要先猜）

- 明确现象、期望、发生条件（上电/复位/烧录后/特定输入/偶发概率）。
- 优先用确定性工具获取证据：
  - 构建/链接问题：`diagnose_build`（结构化错误+源码上下文）→ 必要时 `read_file` 看附近源码。
  - 内存/链接溢出：`analyze_memory`（ELF/MAP/Keil .m51/build.log/HEX）、`linker_audit`、`static_check`。
  - 芯片/寄存器/引脚：`chip_info`、`register_lookup`、`schematic_analyze`、`board_config`。
  - 运行期：串口 `serial_open`/`serial_recent`/`wait_serial`，RTT `rtt_start`/`rtt_read`，探针 `target_info`/`target_connect`/`target_memory`/`target_registers`/`watch_variables`，Cortex-M 异常 `diagnose_fault`，回溯 `backtrace_decode`。
- 检查容易忽略的基础项：供电/复位/晶振/BOOT/跳线、下载口、端口被占用、烧录产物是否为最新（时间戳/大小/SHA-256）、编译警告。

### 2. 缩小范围（二分/隔离）

- 把问题分成：构建期 / 启动期 / 外设初始化 / 中断/时序 / 通信 / 电源。
- 二分变量：只保留最小代码、切换 APP_MODE/宏、单步调低/调高波特率、单通道采样、屏蔽中断/外设、对比改前备份。
- 记录“改前 vs 改后”的唯一差异（一次只变一个变量）。

### 3. 提出假设并用证据验证

- 写出：`假设：…；预测：如果成立应观察到…；验证方法：<工具/测量>`。
- 用工具/测量证实或证伪；假设不成立立即换方向，不要同时叠加多个修补。
- 涉及寄存器/手册事实必须来自 `register_lookup` / `chip_info` / 工程头文件；查不到就说明查不到。

### 4. 最小修复与回归

- 用 `edit_file` 最小改动，保留 diff 与备份（`restore_backup` 可回退）。
- 验证：`diagnose_build` 0 error（关注 warning 变化）→ 相关专用检查（内存/静态/配置/链接）→ 真机现象复测；未实测标注 `[待实测]`。
- 在回复里写清：根因、证据、改动、验证结果、未验证项。

## 常见嵌入式速查

- 编译找不到头文件/符号：确认文件参与构建、include 路径、宏一致；Keil 看 .uvproj 分组。
- 上电无反应：供电/复位/晶振/启动模式/看门狗/时钟配置；先点灯最小系统。
- 串口乱码：波特率误差、时钟源、8N1 参数、共地、TTL 电平、字节序。
- 外设不工作：RCC/IOMUX/引脚复用/上拉/极性；查寄存器位域与初始化顺序。
- DMA 数据错：Cache clean/invalidate、对齐、FIFO/突发、缓存区被优化/复用。
- HardFault：`diagnose_fault` 解码 CFSR/HFSR/BFAR/PC/LR；检查空指针、对齐、栈溢出。
- Keil C51：无 ELF 时用 `analyze_memory` 看 `.m51`；不要用 `symbol_lookup`/`vector_table`。

## 禁止事项

- 没有证据就连续尝试多个改动、或把多个修复混在一起。
- 对同一失败命令反复执行超过 2 次；失败先读错误信息与日志。
- 编造“已修复/已测试”；未实测只能写 `[待理论]/[待实测]`。

## 完成判据

- 已复现问题并拿到运行时/构建证据。
- 根因有解释，最小修复后同一用例验证通过。
