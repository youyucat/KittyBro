---
name: zephyr-workflow
description: Use when 开发或排查 Zephyr RTOS 工程：west build/flash/debug/attach、board target、devicetree overlay 与 pinctrl、prj.conf/Kconfig 与 menuconfig、sysbuild/MCUboot 多镜像、twister 测试、LTO/优化与 RAM/Flash 报告。
platforms: [zephyr]
peripherals: [gpio, uart, i2c, spi]
applies_when: Zephyr 工程的 west 构建、DTS overlay、Kconfig 与 twister 流程时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# zephyr-workflow：Zephyr 工程工作流（通用）

## 环境前提

- `west`、Zephyr SDK、`ZEPHYR_BASE` 就绪；`toolchain_doctor` 可看 west/交叉工具链是否可用。
- 每个命令需在 west workspace 顶层（或已设置 ZEPHYR_BASE）执行；常用 `west topdir` 确认。

## 常用命令

| 目的 | 命令 |
|---|---|
| 构建 | `west build -b <board> [app_dir]`（如 `nrf52840dk/nrf52840`、`stm32f4_disco`） |
| 清理重建 | `west build -t pristine` 或 `-p always` |
| 配置 | `west build -t menuconfig`（保存到 prj.conf/overlay） |
| 烧录 | `west flash`（需探针/runner；先 `probe_list`/`target_info` 验证） |
| 调试 | `west debug` / `west attach`（OpenOCD/pyOCD/J-Link 后端） |
| 报告 | `west build -t ram_report` / `rom_report` |
| 测试 | `twister -p <board> -T tests/` |

## 配置与设备树（最常出问题）

- **Kconfig**：`prj.conf`（项目默认）+ `boards/<board>.conf` + `*.conf` overlay；`CONFIG_MAIN_STACK_SIZE`、`CONFIG_SYSTEM_WORKQUEUE_STACK_SIZE`、`CONFIG_ASSERT`、`CONFIG_STACK_SENTINEL` 用 `config_audit` 检查。
- **Devicetree**：`boards/<board>.dts` + `*.overlay`（`-DDTC_OVERLAY_FILE=...`）；修改外设 status、引脚 pinctrl、时钟与分区时用 `board_config { query }` 查节点/属性，改完重新构建生成 `devicetree_generated.h`。
- **pinctrl**：外设节点需引用 `pinctrl-0 = <&xxx_default>;`，对应 `&pinctrl { xxx_default: xxx_default { pins = <...>; }; }`；引脚复用必须与原理图核对。
- **多镜像/sysbuild**：MCUboot + 应用用 `west build --sysbuild`；分区见 DTS `fixed-partitions`，签名/滚动升级见 `bootloader-iap` 与 `firmware-security`。

## 排查闭环

1. 构建/配置：`diagnose_build` → `config_audit`；DTS 报错常见于节点 label 拼写/属性类型（`<...>` 与 `"..."` 混用）或缺少 pinctrl 引用，用 `board_config` + `search_text` 核对。
2. 内存：`analyze_memory`（ELF）对照 `linker_audit` 与 `west ... ram_report`；Zephyr 常有多 RAM 域（SRAM1/DTCM），注意链接脚本文本。
3. 崩溃：Zephyr fatal error / `Backtrace` 用 `backtrace_decode` 映射；HardFault 用 `diagnose_fault`；确认 ELF 与烧录固件一致。
4. RTOS 行为：任务卡死/栈溢出/优先级反转按 `rtos-debug` 排查；串口/日志用 `serial-debug`（RTT 可用 `probe-rs attach --rtt` 或 J-Link RTT，注意日志缓冲阻塞）。
5. 启动/中断不触发：`vector_table` 检查向量表与初始 SP。

## 纪律

- `west flash`/调试器可能改写真实芯片：默认由人执行；自动执行用 `flash_firmware`（`confirm:"FLASH"` + 审批）。
- 修改 `prj.conf`/DTS 后必须重新构建并确认生成的配置（不要只改 build 目录里的生成文件）；结论标 `[实测]/[理论]/[待实测]`。

## 完成判据

- west build 通过，烧录后串口有预期日志。
- DTS overlay/prj.conf 变更已复核，无未解释的 Kconfig 冲突。
