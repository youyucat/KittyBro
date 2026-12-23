---
name: adc-sampling
description: Use when ADC 读数跳动/饱和/线性度差，需要核对参考电压、采样时间、通道映射、DMA 与滤波，并给出可复现的测量。
platforms: [stm32, esp32, zephyr, any]
peripherals: [adc, dma]
applies_when: ADC 值满量程/为 0/噪声大、通道对应错、采样率不达标
requires_tools: [register_read, target_memory, peripheral_calc, serial_capture, serial_timeline]
failure_modes: [vref, sample-time, channel-map, impedance, dma-overrun]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: high
version: 1
---

# adc-sampling：ADC 采样可信化

## 先排“配置错”再排“噪声”

1. **参考电压**：VREF+ / VDDA 实际值、内部参考是否启用；读数换算是否用错满量程。
2. **通道映射**：ADC1_INx 与实际引脚/rank 顺序一致；扫描模式下 rank 与缓冲下标对应。
3. **采样时间 vs 源阻抗**：高阻抗分压必须加长采样时间；否则读数偏低且随通道串扰。
4. **对齐与位宽**：12 位左/右对齐决定数值差 16 倍；DMA 传输宽度与缓冲类型一致。
5. **过采样/DMA 溢出**：OVR 置位会丢帧，表现为周期性跳变。

## 测量方法

- 固定输入（GND、VREF、已知分压）各采 100 点，看均值/极差；先证明链路线性。
- 用 `serial_timeline` 看采样节拍抖动；用 `target_memory`/`watch_variables` 读 DMA 缓冲首尾。
- 换算公式写进代码注释，并在串口输出原始码值与换算值两列，便于复核。

## 常见陷阱

- 只改通道没改 GPIO 模拟模式（仍是数字输入）。
- 采样时间按数据手册最小值取，忽略源阻抗与温度。
- DMA 循环模式下半包/全包中断标志用错，读到半更新数据。

## 完成判据

- 在固定输入下 ADC 码值范围与理论值一致（误差在事先写下的容差内）。
- 通道顺序、对齐、采样率均有寄存器/代码与实测证据；抖动或丢帧已解释。
