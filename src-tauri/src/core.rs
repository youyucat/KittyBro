use crate::models::{
    AgentEvent, ManagerPlan, PlanStep, RecentProject, RoleTemplate, Session, Task, TeamMember, TeamQuestion,
    VerificationEvidence, VerificationEvidenceSummary, VerifierVerdict,
};
use crate::gateway::RemoteWorker;
use crate::project;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::fs::{File, OpenOptions};
use tokio::io::AsyncWriteExt;
use tokio::sync::{broadcast, watch, Mutex, RwLock};

pub struct Core {
    pub data_dir: PathBuf,
    events_tx: broadcast::Sender<AgentEvent>,
    seq: AtomicU64,
    id_seq: AtomicU64,
    recent: RwLock<Vec<RecentProject>>,
    snapshots: RwLock<HashMap<String, crate::models::ProjectSnapshot>>,
    tasks: RwLock<Vec<Task>>,
    sessions: RwLock<Vec<Session>>,
    logs: RwLock<HashMap<String, Arc<Mutex<File>>>>,
    active: Mutex<HashMap<String, watch::Sender<bool>>>,
    remote_workers: RwLock<Vec<RemoteWorker>>,
    members: RwLock<Vec<TeamMember>>,
    roles: RwLock<Vec<RoleTemplate>>,
    plans: RwLock<Vec<ManagerPlan>>,
    questions: RwLock<Vec<TeamQuestion>>,
    plan_lock: Mutex<()>,
    verdicts: RwLock<Vec<VerifierVerdict>>,
    self_ref: std::sync::OnceLock<std::sync::Weak<Core>>,
    embedded_context_cache: RwLock<HashMap<String, (String, Instant, bool)>>,
    embedded_context_pending: Mutex<HashSet<String>>,
    pub memory: Arc<crate::memory::MemoryStore>,
}

impl Core {
    pub async fn new(data_dir: PathBuf) -> Result<Arc<Self>, String> {
        tokio::fs::create_dir_all(data_dir.join("logs"))
            .await
            .map_err(|e| format!("无法创建数据目录：{e}"))?;
        let data_dir = tokio::fs::canonicalize(&data_dir).await.unwrap_or(data_dir);
        let _ = crate::skills::install(&data_dir);
        let recent: Vec<RecentProject> = read_optional_json(&data_dir.join("recent.json"))
            .await
            .unwrap_or_default();
        let tasks: Vec<Task> = read_optional_json(&data_dir.join("tasks.json"))
            .await
            .unwrap_or_default();
        let sessions: Vec<Session> = read_optional_json(&data_dir.join("sessions.json"))
            .await
            .unwrap_or_default();
        let mut plans: Vec<ManagerPlan> = read_optional_json(&data_dir.join("plans.json"))
            .await
            .unwrap_or_default();
        for plan in &mut plans {
            if plan.step_statuses.len() != plan.steps.len() {
                let legacy = match plan.status.as_str() { "approved" => "completed", "failed" => "failed", _ => "pending" };
                plan.step_statuses = vec![legacy.into(); plan.steps.len()];
            }
            if plan.step_session_ids.len() != plan.steps.len() {
                plan.step_session_ids = vec![None; plan.steps.len()];
            }
        }
        let questions: Vec<TeamQuestion> = read_optional_json(&data_dir.join("team-questions.json"))
            .await
            .unwrap_or_default();
        let verdicts: Vec<VerifierVerdict> = read_optional_json(&data_dir.join("verdicts.json"))
            .await
            .unwrap_or_default();
        let mut members: Vec<TeamMember> = read_optional_json(&data_dir.join("team-members.json"))
            .await
            .unwrap_or_default();
        if !members.iter().any(|m| m.agent_id == "demo") {
            let now = crate::now_ms();
            members.push(TeamMember {
                id: "member-demo".into(),
                display_name: "KittyProbe".into(),
                avatar_emoji: Some("🐱".into()),
                avatar_data_url: None,
                accent: "#59e3ba".into(),
                agent_id: "demo".into(),
                tool: "kittyprobe".into(),
                connection_mode: "builtin".into(),
                managed: true,
                role_id: None,
                role_title: None,
                self_edit_identity: true,
                status: "ready".into(),
                created_at: now,
                updated_at: now,
            });
        }
        if !members.iter().any(|m| m.agent_id == "claude-managed-write") {
            if crate::supervisor::profiles().iter().any(|p| p.id == "claude-managed-write" && p.available) {
                let now = crate::now_ms();
                members.push(TeamMember {
                    id: "member-claude-managed-write".into(),
                    display_name: "Claude 受管写入".into(),
                    avatar_emoji: Some("🛡️".into()),
                    avatar_data_url: None,
                    accent: "#e8a476".into(),
                    agent_id: "claude-managed-write".into(),
                    tool: "claude-code".into(),
                    connection_mode: "external-cli".into(),
                    managed: true,
                    role_id: None,
                    role_title: None,
                    self_edit_identity: false,
                    status: "ready".into(),
                    created_at: now,
                    updated_at: now,
                });
            }
        }
        let roles: Vec<RoleTemplate> = read_optional_json(&data_dir.join("team-roles.json"))
            .await
            .unwrap_or_else(role_templates);
        for (index, role) in roles.iter().enumerate() {
            if !members.iter().any(|m| m.role_id.as_deref() == Some(role.id.as_str())) {
                members.push(default_role_member(role, index));
            }
        }
        let _ = write_json(&data_dir.join("team-roles.json"), &roles).await;
        let _ = write_json(&data_dir.join("team-members.json"), &members).await;
        let mut remote_workers = Vec::<RemoteWorker>::new();
        if let Ok(mut workers) = tokio::fs::read_dir(data_dir.join("gateway").join("workers")).await {
            while let Ok(Some(entry)) = workers.next_entry().await {
                if entry.path().extension().and_then(|s| s.to_str()) == Some("json") {
                    if let Ok(text) = tokio::fs::read_to_string(entry.path()).await {
                        if let Ok(worker) = serde_json::from_str::<RemoteWorker>(&text) {
                            remote_workers.push(worker);
                        }
                    }
                }
            }
        }
        let mut max_seq = 0u64;
        if let Ok(mut logs) = tokio::fs::read_dir(data_dir.join("logs")).await {
            while let Ok(Some(entry)) = logs.next_entry().await {
                if entry.path().extension().and_then(|s| s.to_str()) != Some("jsonl") {
                    continue;
                }
                if let Ok(text) = tokio::fs::read_to_string(entry.path()).await {
                    for line in text.lines() {
                        if let Ok(event) = serde_json::from_str::<AgentEvent>(line) {
                            max_seq = max_seq.max(event.seq);
                        }
                    }
                }
            }
        }
        let (events_tx, _) = broadcast::channel(4096);
        let memory = Arc::new(crate::memory::MemoryStore::open(data_dir.join("memory.db"))?);
        let core = Arc::new(Self {
            data_dir,
            events_tx,
            seq: AtomicU64::new(max_seq + 1),
            id_seq: AtomicU64::new(1),
            recent: RwLock::new(recent),
            snapshots: RwLock::new(HashMap::new()),
            tasks: RwLock::new(tasks),
            sessions: RwLock::new(sessions),
            logs: RwLock::new(HashMap::new()),
            active: Mutex::new(HashMap::new()),
            remote_workers: RwLock::new(remote_workers),
            members: RwLock::new(members),
            roles: RwLock::new(roles),
            plans: RwLock::new(plans),
            questions: RwLock::new(questions),
            plan_lock: Mutex::new(()),
            verdicts: RwLock::new(verdicts),
            self_ref: std::sync::OnceLock::new(),
            embedded_context_cache: RwLock::new(HashMap::new()),
            embedded_context_pending: Mutex::new(HashSet::new()),
            memory,
        });
        let _ = core.self_ref.set(Arc::downgrade(&core));
        core.ensure_group_sessions().await;
        Ok(core)
    }

    pub fn next_id(&self, prefix: &str) -> String {
        let n = self.id_seq.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{:x}-{n:x}", crate::now_ms())
    }

    async fn schedule_embedded_refresh(&self, project_root: &str) {
        {
            let mut pending = self.embedded_context_pending.lock().await;
            if !pending.insert(project_root.to_string()) { return; }
        }
        let Some(core) = self.self_ref.get().and_then(|weak| weak.upgrade()) else {
            self.embedded_context_pending.lock().await.remove(project_root);
            return;
        };
        let root = project_root.to_string();
        tokio::spawn(async move {
            let worker_root = root.clone();
            let result = tokio::task::spawn_blocking(move || crate::embedded::context_brief(&worker_root)).await.ok().and_then(|r| r.ok());
            if let Some(text) = result {
                core.embedded_context_cache.write().await.insert(root.clone(), (text, Instant::now(), true));
            }
            core.embedded_context_pending.lock().await.remove(&root);
        });
    }

    /// 首轮只注入快速静态上下文（~0.5s），工具链/固件/构建摘要由后台预热后自动升级；
    /// 缓存 180s 过期后采用 stale-while-revalidate，不让总管/岗位派工被探测进程阻塞。
    pub async fn embedded_context_brief(&self, project_root: &str) -> Option<String> {
        const TTL: Duration = Duration::from_secs(180);
        let existing = self.embedded_context_cache.read().await.get(project_root).cloned();
        if let Some((text, at, enhanced)) = existing {
            if at.elapsed() >= TTL || !enhanced {
                self.schedule_embedded_refresh(project_root).await;
            }
            return Some(text);
        }
        let root = project_root.to_string();
        let fast = tokio::task::spawn_blocking(move || crate::embedded::context_brief_fast(&root)).await.ok().and_then(|r| r.ok());
        if let Some(text) = fast {
            self.embedded_context_cache.write().await.insert(project_root.to_string(), (text.clone(), Instant::now(), false));
            self.schedule_embedded_refresh(project_root).await;
            return Some(text);
        }
        let root = project_root.to_string();
        let full = tokio::task::spawn_blocking(move || crate::embedded::context_brief(&root)).await.ok().and_then(|r| r.ok());
        if let Some(text) = &full {
            self.embedded_context_cache.write().await.insert(project_root.to_string(), (text.clone(), Instant::now(), true));
        }
        full
    }

    /// Frozen per-session/task working memory. Writes during the session are
    /// persisted immediately but do not alter this snapshot; the next session
    /// or task dispatch captures the new version.
    pub async fn memory_brief_for_session(&self, snapshot_key: &str, project_root: &str, role_id: Option<&str>) -> String {
        let memory = self.memory.clone();
        let key = snapshot_key.to_string(); let root = project_root.to_string(); let role = role_id.map(|s| s.to_string());
        tokio::task::spawn_blocking(move || memory.frozen_brief(&key, &root, role.as_deref()).unwrap_or_default()).await.unwrap_or_default()
    }

    pub async fn embedded_project_context(&self, project_root: &str) -> Result<serde_json::Value, String> {
        let root = project_root.to_string();
        tokio::task::spawn_blocking(move || crate::embedded::run_embedded_tool("project-context", &serde_json::json!({"root": root}))).await.map_err(|e| e.to_string())?
    }

    pub async fn post_tool_panel(&self, session_id: &str, tool: &str, params: &serde_json::Value) -> Result<AgentEvent, String> {
        let session = self.get_session(session_id).await?;
        let normalized = tool.trim().to_ascii_lowercase();
        let (title, label) = match normalized.as_str() {
            "serial" => ("串口终端", "serial"),
            "rtt" => ("RTT 实时日志", "rtt"),
            "build" => ("编译控制台", "build"),
            "flash" => ("烧录面板", "flash"),
            "shell" => ("工程命令", "shell"),
            "info" => ("工程能力详情", "info"),
            "file" => ("文件预览", "file"),
            _ => return Err(format!("未知对话内工具面板：{tool}；支持 serial | rtt | build | flash | shell | info | file")),
        };
        let panel_id = self.next_id("panel");
        let payload = serde_json::json!({
            "panelId": panel_id,
            "tool": label,
            "params": params,
            "projectRoot": session.project_root,
        });
        Ok(self.emit_event(session_id, "tool.panel", Some("system"), Some(format!("已打开 {}（在对话中直接操作，无需发给模型）", title)), Some(payload)).await)
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AgentEvent> {
        self.events_tx.subscribe()
    }

    async fn persist_recent(&self) {
        let _ = write_json(&self.data_dir.join("recent.json"), &*self.recent.read().await).await;
    }

    async fn persist_tasks(&self) {
        let _ = write_json(&self.data_dir.join("tasks.json"), &*self.tasks.read().await).await;
    }

    async fn persist_sessions(&self) {
        let _ = write_json(&self.data_dir.join("sessions.json"), &*self.sessions.read().await).await;
    }

    pub async fn recent_projects(&self) -> Vec<RecentProject> {
        self.recent.read().await.clone()
    }

    pub async fn open_project(&self, path: &str) -> Result<crate::models::ProjectSnapshot, String> {
        let input = PathBuf::from(path.trim());
        if path.trim().is_empty() {
            return Err("请输入工程路径".into());
        }
        let snapshot = tokio::task::spawn_blocking(move || project::scan_project(&input))
            .await
            .map_err(|e| format!("工程扫描任务失败：{e}"))??;
        self.snapshots
            .write()
            .await
            .insert(snapshot.root.clone(), snapshot.clone());
        let entry = RecentProject {
            path: snapshot.root.clone(),
            name: snapshot.name.clone(),
            kind: snapshot.kind.clone(),
            branch: snapshot.branch.clone(),
            last_opened_at: crate::now_ms(),
        };
        {
            let mut recent = self.recent.write().await;
            recent.retain(|p| p.path != entry.path);
            recent.insert(0, entry);
            recent.truncate(12);
        }
        self.persist_recent().await;
        Ok(snapshot)
    }

    pub async fn ensure_project(&self, root: &str) -> Result<crate::models::ProjectSnapshot, String> {
        let canonical = project::canonical_root(root)?;
        let text = crate::clean_path(&canonical);
        if let Some(found) = self.snapshots.read().await.get(&text) {
            return Ok(found.clone());
        }
        self.open_project(&text).await
    }

    pub async fn create_task(
        &self,
        project_root: &str,
        title: &str,
        goal: &str,
        role: Option<&str>,
        profile: Option<&str>,
    ) -> Result<Task, String> {
        let title = title.trim();
        if title.is_empty() {
            return Err("任务标题为空".into());
        }
        let snapshot = self.ensure_project(project_root).await?;
        let now = crate::now_ms();
        let task = Task {
            id: self.next_id("task"),
            project_root: snapshot.root.clone(),
            title: title.to_string(),
            goal: if goal.trim().is_empty() { title.to_string() } else { goal.trim().to_string() },
            role: role.filter(|s| !s.trim().is_empty()).unwrap_or("待总管调度").to_string(),
            role_id: None,
            assigned_member_id: None,
            manager_worker_id: None,
            manager_session_id: None,
            dispatch_reason: None,
            budget_secs: None,
            deadline_at: None,
            worktree_path: None,
            base_sha: None,
            base_branch: None,
            frozen_commit: None,
            frozen_patch: None,
            frozen_sha: None,
            frozen_at: None,
            review_status: None,
            review_note: None,
            reviewed_at: None,
            rework_count: 0,
            last_rework_verdict_id: None,
            review_branch: None,
            review_branch_created_at: None,
            awaiting_reverify: false,
            last_auto_reverify_session_id: None,
            max_rework: 2,
            retry_exhausted: false,
            profile: profile
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&snapshot.profile)
                .to_string(),
            status: "open".into(),
            session_id: None,
            created_at: now,
            updated_at: now,
        };
        {
            let mut tasks = self.tasks.write().await;
            tasks.insert(0, task.clone());
        }
        self.persist_tasks().await;
        let manager = self.members.read().await.iter().find(|m| m.role_id.as_deref() == Some("chief_of_staff")).cloned();
        let agent_id = manager.as_ref().map(|m| m.agent_id.as_str()).unwrap_or("pending-manager");
        let mut group = self.create_session(&snapshot.root, Some(&task.id), Some(agent_id), Some(&format!("任务群聊 · {title}"))).await?;
        group.kind = Some("group".into());
        group.role_id = Some("chief_of_staff".into());
        group.role_title = Some("任务群聊".into());
        group.status = "ready".into();
        {
            let mut sessions = self.sessions.write().await;
            if let Some(s) = sessions.iter_mut().find(|s| s.id == group.id) {
                *s = group.clone();
            }
        }
        self.persist_sessions().await;
        {
            let mut tasks = self.tasks.write().await;
            if let Some(t) = tasks.iter_mut().find(|t| t.id == task.id) {
                t.status = "open".into();
                t.session_id = Some(group.id.clone());
                t.updated_at = now;
            }
        }
        self.persist_tasks().await;
        let mut result = task;
        result.status = "open".into();
        result.session_id = Some(group.id);
        Ok(result)
    }

    pub async fn list_tasks(&self, project_root: &str) -> Vec<Task> {
        self.tasks
            .read()
            .await
            .iter()
            .filter(|t| t.project_root == project_root)
            .cloned()
            .collect()
    }

    pub async fn ensure_task_worktree(&self, task_id: &str) -> Result<Task, String> {
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        if let Some(path) = task.worktree_path.as_deref() {
            if PathBuf::from(path).is_dir() {
                return Ok(task);
            }
            return Err(format!("任务登记的工作区目录已丢失：{path}"));
        }
        let data_dir = self.data_dir.clone();
        let project_root = task.project_root.clone();
        let id = task.id.clone();
        let info = tokio::task::spawn_blocking(move || crate::worktree::prepare(&data_dir, &project_root, &id)).await.map_err(|e| format!("工作区任务失败：{e}"))??;
        let updated = {
            let mut tasks = self.tasks.write().await;
            let t = tasks.iter_mut().find(|t| t.id == task_id).ok_or("任务主题不存在")?;
            t.worktree_path = Some(info.path.clone());
            t.base_sha = Some(info.base_sha.clone());
            t.base_branch = Some(info.base_branch.clone());
            t.updated_at = crate::now_ms();
            t.clone()
        };
        self.persist_tasks().await;
        self.emit_event("*", "workspace.updated", Some("system"), Some(format!("已为任务《{}》准备隔离工作区", updated.title)), Some(serde_json::json!({"taskId": updated.id, "path": info.path, "baseSha": info.base_sha, "baseBranch": info.base_branch}))).await;
        Ok(updated)
    }

    pub async fn get_task_worktree_diff(&self, task_id: &str) -> Result<crate::models::WorktreeDiff, String> {
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        let path = task.worktree_path.ok_or("这个任务还没有隔离工作区，请先准备工作区")?;
        let base_sha = task.base_sha.ok_or("任务缺少 worktree 基线提交")?;
        let base_branch = task.base_branch.unwrap_or_else(|| "HEAD".into());
        let id = task.id.clone();
        tokio::task::spawn_blocking(move || crate::worktree::collect_diff(&id, PathBuf::from(path).as_path(), &base_sha, &base_branch)).await.map_err(|e| format!("读取 diff 任务失败：{e}"))?
    }

    pub async fn discard_task_worktree(&self, task_id: &str) -> Result<Task, String> {
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        let path = task.worktree_path.clone().ok_or("这个任务没有可丢弃的隔离工作区")?;
        let project_root = task.project_root.clone();
        tokio::task::spawn_blocking(move || crate::worktree::discard(&project_root, PathBuf::from(path).as_path())).await.map_err(|e| format!("丢弃工作区任务失败：{e}"))??;
        let updated = {
            let mut tasks = self.tasks.write().await;
            let t = tasks.iter_mut().find(|t| t.id == task_id).ok_or("任务主题不存在")?;
            t.worktree_path = None;
            t.base_sha = None;
            t.base_branch = None;
            t.updated_at = crate::now_ms();
            t.clone()
        };
        self.persist_tasks().await;
        self.emit_event("*", "workspace.updated", Some("system"), Some(format!("已丢弃任务《{}》的隔离工作区；主工作区未合并任何改动", updated.title)), Some(serde_json::json!({"taskId": updated.id, "removed": true}))).await;
        Ok(updated)
    }

    pub async fn freeze_task_worktree(&self, task_id: &str) -> Result<Task, String> {
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        let path = task.worktree_path.clone().ok_or("这个任务还没有隔离工作区，无法冻结产物")?;
        let base_sha = task.base_sha.clone().ok_or("任务缺少 worktree 基线提交")?;
        let data_dir = self.data_dir.clone();
        let id = task.id.clone();
        let frozen = tokio::task::spawn_blocking(move || crate::worktree::freeze(&data_dir, &id, PathBuf::from(path).as_path(), &base_sha)).await.map_err(|e| format!("冻结工作区任务失败：{e}"))??;
        let mut updated = {
            let mut tasks = self.tasks.write().await;
            let t = tasks.iter_mut().find(|t| t.id == task_id).ok_or("任务主题不存在")?;
            t.frozen_commit = Some(frozen.commit_sha.clone());
            t.frozen_patch = Some(frozen.patch_path.clone());
            t.frozen_sha = Some(frozen.patch_sha.clone());
            t.frozen_at = Some(frozen.created_at);
            t.review_status = None;
            t.review_note = None;
            t.reviewed_at = None;
            t.review_branch = None;
            t.review_branch_created_at = None;
            t.updated_at = crate::now_ms();
            t.clone()
        };
        self.persist_tasks().await;
        self.emit_event("*", "workspace.frozen", Some("system"), Some(format!("已冻结任务《{}》产物：{} 个文件变化，补丁指纹 {}…", updated.title, frozen.changed_files.len(), frozen.patch_sha.chars().take(12).collect::<String>())), Some(serde_json::json!({"taskId": updated.id, "commitSha": frozen.commit_sha, "patchPath": frozen.patch_path, "patchSha": frozen.patch_sha, "changedFiles": frozen.changed_files}))).await;
        if updated.awaiting_reverify {
            if let (Some(manager_worker), Some(manager_session)) = (updated.manager_worker_id.clone(), updated.manager_session_id.clone()) {
                let commit = updated.frozen_commit.clone().unwrap_or_default();
                let short_commit: String = commit.chars().take(12).collect();
                let verdict_ref = updated.last_rework_verdict_id.clone().unwrap_or_else(|| "返工前 Verdict".into());
                let goal = format!("返工后自动重新验证：实现者已完成新的冻结提交 {commit}（返工第 {} 次，依据 {}）。请对当前冻结提交重新运行合适的验证适配器，保存绑定新提交的新证据，并提交新的 Verdict；旧 Verdict 不适用于新提交，不能直接复用。", updated.rework_count, verdict_ref);
                match self.manager_assign(&manager_worker, &manager_session, &serde_json::json!({
                    "roleId": "verification",
                    "write": false,
                    "title": format!("重新验证 · 返工 #{}", updated.rework_count),
                    "goal": goal,
                    "reason": "返工完成并产生新冻结提交；Core 自动触发独立重新验证",
                    "acceptance": "适配器验证在新冻结提交上执行并保存证据；提交新的结构化 Verdict；旧证据/旧 Verdict 不算新轮次"
                })).await {
                    Ok((_, session)) => {
                        {
                            let mut tasks = self.tasks.write().await;
                            if let Some(t) = tasks.iter_mut().find(|t| t.id == task_id) {
                                t.awaiting_reverify = false;
                                t.last_auto_reverify_session_id = Some(session.id.clone());
                                t.updated_at = crate::now_ms();
                                updated = t.clone();
                            }
                        }
                        self.persist_tasks().await;
                        self.emit_event(&manager_session, "team.reverify", Some("system"), Some(format!("返工产物已冻结（{}），Core 自动派发独立重新验证 → {}", short_commit, session.id)), Some(serde_json::json!({"taskId": updated.id, "sessionId": session.id, "commitSha": commit, "reworkCount": updated.rework_count}))).await;
                    }
                    Err(error) => {
                        {
                            let mut tasks = self.tasks.write().await;
                            if let Some(t) = tasks.iter_mut().find(|t| t.id == task_id) {
                                t.awaiting_reverify = false;
                                t.updated_at = crate::now_ms();
                                updated = t.clone();
                            }
                        }
                        self.persist_tasks().await;
                        let text = format!("返工产物已冻结（{}），但 Core 自动派发独立重新验证失败：{error}。请总管手动 assign verification 岗位重新验证。", short_commit);
                        self.emit_event(&manager_session, "agent.error", Some("system"), Some(text.clone()), Some(serde_json::json!({"taskId": updated.id, "commitSha": commit}))).await;
                        let _ = crate::gateway::enqueue_message(self, &manager_worker, &manager_session, &text);
                    }
                }
            }
        }
        Ok(updated)
    }

    pub async fn run_verification(&self, worker_id: &str, session_id: &str, adapter_id: &str) -> Result<crate::models::VerificationEvidence, String> {
        let member = self.members.read().await.iter().find(|m| m.agent_id == format!("remote:{worker_id}")).cloned().ok_or("没有对应的团队成员")?;
        if member.role_id.as_deref() != Some("verification") {
            return Err("只有用户任命的独立验证工程师可以运行验证适配器并写入证据".into());
        }
        let session = self.get_session(session_id).await?;
        if session.kind.as_deref() != Some("specialist") || session.member_id.as_deref() != Some(member.id.as_str()) {
            return Err("verify 必须使用你自己的独立验证专属会话 ID".into());
        }
        let task_id = session.task_id.clone().ok_or("验证会话未关联任务主题")?;
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        let path = task.worktree_path.clone().ok_or("任务没有隔离工作区，无法读取冻结产物")?;
        let frozen_commit = task.frozen_commit.clone().ok_or("产物尚未冻结：请让实现者在隔离 worktree 完成任务并 done succeeded，再运行验证")?;
        let head_path = PathBuf::from(&path);
        let head = tokio::task::spawn_blocking(move || crate::worktree::current_head(&head_path)).await.map_err(|e| format!("读取冻结工作区 HEAD 失败：{e}"))??;
        if head != frozen_commit {
            return Err("冻结提交与工作区当前 HEAD 不一致：实现者之后又改动了工作区。请重新冻结产物后再验证，避免验证对象漂移".into());
        }
        let evidence_id = self.next_id("evidence");
        let data_dir = self.data_dir.clone();
        let cwd = PathBuf::from(&path);
        let adapter = adapter_id.to_string();
        let session_id_owned = session_id.to_string();
        let member_id = member.id.clone();
        let base_sha = task.base_sha.clone().unwrap_or_default();
        let frozen_commit_for_run = frozen_commit.clone();
        let evidence_id_for_run = evidence_id.clone();
        let evidence = tokio::task::spawn_blocking(move || crate::verify::run(&adapter, &task_id, &session_id_owned, &member_id, &cwd, &frozen_commit_for_run, &base_sha, &data_dir, &evidence_id_for_run)).await.map_err(|e| format!("验证任务线程失败：{e}"))??;
        let summary = format!("[独立验证] {} · {} · exit={} · {}ms · 证据 {}", evidence.adapter_title, evidence.verdict.to_uppercase(), evidence.exit_code.map(|c| c.to_string()).unwrap_or_else(|| "timeout".into()), evidence.duration_ms, evidence.evidence_path);
        self.emit_event(session_id, "verification.result", Some("assistant"), Some(summary.clone()), Some(serde_json::to_value(&evidence).map_err(|e| e.to_string())?)).await;
        if let Some(group) = self.group_session_for_task(&task.id).await {
            let _ = self.post_group_progress(worker_id, &group.id, &summary, "result").await;
        }
        let _ = crate::gateway::enqueue_message(self, worker_id, session_id, &format!("【KittyBro 验证结果】{}。请核对该证据并给总管/用户提交独立 Verdict；PASS 只说明该适配器通过，不代表其他验收项或硬件已通过。", summary));
        if let (Some(manager_worker), Some(manager_session)) = (task.manager_worker_id.as_deref(), task.manager_session_id.as_deref()) {
            let _ = crate::gateway::enqueue_message(self, manager_worker, manager_session, &format!("【KittyBro 独立验证证据】主题《{}》的验证工程师运行了 {}：{}（commit {}）。证据文件：{}。请让验证工程师给出 Verdict，并注意 PASS 仅覆盖该适配器检查范围。", task.title, evidence.adapter_title, evidence.verdict, evidence.commit_sha, evidence.evidence_path));
        }
        Ok(evidence)
    }

    pub async fn list_verdicts(&self, task_id: &str) -> Vec<VerifierVerdict> {
        self.verdicts.read().await.iter().filter(|v| v.task_id == task_id).cloned().collect()
    }

    pub async fn list_verification_evidence(&self, task_id: &str) -> Vec<VerificationEvidenceSummary> {
        let dir = self.data_dir.join("evidence").join(task_id);
        let Ok(mut entries) = tokio::fs::read_dir(&dir).await else { return Vec::new(); };
        let mut out = Vec::new();
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("evidence-") || !name.ends_with(".json") { continue; }
            let Ok(text) = tokio::fs::read_to_string(entry.path()).await else { continue; };
            let Ok(evidence) = serde_json::from_str::<VerificationEvidence>(&text) else { continue; };
            let session_title = self.sessions.read().await.iter().find(|s| s.id == evidence.session_id).map(|s| s.title.clone());
            let member_name = self.members.read().await.iter().find(|m| m.id == evidence.member_id).map(|m| m.display_name.clone());
            out.push(VerificationEvidenceSummary {
                id: evidence.id, task_id: evidence.task_id, session_id: evidence.session_id, session_title, member_id: evidence.member_id, member_name,
                adapter_id: evidence.adapter_id, adapter_title: evidence.adapter_title, commit_sha: evidence.commit_sha, verdict: evidence.verdict,
                exit_code: evidence.exit_code, timed_out: evidence.timed_out, duration_ms: evidence.duration_ms, evidence_path: evidence.evidence_path, created_at: evidence.created_at,
            });
        }
        out.sort_by_key(|e| std::cmp::Reverse(e.created_at));
        out
    }

    pub async fn export_evidence_bundle(&self, task_id: &str) -> Result<crate::models::EvidenceExport, String> {
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        let source = self.data_dir.join("evidence").join(task_id);
        let mut entries = tokio::fs::read_dir(&source).await.map_err(|_| "该任务还没有可导出的证据/补丁文件".to_string())?;
        let exported_at = crate::now_ms();
        let bundle = self.data_dir.join("exports").join(format!("{}-{}", task_id, exported_at));
        tokio::fs::create_dir_all(&bundle).await.map_err(|e| format!("创建导出目录失败：{e}"))?;
        let mut files = Vec::new();
        while let Ok(Some(entry)) = entries.next_entry().await {
            if !entry.file_type().await.map(|t| t.is_file()).unwrap_or(false) { continue; }
            let name = entry.file_name().to_string_lossy().to_string();
            tokio::fs::copy(entry.path(), bundle.join(&name)).await.map_err(|e| format!("复制 {name} 失败：{e}"))?;
            files.push(name);
        }
        if files.is_empty() { return Err("该任务还没有可导出的证据/补丁文件".into()); }
        files.sort();
        let verdicts: Vec<VerifierVerdict> = self.verdicts.read().await.iter().filter(|v| v.task_id == task_id).cloned().collect();
        tokio::fs::write(bundle.join("verdicts.json"), serde_json::to_vec_pretty(&verdicts).map_err(|e| e.to_string())?).await.map_err(|e| format!("写入 verdicts.json 失败：{e}"))?;
        tokio::fs::write(bundle.join("task.json"), serde_json::to_vec_pretty(&task).map_err(|e| e.to_string())?).await.map_err(|e| format!("写入 task.json 失败：{e}"))?;
        files.push("verdicts.json".into());
        files.push("task.json".into());
        let manifest = serde_json::json!({
            "bundleVersion": 1,
            "taskId": task.id,
            "taskTitle": task.title,
            "exportedAt": exported_at,
            "frozenCommit": task.frozen_commit,
            "frozenSha": task.frozen_sha,
            "reviewStatus": task.review_status,
            "reviewBranch": task.review_branch,
            "files": files,
        });
        tokio::fs::write(bundle.join("manifest.json"), serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?).await.map_err(|e| format!("写入 manifest.json 失败：{e}"))?;
        files.push("manifest.json".into());
        Ok(crate::models::EvidenceExport { task_id: task.id, path: crate::clean_path(&bundle), files, exported_at })
    }

    pub async fn submit_verdict(&self, worker_id: &str, session_id: &str, data: &serde_json::Value) -> Result<VerifierVerdict, String> {
        let member = self.members.read().await.iter().find(|m| m.agent_id == format!("remote:{worker_id}")).cloned().ok_or("没有对应的团队成员")?;
        if member.role_id.as_deref() != Some("verification") {
            return Err("只有用户任命的独立验证工程师可以提交 Verdict".into());
        }
        let session = self.get_session(session_id).await?;
        if session.kind.as_deref() != Some("specialist") || session.member_id.as_deref() != Some(member.id.as_str()) {
            return Err("Verdict 必须使用你自己的独立验证专属会话 ID 提交".into());
        }
        let task_id = session.task_id.clone().ok_or("验证会话未关联任务主题")?;
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        let frozen_commit = task.frozen_commit.clone().ok_or("产物尚未冻结，不能提交 Verdict")?;
        let outcome = data.get("outcome").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
        if !["pass", "fail", "inconclusive"].contains(&outcome.as_str()) {
            return Err("Verdict outcome 仅支持 pass | fail | inconclusive".into());
        }
        let summary = data.get("summary").and_then(|v| v.as_str()).unwrap_or("").trim();
        if summary.is_empty() {
            return Err("Verdict 需要非空 summary".into());
        }
        let evidence_ids: Vec<String> = data.get("evidenceIds").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
        let unresolved: Vec<String> = data.get("unresolved").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
        if outcome == "pass" && evidence_ids.is_empty() {
            return Err("PASS Verdict 必须引用至少一条验证证据 ID".into());
        }
        if outcome == "pass" && !unresolved.is_empty() {
            return Err("仍有未解决项时不能给出 PASS；请给出 fail/inconclusive 或先解决并重新验证".into());
        }
        let mut evidence_paths = Vec::new();
        for evidence_id in &evidence_ids {
            if !evidence_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                return Err(format!("非法证据 ID：{evidence_id}"));
            }
            let path = self.data_dir.join("evidence").join(&task_id).join(format!("{evidence_id}.json"));
            let text = tokio::fs::read_to_string(&path).await.map_err(|_| format!("证据不存在：{evidence_id}"))?;
            let evidence: VerificationEvidence = serde_json::from_str(&text).map_err(|e| format!("证据文件损坏：{evidence_id}: {e}"))?;
            if evidence.task_id != task_id || evidence.commit_sha != frozen_commit {
                return Err(format!("证据 {evidence_id} 不属于当前任务/当前冻结提交；请重新运行验证"));
            }
            if outcome == "pass" && (evidence.verdict != "pass" || evidence.exit_code != Some(0) || evidence.timed_out) {
                return Err(format!("PASS Verdict 引用了未通过或超时的证据 {evidence_id}"));
            }
            evidence_paths.push(evidence.evidence_path);
        }
        if outcome == "pass" && evidence_ids.is_empty() { return Err("PASS Verdict 缺少证据".into()); }
        let verdict = VerifierVerdict {
            id: self.next_id("verdict"),
            task_id: task.id.clone(),
            verifier_worker_id: worker_id.to_string(),
            verifier_member_id: member.id.clone(),
            verifier_name: member.display_name.clone(),
            session_id: session_id.to_string(),
            commit_sha: frozen_commit.clone(),
            outcome: outcome.clone(),
            summary: summary.to_string(),
            evidence_ids: evidence_ids.clone(),
            evidence_paths,
            unresolved,
            created_at: crate::now_ms(),
        };
        self.verdicts.write().await.insert(0, verdict.clone());
        self.persist_verdicts().await;
        let text = format!("[独立 Verdict · {}] {}：{}（证据 {} 条，commit {}）", outcome.to_uppercase(), member.display_name, summary, evidence_ids.len(), &frozen_commit[..frozen_commit.len().min(12)]);
        self.emit_event(session_id, "verification.verdict", Some("assistant"), Some(text.clone()), Some(serde_json::to_value(&verdict).map_err(|e| e.to_string())?)).await;
        if let Some(group) = self.group_session_for_task(&task.id).await {
            let _ = self.post_group_progress(worker_id, &group.id, &text, "result").await;
        }
        if let (Some(manager_worker), Some(manager_session)) = (task.manager_worker_id.as_deref(), task.manager_session_id.as_deref()) {
            let _ = crate::gateway::enqueue_message(self, manager_worker, manager_session, &format!("【KittyBro 独立 Verdict】主题《{}》由 {} 提交 {}：{}。证据 {}；当前仍需用户人审接受/退回，Core 不会自动合并主分支。", task.title, member.display_name, outcome, summary, evidence_ids.join(", ")));
        }
        Ok(verdict)
    }

    pub async fn review_task(&self, task_id: &str, decision: &str, note: &str) -> Result<Task, String> {
        if !["accepted", "rejected"].contains(&decision) {
            return Err("人审结论仅支持 accepted | rejected".into());
        }
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        let frozen_commit = task.frozen_commit.clone().ok_or("任务没有冻结产物，不能进行人审")?;
        if decision == "accepted" {
            let active_rework = self.sessions.read().await.iter().any(|s| s.task_id.as_deref() == Some(task_id) && s.kind.as_deref() == Some("specialist") && s.write_enabled && s.status == "running");
            if active_rework {
                return Err("实现者正在返工中；等返工完成产生新冻结提交并重新独立验证后再人审".into());
            }
            let has_pass = self.verdicts.read().await.iter().any(|v| v.task_id == task_id && v.commit_sha == frozen_commit && v.outcome == "pass");
            if !has_pass {
                return Err("接受产物前需要独立验证工程师对当前冻结提交给出 PASS Verdict".into());
            }
            if let Some(path) = task.worktree_path.clone() {
                let expected = frozen_commit.clone();
                let head = tokio::task::spawn_blocking(move || crate::worktree::current_head(PathBuf::from(path).as_path())).await.map_err(|e| format!("读取工作区 HEAD 失败：{e}"))??;
                if head != expected {
                    return Err("工作区在冻结后发生了变化；请重新冻结并重新验证后再人审".into());
                }
            }
        }
        let updated = {
            let mut tasks = self.tasks.write().await;
            let t = tasks.iter_mut().find(|t| t.id == task_id).ok_or("任务主题不存在")?;
            t.review_status = Some(decision.to_string());
            t.review_note = if note.trim().is_empty() { None } else { Some(note.trim().to_string()) };
            t.reviewed_at = Some(crate::now_ms());
            t.updated_at = crate::now_ms();
            t.clone()
        };
        self.persist_tasks().await;
        if decision == "accepted" {
            let pass = self.verdicts.read().await.iter().find(|v| v.task_id == task_id && Some(&v.commit_sha) == task.frozen_commit.as_ref() && v.outcome == "pass").cloned();
            let evidence_ids = pass.as_ref().map(|v| v.evidence_ids.clone()).unwrap_or_default();
            let summary = pass.as_ref().map(|v| format!("{}：{}", v.outcome.to_uppercase(), v.summary));
            let memory = self.memory.clone(); let accepted_task = updated.clone();
            let _ = tokio::task::spawn_blocking(move || { let _ = memory.auto_draft_task(&accepted_task, summary.as_deref(), &evidence_ids); }).await;
        }
        self.emit_event("*", "task.review.updated", Some("system"), Some(format!("用户人审结论：{} · 任务《{}》{}", decision, updated.title, if decision == "accepted" { "（仅记录接受冻结产物，不自动合并主分支）" } else { "（退回修改，未合并）" })), Some(serde_json::to_value(&updated).map_err(|e| e.to_string())?)).await;
        Ok(updated)
    }

    pub async fn publish_accepted_branch(&self, task_id: &str, branch_name: &str) -> Result<Task, String> {
        let branch = branch_name.trim();
        if !branch.starts_with("kittybro/") {
            return Err("审阅分支名必须以 kittybro/ 开头，避免覆盖主分支或用户分支".into());
        }
        if branch.len() > 160 || branch.contains("..") || branch.ends_with('/') || branch.ends_with('.') || branch.contains("@{") {
            return Err("审阅分支名不合法；请使用 kittybro/ 后跟简短英文、数字、- 或 _".into());
        }
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        if task.review_status.as_deref() != Some("accepted") {
            return Err("只有用户人审接受的冻结产物才能发布审阅分支；请先完成独立 PASS Verdict 与人审接受".into());
        }
        let frozen_commit = task.frozen_commit.clone().ok_or("任务没有冻结产物")?;
        let has_pass = self.verdicts.read().await.iter().any(|v| v.task_id == task_id && v.commit_sha == frozen_commit && v.outcome == "pass");
        if !has_pass {
            return Err("当前冻结提交缺少有效 PASS Verdict，不能发布审阅分支".into());
        }
        let project_root = task.project_root.clone();
        let branch_owned = branch.to_string();
        let commit_for_git = frozen_commit.clone();
        tokio::task::spawn_blocking(move || crate::worktree::publish_branch(&project_root, &branch_owned, &commit_for_git)).await.map_err(|e| format!("发布分支任务失败：{e}"))??;
        let updated = {
            let mut tasks = self.tasks.write().await;
            let t = tasks.iter_mut().find(|t| t.id == task_id).ok_or("任务主题不存在")?;
            t.review_branch = Some(branch.to_string());
            t.review_branch_created_at = Some(crate::now_ms());
            t.updated_at = crate::now_ms();
            t.clone()
        };
        self.persist_tasks().await;
        self.emit_event("*", "task.branch.published", Some("system"), Some(format!("已发布本地审阅分支 {} → 冻结提交 {}…（不切换工作区、不合并、不推送）", branch, &frozen_commit[..frozen_commit.len().min(12)])), Some(serde_json::json!({"taskId": updated.id, "branch": branch, "commitSha": frozen_commit, "projectRoot": updated.project_root}))).await;
        Ok(updated)
    }

    pub async fn request_rework(&self, manager_worker_id: &str, group_session_id: &str, data: &serde_json::Value) -> Result<(Task, Session, VerifierVerdict), String> {
        if !self.has_role(manager_worker_id, "chief_of_staff").await {
            return Err("只有用户任命的 Chief of Staff 总管可以发起返工".into());
        }
        let group = self.get_session(group_session_id).await?;
        if group.kind.as_deref() != Some("group") {
            return Err("rework 必须使用任务群聊会话（--session GROUP_SESSION_ID）".into());
        }
        let task_id = group.task_id.clone().ok_or("任务群聊未关联任务主题")?;
        let verdict_id = data.get("verdictId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let notes = data.get("notes").and_then(|v| v.as_str()).unwrap_or("").trim();
        if verdict_id.is_empty() || notes.is_empty() {
            return Err("rework 需要 verdictId 与非空 notes（返工说明/重点关注项）".into());
        }
        let task = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned().ok_or("任务主题不存在")?;
        if task.review_status.as_deref() == Some("accepted") {
            return Err("该任务已被用户人审接受，不自动回派返工；如需继续修改请新建任务主题".into());
        }
        if task.rework_count >= task.max_rework {
            let updated = {
                let mut tasks = self.tasks.write().await;
                if let Some(t) = tasks.iter_mut().find(|t| t.id == task_id) {
                    t.retry_exhausted = true;
                    t.updated_at = crate::now_ms();
                    t.clone()
                } else { task.clone() }
            };
            self.persist_tasks().await;
            self.emit_event(group_session_id, "team.escalation", Some("system"), Some(format!("返工预算已耗尽（{}/{}），升级给用户决定：请决定新建任务、调整范围或接受现状；Core 不再自动回派返工。", updated.rework_count, updated.max_rework)), Some(serde_json::json!({"taskId": task_id, "reworkCount": updated.rework_count, "maxRework": updated.max_rework, "verdictId": verdict_id}))).await;
            if let (Some(worker), Some(manager_session)) = (updated.manager_worker_id.as_deref(), updated.manager_session_id.as_deref()) {
                let _ = crate::gateway::enqueue_message(self, worker, manager_session, &format!("【KittyBro 返工预算耗尽】主题《{}》已达返工上限 {}/{}，Core 已升级给用户，不再自动或手动回派。请向用户说明未解决问题与证据，等待用户决定新建任务、调整范围或接受现状。", updated.title, updated.rework_count, updated.max_rework));
            }
            return Err(format!("已达返工预算上限（{}/{}），已升级给用户；不再自动或手动回派返工", updated.rework_count, updated.max_rework));
        }
        let active_write = self.sessions.read().await.iter().any(|s| s.task_id.as_deref() == Some(task_id.as_str()) && s.kind.as_deref() == Some("specialist") && s.write_enabled && s.status == "running");
        if active_write {
            return Err("已有实现者写会话正在运行；等待它完成并冻结后再评估是否返工，避免重复派工".into());
        }
        let frozen_commit = task.frozen_commit.clone().ok_or("任务没有冻结产物，无法按 Verdict 发起返工")?;
        let verdict = self.verdicts.read().await.iter().find(|v| v.id == verdict_id && v.task_id == task_id && v.commit_sha == frozen_commit).cloned()
            .ok_or("Verdict 不存在、不属于该任务或不对应当前冻结提交")?;
        if !matches!(verdict.outcome.as_str(), "fail" | "inconclusive") {
            return Err("只有 fail / inconclusive 的 Verdict 可以发起返工；PASS 不应回派返工".into());
        }
        let write_session = {
            let sessions = self.sessions.read().await;
            let mut found: Vec<_> = sessions.iter().filter(|s| s.task_id.as_deref() == Some(task_id.as_str()) && s.kind.as_deref() == Some("specialist") && s.write_enabled).cloned().collect();
            found.sort_by_key(|s| std::cmp::Reverse(s.created_at));
            found.into_iter().next().ok_or("这个任务没有可回派的写任务实现会话")?
        };
        let role_id = write_session.role_id.clone().ok_or("原写任务会话缺少岗位信息")?;
        let member_id = write_session.member_id.clone().ok_or("原写任务会话缺少实现成员信息")?;
        let title = data.get("title").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("返工 · {}", verdict.summary.chars().take(28).collect::<String>()));
        let goal = format!(
            "独立验证 Verdict {} 为 {}。\n验证摘要：{}\n未解决项：{}\n验证证据 ID：{}\n总管返工重点：{}\n请在原有隔离 worktree（基于当前冻结提交）中修正与上述问题相关的内容，保持范围最小；完成后运行相关检查并用 reply 列出改动/结果/残余风险，再 done 报告。禁止改主工程、禁止合并主分支、禁止烧录或控制设备。",
            verdict.id,
            verdict.outcome,
            verdict.summary,
            if verdict.unresolved.is_empty() { "（未逐项列出，请参考摘要与证据）".to_string() } else { verdict.unresolved.join("；") },
            if verdict.evidence_ids.is_empty() { "（无）".to_string() } else { verdict.evidence_ids.join("、") },
            notes
        );
        let (_, session) = self.manager_assign(manager_worker_id, group_session_id, &serde_json::json!({
            "roleId": role_id,
            "memberId": member_id,
            "write": true,
            "title": title,
            "goal": goal,
            "reason": format!("独立验证 Verdict {} 为 {}，回派原实现岗位修正后重新冻结并重新验证。", verdict.id, verdict.outcome),
            "acceptance": "修正 Verdict 中未解决项；重新完成写任务冻结；由独立验证工程师重新运行验证并提交新 Verdict"
        })).await?;
        let updated = {
            let mut tasks = self.tasks.write().await;
            let t = tasks.iter_mut().find(|t| t.id == task_id).ok_or("任务主题不存在")?;
            t.rework_count = t.rework_count.saturating_add(1);
            t.last_rework_verdict_id = Some(verdict.id.clone());
            t.awaiting_reverify = true;
            t.retry_exhausted = false;
            t.review_status = None;
            t.review_note = None;
            t.reviewed_at = None;
            t.updated_at = crate::now_ms();
            t.clone()
        };
        self.persist_tasks().await;
        let member_name = self.members.read().await.iter().find(|m| m.id == member_id).map(|m| m.display_name.clone()).unwrap_or(member_id);
        self.emit_event(group_session_id, "team.rework", Some("system"), Some(format!("独立验证未通过 → 返工 #{}：{} → {}", updated.rework_count, verdict.outcome, member_name)), Some(serde_json::json!({"taskId": task_id, "verdictId": verdict.id, "sessionId": session.id, "reworkCount": updated.rework_count}))).await;
        Ok((updated, session, verdict))
    }

    pub async fn auto_rework_after_verdict(&self, verdict_id: &str) -> Result<Option<Session>, String> {
        let verdict = self.verdicts.read().await.iter().find(|v| v.id == verdict_id).cloned().ok_or("Verdict 不存在")?;
        if !matches!(verdict.outcome.as_str(), "fail" | "inconclusive") {
            return Ok(None);
        }
        let task = self.tasks.read().await.iter().find(|t| t.id == verdict.task_id).cloned().ok_or("任务主题不存在")?;
        if task.review_status.as_deref() == Some("accepted") {
            return Ok(None);
        }
        let manager_worker = task.manager_worker_id.clone().ok_or("任务没有总管，无法自动回派返工")?;
        let group = self.group_session_for_task(&task.id).await.ok_or("任务没有群聊会话，无法自动回派返工")?;
        let notes = format!("Core 根据独立验证 {} 自动回派返工：请修复未解决项与摘要中的问题，保持最小改动，完成后重新冻结并接受自动重新验证。", verdict.id);
        let title = format!("自动返工 · {}", verdict.summary.chars().take(28).collect::<String>());
        let (_, session, _) = self.request_rework(&manager_worker, &group.id, &serde_json::json!({
            "verdictId": verdict.id,
            "notes": notes,
            "title": title
        })).await?;
        self.emit_event(&group.id, "team.rework.auto", Some("system"), Some(format!("独立验证 {} 为 {}，Core 自动回派返工 → {}", verdict.id, verdict.outcome, session.id)), Some(serde_json::json!({"taskId": verdict.task_id, "verdictId": verdict.id, "sessionId": session.id, "reworkCount": task.rework_count + 1}))).await;
        Ok(Some(session))
    }

    pub async fn group_session_for_task(&self, task_id: &str) -> Option<Session> {
        self.sessions.read().await.iter().find(|s| s.task_id.as_deref() == Some(task_id) && s.kind.as_deref() == Some("group")).cloned()
    }

    pub async fn ensure_group_sessions(&self) {
        let tasks = self.tasks.read().await.clone();
        let manager = self.members.read().await.iter().find(|m| m.role_id.as_deref() == Some("chief_of_staff")).cloned();
        let agent_id = manager.as_ref().map(|m| m.agent_id.clone()).unwrap_or_else(|| "pending-manager".into());
        for task in tasks {
            if self.group_session_for_task(&task.id).await.is_some() {
                continue;
            }
            let title = format!("任务群聊 · {}", task.title);
            if let Ok(mut group) = self.create_session(&task.project_root, Some(&task.id), Some(&agent_id), Some(&title)).await {
                group.kind = Some("group".into());
                group.role_id = Some("chief_of_staff".into());
                group.role_title = Some("任务群聊".into());
                group.status = "ready".into();
                {
                    let mut sessions = self.sessions.write().await;
                    if let Some(s) = sessions.iter_mut().find(|s| s.id == group.id) {
                        *s = group.clone();
                    }
                }
                self.persist_sessions().await;
                let mut tasks = self.tasks.write().await;
                if let Some(t) = tasks.iter_mut().find(|t| t.id == task.id) {
                    t.status = task.status.clone();
                    t.session_id = Some(group.id);
                }
                drop(tasks);
                self.persist_tasks().await;
            }
        }
    }

    pub async fn post_group_progress(&self, worker_id: &str, group_session_id: &str, text: &str, progress_kind: &str) -> Result<Session, String> {
        let text = text.trim();
        if text.is_empty() {
            return Err("进度内容不能为空".into());
        }
        let group = self.get_session(group_session_id).await?;
        if group.kind.as_deref() != Some("group") {
            return Err("progress 只能写入任务群聊会话；员工内部记录请使用 reply --session <专属会话>".into());
        }
        let task_id = group.task_id.clone().ok_or("任务群聊未关联任务主题")?;
        let member = self.members.read().await.iter().find(|m| m.agent_id == format!("remote:{worker_id}")).cloned().ok_or("没有对应的团队成员")?;
        let specialist_session = self.sessions.read().await.iter().find(|s| s.task_id.as_deref() == Some(task_id.as_str()) && s.kind.as_deref() == Some("specialist") && s.member_id.as_deref() == Some(member.id.as_str())).cloned()
            .ok_or("只有被总管派到这个任务主题的专业成员才能向该群聊汇报进度")?;
        let kind = match progress_kind { "blocker" => "blocker", "question" => "question", "result" | "done" => "result", _ => "progress" };
        let now = crate::now_ms();
        let question_id = if matches!(kind, "question" | "blocker") {
            let question = TeamQuestion {
                id: self.next_id("question"),
                task_id: task_id.clone(),
                group_session_id: group_session_id.to_string(),
                specialist_session_id: specialist_session.id.clone(),
                worker_id: worker_id.to_string(),
                member_id: member.id.clone(),
                member_name: member.display_name.clone(),
                role_title: member.role_title.clone(),
                kind: kind.to_string(),
                text: text.to_string(),
                status: "open".into(),
                user_prompt: None,
                answer: None,
                created_at: now,
                updated_at: now,
                answered_at: None,
            };
            self.questions.write().await.insert(0, question.clone());
            self.persist_questions().await;
            Some(question.id)
        } else { None };
        self.emit_event(
            group_session_id,
            "group.progress",
            Some("assistant"),
            Some(format!("[{}] {}", match kind { "blocker" => "阻塞", "question" => "提问", "result" => "结果", _ => "进度" }, text)),
            Some(serde_json::json!({"workerId": worker_id, "memberId": member.id, "memberName": member.display_name, "roleTitle": member.role_title, "progressKind": kind, "questionId": question_id})),
        ).await;
        if matches!(kind, "question" | "blocker") {
            if let Some(task) = self.tasks.read().await.iter().find(|t| t.id == task_id).cloned() {
                if let (Some(manager_worker), Some(manager_session)) = (task.manager_worker_id.as_deref(), task.manager_session_id.as_deref()) {
                    let note = format!(
                        "【KittyBro 员工{} · 问题 {}】{}（{}）在任务主题《{}》中需要总管处理：\n{}\n处理方式：①能从项目证据/既有授权回答时，用 `kittybro-agent answer --session {} --question {} --text \"...\"` 直接答复员工（Core 会送入员工专属会话 inbox，并在群聊显示）；②需要用户决定时，用 `kittybro-agent escalate --session {} --question {} --text \"向用户说明…\"` 升级，等用户在本群聊答复后再用 answer。不得自行猜测高影响未知项。",
                        if kind == "question" { "提问" } else { "阻塞" },
                        member.display_name,
                        member.role_title.as_deref().unwrap_or("专业岗位"),
                        task.title,
                        text,
                        question_id.as_deref().unwrap_or(""),
                        manager_session,
                        question_id.as_deref().unwrap_or(""),
                        manager_session,
                        question_id.as_deref().unwrap_or("")
                    );
                    let _ = crate::gateway::enqueue_message(self, manager_worker, manager_session, &note);
                }
            }
        }
        Ok(group)
    }

    pub async fn create_session(
        &self,
        project_root: &str,
        task_id: Option<&str>,
        agent_id: Option<&str>,
        title: Option<&str>,
    ) -> Result<Session, String> {
        let snapshot = self.ensure_project(project_root).await?;
        if let Some(id) = task_id {
            let exists = self.tasks.read().await.iter().any(|t| &t.id == id && t.project_root == snapshot.root);
            if !exists {
                return Err("关联的 KittyBro 任务不存在".into());
            }
        }
        let now = crate::now_ms();
        let session = Session {
            id: self.next_id("session"),
            project_root: snapshot.root.clone(),
            task_id: task_id.map(ToOwned::to_owned),
            title: title
                .filter(|s| !s.trim().is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("{} · 新会话", snapshot.name)),
            agent_id: agent_id.unwrap_or("demo").to_string(),
            member_id: None,
            kind: None,
            goal: None,
            role_id: None,
            role_title: None,
            budget_secs: None,
            deadline_at: None,
            write_enabled: false,
            workspace_path: None,
            status: "ready".into(),
            created_at: now,
            updated_at: now,
        };
        let mut session = session;
        if let Some(member) = self.members.read().await.iter().find(|m| m.agent_id == session.agent_id) {
            session.member_id = Some(member.id.clone());
            session.role_id = member.role_id.clone();
            session.role_title = member.role_title.clone();
            if member.role_id.as_deref() == Some("chief_of_staff") {
                session.kind = Some("manager".into());
            }
        }
        {
            let mut sessions = self.sessions.write().await;
            sessions.insert(0, session.clone());
        }
        if let Some(task_id) = task_id {
            if let Some(task) = self.tasks.write().await.iter_mut().find(|t| t.id == task_id) {
                task.session_id = Some(session.id.clone());
                task.status = "in_progress".into();
                task.updated_at = now;
            }
            self.persist_tasks().await;
        }
        self.persist_sessions().await;
        Ok(session)
    }

    pub async fn list_sessions(&self, project_root: &str) -> Vec<Session> {
        self.sessions
            .read()
            .await
            .iter()
            .filter(|s| s.project_root == project_root)
            .cloned()
            .collect()
    }

    pub async fn get_session(&self, session_id: &str) -> Result<Session, String> {
        self.sessions
            .read()
            .await
            .iter()
            .find(|s| s.id == session_id)
            .cloned()
            .ok_or_else(|| "会话不存在".into())
    }

    pub async fn update_session(&self, session_id: &str, status: &str) -> Result<(), String> {
        {
            let mut sessions = self.sessions.write().await;
            let session = sessions.iter_mut().find(|s| s.id == session_id).ok_or("会话不存在")?;
            session.status = status.to_string();
            session.updated_at = crate::now_ms();
        }
        self.persist_sessions().await;
        Ok(())
    }

    pub async fn emit_event(
        &self,
        session_id: &str,
        kind: &str,
        role: Option<&str>,
        text: Option<String>,
        data: Option<serde_json::Value>,
    ) -> AgentEvent {
        let event = AgentEvent {
            seq: self.seq.fetch_add(1, Ordering::SeqCst),
            session_id: session_id.to_string(),
            ts_ms: crate::now_ms(),
            kind: kind.to_string(),
            role: role.map(ToOwned::to_owned),
            text,
            data,
        };
        let writer = {
            let mut logs = self.logs.write().await;
            if let Some(existing) = logs.get(session_id) {
                existing.clone()
            } else {
                let path = self.data_dir.join("logs").join(format!("{session_id}.jsonl"));
                match OpenOptions::new().create(true).append(true).open(path).await {
                    Ok(file) => {
                        let arc = Arc::new(Mutex::new(file));
                        logs.insert(session_id.to_string(), arc.clone());
                        arc
                    }
                    Err(_) => {
                        let _ = self.events_tx.send(event.clone());
                        return event;
                    }
                }
            }
        };
        if let Ok(mut json) = serde_json::to_string(&event) {
            json.push('\n');
            let mut file = writer.lock().await;
            let _ = file.write_all(json.as_bytes()).await;
        }
        let _ = self.events_tx.send(event.clone());
        event
    }

    pub async fn read_events(&self, session_id: &str, after_seq: Option<u64>) -> Vec<AgentEvent> {
        let path = self.data_dir.join("logs").join(format!("{session_id}.jsonl"));
        let Ok(text) = tokio::fs::read_to_string(path).await else {
            return Vec::new();
        };
        let after = after_seq.unwrap_or(0);
        let mut events: Vec<AgentEvent> = text
            .lines()
            .filter_map(|line| serde_json::from_str::<AgentEvent>(line).ok())
            .filter(|e| e.seq > after)
            .collect();
        if events.len() > 4000 {
            events = events.split_off(events.len() - 4000);
        }
        events
    }

    pub async fn register_worker(&self, session_id: &str, cancel: watch::Sender<bool>) {
        self.active.lock().await.insert(session_id.to_string(), cancel);
    }

    pub async fn unregister_worker(&self, session_id: &str) {
        self.active.lock().await.remove(session_id);
    }

    pub async fn cancel_worker(&self, session_id: &str) -> bool {
        let sender = self.active.lock().await.get(session_id).cloned();
        if let Some(sender) = sender {
            let _ = sender.send(true);
            true
        } else {
            false
        }
    }

    pub async fn set_remote_workers(&self, workers: Vec<RemoteWorker>) {
        *self.remote_workers.write().await = workers;
    }

    pub async fn remote_workers(&self) -> Vec<RemoteWorker> {
        self.remote_workers.read().await.clone()
    }

    async fn persist_members(&self) {
        let _ = write_json(&self.data_dir.join("team-members.json"), &*self.members.read().await).await;
    }

    async fn persist_roles(&self) {
        let _ = write_json(&self.data_dir.join("team-roles.json"), &*self.roles.read().await).await;
    }

    pub async fn ensure_tool_members(&self, profiles: &[crate::models::AgentProfile]) {
        let mut changed = false;
        {
            let mut members = self.members.write().await;
            for (index, profile) in profiles.iter().filter(|p| p.available && !p.id.starts_with("remote:")).enumerate() {
                if members.iter().any(|m| m.agent_id == profile.id) {
                    continue;
                }
                let now = crate::now_ms();
                let (name, emoji, tool, accent) = match profile.id.as_str() {
                    "demo" => ("KittyProbe", "🐱", "kittyprobe", "#59e3ba"),
                    "claude-readonly" => ("Claude 工程师", "🧑‍💻", "claude-code", "#e8a476"),
                    _ => (profile.name.as_str(), "🤖", profile.id.as_str(), ["#7aa7ff", "#d5b3ff", "#f2c879"][index % 3]),
                };
                members.push(TeamMember {
                    id: format!("member-{}", profile.id.replace([':', '.'], "-")),
                    display_name: name.to_string(),
                    avatar_emoji: Some(emoji.into()),
                    avatar_data_url: None,
                    accent: accent.into(),
                    agent_id: profile.id.clone(),
                    tool: tool.into(),
                    connection_mode: profile.kind.clone(),
                    managed: profile.kind == "builtin" || profile.kind == "external-cli",
                    role_id: None,
                    role_title: None,
                    self_edit_identity: false,
                    status: "ready".into(),
                    created_at: now,
                    updated_at: now,
                });
                changed = true;
            }
        }
        if changed {
            self.persist_members().await;
        }
    }

    pub async fn sync_remote_members(&self, workers: &[RemoteWorker]) {
        let mut changed = false;
        {
            let mut members = self.members.write().await;
            for (index, worker) in workers.iter().enumerate() {
                let agent_id = format!("remote:{}", worker.worker_id);
                let status = match worker.status.as_str() {
                    "working" => "working",
                    "idle" | "connected" => "ready",
                    _ => "ready",
                };
                if let Some(member) = members.iter_mut().find(|m| m.agent_id == agent_id) {
                    if member.tool != worker.tool || member.status != status {
                        member.tool = worker.tool.clone();
                        member.status = status.into();
                        member.updated_at = crate::now_ms();
                        changed = true;
                    }
                    continue;
                }
                let now = crate::now_ms();
                let accents = ["#d5b3ff", "#8bb4ff", "#f2c879", "#7fe0c4", "#f4a4a4"];
                members.push(TeamMember {
                    id: format!("member-{}", worker.worker_id),
                    display_name: worker.name.clone(),
                    avatar_emoji: Some("🤖".into()),
                    avatar_data_url: None,
                    accent: accents[index % accents.len()].into(),
                    agent_id,
                    tool: worker.tool.clone(),
                    connection_mode: "remote-copy".into(),
                    managed: false,
                    role_id: None,
                    role_title: None,
                    self_edit_identity: false,
                    status: status.into(),
                    created_at: now,
                    updated_at: now,
                });
                changed = true;
            }
        }
        if changed {
            self.persist_members().await;
        }
    }

    pub async fn list_members(&self) -> Vec<TeamMember> {
        self.members.read().await.clone()
    }

    pub async fn team_view(&self) -> crate::models::TeamView {
        let members = self.members.read().await.clone();
        let manager_member_id = members.iter().find(|m| m.role_id.as_deref() == Some("chief_of_staff")).map(|m| m.id.clone());
        crate::models::TeamView { members, roles: self.roles.read().await.clone(), manager_member_id }
    }

    pub async fn update_member_identity(
        &self,
        member_id: &str,
        display_name: &str,
        avatar_emoji: Option<&str>,
        avatar_data_url: Option<&str>,
        accent: &str,
    ) -> Result<TeamMember, String> {
        let name = display_name.trim();
        if name.is_empty() || name.chars().count() > 32 {
            return Err("显示名长度需为 1–32 个字符".into());
        }
        if ["kittybro", "system", "owner", "管理员", "系统"].iter().any(|r| r.eq_ignore_ascii_case(name)) {
            return Err("该名称由系统保留，请换一个显示名".into());
        }
        if accent.len() != 7 || !accent.starts_with('#') || !accent[1..].chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("头像颜色需为 #RRGGBB".into());
        }
        if let Some(emoji) = avatar_emoji {
            if emoji.chars().count() > 8 {
                return Err("Emoji 头像过长".into());
            }
        }
        if let Some(url) = avatar_data_url {
            if url.len() > 220_000 || !["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,"].iter().any(|p| url.starts_with(p)) {
                return Err("头像图片仅支持 ≤160KB 的 PNG/JPEG/WebP 数据".into());
            }
        }
        let mut members = self.members.write().await;
        if members.iter().any(|m| m.id != member_id && m.display_name.eq_ignore_ascii_case(name)) {
            return Err("团队内已有同名成员，请使用可区分的显示名".into());
        }
        let member = members.iter_mut().find(|m| m.id == member_id).ok_or("团队成员不存在")?;
        member.display_name = name.to_string();
        member.avatar_emoji = avatar_emoji.filter(|s| !s.is_empty()).map(ToOwned::to_owned);
        member.avatar_data_url = avatar_data_url.filter(|s| !s.is_empty()).map(ToOwned::to_owned);
        member.accent = accent.to_ascii_lowercase();
        member.updated_at = crate::now_ms();
        let updated = member.clone();
        drop(members);
        self.persist_members().await;
        self.emit_event("*", "team.member.updated", Some("system"), Some(format!("团队成员已更新：{}", updated.display_name)), None).await;
        Ok(updated)
    }

    pub async fn assign_role(&self, member_id: &str, role_id: Option<&str>) -> Result<TeamMember, String> {
        let templates = self.roles.read().await.clone();
        let template = match role_id {
            Some(id) => Some(templates.iter().find(|r| r.id == id).ok_or("岗位不存在")?),
            None => None,
        };
        let mut members = self.members.write().await;
        if template.map(|t| t.id.as_str()) == Some("chief_of_staff") {
            let now = crate::now_ms();
            for m in members.iter_mut().filter(|m| m.role_id.as_deref() == Some("chief_of_staff") && m.id != member_id) {
                m.role_id = None;
                m.role_title = None;
                m.updated_at = now;
            }
        }
        let member = members.iter_mut().find(|m| m.id == member_id).ok_or("团队成员不存在")?;
        member.role_id = template.map(|t| t.id.clone());
        member.role_title = template.map(|t| t.short_title.clone());
        member.updated_at = crate::now_ms();
        let updated = member.clone();
        drop(members);
        self.persist_members().await;
        let text = match &updated.role_title {
            Some(role) => format!("{} 被用户任命为 {}", updated.display_name, role),
            None => format!("{} 的岗位任命已撤销", updated.display_name),
        };
        self.emit_event("*", "team.member.updated", Some("system"), Some(text), None).await;
        Ok(updated)
    }

    pub async fn set_self_edit_identity(&self, member_id: &str, enabled: bool) -> Result<TeamMember, String> {
        let mut members = self.members.write().await;
        let member = members.iter_mut().find(|m| m.id == member_id).ok_or("团队成员不存在")?;
        member.self_edit_identity = enabled;
        member.updated_at = crate::now_ms();
        let updated = member.clone();
        drop(members);
        self.persist_members().await;
        Ok(updated)
    }

    pub async fn create_custom_role(
        &self,
        title: &str,
        short_title: &str,
        mission: &str,
        capabilities: Vec<String>,
        out_of_scope: Vec<String>,
    ) -> Result<RoleTemplate, String> {
        let title = title.trim();
        let mission = mission.trim();
        if title.is_empty() || title.chars().count() > 40 {
            return Err("岗位名称需为 1–40 个字符".into());
        }
        if mission.is_empty() || mission.chars().count() > 240 {
            return Err("岗位使命需为 1–240 个字符".into());
        }
        let short = if short_title.trim().is_empty() { title.chars().take(12).collect::<String>() } else { short_title.trim().to_string() };
        if short.chars().count() > 20 {
            return Err("岗位简称最多 20 个字符".into());
        }
        let capabilities: Vec<String> = capabilities.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).take(16).collect();
        let out_of_scope: Vec<String> = out_of_scope.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).take(16).collect();
        if capabilities.is_empty() {
            return Err("至少填写一项岗位能力标签（如 project.read、report.submit）".into());
        }
        if self.roles.read().await.iter().any(|r| r.title.eq_ignore_ascii_case(title) || r.short_title.eq_ignore_ascii_case(&short)) {
            return Err("岗位名称或简称已存在".into());
        }
        let role = RoleTemplate {
            id: format!("custom-{:x}", crate::now_ms()),
            title: title.to_string(),
            short_title: short,
            mission: mission.to_string(),
            out_of_scope,
            capabilities,
            custom: true,
        };
        let (role_clone, index) = {
            let mut roles = self.roles.write().await;
            roles.push(role.clone());
            (role.clone(), roles.len() - 1)
        };
        self.persist_roles().await;
        let placeholder = default_role_member(&role_clone, index);
        self.members.write().await.push(placeholder);
        self.persist_members().await;
        self.emit_event("*", "team.member.updated", Some("system"), Some(format!("用户新增岗位：{}（默认内置模板成员，可在 Team 让已招聘 Agent 应聘）", role_clone.title)), None).await;
        Ok(role_clone)
    }

    pub async fn replace_role_agent(&self, role_id: &str, member_id: &str) -> Result<TeamMember, String> {
        let role = self.roles.read().await.iter().find(|r| r.id == role_id).cloned().ok_or("岗位不存在")?;
        let mut members = self.members.write().await;
        let new_member = members.iter().find(|m| m.id == member_id).cloned().ok_or("候选 Agent 成员不存在")?;
        if new_member.agent_id.starts_with("builtin:") {
            return Err("内置模板占位成员不能充当其他岗位的候选 Agent；请选择已招聘的真实 Agent".into());
        }
        if new_member.role_id.as_deref() == Some("chief_of_staff") && role_id != "chief_of_staff" {
            return Err("当前总管不能直接调离：请先让另一位 Agent 应聘总管岗位接任，再将原总管调到其他岗位".into());
        }
        if new_member.role_id.as_deref() == Some(role_id) {
            return Ok(new_member);
        }
        let now = crate::now_ms();
        for member in members.iter_mut() {
            if member.role_id.as_deref() == Some(role_id) && member.id != member_id {
                member.role_id = None;
                member.role_title = None;
                member.updated_at = now;
            }
        }
        let occupant = members.iter_mut().find(|m| m.id == member_id).unwrap();
        occupant.role_id = Some(role.id.clone());
        occupant.role_title = Some(role.short_title.clone());
        occupant.updated_at = now;
        let updated = occupant.clone();
        drop(members);
        self.persist_members().await;
        if role.id == "chief_of_staff" {
            let mut changed = false;
            {
                let mut sessions = self.sessions.write().await;
                for session in sessions.iter_mut().filter(|s| s.kind.as_deref() == Some("group")) {
                    session.agent_id = updated.agent_id.clone();
                    session.member_id = Some(updated.id.clone());
                    session.updated_at = now;
                    changed = true;
                }
            }
            if changed {
                self.persist_sessions().await;
            }
        }
        self.emit_event("*", "team.member.updated", Some("system"), Some(format!("{} 现在担任 {}", updated.display_name, role.short_title)), None).await;
        Ok(updated)
    }

    /// Fire an externally recruited Agent. Only remote-copy members are
    /// removable; builtin templates and managed adapters stay. The current
    /// chief_of_staff must first be replaced so new tasks always have a manager.
    pub async fn remove_member(&self, member_id: &str) -> Result<serde_json::Value, String> {
        let member = self.members.read().await.iter().find(|m| m.id == member_id).cloned().ok_or("要开除的成员不存在")?;
        if !member.agent_id.starts_with("remote:") || member.connection_mode != "remote-copy" {
            return Err("只能开除通过招聘入职的外部 Agent；内置模板与受管适配器不可开除".into());
        }
        if member.role_id.as_deref() == Some("chief_of_staff") {
            return Err("当前总管不能直接开除：请先在总管卡片点击“应聘”让另一位 Agent 接任，再开除".into());
        }
        let worker_id = member.agent_id.strip_prefix("remote:").unwrap_or("").to_string();
        if worker_id.is_empty() { return Err("远程 Agent 缺少 worker 标识".into()); }
        crate::gateway::revoke_worker(&self.data_dir, &worker_id)?;
        { let mut members = self.members.write().await; members.retain(|m| m.id != member_id); }
        { let mut workers = self.remote_workers.write().await; workers.retain(|w| w.worker_id != worker_id); }
        self.persist_members().await;
        self.emit_event("*", "team.member.removed", Some("system"), Some(format!("{} 已离职：招聘凭证已撤销，未完成的工作不再路由给它", member.display_name)), Some(serde_json::json!({"memberId": member_id, "workerId": worker_id}))).await;
        Ok(serde_json::json!({"ok": true, "removedMemberId": member_id, "workerId": worker_id, "displayName": member.display_name}))
    }

    pub async fn apply_member_identity_by_worker(&self, worker_id: &str, data: &serde_json::Value) -> Result<TeamMember, String> {
        let member_id = self.members.read().await.iter().find(|m| m.agent_id == format!("remote:{worker_id}")).map(|m| m.id.clone()).ok_or("没有对应的团队成员")?;
        let current = self.members.read().await.iter().find(|m| m.id == member_id).cloned().ok_or("团队成员不存在")?;
        if !current.self_edit_identity {
            return Err("该成员未被允许自改头像/显示名".into());
        }
        let name = data.get("name").and_then(|v| v.as_str()).unwrap_or(&current.display_name).to_string();
        let emoji = data.get("emoji").and_then(|v| v.as_str()).map(ToOwned::to_owned).or_else(|| current.avatar_emoji.clone());
        let accent = data.get("accent").and_then(|v| v.as_str()).unwrap_or(&current.accent).to_string();
        let avatar = data.get("avatarDataUrl").and_then(|v| v.as_str()).map(ToOwned::to_owned).or_else(|| current.avatar_data_url.clone());
        self.update_member_identity(&member_id, &name, emoji.as_deref(), avatar.as_deref(), &accent).await
    }

    pub async fn has_role(&self, worker_id: &str, role_id: &str) -> bool {
        self.members.read().await.iter().any(|m| m.agent_id == format!("remote:{worker_id}") && m.role_id.as_deref() == Some(role_id))
    }

    async fn persist_plans(&self) {
        let _ = write_json(&self.data_dir.join("plans.json"), &*self.plans.read().await).await;
    }

    async fn persist_questions(&self) {
        let _ = write_json(&self.data_dir.join("team-questions.json"), &*self.questions.read().await).await;
    }

    async fn persist_verdicts(&self) {
        let _ = write_json(&self.data_dir.join("verdicts.json"), &*self.verdicts.read().await).await;
    }

    pub async fn list_plans(&self, task_id: &str) -> Vec<ManagerPlan> {
        self.plans.read().await.iter().filter(|p| p.task_id == task_id).cloned().collect()
    }

    pub async fn list_questions(&self, task_id: &str) -> Vec<TeamQuestion> {
        self.questions.read().await.iter().filter(|q| q.task_id == task_id).cloned().collect()
    }

    pub async fn propose_plan(&self, worker_id: &str, group_session_id: &str, data: &serde_json::Value) -> Result<ManagerPlan, String> {
        if !self.has_role(worker_id, "chief_of_staff").await {
            return Err("只有用户任命的 Chief of Staff 总管可以提交方案".into());
        }
        let group = self.get_session(group_session_id).await?;
        if group.kind.as_deref() != Some("group") {
            return Err("方案必须提交到任务群聊会话（--session <groupSessionId>）".into());
        }
        let task_id = group.task_id.clone().ok_or("任务群聊未关联任务主题")?;
        let title = data.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
        let summary = data.get("summary").and_then(|v| v.as_str()).unwrap_or("").trim();
        if title.is_empty() || summary.is_empty() {
            return Err("方案需要非空 title 和 summary".into());
        }
        let raw_steps = data.get("steps").and_then(|v| v.as_array()).ok_or("方案缺少 steps 数组")?;
        if raw_steps.is_empty() || raw_steps.len() > 12 {
            return Err("方案步骤数量必须为 1–12 个".into());
        }
        let roles = self.roles.read().await.clone();
        let members = self.members.read().await.clone();
        let mut steps = Vec::new();
        for (step_index, raw) in raw_steps.iter().enumerate() {
            let role_id = raw.get("roleId").and_then(|v| v.as_str()).unwrap_or("").trim();
            let step_title = raw.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            let goal = raw.get("goal").and_then(|v| v.as_str()).unwrap_or("").trim();
            if role_id.is_empty() || step_title.is_empty() || goal.is_empty() {
                return Err("每个步骤都需要 roleId、title 和非空 goal".into());
            }
            let role = roles.iter().find(|r| r.id == role_id).ok_or_else(|| format!("方案中的岗位不存在：{role_id}"))?;
            if role.id == "chief_of_staff" {
                return Err("方案步骤不能派给总管岗位".into());
            }
            if !members.iter().any(|m| m.role_id.as_deref() == Some(role_id) && m.connection_mode == "remote-copy" && m.agent_id != format!("remote:{worker_id}")) {
                return Err(format!("岗位“{}”目前没有可通过文件邮箱派工的真实外部 Agent；请先在 Team 招聘并让 Agent 应聘", role.short_title));
            }
            let depends_on: Vec<usize> = raw.get("dependsOn").and_then(|v| v.as_array()).map(|arr| arr.iter().filter_map(|v| v.as_u64().map(|n| n as usize)).collect()).unwrap_or_default();
            if depends_on.iter().any(|&d| d >= raw_steps.len() || d == step_index) {
                return Err(format!("步骤 {} 的 dependsOn 引用了不存在的步骤或自身（索引为 0 起始，范围 0..{}）", step_index + 1, raw_steps.len()));
            }
            steps.push(PlanStep {
                role_id: role.id.clone(),
                title: step_title.to_string(),
                goal: goal.to_string(),
                acceptance: raw.get("acceptance").and_then(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                reason: raw.get("reason").and_then(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                depends_on,
            });
        }
        let mut indegree = vec![0usize; steps.len()];
        let mut outgoing = vec![Vec::<usize>::new(); steps.len()];
        for (i, step) in steps.iter().enumerate() {
            for &dep in &step.depends_on {
                outgoing[dep].push(i);
                indegree[i] += 1;
            }
        }
        let mut queue: Vec<usize> = indegree.iter().enumerate().filter(|(_, &d)| d == 0).map(|(i, _)| i).collect();
        let mut visited = 0usize;
        while let Some(node) = queue.pop() {
            visited += 1;
            for &next in &outgoing[node] {
                indegree[next] -= 1;
                if indegree[next] == 0 { queue.push(next); }
            }
        }
        if visited != steps.len() {
            return Err("方案步骤存在循环依赖，请调整 dependsOn".into());
        }
        let now = crate::now_ms();
        let step_count = steps.len();
        let plan = ManagerPlan {
            id: self.next_id("plan"),
            task_id,
            manager_session_id: group_session_id.to_string(),
            manager_worker_id: worker_id.to_string(),
            title: title.to_string(),
            summary: summary.to_string(),
            steps,
            status: "pending_approval".into(),
            error: None,
            created_at: now,
            updated_at: now,
            decided_at: None,
            step_statuses: vec!["pending".into(); step_count],
            step_session_ids: vec![None; step_count],
        };
        self.plans.write().await.insert(0, plan.clone());
        self.persist_plans().await;
        self.emit_event(group_session_id, "team.plan", Some("system"), Some(format!("待批准方案：{}（{} 个岗位/步骤）", plan.title, plan.steps.len())), Some(serde_json::to_value(&plan).map_err(|e| e.to_string())?)).await;
        Ok(plan)
    }

    pub async fn decide_plan(&self, plan_id: &str, approve: bool) -> Result<ManagerPlan, String> {
        let mut plan = self.plans.read().await.iter().find(|p| p.id == plan_id).cloned().ok_or("方案不存在")?;
        if plan.status != "pending_approval" {
            return Err("该方案已经处理过，不能重复批准/拒绝".into());
        }
        let now = crate::now_ms();
        if !approve {
            plan.status = "rejected".into();
            plan.updated_at = now;
            plan.decided_at = Some(now);
            if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) {
                *target = plan.clone();
            }
            self.persist_plans().await;
            let payload = serde_json::to_value(&plan).map_err(|e| e.to_string())?;
            self.emit_event(&plan.manager_session_id, "team.plan.updated", Some("system"), Some(format!("方案已被用户拒绝：{}", plan.title)), Some(payload)).await;
            let _ = crate::gateway::enqueue_message(self, &plan.manager_worker_id, &plan.manager_session_id, &format!("【KittyBro】用户拒绝了你的方案《{}》。没有派出任何工作。请询问用户意见或等待下一步指示。", plan.title));
            return Ok(plan);
        }
        let _guard = self.plan_lock.lock().await;
        plan.status = "running".into();
        plan.updated_at = now;
        plan.decided_at = Some(now);
        plan.error = None;
        plan.step_statuses = vec!["pending".into(); plan.steps.len()];
        plan.step_session_ids = vec![None; plan.steps.len()];
        if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) {
            *target = plan.clone();
        }
        self.persist_plans().await;
        let payload = serde_json::to_value(&plan).map_err(|e| e.to_string())?;
        self.emit_event(&plan.manager_session_id, "team.plan.updated", Some("system"), Some(format!("方案已由用户批准，开始按依赖派工：{}", plan.title)), Some(payload)).await;
        let _ = crate::gateway::enqueue_message(self, &plan.manager_worker_id, &plan.manager_session_id, &format!("【KittyBro】用户已批准方案《{}》。Core 开始按步骤依赖派出根步骤，后续步骤只有在其依赖步骤完成后才会自动派出。请跟踪成员进度与回传，并在群聊向用户汇总。", plan.title));
        self.dispatch_ready_plan_steps_locked(plan_id).await
    }

    async fn dispatch_ready_plan_steps_locked(&self, plan_id: &str) -> Result<ManagerPlan, String> {
        loop {
            let plan = self.plans.read().await.iter().find(|p| p.id == plan_id).cloned().ok_or("方案不存在")?;
            if !matches!(plan.status.as_str(), "running" | "dispatching" | "approved") {
                return Ok(plan);
            }
            let ready: Vec<usize> = (0..plan.steps.len()).filter(|&i| {
                plan.step_statuses.get(i).map(|s| s == "pending").unwrap_or(false)
                    && plan.steps[i].depends_on.iter().all(|&d| plan.step_statuses.get(d).map(|s| s == "completed").unwrap_or(false))
            }).collect();
            if ready.is_empty() {
                let any_active = plan.step_statuses.iter().any(|s| matches!(s.as_str(), "dispatching" | "dispatched"));
                let all_completed = !plan.step_statuses.is_empty() && plan.step_statuses.iter().all(|s| s == "completed");
                let any_failed = plan.step_statuses.iter().any(|s| s == "failed");
                let new_status = if all_completed { "completed" } else if any_active { "running" } else if any_failed { "failed" } else if plan.step_statuses.iter().any(|s| matches!(s.as_str(), "pending" | "blocked")) { "blocked" } else { plan.status.as_str() };
                let changed = plan.status != new_status;
                if changed {
                    let mut updated = plan.clone();
                    updated.status = new_status.into();
                    updated.updated_at = crate::now_ms();
                    if all_completed { updated.error = None; }
                    if new_status == "blocked" && updated.error.is_none() { updated.error = Some("存在依赖步骤未完成，后续步骤保持等待；请检查前置步骤失败/取消原因".into()); }
                    if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) { *target = updated.clone(); }
                    self.persist_plans().await;
                    let payload = serde_json::to_value(&updated).map_err(|e| e.to_string())?;
                    self.emit_event(&updated.manager_session_id, "team.plan.updated", Some("system"), Some(format!("方案状态：{} · {}", updated.status, updated.title)), Some(payload)).await;
                    if matches!(updated.status.as_str(), "completed" | "failed" | "blocked") {
                        let done_count = updated.step_statuses.iter().filter(|s| s.as_str() == "completed").count();
                        let _ = crate::gateway::enqueue_message(self, &updated.manager_worker_id, &updated.manager_session_id, &format!("【KittyBro 方案结果】《{}》状态 {}：{}/{} 步完成。{} 请检查各步骤证据并向用户汇总；失败/阻塞步骤不要视为成功。", updated.title, updated.status, done_count, updated.steps.len(), updated.error.as_deref().unwrap_or("")));
                    }
                    return Ok(updated);
                }
                return Ok(plan);
            }
            for idx in ready {
                let mut plan = self.plans.read().await.iter().find(|p| p.id == plan_id).cloned().ok_or("方案不存在")?;
                let step = plan.steps[idx].clone();
                plan.step_statuses[idx] = "dispatching".into();
                plan.updated_at = crate::now_ms();
                if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) { *target = plan.clone(); }
                self.persist_plans().await;
                match self.manager_assign(&plan.manager_worker_id, &plan.manager_session_id, &serde_json::json!({
                    "roleId": step.role_id,
                    "title": step.title,
                    "goal": step.goal,
                    "acceptance": step.acceptance,
                    "reason": step.reason,
                })).await {
                    Ok((_, session)) => {
                        plan.step_statuses[idx] = "dispatched".into();
                        plan.step_session_ids[idx] = Some(session.id.clone());
                        plan.updated_at = crate::now_ms();
                        if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) { *target = plan.clone(); }
                        self.persist_plans().await;
                        let payload = serde_json::to_value(&plan).map_err(|e| e.to_string())?;
                        self.emit_event(&plan.manager_session_id, "team.plan.updated", Some("system"), Some(format!("方案步骤 {} 已派出：{} → {}", idx + 1, step.title, session.id)), Some(payload)).await;
                    }
                    Err(error) => {
                        plan.step_statuses[idx] = "failed".into();
                        plan.status = "failed".into();
                        plan.error = Some(format!("步骤 {} 派工失败：{error}", idx + 1));
                        plan.updated_at = crate::now_ms();
                        if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) { *target = plan.clone(); }
                        self.persist_plans().await;
                        let payload = serde_json::to_value(&plan).map_err(|e| e.to_string())?;
                        self.emit_event(&plan.manager_session_id, "team.plan.updated", Some("system"), Some(format!("方案执行失败：{}", plan.error.as_deref().unwrap_or(""))), Some(payload)).await;
                        let _ = crate::gateway::enqueue_message(self, &plan.manager_worker_id, &plan.manager_session_id, &format!("【KittyBro 方案结果】《{}》执行失败：{}。独立且已经派出的步骤仍会照常运行；依赖失败步骤的步骤保持未发出。", plan.title, plan.error.as_deref().unwrap_or("")));
                        return Ok(plan);
                    }
                }
            }
        }
    }

    pub async fn advance_plans_for_session(&self, target_session_id: &str, outcome: &str) {
        let _guard = self.plan_lock.lock().await;
        let mut affected = Vec::new();
        {
            let plans = self.plans.read().await.clone();
            for plan in plans {
                if !matches!(plan.status.as_str(), "running" | "dispatching" | "approved") { continue; }
                let Some(idx) = plan.step_session_ids.iter().position(|sid| sid.as_deref() == Some(target_session_id)) else { continue; };
                if !matches!(plan.step_statuses.get(idx).map(|s| s.as_str()), Some("dispatched" | "dispatching")) { continue; }
                let mut updated = plan.clone();
                let status = match outcome { "succeeded" => "completed", "cancelled" => "cancelled", _ => "failed" };
                updated.step_statuses[idx] = status.into();
                updated.updated_at = crate::now_ms();
                if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan.id) { *target = updated.clone(); }
                self.persist_plans().await;
                let payload = serde_json::to_value(&updated).map_err(|e| e.to_string()).unwrap_or(serde_json::Value::Null);
                self.emit_event(&updated.manager_session_id, "team.plan.updated", Some("system"), Some(format!("方案步骤 {} 结束：{}（{}）", idx + 1, updated.steps[idx].title, status)), Some(payload)).await;
                affected.push(updated.id);
            }
        }
        for id in affected {
            let _ = self.dispatch_ready_plan_steps_locked(&id).await;
        }
    }

    pub async fn reassign_plan_step(&self, plan_id: &str, step_index: usize, new_role_id: &str) -> Result<ManagerPlan, String> {
        let _guard = self.plan_lock.lock().await;
        let role = self.roles.read().await.iter().find(|r| r.id == new_role_id.trim()).cloned().ok_or("新岗位不存在")?;
        if role.id == "chief_of_staff" {
            return Err("方案步骤不能改派给总管岗位".into());
        }
        let mut plan = self.plans.read().await.iter().find(|p| p.id == plan_id).cloned().ok_or("方案不存在")?;
        if !matches!(plan.status.as_str(), "pending_approval" | "running" | "dispatching") {
            return Err(format!("方案当前状态为 {}，只有待批准或执行中方案可以改派未派步骤", plan.status));
        }
        let status = plan.step_statuses.get(step_index).cloned().ok_or("步骤索引越界")?;
        let step = plan.steps.get_mut(step_index).ok_or("步骤索引越界")?;
        if plan.status != "pending_approval" && status != "pending" {
            return Err(format!("步骤 {} 当前状态为 {}：只能改派尚未派出的 pending 步骤；已派出/运行中步骤请取消整份方案后新建", step_index + 1, status));
        }
        if step.role_id == role.id {
            return Ok(plan);
        }
        let old_role = step.role_id.clone();
        step.role_id = role.id.clone();
        plan.updated_at = crate::now_ms();
        if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) { *target = plan.clone(); }
        self.persist_plans().await;
        let payload = serde_json::to_value(&plan).map_err(|e| e.to_string())?;
        self.emit_event(&plan.manager_session_id, "team.plan.updated", Some("system"), Some(format!("步骤 {} 已由用户动态改派：{} → {}（尚未派出）", step_index + 1, old_role, role.short_title)), Some(payload)).await;
        let _ = crate::gateway::enqueue_message(self, &plan.manager_worker_id, &plan.manager_session_id, &format!("【KittyBro】方案《{}》的步骤 {} 已动态改派到岗位“{}”（尚未派出）。请在后续派工/汇总中使用新岗位；已运行步骤保持真实状态。", plan.title, step_index + 1, role.short_title));
        Ok(plan)
    }

    pub async fn manager_reassign_step(&self, manager_worker_id: &str, group_session_id: &str, data: &serde_json::Value) -> Result<ManagerPlan, String> {
        if !self.has_role(manager_worker_id, "chief_of_staff").await {
            return Err("只有用户任命的 Chief of Staff 总管可以请求方案步骤改派".into());
        }
        let group = self.get_session(group_session_id).await?;
        if group.kind.as_deref() != Some("group") {
            return Err("改派请求必须使用任务群聊会话".into());
        }
        let plan_id = data.get("planId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let role_id = data.get("roleId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let step_index = data.get("stepIndex").and_then(|v| v.as_u64()).ok_or("stepIndex 必须是从 0 开始的整数")? as usize;
        if plan_id.is_empty() || role_id.is_empty() { return Err("改派需要 planId 与 roleId".into()); }
        let plan = self.plans.read().await.iter().find(|p| p.id == plan_id).cloned().ok_or("方案不存在")?;
        if plan.manager_session_id != group.id && plan.task_id != group.task_id.clone().unwrap_or_default() {
            return Err("方案不属于这个任务群聊".into());
        }
        self.reassign_plan_step(plan_id, step_index, role_id).await
    }

    pub async fn cancel_plan(&self, plan_id: &str, reason: &str) -> Result<ManagerPlan, String> {
        let _guard = self.plan_lock.lock().await;
        let mut plan = self.plans.read().await.iter().find(|p| p.id == plan_id).cloned().ok_or("方案不存在")?;
        if !matches!(plan.status.as_str(), "pending_approval" | "running" | "dispatching" | "approved") {
            return Err(format!("该方案当前状态为 {}，不能再取消", plan.status));
        }
        for status in plan.step_statuses.iter_mut() {
            if matches!(status.as_str(), "pending" | "dispatching") {
                *status = "cancelled".into();
            }
        }
        plan.status = "cancelled".into();
        plan.error = Some(if reason.trim().is_empty() { "用户取消了方案；后续步骤不再自动派出，已运行步骤不会被伪装为完成".into() } else { format!("用户取消方案：{}；后续步骤不再自动派出", reason.trim()) });
        plan.updated_at = crate::now_ms();
        if let Some(target) = self.plans.write().await.iter_mut().find(|p| p.id == plan_id) {
            *target = plan.clone();
        }
        self.persist_plans().await;
        let payload = serde_json::to_value(&plan).map_err(|e| e.to_string())?;
        self.emit_event(&plan.manager_session_id, "team.plan.updated", Some("system"), Some(format!("方案已被用户取消，后续步骤不再派出：{}", plan.title)), Some(payload)).await;
        let _ = crate::gateway::enqueue_message(self, &plan.manager_worker_id, &plan.manager_session_id, &format!("【KittyBro】用户取消了方案《{}》：{}。后续未派步骤已取消；已经运行中的岗位会话不会被强制杀死，请如实向用户汇总实际状态。", plan.title, plan.error.as_deref().unwrap_or("")));
        Ok(plan)
    }

    pub async fn manager_assign(
        &self,
        manager_worker_id: &str,
        manager_session_id: &str,
        data: &serde_json::Value,
    ) -> Result<(Task, Session), String> {
        if !self.has_role(manager_worker_id, "chief_of_staff").await {
            return Err("只有用户任命的 Chief of Staff 总管可以派工".into());
        }
        self.expire_overdue_tasks().await;
        let role_id = data.get("roleId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let goal = data.get("goal").and_then(|v| v.as_str()).unwrap_or("").trim();
        if role_id.is_empty() || goal.is_empty() {
            return Err("派工需要 roleId 与非空 goal".into());
        }
        let template = self.roles.read().await.iter().find(|r| r.id == role_id).cloned().ok_or("岗位不存在")?;
        if template.id == "chief_of_staff" {
            return Err("总管不能把工作再派给总管岗位；请直接汇报用户或调用 owner.escalate".into());
        }
        if template.id == "verification" {
            let assigned = self.members.read().await.iter().any(|m| m.agent_id == format!("remote:{manager_worker_id}") && m.role_id.as_deref() == Some("verification"));
            if assigned {
                return Err("总管兼任验证岗位时，禁止自行验证；请由用户另行任命独立验证成员".into());
            }
        }
        let write_requested = data.get("write").and_then(|v| v.as_bool()).unwrap_or(false);
        let target = {
            let members = self.members.read().await;
            if let Some(preferred) = data.get("memberId").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
                members.iter().find(|m| m.id == preferred && m.role_id.as_deref() == Some(role_id) && (m.connection_mode == "remote-copy" || (write_requested && m.agent_id == "claude-managed-write" && m.connection_mode == "external-cli")) && m.agent_id != format!("remote:{manager_worker_id}")).cloned()
            } else {
            let mut eligible: Vec<_> = members
                .iter()
                .filter(|m| m.role_id.as_deref() == Some(role_id) && (m.connection_mode == "remote-copy" || (write_requested && m.agent_id == "claude-managed-write" && m.connection_mode == "external-cli")) && m.agent_id != format!("remote:{manager_worker_id}"))
                .cloned()
                .collect();
            eligible.sort_by_key(|m| std::cmp::Reverse(m.updated_at));
            eligible.into_iter().next()
            }
        }
        .ok_or_else(|| {
            if role_id == "verification" {
                "缺少独立验证工程师：请用户在 Team 中让另一个已招聘成员应聘该岗位".to_string()
            } else {
                format!("岗位“{}”目前没有在岗且可通过文件邮箱接收任务的外部成员；请总管升级给用户招聘/任命", template.short_title)
            }
        })?;

        let manager_session = self.get_session(manager_session_id).await.map_err(|_| "总管会话不存在；请从 KittyBro 任务中的“与总管对接”进入".to_string())?;
        let parent_task_id = data.get("taskId").and_then(|v| v.as_str()).map(ToOwned::to_owned)
            .or_else(|| manager_session.task_id.clone())
            .ok_or("总管会话必须归属于一个任务主题；请先在任务中点击“与总管对接”")?;
        let mut task = self.tasks.read().await.iter().find(|t| t.id == parent_task_id && t.project_root == manager_session.project_root).cloned()
            .ok_or("总管会话所属的任务主题不存在")?;
        if write_requested && template.id == "verification" {
            return Err("独立验证岗位默认只读，不能开启 write 写源码；独立验证只检查冻结产物与证据".into());
        }
        let workspace_path = if write_requested {
            task = self.ensure_task_worktree(&task.id).await?;
            task.worktree_path.clone()
        } else { None };
        let write_enabled = write_requested && workspace_path.is_some();
        let project_root = manager_session.project_root.clone();
        let title = data.get("title").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{} · {}", template.short_title, goal.chars().take(26).collect::<String>()));
        let reason = data.get("reason").and_then(|v| v.as_str()).map(ToOwned::to_owned);
        let now = crate::now_ms();
        let mut session = self.create_session(&project_root, Some(&task.id), Some(&target.agent_id), Some(&title)).await?;
        session.status = "running".into();
        session.kind = Some("specialist".into());
        session.goal = Some(goal.to_string());
        session.role_id = Some(template.id.clone());
        session.role_title = Some(template.short_title.clone());
        session.budget_secs = None;
        session.deadline_at = None;
        session.write_enabled = write_enabled;
        session.workspace_path = workspace_path.clone();
        {
            let mut sessions = self.sessions.write().await;
            if let Some(s) = sessions.iter_mut().find(|s| s.id == session.id) {
                *s = session.clone();
            }
        }
        self.persist_sessions().await;
        {
            let mut tasks = self.tasks.write().await;
            if let Some(t) = tasks.iter_mut().find(|t| t.id == task.id) {
                t.session_id = Some(session.id.clone());
                t.status = "in_progress".into();
                t.manager_worker_id = Some(manager_worker_id.to_string());
                t.manager_session_id = Some(manager_session_id.to_string());
                t.dispatch_reason = reason.clone();
                t.updated_at = now;
                task = t.clone();
            }
        }
        self.persist_tasks().await;
        let worker_id = target.agent_id.strip_prefix("remote:").unwrap_or(&target.agent_id);
        let acceptance = data.get("acceptance").and_then(|v| v.as_str()).unwrap_or("");
        let group_id = self.group_session_for_task(&task.id).await.map(|s| s.id).unwrap_or_default();
        let mode_clause = if write_enabled {
            format!(
                "允许在隔离 worktree 内修改代码并运行与此任务相关的构建/测试。唯一允许改动的工作目录：{}；基线提交：{}；基线分支：{}。禁止写入主工程目录、禁止合并/推送主分支、禁止烧录或控制设备。工作完成后在 reply 中列出改动文件、测试命令/结果与残余风险，并可用 git diff 生成补丁摘要。注意：外部复制桥属于路径/行为契约，Core 尚未强制其文件工具权限。",
                workspace_path.as_deref().unwrap_or(""), task.base_sha.as_deref().unwrap_or(""), task.base_branch.as_deref().unwrap_or("")
            )
        } else {
            "当前为只读契约：不要修改任何文件、不要构建/烧录或操作硬件，除非用户在任务中另行明确授权。".to_string()
        };
        let embedded_brief = self.embedded_context_brief(&task.project_root).await.unwrap_or_else(|| "【KittyBro 嵌入式核心上下文】sidecar/Node.js 当前不可用，未注入静态嵌入式上下文；不要假装已读取。".into());
        let memory_brief = self.memory_brief_for_session(&format!("{}:{}", session.id, task.id), &task.project_root, Some(&template.id)).await;
        let prompt = format!(
            "【KittyBro 总管派工】\n所属任务主题：{}\n任务群聊会话：{}\n具体任务：{}\n角色：{}（{}）\n目标：{}\n{}\n{}\n工作模式：{}\n本会话可持续工作，Core 不设墙钟超时或自动关闭；如遇阻塞请向任务群聊汇报。工作过程写入当前专属会话；关键进度请用 `kittybro-agent progress --session {} --text \"...\" --kind progress|blocker|question|result` 向任务群聊汇报；最终用 reply 回传当前专属会话，并用 done 报告 succeeded/failed/cancelled（完成摘要会由 Core 汇报到任务群聊）。\n请严格在用户任命的岗位职责内工作。\n\n{}\n\n{}\n\n{}",
            task.title,
            group_id,
            title,
            template.title,
            target.display_name,
            goal,
            if acceptance.trim().is_empty() { String::new() } else { format!("验收线索：{acceptance}\n") },
            reason.as_ref().map(|r| format!("总管调度理由：{r}\n")).unwrap_or_default(),
            mode_clause,
            group_id,
            embedded_brief,
            memory_brief,
            crate::skills::worker_brief(&self.data_dir)
        );
        if target.agent_id == "claude-managed-write" {
            let core = self.self_ref.get().and_then(|weak| weak.upgrade()).ok_or("受管写入适配器需要运行中的 KittyBro Core")?;
            let managed_session_id = session.id.clone();
            let managed_prompt = prompt.clone();
            let launch_future: std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>> = Box::pin(crate::supervisor::launch_managed(core.clone(), managed_session_id.clone(), managed_prompt.clone()));
            tokio::spawn(async move {
                if let Err(error) = launch_future.await {
                    let _ = core.update_session(&managed_session_id, "failed").await;
                    let text = format!("启动受管写入适配器失败：{error}");
                    core.emit_event(&managed_session_id, "agent.error", Some("system"), Some(text), None).await;
                }
            });
        } else {
            crate::gateway::enqueue_message(self, worker_id, &session.id, &prompt)?;
        }
        self.emit_event(&session.id, "agent.status", Some("system"), Some(format!("总管派工已投递：{} → {}", template.short_title, target.display_name)), Some(serde_json::json!({"roleId": template.id, "memberId": target.id, "managerSessionId": manager_session_id}))).await;
        self.emit_event(manager_session_id, "team.dispatch", Some("system"), Some(format!("{} → {}", template.short_title, target.display_name)), Some(serde_json::json!({
            "taskId": task.id,
            "sessionId": session.id,
            "taskTitle": title,
            "taskTheme": task.title,
            "roleTitle": template.short_title,
            "memberName": target.display_name,
            "reason": reason,
            "status": "已投递",
            "writeEnabled": write_enabled,
            "workspacePath": workspace_path
        }))).await;
        self.emit_event("*", "team.dispatch.created", Some("system"), Some(format!("总管已派工：{} → {}", template.short_title, target.display_name)), Some(serde_json::json!({"taskId": task.id, "sessionId": session.id, "roleId": template.id, "memberId": target.id}))).await;
        Ok((task, session))
    }

    pub async fn is_dispatch_open(&self, target_session_id: &str) -> bool {
        match self.sessions.read().await.iter().find(|s| s.id == target_session_id) {
            Some(session) if session.kind.as_deref() == Some("specialist") => session.status == "running",
            _ => true,
        }
    }

    pub async fn expire_overdue_tasks(&self) {
        // Wall-clock limits are intentionally not enforced. Agent sessions may run, wait for the
        // user, or iterate for as long as needed. Only explicit user/manager cancellation or an
        // agent's own final done changes a running specialist session.
    }

    pub async fn notify_manager_task_done(&self, target_session_id: &str, outcome: &str, summary: &str) -> Option<(String, String)> {
        let target = self.get_session(target_session_id).await.ok()?;
        if target.kind.as_deref() != Some("specialist") || target.status == "timed_out" {
            return None;
        }
        let parent_task_id = target.task_id.clone();
        let task = {
            let mut tasks = self.tasks.write().await;
            let task = match parent_task_id.as_deref() {
                Some(task_id) => tasks.iter_mut().find(|t| t.id == task_id)?,
                None => return None,
            };
            let has_running = {
                let sessions = self.sessions.read().await;
                sessions.iter().any(|s| s.task_id.as_deref() == Some(task.id.as_str()) && s.kind.as_deref() == Some("specialist") && s.status == "running")
            };
            task.status = if has_running { "in_progress".into() } else { match outcome {
                "failed" => "failed",
                "cancelled" => "cancelled",
                _ => "completed",
            }.into() };
            task.updated_at = crate::now_ms();
            task.clone()
        };
        self.persist_tasks().await;
        let worker = task.manager_worker_id.as_deref()?;
        let manager_session = task.manager_session_id.as_deref()?;
        let note = format!(
            "【KittyBro 岗位回传】主题“{}”中的具体任务《{}》（{}）已报告 {}。摘要：{} 请拉取、核对结果并向用户汇总；如需修复或独立验证，再按需求调用 assign 或升级给用户。",
            task.title,
            target.title,
            target.role_title.as_deref().unwrap_or("专业岗位"),
            outcome,
            if summary.trim().is_empty() { "（未提供摘要，请查看任务会话与证据）" } else { summary }
        );
        let _ = crate::gateway::enqueue_message(self, worker, manager_session, &note);
        self.emit_event(manager_session, "agent.message", Some("system"), Some(format!("岗位回传：{} · {}", target.role_title.as_deref().unwrap_or("专业岗位"), outcome)), Some(serde_json::json!({"taskId": task.id, "sessionId": target_session_id, "outcome": outcome}))).await;
        if let Some(group) = self.group_session_for_task(&task.id).await {
            let member = self.members.read().await.iter().find(|m| target.member_id.as_deref() == Some(m.id.as_str())).cloned();
            if let Some(member) = member {
                let summary = if summary.trim().is_empty() { format!("已报告 {}", outcome) } else { summary.trim().to_string() };
                self.emit_event(
                    &group.id,
                    "group.progress",
                    Some("assistant"),
                    Some(format!("[完成汇报 · {}] {}", outcome, summary)),
                    Some(serde_json::json!({"workerId": member.agent_id.strip_prefix("remote:").unwrap_or(&member.agent_id), "memberId": member.id, "memberName": member.display_name, "roleTitle": member.role_title, "progressKind": "result"})),
                ).await;
            }
        }
        self.advance_plans_for_session(target_session_id, outcome).await;
        Some((worker.to_string(), manager_session.to_string()))
    }

    pub async fn answer_question(&self, manager_worker_id: &str, group_session_id: &str, data: &serde_json::Value) -> Result<TeamQuestion, String> {
        if !self.has_role(manager_worker_id, "chief_of_staff").await {
            return Err("只有用户任命的 Chief of Staff 总管可以答复员工问题".into());
        }
        let question_id = data.get("questionId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let text = data.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
        if question_id.is_empty() || text.is_empty() {
            return Err("answer 需要 questionId 与非空 text".into());
        }
        let mut question = self.questions.read().await.iter().find(|q| q.id == question_id).cloned().ok_or("员工问题不存在")?;
        if question.group_session_id != group_session_id {
            return Err("问题不属于这个任务群聊会话".into());
        }
        if question.status == "answered" {
            return Err("这个问题已经答复过；如需补充请直接向该员工发送新的工作消息".into());
        }
        let task = self.tasks.read().await.iter().find(|t| t.id == question.task_id).cloned().ok_or("问题所属任务主题不存在")?;
        if task.manager_worker_id.as_deref() != Some(manager_worker_id) {
            return Err("只有该任务主题的当前总管可以答复此问题".into());
        }
        let manager = self.members.read().await.iter().find(|m| m.agent_id == format!("remote:{manager_worker_id}")).cloned().ok_or("没有对应的总管团队成员")?;
        let now = crate::now_ms();
        question.status = "answered".into();
        question.answer = Some(text.to_string());
        question.answered_at = Some(now);
        question.updated_at = now;
        if let Some(target) = self.questions.write().await.iter_mut().find(|q| q.id == question_id) {
            *target = question.clone();
        }
        self.persist_questions().await;
        let display = format!("【总管答复 · 给 {}】{}", question.member_name, text);
        let payload = serde_json::json!({
            "workerId": manager_worker_id,
            "memberId": manager.id,
            "memberName": manager.display_name,
            "roleTitle": "总管",
            "questionId": question.id,
            "targetMemberId": question.member_id,
            "progressKind": "answer"
        });
        self.emit_event(group_session_id, "team.answer", Some("assistant"), Some(display.clone()), Some(payload.clone())).await;
        self.emit_event(&question.specialist_session_id, "team.answer", Some("assistant"), Some(display), Some(payload)).await;
        crate::gateway::enqueue_message(
            self,
            &question.worker_id,
            &question.specialist_session_id,
            &format!("【总管答复 · 问题 {}】\n{}\n请据此继续岗位工作；若仍有阻塞，再次 progress --kind question，或在本专属会话 reply 记录进展。", question.id, text),
        )?;
        let _ = crate::gateway::enqueue_message(
            self,
            manager_worker_id,
            group_session_id,
            &format!("【KittyBro】答复已送达 {} 的专属会话收件箱；问题 {} 已标记 answered，并显示在任务群聊和该员工的专属记录中。", question.member_name, question.id),
        );
        Ok(question)
    }

    pub async fn escalate_question(&self, manager_worker_id: &str, group_session_id: &str, data: &serde_json::Value) -> Result<TeamQuestion, String> {
        if !self.has_role(manager_worker_id, "chief_of_staff").await {
            return Err("只有用户任命的 Chief of Staff 总管可以升级员工问题".into());
        }
        let question_id = data.get("questionId").and_then(|v| v.as_str()).unwrap_or("").trim();
        let text = data.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
        if question_id.is_empty() || text.is_empty() {
            return Err("escalate 需要 questionId 与非空 text（给用户的说明/选项）".into());
        }
        let mut question = self.questions.read().await.iter().find(|q| q.id == question_id).cloned().ok_or("员工问题不存在")?;
        if question.group_session_id != group_session_id {
            return Err("问题不属于这个任务群聊会话".into());
        }
        if question.status == "answered" {
            return Err("这个问题已经答复，无需升级".into());
        }
        let task = self.tasks.read().await.iter().find(|t| t.id == question.task_id).cloned().ok_or("问题所属任务主题不存在")?;
        if task.manager_worker_id.as_deref() != Some(manager_worker_id) {
            return Err("只有该任务主题的当前总管可以升级此问题".into());
        }
        question.status = "escalated".into();
        question.user_prompt = Some(text.to_string());
        question.updated_at = crate::now_ms();
        if let Some(target) = self.questions.write().await.iter_mut().find(|q| q.id == question_id) {
            *target = question.clone();
        }
        self.persist_questions().await;
        let payload = serde_json::to_value(&question).map_err(|e| e.to_string())?;
        self.emit_event(
            group_session_id,
            "team.question",
            Some("system"),
            Some(format!("待用户决定 · 来自 {}（{}）\n问题：{}\n总管说明：{}", question.member_name, question.role_title.as_deref().unwrap_or("专业岗位"), question.text, text)),
            Some(payload),
        ).await;
        Ok(question)
    }
}

pub fn role_templates() -> Vec<RoleTemplate> {
    let role = |id: &str, title: &str, short_title: &str, mission: &str, capabilities: &[&str], out: &[&str]| RoleTemplate {
        id: id.into(),
        title: title.into(),
        short_title: short_title.into(),
        mission: mission.into(),
        capabilities: capabilities.iter().map(|s| s.to_string()).collect(),
        out_of_scope: out.iter().map(|s| s.to_string()).collect(),
        custom: false,
    };
    vec![
        role("chief_of_staff", "总管 · Chief of Staff", "总管", "理解用户目标，从当前在岗成员中选择专家、拆分任务、派工、汇总与升级。", &["team.read", "task.plan", "task.dispatch", "owner.escalate"], &["不得修改成员岗位", "不得自行签核验证", "不得绕过预算和门禁"]),
        role("firmware_bsp", "固件 / BSP 工程师", "固件 / BSP", "固件启动、驱动、RTOS、板级初始化、构建与最小自测。", &["project.read", "source.propose", "build.request"], &["不得自签独立验证", "未授权不得烧录或控制台架"]),
        role("verification", "独立验证工程师", "独立验证", "从需求和验收项独立设计测试/实验，读冻结产物、运行验证并提交证据与 Verdict。", &["artifact.read", "tests.run", "evidence.read", "verdict.write"], &["不得修改被测实现或放宽验收", "不得与实现者同一成员"]),
        role("debug", "调试 / 可靠性工程师", "调试 / 可靠性", "复现问题、整合 RTT/串口/探针/功耗证据、定位根因与最小实验。", &["project.read", "evidence.read", "observe.request"], &["默认只读", "未授权不得写代码、烧录或控制设备"]),
        role("hardware", "硬件工程师", "硬件", "原理图/引脚/电源/器件替代/板级约束与硬件评审。", &["hardware.docs", "board.constraints"], &["默认不改固件", "不得自行烧录"]),
        role("application", "应用 / 控制工程师", "应用 / 控制", "控制算法、状态机、通信协议与应用逻辑。", &["project.read", "source.propose", "build.request"], &["不得自签独立验证"]),
        role("release", "发布 / 质量评审", "发布评审", "可复现构建、版本矩阵、残余风险与发布候选评审。", &["artifact.read", "evidence.read", "release.review"], &["最终发布由人批准"]),
        role("docs", "工程文档 / 知识工程师", "工程文档", "设计文档、手册、勘误、交接与经验原则维护。", &["project.read", "docs.write"], &["不得改代码或悄悄改写已验证事实"]),
    ]
}

pub fn default_role_member(role: &RoleTemplate, index: usize) -> TeamMember {
    let now = crate::now_ms();
    let emojis = ["🧭", "🔧", "🧪", "🐞", "🔩", "🧑‍💻", "📦", "📚", "🛠️", "📐", "🛰️", "📋"];
    let accents = ["#59e3ba", "#8bb4ff", "#d5b3ff", "#f2c879", "#f4a4a4", "#7fe0c4", "#a9c4ff", "#e6b9ff", "#ffcf8a", "#8fe0e8"];
    TeamMember {
        id: format!("member-builtin-{}", role.id),
        display_name: format!("{}·内置", role.short_title),
        avatar_emoji: Some(emojis[index % emojis.len()].into()),
        avatar_data_url: None,
        accent: accents[index % accents.len()].into(),
        agent_id: format!("builtin:{}", role.id),
        tool: "内置模板".into(),
        connection_mode: "builtin".into(),
        managed: true,
        role_id: Some(role.id.clone()),
        role_title: Some(role.short_title.clone()),
        self_edit_identity: false,
        status: "ready".into(),
        created_at: now,
        updated_at: now,
    }
}

async fn read_optional_json<T: serde::de::DeserializeOwned>(path: &std::path::Path) -> Option<T> {
    let text = tokio::fs::read_to_string(path).await.ok()?;
    serde_json::from_str(&text).ok()
}

async fn write_json<T: serde::Serialize>(path: &std::path::Path, value: &T) -> Result<(), String> {
    let data = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    tokio::fs::write(path, data).await.map_err(|e| e.to_string())
}
