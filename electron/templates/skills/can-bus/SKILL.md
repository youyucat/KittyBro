---
name: can-bus
description: Use when 需要调试或实现 CAN / CAN FD：位定时与采样点计算、终端电阻与收发器、回环/静默模式自测、过滤器与 FIFO/DMA、错误帧/Bus-Off/错误计数、波特率不一致、Linux SocketCAN candump/cansend 或逻辑分析仪 sigrok 解码。
platforms: [stm32, esp32, zephyr]
peripherals: [can]
applies_when: CAN/CAN FD 无法通信、位定时/采样点、Bus-Off 或过滤器排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# can-bus：CAN / CAN FD 调试与实现（通用）

## 物理层先查（先量后改）

1. **终端电阻**：总线两端各 120Ω（CANH-CANL 断电测约 60Ω）；中间节点不应再加 120Ω。
2. **收发器**：供电、共地、STB/EN 引脚电平、TX/RX 交叉；3.3V MCU 与 5V 收发器电平匹配。
3. **波形**：用示波器/逻辑分析仪看 CANH-CANL 差分与显性/隐性电平；显性约 2V 差分（CAN FD 速率更高需注意边沿与反射）。
4. **共模/地环路**：长线或电机环境注意屏蔽/共地与隔离收发器。

## 控制器配置（位定时）

- 目标：`位时间 = 同步段(1TQ) + BS1 + BS2`，`波特率 = 外设时钟 / (Prescaler × (1 + BS1 + BS2))`。
- **采样点**常用 75%–87.5%（仲裁段），CAN FD 数据段可更高；`SJW ≥ 1` 且合适。
- 用 `register_lookup` 查 CAN 控制器时钟源/分频、BTR/BTP、模式寄存器位域（禁止凭记忆写位）；先算数值再核对寄存器。
- 自测顺序：**回环模式（Loopback）** → 静默/监听模式听总线 → 正常模式；先单节点自发自收，再双节点/接入真实总线。
- 过滤器与 FIFO：确认 ID/掩码/列表模式与接收中断/FIFO 溢出；高负载时用 FIFO + DMA 并统计丢帧。

## 故障速查

| 现象 | 优先怀疑 |
|---|---|
| 完全无 ACK / 发不出去 | 总线只有 1 个节点、无终端电阻、收发器未使能、CANH/CANL 接反 |
| 偶发错误帧/重传 | 波特率或采样点偏差、线缆反射、地噪声、终端电阻过多/过少 |
| 进入 Bus-Off | 错误计数累积：检查接线/终端/收发器与软件错误恢复策略（自动恢复或人工复位） |
| 收不到特定 ID | 过滤器掩码/列表配置错、FIFO 未使能、中断未清、ID 扩展帧/标准帧混用 |
| CAN FD 高速段失败 | 收发器不支持 FD 速率、数据段位定时/采样点不合适、TDC/延迟补偿配置 |
| 一接电机就异常 | 干扰/地弹/浪涌；检查屏蔽、共模电感、隔离与 TVS |

## 工具闭环

1. `register_lookup`：查 CAN 控制器寄存器/位域、接收 FIFO/过滤器配置。
2. `static_check`：检查 CAN 中断里的阻塞/打印/动态内存；大局部缓冲与栈风险。
3. `serial-debug`：抓控制器状态寄存器（LEC/BOFF/EPV/EWG）、错误计数、收发计数与时间戳。
4. `sigrok-cli`（若安装）：逻辑分析仪解码 CAN（`sigrok-cli -d <driver> -c can:bitrate=500000` 等，按驱动/通道实际用法）；`toolchain_doctor` 可看 sigrok 是否可用。
5. 若接入 Linux/主机侧 CAN：可用 SocketCAN `candump can0` / `cansend can0 123#DEADBEEF` 对照（通过 `run_command` 且经审批）。

## 验证与纪律

- 固定波特率、负载与发送周期，记录错误计数/丢帧/延迟作为 `[实测]` 证据；一次只改一个参数（位定时/终端/过滤）。
- 对接真实车辆/执行器总线前确认安全范围与后果；不明确协议帧不要盲发（参考安全边界）。

## 完成判据

- 回环或双节点收到预期 ID/DLC 数据；错误计数不增长。
- 位定时与采样点符合目标（peripheral_calc + 实测/分析仪证据）。
