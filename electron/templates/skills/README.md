# 通用嵌入式技能索引

> 由 KittyBro 提供，通用、与具体 MCU/项目无关；工程专属内容请加到工程自己的 `AGENTS.md` 或 `skills/`。

| 技能 | 什么时候用 | 入口 |
|---|---|---|
| `brainstorming-clarify` | 需求模糊/多种方案需取舍/缺少硬件决策：用 ask_user 弹结构化选项先问清，再设计 | [brainstorming-clarify/SKILL.md](brainstorming-clarify/SKILL.md) |
| `plan-and-execute` | 多步骤任务：先写小步计划（文件/验证），再执行与逐步验证 | [plan-and-execute/SKILL.md](plan-and-execute/SKILL.md) |
| `systematic-debugging` | 任何异常排查：复现/证据→缩小范围→验证假设→最小修复→回归 | [systematic-debugging/SKILL.md](systematic-debugging/SKILL.md) |
| `token-efficient-context` | 长会话/大工程/重复查询：结构化一次拿全、并行、复用缓存/记忆、/compact | [token-efficient-context/SKILL.md](token-efficient-context/SKILL.md) |
| `git-github-workflow` | Git/GitHub 工程：分支/状态/diff/提交/克隆/PR 流程与固件产物不入库规范 | [git-github-workflow/SKILL.md](git-github-workflow/SKILL.md) |
| `embedded-bringup` | 新板/新外设首次上电、连接检查、分级使能 | [embedded-bringup/SKILL.md](embedded-bringup/SKILL.md) |
| `build-verify` | 构建失败判读、产物与尺寸检查、发布打包 | [build-verify/SKILL.md](build-verify/SKILL.md) |
| `serial-debug` | 串口/日志观测、运行异常定位、模式/状态核对 | [serial-debug/SKILL.md](serial-debug/SKILL.md) |
| `control-loop-tuning` | 控制环调参：阶跃测量、单变量调整、验收标准 | [control-loop-tuning/SKILL.md](control-loop-tuning/SKILL.md) |
| `fault-analysis` | HardFault/总线/用法异常、CFSR/HFSR 解码、PC/LR 映射源码 | [fault-analysis/SKILL.md](fault-analysis/SKILL.md) |
| `memory-optimization` | Flash/RAM 账、ELF/MAP 段与符号、region overflow、printf/浮点开销 | [memory-optimization/SKILL.md](memory-optimization/SKILL.md) |
| `register-peripheral` | 查寄存器/位域（SVD/CMSIS 头）、外设初始化顺序与故障速查 | [register-peripheral/SKILL.md](register-peripheral/SKILL.md) |
| `rtos-debug` | FreeRTOS/Zephyr 卡死、栈溢出、优先级反转、ISR 安全 API | [rtos-debug/SKILL.md](rtos-debug/SKILL.md) |
| `toolchain-setup` | 构建/工具链环境排查：Keil、arm-none-eabi-gcc、CMake、PlatformIO、ESP-IDF、Zephyr、IAR | [toolchain-setup/SKILL.md](toolchain-setup/SKILL.md) |
| `dma-cache` | DMA 与 Cache 一致性：对齐、clean/invalidate、MPU 非缓存区、数据错乱排查 | [dma-cache/SKILL.md](dma-cache/SKILL.md) |
| `code-change-workflow` | 安全改代码闭环：先读后改、精确替换、diff/备份/恢复、改后构建与内存/静态/配置复测 | [code-change-workflow/SKILL.md](code-change-workflow/SKILL.md) |
| `bootloader-iap` | Bootloader / IAP / OTA：VTOR 偏移、跳转检查、镜像校验、双 Bank 回滚、防变砖 | [bootloader-iap/SKILL.md](bootloader-iap/SKILL.md) |
| `low-power` | 低功耗设计：WFI/Tickless、STOP/STANDBY、时钟门控、GPIO 漏电、唤醒源与电流测量 | [low-power/SKILL.md](low-power/SKILL.md) |
| `oss-embedded-tools` | 开源嵌入式工具选型与组合：OpenOCD/pyOCD/probe-rs、PlatformIO/Zephyr/ESP-IDF、QEMU/Renode 仿真、sigrok、RTT、ccache、binutils/cppcheck | [oss-embedded-tools/SKILL.md](oss-embedded-tools/SKILL.md) |
| `cmsis-pack` | CMSIS-Pack / DFP / SVD / 头文件 / Flash 算法（FLM）安装位置与使用，register_lookup 查不到定义时的定位方法 | [cmsis-pack/SKILL.md](cmsis-pack/SKILL.md) |
| `can-bus` | CAN / CAN FD：位定时与采样点、终端电阻/收发器、回环自测、过滤器/FIFO、错误帧/Bus-Off、sigrok 解码 | [can-bus/SKILL.md](can-bus/SKILL.md) |
| `firmware-security` | 固件安全：RDP/写保护/Option Bytes、安全启动与签名、密钥/OTP、MPU/TrustZone、防变砖红线 | [firmware-security/SKILL.md](firmware-security/SKILL.md) |
| `esp-idf-workflow` | ESP-IDF：idf.py 构建/配置/分区/组件/size/烧录监视、sdkconfig、core dump 与回溯解码 | [esp-idf-workflow/SKILL.md](esp-idf-workflow/SKILL.md) |
| `zephyr-workflow` | Zephyr：west build/flash/debug、DTS overlay/pinctrl、prj.conf/Kconfig、sysbuild/MCUboot、twister | [zephyr-workflow/SKILL.md](zephyr-workflow/SKILL.md) |
| `target-inspection` | 在线目标检查：探针/目标只读连接、symbol_lookup + target_memory 读运行期变量/外设寄存器、回溯与故障解码 | [target-inspection/SKILL.md](target-inspection/SKILL.md) |
| `mcs51-workflow` | 8051（MCS-51）：AT89/STC89·12·15·8/CH55x/N76E003/MS51/C8051F，SDCC/Keil C51、存储模型、SFR、STC 串口 ISP 冷启动、CH55x USB ISP | [mcs51-workflow/SKILL.md](mcs51-workflow/SKILL.md) |
