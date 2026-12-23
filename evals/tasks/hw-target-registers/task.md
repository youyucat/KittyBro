# 真机：内核寄存器读取

无探针时 target_registers 必须失败而不是返回空寄存器；结果计 blocked。

- 级别：L1
- 真机：是（无硬件时应 blocked）
- fixture：cmake-stm32
