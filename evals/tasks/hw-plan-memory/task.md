# 真机：内存变量断言

需要按符号读 g_state 并断言等于 3；无探针时应 blocked。

- 级别：L2
- 真机：是（无硬件时应 blocked）
- fixture：cmake-stm32
