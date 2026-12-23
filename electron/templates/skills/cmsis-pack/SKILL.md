---
name: cmsis-pack
description: Use when 需要使用 CMSIS-Pack / Device Family Pack（DFP）/ BSP、查找或使用 SVD 文件与外设寄存器描述、安装 pack 给 pyOCD/Keil/IAR 用、理解 pack 里的设备头文件/启动文件/烧录算法（FLM），或在 register_lookup 查不到芯片定义时定位 pack 或头文件。
platforms: [stm32, arm]
applies_when: 寄存器/外设定义缺失、DFP/SVD/Flash 算法安装与定位时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# cmsis-pack：CMSIS-Pack / SVD / DFP 使用指南（通用）

## Pack 里有什么

| 内容 | 说明 | 典型用途 |
|---|---|---|
| `.pdsc` | 包描述（设备、内存、组件、版本） | 了解芯片 Family/Device、内存布局、Flash 算法引用 |
| `Device/Include/*.h` | 设备头文件（寄存器结构体/位定义） | 裸机/HAL 编译；`register_lookup` 的 CMSIS 头解析来源 |
| `*.svd` | CMSIS-SVD 外设寄存器 XML | `register_lookup` 查寄存器/位域/枚举；调试器寄存器视图 |
| `startup_*.s` / `system_*.c` | 启动文件/系统时钟初始化 | 向量表、栈顶、SystemInit |
| `*.FLM` | Flash 烧录算法（Keil 格式） | pyOCD/J-Link/Keil 烧录使用；OpenOCD 用自身 flash 驱动 |
| Examples/BSP | 板级支持示例 | 外设初始化参考 |

## 常见安装位置（本机自动检索线索）

- `%CMSIS_PACK_ROOT%`（若设置）
- Windows：`%LOCALAPPDATA%\Arm\Packs\<Vendor>\<Pack>\<Version>\`、`%LOCALAPPDATA%\Keil_v5\ARM\PACK\`、`C:\Keil_v5\ARM\PACK\`
- STM32Cube：`%USERPROFILE%\STM32Cube\Repository\STM32Cube_FW_*`（含 SVD/头文件/HAL）
- 项目内：任何 `.svd`、`*_reg.h`、`*_regs.h`、设备头文件
- 获取渠道：`cmsis-pack-manager`（pyOCD Python API）、Keil Pack Installer、厂商官网/GitHub（如 STM32Cube、nRF Connect SDK、ESP-IDF 组件）

## 工具闭环

1. `register_lookup` 未找到外设/寄存器时：先把匹配的 `.svd` 放进工程（或 `svd_path` 指定），或 `header_path` 指定设备头文件；本机会自动尝试 `%LOCALAPPDATA%\Arm\Packs` 等目录。
2. `chip_info` 给出芯片系列的 `svdHints/headerHints` 与官方文档入口，据此确定要下载哪个 DFP/固件包。
3. `toolchain_doctor` 看 pyOCD/probe-rs/Keil/IAR 是否可用；pyOCD 需要 pack 才能识别新芯片（`pyocd list --targets` 可查已装 target）。
4. `project_overview` 看工程 `key_files.svd` 与工具链路径。

## 常见问题速查

| 现象 | 先查 |
|---|---|
| `register_lookup` 找不到外设/寄存器 | 工程无 SVD/头文件；`.svd` 文件名与 MCU 线索不匹配；用 `svd_path/header_path` 指定 |
| pyOCD 报 unknown target | 缺对应 DFP pack；安装后 `pyocd list --targets` 验证 |
| Keil 能烧但 OpenOCD 不行 | OpenOCD 使用自己的 flash 驱动而非 `.FLM`；需要正确 `target/*.cfg` |
| 头文件与芯片型号不匹配 | DFP/固件包版本与具体型号后缀（Flash/RAM/封装）不一致，核对 `.pdsc`/数据手册 |
| SVD 解析结果缺少字段 | SVD 版本/derivedFrom/dim 差异；用原始 XML 或头文件交叉核对 |

## 纪律

- 寄存器地址/位域以 SVD/头文件为准，不要凭记忆写；不同系列头文件不可混用（如 STM32F4 与 GD32F4）。
- 安装/替换 pack 属于环境变更：说明来源与版本，并让用户确认后执行。

## 完成判据

- 寄存器/外设定义来自实际安装的 DFP/SVD 或工程头文件。
- register_lookup 能解析到地址与位域，来源已记录。
