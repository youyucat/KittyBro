---
name: rtos-debug
description: Use when 排查 FreeRTOS / Zephyr / RT-Thread 等 RTOS 问题：任务卡死、看门狗复位、栈溢出、优先级反转、中断里调用非 FromISR API、tick 不前进、队列/信号量阻塞、实时性抖动或调度异常。
platforms: [freertos, zephyr, rt-thread]
applies_when: RTOS 卡死、栈溢出、优先级反转与 ISR 安全排查时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# rtos-debug：RTOS 运行异常排查（通用）

## 何时用

- 任务不运行/只运行一次、系统卡死、看门狗反复复位、优先级反转、抖动大。
- 中断回调里用了会阻塞或非 ISR 安全 API。
- 需要核对任务栈、优先级、堆配置与阻塞调用。

## 工具闭环

1. `static_check`：先扫 ISR 中的阻塞/打印/动态内存/非 FromISR API/浮点、临界区耗时操作、大局部数组与不安全库函数。
   `config_audit`：审查 FreeRTOSConfig.h / sdkconfig / prj.conf（堆占 RAM、栈溢出检测及 hook、configASSERT、最小栈、tick）。
2. `serial-debug`（`serial_open` / `serial_recent` / `wait_serial`）：抓启动日志、任务心跳、复位原因与错误码。
3. `diagnose_fault`：若进入 HardFault（常见于栈溢出、优先级配置非法、在 ISR 中触发 PendSV/SVC），按 `fault-analysis` 流程定位。
4. `analyze_memory`：核对 RAM 余量与最大栈/缓冲符号。
5. `search_text { regex: true, include: "*.c,*.h" }`：找 `vTaskDelay|xTaskCreate|FromISR|taskENTER_CRITICAL|osDelay|k_sleep` 等用法。

## 排查顺序（先证据后结论）

1. **确认调度在跑**：tick 是否前进（`xTaskGetTickCount`/`k_uptime_get` 打印），时钟配置是否正确。
2. **看复位原因**：读看门狗/复位状态寄存器，区分 HardFault、看门狗、掉电复位。
3. **任务卡死**：
   - 是否在阻塞 API 上永久等待（信号量/队列无超时）；
   - 是否在临界区或高优先级任务里忙等；
   - 是否被饿死（高优先级任务不让出 CPU、`vTaskDelay(0)` 无效）。
4. **栈溢出**：检查任务栈大小、大局部数组（改 static）、递归；用高水位 API 实测；开启栈溢出钩子。
5. **中断安全**：ISR 里只能用 `*FromISR` API 并传 `pxHigherPriorityTaskWoken`；禁止阻塞延时/打印/动态内存。
6. **优先级反转**：共享资源用互斥量（带优先级继承），不要用二值信号量代替锁。
7. **单变量验证**：每次只改一项（栈大小/优先级/阻塞超时/临界区），复测并留证据。

## 常见陷阱

- 在中断或调度器挂起区调用非 FromISR API → 断言/卡死/异常。
- 任务栈溢出踩坏相邻 TCB/内存 → 表现为随机 HardFault（用 `diagnose_fault` + 栈高水位）。
- 临界区过长导致中断延迟/丢包/串口乱码。
- 动态创建任务/队列耗尽 `configTOTAL_HEAP_SIZE`；失败路径未检查返回值。
- 多个任务各自喂狗掩盖卡死；喂狗应只在健康检查通过后执行。

## 输出

一句话结论（根因 + 关键证据）→ 证据表（日志/寄存器/计数/水位）→ 一个最小验证动作；未验证项标 `[待实测]`。

## 完成判据

- 卡死/栈溢出/优先级问题有运行时证据（栈水位、任务状态、日志）。
- 修复后长时间运行稳定，无新增看门狗复位。
