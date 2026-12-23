---
name: greenfield-bootstrap
description: Use when 面对空目录、新工程或尚未识别的工程类型，需要从零创建嵌入式工程并自主决定 MCU、框架、目录结构、构建/烧录方式与验证闭环时。强调模型自主决策，而不是固定脚手架步骤。
platforms: [any]
applies_when: 空目录从零创建可构建、可烧录的最小嵌入式工程时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# greenfield-bootstrap：空工程自主启动（模型主导）

## 原则

- **自主决策**：环境探测、框架选型、文件创建与工程配置由你完成，不要等用户手动填表单或点「重新识别」。
- **只向用户确认硬件事实**：MCU 型号/板卡、外设接线、供电电压、是否允许烧录/操作真实设备等无法从环境推断的关键事实才问；其余（构建工具、目录结构、初始化代码）你要给出方案并执行。
- **最小闭环优先**：先让最小固件可构建、可验证（LED/串口打印/版本号），再逐级加外设与协议。

## 第一步：自主探测环境（可并行调用）

1. `workspace_info` + `list_dir`：确认空工程/现状、识别到的类型与 MCU、已有标记文件。
2. `toolchain_doctor`：探测本机 43 项工具链与探针，拿到可用编译/烧录/调试方案与安装提示。
3. `chip_info`（用户给了型号或工程已识别 MCU）：Flash/RAM、内核、外设、OpenOCD/pyOCD 烧录线索、参考手册线索。
4. `serial_list_ports` / `probe_list`：确认现有串口与探针；只读，不连接目标。
5. 需要硬件引脚事实时：`board_config`（.ioc/DTS）、`schematic_analyze`（原理图/网表）；只有 PDF/PNG 时说明限制，不编造引脚。

## 第二步：自主选型（根据 MCU + 本机工具链决定）

| 条件 | 推荐框架/构建 | 说明 |
|---|---|---|
| 通用 MCU + 已装 arm-none-eabi-gcc/CMake | **裸机 CMake + GCC**（或 Make） | 最少依赖、最易自动构建；需提供/生成启动文件、链接脚本、system 初始化 |
| 已装 PlatformIO | **PlatformIO**（`platformio.ini`） | 自动管理框架/板卡/烧录，适合快速起步 |
| ESP32/ESP8266 + ESP-IDF | ESP-IDF（`idf.py`） | 需要 IDF 环境；或 PlatformIO 的 espressif32 |
| Zephyr + west | Zephyr | 需 `west build -b <board>` |
| Arduino 生态/教学板 | Arduino CLI（`.ino` + `--fqbn`） | 适合 AVR/ESP 快速验证 |
| Keil/IAR 已安装且用户要求 | Keil MDK / IAR EWARM | 生成 `.uvprojx`/`.ewp` 较复杂，优先让用户在 IDE 新建后你补代码 |

同一工程选择一种构建系统即可；不要同时堆 CMake + PlatformIO + Makefile 造成歧义。

## 第三步：创建最小工程（自主执行）

1. `write_file` 创建文件（父目录自动创建），例如裸机/CMake 常见最小集：
   - `CMakeLists.txt`（ARM GCC toolchain、CPU/FPU 选项、链接脚本、`-Wl,-Map=...`、生成 `.elf/.bin/.hex`）
   - `src/main.c`（时钟/GPIO 初始化 + 已知寄存器/芯片库信息或 HAL 桩；**寄存器地址必须来自 chip_info/register_lookup/工程头文件，不凭记忆编造**）
   - 启动文件/链接脚本（无厂商工程时给出最小可解释模板，并在回复中说明需按芯片内存布局核对）
   - `.gitignore`、`README.md`（构建/烧录/串口操作）
2. 可选用 `init_project_protocol` 写入 `AGENTS.md` 与 `ai/contract.md`、模板技能到工程，后续协作遵守约定。
3. 写入 `CMakeLists.txt`/`Makefile`/`platformio.ini` 等标记文件后系统会**自动重新识别**工程类型；也可显式调用 `project_update { redetect: true }` 确认。

## 第四步：写入工程配置（不再需要用户手填）

用 `project_update` 设置：
- `mcu`（用户确认或从工程/芯片线索确定的型号）；
- `buildCommand`（若自动识别成功可省略；否则填入实际命令，如 `cmake -S . -B build -DCMAKE_TOOLCHAIN_FILE=... && cmake --build build`）；
- `flashCommand`（按芯片/探针给出，如 OpenOCD/pyOCD/esptool/st-flash；占位符要说明）；
- `serial`（默认 115200 或按工程/日志确定）。
`toolchain_doctor { apply: true }` 可在工程类型可识别时自动写入推荐构建命令。

## 第五步：构建—诊断—修复闭环（留证据）

1. `build_project` → 失败时 `diagnose_build`（结构化错误+源码上下文）→ `edit_file` 精确修复 → 重复直到成功；
2. 成功后：`list_artifacts` / `inspect_artifact`（ELF/HEX/BIN、SHA-256、大小）、`analyze_memory`（Flash/RAM 账）、`symbol_lookup`（符号/地址）、`vector_table` / `linker_audit` / `static_check` 按需检查；
3. 交付前 `verify_all` 出评分卡；每个结论区分 `[实测]` / `[理论]` / `[待实测]`（构建通过 ≠ 真机通过）。

## 第六步：烧录与运行确认

- 烧录默认由用户执行或用户明确要求后用 `flash_firmware`（`confirm:"FLASH"`，安全模式会审批；先记录 SHA-256/命令）；
- 有探针时：`target_connect → target_registers / target_memory` 验证连接；有串口：`serial_open`/`serial_recent` 观察启动日志；
- 首次上电/新板遵循 `embedded-bringup` 的分级使能安全要求（限流供电、动力负载离地等）。

## 输出要求

- 先给一句方案摘要（MCU/框架/目录/命令），再列创建与修改的文件、构建结果、评分卡与未验证项；
- 未确认的硬件事实（引脚、时钟、链接脚本内存布局）明确标出并给核对方法，不假装已验证。

## 完成判据

- 最小工程可构建并烧录，串口有可识别输出。
- 构建/烧录命令已写入工程配置，后续可直接复现。
