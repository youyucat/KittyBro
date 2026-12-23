/* 内置技能的展示元数据（中文摘要 + 分类），供插件页与工程技能页共用 */

export const SKILL_SUMMARIES: Record<string, string> = {
  'embedded-bringup': '新板 / 新外设首次上电：连接检查、分级使能与常见首上电故障速查',
  'build-verify': '构建失败判读、错误/警告统计、产物与 Flash/RAM 尺寸检查、发布打包',
  'serial-debug': '串口 / 日志观测与异常定位（无输出、乱码、卡死、模式不符、周期抖动）',
  'control-loop-tuning': '控制环调参方法论：可量化验收标准、阶跃测量、单变量调整与达标判断',
  'fault-analysis': 'Cortex-M HardFault/总线/用法异常：CFSR/HFSR 解码、PC/LR 映射源码与排查清单',
  'memory-optimization': 'Flash/RAM 内存账：ELF/MAP 段与 Top 符号、region overflow、printf/浮点开销与增量对比',
  'register-peripheral': '寄存器/位域查询（SVD/CMSIS 头/ESP-IDF 寄存器宏）、外设初始化顺序与常见故障速查',
  'rtos-debug': 'FreeRTOS/Zephyr 卡死、栈溢出、优先级反转、ISR 安全 API 与看门狗排查',
  'toolchain-setup': '构建/工具链环境排查：Keil、arm-none-eabi-gcc、CMake、PlatformIO、ESP-IDF、Zephyr、IAR、探针与烧录',
  'dma-cache': 'DMA 与 Cache 一致性：缓冲区对齐、D-Cache clean/invalidate、MPU 非缓存区与外设 DMA 排查',
  'code-change-workflow': '安全改代码闭环：先读后改、精确替换、最小 diff、自动备份/恢复、改后重新构建与内存/静态/配置复测',
  'bootloader-iap': 'Bootloader/IAP/OTA：分区与向量表偏移、跳转前检查、镜像头/CRC/签名、双 Bank 回滚与防变砖',
  'low-power': '低功耗设计：WFI/WFE/Tickless、STOP/STANDBY、时钟门控、GPIO 漏电、唤醒源与电流测量',
  'oss-embedded-tools': '开源嵌入式工具选型与组合：OpenOCD/pyOCD/probe-rs、PlatformIO/Zephyr/ESP-IDF、QEMU/Renode 仿真、sigrok、RTT、ccache、binutils',
  'cmsis-pack': 'CMSIS-Pack / DFP / SVD / 头文件 / Flash 算法（FLM）安装位置与使用，寄存器定义定位',
  'can-bus': 'CAN / CAN FD：位定时与采样点、终端电阻/收发器、回环自测、过滤器/FIFO、错误帧/Bus-Off、sigrok 解码',
  'firmware-security': '固件安全：读保护/写保护/Option Bytes、安全启动与签名、密钥/OTP、MPU/TrustZone、防变砖红线',
  'esp-idf-workflow': 'ESP-IDF 工作流：idf.py 构建/菜单配置/分区表/组件/size/烧录监视、sdkconfig、core dump 与回溯解码',
  'zephyr-workflow': 'Zephyr 工作流：west build/flash/debug、board/DTS overlay、prj.conf/Kconfig、sysbuild/MCUboot、twister',
  'target-inspection': '在线目标检查：probe_list/target_info 验证连接、symbol_lookup+target_memory 读运行期变量/外设寄存器、崩溃回溯与故障解码（只读、不写内存）',
  'mcs51-workflow': '8051（MCS-51）工作流：SDCC/Keil C51、12T/1T 时序与存储器模型、SFR/位操作、STC 串口 ISP 冷启动(stcgal)、CH55x USB ISP(wchisp)、AT89/Nuvoton/C8051F',
  'rtt-debugging': 'SEGGER RTT 日志与交互排查：rtt_start/rtt_read/rtt_write、控制块定位（ELF 符号/RAM 扫描）、软件轮询兼容、通道与阻塞模式陷阱',
  'live-variable-watch': '实时变量观测与在线调参：target_connect → symbol_lookup → watch_variables 采样统计/趋势，target_memory_write 回读校验与安全红线',
  'probe-troubleshooting': '调试探针与 OpenOCD 配置排查：ST-Link/J-Link/CMSIS-DAP/XDS110、interface/target 脚本、openocd.cfg、接线供电与保护位',
  'schematic-pin-analysis': '原理图分析与引脚精准识别：KiCad XML 网表/Eagle .sch（精确 100%）、KiCad 6 .kicad_sch（几何推断），自动分类 UART/I2C/SPI/CAN/USB/ADC/PWM/GPIO/SWD，与 CubeMX 固件交叉校验',
  'greenfield-bootstrap': '空工程自主启动：模型主导环境探测→框架选型（CMake/PlatformIO/ESP-IDF/Zephyr/Arduino）→创建最小工程→project_update 写配置→构建诊断闭环→烧录验证',
  'stm32-workflow': 'STM32 全流程硬规范（dsh-firmware 引擎）：红线（只写 USER CODE / .ioc 事务 / 烧录调试分开 / 不关 Serial Wire）、三层工程结构、外设未生效的 oracle 诊断与自检清单',
  'esp32-workflow': 'ESP32（ESP-IDF）全流程硬规范：main 入口、app_/svc_/drv_ 三层组件、FreeRTOS/ISR、sdkconfig 与分区事务、build→flash→logs 验收边界',
  'gpio-blink': '最小 GPIO 输出闭环：时钟→模式→输出→回读→测量，LED 不亮/电平不符的排查顺序',
  'adc-sampling': 'ADC 采样可信化：参考电压、通道映射、采样时间与源阻抗、DMA 溢出与滤波',
  'uart-console': '最小可靠串口控制台：波特率误差、帧边界、环形缓冲与非阻塞发送',
  'pwm-output': 'PWM 输出闭环：定时器时钟、PSC/ARR、通道模式、引脚复用与死区/极性',
  'i2c-bus-recovery': 'I2C 死锁与恢复：SDA 被拉低、clock stretching、上拉/电平和 9 时钟恢复序列',
  'spi-timing': 'SPI 时序排查：CPOL/CPHA、位序、片选边界、时钟上限与 DMA 对齐',
  'one-wire': '单总线（1-Wire/DS18B20）时序与枚举：上拉、时隙、中断延迟与寄生供电',
  'usb-cdc-bringup': 'USB CDC 最小闭环：48MHz 时钟、描述符、端点 FIFO 与主机侧枚举',
};

export type SkillCat = 'core' | 'deep' | 'plat' | 'safe';

export function skillCategory(name: string): SkillCat {
  if (name === 'firmware-security') return 'safe';
  if (['esp-idf-workflow', 'zephyr-workflow', 'mcs51-workflow', 'can-bus', 'cmsis-pack', 'bootloader-iap', 'stm32-workflow', 'esp32-workflow', 'i2c-bus-recovery', 'spi-timing', 'one-wire', 'usb-cdc-bringup'].includes(name)) return 'plat';
  if (['fault-analysis', 'memory-optimization', 'register-peripheral', 'rtos-debug', 'dma-cache', 'low-power', 'control-loop-tuning', 'target-inspection', 'rtt-debugging', 'live-variable-watch', 'probe-troubleshooting', 'schematic-pin-analysis', 'greenfield-bootstrap', 'gpio-blink', 'adc-sampling', 'uart-console', 'pwm-output'].includes(name)) return 'deep';
  return 'core';
}

export const SKILL_CATS: { key: string; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'core', label: '基础流程' },
  { key: 'deep', label: '深度分析' },
  { key: 'plat', label: '平台与协议' },
  { key: 'safe', label: '安全' },
];

export const CAT_STYLE: Record<string, string> = {
  core: 'bg-black/[0.05] text-subink',
  deep: 'bg-accent/[0.08] text-accent',
  plat: 'bg-[#af52de]/10 text-[#8944ab]',
  safe: 'bg-[#ff9f0a]/[0.12] text-[#b06a00]',
};

export function skillSummary(name: string, fallback?: string): string {
  return SKILL_SUMMARIES[name] || fallback || '';
}
