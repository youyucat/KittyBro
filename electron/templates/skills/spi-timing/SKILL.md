---
name: spi-timing
description: Use when SPI 读回全 0/全 FF、数据错位、偶发 CRC 错，需要核对 CPOL/CPHA、位序、片选时序、时钟频率与 DMA 配置。
platforms: [stm32, esp32, zephyr, any]
peripherals: [spi, gpio, dma]
applies_when: SPI 从机无响应、首字节错位、高速下偶发错误、多从机片选冲突
requires_tools: [register_read, target_memory, peripheral_calc, serial_timeline, schematic_analyze]
failure_modes: [cpol-cpha, bit-order, cs-timing, clock-too-fast, dma-misalign]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: high
version: 1
---

# spi-timing：SPI 时序与错位排查

## 四个先决条件

1. **模式**：CPOL/CPHA 必须与从机手册一致；模式错常见表现是读到 0x00/0xFF 或整体移位。
2. **位序**：MSB/LSB first；8/16 位帧宽要与从机一致。
3. **片选**：CS 必须在完整事务期间保持有效；事务间要有最小高电平时间（查从机 tCSH）。
4. **时钟**：先降到 1MHz 验证，再逐步升到目标频率；长线/多从机要留裕量。

## 典型症状映射

| 现象 | 高概率原因 |
|---|---|
| 读回全 0 或全 FF | 从机未选中 / MISO 未接 / 模式错 |
| 数据整体左移一位 | CPHA 错或位序错 |
| 首字节正确后续错 | CS 被拉高 / DMA 长度错 |
| 高速偶发错 | 时钟过快、上升沿差、地弹 |

## 验证动作

- 用逻辑分析仪抓 CS/SCK/MOSI/MISO，核对模式与 CS 边界；无仪器时先降频 + 单步读 ID。
- `register_read` 读 SPI CR1/CR2 与 GPIO AF，确认 CPOL/CPHA/位序/分频写入生效。
- DMA 场景检查缓冲对齐、传输宽度与 `count`（字节 vs 半字）。
- 多从机时逐片拉低 CS 验证，排除共用 MISO 冲突。

## 完成判据

- 目标频率下连续读取从机 ID/状态寄存器 100 次无错位（或给出量化误码率与原因）。
- CPOL/CPHA、位序、CS 时序、DMA 配置均有寄存器或波形证据。
