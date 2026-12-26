# KittyBro 2026-12-26 长期增强执行计划

目标：把 KittyBro 从“RM-JIT 专用上位机”提升为通用嵌入式 ADE，并完成软件侧全部非实机增强。硬件写入/RTT 探针等必须实机验证的能力不伪造；以真实开源工程和自动化测试验收。

## 阶段 0：基线（已完成）

- 当前版本：`0.2.0-beta.1`；Rust 18 项测试通过；前端 `tsc + vite build` 通过。
- 记忆 MVP：SQLite/FTS5、blocks、facts、threads/replies、promote、auto-draft accepted task。
- 已知缺口：session_search、记忆安全扫描、stale 检测、role block UI、更多自动沉淀；嵌入式泛化；Markdown/图片/动画；多工程实测。

## 阶段 1：记忆收尾（非实机）

1. **session_search**：SQLite FTS5 索引各会话事件正文（含 user/assistant/tool/verdict 等），增量重建；CLI `memory --action session_search --query ...` 只读返回真实片段 + sessionId/seq/ts/role，不做 LLM 摘要；Core 可在需要时调用。
2. **记忆写入安全扫描**：`propose` / `create_thread` / `reply` / `set_block` 文本扫描提示注入、凭据外泄、私钥、不可见 Unicode；命中拒绝并返回类别；允许用户显式查看拒绝原因，不静默入库。
3. **stale 检测**：事实/帖子证据 file/commit 引用规范化；`memory stale-check --project ROOT` 对照当前文件存在性/mtime/hash 与 git commit，可标记 `stale`（verified → stale 需人工复核，或生成 `needs-review` 审计/提醒）；保留 verified 历史；`verify_fact` 可重新验证恢复。
4. **role 便签 UI**：工程吧侧栏支持创建/编辑 `role:<roleId>` 工作块，岗位列表来自团队角色；仅对应岗位 prompt 注入。
5. **扩展自动沉淀**：Core 在以下确定性事件写入 draft 帖/draft fact：
   - accepted task（已有）；
   - build-diagnose 结果修复后二次构建通过（在新命令 `memory draft-build` 或任务中集成；先提供 Tauri/CLI 触发器，仅当包含 errors + 修复后 buildPassed 时）；
   - capture/verdict 的显式人工“沉淀到工程吧”（UI 按钮）。
   保持 draft、不自动 verified、去重、带证据。
6. **评估与测试**：单元/集成测试覆盖越权（AI 不能 verify/accept/promote）、scope 隔离、FTS、扫描拒绝、stale、session_search。

## 阶段 2：网上调研（Agent/团队/嵌入式）

来源：Hermes Agent、Letta memory blocks、Graphiti temporal graph、Mem0、Basic Memory、A-MEM、MCP/Anthropic Skills、Team/Chief-of-Staff 相关公开实践；记录日期/链接/可落地结论到 `docs/RESEARCH_2026-12-26.md`，不照抄重依赖；只落地低依赖高价值项（如工具结果可追溯、上下文预算、任务审计、结构化 handoff、verification gate）。

## 阶段 3：嵌入式泛化（任意嵌入式工程）

1. **工程探测泛化**：不以 RM 特征作为默认路径；识别 STM32CubeMX/CubeIDE、PlatformIO、ESP-IDF、Zephyr、Arduino、Keil MDK/C51、IAR、CMake/Make/Ninja、Rust embedded、 micropython 等目录/配置标记；支持无 `.ioc` 工程（README/CMake/Makefile/platformio.ini/CMakePresets/Makefile/ELF/map）。
2. **工程卡泛化**：`ProjectSnapshot.kind/capabilities/profiles/docs` 不再硬编码 RM；UI 能力地图文案、profile 命令、构建计划可识别。
3. **embedded sidecar project-context**：兼容无 `.ioc`/多 `.ioc`/无 ELF/多 ELF；不把 STM32 名称写死；给出 Generic 摘要与来源证据。
4. **验证适配器**：保留 `embedded-static`；RM 适配器仅在检测到 RM 工程时推荐，不默认假设。

## 阶段 4：多芯片开源样本实测

以 GitHub 可访问的公开示例/小型项目为主，至少覆盖：

- STM32（现有 RM-JIT + 一个 STM32Cube/HAL 示例或 STM32F1/F4 项目）
- ESP32 / ESP-IDF 示例
- RP2040 / pico-sdk 示例或 Arduino 示例
- 一个非 ARM/非 ST 项目或 Zephyr/PlatformIO 项目（可下载体积可控样本）

对每个样本：项目探测、工程卡、静态扫描、构建不要求硬件；能装的 host 侧编译/CMake 配置尽量跑；保存 `artifacts/adaptation-matrix.json`（结果/限制/耗时/证据）。

## 阶段 5：文档/图片与前端体验

1. 轻量 Markdown 渲染组件（标题/粗体/斜体/行内代码/代码块/列表/引用/表格/链接/分隔线）；HTML 一律转义，链接协议白名单；中文兼容；用于会话消息、工程吧正文、文件预览（Markdown 文件）。
2. 图片：消息/工程吧 Markdown 本地图片预览（经 Tauri 安全读文件/大小限制），点击放大；无图片的轻量降级；非法路径拒绝。
3. 会话框：用户/Agent 气泡、代码块、复制按钮、时间/角色信息、空状态、长文本折叠、自动滚动；嵌入式工具卡入场/脉冲/连接状态动画，`prefers-reduced-motion` 兼容；不引入重型 UI 库。
4. 性能：Markdown 组件 memo 化、长对话虚拟/折叠、记忆搜索结果限制。

## 阶段 6：前后端与基础能力优化

- 文档处理：Markdown/text/JSON/CSV 读取统计、代码块高亮（轻量）、UTF-8 BOM、超大文件截断提示；文档列表预览。
- 图片处理：只读元数据（尺寸/格式/大小）、缩略预览（限制尺寸/大小）、baseline 安全校验（不执行 SVG/HTML）；通过 Tauri 受限读取。
- 后端：错误不 panic、SQLite busy/WAL、路径校验、并发锁、CLI 参数易用、缓存预算。
- 团队：任务 handoff 摘要结构化（已存在 progress/reply/done），调研后补低风险改进（如待办/风险/下一步状态），保持兼容。

## 阶段 7：最终验证

- Rust 全量测试、新增测试；前端构建（新增纯函数测试若可行）；
- 启动 release + CDP 冒烟（工程卡/工程吧/会话渲染/工具卡）；
- 功能评估报告 `artifacts/FEATURE_EVALUATION_2026-12-26.md`：已完成/部分/未做边界、样本矩阵、性能测量、残余风险；
- 重新打包 release，记录 SHA256；不推送 GitHub（除非用户另行要求）。
