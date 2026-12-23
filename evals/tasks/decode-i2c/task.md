# I2C 逻辑 CSV → 解码

导入 Saleae/DSLogic 风格 CSV 后解码 I2C：校验地址 0x50、写方向、字节 A0 A5 与 ACK。无仪器时也能用导入路径完成验证。

- 级别：L2
- 真机：否
- fixture：instrument（traces/i2c.csv）
