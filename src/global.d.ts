import type {
  AgentConfigPublic, AgentEvent, AgentStatusPayload, ApprovalRequest, UserQuestionAnswer, UserQuestionRequest, UserQuestionDonePayload, PlanStep, AccountView, WallpaperSettings, WeWallpaperItem, PluginInfo, BuildResult, BuildStatusPayload,
  GithubPrefs, GithubRepo, GithubProjectRemote,
  AgentProgressPayload, ChatMessage, DebugScript, DebugScriptMeta, ElfSymbolBrief, GuideInfo, ModelUsageResult, ProbeConfigInfo, ProbeStartOpts, ProbeStatus, ProjectProfile, RecentProject, RemoteModel,
  RttLine, RttStartOpts, RttStatus, SerialLine, SerialPortInfo, SerialStatus,
  SessionFull, SessionSummary, SkillInfo,
} from './lib/types';

export {};

declare global {
  interface Window {
    api: {
      platform: string;
      windowMinimize: () => Promise<{ ok: boolean; error?: string }>;
      windowMaximizeToggle: () => Promise<{ ok: boolean; maximized?: boolean; error?: string }>;
      windowClose: () => Promise<{ ok: boolean; error?: string }>;
      windowIsMaximized: () => Promise<{ ok: boolean; maximized: boolean }>;
      onWindowMaximized: (cb: (p: { maximized: boolean }) => void) => () => void;
      mcpStatus: () => Promise<{ ok: boolean; started?: boolean; config?: string; error?: string; servers?: Array<{ name: string; status: string; tools: number; error?: string }> }>;
      engineInfo: () => Promise<{ available: boolean; path: string; platform: string; arch: string }>;
      projectCurrent: () => Promise<ProjectProfile | null>;
      projectPickDialog: () => Promise<{ ok: boolean; canceled?: boolean; dir?: string; defaultName?: string }>;
      projectImport: (dir: string, name: string) => Promise<{ ok: boolean; project?: ProjectProfile; error?: string }>;
      projectOpenDialog: () => Promise<{ ok: boolean; canceled?: boolean; project?: ProjectProfile; error?: string }>;
      projectOpen: (dir: string) => Promise<{ ok: boolean; project?: ProjectProfile; error?: string }>;
      projectClone: (url: string, name?: string) => Promise<{ ok: boolean; project?: ProjectProfile; dir?: string; repo?: string; error?: string }>;
      gitWorkspaceInfo: () => Promise<any>;
      gitSwitchBranch: (branch: string) => Promise<{ ok: boolean; branch?: string; error?: string; workspace?: any }>;
      gitCreateBranch: (name: string) => Promise<{ ok: boolean; branch?: string; error?: string; workspace?: any }>;
      gitWorktreeEnsure: (branch: string) => Promise<{ ok: boolean; dir?: string; branch?: string; existing?: boolean; project?: ProjectProfile; error?: string }>;
      gitWorktreeMain: () => Promise<{ ok: boolean; dir?: string; project?: ProjectProfile; error?: string }>;
      projectRecent: () => Promise<RecentProject[]>;
      projectRemoveRecent: (dir: string) => Promise<{ ok: boolean; recent?: RecentProject[]; error?: string }>;
      onRecentChanged: (cb: (recent: RecentProject[]) => void) => () => void;
      projectRedetect: () => Promise<{ ok: boolean; project?: ProjectProfile; error?: string }>;
      projectUpdate: (patch: Partial<Pick<ProjectProfile, 'name' | 'mcu' | 'buildCommand' | 'flashCommand' | 'notes'> & { serial?: Partial<ProjectProfile['serial']> }>) => Promise<{ ok: boolean; project?: ProjectProfile; error?: string }>;
      projectRefresh: () => Promise<ProjectProfile | null>;
      projectInitProtocol: (force?: boolean) => Promise<{ ok: boolean; written?: string[]; skipped?: string[]; project?: ProjectProfile; error?: string }>;
      projectFiles: () => Promise<{ ok: boolean; dir?: string; files: string[] }>;
      projectReadFile: (path: string) => Promise<{ ok: boolean; path?: string; absPath?: string; content?: string; size?: number; truncated?: boolean; mtime?: number; error?: string }>;
      onProjectChanged: (cb: (p: ProjectProfile | null) => void) => () => void;
      openPath: (p: string) => Promise<{ ok: boolean; error?: string }>;
      revealPath: (p: string) => Promise<{ ok: boolean; error?: string }>;

      buildStart: () => Promise<{ ok: boolean; started?: boolean; command?: string; error?: string }>;
      pipelineStart: (mode: 'build' | 'flash' | 'build_flash') => Promise<{ ok: boolean; started?: boolean; error?: string; kind?: string }>;
      buildStop: () => Promise<{ ok: boolean; error?: string }>;
      buildState: () => Promise<{ running: boolean; lastResult: BuildResult | null; log: string[]; command?: string; kind?: string }>;
      toolchainOptions: () => Promise<{
        ok: boolean;
        build: { key: string; label: string; available: boolean; command: string; note?: string; auto?: boolean; custom?: boolean; tool?: string }[];
        flash: { key: string; label: string; available: boolean; command: string; note?: string; auto?: boolean; custom?: boolean; tool?: string }[];
        detected?: { build?: { tool?: string; command?: string }; flash?: { tool?: string; command?: string } };
        error?: string;
      }>;
      onBuildOutput: (cb: (payload: { line: string; stream: string }) => void) => () => void;
      onBuildStatus: (cb: (payload: BuildStatusPayload) => void) => () => void;

      serialList: () => Promise<{ ports: SerialPortInfo[]; error?: string }>;
      serialOpen: (port: string, baud: number, opts?: { dataBits?: number; stopBits?: number; parity?: string; flow?: string }) => Promise<{ ok: boolean; path?: string; baud?: number; error?: string }>;
      serialSignals: (patch: { dtr?: boolean; rts?: boolean; brk?: boolean }) => Promise<{ ok: boolean; error?: string }>;
      serialClose: () => Promise<{ ok: boolean }>;
      serialWrite: (text: string, opts?: { eol?: string; hex?: boolean }) => Promise<{ ok: boolean; sent?: string; error?: string }>;
      serialRecent: (lines?: number) => Promise<{ lines: SerialLine[]; total_buffered: number }>;
      serialClear: () => Promise<{ ok: boolean }>;
      onSerialLine: (cb: (line: SerialLine) => void) => () => void;
      onSerialLines: (cb: (lines: SerialLine[]) => void) => () => void;
      onSerialBytes: (cb: (payload: { ts: number; base64: string }) => void) => () => void;
      onSerialStatus: (cb: (status: SerialStatus) => void) => () => void;

      probeStatus: () => Promise<ProbeStatus>;
      probePlan: (opts?: { interface?: string; target?: string; openocd_cfg?: string }) => Promise<{ ok: boolean; config?: ProbeConfigInfo; error?: string; hint?: string }>;
      probeStart: (opts?: ProbeStartOpts) => Promise<{ ok: boolean; error?: string; hint?: string }>;
      probeStop: () => Promise<{ ok: boolean }>;
      debugControl: (action: string) => Promise<{ ok: boolean; error?: string }>;
      debugRegisters: () => Promise<{ ok: boolean; registers: { name: string; value: number; hex: string }[]; error?: string }>;
      debugReadMem: (opts: { address?: string; symbol?: string; offset?: number; width?: 8 | 16 | 32; count?: number }) => Promise<{ ok: boolean; address?: string; width?: number; count?: number; values?: number[]; error?: string }>;
      debugWriteMem: (opts: { address?: string; symbol?: string; offset?: number; width?: 8 | 16 | 32; values: number[] }) => Promise<{ ok: boolean; address?: string; width?: number; readback?: number[]; verified?: boolean; error?: string }>;
      debugSymbols: (query?: string) => Promise<{ ok: boolean; symbols: ElfSymbolBrief[]; total?: number; path?: string; error?: string }>;
      debugSample: (items: { key: string | number; address: number; type?: string }[]) => Promise<{ ok: boolean; values: Record<string, number>; error?: string }>;
      onProbeStatus: (cb: (st: ProbeStatus) => void) => () => void;

      rttStatus: () => Promise<RttStatus>;
      debugScriptsList: () => Promise<{ scripts: DebugScriptMeta[] }>;
      debugScriptGet: (id: string) => Promise<DebugScript | null>;
      debugScriptSave: (id: string) => Promise<{ ok: boolean; path?: string; filename?: string; error?: string }>;
      rttStart: (opts?: RttStartOpts) => Promise<{ ok: boolean; error?: string; hint?: string; note?: string }>;
      rttStop: () => Promise<{ ok: boolean }>;
      rttWrite: (text: string, eol?: string) => Promise<{ ok: boolean; error?: string; sent?: string }>;
      rttRecent: (lines?: number) => Promise<{ ok: boolean; lines: RttLine[]; total_buffered: number }>;
      rttClear: () => Promise<{ ok: boolean }>;
      onRttLine: (cb: (line: RttLine) => void) => () => void;
      onRttLines: (cb: (lines: RttLine[]) => void) => () => void;
      onRttStatus: (cb: (st: RttStatus) => void) => () => void;

      skillsList: () => Promise<{ skills: SkillInfo[] }>;
      skillRead: (name: string) => Promise<{ ok: boolean; name?: string; scope?: string; description?: string; content?: string; error?: string }>;
      skillsToggle: (name: string, enabled: boolean) => Promise<{ ok: boolean; skills?: SkillInfo[]; error?: string }>;
      onSkillsChanged: (cb: (payload: { skills: SkillInfo[] }) => void) => () => void;
      guideGet: () => Promise<GuideInfo>;

      agentConfigGet: () => Promise<AgentConfigPublic>;
      agentConfigSet: (patch: Record<string, any>) => Promise<AgentConfigPublic>;
      modelsFetch: (opts: { baseUrl: string; apiKey?: string; modelId?: string }) => Promise<{ ok: boolean; endpoint?: string; count?: number; models?: RemoteModel[]; error?: string; tried?: { url: string; error: string }[] }>;
      modelsUsage: (opts?: { baseUrl?: string; apiKey?: string; modelId?: string }) => Promise<ModelUsageResult>;
      modelsTest: (opts: { baseUrl: string; model: string; apiKey?: string; modelId?: string }) => Promise<{ ok: boolean; ms?: number; reply?: string; error?: string }>;
      onAgentConfig: (cb: (cfg: AgentConfigPublic) => void) => () => void;

      sessionsList: () => Promise<{ sessions: SessionSummary[]; activeId: string }>;
      sessionCreate: (projectDir?: string) => Promise<{ ok: boolean; session: SessionFull; sessions: SessionSummary[]; activeId: string }>;
      sessionGet: (id: string) => Promise<SessionFull | null>;
      sessionDelete: (id: string) => Promise<{ ok: boolean; sessions: SessionSummary[]; activeId: string }>;
      sessionClear: (id: string) => Promise<{ ok: boolean; error?: string }>;
      sessionRename: (id: string, title: string) => Promise<{ ok: boolean; title?: string; sessions?: SessionSummary[]; error?: string }>;
      sessionDuplicate: (id: string) => Promise<{ ok: boolean; session?: SessionFull; sessions?: SessionSummary[]; activeId?: string; error?: string }>;
      sessionSetFlags: (id: string, flags: { pinned?: boolean; archived?: boolean }) => Promise<{ ok: boolean; sessions?: SessionSummary[]; error?: string }>;
      sessionCompact: (id: string) => Promise<{ ok: boolean; summary?: string; chars?: number; memoryId?: number; error?: string }>;
      memoryList: () => Promise<{ ok: boolean; user: { entries: Array<{ id: string; category: string; text: string; updatedAt: number }>; total: number; file: string }; project: { entries: Array<{ id: string; category: string; text: string; updatedAt: number }>; total: number; file: string; dir?: string }; error?: string }>;
      memoryDelete: (scope: 'user' | 'project', id: string) => Promise<{ ok: boolean; error?: string }>;
      agentRun: (sessionId: string, text: string) => Promise<{ ok: boolean; error?: string; text?: string; aborted?: boolean; steps?: number }>;
      agentAbort: () => Promise<{ ok: boolean }>;
      agentApprovalRespond: (id: string, allow: boolean) => Promise<{ ok: boolean }>;
      agentQuestionRespond: (id: string, answers: UserQuestionAnswer[]) => Promise<{ ok: boolean }>;

      onSessionMessage: (cb: (payload: { sessionId: string; message: ChatMessage; title: string; updatedAt: number }) => void) => () => void;
      onSessionEvent: (cb: (payload: { sessionId: string; event: AgentEvent }) => void) => () => void;
      onSessionCleared: (cb: (payload: { sessionId: string; sessions: SessionSummary[] }) => void) => () => void;
      onSessionsActive: (cb: (payload: { activeId: string }) => void) => () => void;
      onSessionsRefreshed: (cb: (payload: { sessions: SessionSummary[] }) => void) => () => void;
      onAgentDelta: (cb: (payload: { sessionId: string; runId: number; delta: string }) => void) => () => void;
      onAgentReasoning: (cb: (payload: { sessionId: string; runId: number; delta: string }) => void) => () => void;
      onAgentProgress: (cb: (payload: AgentProgressPayload) => void) => () => void;
      onAgentStatus: (cb: (payload: AgentStatusPayload) => void) => () => void;
      onAgentApproval: (cb: (req: ApprovalRequest) => void) => () => void;
      onAgentApprovalDone: (cb: (payload: { id: string; sessionId: string; allowed: boolean; reason?: string }) => void) => () => void;
      onAgentQuestion: (cb: (req: UserQuestionRequest) => void) => () => void;
      onAgentQuestionDone: (cb: (payload: UserQuestionDonePayload) => void) => () => void;
      onSessionPlan: (cb: (payload: { sessionId: string; plan: PlanStep[] }) => void) => () => void;
      commandsList: () => Promise<{ ok: boolean; commands: Array<{ key: string; title: string; description: string; body: string; source?: string }>; error?: string }>;
      /* 固件引擎（dsh-firmware 移植层） */
      fwInfo: () => Promise<{ ok: boolean; loaded?: boolean; error?: string; root?: string; toolCount?: number; providers?: Array<{ id: string; displayName: string; description: string; capabilities: string[] }> }>;
      fwTools: () => Promise<{ ok: boolean; tools: Array<{ name: string; description: string; risk: string }>; error?: string }>;
      fwTool: (name: string, args?: Record<string, unknown>) => Promise<{ ok: boolean; text?: string; value?: unknown; error?: string }>;
      fwJobs: (id?: string) => Promise<{ ok: boolean; jobs?: Array<{ id: string; kind: string; label: string; status: string; detail: string; startedAt: number; endedAt: number; cancellable: boolean; log_tail: string }>; job?: Record<string, unknown>; error?: string }>;
      fwJobCancel: (id: string, reason?: string) => Promise<{ ok: boolean; error?: string }>;
      onFwJob: (cb: (payload: { type: string; id: string; text?: string; status?: string; detail?: string }) => void) => () => void;
      accountGet: () => Promise<{ ok: boolean; account?: AccountView; error?: string }>;
      accountSetClientId: (clientId: string) => Promise<{ ok: boolean; account?: AccountView; error?: string }>;
      accountSetOAuth: (clientId: string, clientSecret: string) => Promise<{ ok: boolean; account?: AccountView; error?: string }>;
      accountWebStart: () => Promise<{ ok: boolean; flowId?: string; authUrl?: string; redirectUri?: string; error?: string }>;
      accountWebPoll: (flowId: string) => Promise<{ ok: boolean; status?: string; account?: AccountView; error?: string }>;
      accountWebCancel: (flowId: string) => Promise<{ ok: boolean }>;
      accountGithubStart: () => Promise<{ ok: boolean; flowId?: string; user_code?: string; verification_uri?: string; expires_in?: number; interval?: number; error?: string }>;
      accountGithubPoll: (flowId: string) => Promise<{ ok: boolean; status?: string; account?: AccountView; error?: string; interval?: number }>;
      accountGithubCancel: (flowId: string) => Promise<{ ok: boolean }>;
      accountLoginPat: (token: string) => Promise<{ ok: boolean; account?: AccountView; error?: string }>;
      accountRefresh: () => Promise<{ ok: boolean; account?: AccountView; error?: string }>;
      accountLogout: () => Promise<{ ok: boolean; account?: AccountView }>;
      accountOpenExternal: (url: string) => Promise<{ ok: boolean; error?: string }>;
      githubPrefsGet: () => Promise<{ ok: boolean; prefs?: GithubPrefs; defaultCloneDir?: string; error?: string }>;
      githubPrefsSet: (patch: Partial<GithubPrefs>) => Promise<{ ok: boolean; prefs?: GithubPrefs; error?: string }>;
      githubPickCloneDir: () => Promise<{ ok: boolean; canceled?: boolean; dir?: string; error?: string }>;
      githubListRepos: (query?: string) => Promise<{ ok: boolean; repos: GithubRepo[]; page?: number; hasMore?: boolean; error?: string }>;
      githubCreateRepo: (opts: { name: string; description?: string; private?: boolean; autoInit?: boolean }) => Promise<{ ok: boolean; repo?: GithubRepo; error?: string }>;
      githubClone: (opts: { fullName?: string; url?: string; name?: string }) => Promise<{ ok: boolean; dir?: string; name?: string; opened?: boolean; project?: any; output?: string; error?: string }>;
      githubProjectRemote: () => Promise<GithubProjectRemote>;
      githubPush: (branch?: string) => Promise<{ ok: boolean; output?: string; error?: string }>;
      githubPull: () => Promise<{ ok: boolean; output?: string; error?: string; targetRef?: string; branch?: string }>;
      githubOnCloneProgress: (cb: (p: { fullName?: string; name?: string; phase?: string; percent?: number }) => void) => () => void;
      githubPublishProject: (opts: { name?: string; description?: string; private?: boolean }) => Promise<{ ok: boolean; repo?: GithubRepo; htmlUrl?: string; branch?: string; output?: string; error?: string }>;
      wallpaperGet: () => Promise<{ ok: boolean; wallpaper?: WallpaperSettings; error?: string }>;
      wallpaperSet: (patch: Partial<WallpaperSettings> & { path?: string; name?: string; source?: string }) => Promise<{ ok: boolean; wallpaper?: WallpaperSettings; settings?: any; error?: string }>;
      wallpaperClear: () => Promise<{ ok: boolean; wallpaper?: WallpaperSettings }>;
      wallpaperPickFile: () => Promise<{ ok: boolean; canceled?: boolean; wallpaper?: WallpaperSettings; error?: string }>;
      wallpaperScanWe: (extraDir?: string) => Promise<{ ok: boolean; items: WeWallpaperItem[]; total?: number; playable?: number; animated?: number; previewOnly?: number; searched?: string[]; note?: string; error?: string }>;
      wallpaperPickWeFolder: () => Promise<{ ok: boolean; canceled?: boolean; items: WeWallpaperItem[]; folder?: string; searched?: string[]; total?: number; playable?: number; animated?: number; previewOnly?: number; note?: string; error?: string }>;
      wallpaperListPluginAssets: () => Promise<{ ok: boolean; assets: Array<{ name: string; path: string; kind: string; url: string; pluginId: string; pluginName: string }> }>;
      pluginsList: () => Promise<{ ok: boolean; plugins: PluginInfo[]; dir?: string; error?: string }>;
      pluginsToggle: (id: string, enabled: boolean) => Promise<{ ok: boolean; plugins?: PluginInfo[]; error?: string }>;
      pluginsInstallFolder: () => Promise<{ ok: boolean; canceled?: boolean; id?: string; plugin?: PluginInfo; plugins?: PluginInfo[]; folder?: string; note?: string; error?: string }>;
      pluginsRemove: (id: string) => Promise<{ ok: boolean; plugins?: PluginInfo[]; error?: string }>;
      pluginsOpenDir: () => Promise<{ ok: boolean; dir?: string; error?: string }>;
      pluginsApplyWallpaper: (path: string, name?: string) => Promise<{ ok: boolean; wallpaper?: WallpaperSettings; error?: string }>;
    };
  }
}
