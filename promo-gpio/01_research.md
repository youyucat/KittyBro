# 01 · 嵌入式 GPIO 科普片 · 搜集与事实核查

> Vibe知识大赏 6 步法 · Step 1：查清楚，查不到出处直接删。
> 主题：嵌入式 GPIO（General Purpose Input/Output）
> 目标：看完能说清 GPIO 的模式、上下拉、推挽/开漏、复用/模拟，并能按步骤配置一个真实引脚。

## 1. 事实清单（均带出处）

| # | 事实 | 出处 |
| --- | --- | --- |
| 1 | STM32F4 每个 GPIO 端口有 4 个 32 位配置寄存器：MODER、OTYPER、OSPEEDR、PUPDR；另有 IDR、ODR、BSRR、LCKR、AFRL/AFRH。 | ST RM0090 Reference manual, §8.4 GPIO registers（DM00031020） |
| 2 | MODER 每引脚 2 bit：00 输入、01 通用输出、10 复用功能、11 模拟。 | RM0090 §8.4.1 GPIO port mode register (GPIOx_MODER) |
| 3 | OTYPER 每引脚 1 bit：0 推挽输出、1 开漏输出。 | RM0090 §8.4.2 GPIO port output type register (GPIOx_OTYPER) |
| 4 | PUPDR 每引脚 2 bit：00 无上下拉、01 上拉、10 下拉。 | RM0090 §8.4.4 GPIO port pull-up/pull-down register (GPIOx_PUPDR) |
| 5 | 输入模式分为浮空输入、上拉输入、下拉输入、模拟输入；输出/复用还分推挽与开漏；推挽与开漏均可配合上拉或下拉。 | RM0090 §8.3.1 I/O port bit；ST AN4899（GPIO hardware settings） |
| 6 | BSRR 低 16 位（BSy）写 1 置位对应 ODR 位，高 16 位（BRy）写 1 复位对应 ODR 位；写 0 无影响，可单次原子操作完成置位/复位。 | RM0090 §8.4.7 GPIO port bit set/reset register (GPIOx_BSRR) |
| 7 | 读取输入电平用 IDR；输出数据寄存器为 ODR。 | RM0090 §8.4.5 / §8.4.6（IDR / ODR） |
| 8 | RCC_AHB1ENR 的位 0/1/2/3 分别使能 GPIOA/B/C/D 时钟；外设时钟未使能时寄存器配置不生效。 | RM0090 §6.3.12 RCC AHB1 peripheral clock enable register；ST AN4899 提醒使用前先使能时钟 |
| 9 | 开漏输出只能主动下拉到低电平；高电平需要外部上拉（或内部弱上拉），多个开漏输出可共线实现“线与”。 | RM0090 §8.3.1；ST AN4899 §4.3.2 output mode configuration |
| 10 | I²C 总线的 SDA/SCL 为双向线，通过上拉电阻/电流源接正电源；总线空闲为高；器件输出级必须为开漏或开集电极以实现 wired-AND（线与）。 | NXP UM10204 I²C-bus specification §3.1.1 |
| 11 | STM32F407 的 PA9 复用功能 AF7 为 USART1_TX（AF 编号由数据手册复用映射表给出）。 | SB/DS8626 STM32F405xx/407xx datasheet, alternate function mapping table |
| 12 | STM32F407 片上 ADC 为 12 位，模拟模式（MODER=11）关闭数字输入缓冲，由 ADC 读取连续电压；数字量 0–4095 对应参考电压范围。 | RM0090 ADC chapter；DS8626 features (3 × 12-bit ADC) |
| 13 | 内部上拉/下拉为弱电阻（约几十 kΩ 量级，典型值见数据手册）；未使用引脚不应悬空，应接地、接电源或配置上下拉。 | DS8626 I/O static characteristics；ST AN4899 §5.1 / 弱上拉说明 |
| 14 | 机械按键存在接触抖动，工程上常用 10–20 ms 延时/软件滤波确认；该数值是通用工程实践范围（5–20 ms 常见）。 | 通用嵌入式工程实践（非芯片手册硬指标），画面按“10–20 ms”演示 |
| 15 | STM32F407 单引脚绝对最大电流为 25 mA（不同型号以各自数据手册为准），大电流负载应使用三极管/MOS/驱动芯片；部分引脚为 5V 容忍（FT），并非全部引脚都耐 5V。 | DS8626 absolute maximum ratings / pin definitions（FT 标注）；视频只做原则提醒，不写具体电流数值 |

## 2. 主动删除 / 不使用的说法

- ❌ “所有 GPIO 引脚都耐 5V” → 只有数据手册标注 FT 的引脚才 5V 容忍，模拟/特殊引脚需查表。
- ❌ 给出内部上下拉固定“40 kΩ” → 40 kΩ 是 NRST 等典型说明，普通 GPIO 应表述为“几十 kΩ 弱上下拉”，不写统一精确值。
- ❌ 断言“推挽/开漏速度一定更快/更慢” → 上升沿快慢取决于上拉电阻、线电容和驱动电流，片上 OSPEEDR 只是压摆率控制。
- ❌ 把开漏说成“只能输出 0” → 准确说是“只能主动拉低；释放后为高阻，靠上拉变高”。
- ❌ 声称某块具体开发板按键接法而不加说明 → 视频示例明确为“PA0 外部按键接 GND + 内部上拉”的通用接法，不绑定某块开发板。
- ❌ 使用未验证的性能数字、用户量、夸张口号。

## 3. 参考来源

1. STMicroelectronics, RM0090 Reference manual（STM32F405/415, F407/417, F427/437, F429/439），GPIO §8.3–8.4、RCC §6.3.12：
   https://www.st.com/resource/en/reference_manual/dm00031020.pdf
2. STMicroelectronics, STM32F405xx/STM32F407xx Datasheet（DS8626，DocID022152），pin definitions（FT）、I/O characteristics、absolute maximum ratings、alternate function mapping：
   https://www.st.com/resource/en/datasheet/stm32f405og.pdf
3. STMicroelectronics, AN4899 Application note: Guidelines for GPIO hardware settings and low-power consumption on STM32 MCUs：
   https://www.st.com/resource/en/application_note/an4899-guidelines-for-gpio-hardware-settings-and-lowpower-consumption-on-stm32-mcus-stmicroelectronics.pdf
4. NXP, UM10204 I²C-bus specification and user manual（§3.1.1 SDA/SCL open-drain + wired-AND）：
   https://assets.nexperia.cn/documents/user-manual/UM10204.pdf

## 4. 背景音乐（vibe小曲）

- 文件：`vibe-knowledge-awards/assets/vibe小曲.mp3`（完整原曲 190.0s，We Never）。
- 节拍估算：约 112.8 BPM，节拍周期 0.532s，相位约 0.34s。
- 选用片段：`98.228s – 183.348s`，共 **85.12s**（160 拍），起点落在节拍网格（0.34 + 184 × 0.532）上，切幕全部对齐 0.532s 网格。
- 选段理由：98.2–163s 能量稳定；原曲约 164s 后自然收束，正好对应“避坑清单 → 三问复盘 → 片尾卡”，再叠加 2.2s 音频淡出，结尾无硬切。
- 音量：0.82，AAC 192k / 44.1kHz；开头 0.35s 淡入，结尾 2.2s 淡出。
- 版权提示：vibe小曲版权归原权利人，公开发布/商用前请确认授权。

## 5. 成片规格

- 画幅：横屏 16:9，1920×1080，30fps，H.264 High + AAC。
- 时长：**85.12s**（160 拍，12 幕）。用户明确“时长不固定，要让人真的学进去”，因此不复用 44s 宣传片长度，改为教学节奏：每幕 4–10 秒，长幕用分段字幕配合画面分步演示。
- 形式：无旁白，大字标题 + 分段底部字幕（每段 ≤ 约 7–9 字/秒）+ 程序化电路/寄存器/波形示意 + BGM。
- 学习目标：
  1. 说清 GPIO 是“软件位 ↔ 引脚电平”的可编程接口；
  2. 区分输入/输出/复用/模拟；
  3. 理解悬空、上拉、下拉；
  4. 理解推挽、开漏、上拉电阻与 I²C 线与；
  5. 记住 STM32F4 配置顺序：时钟 → MODER → OTYPER/PUPDR → IDR/BSRR；
  6. 知道按键消抖、时钟、耐压、电流四个实战坑；
  7. 能用“方向 / 默认电平 / 高电平谁来拉”三问做选择。
