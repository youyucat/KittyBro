# 响应性与性能预算

“永不卡顿”要拆成可验证预算。当前是首版工程骨架，不声称已证明所有负载/硬件下绝对流畅。

## 架构保证

- WebView 无扫描、构建、串口轮询、日志解析或模型等待；全部在 Rust/外部进程。
- 项目扫描通过 `spawn_blocking` 执行；首版仅读已知目录/文件，不遍历构建/依赖树。
- Agent stdout/stderr 由 Tokio 异步读取；UI 收到 28 ms/128 条批量，而非每个 token/日志行一次 IPC。
- UI 事件数组只保留 1400 条；完整事件仍在磁盘 JSONL。
- 批处理 interval `MissedTickBehavior::Skip`，系统忙时不补发节拍风暴。
- 取消通过 watch 信号，外部子进程取消后 kill + wait，不把孤儿继续当作运行中。
- 动画支持 `prefers-reduced-motion`。

## 初始预算与验收方式

| 场景 | 当前目标 | 验收 |
|---|---:|---|
| 冷启动到交互窗口 | ≤ 1.5 s（本机 release 首轮目标） | 连续启动计时，记录 p50/p95；当前未声称所有机器达标 |
| RM-JIT-RC 冷工程扫描 | ≤ 250 ms（本机参考工程） | Rust scan + UI 实测；首测约 158–166 ms（debug 构建） |
| 单次任务/会话创建 | ≤ 30 ms 命令层，不含用户动画 | 页面操作/核心基准后续补 |
| UI 事件批间隔 | ≤ 35 ms（128 条立即送） | Tokio bridge 28 ms tick |
| 大输出 / 高频 stdout | UI 不逐行重排；日志完整可回查 | 后续用 10 万行压力 worker + frame trace 验证，首版仅单元测试事件写入 |
| 磁盘日志吞吐 | > 5k 事件/s（debug 本机初测目标参考） | `cargo test event_log_roundtrip -- --nocapture` 输出；生产需 release 重测 |
| 取消响应 | ≤ 100 ms 发信号；worker 收尾后状态 cancelled | Rust 自动测试；Desktop 手动待补 |
| 前端包体 | JS gzip < 120 kB | Vite 构建输出：JS 78.08 kB gzip，CSS 6.74 kB gzip |

## 2026-12-25 实测（首版切片）

- 前端构建：`dist/assets/index-*.js` 249.68 kB（gzip 78.08 kB），CSS 27.72 kB（gzip 6.74 kB）；Vite 构建约 0.44 s（开发机）。
- Rust debug 测试：4 个测试全部通过（工程扫描、任务/会话/事件持久化、取消、事件日志吞吐与重启 seq）。事件基准：**1500 条写入 + 读回 + 重启续号，共 1.23 s 测试总时长；写入循环 12 ms，约 116,700 事件/s**。该数字是 debug 构建、顺序追加到操作系统缓存、未逐条 fsync 的本地路径，不代表断电持久性吞吐或 UI 投影帧率。
- Tauri 真实 WebView：成功加载工程卡；RM-JIT-RC debug 扫描 UI 显示 **158–166 ms**；会话显示 6 条事件并完成，窗口截图见 `artifacts/ui-session.png`。
- Release 可执行文件：`release/KittyBro.exe` 约 10.81 MB（v0.2 第一段 + 预算硬校验），配套 `kittybro-agent.exe` 本机桥。早期 v0.1 连续三次启动到已载入工程卡/工作台（含 bootstrap、任务/会话加载、首个会话日志）测得 **824 / 785 / 815 ms**；更早一次调试采样约 1.08 s，期间观察到单次异常慢启动约 7.4 s，后续连续三次未复现。加入团队页、文件邮箱 watcher、总管调度和预算超时扫描后尚未重复同一组启动 p50/p95，仍需 release 多机器复测。
- 真实交互：通过 WebView2 调试协议点击“只读巡检”、填入请求、发送，Rust worker 的流式消息按顺序出现并最终 `completed`；随后从“新建任务”模态框创建“只读：核对 heavy profile 的验证入口”，自动建立会话、任务列表/会话列表更新并显示 toast，无报错。说明：桌面控制通道未获授权，验收走自建 exe 的 WebView2 调试端口，不冒称通过人工操作。
- 复制接入 Agent 的真实链路（release，WebView2 调试）：生成一次性接入指令 → `kittybro-agent.exe connect` 注册 `DSH Agent` → UI 自动出现外部 Agent 卡片 → 新建任务并选择它 → UI 发送消息 → CLI `inbox` 取得派发 → CLI `reply` 回传内容 → CLI `done succeeded` → KittyBro 显示“当前活动 profile 是 heavy。”、完成摘要与会话 completed。该链路为拉动式文件邮箱，不等同实时唤醒或权限沙箱。

## 尚待实测

- 10 万行 stdout、每行 1 KB、Claude 流式部分消息、窗口隐藏/切换、无网络、抗病毒扫描下的帧时间。
- 2k/5k/10k 任务、10 万事件历史、列表虚拟化与索引；当前上限防护不是大规模性能优化。
- release + 多种 Windows 机器/WebView2 版本的启动 p50/p95、内存与 CPU。
- 原生设备高频采集属于独立 Device Runtime，不以此 UI/事件基准替代。

## 性能回归规则

任何改动破坏以下不变量都先停止加功能：重活不回到 WebView；不把事件全量写 React 状态；不在 UI 线程读磁盘；不在每个 stdout 行触发全页更新；不把 `sleep`/轮询当成 IPC 流控；不把 UI 截断当完整日志。
