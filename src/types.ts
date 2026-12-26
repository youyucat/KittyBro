export interface RecentProject {
  path: string;
  name: string;
  kind: string;
  branch?: string | null;
  lastOpenedAt: number;
}

export interface ProfileInfo { name: string; source: string }
export interface ImportedTask {
  id: string; scope: string; title: string; status: string; owner?: string | null;
  branch?: string | null; next?: string | null; goal?: string | null;
  verification: string[]; sourceFormat: string;
}
export interface ImportedContract {
  id: string; goal: string; risk: string; allowedFiles: number;
  acceptance?: string | null; sourceFormat: string;
}
export interface ProjectSnapshot {
  name: string; root: string; kind: string; branch?: string | null; head?: string | null;
  profile: string; capabilities: string[]; profiles: ProfileInfo[];
  importedTasks: ImportedTask[]; importedContracts: ImportedContract[]; docs: string[]; highlights?: string[];
  skillCount: number; warnings: string[]; scannedAt: number; scanMs: number;
}
export interface Task {
  id: string; projectRoot: string; title: string; goal: string; role: string;
  roleId?: string | null; assignedMemberId?: string | null; managerSessionId?: string | null;
  dispatchReason?: string | null; profile: string;
  budgetSecs?: number | null; deadlineAt?: number | null;
  worktreePath?: string | null; baseSha?: string | null; baseBranch?: string | null;
  frozenCommit?: string | null; frozenPatch?: string | null; frozenSha?: string | null; frozenAt?: number | null;
  reviewStatus?: string | null; reviewNote?: string | null; reviewedAt?: number | null;
  reworkCount?: number; lastReworkVerdictId?: string | null;
  reviewBranch?: string | null; reviewBranchCreatedAt?: number | null;
  awaitingReverify?: boolean; lastAutoReverifySessionId?: string | null;
  maxRework?: number; retryExhausted?: boolean;
  status: string; sessionId?: string | null; createdAt: number; updatedAt: number;
}
export interface Session {
  id: string; projectRoot: string; taskId?: string | null; title: string; agentId: string; memberId?: string | null;
  kind?: string | null; goal?: string | null; roleId?: string | null; roleTitle?: string | null;
  budgetSecs?: number | null; deadlineAt?: number | null;
  writeEnabled?: boolean; workspacePath?: string | null;
  status: string; createdAt: number; updatedAt: number;
}
export interface AgentProfile {
  id: string; name: string; kind: string; available: boolean; path?: string | null;
  description: string; safety: string;
}
export interface AgentEvent {
  seq: number; sessionId: string; tsMs: number; kind: string; role?: string | null;
  text?: string | null; data?: unknown;
}
export interface Bootstrap {
  recentProjects: RecentProject[]; defaultProject?: ProjectSnapshot | null; agents: AgentProfile[];
}
export interface CreateTaskInput {
  projectRoot: string; title: string; goal?: string; role?: string; profile?: string;
}
export interface CreateSessionInput {
  projectRoot: string; taskId?: string; agentId?: string; title?: string;
}
export interface PairingInvite {
  code: string; workerName: string; toolName: string; expiresAt: number;
  dataDir: string; cliPath: string; command: string; prompt: string; scope: string;
}
export interface TeamMember {
  id: string; displayName: string; avatarEmoji?: string | null; avatarDataUrl?: string | null;
  accent: string; agentId: string; tool: string; connectionMode: string; managed: boolean;
  roleId?: string | null; roleTitle?: string | null; selfEditIdentity: boolean; status: string;
  createdAt: number; updatedAt: number;
}
export interface RoleTemplate {
  id: string; title: string; shortTitle: string; mission: string;
  outOfScope: string[]; capabilities: string[]; custom?: boolean;
}
export interface TeamView { members: TeamMember[]; roles: RoleTemplate[]; managerMemberId?: string | null }
export interface PlanStep {
  roleId: string; title: string; goal: string; acceptance?: string | null; reason?: string | null; dependsOn?: number[];
}
export interface ManagerPlan {
  id: string; taskId: string; managerSessionId: string; managerWorkerId: string;
  title: string; summary: string; steps: PlanStep[]; status: string;
  error?: string | null; createdAt: number; updatedAt: number; decidedAt?: number | null;
  stepStatuses?: string[]; stepSessionIds?: (string | null)[];
}
export interface WorktreeFile { status: string; path: string }
export interface WorktreeDiff {
  taskId: string; path: string; baseSha: string; baseBranch: string; status: string;
  files: WorktreeFile[]; diff: string; truncated: boolean;
}
export interface VerifierVerdict {
  id: string; taskId: string; verifierWorkerId: string; verifierMemberId: string; verifierName: string;
  sessionId: string; commitSha: string; outcome: string; summary: string; evidenceIds: string[];
  evidencePaths: string[]; unresolved: string[]; createdAt: number;
}
export interface VerificationEvidenceSummary {
  id: string; taskId: string; sessionId: string; sessionTitle?: string | null; memberId: string; memberName?: string | null;
  adapterId: string; adapterTitle: string; commitSha: string; verdict: string; exitCode?: number | null; timedOut: boolean;
  durationMs: number; evidencePath: string; createdAt: number;
}
export interface EvidenceExport {
  taskId: string; path: string; files: string[]; exportedAt: number;
}
