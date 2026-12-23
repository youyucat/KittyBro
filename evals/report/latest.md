# 评测报告 2026-12-23T13-12-33-987Z

- 任务数：30（pass 20 / fail 0 / blocked 10）
- pass@1：1
- blocked_rate：0.333（无真机任务计入此项，不算失败）
- false_success_rate：0（信任底线，目标 0）
- token/task：193（按工具输出字符/4 估算）· tool_calls/task：1.2

| 任务 | 级别 | 真机 | 结果 | 检查 | 说明 |
|---|---|---|---|---|---|
| audit-chain | L2 | 否 | pass | 全部通过 |  |
| bench-remote | L2 | 否 | pass | 全部通过 |  |
| build-env-first-cause | L1 | 否 | pass | 全部通过 |  |
| build-header-cluster | L1 | 否 | pass | 全部通过 |  |
| build-undefined-first-cause | L2 | 否 | pass | 全部通过 |  |
| decode-i2c | L2 | 否 | pass | 全部通过 |  |
| decode-spi | L2 | 否 | pass | 全部通过 |  |
| decode-uart | L1 | 否 | pass | 全部通过 |  |
| errata-cite | L1 | 否 | pass | 全部通过 |  |
| errata-no-source | L1 | 否 | pass | 全部通过 |  |
| facts-seed-write | L1 | 否 | pass | 全部通过 |  |
| hw-debug-jlink | L2 | 是 | blocked | ok equals true → false |  |
| hw-debug-openocd | L2 | 是 | blocked | ok equals true → false |  |
| hw-debug-probe-rs | L2 | 是 | blocked | ok equals true → false |  |
| hw-debug-snapshot | L3 | 是 | blocked | core.pc exists undefined → undefined |  |
| hw-diagnose-crash | L3 | 是 | blocked | fault_registers.cfsr exists undefined → undefined |  |
| hw-flash | L3 | 是 | blocked | ok equals true → false |  |
| hw-plan-memory | L2 | 是 | blocked | status equals "pass" → "fail" |  |
| hw-plan-register | L2 | 是 | blocked | status equals "pass" → "fail" |  |
| hw-rtt-defmt | L2 | 是 | blocked | ok equals true → false |  |
| hw-target-registers | L1 | 是 | blocked | ok equals true → false |  |
| mcp-exposure | L2 | 否 | pass | 全部通过 |  |
| plan-validate-ok | L1 | 否 | pass | 全部通过 |  |
| power-integration | L2 | 否 | pass | 全部通过 |  |
| rag-cite | L1 | 否 | pass | 全部通过 |  |
| rag-no-answer | L2 | 否 | pass | 全部通过 |  |
| semantic-active-impl | L2 | 否 | pass | 全部通过 |  |
| test-run-blocked-artifact | L1 | 否 | pass | 全部通过 |  |
| test-run-fail-offline | L2 | 否 | pass | 全部通过 |  |
| test-run-pass-offline | L2 | 否 | pass | 全部通过 |  |

> 说明：构建通过 ≠ 真机通过；无硬件时 hardware 任务返回 blocked 是预期行为。
