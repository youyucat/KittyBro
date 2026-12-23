---
name: mcs51-workflow
description: Use when 开发或排查 8051（MCS-51）单片机：AT89C51/C52/S52、STC89/STC12/STC15/STC8、WCH CH55x、Nuvoton N76E003/MS51、Silicon Labs C8051F；涉及 SDCC/Keil C51 编译、12T/1T 时序、data/idata/xdata/code 存储模型、SFR/位寻址、中断向量、STC 串口 ISP 冷启动(stcgal/STC-ISP)、CH55x USB ISP(wchisp)、AT89 ISP/编程器与 Nuvoton Nu-Link。
platforms: [mcs51, 8051]
mcu_family: [STC89, STC15, AT89, N76]
applies_when: 8051（SDCC/Keil C51）、STC 串口 ISP、CH55x 工程开发与排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# mcs51-workflow：8051（MCS-51）工程工作流（通用）

## 工具链与烧录方式

| 厂商/系列 | 工具链 | 烧录/调试 |
|---|---|---|
| AT89C51/C52 | SDCC / Keil C51 | 并行编程器（无 ISP）；AT89S51/52 支持 SPI ISP（avrdude + USBasp） |
| STC89/12/15/8 | SDCC（`--model-small/medium/large`）/ Keil C51 | UART ISP：`stcgal` 或官方 STC-ISP（**冷启动握手**：先发起下载再断电重上电）；STC8 USB 型号可用 USB-HID |
| WCH CH55x（CH552/554…） | SDCC / Keil C51（WCH 头文件） | USB ISP：`wchisp` / WCHISPTool（按手册进入下载模式）；也支持 UART ISP |
| Nuvoton N76E003/MS51 | Keil C51 / 新唐 BSP（SDCC 支持有限） | Nu-Link + ICP Programming Tool |
| Silicon Labs C8051F | Keil C51（SiLabs 头文件/驱动） | C2 两线 USB Debug Adapter + Flash Programming Utility |

- 本机工具状态用 `toolchain_doctor` 看 sdcc/stcgal/wchisp/avrdude；`chip_info` 给出系列的调试/烧录线索。
- **烧录仍由人执行或显式要求后走 `flash_firmware`（`confirm:"FLASH"` + 界面批准）**：支持 `method: "stcgal"`（配 `port`，可选 `target` 作为协议如 stc89/stc12/stc15/stc8）与 `method: "wchisp"`。

## SDCC 快速命令（示例）

```bash
sdcc -mmcs51 --model-large main.c            # 生成 main.ihx
packihx main.ihx > main.hex                  # 生成 .hex（STC-ISP/stcgal 用）
sdcc -mmcs51 --model-small main.c -o main.ihx
```
- 头文件：`#include <mcs51/8051.h>` / `<mcs51/stdint.h>`；STC 型号需用 STC 官方/社区头文件（如 `stc12c5a60s2.h`、`stc8h.h`）。
- 中断（SDCC）：`void t0_isr(void) __interrupt(1) { ... }`；Keil C51：`void t0_isr(void) interrupt 1 using 1`。中断向量：INT0=0x03、T0=0x0B、INT1=0x13、T1=0x1B、串口=0x23。

## 存储模型与 SFR（8051 特有关键点）

- 存储空间：`code`（Flash 常量）、`data`（128B 直接寻址）、`idata`（256B 间接/含栈）、`xdata`（扩展 RAM 64KB，STC 内部扩展）、`pdata`（分页 xdata）；变量放错空间会导致 RAM 溢出或访问慢。
- SDCC 关键字：`__data` / `__idata` / `__xdata` / `__code` / `__pdata`；位变量 `__bit`；SFR：`__sfr __at(0x90) P1; __sbit __at(0x97) P1_7;`；Keil 用 `sfr P1 = 0x90; sbit P1_7 = P1^7;`。
- 栈在 IDATA（默认很小，约几十~百字节）：避免大局部数组、递归与可变参数（会触发 SDCC 重入栈开销）；大缓冲放 `xdata` 并显式声明。
- 中断与主循环共享变量加 `volatile`；ISR 尽量短，避免在中断里做串口打印/长循环；注意寄存器组（`using`）与现场保护。

## 时序计算（12T vs 1T）

- 经典 12T（AT89/STC89）：机器周期 = 12 / f_osc；定时器输入时钟 = f_osc / 12（或外部引脚）。
- STC12/15/8、CH55x、N76E003、MS51、C8051F 为 1T/流水线内核，定时器时钟可由寄存器选择（如 STC 的 /1 或 /12），**以对应型号手册/头文件为准**。
- 用 `peripheral_calc` 计算定时器/UART：12T 芯片把 `clock_hz` 填 `f_osc/12`；1T 芯片按实际定时器输入时钟填。UART 波特率公式各型号不同（8051 常用 `TH1 = 256 - f_osc/(12*32*baud)` 或 Timer2/自动重载），需用具体手册公式核对，不能直接套 STM32 的 BRR。

## 排查闭环

1. 构建：`build_project` / `diagnose_build`；无构建系统时用 `run_command` 调 `sdcc`，把命令写进「工程」页构建配置。
2. 静态检查：`static_check`（大局部数组、ISR 阻塞/打印、不安全库函数）；8051 RAM 极小，重点看 `large-stack` 与局部大数组。
3. 烧录失败：STC 先查**冷启动时序与 TX/RX 交叉/电平**（stcgal 在等待握手时再上电目标）；CH55x 查 USB 下载模式与驱动（wchisp/WCHISPTool 能识别到设备）；AT89S 查 ISP 接线（SCK/MISO/MOSI/RESET）与 5V 供电；Nuvoton 查 Nu-Link 连接。
4. 运行异常：`serial-debug` 读串口日志；无串口时用 GPIO 翻转 + 逻辑分析仪（sigrok）观测；看门狗/复位标志、时钟（内部 RC 精度受温度影响）与中断优先级。
5. 引脚/配置：STC-ISP 可生成初始化代码/头文件；用 `read_file`/`search_text` 对照 SFR 配置（`register_lookup` 主要面向 ARM CMSIS 头，8051 SFR 常需直接读型号头文件核对）。

## 常见坑

- 把大数组放默认 data 区导致 8051 RAM 溢出/栈踩坏；缺 `volatile` 导致主循环看不到 ISR 修改的变量。
- 12T/1T 时序混用导致波特率/定时周期差 12 倍；STC 内部 RC 时钟未校准导致串口误差大（ISP 下载时可校准频偏）。
- 5V 器件与 3.3V USB-TTL 电平不匹配；串口 TX/RX 未交叉或未共地。
- STC 下载需要“断电→点击下载→上电”，直接复位或不断电常握手失败。
- 中断函数使用非 `reentrant` 函数/浮点在 8051 上开销巨大，优先定点与查表。

## 完成判据

- 构建通过，烧录后串口/IO 行为符合预期。
- 存储器模型与 SFR/位操作使用一致，时序按 12T/1T 核对。
