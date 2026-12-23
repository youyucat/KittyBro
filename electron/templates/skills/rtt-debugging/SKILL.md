---
name: rtt-debugging
description: Use when 需要通过 SEGGER RTT 观察固件日志、与目标交互（输入命令/参数）或在不动 UART 的情况下抓取运行期输出（高频日志、实时控制台、启动 trace、异常回溯）。
platforms: [any]
peripherals: [rtt, swd]
applies_when: 需要 SEGGER RTT 日志/交互、控制块定位或阻塞模式排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# rtt-debugging：SEGGER RTT 日志与交互排查（通用）

## 何时用

- 串口被业务占用 / 波特率太低，或需要比 UART 更快、更低侵入的日志通道。
- 固件已集成 SEGGER RTT（`SEGGER_RTT_Init` / `SEGGER_RTT_WriteString` / `SEGGER_RTT_printf`）或计划加入 RTT。
- 需要向固件输入命令（CLI / 调试控制台）并观察响应。

## 工具链路（KittyBro）

1. `target_connect`（或让 `rtt_start` 自动连接）建立 OpenOCD TCL-RPC 探针会话；失败时先看提示，不要盲目重试。
2. `rtt_start { channel?, write_channel?, address?, mode? }`
   - 控制块定位顺序：ELF 符号 `_SEGGER_RTT` → RAM 扫描 `SEGGER RTT` 标识 → 手动 `address`。
   - 模式：`auto` 优先 OpenOCD 内置 RTT，命令不可用/失败时自动切换**软件轮询**（直接按 SEGGER RTT 内存协议读写目标 RAM 环形缓冲，兼容任意 OpenOCD）。
   - 终端输出通常是上行通道 0，输入通常是下行通道 1；以返回的 `channels` 为准。
3. `rtt_read { lines? }` 读最近日志；或 `rtt_read { contains | pattern, timeout_ms }` 等待关键字（启动完成、错误码、状态跳变）。
4. `rtt_write { text, eol? }` 向输入通道发一行（**高风险，安全模式下需要用户确认**；未知协议不要发）。
5. `rtt_stop` 结束采集（不关闭探针会话、不复位目标）。

界面「调试 → RTT」页有相同能力（日志、输入、数值波形可视化），模型可以直接在对话里用工具完成。

## 排查顺序

1. **控制块是否存在**：确认链接进了 `_SEGGER_RTT` 或 RAM 中存在 `SEGGER RTT` 标识；地址错了会提示 `not RTT control block`。
2. **通道配置**：`MaxNumUpBuffers / MaxNumDownBuffers` 与上下行 `SizeOfBuffer`；为 0 的通道无法收发。
3. **阻塞模式陷阱**：RTT 默认可能配置为阻塞写（`SEGGER_RTT_MODE_BLOCK_IF_FIFO_FULL`），主机不读时会卡住固件；高优先级中断里别直接阻塞写日志。
4. **丢行/乱码**：环形缓冲太小或轮询太慢会覆盖未读数据；增大 Up Buffer（常见 1KB~4KB），高频日志用 RTT 而不是 UART。
5. **输入无响应**：确认固件确实在轮询 Down Buffer；没有 Down Buffer 时 `rtt_write` 会返回通道不可用。
6. **反推固件**：若工程里没有 RTT，可建议加入最小化的 SEGGER RTT 源码或改用串口/变量观测（`watch_variables`）。

## 输出

- 结论标注证据级别：[实测]（`rtt_read` 原文/行号/时间戳）/[理论]/[待实测]。
- 给出启动/停止 RTT 的命令与通道参数，关键日志片段（不要整段倾倒）。

## 完成判据

- rtt_start 后能稳定读到目标日志，通道/缓冲配置明确。
- 停止后探针可正常复用，不影响在线调试。
