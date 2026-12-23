---
name: probe-troubleshooting
description: Use when 调试探针连接失败、OpenOCD 报错、识别不到芯片 target、无法读写内存/寄存器或需要选择/配置调试探针与 target 脚本时（ST-Link / J-Link / CMSIS-DAP / XDS110）。
platforms: [any]
peripherals: [swd, jtag]
applies_when: 探针连不上、OpenOCD 配置/接线/供电排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# probe-troubleshooting：调试探针与 OpenOCD 配置排查（通用）

## 何时用

- `target_connect` / `target_info` 失败，或提示「无法自动确定 OpenOCD target 脚本」。
- 探针已插但识别不到目标、能连上却读内存失败、RTT 控制块找不到。
- 需要选择正确的 interface / target 脚本，或在工程里放置 `openocd.cfg`。

## 排障顺序（从物理层往上）

1. **探针枚举**：`probe_list` 看系统是否识别 USB 探针与串口（ST-Link VID 0483 / J-Link 1366 / CMSIS-DAP 0D28 / ESP USB 2E8A 等）。
2. **工具链**：`toolchain_doctor` 检查 OpenOCD / pyOCD / probe-rs / J-Link 是否安装、路径与版本。
3. **接线与供电**：SWDIO、SWCLK、GND、VTref（必须）、NRST（可选）；目标板独立供电、共地；排线过长/接触不良很常见。
4. **interface 选择**：ST-Link → `interface/stlink.cfg`；J-Link → `interface/jlink.cfg`；DAPLink/CMSIS-DAP → `interface/cmsis-dap.cfg`；TI XDS110 → `interface/xds110.cfg`（板载 ICDI 用 `interface/ti-icdi.cfg`）。
5. **target 脚本**：OpenOCD 需要与芯片族匹配的 `target/<family>.cfg`（如 `target/stm32f4x.cfg`、`target/esp32s3.cfg`）。
   - KittyBro 的芯片库已内置常见 STM32/GD32/ESP32/RP2040/nRF 等映射；未收录的芯片会如实提示「未识别到」。
   - 可在工程根目录放 `openocd.cfg`（`source [find interface/stlink.cfg]` + `source [find target/xxx.cfg]`），工具与界面会自动优先使用。
   - 不要编造脚本名：拿不准时列出本机 OpenOCD `share/openocd/scripts/target` 下的文件核对。
6. **速率**：SWD 从 1000 kHz 起；长线/低电压降到 400 kHz；在连接栏可填 speed。
7. **保护位/低功耗**：读保护（RDP）、SWD 引脚被复用为 GPIO、芯片在 STOP/STANDBY 或看门狗复位循环中都会导致连接/读取失败；必要时用 `reset_halt` 或拉 NRST。
8. **多核/双核**（如 ESP32、nRF53、STM32H7 双核）：需要指定正确的 target/core，不能用单核脚本强行操作。

## 连接成功后的动作

- `target_registers` 读内核寄存器确认连接；`target_memory` / `watch_variables` 读写 RAM；`rtt_start` 定位 RTT 控制块。
- 如果连接会触发复位/停机，提前告知用户对目标运行的影响。

## 输出

- 明确列出已尝试的 interface/target、实际报错原文（截断）、失败原因分类（驱动/接线/脚本/保护位/供电）与下一步可执行检查。
- 不确定时明确说「未识别到 / 需要用户确认」，不要拿占位命令假装成功。

## 完成判据

- target_info 只读连接成功。
- interface/target/接线/供电逐项排除；失败时给出下一步可执行检查。
