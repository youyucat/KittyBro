---
name: usb-cdc-bringup
description: Use when USB CDC/虚拟串口枚举不到、反复掉线、收发丢包，需要核对时钟、描述符、端点缓冲与主机侧驱动。
platforms: [stm32, esp32, zephyr, any]
mcu_family: [STM32F4, ESP32-S3]
peripherals: [usb, uart]
applies_when: USB 设备不枚举、未知设备、CDC 能枚举但收发异常、复位后掉线
requires_tools: [register_read, target_memory, serial_capture, serial_timeline]
failure_modes: [usb-clock, descriptor, endpoint-fifo, enumeration-reset, vbus-sense]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 1
---

# usb-cdc-bringup：USB CDC 最小闭环

## 枚举前先查三件事

1. **USB 时钟**：STM32 需要 48MHz（PLL 配置/外部晶振误差）；ESP32-S3 内置 PHY 但要选对模式。
2. **D+ 上拉/ VBUS 检测**：自供电设备要正确检测 VBUS，否则主机看不到设备。
3. **描述符**：VID/PID、配置/接口/端点描述符长度与 wTotalLength 必须自洽；CDC 需要 2 个接口（控制+数据）。

## 枚举成功但收发异常

- **端点缓冲/FIFO**：STM32 的 PMA 分配与端点号要匹配；双缓冲配置错会丢包。
- **包长**：CDC 数据端点最大包 64 字节；短包用于结束传输，主机侧不要假设一次读满。
- **流控**：DTR/RTS 未置位时某些主机不发数据；检查 SET_CONTROL_LINE_STATE。
- **复位/掉线**：总线复位后要重新配置端点；看 SOF/复位中断计数。

## 验证动作

- 主机侧看设备管理器/`lsusb`/`dmesg`，确认枚举与 VID/PID。
- 用 `serial_capture` 在 CDC 口发 banner 并等回显；连续 1000 包统计丢包。
- `register_read` 读 USB 外设寄存器（CTRL/ISTR/DADDR）确认地址与中断状态。
- 用 `serial_timeline` 看主机轮询间隔与设备回复抖动。

## 常见陷阱

- 只改了 PID 没改描述符长度 → 主机枚举成未知设备。
- 在中断里长阻塞 → 主机超时复位。
- 自供电板未共地 → 枚举随机失败。

## 完成判据

- 主机能稳定枚举为预期 CDC 设备（VID/PID/名称正确）。
- banner 与回显稳定，1000 包无丢包（或给出丢包率与端点/流控原因）。
