---
name: schematic-pin-analysis
description: Use when 需要从原理图/网表快速精准识别 MCU 引脚分配、外设连接（UART/I2C/SPI/CAN/USB/ADC/PWM）、核对固件引脚配置、排查接线冲突/错接或回答"某个引脚接了什么/哪个引脚是 LED/UART/按键"等问题。
platforms: [any]
peripherals: [gpio, uart, i2c, spi, can, usb, adc, pwm, swd]
applies_when: 需要从原理图/网表识别引脚功能并与固件交叉校验时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# schematic-pin-analysis：原理图分析与引脚精准识别（通用）

## 目标

从原理图/网表快速得到**准确的 MCU 引脚 → 网络 → 外围器件**表，并与固件配置交叉校验，支持硬件排查与引脚复用规划。

## 精度分级（先告诉用户证据等级）

| 来源 | 精度 | 说明 |
|---|---|---|
| KiCad XML 网表（.xml） | **精确 100%** | 推荐首选：KiCad → 文件 → 导出 → 网表 → KiCad XML / `kicad-cli sch export netlist --format kicadxml` |
| Eagle `.sch` | **精确 100%** | XML 中 `nets/pinref` 即完整连接 |
| Protel/Telesis `.net` | **精确 100%** | `(NetName (U1-PA0 ...))` 连接 |
| KiCad 6+ `.kicad_sch` | **几何推断** | 内置符号库 + 导线/标签连通 + 变换自适应打分；常见单页原理图命中率高，多子页/层次图/自定义库可能缺失，输出会标注 confidence |
| Altium `.SchDoc` / PDF / 图片 | **不支持直接解析** | `.SchDoc` 为二进制 OLE；请先在 EDA 中导出网表（KiCad XML / Protel .net）再分析 |

## 工具链路（KittyBro）

1. `schematic_analyze {}`：自动搜索工程内原理图/网表并分析；或 `{ "path": "hardware/board.kicad_sch", "mcu_ref": "U1" }` 指定文件与 MCU。
2. 阅读返回：
   - `summary`：MCU 位号/型号、识别芯片、连接引脚数、外设统计、几何命中率/耗时；
   - `pins`：按 SWD/复位/BOOT/晶振/电源/外设/GPIO 排序，含 `pin`(物理脚号)、`pinName`(如 PA9)、`net`、`peripheral`、`connections`（外围器件位号/值/脚）；
   - `firmwareCheck`：自动解析工程内 CubeMX `.ioc`，列出固件与原理图不一致项（如固件配成 UART 但原理图接 LED）。
3. 精度不够（`confidence` 为 `heuristic` 或返回 `.SchDoc`/PDF 提示）时：明确告知用户导出 XML 网表/Protel 网表后重试，**不要编造引脚连接**。
4. 与固件代码交叉验证：
   - `code_map` 找 GPIO/外设初始化函数（`MX_GPIO_Init`、`HAL_GPIO_Init`、`gpio_init`、Pinmux）；
   - `search_text` 搜 `PA9|GPIO_PIN_9|USART1_TX|LED|KEY` 等，核对引脚复用与原理图是否一致；
   - `register_lookup` / `chip_info` 确认该引脚是否支持目标外设（AF 复用、ADC 通道、5V 容忍等）。
5. 需要修改时先给出「引脚-功能-冲突」表，再改代码；外设/DMA/时钟/引脚复用冲突要重点提示。

## 常见排查点

- **引脚复用冲突**：同一外设通道/引脚被两处初始化；调试引脚（SWDIO/SWCLK）被当普通 GPIO 占用。
- **启动配置**：BOOT0/BOOT1 电平、NRST 外部阻容、晶振负载电容是否齐全。
- **电源域**：VDDA/VREF+/VBAT/VCAP 是否按手册连接（VDDA 缺失会导致 ADC/复位异常）。
- **驱动方向**：UART TX/RX 是否交叉、I2C 上拉是否存在、CAN 终端电阻、USB D+/D- 串联电阻。
- **固件 vs 原理图**：`.ioc`/`board_config` 与 `schematic_analyze` 不一致项必须逐条确认。

## 输出要求

- 用表格列出「MCU 引脚 | 网络 | 外设/类型 | 外围连接 | 置信度」，只列关键/被问到的引脚，其余给统计。
- 明确标注 [精确网表]/[几何推断]/[待实测]；对不确定项说明原因与下一步（导出网表、查手册、上电实测）。

## 完成判据

- 引脚矩阵与固件配置交叉校验完成。
- 不确定项标注置信度与人工核对方法，未把几何推断当事实。
