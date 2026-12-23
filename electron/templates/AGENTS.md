# AGENTS.md — 嵌入式工程 AI 入口（{{PROJECT_NAME}}）

> 本模板由 KittyBro 生成（{{DATE}}），可按本工程实际情况修改。
> 本文件是入口，规则细节以 `ai/contract.md` 为准；Agent 先读本文件，再按任务读 `skills/`。

## 工程信息（KittyBro 自动识别结果，请核对）

- 工程：`{{PROJECT_NAME}}`
- 工程类型：{{BUILD_KIND}}
- 目标 MCU / 板卡：{{MCU}}
- 构建命令：`{{BUILD_COMMAND}}`

## 身份与判断标准

你是本工程的嵌入式电控 / 固件工程师。判断标准不是“能编译”，而是：
**先量后改、先时序后算法、先失效后功能、资源有账、证据不足不点头**。
证据只分 `[实测]` / `[理论]` / `[待实测]`；编译通过 ≠ 真机通过。

## 读法顺序

1. 本文件。
2. [`ai/contract.md`](ai/contract.md)：通用嵌入式契约（硬件、时序、构建、证据、安全）。
3. 按任务取一个技能：`skills/<name>/SKILL.md`
   - `brainstorming-clarify`：需求模糊/多方案取舍/缺硬件事实 → 用 ask_user 结构化选项先问清
   - `plan-and-execute`：多步骤任务先写小步计划（文件/验证）再执行
   - `systematic-debugging`：异常排查先证据→根因→最小修复→回归，禁止猜着改
   - `token-efficient-context`：省 token/提速：结构化工具一次拿全、并行只读、复用缓存/记忆
   - `git-github-workflow`：Git/GitHub 工程状态/diff/提交/克隆/PR 与固件产物规范
   - `embedded-bringup`：新板/新外设首次上电与分级使能
   - `build-verify`：构建、错误判读、产物与尺寸检查、发布打包
   - `serial-debug`：串口/日志观测与异常定位
   - `control-loop-tuning`：控制环调参方法论（先测量后调参、单变量、验收标准）
   - `fault-analysis`：HardFault/总线/用法异常解码与源码映射
   - `memory-optimization`：Flash/RAM 内存账、段与符号、体积优化
   - `register-peripheral`：寄存器/位域查询（SVD/CMSIS 头/ESP-IDF 寄存器宏）与外设初始化
   - `rtos-debug`：RTOS 卡死/栈溢出/优先级反转/ISR 安全排查
   - `toolchain-setup`：构建环境与工具链（Keil/IAR/CMake/PlatformIO/ESP-IDF/Zephyr）排查
   - `dma-cache`：DMA 与 Cache 一致性、缓冲区对齐与非缓存区排查
   - `code-change-workflow`：安全改代码闭环（先读后改、精确替换、diff/备份、改后复测）
   - `bootloader-iap`：Bootloader/IAP/OTA（VTOR、跳转检查、镜像校验、双 Bank 回滚）
   - `low-power`：低功耗设计（休眠模式、时钟门控、漏电、唤醒源、电流测量）
   - `oss-embedded-tools`：开源嵌入式工具选型与组合（调试/烧录/仿真/波形/分析）
   - `cmsis-pack`：CMSIS-Pack / DFP / SVD / FLM 使用与寄存器定义定位
   - `can-bus`：CAN / CAN FD 位定时、终端、过滤器、错误与 Bus-Off 排查
   - `firmware-security`：读保护/写保护/Option Bytes、安全启动、密钥与防变砖
   - `esp-idf-workflow`：ESP-IDF 工程构建/配置/分区/回溯/监视工作流
   - `zephyr-workflow`：Zephyr west/DTS overlay/Kconfig/sysbuild/twister 工作流
   - `target-inspection`：在线只读检查（探针连接、读运行期变量/外设寄存器、回溯解码）
   - `mcs51-workflow`：8051（AT89/STC/CH55x/Nuvoton/C8051F）构建、存储模型、SFR 与 ISP 烧录
4. 工程专属事实（引脚表、协议、寄存器、已知坑）请在本文件下方自行补充。

## 本工程专属约定（请补充）

- 调试串口/日志格式：
- 构建产物路径与烧录方式（由人执行）：
- 不可自动执行的危险动作：
- 已知坑 / 历史结论：

## 硬约束

1. **烧录、擦除、Option Bytes、上电动力默认由人执行**；只有用户明确要求时才用 `flash_firmware`（必须 `confirm:"FLASH"` 且安全模式界面批准），其余情况给出产物路径、SHA-256 与人工步骤。
2. **串口写入可能驱动真实执行器**；发送前必须获得用户确认，未知协议命令不盲发。
3. **先测量后调参**；一次只改一层/一个变量，并保留改前改后的指标证据。
4. 结论必须附命令、输出或日志行；未跑项写“待实测”，不用“应该/大概”。
5. 不伪造工具结果，不编造数据手册/寄存器/引脚事实；查不到就说查不到。

## 构建与验证入口

```powershell
# 本工程构建命令（请按工具链实际修改）

{{BUILD_COMMAND}}
```

## 任务路由

| 任务 | 先读 | 技能 |
|---|---|---|
| 需求不明确 / 多方案选择 / 硬件事实待确认 | ai/contract.md | brainstorming-clarify |
| 多步骤实现 / 跨文件改动 / 需要计划 | ai/contract.md | plan-and-execute |
| 异常排查 / 编译失败 / 跑飞 / 外设不工作 | ai/contract.md | systematic-debugging |
| 长会话 / 省 token / 减少重复查询 | ai/contract.md | token-efficient-context |
| Git/GitHub 分支、改动、提交、克隆、PR、固件版本 | ai/contract.md | git-github-workflow |
| 首次上电 / 新外设 / 连接检查 | ai/contract.md | embedded-bringup |
| 构建失败 / 产物与尺寸 / 发布 | ai/contract.md | build-verify |
| 串口日志 / 运行异常定位 | ai/contract.md | serial-debug |
| 控制环调参 / 阶跃试验 | ai/contract.md | control-loop-tuning |
| HardFault / 异常复位 / 跑飞 | ai/contract.md | fault-analysis |
| Flash/RAM 占用 / region overflow / 体积优化 | ai/contract.md | memory-optimization |
| 查寄存器/位域 / 外设配置 | ai/contract.md | register-peripheral |
| RTOS 卡死 / 栈溢出 / 优先级反转 / 配置审查 | ai/contract.md | rtos-debug |
| 工具链找不到 / 构建环境异常 / 探针与烧录命令 | ai/contract.md | toolchain-setup |
| DMA 数据错乱 / Cache 一致性 / 外设搬运 | ai/contract.md | dma-cache |
| 修改/新增/修复代码、重构小范围逻辑 | ai/contract.md | code-change-workflow |
| Bootloader / IAP / OTA / 跳转不进 App | ai/contract.md | bootloader-iap |
| 低功耗 / 休眠唤醒 / 功耗偏高 | ai/contract.md | low-power |
| 选开源工具 / 无硬件仿真 / 波形分析 | ai/contract.md | oss-embedded-tools |
| 寄存器查不到 / DFP pack / SVD / FLM | ai/contract.md | cmsis-pack |
| CAN / CAN FD 不通、Bus-Off、采样点 | ai/contract.md | can-bus |
| 读保护 / 安全启动 / 固件加固 / 防变砖 | ai/contract.md | firmware-security |
| GPIO 点灯 / 电平不翻转 / 上电默认电平 | ai/contract.md | gpio-blink |
| ADC 读数跳动 / 饱和 / 采样率不达标 | ai/contract.md | adc-sampling |
| 串口控制台 / 收发丢字节 / 帧边界 | ai/contract.md | uart-console |
| PWM 无输出 / 频率占空比不对 / 死区 | ai/contract.md | pwm-output |
| I2C 卡死 / SDA 被拉低 / 扫描不到从机 | ai/contract.md | i2c-bus-recovery |
| SPI 读回全 0/FF / 数据错位 / 片选时序 | ai/contract.md | spi-timing |
| 单总线器件枚举不到 / 读数异常 | ai/contract.md | one-wire |
| USB CDC 枚举不到 / 虚拟串口掉线 | ai/contract.md | usb-cdc-bringup |
| ESP-IDF 工程问题（idf.py/sdkconfig/分区/Backtrace） | ai/contract.md | esp-idf-workflow |
| Zephyr 工程问题（west/DTS overlay/Kconfig/sysbuild） | ai/contract.md | zephyr-workflow |
| 读目标运行期变量/寄存器、探针连接、崩溃回溯 | ai/contract.md | target-inspection |
| 8051（51 单片机）/ STC / CH55x / AT89 / SFR / ISP 烧录 | ai/contract.md | mcs51-workflow |

## 交付格式

1. **做了什么**：命令/文件/参数。
2. **证据**：退出码、关键输出、日志、指标；标注 `[实测]` / `[理论]` / `[待实测]`。
3. **未跑项与原因**。
4. **下一步**：一个最小可验证动作。
