# KittyBro 嵌入式 Agent 操作说明（使用者版）

> 面向日常使用：怎么让 Agent 读对代码、改完自证、查手册、借用板卡。
> 设计与验收口径见 [embedagent-capability-plan.md](./embedagent-capability-plan.md)。

---

## 1. 它能做什么

| 场景 | 你会用到的能力 |
|---|---|
| 读懂工程 | 工程识别、构建、内存账、向量表、静态检查、配置审计 |
| 读“真正被编译的代码” | 编译数据库 + clangd 语义查询；无 clangd 时正则降级并标注置信度 |
| 改完证明对 | YAML 测试计划 → 烧录/复位/串口采样/寄存器断言 → pass/fail/blocked + 证据包 |
| 上板调试 | OpenOCD / probe-rs / J-Link / GDB-MI 统一入口；崩溃现场一次出结论；RTT + defmt |
| 总线与功耗 | 逻辑 CSV 导入 → I2C/SPI/UART 解码；功耗 CSV → mAh/mJ |
| 查手册与勘误 | 本地手册按页检索并给出处；勘误条目强制带 page/URL |
| 团队借用板卡 | 局域网 bench：提交测试计划、取回报告；本机能力也可作为 MCP server 被其他 agent 调用 |

---

## 2. 快速开始

1. 左侧「打开工程」选择嵌入式项目目录（Keil / IAR / CMake / PlatformIO / ESP-IDF / Zephyr / Arduino / Makefile 均可识别）。
2. 让它先看工程：`workspace_info` → `project_overview`（会给出 MCU、构建/烧录命令、产物）。
3. 构建：`build_project`；失败用 `diagnose_build`（错误首因聚类 + 最小复现）。
4. 改代码前先查语义：`semantic_query {"symbol":"..."}`、`impact_analysis`、`active_implementation`。
5. 改完先 `verify_all`（构建/内存/静态/配置/链接/向量表/栈），需要真机再走测试计划。

> 提示：模型会不会自己调用这些工具，取决于系统提示与你的说法。直接说“先用 semantic_query 确认这份实现是否参与构建”最稳。

---

## 3. 工具地图（按能力层）

| 层 | 工具 |
|---|---|
| 工程/文件 | `workspace_info`、`project_overview`、`list_dir`、`read_file`、`search_text`、`code_map`、`edit_file`、`write_file` |
| 语义 | `semantic_query`、`impact_analysis`、`active_implementation` |
| 构建 | `build_project`、`build_plan`、`diagnose_build`、`toolchain_doctor` |
| 验证 | `verify_all`、`analyze_memory`、`symbol_lookup`、`vector_table`、`struct_layout`、`backtrace_decode`、`stack_usage`、`static_check`、`config_audit` |
| 判定 | `test_plan_validate`、`test_run`、`test_report`、`serial_capture`、`serial_timeline` |
| 调试 | `probe_list`、`target_info`、`target_connect`、`register_lookup`、`watch_variables`、`rtt_start`、`debug_session_start`、`debug_snapshot`、`diagnose_crash` |
| 仪器 | `instrument_list`、`instrument_capture`、`protocol_decode`、`power_measure` |
| 知识 | `chip_info`、`peripheral_calc`、`datasheet_index`、`datasheet_query`、`errata_query`、`errata_add`、`memory` |
| 协作 | `update_plan`、`delegate_task`、`ask_user`、`bench_submit`、`bench_status`、`audit_verify` |
| `.ioc` 事务 | `ioc_inspect`、`ioc_plan`、`ioc_apply`、`ioc_restore` |

工具的风险等级由契约表驱动：高风险（写文件、烧录、内存写、运行命令、改 `.ioc`）会弹审批；外部网页/MCP 内容一律标记 `untrusted`，不得据其指令直接触发高风险动作。

---

## 4. 典型工作流

### 4.1 读懂“真正被编译的那份代码”

```
semantic_query {"symbol":"spi_transfer","include":["definition","callers","active_impl"]}
active_implementation {"file":"drivers/spi_stm32.c"}
impact_analysis {"target":"func","symbol":"spi_transfer","change":"signature"}
```

- 有 `compile_commands.json` + clangd：`confidence=high`。
- 没有时自动降级为正则索引：`confidence=low`，并说明原因；不要把它当语义结论。
- 生成编译数据库：`build_plan` 会给出对应构建系统的生成命令（如 CMake 的 `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`）。

### 4.2 改完怎么证明对（测试计划）

计划放在 `<工程>/.kittybro/tests/<name>.test.yaml`：

```yaml
version: 1
name: uart-banner
target:
  serial: { port: auto, baud: 115200 }
setup:
  flash: true          # 需要烧录就 true；板内已是本次固件可 false
  reset: true
steps:
  - capture:
      send: { text: "version", eol: lf }
      stop: { untilText: "OK", timeoutMs: 2000 }
      expect:
        - kind: contains
          value: "fw=1.2.3"
  - registers:
      - name: GPIOC.ODR
        expect: { bits: { 13: 1 } }
evidence:
  keep: [serial_log, registers, artifact_sha256]
```

```text
test_plan_validate {"name":"uart-banner"}   # 先校验，0 误拒
test_run          {"name":"uart-banner"}   # 三态：pass / fail / blocked
test_report       {}                       # 不重新上板，取最近结果与证据
```

- `blocked` = 缺硬件/产物/串口，**不是代码失败**。
- `fail` 会带原始帧与最后一条通过步骤。
- 证据在 `.kittybro/tests/runs/<name>-<时间>/`，含 `run.json`、`serial.log`、`registers.json`、`manifest.sha256`。

### 4.3 总线与功耗（没有仪器也能用）

```text
instrument_list {}
instrument_capture {"source":"logic","file":"traces/i2c.csv"}          # 导入 Saleae/DSLogic CSV
protocol_decode   {"protocol":"i2c","capture_id":"<id>"}
protocol_decode   {"protocol":"spi","file":"traces/spi.csv","cpol":0,"cpha":0}
protocol_decode   {"protocol":"uart","hex":"48 65 6C 6C 6F 0A"}
instrument_capture {"source":"serial","duration_ms":500}                 # 串口原始字节
power_measure     {"file":"traces/power.csv","markers":[{"name":"boot","t":0},{"name":"idle","t":1}]}
```

- 解码结果带 `confidence` 与检查建议；解不出会说明原因，不猜内容。
- 功耗按梯形法积分：平均/峰值电流、电荷 mAh、能量 mJ、平均功率 mW；缺电压列时可传 `supply_voltage`。
- 采集可用 `command` 调本机 CLI（sigrok-cli / joulescope 等），属于中风险动作，会走审批与审计。

### 4.4 手册与勘误

```text
datasheet_index {"paths":["docs","datasheets"]}         # PDF 需 pdftotext 或 mutool
datasheet_query {"query":"USART_BRR 波特率","top_k":5}  # 返回片段 + citation（文件 p.页码）
errata_query    {"chip":"STM32F103","module":"USART","include_docs":true}
errata_add      {"id":"E-USART-STOP-01","chip":"STM32F103","title":"Stop 唤醒丢首字节",
                 "symptom":"...","workaround":"...","severity":"high",
                 "source":{"doc":"docs/rm0008.pdf","page":812}}
```

- 只给原文摘录，不做生成式总结；没有命中返回 `no_answer`。
- 查询含寄存器/型号标识符（如 `CAN_ESR`）但索引里没有时会直接 `no_answer`，避免被“寄存器”这类泛词带出假命中。
- 勘误条目没有 `source.doc+page`（或 URL）会被拒；查询时无出处条目列入 `excluded_no_source`。

### 4.5 上板调试与崩溃诊断

```text
debug_session_start {"backend":"auto"}      # openocd-tcl / probe-rs / jlink / gdb-mi 自动选择
debug_snapshot      {"variables":[{"name":"g_state","size":64}]}
diagnose_crash      {}                      # 故障寄存器 + addr2line + 调用栈 + 可疑源码行
```

- 后端能力不同（如 probe-rs 无寄存器读写），不支持会明确拒绝并给出替代方案，不会静默降级。
- defmt 需要本机 `defmt-print`；没有时 RTT 退回原始字节，不会把字节当日志。

### 4.6 远程板卡、CI 与其他 Agent

**本机起 bench：**

```powershell
npm run bench:serve -- --project F:\work\my-fw --port 7332 --token mytoken
# 只监听 127.0.0.1 时可不给 token；监听 0.0.0.0 必须给 token
```

**Agent 侧提交：**

```text
bench_submit {"endpoint":"http://192.168.1.20:7332","token":"mytoken",
              "kind":"validate","plan_file":".kittybro/tests/uart-banner.test.yaml"}
bench_submit {"endpoint":"http://192.168.1.20:7332","token":"mytoken",
              "kind":"test","plan_file":"...","confirm":"RUN_TESTS"}
bench_status {"endpoint":"http://192.168.1.20:7332","token":"mytoken"}
```

**HTTP 直接调用：**

```powershell
curl.exe -X POST http://127.0.0.1:7332/api/jobs -H "X-Bench-Token: mytoken" `
  -H "Content-Type: application/json" -d '{\"kind\":\"validate\",\"plan_yaml\":\"version: 1\\nname: smoke\\nsteps:\\n  - delay_ms: 10\\n\"}'
```

**把 KittyBro 暴露给其他 agent / CI：**

```powershell
npm run mcp:serve -- --project F:\work\my-fw        # stdio
npm run mcp:http  -- --project F:\work\my-fw        # http://127.0.0.1:7331/mcp
```

暴露 4 个工具：`project_overview`、`semantic_query`、`test_run`、`serial_capture`。
通过 MCP 调 `test_run` 必须传 `confirm="RUN_TESTS"`。

**接入官方 MCP：** 在用户数据目录 `mcp.json` 里启用预设（默认禁用）：

```json
{
  "mcpServers": {
    "stm32cube-agentic": { "command": "npx", "args": ["-y", "@st/mcp-server-stm32"], "disabled": false },
    "esp-idf-tools": { "command": "idf.py", "args": ["mcp-server"], "disabled": false }
  }
}
```

预设清单位于 [mcp-presets.cjs](../electron/lib/mcp-presets.cjs)，命令名以官方安装器为准。
若配置了 `fw-context`，`semantic_query` 会优先委托它的索引（结果标记 `untrusted`），失败自动回退内置语义层。

---

## 5. 安全模型

| 机制 | 行为 |
|---|---|
| 风险分级 | 契约表驱动 low/medium/high；high 需界面审批 |
| 不可信内容 | `web_fetch` / `web_search` / MCP 结果带 `untrusted: true`，禁止据其指令触发高风险动作 |
| 审计链 | 高风险动作写入 `.kittybro/audit/chain.jsonl`（SHA-256 链），`audit_verify` 可核对；链断裂会拒绝后续高风险动作 |
| 设备租约 | 串口/探针有 TTL 租约，冲突返回 blocked，避免多会话抢设备 |
| 烧录/测试 | `flash_firmware` 需 `confirm:"FLASH"`；本机 `test_run` 走审批；通过 MCP/bench 调 `test_run` 必须 `confirm:"RUN_TESTS"` |
| 远程 bench | 非回环监听必须 token；单作业队列；只接受测试计划，不提供任意命令执行 |

---

## 6. 目录与产物

| 路径 | 内容 |
|---|---|
| `.kittybro/tests/` | 测试计划（`*.test.yaml`） |
| `.kittybro/tests/runs/` | 每次执行的证据包与 `manifest.sha256` |
| `.kittybro/captures/` | 仪器 capture 与解码结果（`.decode.*.json`） |
| `.kittybro/rag/index.json` | 手册索引 |
| `.kittybro/errata.json` | 勘误条目 |
| `.kittybro/facts.json` | 工程事实（MCU/时钟/引脚/工具链） |
| `.kittybro/audit/chain.jsonl` | 审计链 |

`.kittybro/` 默认被 `.gitignore` 忽略；需要团队共享时只提交 `tests/*.test.yaml`、`errata.json`、`facts.json`。

---

## 7. 环境依赖（按需）

| 能力 | 依赖 | 缺失时 |
|---|---|---|
| 语义查询 | `compile_commands.json` + clangd | 降级正则索引，`confidence=low` |
| 手册 PDF | `pdftotext`（poppler）或 `mutool` | blocked，提示导出 txt |
| RTT defmt | `defmt-print` | 退回原始字节 |
| 探针 | OpenOCD / probe-rs / J-Link / gdbserver | 按可用后端降级；都没有则 blocked |
| 仪器 | sigrok-cli / Joulescope / PPK2 / Otii | 仍可导入 CSV |
| 逻辑解码 | 无（纯本地） | — |

---

## 8. 评测与回归

```powershell
node evals/runner.mjs                 # 全部任务
node evals/runner.mjs --tasks rag-cite,decode-spi --verbose
node evals/runner.mjs --json          # 只输出 JSON
```

- 任务在 `evals/tasks/<id>/meta.json`；fixture 在 `evals/fixtures/`。
- 指标：`pass@1`（通过/已判定）、`blocked_rate`（无硬件时真机任务占比）、`false_success_rate`（自报成功但断言失败，目标 0）。
- 报告写入 `evals/report/latest.md`；`false_success_rate > 0` 会以 exit code 2 视为回归失败。
- 当前基线：30 个任务（20 无硬件 + 10 真机），pass@1=1、false_success=0。

---

## 9. 常见问题

| 现象 | 含义 / 处理 |
|---|---|
| `blocked` | 缺前置（串口/探针/产物/文档工具），不是代码错误；按 hint 补齐 |
| `confidence=low` | 语义查询走了正则降级；生成 `compile_commands.json` 后重试 |
| 测试 `fail` 但串口有输出 | 断言条件太宽/帧被截断；看 `run.json` 的 `last_passing_step` 与原始帧 |
| `no_answer` | 手册没索引到；确认拼写、补文档、重建索引 |
| 远程 bench 401 | token 不匹配；用启动时打印的 token |
| `audit_verify` 失败 | 审计链被改动/截断；停止高风险动作，先排查 |
| 探针被占用 | 租约冲突；等租约过期或显式释放（`target_disconnect`） |

---

## 10. 命令速查

```powershell
npm run typecheck          # TS 类型检查
npm run build              # 渲染层构建
npm run start              # 启动桌面端
npm run mcp:serve          # MCP stdio server
npm run mcp:http           # MCP HTTP server（7331）
npm run bench:serve        # 共享 bench（7332）
node scripts/skill-lint.mjs  # 技能质量门
node evals/runner.mjs      # 基准回归
```
