import type {
  AgentEvent, AgentProfile, Bootstrap, CreateSessionInput, CreateTaskInput,
  EvidenceExport, ManagerPlan, PairingInvite, ProjectSnapshot, RoleTemplate, Session, Task, TeamMember, TeamView, VerificationEvidenceSummary, VerifierVerdict, WorktreeDiff,
} from "./types";

type Unlisten = () => void;
interface TauriGlobal {
  core: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<Unlisten> };
}

declare global {
  interface Window { __TAURI__?: TauriGlobal }
}

function tauri(): TauriGlobal {
  if (!window.__TAURI__) throw new Error("请通过 KittyBro 桌面应用打开此界面");
  return window.__TAURI__;
}

export const isDesktop = () => Boolean(window.__TAURI__);
export const api = {
  bootstrap: () => tauri().core.invoke<Bootstrap>("bootstrap"),
  openProject: (path: string) => tauri().core.invoke<ProjectSnapshot>("open_project", { path }),
  listRecentProjects: () => tauri().core.invoke<import("./types").RecentProject[]>("list_recent_projects"),
  listAgents: () => tauri().core.invoke<AgentProfile[]>("list_agents"),
  createPairingInvite: (workerName?: string, toolName?: string) =>
    tauri().core.invoke<PairingInvite>("create_pairing_invite", { workerName, toolName }),
  pairingInviteStatus: (code: string) => tauri().core.invoke<Record<string, any>>("pairing_invite_status", { code }),
  removeMember: (memberId: string) => tauri().core.invoke<Record<string, any>>("remove_member", { memberId }),
  listTeam: () => tauri().core.invoke<TeamView>("list_team"),
  updateMemberIdentity: (input: { memberId: string; displayName: string; avatarEmoji?: string | null; avatarDataUrl?: string | null; accent: string }) =>
    tauri().core.invoke<TeamMember>("update_member_identity", { input }),
  assignMemberRole: (memberId: string, roleId?: string | null) =>
    tauri().core.invoke<TeamMember>("assign_member_role", { input: { memberId, roleId } }),
  setMemberSelfEdit: (memberId: string, enabled: boolean) =>
    tauri().core.invoke<TeamMember>("set_member_self_edit", { memberId, enabled }),
  createRole: (input: { title: string; shortTitle: string; mission: string; capabilities: string[]; outOfScope: string[] }) =>
    tauri().core.invoke<RoleTemplate>("create_role", { input }),
  replaceRoleAgent: (roleId: string, memberId: string) =>
    tauri().core.invoke<TeamMember>("replace_role_agent", { input: { roleId, memberId } }),
  listPlans: (taskId: string) => tauri().core.invoke<ManagerPlan[]>("list_plans", { taskId }),
  decidePlan: (planId: string, approve: boolean) => tauri().core.invoke<ManagerPlan>("decide_plan", { planId, approve }),
  cancelPlan: (planId: string, reason: string) => tauri().core.invoke<ManagerPlan>("cancel_plan", { planId, reason }),
  reassignPlanStep: (planId: string, stepIndex: number, roleId: string) => tauri().core.invoke<ManagerPlan>("reassign_plan_step", { planId, stepIndex, roleId }),
  embeddedStatus: () => tauri().core.invoke<Record<string, unknown>>("embedded_status"),
  embeddedTool: (command: string, args: Record<string, unknown>) => tauri().core.invoke<Record<string, unknown>>("embedded_tool", { command, args }),
  openToolPanel: (sessionId: string, tool: string, params?: Record<string, unknown>) => tauri().core.invoke<AgentEvent>("open_tool_panel", { sessionId, tool, params: params || {} }),
  panelTool: (key: string, command: string, args?: Record<string, unknown>) => tauri().core.invoke<Record<string, unknown>>("panel_tool", { key, command, args: args || {} }),
  panelClose: (key: string) => tauri().core.invoke<void>("panel_close", { key }),
  runProjectCommand: (projectRoot: string, command: string) => tauri().core.invoke<Record<string, unknown>>("run_project_command", { projectRoot, command }),
  readProjectTextFile: (projectRoot: string, relativePath: string) => tauri().core.invoke<Record<string, unknown>>("read_project_text_file", { projectRoot, relativePath }),
  memoryCall: (action: string, args?: Record<string, unknown>) => tauri().core.invoke<Record<string, any>>("memory_call", { action, args: args || {} }),
  readProjectImage: (projectRoot: string, relativePath: string) => tauri().core.invoke<Record<string, any>>("read_project_image", { projectRoot, relativePath }),
  prepareWorktree: (taskId: string) => tauri().core.invoke<Task>("prepare_worktree", { taskId }),
  workspaceDiff: (taskId: string) => tauri().core.invoke<WorktreeDiff>("workspace_diff", { taskId }),
  discardWorktree: (taskId: string) => tauri().core.invoke<Task>("discard_worktree", { taskId }),
  listVerdicts: (taskId: string) => tauri().core.invoke<VerifierVerdict[]>("list_verdicts", { taskId }),
  reviewTask: (taskId: string, decision: string, note: string) => tauri().core.invoke<Task>("review_task", { taskId, decision, note }),
  publishReviewBranch: (taskId: string, branchName: string) => tauri().core.invoke<Task>("publish_review_branch", { taskId, branchName }),
  listEvidence: (taskId: string) => tauri().core.invoke<VerificationEvidenceSummary[]>("list_evidence", { taskId }),
  exportEvidence: (taskId: string) => tauri().core.invoke<EvidenceExport>("export_evidence", { taskId }),
  createTask: (input: CreateTaskInput) => tauri().core.invoke<Task>("create_task", { input }),
  listTasks: (projectRoot: string) => tauri().core.invoke<Task[]>("list_tasks", { projectRoot }),
  createSession: (input: CreateSessionInput) => tauri().core.invoke<Session>("create_session", { input }),
  listSessions: (projectRoot: string) => tauri().core.invoke<Session[]>("list_sessions", { projectRoot }),
  sendMessage: (sessionId: string, text: string) =>
    tauri().core.invoke<void>("send_message", { input: { sessionId, text } }),
  cancelSession: (sessionId: string) => tauri().core.invoke<boolean>("cancel_session", { sessionId }),
  listEvents: (sessionId: string, afterSeq?: number) =>
    tauri().core.invoke<AgentEvent[]>("list_events", { sessionId, afterSeq }),
  onEvents: (handler: (events: AgentEvent[]) => void) =>
    tauri().event.listen<AgentEvent[]>("kittybro://events", (event) => handler(event.payload)),
  pickProjectFolder: () => tauri().core.invoke<string | null>("pick_project_folder"),
  copyToClipboard: (text: string) => tauri().core.invoke<void>("copy_to_clipboard", { text }),
  onProjectDrop: (handler: (paths: string[]) => void) =>
    tauri().event.listen<string[]>("kittybro://project-drop", (event) => handler(event.payload)),
  onProjectDrag: (handler: (active: boolean) => void) =>
    tauri().event.listen<boolean>("kittybro://project-drag", (event) => handler(event.payload)),
};
