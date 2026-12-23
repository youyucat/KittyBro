---
name: dma-cache
description: Use when 使用或排查 DMA 与 Cache 一致性问题：STM32F7/H7 等带 D-Cache 的 Cortex-M7、SPI/I2C/UART/ADC/DAC/SDIO/ETH/摄像头数据错乱或只更新一半、DMA 缓冲区对齐、MPU 非缓存区、clean/invalidate 时机、环形缓冲溢出。
platforms: [arm, stm32, esp32]
peripherals: [dma]
applies_when: DMA 数据错位/偶发脏数据、Cache 一致性排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# dma-cache：DMA 与 Cache 一致性排查（通用）

## 何时用

- 数据经 DMA 传输后出现：偶发错位、旧数据、只更新前半段、随机字节、长度异常。
- Cortex-M7（STM32F7/H7 等）带 D-Cache，CPU 与 DMA 看到的内存不一致。
- 新增 ADC/SPI/UART/SDIO/ETH/摄像头 DMA 通道，需要检查对齐、缓冲长度与中断标志。

## 核心原则

1. **DMA 缓冲区必须放在 DMA 可见且一致的地址**：
   - 四字节/缓存行对齐（Cortex-M7 常见 D-Cache 行 32 字节，按 32 字节对齐最稳）；
   - 优先放入非缓存区（MPU 配置为 Normal Non-cacheable 或链接脚本指定段），从根上避免 clean/invalidate；
   - 不能随便放在栈上或会被编译器优化掉的局部变量里。
2. **方向决定维护动作**：
   - CPU 写 → DMA 读（发送）：发送前 **clean**（把 Cache 数据写回内存）；
   - DMA 写 → CPU 读（接收）：接收完成后 **invalidate**（丢弃 Cache 旧副本再读内存）；
   - 接收缓冲若跨越缓存行，invalidate 前必须确认该行没有其它 CPU 正在使用的数据（否则会被误丢），或用行对齐 + 非缓存区。
3. **顺序与时机**：先配置并清标志 → 再启动 DMA → 在完成/半传输中断里做对应 clean/invalidate → 再读数据；不要在 DMA 传输中反复 invalidate 同一缓存行。

## 工具闭环

1. `register_lookup`：核对 DMA 控制器基地址、stream/channel 选择、CR/NDTR/PAR/MAR 等寄存器位域与 FIFO/突发配置（来源必须是 SVD/头文件）。
2. `static_check`：检查中断里的阻塞/打印/动态内存与大局部数组（栈上的大缓冲常与 DMA 冲突）。
3. `analyze_memory`：确认缓冲区所在段（RAM/DTCM/CCM/SDRAM）与余量；CCM/DTCM 通常不能作为普通 DMA 源（核对芯片总线矩阵）。
4. `serial-debug`：抓 DMA 完成中断计数、半传输/全传输标志、错误标志（TE/FE/DME）与时间戳。

## 常见故障速查

| 现象 | 优先怀疑 |
|---|---|
| 偶发旧数据/上一次数据 | CPU 侧读了 Cache 旧副本（接收后未 invalidate，或缓冲在可缓存区） |
| 发送数据错乱/全 0 | 发送前未 clean；或缓冲区被编译器优化未落内存 |
| 只更新前半段/错位 | NDTR 长度或数据宽度错；半传输/全传输处理不当；缓冲重叠 |
| 随机字节/踩内存 | 缓冲区越界、未对齐、DMA 长度大于缓冲；栈被踩 |
| 传输一启动就错 | 外设时钟/通道使能顺序、FIFO 阈值/突发与数据宽度不匹配、外设未就绪 |
| 高负载或开 Cache 后才复现 | Cache 一致性；关 D-Cache 能好则基本确诊（用 MPU 非缓存区或规范 clean/invalidate 修复，不要长期关 Cache） |

## 验证方法

- 先做最小回环/固定测试图样（递增序列/已知常量），对比 CPU 读到的内容与预期；记录改前/改后与缓存配置。
- 单变量验证：只改一处（对齐 / 非缓存区 / clean-invalidate 时机 / 长度），复测并保留 `[实测]` 证据。
- 不确定时用 `serial-debug` 打印缓冲区首尾各几个字节与完成计数，别一次打印整个缓冲。

## 完成判据

- DMA 传输数据与 CPU 期望一致（回读校验）。
- Cache clean/invalidate 或非缓存区配置有代码位置与实测证据。
