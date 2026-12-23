---
name: toolchain-setup
description: Use when 构建环境或工具链出问题：找不到 arm-none-eabi-gcc / make / cmake / idf.py / west / pio / UV4.exe / IarBuild.exe、Keil/CMake/PlatformIO/ESP-IDF/Zephyr/IAR 工程无法构建、路径或参数错误、工具链版本不匹配、include/链接脚本找不到。
platforms: [any]
applies_when: 构建/烧录/调试工具链缺失、版本不匹配或环境配置时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# toolchain-setup：构建环境与工具链排查（通用）

## 何时用

- `diagnose_build` 报 `env` 类错误：命令找不到、路径错误、工具链版本不对、CMake/Python 模块缺失。
- 新机器/新工程首次构建失败，需要判断是**环境问题**还是**代码问题**。
- Keil / IAR / STM32CubeIDE / CMake / PlatformIO / ESP-IDF / Zephyr 的构建入口配置不对。

## 工具闭环

1. `toolchain_doctor`：一次检测 43 项主流工具链与开源工具（arm-none-eabi/riscv/xtensa/avr/msp430/armclang GCC、SDCC、Rust、Keil UV4、IAR、CMake/Ninja/Make、PlatformIO、ESP-IDF、Zephyr、Arduino CLI、OpenOCD/pyOCD/probe-rs/J-Link/STM32CubeProgrammer/esptool/picotool/nrfjprog/st-flash/stm32flash/dfu-util/bossac/avrdude/lm4flash/stcgal/wchisp、QEMU/Renode、GDB/cppcheck/sigrok/ccache 等）路径与版本，生成构建/烧录/调试/仿真命令方案与缺失项安装提示；可 `apply:true` 把推荐构建命令写入工程（不覆盖已有命令）。
2. `project_overview`：看工程类型、构建命令、`toolchain_versions`、`extra_tools` 与 `debug_hints`（OpenOCD target/烧录线索）。
3. `diagnose_build`：读 `env_issues` 与 `diagnostics[].category == 'env'`；先区分环境问题与源码问题。
4. `probe_list` / `target_info`：检查探针与目标只读连接（init/targets），确认接线/供电/驱动；烧录前先验证连接。
3. `search_text { query, include: "CMakeLists.txt,*.cmake,Makefile" }` / `read_file`：核对编译选项、宏、include 路径、链接脚本路径。
4. 需要用户操作本机环境时，给出**具体命令与验证方法**，不要假设已安装。

## 常见环境问题速查

| 现象 | 先查 | 处理建议 |
|---|---|---|
| `arm-none-eabi-gcc: not found` / 不是内部或外部命令 | PATH 是否含工具链 bin 目录 | 安装 Arm GNU Toolchain 并把 `.../bin` 加入 PATH；或在「工程」页填写完整路径的构建命令 |
| Keil 工程无法命令行构建 | `UV4.exe` 路径、`.uvprojx` 与 Target 名 | 构建命令示例：`"C:/Keil_v5/UV4/UV4.exe" -r proj.uvprojx -t Target -o build.log`；查看 build.log |
| IAR 工程 | `IarBuild.exe` 路径、配置名 Debug/Release | `IarBuild.exe xxx.ewp -build Debug`；当前版本不会自动生成 IAR 构建命令，需在「工程」页填写 |
| CMake 找不到编译器/交叉工具链 | `CMakePresets.json`、toolchain file、`cmake --version` | 配置预设或 `-DCMAKE_TOOLCHAIN_FILE=...`；区分宿主 gcc 与 arm-none-eabi-gcc |
| PlatformIO 找不到 pio / 下载失败 | `pio` 是否在 PATH、网络/代理 | `pio run` / `pio run -e <env>`；必要时配置 `platformio.ini` 的 `platform` 版本与镜像 |
| ESP-IDF 找不到 idf.py / 组件 | 是否执行过 `export.bat`/`export.sh`（IDF_PATH、Python 环境） | 在 ESP-IDF 终端里运行 `idf.py build`；或把 export 后的环境写入构建命令 |
| Zephyr west build 失败 | Zephyr SDK、`west`、`BOARD`、`ZEPHYR_BASE` | `west build -b <board>`；确认 `west.yml`/manifest 与 SDK 路径 |
| 缺头文件/库 | include 路径、组件依赖、子模块 | `diagnose_build` 的 `header_candidates`；补齐依赖或修正路径，不要靠删 build 目录掩盖 |
| 版本不匹配 | gcc/ld/newlib 版本、浮点 ABI（soft/hard） | 统一工具链版本与 `-mfloat-abi/-mfpu`；报错里核对 `--version` |

## 原则

- **先定位哪一层**：命令不存在（环境）→ 参数/路径（配置）→ 编译错误（源码）→ 链接错误（符号/内存）。
- 一次只改一个变量（PATH、命令、参数、文件），改完重新 `diagnose_build` 验证。
- 不伪造“已构建成功”；给出命令、退出码与日志证据，未验证写 `[待实测]`。

## 完成判据

- 构建/烧录/调试所需工具均可执行，版本已记录。
- 缺失项有安装步骤或替代方案，环境变量可复现。
