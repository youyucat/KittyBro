use crate::core::Core;
use crate::gateway::{self, PairingInvite};
use crate::models::{
    AgentEvent, AgentProfile, AssignRoleInput, Bootstrap, CreateRoleInput, CreateSessionInput, CreateTaskInput,
    EvidenceExport, ManagerPlan, ProjectSnapshot, RecentProject, ReplaceRoleAgentInput, RoleTemplate, SendMessageInput, Session, Task, TeamMember, TeamView, VerificationEvidenceSummary, VerifierVerdict, WorktreeDiff,
    UpdateMemberIdentityInput,
};
use crate::supervisor;
use std::sync::Arc;
use tauri::State;

pub struct AppState {
    pub core: Arc<Core>,
    pub embedded_runtime: Arc<crate::embedded::EmbeddedRuntime>,
}

#[tauri::command]
pub async fn bootstrap(state: State<'_, AppState>) -> Result<Bootstrap, String> {
    let core = state.core.clone();
    let mut default_project = None;
    if let Ok(path) = std::env::var("KITTYBRO_BOOTSTRAP_PROJECT") {
        if !path.trim().is_empty() {
            if let Ok(snapshot) = core.open_project(&path).await {
                default_project = Some(snapshot);
            }
        }
    }
    Ok(Bootstrap {
        recent_projects: core.recent_projects().await,
        default_project,
        agents: supervisor::profiles_for(&core).await,
    })
}

#[tauri::command]
pub async fn open_project(state: State<'_, AppState>, path: String) -> Result<ProjectSnapshot, String> {
    state.core.open_project(&path).await
}

#[tauri::command]
pub async fn list_recent_projects(state: State<'_, AppState>) -> Result<Vec<RecentProject>, String> {
    Ok(state.core.recent_projects().await)
}

#[tauri::command]
pub async fn list_agents(state: State<'_, AppState>) -> Result<Vec<AgentProfile>, String> {
    Ok(supervisor::profiles_for(&state.core).await)
}

#[tauri::command]
pub async fn create_task(state: State<'_, AppState>, input: CreateTaskInput) -> Result<Task, String> {
    state
        .core
        .create_task(
            &input.project_root,
            &input.title,
            &input.goal,
            input.role.as_deref(),
            input.profile.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn list_tasks(state: State<'_, AppState>, project_root: String) -> Result<Vec<Task>, String> {
    Ok(state.core.list_tasks(&project_root).await)
}

#[tauri::command]
pub async fn create_session(state: State<'_, AppState>, input: CreateSessionInput) -> Result<Session, String> {
    state
        .core
        .create_session(
            &input.project_root,
            input.task_id.as_deref(),
            input.agent_id.as_deref(),
            input.title.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn list_sessions(state: State<'_, AppState>, project_root: String) -> Result<Vec<Session>, String> {
    Ok(state.core.list_sessions(&project_root).await)
}

#[tauri::command]
pub async fn send_message(state: State<'_, AppState>, input: SendMessageInput) -> Result<(), String> {
    supervisor::send_message(state.core.clone(), input).await
}

#[tauri::command]
pub async fn cancel_session(state: State<'_, AppState>, session_id: String) -> Result<bool, String> {
    if let Ok(session) = state.core.get_session(&session_id).await {
        if let Some(worker_id) = session.agent_id.strip_prefix("remote:") {
            gateway::request_cancel(&state.core, worker_id, &session_id)?;
            state.core.emit_event(
                &session_id,
                "agent.status",
                Some("system"),
                Some("取消请求已写入外部 Agent 控制邮箱；等待它在下一次 inbox/check 时确认。".into()),
                None,
            ).await;
            return Ok(true);
        }
    }
    Ok(state.core.cancel_worker(&session_id).await)
}

#[tauri::command]
pub async fn create_pairing_invite(
    state: State<'_, AppState>,
    worker_name: Option<String>,
    tool_name: Option<String>,
) -> Result<PairingInvite, String> {
    gateway::create_invite(&state.core, worker_name, tool_name, None).await
}

#[tauri::command]
pub async fn pairing_invite_status(state: State<'_, AppState>, code: String) -> Result<serde_json::Value, String> {
    gateway::pairing_status(&state.core.data_dir, &code).await
}

#[tauri::command]
pub async fn remove_member(state: State<'_, AppState>, member_id: String) -> Result<serde_json::Value, String> {
    state.core.remove_member(&member_id).await
}

#[tauri::command]
pub async fn list_team(state: State<'_, AppState>) -> Result<TeamView, String> {
    Ok(state.core.team_view().await)
}

#[tauri::command]
pub async fn update_member_identity(
    state: State<'_, AppState>,
    input: UpdateMemberIdentityInput,
) -> Result<TeamMember, String> {
    state.core.update_member_identity(
        &input.member_id,
        &input.display_name,
        input.avatar_emoji.as_deref(),
        input.avatar_data_url.as_deref(),
        &input.accent,
    ).await
}

#[tauri::command]
pub async fn assign_member_role(state: State<'_, AppState>, input: AssignRoleInput) -> Result<TeamMember, String> {
    state.core.assign_role(&input.member_id, input.role_id.as_deref()).await
}

#[tauri::command]
pub async fn set_member_self_edit(state: State<'_, AppState>, member_id: String, enabled: bool) -> Result<TeamMember, String> {
    state.core.set_self_edit_identity(&member_id, enabled).await
}

#[tauri::command]
pub async fn create_role(state: State<'_, AppState>, input: CreateRoleInput) -> Result<RoleTemplate, String> {
    state.core.create_custom_role(&input.title, &input.short_title, &input.mission, input.capabilities, input.out_of_scope).await
}

#[tauri::command]
pub async fn replace_role_agent(state: State<'_, AppState>, input: ReplaceRoleAgentInput) -> Result<TeamMember, String> {
    state.core.replace_role_agent(&input.role_id, &input.member_id).await
}

#[tauri::command]
pub async fn list_plans(state: State<'_, AppState>, task_id: String) -> Result<Vec<ManagerPlan>, String> {
    Ok(state.core.list_plans(&task_id).await)
}

#[tauri::command]
pub async fn decide_plan(state: State<'_, AppState>, plan_id: String, approve: bool) -> Result<ManagerPlan, String> {
    state.core.decide_plan(&plan_id, approve).await
}

#[tauri::command]
pub async fn prepare_worktree(state: State<'_, AppState>, task_id: String) -> Result<Task, String> {
    state.core.ensure_task_worktree(&task_id).await
}

#[tauri::command]
pub async fn workspace_diff(state: State<'_, AppState>, task_id: String) -> Result<WorktreeDiff, String> {
    state.core.get_task_worktree_diff(&task_id).await
}

#[tauri::command]
pub async fn discard_worktree(state: State<'_, AppState>, task_id: String) -> Result<Task, String> {
    state.core.discard_task_worktree(&task_id).await
}

#[tauri::command]
pub async fn list_verdicts(state: State<'_, AppState>, task_id: String) -> Result<Vec<VerifierVerdict>, String> {
    Ok(state.core.list_verdicts(&task_id).await)
}

#[tauri::command]
pub async fn review_task(state: State<'_, AppState>, task_id: String, decision: String, note: String) -> Result<Task, String> {
    state.core.review_task(&task_id, &decision, &note).await
}

#[tauri::command]
pub async fn publish_review_branch(state: State<'_, AppState>, task_id: String, branch_name: String) -> Result<Task, String> {
    state.core.publish_accepted_branch(&task_id, &branch_name).await
}

#[tauri::command]
pub async fn list_evidence(state: State<'_, AppState>, task_id: String) -> Result<Vec<VerificationEvidenceSummary>, String> {
    Ok(state.core.list_verification_evidence(&task_id).await)
}

#[tauri::command]
pub async fn cancel_plan(state: State<'_, AppState>, plan_id: String, reason: String) -> Result<ManagerPlan, String> {
    state.core.cancel_plan(&plan_id, &reason).await
}

#[tauri::command]
pub async fn export_evidence(state: State<'_, AppState>, task_id: String) -> Result<EvidenceExport, String> {
    state.core.export_evidence_bundle(&task_id).await
}

#[tauri::command]
pub async fn reassign_plan_step(state: State<'_, AppState>, plan_id: String, step_index: usize, role_id: String) -> Result<ManagerPlan, String> {
    state.core.reassign_plan_step(&plan_id, step_index, &role_id).await
}

#[tauri::command]
pub async fn embedded_status() -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(|| crate::embedded::run_embedded_tool("status", &serde_json::json!({}))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn embedded_tool(state: State<'_, AppState>, command: String, args: serde_json::Value) -> Result<serde_json::Value, String> {
    if matches!(command.as_str(), "status" | "project-context" | "parse-build-log" | "legacy-tools-list" | "legacy-tool-call" | "chips-lookup" | "fault-decode" | "calc" | "ioc-parse" | "staticcheck" | "elf-inspect" | "svd-lookup") {
        let runtime = state.embedded_runtime.clone();
        return tokio::task::spawn_blocking(move || runtime.call("embedded-tools", &command, &args)).await.map_err(|e| e.to_string())?;
    }
    tokio::task::spawn_blocking(move || crate::embedded::run_embedded_tool(&command, &args)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn embedded_project_context(state: State<'_, AppState>, project_root: String) -> Result<serde_json::Value, String> {
    state.core.embedded_project_context(&project_root).await
}

#[tauri::command]
pub async fn open_tool_panel(state: State<'_, AppState>, session_id: String, tool: String, params: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    let event = state.core.post_tool_panel(&session_id, &tool, &params.unwrap_or_else(|| serde_json::json!({}))).await?;
    serde_json::to_value(event).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn panel_tool(state: State<'_, AppState>, key: String, command: String, args: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    if !matches!(command.as_str(), "serial-list" | "serial-open" | "serial-state" | "serial-write" | "serial-close") {
        return Err(format!("交互会话不支持的嵌入式命令：{command}"));
    }
    let runtime = state.embedded_runtime.clone();
    let payload = args.unwrap_or_else(|| serde_json::json!({}));
    tokio::task::spawn_blocking(move || runtime.call(&key, &command, &payload)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn panel_close(state: State<'_, AppState>, key: String) -> Result<(), String> {
    state.embedded_runtime.close(&key);
    Ok(())
}

#[tauri::command]
pub async fn run_project_command(project_root: String, command: String) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || crate::embedded::run_project_command(&project_root, &command)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_project_text_file(project_root: String, relative_path: String) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || crate::embedded::read_project_text(&project_root, &relative_path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn memory_call(state: State<'_, AppState>, action: String, args: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    let mut payload = args.unwrap_or_else(|| serde_json::json!({}));
    let Some(obj) = payload.as_object_mut() else { return Err("memory args 必须是对象".into()); };
    obj.insert("actor".into(), serde_json::json!("user"));
    let memory = state.core.memory.clone();
    tokio::task::spawn_blocking(move || memory.dispatch(&action, &payload)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_project_image(project_root: String, relative_path: String) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || crate::embedded::read_project_image(&project_root, &relative_path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pick_project_folder() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new().set_title("选择嵌入式工程目录").pick_folder().map(|p| p.to_string_lossy().to_string())
    }).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_events(
    state: State<'_, AppState>,
    session_id: String,
    after_seq: Option<u64>,
) -> Result<Vec<AgentEvent>, String> {
    Ok(state.core.read_events(&session_id, after_seq).await)
}

#[tauri::command]
pub fn copy_to_clipboard(text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| format!("打开系统剪贴板失败：{e}"))?;
    clipboard.set_text(text).map_err(|e| format!("写入系统剪贴板失败：{e}"))
}
