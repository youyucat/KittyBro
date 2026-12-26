use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub branch: Option<String>,
    pub last_opened_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInfo {
    pub name: String,
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedTask {
    pub id: String,
    pub scope: String,
    pub title: String,
    pub status: String,
    pub owner: Option<String>,
    pub branch: Option<String>,
    pub next: Option<String>,
    pub goal: Option<String>,
    pub verification: Vec<String>,
    pub source_format: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedContract {
    pub id: String,
    pub goal: String,
    pub risk: String,
    pub allowed_files: usize,
    pub acceptance: Option<String>,
    pub source_format: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnapshot {
    pub name: String,
    pub root: String,
    pub kind: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub profile: String,
    pub capabilities: Vec<String>,
    pub profiles: Vec<ProfileInfo>,
    pub imported_tasks: Vec<ImportedTask>,
    pub imported_contracts: Vec<ImportedContract>,
    pub docs: Vec<String>,
    #[serde(default)]
    pub highlights: Vec<String>,
    pub skill_count: usize,
    pub warnings: Vec<String>,
    pub scanned_at: u64,
    pub scan_ms: u64,
}

fn default_max_rework() -> u32 { 2 }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub project_root: String,
    pub title: String,
    pub goal: String,
    pub role: String,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub assigned_member_id: Option<String>,
    #[serde(default)]
    pub manager_worker_id: Option<String>,
    #[serde(default)]
    pub manager_session_id: Option<String>,
    #[serde(default)]
    pub dispatch_reason: Option<String>,
    #[serde(default)]
    pub budget_secs: Option<u64>,
    #[serde(default)]
    pub deadline_at: Option<u64>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub base_sha: Option<String>,
    #[serde(default)]
    pub base_branch: Option<String>,
    #[serde(default)]
    pub frozen_commit: Option<String>,
    #[serde(default)]
    pub frozen_patch: Option<String>,
    #[serde(default)]
    pub frozen_sha: Option<String>,
    #[serde(default)]
    pub frozen_at: Option<u64>,
    #[serde(default)]
    pub review_status: Option<String>,
    #[serde(default)]
    pub review_note: Option<String>,
    #[serde(default)]
    pub reviewed_at: Option<u64>,
    #[serde(default)]
    pub rework_count: u32,
    #[serde(default)]
    pub last_rework_verdict_id: Option<String>,
    #[serde(default)]
    pub review_branch: Option<String>,
    #[serde(default)]
    pub review_branch_created_at: Option<u64>,
    #[serde(default)]
    pub awaiting_reverify: bool,
    #[serde(default)]
    pub last_auto_reverify_session_id: Option<String>,
    #[serde(default = "default_max_rework")]
    pub max_rework: u32,
    #[serde(default)]
    pub retry_exhausted: bool,
    pub profile: String,
    pub status: String,
    pub session_id: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub project_root: String,
    pub task_id: Option<String>,
    pub title: String,
    pub agent_id: String,
    #[serde(default)]
    pub member_id: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub role_title: Option<String>,
    #[serde(default)]
    pub budget_secs: Option<u64>,
    #[serde(default)]
    pub deadline_at: Option<u64>,
    #[serde(default)]
    pub write_enabled: bool,
    #[serde(default)]
    pub workspace_path: Option<String>,
    pub status: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub available: bool,
    pub path: Option<String>,
    pub description: String,
    pub safety: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    pub seq: u64,
    pub session_id: String,
    pub ts_ms: u64,
    pub kind: String,
    pub role: Option<String>,
    pub text: Option<String>,
    pub data: Option<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub recent_projects: Vec<RecentProject>,
    pub default_project: Option<ProjectSnapshot>,
    pub agents: Vec<AgentProfile>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskInput {
    pub project_root: String,
    pub title: String,
    #[serde(default)]
    pub goal: String,
    pub role: Option<String>,
    pub profile: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSessionInput {
    pub project_root: String,
    pub task_id: Option<String>,
    pub agent_id: Option<String>,
    pub title: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMessageInput {
    pub session_id: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMember {
    pub id: String,
    pub display_name: String,
    pub avatar_emoji: Option<String>,
    pub avatar_data_url: Option<String>,
    pub accent: String,
    pub agent_id: String,
    pub tool: String,
    pub connection_mode: String,
    pub managed: bool,
    pub role_id: Option<String>,
    pub role_title: Option<String>,
    pub self_edit_identity: bool,
    pub status: String,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleTemplate {
    pub id: String,
    pub title: String,
    pub short_title: String,
    pub mission: String,
    pub out_of_scope: Vec<String>,
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub custom: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamView {
    pub members: Vec<TeamMember>,
    pub roles: Vec<RoleTemplate>,
    pub manager_member_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMemberIdentityInput {
    pub member_id: String,
    pub display_name: String,
    pub avatar_emoji: Option<String>,
    pub avatar_data_url: Option<String>,
    pub accent: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssignRoleInput {
    pub member_id: String,
    pub role_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRoleInput {
    pub title: String,
    pub short_title: String,
    pub mission: String,
    pub capabilities: Vec<String>,
    pub out_of_scope: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceRoleAgentInput {
    pub role_id: String,
    pub member_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub role_id: String,
    pub title: String,
    pub goal: String,
    #[serde(default)]
    pub acceptance: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagerPlan {
    pub id: String,
    pub task_id: String,
    pub manager_session_id: String,
    pub manager_worker_id: String,
    pub title: String,
    pub summary: String,
    pub steps: Vec<PlanStep>,
    pub status: String,
    #[serde(default)]
    pub error: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub decided_at: Option<u64>,
    #[serde(default)]
    pub step_statuses: Vec<String>,
    #[serde(default)]
    pub step_session_ids: Vec<Option<String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamQuestion {
    pub id: String,
    pub task_id: String,
    pub group_session_id: String,
    pub specialist_session_id: String,
    pub worker_id: String,
    pub member_id: String,
    pub member_name: String,
    #[serde(default)]
    pub role_title: Option<String>,
    pub kind: String,
    pub text: String,
    pub status: String,
    #[serde(default)]
    pub user_prompt: Option<String>,
    #[serde(default)]
    pub answer: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub answered_at: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub base_sha: String,
    pub base_branch: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFile {
    pub status: String,
    pub path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeDiff {
    pub task_id: String,
    pub path: String,
    pub base_sha: String,
    pub base_branch: String,
    pub status: String,
    pub files: Vec<WorkspaceFile>,
    pub diff: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenWorktree {
    pub commit_sha: String,
    pub patch_path: String,
    pub patch_sha: String,
    pub changed_files: Vec<String>,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationEvidence {
    pub id: String,
    pub task_id: String,
    pub session_id: String,
    pub member_id: String,
    pub adapter_id: String,
    pub adapter_title: String,
    pub command: String,
    pub cwd: String,
    pub commit_sha: String,
    pub base_sha: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    pub verdict: String,
    pub evidence_path: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationEvidenceSummary {
    pub id: String,
    pub task_id: String,
    pub session_id: String,
    pub session_title: Option<String>,
    pub member_id: String,
    pub member_name: Option<String>,
    pub adapter_id: String,
    pub adapter_title: String,
    pub commit_sha: String,
    pub verdict: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub evidence_path: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceExport {
    pub task_id: String,
    pub path: String,
    pub files: Vec<String>,
    pub exported_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifierVerdict {
    pub id: String,
    pub task_id: String,
    pub verifier_worker_id: String,
    pub verifier_member_id: String,
    pub verifier_name: String,
    pub session_id: String,
    pub commit_sha: String,
    pub outcome: String,
    pub summary: String,
    pub evidence_ids: Vec<String>,
    pub evidence_paths: Vec<String>,
    pub unresolved: Vec<String>,
    pub created_at: u64,
}
