use crate::models::{FrozenWorktree, WorkspaceFile, WorktreeDiff, WorktreeInfo};
use std::path::Path;
use std::process::Command;

fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let output = Command::new("git").arg("-C").arg(cwd).args(args).output().map_err(|e| format!("启动 git 失败：{e}"))?;
    if !output.status.success() {
        return Err(format!("git {} 失败：{}", args.join(" "), String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn safe_task_id(task_id: &str) -> Result<(), String> {
    if task_id.is_empty() || !task_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("任务 ID 含非法路径字符，不能用于 worktree 目录".into());
    }
    Ok(())
}

pub fn prepare(data_dir: &Path, project_root: &str, task_id: &str) -> Result<WorktreeInfo, String> {
    safe_task_id(task_id)?;
    let project = Path::new(project_root);
    let inside = run_git(project, &["rev-parse", "--is-inside-work-tree"]).map_err(|_| "当前工程不是 Git 工作区，无法创建隔离 worktree".to_string())?;
    if inside.trim() != "true" {
        return Err("当前工程不是 Git 工作区，无法创建隔离 worktree".into());
    }
    let base_sha = run_git(project, &["rev-parse", "--verify", "HEAD"])?.trim().to_string();
    if base_sha.is_empty() {
        return Err("当前工程没有可用的 HEAD 提交，无法创建工作区基线".into());
    }
    let base_branch = run_git(project, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string();
    let worktrees = data_dir.join("worktrees");
    std::fs::create_dir_all(&worktrees).map_err(|e| format!("创建 worktrees 目录失败：{e}"))?;
    let path = worktrees.join(task_id);
    if path.exists() {
        return Err(format!("工作区目录已存在但未登记到任务：{}", crate::clean_path(&path)));
    }
    let path_text = crate::clean_path(&path);
    run_git(project, &["worktree", "add", "--detach", &path_text, &base_sha])?;
    Ok(WorktreeInfo { path: path_text, base_sha, base_branch })
}

pub fn collect_diff(task_id: &str, path: &Path, base_sha: &str, base_branch: &str) -> Result<WorktreeDiff, String> {
    if !path.is_dir() {
        return Err(format!("任务工作区不存在：{}", crate::clean_path(path)));
    }
    let status_text = run_git(path, &["status", "--porcelain=v1", "-uall"])?;
    let files = status_text.lines().filter(|line| line.len() >= 4).map(|line| {
        let status = line[..2].trim().to_string();
        let raw = line[3..].trim();
        let file = raw.split(" -> ").last().unwrap_or(raw).trim_matches('"').to_string();
        WorkspaceFile { status: if status.is_empty() { "??".into() } else { status }, path: file }
    }).collect::<Vec<_>>();
    let mut diff = run_git(path, &["diff", "--no-ext-diff", "--unified=3", base_sha])?;
    let mut truncated = false;
    const MAX_DIFF_CHARS: usize = 240_000;
    if diff.len() > MAX_DIFF_CHARS {
        let mut cut = MAX_DIFF_CHARS;
        while cut > 0 && !diff.is_char_boundary(cut) { cut -= 1; }
        diff.truncate(cut);
        diff.push_str("\n\n… [diff 已截断，仅显示前 240KB；完整内容请在工作区使用 git diff 查看] …\n");
        truncated = true;
    }
    Ok(WorktreeDiff {
        task_id: task_id.to_string(),
        path: crate::clean_path(path),
        base_sha: base_sha.to_string(),
        base_branch: base_branch.to_string(),
        status: status_text,
        files,
        diff,
        truncated,
    })
}

pub fn discard(project_root: &str, path: &Path) -> Result<(), String> {
    let project = Path::new(project_root);
    if !path.exists() {
        let _ = run_git(project, &["worktree", "prune"]);
        return Ok(());
    }
    let path_text = crate::clean_path(path);
    run_git(project, &["worktree", "remove", "--force", &path_text])?;
    if path.exists() {
        return Err(format!("git worktree remove 后目录仍存在：{path_text}"));
    }
    Ok(())
}

pub fn freeze(data_dir: &Path, task_id: &str, path: &Path, base_sha: &str) -> Result<FrozenWorktree, String> {
    safe_task_id(task_id)?;
    if !path.is_dir() {
        return Err(format!("任务工作区不存在：{}", crate::clean_path(path)));
    }
    let status = run_git(path, &["status", "--porcelain=v1", "-uall"])?;
    if status.trim().is_empty() {
        return Ok(FrozenWorktree { commit_sha: base_sha.to_string(), patch_path: String::new(), patch_sha: String::new(), changed_files: Vec::new(), created_at: crate::now_ms() });
    }
    run_git(path, &["add", "-A"])?;
    let message = format!("KittyBro freeze: {task_id}");
    run_git(path, &["-c", "user.name=KittyBro", "-c", "user.email=kittybro@local.invalid", "commit", "-q", "-m", message.as_str()])?;
    let commit_sha = run_git(path, &["rev-parse", "HEAD"])?.trim().to_string();
    let patch = run_git(path, &["diff", "--binary", base_sha, &commit_sha])?;
    let evidence_dir = data_dir.join("evidence").join(task_id);
    std::fs::create_dir_all(&evidence_dir).map_err(|e| format!("创建证据目录失败：{e}"))?;
    let patch_path = evidence_dir.join(format!("freeze-{}.patch", &commit_sha[..commit_sha.len().min(12)]));
    std::fs::write(&patch_path, patch.as_bytes()).map_err(|e| format!("保存冻结补丁失败：{e}"))?;
    let patch_text = crate::clean_path(&patch_path);
    let patch_sha = run_git(path, &["hash-object", &patch_text])?.trim().to_string();
    let changed_files = run_git(path, &["diff", "--name-only", base_sha, &commit_sha])?.lines().filter(|l| !l.trim().is_empty()).map(ToOwned::to_owned).collect();
    Ok(FrozenWorktree { commit_sha, patch_path: patch_text, patch_sha, changed_files, created_at: crate::now_ms() })
}

pub fn current_head(path: &Path) -> Result<String, String> {
    Ok(run_git(path, &["rev-parse", "HEAD"])?.trim().to_string())
}

pub fn publish_branch(project_root: &str, branch_name: &str, commit_sha: &str) -> Result<(), String> {
    let project = Path::new(project_root);
    run_git(project, &["check-ref-format", "--branch", branch_name])?;
    let full_ref = format!("refs/heads/{branch_name}");
    let existing = Command::new("git").arg("-C").arg(project).args(["rev-parse", "--verify", "--quiet", &full_ref]).output().map_err(|e| format!("启动 git 失败：{e}"))?;
    if existing.status.success() {
        let current = String::from_utf8_lossy(&existing.stdout).trim().to_string();
        if current == commit_sha {
            return Ok(());
        }
        return Err(format!("本地分支 {branch_name} 已存在且指向其他提交；请换一个分支名，不覆盖已有分支"));
    }
    run_git(project, &["branch", branch_name, commit_sha])?;
    Ok(())
}
