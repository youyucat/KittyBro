---
name: uart-console
description: Use when 需要建立最小串口控制台（命令解析/回显/日志），或串口收发出现丢字节、乱码、阻塞、帧边界错误。
platforms: [stm32, esp32, zephyr, any]
peripherals: [uart]
applies_when: 串口无输出/乱码、命令解析错位、发送阻塞、DMA/中断收发丢数据
requires_tools: [serial_capture, serial_timeline, register_read, peripheral_calc]
failure_modes: [baud-error, rx-overrun, blocking-tx, framing, buffer-overflow]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: high
version: 1
---

# uart-console：最小可靠串口控制台

## 链路自检（从物理到协议）

1. **波特率误差**：用 `peripheral_calc {kind:"uart"}` 算 BRR 与实际误差；超过 ~2% 易乱码。
2. **接线与电平**：TX/RX 交叉、GND 共地、TTL 与 RS232 电平不要直连。
3. **收发方向**：先只发固定 banner，确认 PC 能收到；再测接收。
4. **帧边界**：按 `\r\n` 或长度字段切帧，不要假设一次中断就是一条命令。
5. **缓冲与阻塞**：中断/DMA 收进环形缓冲，主循环解析；发送用非阻塞队列，避免在 ISR 里长等待。

## 推荐结构

- 接收：IDLE 中断 + DMA 环形缓冲，记录写指针；解析器只消费完整帧。
- 发送：环形发送缓冲 + TXE/TC 中断；日志与命令回复共用队列。
- 错误：ORE/FE/NE/PE 分别计数并打印，能区分“配置错”与“线缆/干扰”。

## 验证动作

- `serial_capture` 发一条命令并等终止符，断言回包含关键字与版本号。
- 连续发 100 条命令，统计丢包/错帧；用 `serial_timeline` 看回复间隔抖动。
- 回读 UART 寄存器（BRR、CR1、状态）确认配置与代码一致。

## 完成判据

- banner 与命令回复均能稳定收到，100 条命令无错帧/丢包（或有量化丢包率与原因）。
- 波特率误差、帧边界、溢出计数均有证据；阻塞点已消除或明确标注。
