# 多工程适配实测报告（2026-12-26）

## 样本

下载目录：`E:\Data\kittybro-samples`（公开上游样本，不入本仓库）

| 样本 | 来源 | 生态 |
|---|---|---|
| RM-JIT-RC | 本地真实工程 | STM32F407 / CubeMX / CMake / 多 Profile |
| Zephyr example-application | `zephyrproject-rtos/example-application` main 归档（65 files） | Zephyr / CMake |
| ESP-IDF blink | `espressif/esp-idf` `examples/get-started/blink` 原始文件 | ESP-IDF / ESP32 系列 |
| Pico SDK blink | `raspberrypi/pico-examples` 的根 CMake + blink + README 官方子集 | RP2040 / Pico SDK |
| PlatformIO wiring-blink | `platformio/platformio-examples` develop 归档的 `wiring-blink` | PlatformIO / Arduino（uno / featheresp32 / teensy31） |

说明：

- pico-examples 完整 tar 在 90s 下载中截断，因此只保留完整提取的根 CMakeLists、blink、README 等官方子集，不声称是完整仓库。
- `rust-embedded/cortex-m-quickstart` 已弃用，当前归档仅剩 README；不作为可运行样本。

## sidecar `project-context` 实测（真实执行）

| 样本 | 识别类型 | MCU | ELF | 扫描文件/发现 | 耗时 |
|---|---|---|---:|---:|---:|
| RM-JIT-RC | CMake | STM32F407IGH6 | 3 | 486 / 41 | 1272 ms |
| Zephyr example-application | CMake | 未识别 | 0 | 7 / 0 | 82 ms |
| ESP-IDF blink | ESP-IDF | ESP32 | 0 | 1 / 0 | 75 ms |
| Pico SDK blink 子集 | CMake | RP2040 | 0 | 1 / 0 | 68 ms |
| PlatformIO wiring-blink | PlatformIO | uno | 0 | 1 / 0 | 69 ms |

原始数据：`artifacts/adaptation-matrix.json`。

## Rust `scan_project` 泛化（自动测试）

新增 `project::tests` 覆盖：

- PlatformIO + Arduino：识别 `platformio` / `arduino`，解析 `[env:*]` 为 profiles（esp32dev/native）；
- ESP-IDF：识别 `esp-idf` / `esp32`，docs 包含 `sdkconfig.defaults`；
- Zephyr：识别 `zephyr`；
- Keil MDK（`.uvprojx` + `MDK-ARM`）、IAR（`.ewp`）、Make（Makefile）；
- 真实下载的 Zephyr / ESP-IDF / Pico / PlatformIO 样本实际扫描断言通过；
- 非 Git 工程产生“未检测到 Git”警告而非误判失败。

新增能力标签：`esp-idf`、`esp32`、`zephyr`、`arduino`、`iar`、`make`、`rust-project`、`rust-embedded`、`stm32cubeide`、`pico-sdk`、`rp2040`。

## 尚未实测 / 边界

- 未安装 ESP-IDF、Zephyr SDK、Pico SDK、PlatformIO 目标平台包，因此未对上述样本执行真实固件构建/烧录；本轮验收是工程探测、工程卡字段、子集静态扫描与上下文输出。
- Zephyr example-application 的 MCU 未从 README/board 参数推断；仍需 `west build -b <board>` 明确 board。
- PlatformIO wiring-blink 的 profile 解析已验证；未运行 `pio run`（会下载平台工具链）。
- 未提交/推送这些上游样本；仅本地适配测试。

## 追加：真实用户项目 ESP-IDF v5.3.x 多工程工作区（2026-12-26）

- 路径：`F:\qianrushi\xiangmu\ESP-IDF(v5.3.x)`（只读扫描）。
- 结构：根目录无单一 CMake/sdkconfig，包含 `00_basic`、`01_led`、…、`25_1_camera` 等多个独立 ESP-IDF 工程；`.vscode/settings.json` 指向本机 ESP-IDF 工具链/COM33。
- 实测 sidecar `project-context`：kind `ESP-IDF 工作区（多工程）`，mcu `ESP32-S3`，37 个子工程，扫描 1118 文件、40 条静态发现，约 2984ms。
- Rust `scan_project`：新增测试用真实路径断言 kind/caps/profiles（含 00_basic、01_led、04_uart、25_1_camera，≥30 个子工程）；同时从子工程 sdkconfig 提取 `CONFIG_IDF_TARGET="esp32s3"`，新增 `target-esp32s3` capability（单测断言，前端映射为 `MCU ESP32-S3`）；project 测试 3 项通过。
- 工作区 profiles 的构建命令：`idf.py -C "<子工程>" build`；需先在 PowerShell 执行 ESP-IDF 的 `export.ps1` 初始化环境。未执行实际固件构建（本轮不修改该工程，也不触碰硬件）。
