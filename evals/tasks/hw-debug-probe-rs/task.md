# 真机：probe-rs 后端会话

probe-rs 后端应只声明其真实能力（无寄存器）；无硬件时应 blocked。

- 级别：L2
- 真机：是（无硬件时应 blocked）
- fixture：cmake-stm32
