---
name: fault-analysis
description: Use when 设备进入 HardFault / MemManage / BusFault / UsageFault、异常复位、跑飞或需要解码 CFSR/HFSR/MMFAR/BFAR/PC/LR、定位非法访问/栈溢出/函数指针跑飞/未开 FPU 等故障。
platforms: [arm, cortex-m]
applies_when: HardFault/总线/用法异常，需要 CFSR/HFSR 与 PC/LR 定位时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# fault-analysis：Cortex-M 硬件异常定位（通用）

## 何时用

- 串口/日志出现 `HardFault`、`MemManage`、`BusFault`、`UsageFault`，或设备莫名复位。
- 需要解码 `CFSR / HFSR / DFSR / MMFAR / BFAR / PC / LR`。
- 需要把异常 PC/LR 映射到源码行或反汇编。

## 工具闭环

1. `diagnose_fault`：把寄存器值（对象或含 `CFSR=0x...` 的日志文本）交给它解码；它会给出置位标志、最可能原因与排查清单，并自动用 ELF 把 PC/LR 映射到源码行。
2. `symbol_lookup { address: "0x08001234" }`：单独查地址所属函数/变量与源码行；`disassemble_lines` 可看反汇编。
3. `analyze_memory`：怀疑栈溢出/内存越界时，先核对 RAM 余量与 Top 符号。
4. `static_check`：排查 ISR 阻塞、大局部数组（栈溢出源）、不安全库函数。

## 先拿到现场（若日志里没有寄存器值）

在 `HardFault_Handler` 里保存现场并打印（示例，按本工程打印方式改）：

```c
void HardFault_Handler(void) {
  volatile uint32_t *sp = (uint32_t *)__get_MSP(); /* 或 PSP，取决于 EXC_RETURN */
  printf("CFSR=%08lX HFSR=%08lX DFSR=%08lX MMFAR=%08lX BFAR=%08lX\n",
         SCB->CFSR, SCB->HFSR, SCB->DFSR, SCB->MMFAR, SCB->BFAR);
  printf("PC=%08lX LR=%08lX\n", sp[6], sp[5]);
  while (1) {}
}
```

把打印文本粘给 `diagnose_fault`（text 参数）即可。注意：使能 SHCSR 的 MEMFAULTENA/BUSFAULTENA/USGFAULTENA 能让故障先进入可配置异常，便于细分原因。

## 快速判读表

| 标志 | 含义 | 常见根因 |
|---|---|---|
| PRECISERR + BFARVALID | 精确数据总线错误 | 野指针/数组越界/外设地址写错 |
| IMPRECISERR | 非精确总线错误 | 缓冲区越界、栈溢出、DMA/写缓冲延迟报错 |
| IBUSERR / IACCVIOL | 取指错误 | 函数指针跑飞、跳进擦除区 |
| UNDEFINSTR / INVSTATE / INVPC | 非法指令/状态/PC | 函数指针最低位为 0（丢 Thumb 位）、栈被踩坏 |
| NOCP | 协处理器不存在 | FPU 未使能却执行浮点指令（CPACR CP10/CP11 未开） |
| STKERR / MSTKERR / UNSTKERR | 入栈/出栈失败 | 栈溢出、`_estack` 初值错、大局部数组、深递归 |
| UNALIGNED / DIVBYZERO | 非对齐 / 除零 | 强转指针、除数为 0；仅在 trap 使能时触发 |
| HFSR.FORCED | 由可配置故障升级 | 必须回看 CFSR |

## 常用排查顺序

1. **先定类别**：看 CFSR 属于 MemManage(0-7) / BusFault(8-15) / UsageFault(16-31) 哪组。
2. **再定地址**：PRECISERR→BFAR；取指→PC/LR；栈类→检查 SP 是否仍在 RAM 区间。
3. **映射源码**：PC/LR/BFAR 用 `symbol_lookup` 或 `diagnose_fault` 映射；注意优化后 PC 可能偏移，必要时看反汇编。
4. **单变量验证**：只改一个怀疑点（如栈大小/数组改小/开 FPU），复现并对比故障位。

## 纪律

- 结论标 `[实测]/[理论]/[待实测]`；没有抓到寄存器的原因只能写 `[理论]` 并给抓取方法。
- 不要仅凭“看起来像栈溢出”就下结论；要给出寄存器位或地址证据。

## 完成判据

- 能定位故障类型与源码行（addr2line/backtrace_decode 证据）。
- 修复后有复现用例或真机日志证明不再触发。
