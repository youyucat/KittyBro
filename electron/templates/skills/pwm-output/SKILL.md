---
name: pwm-output
description: Use when PWM 无输出、占空比/频率不对、死区与互补输出异常，需要核对定时器时钟、ARR/PSC、通道模式与引脚复用。
platforms: [stm32, esp32, zephyr, any]
peripherals: [pwm, tim, gpio]
applies_when: 电机/灯不转不亮、PWM 频率占空比与设置不符、互补/死区异常
requires_tools: [peripheral_calc, register_read, target_memory, serial_timeline]
failure_modes: [clock, arr-psc, channel-mode, pin-af, deadtime, polarity]
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: high
version: 1
---

# pwm-output：PWM 输出闭环

## 先算再配

- 用 `peripheral_calc {kind:"timer"}` 得到 PSC/ARR 与实际频率误差；注意定时器时钟可能不是系统时钟。
- 占空比 = CCR/(ARR+1)（边沿对齐），中心对齐再翻倍；先写死 50% 验证。
- 互补输出要配死区与空闲电平；电机驱动先确认栅极驱动极性。

## 排查顺序

1. **定时器时钟使能**与 APB 分频（STM32 定时器时钟可能是 PCLK×2）。
2. **通道模式**：PWM mode 1/2、预装载使能（ARPE/CCR preload）。
3. **引脚复用**：AF 编号选错是最常见“寄存器全对但没波形”。
4. **主从/触发**：高级定时器需要 `MOE`（BDTR）使能才有输出。
5. **极性/死区**：示波器看互补两路是否有重叠或都不动。

## 验证动作

- `register_read` 读 TIMx.CCR/ARR/BDTR 与 GPIO AF 寄存器，确认写入生效。
- 用逻辑分析仪/示波器测频率与占空比；无仪器时用定时器输入捕获回读。
- 缓慢扫占空比（0→50→100%），确认线性且无跳变。

## 完成判据

- 实测频率/占空比与目标误差在写死的容差内（含计算公式与实测值）。
- 互补/死区/极性有波形或捕获证据；引脚 AF 配置与原理图一致。
