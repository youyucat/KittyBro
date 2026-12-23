---
name: code-change-workflow
description: Use when 需要修改/新增/修复嵌入式工程源码（改 bug、加功能、改引脚/外设配置、重构小范围代码、写驱动）并保证改动可验证可回退：先读后改、精确替换、最小 diff、自动备份、改后构建与内存/静态/配置复测。
platforms: [any]
applies_when: 需要安全修改代码、最小 diff、自动备份与改后复测时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# code-change-workflow：安全改代码闭环（通用）

## 何时用

- 用户要求修改代码、修复编译/运行问题、增加外设/功能、调整参数或配置。
- 任何会写工程文件的动作（edit_file / write_file / restore_backup）。

## 工具闭环（顺序执行）

1. **先读再改**：`read_file` 读目标函数与相关头文件/配置；`search_text`（支持正则+include 过滤）找所有调用点与宏定义；必要时 `register_lookup` 核对寄存器位域，禁止凭记忆写地址。
2. **小步精确修改**：
   - 已有文件用 `edit_file`：`old_string` 取足够上下文保证唯一；先 `dry_run: true` 看 diff 预览再落盘；结果会返回统一 diff、增删行数与 `backup_id`。
   - 新文件用 `write_file { mode: "create" }`；整文件覆盖/追加必须显式 `mode: "overwrite" | "append"`。
   - 不重命名/不重构无关代码，不改厂商目录（Drivers/CMSIS/third_party 等），不顺手格式化整文件。
3. **改后按需验证**（由改动内容决定，不做无意义全量扫描）：
   - `diagnose_build` 重新构建，0 error；有关 warning 变更要说明；构建已通过且无新改动时不重复调用。
   - 只有涉及缓冲区/数组/结构体/Flash 占用或用户关心体积时才跑 `analyze_memory`；只有涉及内存布局/链接脚本时才跑 `linker_audit`（Keil C51 看 .m51 即可）。
   - 涉及中断/阻塞/动态内存时跑 `static_check`；涉及 RTOS/构建配置时跑 `config_audit`；只有用户要求全面体检/大改动回归才 `verify_all`。
   - 真机行为未验证的一律标 `[待实测]`（构建通过 ≠ 真机通过）。
4. **改错可回退**：`restore_backup` 不带 id 列出备份，带 id 恢复（恢复前会自动把当前内容另存一份）。
5. **需求不明确先问**：有多种合理改法、硬件接线未知或影响范围较大时，先用 `ask_user` 弹出选项让用户选（见 `brainstorming-clarify`），不要靠猜改代码。

## 编辑纪律

- 一次只解决一个明确问题；改动范围与用户请求对等，不引入未要求的新功能/新依赖。
- 保留原有注释与代码风格；注释只在逻辑不自明处补充。
- 不伪造“已完成/已通过”：给出改了什么文件、diff 摘要、构建退出码、关键日志/指标。
- 较大改动先向用户说明方案与影响范围再动手；涉及烧录/擦除/动力上电仍由人执行。

## 输出格式

改了什么（文件 + 行/函数）→ 验证证据（构建/内存/静态/配置的 `[实测]` 结果）→ 未跑项与原因 → 一个最小下一步。

## 完成判据

- 改动为最小 diff，先读后改，未重构无关代码。
- 构建/静态检查通过；必要时用 restore_backup 回滚验证。
