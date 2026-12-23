---
name: i2c-bus-recovery
description: Use when I2C 总线 SDA 被拉低、ACK 丢失、初始化卡死或偶发 NAK，需要区分从机死锁、上拉/电平、时序与仲裁问题并给出恢复序列。
platforms: [stm32, esp32, zephyr, any]
mcu_family: [STM32F4, ESP32-S3]
peripherals: [i2c, gpio]
applies_when: 总线 SDA 持续低、HAL_I2C 超时、扫描不到从机、偶发 ACK 丢失
requires_tools: [register_read, target_memory, serial_capture, schematic_analyze, peripheral_calc]
failure_modes: [bus-stuck, arb-lost, clock-stretch-timeout, wrong-pullup, address-shift]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: high
version: 1
---

# i2c-bus-recovery：I2C 死锁与恢复

## 先判断是哪一类

1. **SDA 被从机拉低**：主机停止后 SDA 仍为 0。常见于从机在读取过程中被复位/掉电，或主机在从机输出位中途发 STOP。
2. **SCL 被拉低（clock stretching）**：从机忙，主机没有正确处理 stretch；部分 MCU 外设不支持长 stretch。
3. **上拉/电平**：用万用表量 SCL/SDA 空闲电平；1.8V 器件接 3.3V 上拉会漏电或损坏。
4. **地址/时序**：7 位地址左移一位是常见错；400kHz 下上升时间不足会随机 NAK。

## 恢复序列（主机侧）

```c
// 1) 切 GPIO 开漏，释放总线
// 2) 发 9 个 SCL 时钟，每拍检查 SDA 是否释放
for (int i = 0; i < 9 && !sda_read(); i++) { scl_low(); delay_us(5); scl_high(); delay_us(5); }
// 3) 手动产生 STOP：SDA 低 -> SCL 高 -> SDA 高
// 4) 重新初始化 I2C 外设，先扫描地址再读寄存器
```

- 恢复后**不要立刻重试原来的长事务**：先读 WHO_AM_I/ID 寄存器确认从机在线。
- 从机可复位时，优先硬件复位从机再恢复总线。
- ESP32 可用 `i2c_master_bus_reset()`；Zephyr 用 `i2c_recover_bus()`。

## 排查动作

- `register_read` 读 I2C 外设状态寄存器（BUSY/ARLO/AF/OVR）与 GPIO IDR，确认 SDA/SCL 实际电平。
- `schematic_analyze` 核对上拉电阻与从机地址跳线。
- 逻辑分析仪看 9 个时钟后 SDA 是否释放；无仪器时用 GPIO 轮询记录。

## 预防

- 所有 I2C 事务加超时与重试上限；失败后走恢复序列而不是无限重试。
- 避免在从机输出 ACK/数据位期间复位主机或改引脚方向。

## 完成判据

- 恢复序列后能扫描到从机地址并读到预期 ID；总线空闲时 SDA/SCL 均为高（实测电平）。
- 连续 100 次事务无卡死；若仍有 NAK，已定位到从机/上拉/时序并有证据。
