---
name: esp-idf-workflow
description: Use when 开发或排查 ESP32/ESP32-S3/C3/C6/H2/C2 的 ESP-IDF 工程：idf.py set-target/build/menuconfig/size/flash/monitor/erase-flash、sdkconfig 与 sdkconfig.defaults、分区表/组件、WiFi/BLE/FreeRTOS 配置、core dump、回归测试与 CI 构建。
platforms: [esp-idf, esp32]
peripherals: [uart, wifi, flash]
applies_when: ESP-IDF 工程的构建、menuconfig、分区表、烧录监视与 core dump 排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# esp-idf-workflow：ESP-IDF 工程工作流（通用）

## 环境前提

- `idf.py` 必须在已 export 的 ESP-IDF 环境终端中可用（IDF_PATH、Python 虚拟环境、目标工具链 PATH）；`toolchain_doctor` 可看 idf.py/xtensa/riscv/esptool 是否就绪。
- 目标芯片（ESP32/S3/C3/C6/H2/C2）与工具链匹配：Xtensa（ESP32/S2/S3）用 xtensa-esp-elf-*；RISC-V（C3/C6/H2/C2）用 riscv32-esp-elf-*。

## 常用命令

| 目的 | 命令 |
|---|---|
| 设置目标 | `idf.py set-target esp32s3` |
| 配置 | `idf.py menuconfig`（修改后落在 `sdkconfig`） |
| 构建 | `idf.py build` |
| 大小分析 | `idf.py size` / `idf.py size-components` / `idf.py size-files` |
| 烧录+监视 | `idf.py -p <PORT> flash monitor` |
| 擦除 Flash | `idf.py -p <PORT> erase-flash`（危险：清空 NVS/分区，由人确认） |
| 仅监视 | `idf.py -p <PORT> monitor`（退出 Ctrl+]） |
| 组件 | `idf.py add-dependency` / `idf_component.yml` / `components/` |

## 配置与分区

- 默认值放 `sdkconfig.defaults`（可提交仓库），本机 `sdkconfig` 是生成结果；改关键项后同步默认文件，避免只在本机生效。
- `CONFIG_ESPTOOLPY_FLASHSIZE`、`CONFIG_PARTITION_TABLE_CUSTOM`、`partitions.csv` 必须与模组实际 Flash 容量/偏移一致；OTA 需双 OTA 分区与 otadata。
- 主任务栈（`CONFIG_ESP_MAIN_TASK_STACK_SIZE`）、FreeRTOS tick、栈溢出检测、优化等级用 `config_audit` 检查；`CONFIG_COMPILER_OPTIMIZATION` 发布常用 `-Os`。

## 排查闭环

1. 构建/配置问题：`diagnose_build`（idf.py/ninja/CMake 报错）→ `config_audit` → `analyze_memory`。
2. 崩溃/Backtrace（`Guru Meditation Error` / `Backtrace: 0x...`）：
   - 若 `CONFIG_ESP_SYSTEM_PANIC_PRINT_REBOOT`/core dump 开启，把 Backtrace 文本交给 `backtrace_decode`（映射符号与源码行）；
   - 结合 `diagnose_fault`（若是 HardFault/总线错误）与 `vector_table`；
   - 确认 ELF 与设备固件版本一致（`flash_firmware`/`analyze_memory` 记录 SHA-256）。
3. 运行日志：`serial-debug` 观测启动日志、看门狗（TWDT）、任务看门狗与堆/栈余量（`esp_get_free_heap_size`、`uxTaskGetStackHighWaterMark`）。
4. 引脚/外设：用 `search_text` 找 `gpio_config`/`i2c_param_config` 等配置；寄存器细节用 `register_lookup`（ESP-IDF 寄存器宏 `*_REG` / `*_S` / `*_V` 已支持）。

## 纪律

- 烧录/擦除/改 eFuse 与 Flash 加密由人执行或显式 `flash_firmware`（双确认）；改 eFuse/安全配置前确认不可逆风险（见 `firmware-security`）。
- 不要手动改 `build/` 下生成文件；改 `sdkconfig.defaults` 或组件源码后重新构建并留证据。

## 完成判据

- idf.py build 通过；烧录后 monitor 出现预期启动日志。
- 分区表/sdkconfig 变更已复核，size 无溢出。
