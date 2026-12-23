---
name: target-inspection
description: Use when 需要在没有完整 IDE/GDB 的情况下检查真实目标运行状态：只读读取运行期变量/状态结构体/外设寄存器（symbol_lookup + target_memory）、验证探针与目标连接（probe_list/target_info）、对照寄存器定义（register_lookup）、解码崩溃回溯（backtrace_decode/diagnose_fault），或确认设备上运行的固件版本/状态是否符合预期。
platforms: [any]
peripherals: [swd]
applies_when: 需要只读检查目标连接、运行期变量与外设寄存器时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# target-inspection：在线目标检查（只读调试）（通用）

## 安全前提

- 先确认接线、共地、供电与 SWD/JTAG 引脚；带电机/执行器的设备避免在运动中随意复位/暂停。
- 本流程全部**只读**（`target_info`、`target_memory` 的 mdw/mdh/mdb）；不写内存、不烧录、不改 Option Bytes。烧录/复位/擦除仍由人执行或显式 `flash_firmware`（`confirm:"FLASH"` + 审批）。

## 标准闭环

1. `probe_list`：看本机探针（ST-Link/J-Link/DAPLink）与串口，确认工具可用（openocd/pyocd/probe-rs）。
2. `target_info`：OpenOCD 只读 `init; targets` 验证探针/目标/供电/target 脚本；失败时按提示查接线、驱动、target 脚本（`chip_info` 有映射）。
3. **查运行期值（不启动 GDB）**：
   - `symbol_lookup { query: "g_xxx" }` 或 `analyze_memory` 找符号地址/大小（确认 ELF 与设备固件版本一致：构建产物 SHA-256 对照）；
   - `target_memory { symbol: "g_xxx", count: 4, width: 32 }` 读取（支持 `offset`；也可直接 `address: "0x40010000"` 读外设寄存器）；
   - 外设寄存器地址/位域先用 `register_lookup` 得到，再用 `target_memory { address, count, width }` 读回对照期望值（如 `TIM1->CR1`）。
4. 值异常/崩溃：`diagnose_fault` 解码 CFSR/HFSR/PC/LR；`backtrace_decode` 解码 Backtrace/栈转储；`struct_layout` 核对结构体偏移（避免读错字段）。
5. 串口日志用 `serial-debug`；若需 RTT，可用 `probe-rs attach --rtt` / J-Link RTT（通过 `run_command` 且经审批），注意日志缓冲阻塞实时路径。

## 读内存失败排查

| 现象 | 先查 |
|---|---|
| `unable to find a matching` / no device | 探针未插/驱动未装、目标未供电、SWDIO/SWCLK/GND/VTref 接线 |
| 读回全 0/全 FF 或旧值 | 地址/符号错、D-Cache 未写回（读 CPU 变量需经缓存一致视图）、目标在外设读保护/低功耗休眠 |
| 读外设寄存器失败 | 外设时钟未使能（寄存器可能仍可读但值无意义）、地址/偏移错（核对 register_lookup 来源文件） |
| 符号找不到 | 变量被优化掉（`static`/未引用）、ELF 版本与设备固件不一致、名字修饰（C++/static） |

## 纪律

- 只读检查不等于“功能验证通过”：结果按 `[实测]` 记录地址、宽度、读回值、时间与对照期望；未覆盖项写 `[待实测]`。
- 不在未获批准时 halt/复位/写内存/烧录；需要写入或强制暂停时说明影响，由用户操作或走审批工具。

## 完成判据

- 目标连接只读验证成功，变量/寄存器读值与预期一致。
- 未修改目标状态，采样条件已记录。
