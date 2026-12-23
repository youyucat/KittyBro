---
name: gpio-blink
description: Use when 首次点灯、GPIO 输出不翻转、LED 亮度异常或引脚电平与代码不一致，需要按“时钟→模式→输出→回读→测量”验证。
platforms: [stm32, esp32, zephyr, any]
peripherals: [gpio]
applies_when: LED 不亮/不闪、GPIO 电平与代码不一致、上电默认电平异常
requires_tools: [register_read, target_memory, serial_capture, schematic_analyze]
failure_modes: [clock-not-enabled, wrong-mode, active-low, pin-conflict, solder]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: high
version: 1
---

# gpio-blink：最小 GPIO 输出闭环

## 判断顺序

1. **引脚是否真的属于这个 GPIO**：原理图/网表（`schematic_analyze`）确认网络名与焊盘，不要凭板丝印猜。
2. **时钟是否使能**：STM32 看 RCC 对应 GPIOxEN；ESP32 用 `gpio_config` 后读寄存器；Zephyr 看 devicetree pinctrl。
3. **模式是否正确**：输出推挽/开漏、上下拉、速度；复用功能脚不能当普通 GPIO。
4. **有效电平**：LED 可能低电平点亮（灌电流），先确认硬件极性。
5. **是否被其它外设占用**：同一引脚被 UART/SPI/SWD 复用会表现为“写不动”。

## 验证动作

- 写后回读：`register_read {peripheral:"GPIOC", register:"ODR"}`，看目标 bit 是否跟随。
- 连续采样：`samples:4, interval_ms:100` 判断是否真的翻转，而不是只读一次碰巧为 1。
- 无探针时：串口打印引脚状态，或万用表/逻辑分析仪测电平。
- 若回读正确但 LED 不亮：查限流电阻、焊接、共阳/共阴接法。

## 常见陷阱

- 只改 ODR 没配 MODER（仍是输入）→ 回读看似变化，实际引脚不动。
- 复用调试口（SWDIO/SWCLK）做 GPIO → 下载器掉线。
- ESP32 某些 pin 是 strapping pin，上电电平影响启动模式。

## 完成判据

- `register_read` 回读的 ODR/输出寄存器 bit 按预期翻转，且有连续采样证据。
- 实测 LED/引脚电平与代码一致；若不一致，已定位到硬件（极性/焊接/电阻）并记录。
