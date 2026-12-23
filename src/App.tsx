import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentConfigPublic, AgentEvent, AgentStatusPayload, ApprovalRequest, BuildResult, ChatMessage, EmbedCtx, MainView,
  ModelUsageResult, ModelUsageWindow, ProbeStartOpts, ProbeStatus, ProjectProfile, RecentProject, RttLine, RttStartOpts, RttStatus,
  AccountView, PlanStep, RunStats, SerialLine, SerialStatus, SessionFull, SessionSummary, UserQuestionAnswer, UserQuestionRequest, WallpaperSettings,
} from './lib/types';
import { fmtDuration } from './lib/toolMeta';
import Sidebar from './components/Sidebar';
import { AgentMark, AssistantMessage, RunBlock, UserMessage, type RunEntry } from './components/ToolRow';
import {
  IconChevronRight, IconActivity, IconHammer,
  IconUsb, IconBook, IconAlert, IconCheck, IconFolder, IconChip, IconGit, IconPlus, IconX,
  IconPanel, IconClock, IconMemory, IconFlash,
} from './components/Icons';
import Composer from './components/Composer';
import QuestionCard from './components/QuestionCard';
import AccountModal from './components/AccountModal';
import WallpaperModal from './components/WallpaperModal';
import WallpaperLayer from './components/WallpaperLayer';
import GithubModal from './components/GithubModal';
import SettingsModal from './components/SettingsModal';
import PreviewPane from './components/PreviewPane';
import { detectWallpaperTone } from './lib/wallpaperTone';

/* 非首屏页面与命令面板按需加载：缩短启动解析时间、减少首屏内存占用 */
const CommandPalette = lazy(() => import('./components/CommandPalette'));
const PluginsPage = lazy(() => import('./components/PluginsPage'));
const WorkspacePage = lazy(() => import('./components/WorkspacePages'));

/** 按模型名估算上下文容量（无法从配置读取时用于展示估算值，弹出卡片中会注明） */
function contextLimitFor(model: string): { limit: number; label: string } {
  const m = String(model || '').toLowerCase();
  if (/gemini/.test(m)) return { limit: 1000000, label: '1M' };
  if (/claude/.test(m)) return { limit: 200000, label: '200K' };
  if (/gpt-4\.1|gpt-5|o3|o4/.test(m)) return { limit: 1000000, label: '1M' };
  if (/qwen|kimi|moonshot|glm/.test(m)) return { limit: 128000, label: '128K' };
  return { limit: 128000, label: '128K' };
}
function fmtDur(ms?: number): string {
  if (!ms || ms <= 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60);
  return `${m}分${s % 60}秒`;
}

function PageLoading() {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center text-[11px] text-subink/60">
      <span className="spinner mr-2" />加载中…
    </div>
  );
}

const SUGGESTIONS = [
  {
    icon: <IconActivity size={14} />, title: '体检当前工程',
    desc: '一次拿全：类型 / MCU / 工具链 / 关键文件 / Git',
    text: '先体检当前工程：调用 project_overview 看工程全貌，再用 chip_info 核对 MCU 规格；结合链接脚本与关键文件告诉我工程现状、内存容量和需要注意的地方。',
  },
  {
    icon: <IconHammer size={14} />, title: '构建并诊断',
    desc: '结构化错误诊断；成功后看 Flash/RAM 内存账',
    text: '构建并诊断当前工程（diagnose_build）。成功的话用 analyze_memory 看 Flash/RAM 占用和 Top 符号；失败的话按结构化诊断修复首个 error。',
  },
  {
    icon: <IconUsb size={14} />, title: '分析串口日志',
    desc: '读最近串口输出，帮你定位运行异常',
    text: '列出可用串口；如果我已经打开串口，请读取最近日志并帮我定位异常；如果还没打开，请告诉我在「串口」页选择哪个端口和波特率。',
  },
  {
    icon: <IconActivity size={14} />, title: '实时变量波形采样',
    desc: '模型调用探针工具，采样变量并分析趋势',
    text: '先用 target_connect 按当前工程自动连接目标（连接失败就告诉我原因和需要检查的接线/配置，不要反复重试）。连接成功后，用 symbol_lookup 找几个关键全局变量，再用 watch_variables 每个采样约 2 秒，总结最新值、范围和变化趋势，并在会话里给出关键数据。',
  },
  {
    icon: <IconBook size={14} />, title: 'RTT 日志排查',
    desc: '用 RTT 工具代替串口，读取并定位异常',
    text: '用 rtt_start 启动 SEGGER RTT（自动连接探针并定位 _SEGGER_RTT 控制块），然后用 rtt_read 读取最近 50 行日志并分析异常；如果工程没有使用 RTT 或连接失败，请说明原因和建议。',
  },
  {
    icon: <IconBook size={14} />, title: '检查 / 生成工程协议',
    desc: '查看 AGENTS.md 与技能，没有就生成通用模板',
    text: '读取当前工程的 AGENTS.md 与可用技能（get_project_guide）。如果没有 AGENTS.md，告诉我，并建议用 init_project_protocol 生成通用嵌入式协议模板。',
  },
];

const USAGE_WINDOW_LABEL: Record<'rolling' | 'weekly' | 'monthly', string> = { rolling: '5h', weekly: '周', monthly: '月' };

function fmtResetTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function usageLeft(w?: ModelUsageWindow | null): number | null {
  if (!w) return null;
  const left = Number.isFinite(Number(w.percentLeft)) ? Number(w.percentLeft) : 100 - Number(w.percentUsed || 0);
  return Math.max(0, Math.min(100, left));
}

function statsNote(s: RunStats | null): string {
  if (!s) return '';
  const saved = (s.savedChars || 0) + (s.compactedChars || 0);
  const parts = [`上轮 ${s.steps} 步`];
  if (s.cacheHits) parts.push(`缓存命中 ${s.cacheHits}`);
  if (saved > 0) parts.push(`省 ~${saved >= 1000 ? `${Math.round(saved / 100) / 10}k` : saved} 字符`);
  const u = s.usage;
  if (u && u.total_tokens > 0) {
    parts.push(`tokens ${u.total_tokens >= 1000 ? `${Math.round(u.total_tokens / 100) / 10}k` : u.total_tokens}`);
    if (u.prompt_cache_hit_tokens && u.prompt_tokens > 0) parts.push(`提示缓存 ${Math.round((u.prompt_cache_hit_tokens / u.prompt_tokens) * 100)}%`);
  }
  return parts.length > 1 ? ` · ${parts.join(' / ')}` : '';
}

export default function App() {
  const [project, setProject] = useState<ProjectProfile | null>(null);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeId, setActiveId] = useState('');
  const [session, setSession] = useState<SessionFull | null>(null);
  const [agentCfg, setAgentCfg] = useState<AgentConfigPublic | null>(null);
  const [streaming, setStreaming] = useState<{ runId: number; text: string } | null>(null);
  const [liveReasoning, setLiveReasoning] = useState<{ runId: number; text: string } | null>(null);
  const [agentStatus, setAgentStatus] = useState<AgentStatusPayload | null>(null);
  const [running, setRunning] = useState(false);
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [question, setQuestion] = useState<UserQuestionRequest | null>(null);
  const [build, setBuild] = useState<{ running: boolean; output: string[]; result: BuildResult | null; startedAt: number | null; kind: string | null }>({ running: false, output: [], result: null, startedAt: null, kind: null });
  const [serialStatus, setSerialStatus] = useState<SerialStatus>({ open: false, path: '', baud: 115200, buffered: 0, logPath: '' });
  const [serialLines, setSerialLines] = useState<SerialLine[]>([]);
  const [probe, setProbe] = useState<ProbeStatus>({ running: false, ready: false, config: null, error: '', hint: '' });
  const [rtt, setRtt] = useState<RttStatus>({ running: false, mode: '', channels: [], buffered: 0, bytesRx: 0, bytesTx: 0 });
  const [rttLines, setRttLines] = useState<RttLine[]>([]);
  const [view, setView] = useState<MainView>('agent');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<'commands' | 'shortcuts'>('commands');
  const [confirmClear, setConfirmClear] = useState(false);
  const [importDialog, setImportDialog] = useState<{ dir: string; defaultName: string; name: string } | null>(null);
  const [cloneDialog, setCloneDialog] = useState<{ url: string; name: string; busy: boolean; err: string } | null>(null);
  const [gitUi, setGitUi] = useState<any | null>(null);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [newBranchDialog, setNewBranchDialog] = useState<{ name: string; busy: boolean; err: string } | null>(null);
  const [account, setAccount] = useState<AccountView | null>(null);
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);
  const [githubDialogOpen, setGithubDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [winMaximized, setWinMaximized] = useState(false);
  const [wallpaper, setWallpaper] = useState<WallpaperSettings | null>(null);
  const [wallpaperDialogOpen, setWallpaperDialogOpen] = useState(false);
  const [wpToneInfo, setWpToneInfo] = useState<{ tone: 'light' | 'dark'; avg: number; busy: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      window.api.accountGet().catch(() => ({ ok: false } as any)),
      window.api.wallpaperGet().catch(() => ({ ok: false } as any)),
    ]).then(([a, w]) => {
      if (cancelled) return;
      if (a && a.ok && a.account) setAccount(a.account);
      if (w && w.ok && w.wallpaper) setWallpaper(w.wallpaper);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const onWp = (e: Event) => {
      const w = (e as CustomEvent).detail;
      if (w && typeof w === 'object') setWallpaper(w as WallpaperSettings);
    };
    window.addEventListener('ea:wallpaper-updated', onWp);
    return () => window.removeEventListener('ea:wallpaper-updated', onWp);
  }, []);

  useEffect(() => {
    const offRecent = window.api.onRecentChanged?.((r) => { if (Array.isArray(r)) setRecent(r); });
    const offWin = window.api.onWindowMaximized?.((p) => { if (p && typeof p.maximized === 'boolean') setWinMaximized(p.maximized); });
    window.api.windowIsMaximized?.().then((r) => { if (r && r.ok) setWinMaximized(!!r.maximized); }).catch(() => {});
    return () => { try { offRecent?.(); } catch (_e) { /* ignore */ } try { offWin?.(); } catch (_e) { /* ignore */ } };
  }, []);

  // 壁纸明暗检测：深色壁纸 → 深色玻璃 + 浅色文字；浅色/花哨壁纸 → 提高浅色面板不透明度
  useEffect(() => {
    let alive = true;
    if (!wallpaper?.enabled || !wallpaper.url) { setWpToneInfo(null); return; }
    detectWallpaperTone(wallpaper).then((info) => { if (alive) setWpToneInfo(info); }).catch(() => {});
    return () => { alive = false; };
  }, [wallpaper?.enabled, wallpaper?.url, wallpaper?.kind]);
  const [modelMenuSeq, setModelMenuSeq] = useState(0);
  const [toastMsg, setToastMsg] = useState('');
  const [autoFollow, setAutoFollow] = useState(true);
  const [lastRunStats, setLastRunStats] = useState<RunStats | null>(null);
  const [liveUsage, setLiveUsage] = useState<RunStats | null>(null);
  const [quickHover, setQuickHover] = useState(false);
  const [footerPanel, setFooterPanel] = useState<'session' | 'tokens' | 'context' | null>(null);
  useEffect(() => { setFooterPanel(null); }, [activeId]);
  /* 右侧文件预览面板（WorkBuddy 风格）：点击红绿改动记录 / 工具行预览按钮打开 */
  const [previewTabs, setPreviewTabs] = useState<{ path: string; name: string }[]>([]);
  const [previewActive, setPreviewActive] = useState('');
  const [previewWidth, setPreviewWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('ea.preview.width'));
      return Number.isFinite(v) && v >= 320 && v <= 1000 ? v : 540;
    } catch (_e) { return 540; }
  });
  useEffect(() => {
    const onOpen = (e: Event) => {
      const path = String((e as CustomEvent).detail?.path || '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
      if (!path) return;
      const name = path.split('/').pop() || path;
      setPreviewTabs((prev) => (prev.some((t) => t.path === path) ? prev : [...prev, { path, name }]));
      setPreviewActive(path);
    };
    window.addEventListener('ea:preview-file', onOpen);
    return () => window.removeEventListener('ea:preview-file', onOpen);
  }, []);
  useEffect(() => { setPreviewTabs([]); setPreviewActive(''); }, [project?.dir]);
  const [liveMetrics, setLiveMetrics] = useState<{ runId: number; tokens: number; tokensPerSec: number; elapsedMs: number } | null>(null);
  const [usageInfo, setUsageInfo] = useState<ModelUsageResult | null>(null);
  const [usageRefreshSeq, setUsageRefreshSeq] = useState(0);

  const activeIdRef = useRef('');
  const runningRef = useRef(false);
  const buildRunningRef = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatRef = useRef<HTMLDivElement | null>(null);
  const deltaBufRef = useRef<{ runId: number; text: string } | null>(null);
  const deltaRafRef = useRef<number | null>(null);
  const deltaFlushAtRef = useRef(0);
  const reasonBufRef = useRef<{ runId: number; text: string } | null>(null);
  const reasonRafRef = useRef<number | null>(null);
  const reasonFlushAtRef = useRef(0);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(''), 2800);
  }, []);

  const clearDeltaBuf = useCallback(() => {
    if (deltaRafRef.current) { clearTimeout(deltaRafRef.current); deltaRafRef.current = null; }
    deltaBufRef.current = null;
  }, []);
  const clearReasonBuf = useCallback(() => {
    if (reasonRafRef.current) { clearTimeout(reasonRafRef.current); reasonRafRef.current = null; }
    reasonBufRef.current = null;
  }, []);

  useEffect(() => { activeIdRef.current = activeId; }, [activeId]);
  useEffect(() => { runningRef.current = running; }, [running]);
  useEffect(() => { setLiveMetrics(null); setLiveUsage(null); }, [activeId]);

  /* 模型额度查询（OpenCode Go /zen/go/v1/usage；其它服务不支持时隐藏） */
  const isOpenCodeModel = !!(agentCfg && /opencode\.ai/i.test(agentCfg.baseUrl || ''));
  const refreshUsage = useCallback(async () => {
    try {
      const r = await window.api.modelsUsage({});
      setUsageInfo(r);
    } catch (e) {
      setUsageInfo({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }, []);
  useEffect(() => {
    if (!isOpenCodeModel || !agentCfg?.apiKeySet) { setUsageInfo(null); return; }
    let cancelled = false;
    const load = async () => {
      try {
        const r = await window.api.modelsUsage({});
        if (!cancelled) setUsageInfo(r);
      } catch (_e) { /* ignore */ }
    };
    void load();
    const timer = setInterval(load, 90000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isOpenCodeModel, agentCfg?.apiKeySet, agentCfg?.activeModelId, agentCfg?.baseUrl, usageRefreshSeq]);

  /* ------------------------------ 初始化与事件订阅 ------------------------------ */
  useEffect(() => {
    let cancelled = false;
    const offs: (() => void)[] = [];

    const refreshSessions = async () => {
      try {
        const r = await window.api.sessionsList();
        if (!cancelled) setSessions(r.sessions || []);
      } catch (_e) { /* ignore */ }
    };

    /* 流式输出按 ~70ms 合并：避免高频更新整棵消息树导致滚动/鼠标卡顿 */
    const STREAM_FLUSH_MS = 70;
    const resetDelta = () => { clearDeltaBuf(); };
    const flushDelta = () => {
      deltaRafRef.current = null;
      deltaFlushAtRef.current = performance.now();
      const buf = deltaBufRef.current;
      deltaBufRef.current = null;
      if (!buf || !buf.text) return;
      setStreaming((prev) => (prev && prev.runId === buf.runId ? { ...prev, text: prev.text + buf.text } : { runId: buf.runId, text: buf.text }));
    };
    /* 推理内容（reasoning_content）同样节流合并 */
    const resetReason = () => { clearReasonBuf(); };
    const flushReason = () => {
      reasonRafRef.current = null;
      reasonFlushAtRef.current = performance.now();
      const buf = reasonBufRef.current;
      reasonBufRef.current = null;
      if (!buf || !buf.text) return;
      setLiveReasoning((prev) => (prev && prev.runId === buf.runId ? { ...prev, text: prev.text + buf.text } : { runId: buf.runId, text: buf.text }));
    };
    const scheduleDeltaFlush = () => {
      if (deltaRafRef.current) return;
      const wait = Math.max(0, STREAM_FLUSH_MS - (performance.now() - deltaFlushAtRef.current));
      deltaRafRef.current = window.setTimeout(flushDelta, wait);
    };
    const scheduleReasonFlush = () => {
      if (reasonRafRef.current) return;
      const wait = Math.max(0, STREAM_FLUSH_MS - (performance.now() - reasonFlushAtRef.current));
      reasonRafRef.current = window.setTimeout(flushReason, wait);
    };

    offs.push(window.api.onProjectChanged((p) => {
      setProject(p || null);
      void window.api.projectRecent().then((r) => { if (!cancelled) setRecent(r || []); });
      void window.api.sessionsList().then((r) => { if (!cancelled && r && r.sessions) setSessions(r.sessions); });
    }));
    offs.push(window.api.onSessionsRefreshed((p) => {
      if (p && Array.isArray(p.sessions)) setSessions(p.sessions);
    }));
    offs.push(window.api.onBuildOutput((p) => {
      setBuild((prev) => ({ ...prev, output: [...prev.output, p.line].slice(-1500) }));
    }));
    offs.push(window.api.onBuildStatus((p) => {
      buildRunningRef.current = !!p.running;
      if (p.running) {
        setBuild((prev) => ({ ...prev, running: true, result: null, startedAt: p.startedAt ?? Date.now(), kind: p.kind || prev.kind }));
      } else {
        const r = p.result || null;
        setBuild((prev) => ({ ...prev, running: false, result: r, kind: r && r.kind ? r.kind : prev.kind }));
        if (r) {
          if (r.kind === 'flash') {
            toast(r.ok ? '烧录命令执行成功（请核对设备实际状态）' : `烧录失败：退出码 ${r.exitCode ?? '—'}`);
          } else {
            toast(r.ok ? `构建成功（${r.errors} error / ${r.warnings} warning）` : `构建失败：${r.errors} error`);
          }
        }
      }
    }));
    // 主进程按 40ms 批量推送日志行，一次合并进状态
    offs.push(window.api.onSerialLines((batch) => {
      if (!batch || !batch.length) return;
      setSerialLines((prev) => [...prev, ...batch].slice(-1500));
    }));
    offs.push(window.api.onSerialStatus((st) => { if (st) setSerialStatus(st); }));
    offs.push(window.api.onProbeStatus((st) => { if (st) setProbe(st); }));
    offs.push(window.api.onRttStatus((st) => { if (st) setRtt(st); }));
    offs.push(window.api.onRttLines((batch) => {
      if (!batch || !batch.length) return;
      setRttLines((prev) => [...prev, ...batch].slice(-1500));
    }));
    offs.push(window.api.onAgentConfig((cfg) => setAgentCfg(cfg)));

    offs.push(window.api.onSessionMessage((p) => {
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === p.sessionId);
        const next = exists
          ? prev.map((s) => (s.id === p.sessionId ? { ...s, title: p.title || s.title, updatedAt: p.updatedAt || s.updatedAt } : s))
          : prev;
        return [...next].sort((a, b) => b.updatedAt - a.updatedAt);
      });
      if (p.sessionId !== activeIdRef.current) return;
      // 推理块/过程说明/最终回答已落盘：清掉对应的实时流缓冲，避免重复展示
      if (p.message.role === 'reasoning') { resetReason(); setLiveReasoning(null); }
      else if (p.message.role === 'assistant') { resetDelta(); setStreaming(null); }
      setSession((prev) => {
        if (!prev || prev.id !== p.sessionId) return prev;
        if (prev.messages.some((m) => m.id === p.message.id)) return prev;
        return { ...prev, title: p.title || prev.title, messages: [...prev.messages, p.message] };
      });
    }));

    offs.push(window.api.onSessionEvent((p) => {
      if (p.sessionId !== activeIdRef.current) return;
      setSession((prev) => {
        if (!prev || prev.id !== p.sessionId) return prev;
        const idx = prev.events.findIndex((e) => e.id === p.event.id);
        const events = idx >= 0 ? prev.events.map((e, i) => (i === idx ? p.event : e)) : [...prev.events, p.event];
        return { ...prev, events: events.slice(-600) };
      });
    }));

    offs.push(window.api.onSessionCleared((p) => {
      setSessions(p.sessions || []);
      if (p.sessionId === activeIdRef.current) {
        setSession((prev) => (prev && prev.id === p.sessionId ? { ...prev, messages: [], events: [], title: '新会话', plan: [] } : prev));
        resetDelta();
        resetReason();
        setStreaming(null); setLiveReasoning(null); setLiveMetrics(null); setApproval(null); setQuestion(null); setAgentStatus(null); setRunning(false); runningRef.current = false;
        setLiveUsage(null); setLastRunStats(null);
      }
    }));

    offs.push(window.api.onAgentDelta((p) => {
      if (p.sessionId !== activeIdRef.current) return;
      const cur = deltaBufRef.current;
      if (cur && cur.runId === p.runId) cur.text += p.delta;
      else deltaBufRef.current = { runId: p.runId, text: p.delta };
      scheduleDeltaFlush();
    }));

    offs.push(window.api.onAgentReasoning((p) => {
      if (p.sessionId !== activeIdRef.current) return;
      const cur = reasonBufRef.current;
      if (cur && cur.runId === p.runId) cur.text += p.delta;
      else reasonBufRef.current = { runId: p.runId, text: p.delta };
      scheduleReasonFlush();
    }));

    offs.push(window.api.onAgentProgress((p) => {
      if (p.sessionId !== activeIdRef.current) return;
      if ((p as any).liveStats) setLiveUsage((p as any).liveStats as RunStats);
      setLiveMetrics((prev) => {
        const same = !!(prev && prev.runId === p.runId);
        return {
          runId: p.runId,
          tokens: p.tokens || (same ? prev!.tokens : 0),
          tokensPerSec: p.tokensPerSec || (same ? prev!.tokensPerSec : 0),
          elapsedMs: p.elapsedMs || (same ? prev!.elapsedMs : 0),
        };
      });
    }));

    offs.push(window.api.onAgentStatus((p) => {
      if (p.sessionId !== activeIdRef.current) return;
      setAgentStatus(p);
      if (p.state === 'thinking' || p.state === 'waiting_approval') {
        runningRef.current = true; setRunning(true);
      } else if (p.state === 'done') {
        runningRef.current = false; setRunning(false); resetDelta(); resetReason(); setStreaming(null); setLiveReasoning(null); setApproval(null); setQuestion(null);
        setLastRunStats(p.stats || null);
        if ((p as any).sessionStats) {
          const nextSs = (p as any).sessionStats;
          setSession((prev) => (prev && prev.id === p.sessionId ? { ...prev, sessionStats: nextSs } : prev));
        }
        setLiveUsage(null);
        setLiveMetrics(null);
        setUsageRefreshSeq((n) => n + 1);
        if (p.aborted) toast('已停止生成');
        void refreshSessions();
      } else if (p.state === 'error') {
        runningRef.current = false; setRunning(false); resetDelta(); resetReason(); setStreaming(null); setLiveReasoning(null); setApproval(null); setQuestion(null);
        setLiveUsage(null);
        setLiveMetrics(null);
        toast(p.error || '模型调用失败');
        void refreshSessions();
      }
    }));

    offs.push(window.api.onAgentApproval((req) => {
      if (req.sessionId === activeIdRef.current) setApproval(req);
      else void window.api.agentApprovalRespond(req.id, false);
    }));
    offs.push(window.api.onAgentApprovalDone((p) => {
      setApproval((prev) => (prev && prev.id === p.id ? null : prev));
    }));
    offs.push(window.api.onAgentQuestion((req) => {
      if (req.sessionId === activeIdRef.current) setQuestion(req);
      else void window.api.agentQuestionRespond(req.id, []);
    }));
    offs.push(window.api.onAgentQuestionDone((p) => {
      setQuestion((prev) => (prev && prev.id === p.id ? null : prev));
    }));
    offs.push(window.api.onSessionPlan((p) => {
      if (p.sessionId !== activeIdRef.current) return;
      setSession((prev) => (prev && prev.id === p.sessionId ? { ...prev, plan: p.plan || [] } : prev));
    }));

    (async () => {
      try {
        const [p, rec, cfg, sess, bs, prb, rttSt] = await Promise.all([
          window.api.projectCurrent(), window.api.projectRecent(), window.api.agentConfigGet(),
          window.api.sessionsList(), window.api.buildState(), window.api.probeStatus(), window.api.rttStatus(),
        ]);
        if (cancelled) return;
        setProject(p || null);
        setRecent(rec || []);
        setAgentCfg(cfg || null);
        setSessions(sess.sessions || []);
        if (prb) setProbe(prb);
        if (rttSt) setRtt(rttSt);
        if (bs) {
          buildRunningRef.current = !!bs.running;
          setBuild((prev) => ({ ...prev, running: !!bs.running, output: (bs.log || []).slice(-1500), result: bs.lastResult || null, kind: (bs.lastResult && bs.lastResult.kind) || bs.kind || null }));
        }
        if (sess.activeId) {
          const full = await window.api.sessionGet(sess.activeId);
          if (!cancelled && full) {
            setSession(full);
            setActiveId(full.id);
            activeIdRef.current = full.id;
            setLastRunStats(((full as any).lastStats && typeof (full as any).lastStats === 'object') ? (full as any).lastStats : null);
          }
        }
        const sl = await window.api.serialRecent(400);
        if (!cancelled && sl && Array.isArray(sl.lines)) setSerialLines(sl.lines);
        const rl = await window.api.rttRecent(600);
        if (!cancelled && rl && Array.isArray(rl.lines)) setRttLines(rl.lines);
      } catch (_e) { /* ignore */ }
    })();

    return () => {
      cancelled = true;
      offs.forEach((off) => { try { off(); } catch (_e) { /* ignore */ } });
    };
  }, [toast]);

  /* ------------------------------ 工程动作 ------------------------------ */
  const openProject = async () => {
    const r = await window.api.projectPickDialog();
    if (!r || !r.ok || !r.dir) return;
    setImportDialog({ dir: r.dir, defaultName: r.defaultName || '', name: '' });
  };
  const confirmImport = async () => {
    if (!importDialog) return;
    const r = await window.api.projectImport(importDialog.dir, importDialog.name);
    if (!r.ok) { toast(r.error || '导入工程失败'); return; }
    setImportDialog(null);
    setProject(r.project || null);
    setRecent(await window.api.projectRecent());
    setView('project');
    const sl = await window.api.sessionsList();
    if (sl && sl.sessions) setSessions(sl.sessions);
    toast(`已导入工程：${r.project?.name || ''}`);
  };
  const refreshGitUi = async () => {
    try {
      const info = await window.api.gitWorkspaceInfo();
      setGitUi(info && info.repo ? info : null);
    } catch (_e) { setGitUi(null); }
  };
  useEffect(() => {
    setBranchMenuOpen(false);
    setGitUi(null);
    if (project?.dir) void refreshGitUi();
  }, [project?.dir, project?.updatedAt]);
  const switchGitBranch = async (branch: string) => {
    setBranchMenuOpen(false);
    const r = await window.api.gitSwitchBranch(branch);
    if (!r || !r.ok) { toast((r && r.error) || '切换分支失败'); return; }
    if (r.workspace) setGitUi(r.workspace); else await refreshGitUi();
    toast(`已切换到分支 ${branch}`);
  };
  const confirmCreateBranch = async () => {
    if (!newBranchDialog || newBranchDialog.busy) return;
    const name = newBranchDialog.name.trim();
    if (!name) { setNewBranchDialog({ ...newBranchDialog, err: '请输入分支名，如 feat/dot-matrix' }); return; }
    setNewBranchDialog({ ...newBranchDialog, busy: true, err: '' });
    const r = await window.api.gitCreateBranch(name);
    if (!r || !r.ok) { setNewBranchDialog({ ...newBranchDialog, busy: false, err: (r && r.error) || '创建分支失败' }); return; }
    setNewBranchDialog(null);
    if (r.workspace) setGitUi(r.workspace); else await refreshGitUi();
    toast(`已创建并切换到分支 ${name}`);
  };
  const toggleWorktree = async (checked: boolean) => {
    if (!gitUi || !gitUi.repo) return;
    if (checked) {
      toast('正在准备 worktree…');
      const r = await window.api.gitWorktreeEnsure(gitUi.branch);
      if (!r || !r.ok) { toast((r && r.error) || '创建 worktree 失败'); return; }
      if (r.project) setProject(r.project);
      setRecent(await window.api.projectRecent());
      await refreshGitUi();
      toast(`已打开独立 worktree：${r.branch}${r.existing ? '（复用已有）' : ''}`);
    } else {
      const r = await window.api.gitWorktreeMain();
      if (!r || !r.ok) { toast((r && r.error) || '切回主工作区失败'); return; }
      if (r.project) setProject(r.project);
      setRecent(await window.api.projectRecent());
      await refreshGitUi();
      toast('已切回主工作区');
    }
  };
  const openCloneDialog = () => setCloneDialog({ url: '', name: '', busy: false, err: '' });
  const confirmClone = async () => {
    if (!cloneDialog || cloneDialog.busy) return;
    const url = cloneDialog.url.trim();
    if (!url) { setCloneDialog({ ...cloneDialog, err: '请填写 Git 仓库地址，如 https://github.com/user/repo.git' }); return; }
    setCloneDialog({ ...cloneDialog, busy: true, err: '' });
    try {
      const r = await window.api.projectClone(url, cloneDialog.name.trim() || undefined);
      if (!r || !r.ok) {
        setCloneDialog({ ...cloneDialog, busy: false, err: (r && r.error) || '克隆失败' });
        return;
      }
      setCloneDialog(null);
      setProject(r.project || null);
      setRecent(await window.api.projectRecent());
      setView('project');
      const sl = await window.api.sessionsList();
      if (sl && sl.sessions) setSessions(sl.sessions);
      toast(`已克隆并导入工程：${r.project?.name || r.repo || url}`);
    } catch (e) {
      setCloneDialog({ ...cloneDialog, busy: false, err: '克隆失败：' + (e instanceof Error ? e.message : String(e)) });
    }
  };
  const compactSession = async () => {
    const r = await window.api.sessionCompact(activeIdRef.current);
    if (!r || !r.ok) { toast((r && r.error) || '压缩上下文失败'); return; }
    toast(`已压缩上下文为记忆摘要（${r.chars || 0} 字）`);
    try {
      const full = await window.api.sessionGet(activeIdRef.current);
      if (full) setSession(full);
    } catch (_e) { /* ignore */ }
  };
  const openRecent = async (dir: string) => {
    const r = await window.api.projectOpen(dir);
    if (!r.ok) { toast(r.error || '打开工程失败'); return; }
    setProject(r.project || null);
    setRecent(await window.api.projectRecent());
    setView('agent');
    toast('已切换工程');
  };
  const redetectProject = async () => {
    const r = await window.api.projectRedetect();
    if (!r.ok) { toast(r.error || '识别失败'); return; }
    setProject(r.project || null);
    setRecent(await window.api.projectRecent());
    toast('已重新识别工程');
  };
  const updateProject = async (patch: Record<string, any>, silent = false) => {
    const r = await window.api.projectUpdate(patch);
    if (!r.ok) { toast(r.error || '保存失败'); return; }
    setProject(r.project || null);
    setRecent(await window.api.projectRecent());
    if (!silent) toast('工程配置已保存');
  };
  const refreshProject = async () => {
    const p = await window.api.projectRefresh();
    if (p) setProject(p);
  };
  const initProtocol = async (force = false) => {
    const r = await window.api.projectInitProtocol(force);
    if (!r.ok) { toast(r.error || '生成失败'); return; }
    setProject(r.project || null);
    setRecent(await window.api.projectRecent());
    toast(`已写入 ${r.written?.length || 0} 个协议模板文件${r.skipped?.length ? `，跳过 ${r.skipped.length} 个已有文件` : ''}`);
  };

  /* ------------------------------ 会话动作 ------------------------------ */
  const newSession = async (projectDir?: string) => {
    if (runningRef.current) { toast('Agent 运行中，请先停止或等待完成'); return; }
    const r = await window.api.sessionCreate(projectDir);
    if (!r || !r.ok) { toast('创建会话失败'); return; }
    setSessions(r.sessions || []);
    setActiveId(r.activeId); activeIdRef.current = r.activeId;
    setSession(r.session);
    setView('agent');
    clearDeltaBuf(); clearReasonBuf(); setStreaming(null); setLiveReasoning(null); setApproval(null); setAgentStatus(null); setAutoFollow(true);
    setLastRunStats(null); setLiveUsage(null);
  };
  const selectSession = async (id: string) => {
    if (id === activeIdRef.current) return;
    if (runningRef.current) { toast('Agent 运行中，请先停止或等待完成再切换会话'); return; }
    const s = await window.api.sessionGet(id);
    if (!s) { toast('会话不存在'); return; }
    setActiveId(s.id); activeIdRef.current = s.id;
    setSession(s);
    setView('agent');
    clearDeltaBuf(); clearReasonBuf(); setStreaming(null); setLiveReasoning(null); setApproval(null); setAgentStatus(null); setAutoFollow(true);
    setLastRunStats(((s as any).lastStats && typeof (s as any).lastStats === 'object') ? (s as any).lastStats : null);
    setLiveUsage(null);
  };
  const deleteSession = async (id: string) => {
    if (runningRef.current && id === activeIdRef.current) { toast('Agent 运行中，不能删除当前会话'); return; }
    const r = await window.api.sessionDelete(id);
    if (!r || !r.ok) return;
    setSessions(r.sessions || []);
    if (id === activeIdRef.current) {
      const s = await window.api.sessionGet(r.activeId);
      if (s) { setActiveId(s.id); activeIdRef.current = s.id; setSession(s); setLastRunStats(((s as any).lastStats && typeof (s as any).lastStats === 'object') ? (s as any).lastStats : null); setLiveUsage(null); }
      clearDeltaBuf(); clearReasonBuf(); setStreaming(null); setLiveReasoning(null); setApproval(null); setAgentStatus(null);
    }
    toast('已删除会话');
  };
  const clearSession = async () => {
    const id = activeIdRef.current;
    if (!id) return;
    if (runningRef.current) { toast('Agent 运行中，先停止再清空'); return; }
    await window.api.sessionClear(id);
    setSession((prev) => (prev ? { ...prev, messages: [], events: [], title: '新会话' } : prev));
    clearDeltaBuf(); clearReasonBuf(); setStreaming(null); setLiveReasoning(null); setApproval(null); setAgentStatus(null);
    setLastRunStats(null); setLiveUsage(null);
    toast('已清空当前会话');
  };
  const renameSession = async (id: string, title: string): Promise<boolean> => {
    const r = await window.api.sessionRename(id, title);
    if (!r || !r.ok) { toast((r && r.error) || '重命名失败'); return false; }
    if (r.sessions) setSessions(r.sessions);
    if (id === activeIdRef.current) setSession((prev) => (prev ? { ...prev, title: r.title || title } : prev));
    toast('已重命名会话');
    return true;
  };
  const duplicateSession = async (id: string) => {
    if (runningRef.current) { toast('Agent 运行中，请先停止或等待完成'); return; }
    const r = await window.api.sessionDuplicate(id);
    if (!r || !r.ok) { toast((r && r.error) || '复制会话失败'); return; }
    setSessions(r.sessions || []);
    if (r.activeId) { setActiveId(r.activeId); activeIdRef.current = r.activeId; }
    if (r.session) setSession(r.session);
    setView('agent');
    clearDeltaBuf(); clearReasonBuf(); setStreaming(null); setLiveReasoning(null); setApproval(null); setAgentStatus(null); setAutoFollow(true); setLastRunStats(null);
    toast('已复制会话');
  };
  const setSessionFlags = async (id: string, flags: { pinned?: boolean; archived?: boolean }) => {
    const r = await window.api.sessionSetFlags(id, flags);
    if (!r || !r.ok) { toast((r && r.error) || '操作失败'); return; }
    if (r.sessions) setSessions(r.sessions);
    toast(flags.pinned === true ? '已置顶会话' : flags.pinned === false ? '已取消置顶' : flags.archived === true ? '已归档会话' : '已取消归档');
  };

  /* ------------------------------ 全局快捷键与命令面板 ------------------------------ */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      const key = e.key.toLowerCase();
      if (mod && key === 'k') { e.preventDefault(); setPaletteMode('commands'); setPaletteOpen((v) => !v); return; }
      if (mod && key === 'n') { e.preventDefault(); void newSession(); return; }
      if (mod && key === 'b') { e.preventDefault(); window.dispatchEvent(new Event('ea:toggle-sidebar')); return; }
      if (mod && e.key === '/') {
        e.preventDefault();
        setView('agent');
        setTimeout(() => window.dispatchEvent(new Event('ea:focus-composer')), 60);
        return;
      }
      if (mod && ['1', '2', '3', '4', '5', '6', '7'].includes(e.key)) {
        e.preventDefault();
        // 1 对话 / 2 工程 / 3 串口 / 4 构建 / 5 调试 / 6 技能 / 7 插件与技能
        const map: MainView[] = ['agent', 'project', 'device', 'build', 'scope', 'skills', 'plugins'];
        setView(map[Number(e.key) - 1]);
        return;
      }
      if (!typing && !mod && e.key === '?') {
        e.preventDefault();
        setPaletteMode('shortcuts'); setPaletteOpen(true);
        return;
      }
      if (e.key === 'Escape') { setConfirmClear(false); setPaletteOpen(false); }
    };
    const openPalette = () => { setPaletteMode('commands'); setPaletteOpen(true); };
    const openShortcuts = () => { setPaletteMode('shortcuts'); setPaletteOpen(true); };
    const requestClear = () => setConfirmClear(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('ea:open-palette', openPalette);
    window.addEventListener('ea:open-shortcuts', openShortcuts);
    window.addEventListener('ea:request-clear', requestClear);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('ea:open-palette', openPalette);
      window.removeEventListener('ea:open-shortcuts', openShortcuts);
      window.removeEventListener('ea:request-clear', requestClear);
    };
  }, [newSession, clearSession]);

  /* ------------------------------ Agent 动作 ------------------------------ */
  const sendMessage = async (text: string) => {
    const t = String(text || '').trim();
    if (!t) { toast('请先输入内容'); return; }
    if (!activeIdRef.current) return;
    if (runningRef.current) { toast('Agent 正在运行中，请先停止'); return; }
    setAutoFollow(true);
    clearDeltaBuf();
    clearReasonBuf();
    setStreaming(null); setLiveReasoning(null); setLiveMetrics(null); setLiveUsage(null); setLastRunStats(null); setApproval(null); setQuestion(null);
    setAgentStatus({ sessionId: activeIdRef.current, state: 'thinking' });
    runningRef.current = true; setRunning(true);
    try {
      const r = await window.api.agentRun(activeIdRef.current, t);
      if (!r || !r.ok) {
        runningRef.current = false; setRunning(false); setStreaming(null);
        if (r && r.error) {
          toast(r.error);
          setAgentStatus({ sessionId: activeIdRef.current, state: 'error', error: r.error });
        }
      }
    } catch (e) {
      runningRef.current = false; setRunning(false); setStreaming(null);
      toast('发送失败：' + String(e));
    }
  };
  const stopAgent = async () => {
    await window.api.agentAbort();
    toast('已请求停止');
  };
  const respondApproval = async (allow: boolean) => {
    const a = approval;
    if (!a) return;
    setApproval(null);
    await window.api.agentApprovalRespond(a.id, allow);
    toast(allow ? '已允许执行' : '已拒绝执行');
  };
  const respondQuestion = async (answers: UserQuestionAnswer[]) => {
    const q = question;
    if (!q) return;
    setQuestion(null);
    await window.api.agentQuestionRespond(q.id, answers || []);
  };
  const saveAgentConfig = async (patch: Record<string, any>, successMsg?: string) => {
    const cfg = await window.api.agentConfigSet(patch);
    setAgentCfg(cfg);
    toast(successMsg || '模型配置已保存');
  };
  const openModelMenu = () => setModelMenuSeq((n) => n + 1);
  const closePreviewTab = (path: string) => {
    const next = previewTabs.filter((t) => t.path !== path);
    setPreviewTabs(next);
    if (previewActive === path) setPreviewActive(next.length ? next[next.length - 1].path : '');
  };
  const closePreviewAll = () => { setPreviewTabs([]); setPreviewActive(''); };
  const startPreviewResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = previewWidth;
    let latest = startW;
    const onMove = (ev: MouseEvent) => {
      const maxW = Math.max(320, Math.min(1000, window.innerWidth - 420));
      latest = Math.max(320, Math.min(maxW, Math.round(startW - (ev.clientX - startX))));
      setPreviewWidth(latest);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try { localStorage.setItem('ea.preview.width', String(latest)); } catch (_e) { /* ignore */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  /* ------------------------------ 构建 / 烧录 / 串口动作 ------------------------------ */
  const startPipeline = async (mode: 'build' | 'flash' | 'build_flash') => {
    if (buildRunningRef.current) { toast('正在执行构建或烧录，请等待完成或先停止'); return; }
    const label = mode === 'flash' ? '烧录' : mode === 'build_flash' ? '编译并烧录' : '编译';
    buildRunningRef.current = true;
    setBuild({ running: true, output: [], result: null, startedAt: Date.now(), kind: mode === 'flash' ? 'flash' : 'build' });
    setView('build');
    const r = await window.api.pipelineStart(mode);
    if (!r || !r.ok) {
      buildRunningRef.current = false;
      setBuild((prev) => ({ ...prev, running: false }));
      toast((r && r.error) || `${label}启动失败`);
    }
  };
  const buildStart = async () => { await startPipeline('build'); };
  const flashStart = async () => { await startPipeline('flash'); };
  const buildFlashStart = async () => { await startPipeline('build_flash'); };
  const runProjectAction = async (dir: string, mode: 'build' | 'flash' | 'build_flash') => {
    if (buildRunningRef.current) { toast('正在执行构建或烧录，请等待完成或先停止'); return; }
    if (!project || project.dir !== dir) {
      if (runningRef.current) { toast('Agent 运行中，请先停止或等待完成'); return; }
      const r = await window.api.projectOpen(dir);
      if (!r.ok) { toast(r.error || '切换工程失败'); return; }
      setProject(r.project || null);
      setRecent(await window.api.projectRecent());
      const sl = await window.api.sessionsList();
      if (sl && sl.sessions) setSessions(sl.sessions);
    }
    setView('build');
    await startPipeline(mode);
  };
  const buildStop = async () => {
    const r = await window.api.buildStop();
    if (r && !r.ok) toast(r.error || '停止失败'); else toast('已请求停止当前构建/烧录');
  };
  const buildClear = () => setBuild((prev) => ({ ...prev, output: [] }));

  const serialOpen = async (port: string, baud: number, opts?: { dataBits?: number; stopBits?: number; parity?: string; flow?: string }) => {
    const r = await window.api.serialOpen(port, baud, opts);
    if (!r || !r.ok) { toast((r && r.error) || '打开串口失败'); return; }
    toast(`已打开 ${r.path} @ ${r.baud}`);
  };
  const serialClose = async () => {
    await window.api.serialClose();
    setSerialStatus((prev) => ({ ...prev, open: false, path: '', buffered: 0 }));
    toast('串口已关闭');
  };
  const serialSend = async (text: string, opts?: { eol?: string; hex?: boolean }) => {
    const r = await window.api.serialWrite(text, opts);
    if (!r || !r.ok) toast((r && r.error) || '发送失败');
  };
  const serialClear = async () => {
    await window.api.serialClear();
    setSerialLines([]);
  };

  /* ------------------------------ 探针 / RTT 动作 ------------------------------ */
  const probeStart = async (opts?: ProbeStartOpts) => {
    const r = await window.api.probeStart(opts);
    if (!r || !r.ok) toast((r && r.error) || '连接探针失败');
    return r;
  };
  const probeStop = async () => {
    await window.api.probeStop();
    toast('已断开探针');
  };
  const probeControl = async (action: 'halt' | 'resume' | 'reset_run' | 'reset_halt') => {
    const r = await window.api.debugControl(action);
    if (!r || !r.ok) toast((r && r.error) || '操作失败');
    return r;
  };
  const rttStart = async (opts?: RttStartOpts) => {
    const r = await window.api.rttStart(opts);
    if (!r || !r.ok) toast((r && r.error) || '启动 RTT 失败');
    return r;
  };
  const rttStop = async () => { await window.api.rttStop(); };
  const rttWrite = async (text: string, eol?: string) => {
    const r = await window.api.rttWrite(text, eol);
    if (!r || !r.ok) toast((r && r.error) || 'RTT 发送失败');
    return r;
  };
  const rttClear = async () => {
    await window.api.rttClear();
    setRttLines([]);
  };

  /* ------------------------------ 会话流整理 ------------------------------ */
  type StreamItem =
    | { kind: 'msg'; key: string; ts: number; ord: number; msg: ChatMessage }
    | { kind: 'event'; key: string; ts: number; ord: number; ev: AgentEvent };
  type SessionBlock =
    | { kind: 'msg'; key: string; ts: number; ord: number; msg: ChatMessage }
    | { kind: 'run'; key: string; ts: number; ord: number; entries: RunEntry[]; msg?: ChatMessage };

  const items = useMemo(() => {
    const arr: StreamItem[] = [];
    const msgs = (session?.messages || []).filter((m) => m && m.role !== 'memory');
    const evs = session?.events || [];
    msgs.forEach((m, i) => arr.push({ kind: 'msg', key: `m${m.id}`, ts: m.ts, ord: i, msg: m }));
    evs.forEach((e, i) => arr.push({ kind: 'event', key: `e${e.id}`, ts: e.ts, ord: 100000 + i, ev: e }));
    arr.sort((a, b) => a.ts - b.ts || a.ord - b.ord);
    return arr.slice(-180);
  }, [session]);

  /* 把推理块、过程说明、工具调用按回合聚合为运行时间线；最终回答合并进同一助手回合 */
  const blocks = useMemo(() => {
    const out: SessionBlock[] = [];
    let cur: Extract<SessionBlock, { kind: 'run' }> | null = null;
    const flush = () => { if (cur && cur.entries.length) out.push(cur); cur = null; };
    for (const it of items) {
      if (it.kind === 'event') {
        if (!cur) cur = { kind: 'run', key: `run-${it.key}`, ts: it.ts, ord: it.ord, entries: [] };
        cur.entries.push({ kind: 'ev', key: it.key, ts: it.ts, ev: it.ev });
        continue;
      }
      const m = it.msg;
      if (m.role === 'reasoning') {
        if (!cur) cur = { kind: 'run', key: `run-${it.key}`, ts: it.ts, ord: it.ord, entries: [] };
        cur.entries.push({ kind: 'reason', key: it.key, ts: it.ts, msg: m });
        continue;
      }
      if (m.role === 'assistant' && m.intermediate) {
        if (!cur) cur = { kind: 'run', key: `run-${it.key}`, ts: it.ts, ord: it.ord, entries: [] };
        cur.entries.push({ kind: 'mid', key: it.key, ts: it.ts, msg: m });
        continue;
      }
      if (m.role === 'assistant' && cur) {
        out.push({ ...cur, msg: m });
        cur = null;
        continue;
      }
      flush();
      out.push({ kind: 'msg', key: it.key, ts: it.ts, ord: it.ord, msg: m });
    }
    flush();
    return out.slice(-90);
  }, [items]);

  const lastBlock = blocks.length ? blocks[blocks.length - 1] : null;
  const liveAttachKey = running && lastBlock && lastBlock.kind === 'run' && !lastBlock.msg ? lastBlock.key : null;
  const showLiveStandalone = running && !liveAttachKey && (!lastBlock || lastBlock.kind !== 'run');
  const waitingApproval = agentStatus?.state === 'waiting_approval';
  const visibleMsgCount = (session?.messages || []).filter((m) => m && m.role !== 'reasoning' && m.role !== 'memory' && !m.intermediate).length;
  const hasAny = visibleMsgCount > 0 || (session?.events.length || 0) > 0;

  const lastStreamItem = items.length ? items[items.length - 1] : null;
  const streamSig = `${items.length}|${lastStreamItem ? lastStreamItem.key : ''}|${lastStreamItem && lastStreamItem.kind === 'event' ? lastStreamItem.ev.status : ''}|${lastStreamItem && lastStreamItem.kind === 'msg' ? (lastStreamItem.msg.text || '').length : 0}`
    + `|s${streaming?.text.length || 0}|r${liveReasoning?.text.length || 0}|run${running ? 1 : 0}|a${approval?.id || ''}`;

  // 底部状态栏：模型生成速度（运行中实时估算 / 结束后上轮平均）
  const displayTps: number | null = running
    ? (liveMetrics && liveMetrics.tokensPerSec > 0 ? liveMetrics.tokensPerSec : null)
    : (lastRunStats?.tokensPerSec && lastRunStats.tokensPerSec > 0 ? lastRunStats.tokensPerSec : null);
  const tpsTitle = running
    ? (liveMetrics ? `实时生成速度（估算中）· 已输出约 ${liveMetrics.tokens} tokens` : '等待模型输出…')
    : (lastRunStats?.tokensPerSec
      ? `上轮生成速度 ${lastRunStats.tokensPerSec} tok/s · 输出 ${lastRunStats.outputTokens || (lastRunStats.usage && lastRunStats.usage.completion_tokens) || 0} tokens${lastRunStats.modelMs ? ` · 模型耗时 ${(lastRunStats.modelMs / 1000).toFixed(1)}s` : ''}`
      : '');
  const usageWindows = usageInfo && usageInfo.ok && usageInfo.windows ? usageInfo.windows : null;
  const usageTitle = usageWindows
    ? (['rolling', 'weekly', 'monthly'] as const).map((k) => {
      const w = usageWindows[k];
      if (!w) return '';
      const left = usageLeft(w);
      const reset = fmtResetTime(w.resetsAt);
      const winName = k === 'rolling' ? '5 小时窗口' : k === 'weekly' ? '本周窗口' : '本月窗口';
      return `${winName}：已用 ${w.percentUsed}%，剩余 ${left === null ? '—' : Math.round(left) + '%'}${reset ? `，重置于 ${reset}` : ''}`;
    }).filter(Boolean).join('\n') + '\n点击刷新额度（每 90 秒自动更新）'
    : (usageInfo && !usageInfo.ok ? (usageInfo.error || '暂无法查询额度') : '');
  useEffect(() => {
    if (!autoFollow) return;
    const raf = requestAnimationFrame(() => {
      const el = chatRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [streamSig, autoFollow]);

  const previewRev = useMemo(() => {
    const evs = session?.events || [];
    let n = 0; let lastId = '';
    for (const e of evs) {
      if (e && (e.tool === 'edit_file' || e.tool === 'write_file' || e.tool === 'restore_backup') && e.status === 'done') {
        n++; lastId = String(e.id || '');
      }
    }
    return `${session?.id || ''}|${n}|${lastId}|${project?.dir || ''}|${running ? 'r' : 's'}`;
  }, [session?.events, session?.id, project?.dir, running]);

  const wpEnabled = !!wallpaper?.enabled;
  const autoContrast = wpEnabled && wallpaper?.autoContrast !== false;
  const darkGlass = autoContrast && wpToneInfo?.tone === 'dark';
  const wpBusy = (wpToneInfo?.busy || 0) > 0.16;
  const effSurface = !wpEnabled ? 0.62
    : autoContrast
      ? (darkGlass ? Math.max(wallpaper!.surface, wpBusy ? 0.62 : 0.54) : Math.max(wallpaper!.surface, wpBusy ? 0.70 : 0.60))
      : wallpaper!.surface;
  const softSurface = Math.max(0.36, effSurface - 0.14);
  const greeting = (() => { const h = new Date().getHours(); return h < 6 ? '夜深了' : h < 12 ? '上午好' : h < 18 ? '下午好' : '晚上好'; })();
  /* 底部统计改为“整个会话”累计：sessionStats（已完成轮次）+ 当前运行中的实时统计 */
  const ss = session?.sessionStats || null;
  const liveRun = running ? liveUsage : null;
  const aggEstimated = !!(ss?.usageEstimated || liveRun?.usageEstimated);
  const footerPromptTok = Number(ss?.prompt_tokens || 0) + Number(liveRun?.usage?.prompt_tokens || 0);
  const footerCacheHitTok = Number(ss?.prompt_cache_hit_tokens || 0) + Number(liveRun?.usage?.prompt_cache_hit_tokens || 0);
  const footerCompletionTok = Number(ss?.completion_tokens || 0) + Number(liveRun?.usage?.completion_tokens || 0);
  const footerTotalTokens = Number(ss?.total_tokens || 0) + Number(liveRun?.usage?.total_tokens || 0)
    || (footerPromptTok + footerCompletionTok);
  const hasFooterUsage = footerTotalTokens > 0 || footerPromptTok > 0 || footerCompletionTok > 0;
  const footerUncachedTok = Math.max(0, footerPromptTok - footerCacheHitTok);
  const footerCachePct = footerPromptTok > 0 ? Math.round((footerCacheHitTok / footerPromptTok) * 100) : null;
  const fmtTok = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 10e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);
  const roundedCount = (session?.messages || []).filter((m) => m.role === 'user').length;
  const traceEvents = session?.events || [];
  const maxMsgStep = (session?.messages || []).reduce((mx, m) => Math.max(mx, Number((m as any).step) || 0), 0);
  // 整个会话总步数：按每个用户回合内最大的 step 累加（覆盖旧版本未写入 sessionStats 的轮次）
  const sessionStepsFromMessages = (() => {
    const msgs = session?.messages || [];
    let total = 0; let curMax = 0; let hasTurn = false;
    for (const m of msgs) {
      if (!m) continue;
      if (m.role === 'user') { if (hasTurn) total += curMax; curMax = 0; hasTurn = true; }
      else if (m.role === 'reasoning' || (m.role === 'assistant' && m.intermediate)) {
        const st = Number((m as any).step) || 0;
        if (st > curMax) curMax = st;
      }
    }
    if (hasTurn) total += curMax;
    return total;
  })();
  const aggSteps = (Number(ss?.steps) || 0) + (Number(liveRun?.steps) || 0);
  const totalSteps = Math.max(aggSteps, sessionStepsFromMessages) || maxMsgStep || traceEvents.length;
  const aggModelMs = (Number(ss?.modelMs) || 0) + (Number(liveRun?.modelMs) || 0);
  const aggOutputTokens = (Number(ss?.outputTokens) || 0) + (Number(liveRun?.outputTokens) || 0);
  const footerTps = displayTps;
  const ctxEstTokens = Math.ceil((session?.messages || []).reduce((n, m) => n + String(m.text || '').length, 0) / 4) + 1500;
  // 上下文占用只看最近一次模型请求的 prompt_tokens（不是累计计费用量）
  const contextTokensFromStats = Number(liveRun?.contextTokens || lastRunStats?.contextTokens || ss?.contextTokens || 0);
  const contextUsedTokens = contextTokensFromStats > 0 ? contextTokensFromStats : ctxEstTokens;
  const activeModelProfile = (agentCfg?.models || []).find((m) => m.active) || null;
  const ctxLimitFromSetting = !!(activeModelProfile?.contextLength && activeModelProfile.contextLength > 0);
  const ctxLimitInfo = ctxLimitFromSetting
    ? { limit: Number(activeModelProfile!.contextLength), label: fmtTok(Number(activeModelProfile!.contextLength)) }
    : contextLimitFor(agentCfg?.model || '');
  const contextPct = Math.max(0, Math.min(100, Math.round((contextUsedTokens / ctxLimitInfo.limit) * 100)));
  const ctxSysTokens = Math.min(contextUsedTokens, 2200);
  const ctxToolTokens = Math.min(Math.max(0, contextUsedTokens - ctxSysTokens), 12000);
  const ctxMsgTokens = Math.max(0, contextUsedTokens - ctxSysTokens - ctxToolTokens);
  const permLabel = agentCfg?.permission === 'full' ? '完全访问' : agentCfg?.permission === 'readonly' ? '只读模式' : '标准模式';

  const ctx: EmbedCtx = {
    view, setView,
    project, recent, sessions, activeId, session, agentCfg, account, streaming, agentStatus, running, approval,
    build, serialStatus, serialLines, probe, rtt, rttLines, toast,
    modelMenuSeq, openModelMenu,
    openProject, openCloneDialog, openAccountDialog: () => setAccountDialogOpen(true), openGithubDialog: () => setGithubDialogOpen(true), openWallpaperDialog: () => setWallpaperDialogOpen(true), openSettingsDialog: () => setSettingsDialogOpen(true), openRecent, redetectProject, updateProject, refreshProject, initProtocol,
    newSession, selectSession, deleteSession, clearSession, renameSession, duplicateSession, setSessionFlags, compactSession,
    sendMessage, stopAgent, respondApproval, saveAgentConfig,
    gitUi, switchGitBranch, toggleWorktree, openNewBranchDialog: () => { setBranchMenuOpen(false); setNewBranchDialog({ name: '', busy: false, err: '' }); },
    buildStart, flashStart, buildFlashStart, runProjectAction, buildStop, buildClear,
    serialOpen, serialClose, serialSend, serialClear,
    probeStart, probeStop, probeControl, rttStart, rttStop, rttWrite, rttClear,
  };

  return (
    <div
      className={`h-screen w-screen flex overflow-hidden app-bg relative isolate ${wpEnabled ? 'has-wallpaper' : ''} ${darkGlass ? 'kb-wp-dark' : ''}`}
      style={{ ['--kb-surface' as any]: effSurface, ['--kb-surface-soft' as any]: softSurface }}
    >
      {wallpaper?.enabled && <WallpaperLayer wallpaper={wallpaper} />}
      <Sidebar ctx={ctx} />

      <main className="relative z-10 flex-1 min-w-0 flex flex-col h-full min-h-0">
        {/* 顶部信息栏（DSH 风格）：工程 / 模式 / 子智能体 + 对话 / 轨迹 + Git 状态 */}
        <header
          className="drag-region relative shrink-0 header-glass"
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest('button, input, a, label')) return;
            void window.api.windowMaximizeToggle().then((r) => { if (r && r.ok) setWinMaximized(!!r.maximized); }).catch(() => {});
          }}
        >
          <div className="h-[44px] flex items-center justify-between pl-4 pr-[146px]">
            <div className="flex items-center gap-2 min-w-0 pl-1">
              <h1 className="text-[13.5px] font-semibold tracking-[-0.01em] truncate">{project ? project.name : 'KittyBro'}</h1>
              <span className={`chip !text-[9.5px] shrink-0 ${agentCfg?.permission === 'full' ? 'bg-[#ff3b30]/10 text-[#d92c22]' : agentCfg?.permission === 'readonly' ? 'bg-[#ff9f0a]/12 text-[#9a5b00]' : 'bg-black/[0.055] text-subink'}`} title="当前权限模式（可在输入框左下切换）">{permLabel}</span>
              {project && <span className="hidden sm:inline-flex items-center gap-1 text-[10.5px] text-subink/65 shrink-0"><IconGit size={11} className="opacity-60" />4 个子智能体</span>}
              {project && <span className="hidden lg:inline text-[10px] text-subink/50 truncate shrink-0">{project.kindLabel}{project.mcu ? ` · ${project.mcu}` : ''}</span>}
            </div>
            <div className="flex items-center gap-2 no-drag shrink-0">
              {!project && (
                <button className="btn-primary !py-1.5 !px-3 !text-[11.5px]" onClick={() => void openProject()}>
                  <IconFolder size={12} />导入工程
                </button>
              )}
              {(build.running || build.result) && (
                <button
                  onClick={() => setView('build')}
                  className={`inline-flex items-center gap-1.5 text-[10.5px] px-2.5 py-[5px] rounded-full font-medium border transition-all ${
                    build.running
                      ? 'bg-accent/[0.07] text-accent border-accent/20'
                      : build.result
                        ? (build.result.ok ? 'bg-[#34c759]/10 text-[#1d8f3f] border-[#34c759]/20' : 'bg-[#ff3b30]/[0.07] text-bad border-[#ff3b30]/20')
                        : 'bg-white/70 text-subink border-black/[0.06] hover:bg-white'
                  }`}
                  title="编译 / 烧录状态"
                >
                  {build.running ? <span className="spinner" /> : build.result ? (build.result.ok ? <IconCheck size={11} /> : <IconAlert size={11} />) : <IconHammer size={11} />}
                  {(() => {
                    const kind = (build.result && build.result.kind) || build.kind;
                    if (build.running) return kind === 'flash' ? '烧录中' : '编译中';
                    if (!build.result) return '构建';
                    const verb = build.result.kind === 'flash' ? '烧录' : '编译';
                    return build.result.ok ? `${verb}成功` : `${verb}失败`;
                  })()}
                </button>
              )}
              {serialStatus.open && (
                <button
                  onClick={() => setView('device')}
                  className="inline-flex items-center gap-1.5 text-[10.5px] px-2.5 py-[5px] rounded-full font-medium border transition-all bg-[#34c759]/10 text-[#1d8f3f] border-[#34c759]/20"
                  title="串口已连接（点击进入串口页）"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#34c759] pulse-dot" />
                  {serialStatus.path} · {serialStatus.baud}
                </button>
              )}
              {/* 悬停浮现：编译 / 烧录快捷按钮（展开时把左侧文字往左挤） */}
              <div className="group relative flex items-center h-7" onMouseEnter={() => setQuickHover(true)} onMouseLeave={() => setQuickHover(false)}>
                <div className={`flex items-center gap-1 overflow-hidden transition-all duration-300 ease-out group-hover:max-w-[190px] group-hover:opacity-100 ${quickHover ? 'max-w-[190px] opacity-100' : 'max-w-0 opacity-0'}`}>
                  <button
                    type="button"
                    onClick={() => void buildStart()}
                    disabled={!project || build.running}
                    title="编译当前工程"
                    className="inline-flex items-center gap-1 h-7 px-2 rounded-lg bg-black/[0.055] hover:bg-black/[0.09] text-[10.5px] font-medium text-ink/80 transition-colors shrink-0 disabled:opacity-40 disabled:pointer-events-none"
                  ><IconHammer size={11} />编译</button>
                  <button
                    type="button"
                    onClick={() => void flashStart()}
                    disabled={!project || build.running}
                    title="烧录固件到目标芯片"
                    className="inline-flex items-center gap-1 h-7 px-2 rounded-lg bg-black/[0.055] hover:bg-black/[0.09] text-[10.5px] font-medium text-ink/80 transition-colors shrink-0 disabled:opacity-40 disabled:pointer-events-none"
                  ><IconFlash size={11} />烧录</button>
                </div>
                <div className="w-[64px] h-full shrink-0 cursor-default" title="悬停显示编译 / 烧录快捷按钮" />
              </div>
            </div>
          </div>
          {/* 自绘透明玻璃窗口控制按钮（右上角，不再有原生纯白块） */}
          <div className="no-drag absolute right-0 top-0 z-20 flex items-stretch h-[36px]">
            <button className="win-btn w-[46px] flex items-center justify-center" title="最小化" onClick={() => void window.api.windowMinimize()}>
              <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2"><path d="M1.5 6h9" /></svg>
            </button>
            <button className="win-btn w-[46px] flex items-center justify-center" title={winMaximized ? '向下还原' : '最大化'} onClick={() => void window.api.windowMaximizeToggle().then((r) => { if (r && r.ok) setWinMaximized(!!r.maximized); }).catch(() => {})}>
              {winMaximized ? (
                <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1"><rect x="1.6" y="3.4" width="7" height="7" rx="1" /><path d="M3.6 3.2V2.2a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H8.6" /></svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1"><rect x="2" y="2" width="8" height="8" rx="1" /></svg>
              )}
            </button>
            <button className="win-btn win-close w-[46px] flex items-center justify-center" title="关闭" onClick={() => void window.api.windowClose()}>
              <IconX size={11} />
            </button>
          </div>
        </header>
        {view === 'agent' && <div className="chat-corner-fill" aria-hidden />}

        <div className="flex-1 min-h-0 flex">
          {view === 'plugins' ? (
            <Suspense fallback={<PageLoading />}><PluginsPage ctx={ctx} /></Suspense>
          ) : view === 'agent' ? (
          <section className="chat-surface flex-1 min-w-0 min-h-0 flex flex-col">
            <div className="relative flex-1 min-h-0 flex flex-col">
              {/* 消息流（已移除顶部会话头悬浮条：会话标题/状态在侧栏与底部状态栏，清空会话可用 /clear 或命令面板） */}
              <div
                ref={chatRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  setAutoFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
                }}
                className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden scroll-area"
              >
                <div className="mx-auto max-w-[820px] w-full min-w-0 px-6 py-6 min-h-full">
                  {items.length === 0 && !streaming && !running ? (
                    <div className="min-h-full flex flex-col items-center justify-center py-4 text-center">
                      <div className="w-full max-w-[780px] flex flex-col items-center">
                        <div className="flex items-center gap-2 text-[11px] text-subink/70">
                          <AgentMark size={20} />
                          <span>KittyBro · 嵌入式 AI 工程师</span>
                        </div>
                        <h2 className="mt-2 text-[24px] font-semibold tracking-[-0.03em]">{greeting}，接下来交给我吧</h2>
                        {(!agentCfg || !agentCfg.ready) && (
                          <button onClick={() => openModelMenu()}
                            className="mt-3 inline-flex items-center gap-2 text-[11px] px-3 py-1.5 rounded-full bg-[#ff9f0a]/10 text-[#b06a00] border border-[#ff9f0a]/20 hover:bg-[#ff9f0a]/15 transition-colors">
                            <IconAlert size={12} />模型尚未配置，点这里选择模型 / 填写 API Key
                          </button>
                        )}
                        <div className="mt-6 w-full text-left">
                          <Composer ctx={ctx} centered />
                        </div>
                        {project ? (
                          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                            {SUGGESTIONS.slice(0, 4).map((s) => (
                              <button key={s.title} onClick={() => void sendMessage(s.text)} title={s.desc}
                                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-black/[0.07] bg-white/70 hover:bg-white text-[11.5px] text-ink/80 hover:text-ink shadow-pill transition-colors">
                                <span className="text-subink/70">{s.icon}</span>{s.title}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                            <button className="btn-primary !py-1.5 !px-3.5 !text-[11.5px]" onClick={() => void openProject()}><IconFolder size={13} />导入嵌入式工程</button>
                            <button className="btn-soft !py-1.5 !px-3.5 !text-[11.5px]" onClick={openCloneDialog}>克隆 Git 仓库</button>
                          </div>
                        )}
                        {project && (
                          <div className="mt-3 text-[10px] text-subink/55 truncate max-w-full">
                            {project.name} · {project.kindLabel}{project.mcu ? ` · ${project.mcu}` : ''} · Flash {project.flashKb ? `${project.flashKb} KB` : '—'} / RAM {project.ramKb ? `${project.ramKb} KB` : '—'}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="chat-msg-list">
                      {blocks.map((b) => {
                        if (b.kind === 'msg') {
                          if (b.msg.role === 'user') return <UserMessage key={b.key} msg={b.msg} />;
                          if (b.msg.role === 'system') {
                            return (
                              <div key={b.key} className="flex items-center justify-center gap-3 my-4 event-enter">
                                <span className="h-px w-8 bg-black/[0.06]" />
                                <span className="text-[10.5px] text-subink/75 max-w-[70%] text-center break-words [overflow-wrap:anywhere]">{b.msg.text}</span>
                                <span className="h-px w-8 bg-black/[0.06]" />
                              </div>
                            );
                          }
                          return <AssistantMessage key={b.key} msg={b.msg} />;
                        }
                        const live = running && b.key === liveAttachKey;
                        return (
                          <RunBlock
                            key={b.key}
                            entries={b.entries}
                            msg={b.msg}
                            live={live}
                            waiting={live && waitingApproval}
                            liveReasoning={live ? (liveReasoning?.text || '') : ''}
                            liveText={live ? (streaming?.text || '') : ''}
                            step={live ? agentStatus?.step : undefined}
                            note={live ? agentStatus?.note : undefined}
                          />
                        );
                      })}
                      {showLiveStandalone && (
                        <RunBlock
                          key="live-run"
                          entries={[]}
                          live
                          waiting={waitingApproval}
                          liveReasoning={liveReasoning?.text || ''}
                          liveText={streaming?.text || ''}
                          step={agentStatus?.step}
                          note={agentStatus?.note}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>
              {!autoFollow && (
                <button
                  onClick={() => { setAutoFollow(true); const el = chatRef.current; if (el) el.scrollTop = el.scrollHeight; }}
                  className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-medium bg-ink text-white shadow-float"
                >
                  回到最新 ↓
                </button>
              )}
            </div>

            {/* 执行计划面板（update_plan 工具维护） */}
            {(session?.plan || []).length > 0 && (() => {
              const steps: PlanStep[] = session?.plan || [];
              const done = steps.filter((x) => x.status === 'completed').length;
              const cur = steps.find((x) => x.status === 'in_progress');
              return (
                <div className="shrink-0 px-6">
                  <div className="mx-auto max-w-[820px] mb-2 rounded-[14px] border border-black/[0.07] bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] event-enter">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11.5px] font-semibold">执行计划</span>
                      <span className="chip bg-black/[0.045] text-subink !text-[9.5px] !px-1.5 !py-[1px]">{done}/{steps.length} 完成</span>
                      {cur && <span className="text-[10.5px] text-accent font-medium truncate flex-1">当前：{cur.text}</span>}
                      {done === steps.length && <span className="text-[10.5px] text-[#1d8f3f] font-medium">全部完成</span>}
                    </div>
                    <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 max-h-[132px] overflow-y-auto scroll-area pr-0.5">
                      {steps.map((st) => (
                        <div key={st.id} className="flex items-start gap-1.5 text-[11px] leading-snug">
                          <span className={`mt-[2px] w-3 h-3 rounded-full shrink-0 flex items-center justify-center border ${
                            st.status === 'completed' ? 'bg-[#34c759] border-[#34c759] text-white'
                              : st.status === 'in_progress' ? 'border-accent text-accent'
                              : 'border-black/20 bg-white'
                          }`}>
                            {st.status === 'completed' ? <IconCheck size={7} /> : st.status === 'in_progress' ? <span className="w-1.5 h-1.5 rounded-full bg-accent pulse-dot" /> : null}
                          </span>
                          <span className={st.status === 'completed' ? 'text-subink/60 line-through' : st.status === 'in_progress' ? 'text-ink font-medium' : 'text-subink/80'}>{st.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* AI 结构化提问卡片（ask_user 工具） */}
            {question && question.sessionId === activeId && (
              <QuestionCard
                key={question.id}
                request={question}
                onSubmit={(ans) => void respondQuestion(ans)}
                onSkip={() => void respondQuestion([])}
              />
            )}

            {/* 审批卡片 */}
            {approval && (
              <div className="shrink-0 px-6">
                <div className="mx-auto max-w-[820px] mb-2 rounded-[16px] border border-[#ff9f0a]/35 bg-gradient-to-br from-[#fffaf0] to-[#fff4e0] px-4 py-3 event-enter shadow-[0_6px_24px_rgba(255,159,10,0.12)]">
                  <div className="flex items-start gap-3">
                    <span className="w-8 h-8 rounded-[10px] bg-[#ff9f0a]/15 text-[#b06a00] flex items-center justify-center shrink-0 mt-[1px]">
                      <IconAlert size={15} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[12.5px] font-semibold text-[#8a5200]">需要你的确认</span>
                        <span className="chip bg-[#ff9f0a]/15 text-[#a35f00]">高风险操作</span>
                      </div>
                      <div className="mt-1 text-[12px] text-ink/85 leading-relaxed">{approval.summary}</div>
                      <div className="mt-1.5 rounded-lg bg-white/70 border border-[#ff9f0a]/15 px-2 py-1 text-[10px] text-subink font-mono truncate">
                        {approval.tool} {JSON.stringify(approval.args || {}).slice(0, 200)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button className="btn-soft !py-1.5 !px-3 !text-[11.5px]" onClick={() => void respondApproval(false)}>拒绝</button>
                      <button className="inline-flex items-center gap-1 rounded-lg bg-[#b06a00] text-white px-3 py-1.5 text-[11.5px] font-medium hover:bg-[#965a00] transition-colors shadow-[0_2px_8px_rgba(176,106,0,0.25)]"
                        onClick={() => void respondApproval(true)}>
                        <IconCheck size={11} />允许执行
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {(items.length > 0 || streaming || running) && <Composer ctx={ctx} />}
          </section>
          ) : (
            <Suspense fallback={<PageLoading />}><WorkspacePage ctx={ctx} kind={view} /></Suspense>
          )}
          {previewTabs.length > 0 && previewActive && (
            <PreviewPane
              tabs={previewTabs}
              active={previewActive}
              projectDir={project?.dir}
              refreshRev={previewRev}
              width={previewWidth}
              onSelect={setPreviewActive}
              onCloseTab={closePreviewTab}
              onCloseAll={closePreviewAll}
              onResizeStart={startPreviewResize}
            />
          )}
        </div>

        {/* 底部状态栏（DSH 风格）：居中显示轮/步/TPS · Token/缓存 · 上下文容量，点击弹出详细卡片 */}
        <footer className="relative shrink-0 h-[34px] px-4 flex items-center justify-center gap-1.5 bg-transparent text-[10.5px] text-subink/75 select-none">
          {footerPanel && <div className="fixed inset-0 z-40" onClick={() => setFooterPanel(null)} />}
          {toastMsg && (
            <span className="absolute left-4 inset-y-0 max-w-[26%] inline-flex items-center gap-1.5 text-ink font-medium truncate event-enter pointer-events-none" title={toastMsg}>
              <span className="w-3.5 h-3.5 rounded-full bg-[#34c759]/[0.12] text-[#1d8f3f] flex items-center justify-center shrink-0"><IconCheck size={9} /></span>
              <span className="truncate">{toastMsg}</span>
            </span>
          )}
          <div className="relative z-50 flex items-center gap-1">
            {/* 会话统计 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setFooterPanel(footerPanel === 'session' ? null : 'session')}
                className={`inline-flex items-center gap-1.5 h-[24px] px-2 rounded-lg transition-colors ${footerPanel === 'session' ? 'bg-black/[0.08] text-ink' : 'hover:bg-black/[0.055] hover:text-ink'}`}
                title="会话统计（点击查看详情）"
              >
                <IconClock size={11} className="opacity-65" />
                <span className="mono-num">{roundedCount} 轮 {totalSteps} 步 · {footerTps !== null ? Math.round(footerTps) : '—'} tok/s</span>
              </button>
              {footerPanel === 'session' && (
                <div className="absolute bottom-full mb-2 left-0 w-[288px] rounded-[15px] bg-white text-ink p-4 shadow-float border border-black/[0.08] event-enter text-left">
                  <div className="flex items-center justify-between gap-3 pb-2.5 mb-2 border-b border-black/[0.06]">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold"><IconClock size={13} />会话统计</span>
                    <span className="text-[12px] font-semibold mono-num">{roundedCount} 轮 {totalSteps} 步</span>
                  </div>
                  {([
                    ['工具调用', `${traceEvents.length} 次`],
                    ['模型用时', fmtDur(aggModelMs)],
                    ['输出速度 (TPS)', footerTps !== null ? `${Math.round(footerTps)} tok/s` : '—'],
                    ['输出 tokens', String(aggOutputTokens || footerCompletionTok || 0)],
                  ] as const).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between gap-3 py-[5px] text-[11px]"><span className="text-subink">{k}</span><span className="mono-num text-ink font-medium">{v}</span></div>
                  ))}
                </div>
              )}
            </div>
            {/* Token 与缓存 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setFooterPanel(footerPanel === 'tokens' ? null : 'tokens')}
                className={`inline-flex items-center gap-1.5 h-[24px] px-2 rounded-lg transition-colors ${footerPanel === 'tokens' ? 'bg-black/[0.08] text-ink' : 'hover:bg-black/[0.055] hover:text-ink'}`}
                title="Token 用量（点击查看详情）"
              >
                <IconMemory size={11} className="opacity-65" />
                <span className="mono-num">{hasFooterUsage ? fmtTok(footerTotalTokens) : '—'} tok · 缓存命中 {footerCachePct !== null ? `${footerCachePct}%` : '—'}</span>
              </button>
              {footerPanel === 'tokens' && (
                <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 w-[288px] rounded-[15px] bg-white text-ink p-4 shadow-float border border-black/[0.08] event-enter text-left">
                  <div className="flex items-center justify-between gap-3 pb-2.5 mb-2 border-b border-black/[0.06]">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold"><IconMemory size={13} />Token 用量</span>
                    <span className="text-[12px] font-semibold mono-num">{hasFooterUsage ? footerTotalTokens.toLocaleString() : '—'} tok</span>
                  </div>
                  {([
                    ['缓存命中', footerCachePct !== null ? `${footerCachePct}%` : '—'],
                    ['缓存读取', hasFooterUsage ? `${footerCacheHitTok.toLocaleString()} tok` : '—'],
                    ['未缓存输入', hasFooterUsage ? `${footerUncachedTok.toLocaleString()} tok` : '—'],
                    ['输出', hasFooterUsage ? `${footerCompletionTok.toLocaleString()} tok` : '—'],
                  ] as const).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between gap-3 py-[5px] text-[11px]"><span className="text-subink">{k}</span><span className="mono-num text-ink font-medium">{v}</span></div>
                  ))}
                  <div className="mt-2 pt-2 border-t border-black/[0.06] text-[9.5px] text-subink/60">
                    {ss?.migratedFromLastRun ? '旧版本未保存历史轮次用量：当前累计含最近一轮及后续轮次' : (aggEstimated ? '会话累计（含估算值：部分请求接口未返回 usage，按字符估算）' : '整个会话累计 Token 用量（全部轮次多步累加）')} · 缓存命中 = 缓存读取 / 累计输入
                  </div>
                </div>
              )}
            </div>
            {/* 上下文容量 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setFooterPanel(footerPanel === 'context' ? null : 'context')}
                className={`inline-flex items-center gap-1.5 h-[24px] px-2 rounded-lg transition-colors ${footerPanel === 'context' ? 'bg-black/[0.08] text-ink' : 'hover:bg-black/[0.055] hover:text-ink'}`}
                title="上下文容量（点击查看详情）"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" className="opacity-80"><circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="2.4" opacity="0.22" /><circle cx="12" cy="12" r="8.5" stroke="#0a84ff" strokeWidth="2.4" strokeLinecap="round" strokeDasharray={`${Math.max(0.01, contextPct / 100) * 53.4} 53.4`} transform="rotate(-90 12 12)" /></svg>
                <span className="mono-num">{contextPct}%</span>
              </button>
              {footerPanel === 'context' && (
                <div className="absolute bottom-full mb-2 right-0 w-[300px] rounded-[15px] bg-white text-ink p-4 shadow-float border border-black/[0.08] event-enter text-left">
                  <div className="flex items-center justify-between gap-3 mb-1">
                    <span className="text-[12px] font-semibold">上下文已用 {contextPct}%</span>
                    <span className="text-[11px] text-subink mono-num">~{fmtTok(contextUsedTokens)} / {ctxLimitInfo.label}</span>
                  </div>
                  <div className="mt-2 h-[6px] rounded-full bg-black/[0.08] overflow-hidden flex">
                    <div className="bg-black/25 h-full" style={{ width: `${Math.min(100, (ctxSysTokens / ctxLimitInfo.limit) * 100)}%` }} />
                    <div className="bg-[#a78bfa] h-full" style={{ width: `${Math.min(100, (ctxToolTokens / ctxLimitInfo.limit) * 100)}%` }} />
                    <div className="bg-[#3b82f6] h-full" style={{ width: `${Math.min(100, (ctxMsgTokens / ctxLimitInfo.limit) * 100)}%` }} />
                  </div>
                  <div className="mt-3 space-y-1.5 text-[11px]">
                    {([
                      ['bg-black/25', '系统提示词', ctxSysTokens],
                      ['bg-[#a78bfa]', '工具定义', ctxToolTokens],
                      ['bg-[#3b82f6]', '对话消息', ctxMsgTokens],
                    ] as const).map(([c, label, val]) => (
                      <div key={label} className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-[2px] ${c}`} />
                        <span className="text-subink flex-1">{label}</span>
                        <span className="mono-num text-ink font-medium">~{fmtTok(val)}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2.5 pt-2 border-t border-black/[0.06] text-[9.5px] text-subink/60">{contextTokensFromStats > 0 ? '上下文占用来自最近一次模型请求的 prompt_tokens；' : '尚无请求记录，按会话文本估算；'}{ctxLimitFromSetting ? '容量来自模型设置。' : '容量按当前模型估算。'}</div>
                </div>
              )}
            </div>
          </div>
          <div className="absolute right-4 inset-y-0 flex items-center gap-2.5 shrink-0">
            {isOpenCodeModel && agentCfg?.apiKeySet && (
              usageWindows ? (
                <span
                  onClick={() => void refreshUsage()}
                  className="hidden sm:inline-flex items-center gap-1.5 shrink-0 cursor-pointer hover:text-ink transition-colors"
                  title={usageTitle}
                >
                  <span className="text-subink/50">额度</span>
                  {(['rolling', 'weekly', 'monthly'] as const).map((k) => {
                    const w = usageWindows[k];
                    const left = usageLeft(w);
                    if (left === null) return null;
                    const tone = left <= 10 ? 'text-[#d93025]' : left <= 25 ? 'text-[#b7791f]' : 'text-subink/75';
                    return <span key={k} className={`mono-num ${tone}`}>{USAGE_WINDOW_LABEL[k]}剩{Math.round(left)}%</span>;
                  })}
                </span>
              ) : (usageInfo && !usageInfo.ok) ? (
                <span className="hidden sm:inline shrink-0 text-subink/45" title={usageTitle}>额度 —</span>
              ) : null
            )}
            {running && <span className="text-accent font-medium inline-flex items-center gap-1"><span className="spinner" />运行中</span>}
          </div>
        </footer>
      </main>

      {importDialog && (
        <div className="fixed inset-0 z-[60] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => setImportDialog(null)}>
          <div className="w-[440px] max-w-[92vw] rounded-[18px] bg-white border border-black/[0.08] shadow-float p-5 event-enter" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-[10px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconFolder size={17} /></span>
              <div className="min-w-0 flex-1">
                <h3 className="text-[15px] font-semibold">导入工程</h3>
                <p className="mt-0.5 text-[11.5px] text-subink leading-relaxed">为这个工程取个显示名称；留空则使用文件夹名称。</p>
              </div>
            </div>
            <div className="mt-3 rounded-[10px] bg-black/[0.035] px-2.5 py-2 font-mono text-[10.5px] text-subink break-all">{importDialog.dir}</div>
            <label className="field-label mt-3.5">工程名称</label>
            <input
              autoFocus
              className="field"
              value={importDialog.name}
              placeholder={`留空则使用文件夹名：${importDialog.defaultName}`}
              onChange={(e) => setImportDialog({ ...importDialog, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); void confirmImport(); }
                if (e.key === 'Escape') setImportDialog(null);
              }}
            />
            <div className="mt-1.5 text-[10.5px] text-subink/65">仅影响 KittyBro 里的显示名称，不会修改工程目录与文件。</div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button className="btn-soft !px-3.5 !py-1.5" onClick={() => setImportDialog(null)}>取消</button>
              <button className="btn-primary !px-3.5 !py-1.5" onClick={() => void confirmImport()}>导入工程</button>
            </div>
          </div>
        </div>
      )}

      {accountDialogOpen && (
        <AccountModal
          open={accountDialogOpen}
          account={account}
          onChange={(a) => setAccount(a)}
          onClose={() => setAccountDialogOpen(false)}
          toast={toast}
          onOpenGithub={() => { setAccountDialogOpen(false); setGithubDialogOpen(true); }}
        />
      )}

      {githubDialogOpen && (
        <GithubModal
          open={githubDialogOpen}
          account={account}
          project={project}
          onChange={(a) => setAccount(a)}
          onClose={() => setGithubDialogOpen(false)}
          toast={toast}
        />
      )}

      {settingsDialogOpen && (
        <SettingsModal open={settingsDialogOpen} ctx={ctx} onClose={() => setSettingsDialogOpen(false)} />
      )}

      {wallpaperDialogOpen && (
        <WallpaperModal
          open={wallpaperDialogOpen}
          wallpaper={wallpaper || { enabled: false, configured: false, exists: false, kind: 'image', name: '', path: '', url: '', opacity: 0.6, blur: 0, dim: 0.12, surface: 0.62, fit: 'cover' }}
          onChange={(w) => setWallpaper(w)}
          onClose={() => setWallpaperDialogOpen(false)}
          toast={toast}
        />
      )}

      {cloneDialog && (
        <div className="fixed inset-0 z-[60] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => { if (!cloneDialog.busy) setCloneDialog(null); }}>
          <div className="w-[480px] max-w-[92vw] rounded-[18px] bg-white border border-black/[0.08] shadow-float p-5 event-enter" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-[10px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconFolder size={17} /></span>
              <div className="min-w-0 flex-1">
                <h3 className="text-[15px] font-semibold">克隆 Git / GitHub 仓库</h3>
                <p className="mt-0.5 text-[11.5px] text-subink leading-relaxed">克隆到「文档/KittyBroProjects」并自动识别嵌入式工程类型、工具链与产物。</p>
              </div>
            </div>
            <label className="field-label mt-3.5">仓库地址</label>
            <input
              autoFocus
              className="field font-mono !text-[11px]"
              value={cloneDialog.url}
              placeholder="https://github.com/user/repo.git 或 git@github.com:user/repo.git"
              onChange={(e) => setCloneDialog({ ...cloneDialog, url: e.target.value, err: '' })}
              disabled={cloneDialog.busy}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void confirmClone(); } if (e.key === 'Escape' && !cloneDialog.busy) setCloneDialog(null); }}
            />
            <label className="field-label mt-3">本地目录名（可选）</label>
            <input
              className="field"
              value={cloneDialog.name}
              placeholder="留空则使用仓库名"
              onChange={(e) => setCloneDialog({ ...cloneDialog, name: e.target.value })}
              disabled={cloneDialog.busy}
            />
            {cloneDialog.err && <div className="mt-2 text-[10.5px] text-bad leading-relaxed break-all">{cloneDialog.err}</div>}
            <div className="mt-1.5 text-[10.5px] text-subink/65">克隆完成后会自动打开工程并加入最近工程列表；私有仓库需本机已配置 Git 凭据（SSH Key / 凭据管理器）。</div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button className="btn-soft !px-3.5 !py-1.5" disabled={cloneDialog.busy} onClick={() => setCloneDialog(null)}>取消</button>
              <button className="btn-primary !px-3.5 !py-1.5" disabled={cloneDialog.busy} onClick={() => void confirmClone()}>
                {cloneDialog.busy ? '克隆中…' : '克隆并导入'}
              </button>
            </div>
          </div>
        </div>
      )}

      {newBranchDialog && (
        <div className="fixed inset-0 z-[60] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => { if (!newBranchDialog.busy) setNewBranchDialog(null); }}>
          <div className="w-[400px] max-w-[92vw] rounded-[18px] bg-white border border-black/[0.08] shadow-float p-5 event-enter" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <span className="w-9 h-9 rounded-[10px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconGit size={17} /></span>
              <div className="min-w-0 flex-1">
                <h3 className="text-[15px] font-semibold">新建分支</h3>
                <p className="mt-0.5 text-[11.5px] text-subink leading-relaxed">从当前分支 <span className="font-mono">{gitUi?.branch}</span> 创建并切换。</p>
              </div>
            </div>
            <label className="field-label mt-3.5">分支名</label>
            <input
              autoFocus
              className="field font-mono !text-[11px]"
              value={newBranchDialog.name}
              placeholder="feat/dot-matrix-scroll"
              onChange={(e) => setNewBranchDialog({ ...newBranchDialog, name: e.target.value, err: '' })}
              disabled={newBranchDialog.busy}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void confirmCreateBranch(); } if (e.key === 'Escape' && !newBranchDialog.busy) setNewBranchDialog(null); }}
            />
            {newBranchDialog.err && <div className="mt-2 text-[10.5px] text-bad leading-relaxed break-all">{newBranchDialog.err}</div>}
            <div className="mt-1.5 text-[10.5px] text-subink/65">工作区有未提交改动时会一并带到新分支；建议先确认 git 状态。</div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button className="btn-soft !px-3.5 !py-1.5" disabled={newBranchDialog.busy} onClick={() => setNewBranchDialog(null)}>取消</button>
              <button className="btn-primary !px-3.5 !py-1.5" disabled={newBranchDialog.busy} onClick={() => void confirmCreateBranch()}>{newBranchDialog.busy ? '创建中…' : '创建并切换'}</button>
            </div>
          </div>
        </div>
      )}

      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            mode={paletteMode}
            onClose={() => setPaletteOpen(false)}
            ctx={ctx}
          />
        </Suspense>
      )}

      {confirmClear && (
        <div className="fixed inset-0 z-[100] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => setConfirmClear(false)}>
          <div className="w-[370px] max-w-[90vw] rounded-[16px] bg-white border border-black/[0.08] shadow-float p-4 event-enter" onClick={(e) => e.stopPropagation()}>
            <div className="text-[13.5px] font-semibold">清空当前会话</div>
            <div className="mt-1.5 text-[11.5px] text-subink leading-relaxed">将清除当前会话的全部消息与工具记录，此操作无法恢复。</div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button autoFocus className="btn-soft !py-1.5 !px-3 !text-[11.5px]" onClick={() => setConfirmClear(false)}>取消</button>
              <button className="btn-danger !py-1.5 !px-3 !text-[11.5px]" onClick={() => { setConfirmClear(false); void clearSession(); }}>清空</button>
            </div>
          </div>
        </div>
      )}


    </div>
  );
}
