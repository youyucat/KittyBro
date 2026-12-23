---
name: one-wire
description: Use when 单总线（1-Wire/DS18B20/DHT 类）器件枚举不到、读数 85/全 FF、时序偶发失败，需要核对上拉、时隙与中断关断。
platforms: [stm32, esp32, zephyr, any]
peripherals: [gpio, tim]
applies_when: 1-Wire 复位无应答、ROM 搜索冲突、温度读数异常、长线下偶发失败
requires_tools: [register_read, serial_timeline, serial_capture, schematic_analyze]
failure_modes: [pullup, timing-slot, irq-latency, wire-capacitance, parasite-power]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 1
---

# one-wire：单总线时序与枚举

## 电气前提

- 空闲为高，必须有 4.7k 左右上拉到 3.3V（寄生供电时更强上拉/强上拉）。
- 长线电容大：降低上拉阻值或缩短线；示波器看上升沿。
- 器件寄生供电时，转换期间总线必须强上拉，否则读数异常。

## 时序要点

1. **复位脉冲**：拉低 ≥480µs，释放后 15~60µs 内采样存在脉冲。
2. **写 1/写 0**：写 1 拉低 1~15µs；写 0 拉低 60~120µs；每时隙 ≥60µs。
3. **读时隙**：主机拉低 ≥1µs 后释放，15µs 内采样。
4. **中断影响**：关中断/高优先级 ISR 会拉长时隙；用定时器或关中断保护临界区。

## 枚举与读数

- 先复位+存在脉冲，再 `0xCC` 跳过 ROM（单器件）或 `0x33/0xF0` 搜索 ROM。
- 温度转换后必须等待转换时间（DS18B20 12 位约 750ms），期间不要反复读。
- 读数 85℃ 常是“复位值/未完成转换”；全 FF 多为总线未释放或器件不在。

## 验证动作

- 逻辑分析仪/示波器抓复位与读写时隙，量低电平宽度。
- 连续枚举 10 次，统计存在脉冲成功率；记录失败时的总线电平。
- 用 `serial_capture` 输出 ROM ID 与原始码值，便于复核。

## 完成判据

- 能稳定枚举到器件 ROM ID，连续 10 次成功率 100%（或给出失败率与电气原因）。
- 读数与参考温度一致（在写死的容差内），复位/读写时隙有波形或计时证据。
