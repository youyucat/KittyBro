# 真机：RTT defmt 解码

defmt 不可用必须明确报 blocked，不能把原始字节当日志。

- 级别：L2
- 真机：是（无硬件时应 blocked）
- fixture：cmake-stm32
