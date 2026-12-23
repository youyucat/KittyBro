---
name: memory-optimization
description: Use when 需要核对或优化 MCU 的 Flash/RAM 占用、分析 ELF/MAP 段与符号大小、解决 region overflow 链接失败、评估 printf/浮点库/堆开销、检查栈溢出风险或做改动前后内存增量对比。
platforms: [any]
applies_when: Flash/RAM 超预算、需要看段与 Top 符号、减少 printf/浮点开销时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# memory-optimization：Flash / RAM 内存账（通用）

## 何时用

- 链接报 `region overflowed` / `will not fit` / Keil `L6406E` 等空间不足。
- 需要回答“Flash/RAM 用了多少、还剩多少、谁最占空间、这次改动涨了多少”。
- 优化代码体积/内存、评估 `printf`/浮点/库函数开销。

## 工具闭环

1. `analyze_memory`（首选）：解析 ELF 给出 Flash/RAM 已用/容量/百分比、段分布、Top 符号、浮点/printf/堆线索，并与上次快照比较增量；没有 ELF 时回退解析 MAP。
2. `symbol_lookup { query, limit }`：按名字/正则查符号大小，确认某模块/函数占多少。
3. `chip_info`：核对芯片典型 Flash/RAM 容量（与链接脚本交叉检查）。
4. `diagnose_build`：构建失败时看是否属于 linker-overflow。
5. `config_audit`：核对 FreeRTOS 堆/最小栈、链接脚本 `_Min_Heap_Size/_Min_Stack_Size` 与 RAM 容量的比例是否合理。
6. `linker_audit`：审计 MEMORY 区域重叠/超芯片容量、栈顶位置、`.data` 的 LMA 与 RAM 预算；`stack_usage` 解析 `.su` 看函数栈帧 Top 与高风险帧（需编译加 `-fstack-usage`）。

## 口径（必须说清楚）

- **Flash** ≈ `.text + .rodata + .data(加载值) + .isr_vector + .init_array/.ARM.exidx` 等可加载段。
- **RAM 静态** ≈ `.data + .bss + .noinit`（含堆/栈符号但非运行期峰值）。
- 运行期栈/堆峰值不在静态统计里：需用填充水位法或 RTOS `uxTaskGetStackHighWaterMark` 实测。
- 容量来源：工程配置或链接脚本 `MEMORY` 区；多 RAM 域（CCM/DTCM/ITCM/SRAM1…）要分别核对。

## 常见优化顺序（先看数据再动手）

1. **先删最大头**：看 Top 符号；优先处理大缓冲区/大常量表/重复的库代码。
2. **编译选项**：`-Os`/`-ffunction-sections -fdata-sections` + `--gc-sections`；确认未用的 HAL/协议栈未被整体链接。
3. **printf/浮点**：`printf` 系列 + `%f` 可能拉入数 KB~十几 KB（newlib `_dtoa`、软浮点）；改用精简日志、`newlib-nano`、`-u _printf_float` 按需开启。
4. **C++/异常/RTTI**：嵌入式默认关闭；确认链接脚本/编译选项。
5. **RAM**：大数组改 `static const` 进 Flash、DMA 缓冲区按对齐要求静态分配、检查栈大小与最深调用链；避免大局部数组。
6. **改一点测一次**：用 `analyze_memory` 的 compare 看增量，保留改前/改后数字。

## 输出

- 账本表：Flash used/cap/%、RAM used/cap/%、Top 5 符号、与上次对比增量。
- 结论分 `[实测]`（ELF 统计）/`[理论]`（优化预估）/`[待实测]`（栈高水位、运行期峰值）。

## 完成判据

- Flash/RAM 占用与预算有对比数据，增量来源（段/符号）已定位。
- 无 region overflow，复测通过。
