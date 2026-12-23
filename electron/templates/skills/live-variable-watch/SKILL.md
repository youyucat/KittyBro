---
name: live-variable-watch
description: Use when 需要在不停止目标的情况下观测/修改运行期变量、看趋势波形或在线调参（控制环响应、ADC 采样、状态机标志、计数器、阈值参数），用于定位间歇性异常或验证改动效果。
platforms: [any]
peripherals: [swd]
applies_when: 需要不中断采样运行期变量、在线调参与回读校验时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# live-variable-watch：实时变量观测与在线调参（通用）

## 何时用

- 目标能运行但行为不对：看几个关键全局变量的实时值、范围、变化趋势，比加串口打印更快、更低侵入。
- 在线调参：直接修改阈值 / 目标值 / PID 参数，观察变量响应（不重新烧录）。
- 需要在一段时间窗口内做统计：latest / min / max / avg / delta 与采样序列。

## 工具链路（KittyBro）

1. `target_connect`：按当前工程 MCU 自动解析 OpenOCD 配置；失败时看 `hint`（探针、供电、接线、target 脚本）。
2. `symbol_lookup { query }`：找变量符号名与地址（ELF 需带调试信息，Debug 构建）。
3. `watch_variables { items: [{ symbol, type }, ...], duration_ms, interval_ms }`
   - 类型：`u8/i8/u16/i16/u32/i32/f32`（浮点用 `f32`，位模式按 IEEE754 解码）。
   - 一次最多 8 个变量；采样由探针轮询完成，受 SWD 速率限制，高频信号请用硬件示波器/逻辑分析仪。
   - 返回每个变量的 latest / first / min / max / avg / delta 与降采样序列（≤ max_points）。
4. `target_memory_write { confirm:"WRITE", symbol | address, width, values }`：写入并自动回读校验（**高风险，安全模式需界面批准**）。改外设寄存器前先用 `register_lookup` 核对位域，并避开忙碌/只读位。
5. `target_control { action:"halt"|"resume"|"reset_run"|"reset_halt" }`：需要稳定现场时先 halt 再读；完事 resume。
6. 界面「调试 → 示波器 / 内存」可做同样的可视化（通道配置、CSV 导出、实时变量列表）。

## 方法

- **先基线后改动**：先采样 1~2 秒记录基线（min/max/delta）。一次只改一个变量，改后同窗口复测，给前后对比。
- **选对类型**：类型错会把 16 位/浮点解读成错误数值；不确定时先读 `u32` 原始值再用手册/源码核对。
- **变量地址漂移**：重新编译后符号地址可能变化，采样失败或值异常先确认 ELF 与烧录固件一致（时间戳/SHA）。
- **安全红线**：不随手写 Flash/只读寄存器/WWDG/时钟树等关键寄存器；写外设前确认不会让设备进入不可恢复状态；控制/功率相关写入只在用户明确要求并确认后进行。
- **轮询限制**：每次读取都要经过探针总线；高频循环里不要长时间阻塞采样，必要时暂停采样释放 SWD。

## 输出

- 给出变量名、地址、类型、采样窗口与统计表；关键趋势用简短描述（如“稳态 24.8~25.3，阶跃后 120ms 内收敛”）。
- 在线写入必须记录写前值、写入值与回读值，并标注 [实测]。

## 完成判据

- 采样值与固件预期一致，采样窗口/频率已记录。
- 写入类操作有回读校验，调试结束已恢复运行。
