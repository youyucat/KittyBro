---
name: oss-embedded-tools
description: Use when 需要选择或组合开源嵌入式工具链与调试/仿真/分析工具：OpenOCD、pyOCD、probe-rs、stlink-tools、PlatformIO、Zephyr west、ESP-IDF、CMSIS-Pack、QEMU/Renode 仿真、sigrok 逻辑分析仪、RTT、ccache、GCC binutils/cppcheck/clangd 等；快速定位本机已装工具并给出命令。
platforms: [any]
applies_when: 选型开源工具（OpenOCD/pyOCD/sigrok/QEMU 等）或替代商业工具时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# oss-embedded-tools：开源嵌入式工具选型与组合（通用）

## 工具全景（按任务选）

| 任务 | 首选开源工具 | 备选/厂商工具 |
|---|---|---|
| ARM 构建/链接/binutils | Arm GNU Toolchain（arm-none-eabi-gcc/size/objdump/readelf/addr2line/gdb） | Keil AC6、IAR、LLVM/clang |
| 构建系统 | CMake + Ninja、Make、PlatformIO、Zephyr west、ESP-IDF idf.py、Arduino CLI | Keil UV4、IAR IarBuild、STM32CubeIDE |
| 调试/烧录探针 | OpenOCD、pyOCD、probe-rs、stlink-tools（st-flash/st-info） | J-Link、STM32CubeProgrammer、厂商下载器 |
| 串口/DFU/Bootloader 烧录 | esptool、stm32flash、dfu-util、bossac、avrdude、picotool、lm4flash | 厂商 ICP、UniFlash |
| 全系统仿真 | Renode（外设模型/GDB/自动化）、QEMU（指令级、CI 快速验证） | 硬件在环 |
| 日志/追踪 | 串口日志、SEGGER RTT（JLinkRTTLogger/RTT Viewer）、SWO | 厂商 trace |
| 波形/协议分析 | sigrok-cli + PulseView（UART/SPI/I2C/CAN 解码） | 示波器/逻辑分析仪 |
| 静态分析/索引 | cppcheck、clang-tidy、clangd（compile_commands.json） | 厂商检查器 |
| 构建加速 | ccache | 分布式编译 |
| 嵌入式 Rust | cargo/rustc + probe-rs runner | C/C++ 混合 |

## 使用闭环

1. `toolchain_doctor`：一次检测 43 项工具路径/版本，生成当前工程的构建/烧录/调试/仿真命令方案；缺失项有安装提示。
2. `probe_list` → `target_info`：先用 OpenOCD 只读 `init; targets` 验证探针、接线、供电与 target 脚本；再考虑烧录。
3. 需要命令时用 `run_command`（高风险审批）或参考 `toolchain_doctor` 输出的命令让人执行；烧录只在用户明确要求时用 `flash_firmware`（`confirm:"FLASH"` + 审批）。
4. 无硬件或早期验证：QEMU（`-kernel fw.elf -nographic -s -S`，GDB :1234）/ Renode（LoadELF + 外设模型），注意外设行为与真实芯片有差异，结果标 `[理论]`。
5. 波形疑问用 sigrok-cli 采集/解码（如 `sigrok-cli -d <driver> --channels D0,D1 -c uart:baudrate=115200`），先确认采样率与阈值。

## 常用命令速查（Windows/Linux 通用思路）

- OpenOCD 只读探测：`openocd -f interface/stlink.cfg -f target/stm32f4x.cfg -c "init; targets; shutdown"`
- pyOCD：`pyocd list`、`pyocd flash -t <target> fw.elf`、`pyocd gdbserver -t <target>`
- probe-rs：`probe-rs list`、`probe-rs download --chip <chip> fw.elf`、`probe-rs gdb --chip <chip>`、`probe-rs run --chip <chip>`
- stlink-tools：`st-info --probe`、`st-flash --reset write fw.bin 0x08000000`
- 分析：`arm-none-eabi-size -A fw.elf`、`arm-none-eabi-nm --size-sort`、`arm-none-eabi-objdump -d`、`arm-none-eabi-addr2line -e fw.elf 0x08001234`
- 仿真：`qemu-system-arm -M mps2-an385 -kernel fw.elf -nographic -s -S`；Renode `renode --console`

## 纪律

- 同一架构优先统一工具链版本与浮点 ABI（soft/hard）；混用会导致链接/运行异常。
- 工具输出为证据，命令要可复现；固件烧录、Option Bytes、读保护操作默认由人确认。

## 完成判据

- 所选工具在本机可执行并给出真实输出。
- 替代方案、许可与维护状态已说明。
