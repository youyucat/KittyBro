export interface ArtifactInfo {
  path: string;
  absPath?: string;
  size: number;
  mtime: number;
  ext: string;
}

export interface ToolchainMap {
  keil?: string;
  cmake?: string;
  armGcc?: string;
  pio?: string;
  idf?: string;
  west?: string;
  make?: string;
  ninja?: string;
  [k: string]: string | undefined;
}

export interface ProjectProfile {
  dir: string;
  name: string;
  kind: string;
  kindLabel: string;
  mcu: string;
  mcuSource?: string;
  flashKb: number | null;
  ramKb: number | null;
  buildCommand: string;
  buildHint: string;
  flashCommand?: string;
  markers: string[];
  serial: { port: string; baud: number };
  toolchains: ToolchainMap;
  agentsMd: boolean;
  skillCount: number;
  notes: string;
  updatedAt?: string;
  detectedAt?: string;
  artifacts: ArtifactInfo[];
}

export interface RecentProject {
  dir: string;
  name: string;
  kind: string;
  kindLabel: string;
  mcu: string;
}

export interface ModelProfileView {
  id: string;
  label: string;
  model: string;
  baseUrl: string;
  apiKeySet: boolean;
  apiKeyHint: string;
  active: boolean;
  reasoningEffort?: string;
  contextLength?: number;
}

export type PermissionLevel = 'readonly' | 'safe' | 'full';

export interface AgentConfigPublic {
  baseUrl: string;
  model: string;
  apiKeySet: boolean;
  apiKeyHint: string;
  temperature: number;
  maxSteps: number;
  permission: PermissionLevel;
  reasoningEffort?: string;
  contextLength?: number;
  models: ModelProfileView[];
  activeModelId: string;
  localEndpoint: boolean;
  ready: boolean;
  configPath: string;
}

export interface ChatMessage {
  id: number;
  ts: number;
  role: 'user' | 'assistant' | 'system' | 'reasoning' | 'memory';
  text: string;
  /** 属于第几步（推理块/过程说明） */
  step?: number;
  /** 伴随工具调用的过程说明，不是最终回答 */
  intermediate?: boolean;
}

export interface AgentEvent {
  id: number;
  ts: number;
  tool: string;
  args: Record<string, any>;
  ok: boolean;
  status?: 'running' | 'done';
  interrupted?: boolean;
  duration_ms: number;
  summary: string;
  result?: any;
}

export interface SessionSummary {
  id: string;
  title: string;
  projectDir?: string;
  createdAt: number;
  updatedAt: number;
  pinned?: boolean;
  archived?: boolean;
  messageCount: number;
  toolCount: number;
}

export interface SessionStats {
  runs: number;
  steps: number;
  toolCalls: number;
  modelMs: number;
  outputTokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_cache_hit_tokens: number;
  contextTokens?: number;
  usageEstimated?: boolean;
  /** 旧版本只保存了最近一轮统计，迁移后标记（历史未记录轮次不含在内） */
  migratedFromLastRun?: boolean;
  updatedAt?: number;
}

export interface SessionFull extends SessionSummary {
  messages: ChatMessage[];
  events: AgentEvent[];
  plan?: PlanStep[];
  compactedAt?: number;
  lastStats?: RunStats | null;
  sessionStats?: SessionStats | null;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  tool: string;
  args: Record<string, any>;
  risk: string;
  summary: string;
  timeout_ms?: number;
}

export interface UserQuestionOption {
  label: string;
  description?: string;
}

export interface UserQuestion {
  question: string;
  header?: string;
  options: UserQuestionOption[];
  multiSelect?: boolean;
}

export interface UserQuestionRequest {
  id: string;
  sessionId: string;
  questions: UserQuestion[];
  timeout_ms?: number;
}

export interface UserQuestionAnswer {
  selected: string[];
  custom?: string;
}

export interface AccountView {
  connected: boolean;
  authMethod?: string;
  login: string;
  name: string;
  avatarUrl: string;
  email: string;
  htmlUrl: string;
  githubId?: number | null;
  connectedAt?: number | null;
  hasClientId: boolean;
  clientId: string;
  hasClientSecret?: boolean;
  oauthReady?: boolean;
  envClientId?: boolean;
  builtInClientId?: boolean;
  lastLogin?: { login: string; name?: string; avatarUrl?: string } | null;
}

export interface WallpaperSettings {
  enabled: boolean;
  configured?: boolean;
  exists?: boolean;
  kind: 'image' | 'video' | 'web';
  name: string;
  path: string;
  url: string;
  opacity: number;
  blur: number;
  dim: number;
  surface: number;
  fit: 'cover' | 'contain' | 'fill' | 'smart';
  source?: string;
  limited?: boolean;
  sourceType?: string;
  autoContrast?: boolean;
  updatedAt?: number;
}

export interface WeWallpaperItem {
  id: string;
  title: string;
  type: string;
  source: string;
  projectDir: string;
  renderPath: string;
  renderKind: 'image' | 'video' | 'web';
  previewPath: string;
  url: string;
  previewUrl: string;
  limited?: boolean;
  animatedGif?: boolean;
  playable?: boolean;
  note?: string;
}

export interface GithubPrefs {
  gitName: string;
  gitEmail: string;
  cloneDir: string;
  defaultPrivate: boolean;
}

export interface GithubRepo {
  id: number;
  name: string;
  fullName: string;
  private: boolean;
  description: string;
  htmlUrl: string;
  cloneUrl: string;
  sshUrl?: string;
  defaultBranch: string;
  language: string;
  stars: number;
  forks?: number;
  updatedAt: string;
  pushedAt?: string;
  fork?: boolean;
  archived?: boolean;
  owner?: string;
}

export interface GithubProjectRemote {
  ok?: boolean;
  repo?: boolean;
  notGit?: boolean;
  hasOrigin?: boolean;
  isGithub?: boolean;
  owner?: string;
  name?: string;
  fullName?: string;
  htmlUrl?: string;
  private?: boolean | null;
  description?: string;
  defaultBranch?: string;
  stars?: number;
  branch?: string;
  remoteUrl?: string;
  dirty?: number;
  ahead?: number;
  behind?: number;
  hasUpstream?: boolean;
  metaOk?: boolean;
  error?: string;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  surface: 'kittybro' | 'dsh';
  dshCompat: string;
  enabled: boolean;
  dir: string;
  contributions: { skills: string; commands: string; mcpServers: Record<string, any>; hooks: any[]; wallpaper: string };
  assets: Array<{ name: string; path: string; kind: string; url: string; size?: number }>;
  note: string;
  dsh?: { inject?: string[]; engines?: string };
}

export interface PlanStep {
  id: string;
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface UserQuestionDonePayload {
  id: string;
  sessionId: string;
  answered: boolean;
  skipped?: boolean;
  reason?: string;
}

export interface SerialPortInfo {
  path: string;
  manufacturer?: string;
  friendlyName?: string;
}

export interface SerialLine {
  ts: number;
  dir: 'rx' | 'tx' | 'sys';
  text: string;
}

export interface SerialStatus {
  open: boolean;
  path: string;
  baud: number;
  buffered: number;
  logPath: string;
  bytesRx?: number;
  bytesTx?: number;
  dataBits?: number;
  stopBits?: number;
  parity?: string;
  flow?: string;
  dtr?: boolean;
  rts?: boolean;
  brk?: boolean;
}

export interface ProbeConfigInfo {
  interface: string;
  target: string;
  speed: number;
  source: string;
}

export interface ProbeStatus {
  running: boolean;
  ready: boolean;
  config?: ProbeConfigInfo | null;
  version?: string;
  error?: string;
  hint?: string;
  logTail?: string[];
}

export interface RttChannel {
  index: number;
  up: number;
  down: number;
}

export interface RttStatus {
  running: boolean;
  mode?: '' | 'software' | 'openocd';
  modeLabel?: string;
  address?: string;
  addressSource?: string;
  channel?: number;
  writeChannel?: number;
  channels: RttChannel[];
  buffered: number;
  bytesRx: number;
  bytesTx: number;
  error?: string;
  hint?: string;
}

export interface RttLine {
  ts: number;
  dir: 'rx' | 'tx' | 'sys';
  channel?: number;
  text: string;
}

export interface ElfSymbolBrief {
  name: string;
  addr: number;
  size: number;
}

export type SampleValueType = 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32' | 'f32';

export interface BuildResult {
  ok: boolean;
  exitCode: number | null;
  signal?: string | null;
  durationMs: number;
  errors: number;
  warnings: number;
  errorLines: string[];
  command: string;
  dir: string;
  kind?: string;
  tail: string[];
}

export interface BuildStatusPayload {
  running: boolean;
  startedAt?: number;
  command?: string;
  kind?: string;
  result?: BuildResult;
}

export interface SkillInfo {
  name: string;
  description: string;
  scope: 'builtin' | 'project';
  source?: 'builtin' | 'project' | 'both';
  hasBuiltin?: boolean;
  hasProject?: boolean;
  overridesBuiltin?: boolean;
  disabled?: boolean;
  platforms?: string[];
  mcu_family?: string[];
  peripherals?: string[];
  applies_when?: string;
  verified_on?: string;
  confidence?: string;
  version?: number;
}

export interface GuideInfo {
  ok?: boolean;
  project_dir: string | null;
  agents_md: { path: string; content: string } | null;
  contract: { path: string; content: string } | null;
  skills: SkillInfo[];
  builtin_contract: string;
  hint: string;
}

export interface RunUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_cache_hit_tokens?: number;
}

export interface RunStats {
  steps: number;
  toolCalls: number;
  cacheHits: number;
  savedChars: number;
  compactedChars: number;
  usage?: RunUsage;
  /** 服务未返回 usage 时为 true，表示 usage 为本地估算值 */
  usageEstimated?: boolean;
  /** 当前上下文占用（最近一次请求的 prompt_tokens，不是多步累计值） */
  contextTokens?: number;
  /** 输出 token 数（含推理 token，来自 usage.completion_tokens） */
  outputTokens?: number;
  /** 模型调用总耗时（毫秒，用于计算生成速度） */
  modelMs?: number;
  /** 生成速度（tokens / 秒） */
  tokensPerSec?: number;
}

export interface ModelUsageWindow {
  status: string;
  percentUsed: number;
  percentLeft: number;
  resetsAt?: string;
}

export interface ModelUsageResult {
  ok: boolean;
  unsupported?: boolean;
  endpoint?: string;
  error?: string;
  windows?: {
    rolling?: ModelUsageWindow | null;
    weekly?: ModelUsageWindow | null;
    monthly?: ModelUsageWindow | null;
  };
}

export interface AgentProgressPayload {
  sessionId: string;
  runId: number;
  step?: number;
  tokens?: number;
  tokensPerSec?: number;
  elapsedMs?: number;
}

export interface AgentStatusPayload {
  sessionId: string;
  runId?: number;
  state: 'thinking' | 'waiting_approval' | 'done' | 'error';
  step?: number;
  tool?: string;
  text?: string;
  note?: string;
  error?: string;
  aborted?: boolean;
  stats?: RunStats;
}

export type MainView = 'agent' | 'plugins' | 'project' | 'device' | 'build' | 'skills' | 'scope' | 'memory' | 'rtt' | 'scripts';

export interface ProbeStartOpts {
  interface?: string;
  target?: string;
  openocd_cfg?: string;
  speed?: number;
  timeout_ms?: number;
  force?: boolean;
}

export interface RttStartOpts {
  address?: string;
  size?: number;
  channel?: number;
  write_channel?: number;
  mode?: 'auto' | 'openocd' | 'software';
  auto_scan?: boolean;
}

export interface RemoteModel {
  id: string;
  name: string;
  description?: string;
  type?: string;
  provider?: string;
  context?: number | null;
  maxOutput?: number | null;
  tools?: boolean;
  reasoning?: boolean;
  inputModalities?: string[];
  priceIn?: number;
  priceOut?: number;
}

export interface DebugScriptMeta {
  id: string;
  name: string;
  category: string;
  categoryLabel: string;
  language: string;
  tool: string;
  filename: string;
  description: string;
  usage: string;
  lines: number;
}

export interface DebugScript extends DebugScriptMeta {
  content: string;
}

export interface EmbedCtx {
  view: MainView;
  setView: (v: MainView) => void;
  project: ProjectProfile | null;
  recent: RecentProject[];
  sessions: SessionSummary[];
  activeId: string;
  session: SessionFull | null;
  agentCfg: AgentConfigPublic | null;
  account: AccountView | null;
  streaming: { runId: number; text: string } | null;
  agentStatus: AgentStatusPayload | null;
  running: boolean;
  approval: ApprovalRequest | null;
  build: { running: boolean; output: string[]; result: BuildResult | null; startedAt: number | null; kind: string | null };
  serialStatus: SerialStatus;
  serialLines: SerialLine[];
  probe: ProbeStatus;
  rtt: RttStatus;
  rttLines: RttLine[];
  modelMenuSeq: number;
  openModelMenu: () => void;
  toast: (msg: string) => void;
  openProject: () => Promise<void>;
  openCloneDialog: () => void;
  openAccountDialog: () => void;
  openGithubDialog: () => void;
  openWallpaperDialog: () => void;
  openSettingsDialog: () => void;
  openRecent: (dir: string) => Promise<void>;
  redetectProject: () => Promise<void>;
  updateProject: (patch: Record<string, any>, silent?: boolean) => Promise<void>;
  refreshProject: () => Promise<void>;
  initProtocol: (force?: boolean) => Promise<void>;
  compactSession: () => Promise<void>;
  newSession: (projectDir?: string) => Promise<void>;
  selectSession: (id: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  clearSession: () => Promise<void>;
  renameSession: (id: string, title: string) => Promise<boolean>;
  duplicateSession: (id: string) => Promise<void>;
  setSessionFlags: (id: string, flags: { pinned?: boolean; archived?: boolean }) => Promise<void>;
  sendMessage: (text: string) => Promise<void>;
  stopAgent: () => Promise<void>;
  respondApproval: (allow: boolean) => Promise<void>;
  saveAgentConfig: (patch: Record<string, any>, successMsg?: string) => Promise<void>;
  /** Git 分支 / worktree（仅新建任务输入框顶部使用） */
  gitUi?: any;
  switchGitBranch?: (branch: string) => Promise<void>;
  toggleWorktree?: (checked: boolean) => Promise<void>;
  openNewBranchDialog?: () => void;
  buildStart: () => Promise<void>;
  flashStart: () => Promise<void>;
  buildFlashStart: () => Promise<void>;
  runProjectAction: (dir: string, mode: 'build' | 'flash' | 'build_flash') => Promise<void>;
  buildStop: () => Promise<void>;
  buildClear: () => void;
  serialOpen: (port: string, baud: number, opts?: { dataBits?: number; stopBits?: number; parity?: string; flow?: string }) => Promise<void>;
  serialClose: () => Promise<void>;
  serialSend: (text: string, opts?: { eol?: string; hex?: boolean }) => Promise<void>;
  serialClear: () => Promise<void>;

  probeStart: (opts?: ProbeStartOpts) => Promise<{ ok: boolean; error?: string; hint?: string; config?: ProbeConfigInfo | null }>;
  probeStop: () => Promise<void>;
  probeControl: (action: 'halt' | 'resume' | 'reset_run' | 'reset_halt') => Promise<{ ok: boolean; error?: string }>;
  rttStart: (opts?: RttStartOpts) => Promise<{ ok: boolean; error?: string; hint?: string; note?: string }>;
  rttStop: () => Promise<void>;
  rttWrite: (text: string, eol?: string) => Promise<{ ok: boolean; error?: string }>;
  rttClear: () => Promise<void>;
}
