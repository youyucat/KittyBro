---
name: git-github-workflow
description: Use when 工程是 Git/GitHub 仓库，或用户要求克隆仓库、查看分支/改动、提交、回滚、比较版本、推送/建 PR 或做固件发布：用 git_status/git_diff/git_commit 与审慎流程，保护固件工程历史与产物。
platforms: [any]
applies_when: 需要查看改动、提交、分支或 GitHub 协作时
verified_on: "2026-12 · 内置技能基线（通用经验，未逐板复验）"
confidence: medium
version: 2
metadata:
  version: "1.0.0"
  owner: embedagent
---

# git-github-workflow：Git / GitHub 嵌入式协作流程

## 何时用

- 工程目录有 `.git`（GitHub/GitLab/Gitee 克隆或本地仓库），用户问“改了什么/分支/提交/回滚/对比版本/发版”。
- 用户给出 Git 仓库地址要求克隆分析或修改（`git_clone` 或界面「克隆 Git 仓库」）。
- 用户明确要求 commit / push / PR / tag 发布固件。

## 工具选择

- `git_status`：先看分支/上游 ahead-behind、暂存/修改/未跟踪/冲突、最近提交、远程 GitHub 识别、tag/stash、merge/rebase 状态、`gh` CLI 是否可用。**只读、结构化，不用 run_command 拼 git status**。
- `git_diff`：查看改动（`working`/`staged`/`all`/`last`/提交或分支引用），可按 `path` 过滤；补丁已自动截断，避免灌满上下文。
- `git_commit`：本地提交（高风险需审批）。先 `git_diff` 确认只包含预期改动；`files` 精确指定或 `all:true`；提交信息说明改了什么+验证结果；默认不 push。
- `git_clone`：克隆到 `文档/KittyBroProjects/<仓库名>` 并自动识别嵌入式工程；私有仓库需本机已配置凭据。
- 复杂操作（`git init`、`git push`、`gh pr create`、`git checkout -b`、`git tag`、`git worktree`）用 `run_command`（高风险会审批）；先说明命令与影响，不要伪造完成。

## 嵌入式专属规则

1. **产物不入库**：`.hex/.bin/.elf/.o/.obj/.map/.lst/.m51/build/Objects/Listings/` 等通常应在 `.gitignore`；不要随手提交构建产物。先看 `git_status` 的未跟踪文件，新增构建产物多时提醒/更新 `.gitignore`（改文件需用户同意）。
2. **改代码前看基线**：`git_status` 确认工作区是否干净；已有用户未提交改动时不要覆盖/回退它们，也不要把无关改动一起 `git add -A`。
3. **提交前验证**：运行 `diagnose_build`（必要时 `analyze_memory`/`static_check`）；提交信息写清功能/修复与构建结果；本工具只做本地提交，`push`/PR 必须用户明确要求。
4. **分支/版本对比**：排查“以前能跑、现在不行”时用 `git_diff target=last` 或 `git_diff target=<ref>` + `git log` 思路，找最小差异。
5. **固件发布**：tag 建议 `vX.Y.Z` 或带板卡/版本语义；发布前记录产物路径与 SHA-256（`inspect_artifact`），说明对应 commit。
6. **GitHub 仓库**：`git_status` 会识别 GitHub `owner/repo` 与 `gh_cli`。`gh` 未安装时说明需要安装/登录，或提供网页操作步骤；不要编造 PR 链接。

## 安全红线

- 不执行 `git reset --hard`、`git clean -fd`、强推 `--force`、`git push --force`、删除分支/远程等破坏性操作，除非用户逐个明确确认。
- 不提交 API Key / 密码 / 私钥 / 串口凭据；提交前检查 diff。
- 冲突状态（merge/rebase/cherry-pick）时先说明状态并让用户决定，不要自动 `--abort` 或覆盖冲突文件。
- GitHub 远程推送/PR 属于共享状态操作，必须用户明确要求并经审批卡片确认。

## 完成判据

- git status/diff 范围与预期一致，提交信息说明变更与验证。
- 未在用户未要求时 push 或建 PR。
