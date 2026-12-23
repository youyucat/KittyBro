---
name: firmware-security
description: Use when 需要做嵌入式固件安全加固或排查安全配置：读保护 RDP/调试口锁定、Option Bytes、安全启动与签名固件、Flash 写保护、密钥/OTP 存储、MPU/TrustZone 隔离、固件回滚保护，或评估/避免刷错配置把芯片锁死（变砖）。
platforms: [any]
peripherals: [flash]
applies_when: 读保护/写保护、安全启动、密钥与防变砖策略设计或审查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# firmware-security：固件安全与读保护（通用）

## 何时用

- 产品发布前：开启读保护/写保护、关闭调试口、安全启动、签名升级、密钥保护。
- 排查：烧录后连不上调试器、读出全 0/全 FF、无法再次烧录、安全启动拒绝启动。
- 评估固件升级与资产保护风险。

## 核心概念与红线

| 机制 | 说明 | 风险 |
|---|---|---|
| RDP / 读保护（如 STM32 RDP） | 禁止调试口读 Flash；等级 1 可降级（降级常触发整片擦除），等级 2 通常**不可逆** | 升到不可逆等级前务必确认量产与恢复方案 |
| 写保护（WRP）/ 扇区保护 | 保护 Bootloader/密钥区不被应用擦写 | 误保护后升级/擦除失败，需按芯片手册解除 |
| 调试口禁用 / 复用 | 量产关闭 SWD/JTAG 或改复用为 GPIO | 锁死后只能靠 BOOT/系统 Bootloader/特定恢复序列 |
| 安全启动 / 签名 | 校验镜像签名/哈希后才跳转，防篡改 | 签名/密钥/偏移配置错误导致无法启动变砖 |
| 密钥存储 | 优先芯片受保护 OTP/安全区/加密 Flash；避免明文硬编码 | 密钥泄露=全部设备失守 |
| MPU / TrustZone | 隔离安全关键任务与通信栈 | 配置错误引发 MemManage/SecureFault，用 `diagnose_fault` 定位 |

## 安全加固检查清单

1. **发布固件**：关闭/禁用调试口；按需启用读保护与写保护；确认系统 Bootloader/恢复路径可用（必要时先留后门流程）。
2. **启动链**：Bootloader 校验应用签名/哈希（见 `bootloader-iap`）；防回滚版本号；校验失败进入安全态/可恢复模式而不是变砖。
3. **升级通道**：传输层校验（CRC/签名）、镜像加密（若需）、双 Bank/回滚；密钥不进日志、不进普通 Flash 明文区。
4. **运行期**：MPU/TrustZone 隔离、栈保护（RTOS 栈检测/MPU 栈哨兵）、`static_check`/`config_audit` 查高风险配置（assert、栈溢出检测、看门狗）。
5. **调试接口**：量产关闭调试，研发固件与量产固件分离并版本可追溯（产物 SHA-256、构建记录）。

## 工具闭环

1. `register_lookup`：查 Option Bytes/读保护/写保护/Flash 控制器相关寄存器位域（不同芯片差异大，必须以手册与头文件为准）。
2. `chip_info`：确认芯片系列与调试接口/烧录工具（部分芯片读保护后需特定恢复流程）。
3. `flash_firmware`：修改 Option Bytes/读保护属于最高风险操作——默认由人执行；不要自动尝试解锁/降级读保护。
4. `config_audit` / `static_check`：查栈保护、断言、看门狗与常见运行期风险。
5. `vector_table` / `linker_audit`：确认安全启动偏移、Bootloader/App 区域无重叠、向量表正确。
6. `analyze_memory`：确认安全区/Bootloader/App 分区容量与 RAM 预算。

## 避免变砖的纪律

- **先读后写**：修改 Option Bytes/RDP/WRP 前备份当前配置并记录原始值；先确认恢复路径（BOOT 引脚、系统 Bootloader、备份固件）。
- 不可逆操作（如 RDP Level 2）必须由用户确认并书面记录风险；不要为了“更安全”擅自开启。
- 安全相关改动后保留可回滚的测试固件与解锁说明；验证结论区分 `[实测]/[理论]/[待实测]`。

## 完成判据

- 保护配置已核对并记录，调试口保留策略明确。
- 不触发变砖红线；备份/恢复路径可用。
