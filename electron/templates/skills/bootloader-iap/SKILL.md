---
name: bootloader-iap
description: Use when 需要设计或排查 Bootloader / IAP / OTA 固件升级：分区与向量表偏移（VTOR）、Bootloader 跳转 App、镜像头/CRC/签名校验、双 Bank/回滚、升级失败防变砖、串口/CAN/无线 IAP 传输与断电恢复。
platforms: [stm32, esp32]
peripherals: [flash, uart, usb]
applies_when: 需要 IAP/OTA、分区跳转、双 Bank 回滚或升级变砖排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# bootloader-iap：Bootloader / IAP / OTA（通用）

## 何时用

- 应用需要远程升级（OTA/IAP）、Bootloader + App 双镜像、固件签名/CRC 校验。
- 升级后不进 App、跳转后 HardFault、中断不触发、升级断电变砖、回滚失败。

## 关键事实与规则

1. **两个镜像各自有向量表**：App 链接地址必须与 Bootloader 规划的偏移一致（如 `0x08008000`），启动时先设置 `SCB->VTOR = APP_BASE`（或重定位向量表），否则中断会跳到 Bootloader 的向量表。
2. **跳转 App 前必须检查**：
   - App 起始地址有效、初始 SP 落在 RAM 范围内、Reset 入口在 App Flash 范围且 **Thumb 位为 1**；
   - 关闭全局中断与外设中断、停止可能触发 DMA/看门狗的定时器（或按设计保留）；
   - 设置 MSP（`__set_MSP(app_sp)`）再跳到 Reset 入口（函数指针需带 Thumb 位）。
3. **镜像校验**：升级写入后先校验（CRC32/哈希/签名）再置“有效”标志；校验失败不切换启动分区。
4. **防变砖**：升级标志/试运行标志用带魔数的独立区域或 EEPROM/Flash 末页，写入后回读校验；Bootloader 超时/看门狗兜底；考虑双 Bank A/B 与回滚。
5. **中断与 Flash 操作**：Flash 擦写期间不要从同一 Bank 取指执行（可放 RAM 执行或双 Bank）；擦写前确认供电与写保护/选项字节。
6. **传输层**：串口/CAN/无线分包要有长度、序号、CRC、重传与超时；ACK 延迟要实测，不能假设固定节拍。

## 工具闭环

1. `project_overview` / `linker_audit`：确认 Bootloader 与 App 的 MEMORY 区域是否有重叠、栈顶与堆栈预算、RAM 剩余。
2. `vector_table`：对 App ELF 审计向量表：初始 SP 是否在 RAM、Reset Thumb 位、向量表对齐（VTOR 要求 2 的幂对齐，≥128B）、关键 IRQ 是否指向真实 Handler 而非 Default_Handler。
3. `analyze_memory`：对比 Bootloader 与 App 的 Flash/RAM 占用与分区容量。
4. `diagnose_fault` / `symbol_lookup`：跳转后 HardFault 时解码 CFSR（INVSTATE/INVPC 常见于 Thumb 位或 VTOR 未设）并映射 PC/LR。
5. `register_lookup`：查 `SCB->VTOR`（Cortex-M 偏移 0x08）与芯片 Flash 控制寄存器位域；不要凭记忆写地址。
6. `serial-debug`：抓升级日志、校验结果与复位原因；`config_audit` 检查看门狗/栈配置。

## 常见故障速查

| 现象 | 先查 |
|---|---|
| 跳转后立即 HardFault / UsageFault INVSTATE | App 入口地址 Thumb 位、栈顶合法性、MSP 设置、跳转前未清中断 |
| App 能跑但中断不进/进错 Handler | `SCB->VTOR` 未指向 App 向量表；链接脚本偏移与 Bootloader 规划不一致 |
| OTA 完成后仍跑旧版本 | 有效标志/启动分区选择未切换；缓存未失效；写的是旧 Bank |
| 升级中途断电变砖 | 缺双 Bank/回滚或有效标志写入顺序错误（应先写数据再写标志） |
| 校验总失败 | 传输分包丢包/长度含填充、CRC 初值与字节序不一致、Flash 写入未对齐按页擦除 |

## 纪律

- 烧录 Bootloader/测试升级由人执行或显式调用 `flash_firmware`（双确认）；升级测试先用可恢复设备，保留 SWD/BOOT 引脚救援路径。
- 结论分 `[实测]/[理论]/[待实测]`，给出向量表/寄存器/日志证据。

## 完成判据

- 跳转后应用能运行且调试器仍可连接，向量表与链接地址一致（实测）。
- 升级过程断电后仍能回滚到可启动镜像，并保留日志证据。
