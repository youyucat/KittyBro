import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, isDesktop } from "./api";
import TeamView, { MemberAvatar } from "./TeamView";
import MemoryView from "./MemoryView";
import Markdown from "./Markdown";
import OfficeView from "./OfficeView";
import type {
  AgentEvent, AgentProfile, ManagerPlan, PairingInvite, ProjectSnapshot, RecentProject, Session, Task,
  TeamMember, TeamView as TeamData, VerificationEvidenceSummary, VerifierVerdict, WorktreeDiff,
} from "./types";

type View = "office" | "workbench" | "team" | "memory";
type Toast = { kind: "info" | "error"; text: string };

const CAP_LABELS: Record<string, string> = {
  git: "Git", "agents-contract": "AGENTS 契约", "project-policy": "项目策略",
  "agent-task-cards": "任务卡", "agent-skills": "Skills", "embedded-ai-governance": "Embedded AI",
  "cmake-presets": "CMake Presets", cmake: "CMake", platformio: "PlatformIO",
  "profile-build-script": "Profile 构建", "node-project": "Node", "platformio-state": "PIO 环境",
  "tauri-desktop": "Tauri", cubemx: "CubeMX", "keil-mdk": "Keil", tests: "Tests",
  "github-actions": "Actions", "firmware-artifacts": "固件制品",
  "esp-idf": "ESP-IDF", esp32: "ESP32", zephyr: "Zephyr", arduino: "Arduino", iar: "IAR", make: "Make",
  "rust-project": "Rust", "rust-embedded": "Rust 嵌入式", stm32cubeide: "STM32CubeIDE",
  "pico-sdk": "Pico SDK", rp2040: "RP2040",
  "esp-idf-workspace": "ESP-IDF 工作区", "embedded-workspace": "多工程工作区",
  gd32: "GD32", gigadevice: "GigaDevice", gd32f407: "GD32F407", stm32: "STM32", stm32f407: "STM32F407", "python-tools": "Python 工具",
};
function capLabel(cap: string) {
  if (CAP_LABELS[cap]) return CAP_LABELS[cap];
  if (cap.startsWith("target-")) {
    const raw = cap.slice(7).toUpperCase();
    return "MCU " + raw.replace(/^ESP32([A-Z0-9].*)$/, "ESP32-$1");
  }
  return cap;
}

function time(ts: number) {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
function shortPath(p: string, max = 34) {
  return p.length <= max ? p : `${p.slice(0, 12)}…${p.slice(-max + 13)}`;
}

function Mark({ small = false }: { small?: boolean }) {
  return (
    <span className={small ? "mark small" : "mark"} aria-hidden="true">
      <img src="/embedagent-icon.png" alt="" draggable={false} />
    </span>
  );
}

function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
    home: <><path d="M4 11.5 12 4l8 7.5V20h-5v-5H9v5H4z"/><path d="M9 8V4h3v2"/></>,
    agents: <><circle cx="12" cy="7" r="3"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/><path d="M18 3.5v2M21 7h-2"/></>,
    team: <><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.3"/><path d="M3 20v-1.5A5.5 5.5 0 0 1 8.5 13h1A5.5 5.5 0 0 1 15 18.5V20M16 14a4 4 0 0 1 5 3.9V20"/></>,
    evidence: <><path d="M5 3h10l4 4v14H5z"/><path d="M9 12h6M9 16h6M9 8h2"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/></>,
    plus: <><path d="M12 5v14M5 12h14"/></>,
    folder: <><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6"/></>,
    stop: <><rect x="6" y="6" width="12" height="12" rx="2"/></>,
    send: <><path d="m4 4 17 8-17 8 3-8z"/><path d="M7 12h14"/></>,
    chevron: <><path d="m9 6 6 6-6 6"/></>,
    branch: <><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 5-12 3-12 7"/></>,
    shield: <><path d="M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-5"/></>,
    terminal: <><path d="m5 7 5 5-5 5M12 17h7"/></>,
    dot: <><circle cx="12" cy="12" r="4"/></>,
    close: <><path d="m6 6 12 12M18 6 6 18"/></>,
  };
  return <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: string }) {
  return <span className={`pill ${tone}`}>{children}</span>;
}

function Welcome({ recent, onOpen, busy, path, setPath, error, onPick, picking }: {
  recent: RecentProject[]; onOpen: (path: string) => void; busy: boolean; path: string;
  setPath: (v: string) => void; error?: string; onPick: () => void; picking: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let offDrop: (() => void) | undefined;
    let offDrag: (() => void) | undefined;
    api.onProjectDrop((paths) => { const first = paths.find((p) => p.trim()); if (first) onOpen(first); }).then((off) => { if (cancelled) off(); else offDrop = off; }).catch(() => undefined);
    api.onProjectDrag((active) => setDragging(active)).then((off) => { if (cancelled) off(); else offDrag = off; }).catch(() => undefined);
    return () => { cancelled = true; offDrop?.(); offDrag?.(); };
  }, [onOpen]);
  return (
    <main className={`welcome ${dragging ? "dragging" : ""}`}>
      {dragging && <div className="welcome-drop-overlay"><div><Icon name="folder" /><b>松开以打开工程目录</b><span>支持选择任意嵌入式工程；自动展开外层包装目录</span></div></div>}
      <div className="welcome-glow" />
      <div className="welcome-card">
        <div className="welcome-mark"><Mark /></div>
        <div className="eyebrow">KITTYBRO · EMBEDDED AGENT DEVELOPMENT ENVIRONMENT</div>
        <h1>把工程、Agent 和证据<br /><em>放进同一张工作台。</em></h1>
        <p className="welcome-lead">打开一个真实嵌入式工程。KittyBro 先读懂它的契约、任务、构建与风险，再让外面的 Agent 进来工作。</p>
        <form className="open-row" onSubmit={(e) => { e.preventDefault(); onOpen(path); }}>
          <span className="open-icon"><Icon name="folder" /></span>
          <input aria-label="工程路径" value={path} onChange={(e) => setPath(e.target.value)} placeholder="例如 F:\Project\robomaster\RM-JIT-RC" autoFocus />
          <button className="primary-btn" disabled={busy || !path.trim()}>{busy ? "正在建立工程卡…" : "打开工程"}<Icon name="arrow" /></button>
        </form>
        <div className="welcome-pick-row"><button type="button" className="ghost-btn welcome-pick-btn" onClick={onPick} disabled={busy || picking}><Icon name="folder" />{picking ? "正在打开资源管理器…" : "从资源管理器选择文件夹…"}</button><span>也可以直接把工程文件夹拖进窗口</span></div>
        {error && <div className="inline-error">{error}</div>}
        {recent.length > 0 && (
          <div className="recent-block">
            <div className="section-kicker">最近工程</div>
            <div className="recent-list">
              {recent.slice(0, 5).map((p) => (
                <button key={p.path} className="recent-item" onClick={() => onOpen(p.path)} disabled={busy}>
                  <span className="recent-glyph">{p.name.slice(0, 2).toUpperCase()}</span>
                  <span className="recent-copy"><b>{p.name}</b><small>{shortPath(p.path, 52)}</small></span>
                  <span className="recent-meta">{p.branch || "no git"}<Icon name="chevron" /></span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="welcome-foot"><span><i className="live-dot" /> Rust core · event-driven</span><span>只读导入 · 不自动构建或烧录</span></div>
      </div>
      {!isDesktop() && <div className="browser-warning">当前是浏览器预览。请使用 Tauri 桌面应用执行真实工程扫描与 Agent 会话。</div>}
    </main>
  );
}

function TaskModal({ onClose, onCreate }: {
  onClose: () => void; onCreate: (data: { title: string }) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try { await onCreate({ title }); } finally { setBusy(false); }
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal task-topic-modal" onSubmit={submit}>
        <div className="modal-head"><div><div className="section-kicker">NEW TASK · TOPIC ONLY</div><h2>新建任务主题</h2></div><button type="button" className="icon-btn" onClick={onClose}><Icon name="close" /></button></div>
        <label>任务主题<input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="例如：固件启动初始化风险排查" autoFocus /></label>
        <div className="modal-note"><Icon name="shield" />任务只是一个主题，不预先绑定岗位、Profile 或 Agent。创建后与总管对接说明具体要求，由总管决定叫哪些岗位的工程师，并在这个主题下创建专属会话。</div>
        <div className="modal-actions"><button type="button" className="ghost-btn" onClick={onClose}>取消</button><button className="primary-btn" disabled={busy || !title.trim()}>{busy ? "正在创建…" : "创建任务"}<Icon name="arrow" /></button></div>
      </form>
    </div>
  );
}

function PlanCard({ plan, status, roleName, onDecide, onCancel, roles, onReassign }: { plan: ManagerPlan; status: string; roleName: (id: string) => string; onDecide: (id: string, approve: boolean) => Promise<void> | void; onCancel?: (id: string) => Promise<void> | void; roles?: { id: string; shortTitle: string }[]; onReassign?: (planId: string, stepIndex: number, roleId: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  async function decide(approve: boolean) {
    if (busy) return;
    setBusy(approve ? "approve" : "reject");
    try { await onDecide(plan.id, approve); } finally { setBusy(null); }
  }
  async function cancelPlan() {
    if (busy) return;
    setBusy("cancel");
    try { await onCancel?.(plan.id); } finally { setBusy(null); }
  }
  const pending = status === "pending_approval";
  const label = status === "pending_approval" ? "等待你批准" : status === "cancelled" ? "已取消" : status === "approved" ? "已批准并派工" : status === "rejected" ? "已拒绝" : status === "failed" ? "执行失败" : status === "running" ? "执行中" : status === "completed" ? "全部完成" : status === "blocked" ? "存在阻塞" : status === "dispatching" ? "正在派工…" : status;
  const stepLabel = (s: string) => s === "pending" ? "等待前置" : s === "dispatching" ? "派发中" : s === "dispatched" ? "进行中" : s === "completed" ? "已完成" : s === "failed" ? "失败" : s === "cancelled" ? "已取消" : s === "blocked" ? "被阻塞" : s;
  return <div className={`plan-card ${status}`}><div className="plan-head"><span>CHIEF OF STAFF · 调度方案</span><b>{label}</b></div><h3>{plan.title}</h3><p className="plan-summary">{plan.summary}</p><div className="plan-steps">{plan.steps.map((s, i) => { const st = plan.stepStatuses?.[i] || (status === "completed" ? "completed" : "pending"); return <div className={`plan-step ${st}`} key={`${plan.id}-${i}`}><span className="plan-index">{String(i + 1).padStart(2, "0")}</span><div><div className="plan-step-title"><b>{s.title}</b><span className={`step-badge ${st}`}>{stepLabel(st)}</span></div><div className="plan-role">{roleName(s.roleId)}</div>{onReassign && roles && roles.length > 0 && (pending || (["running", "dispatching"].includes(status) && st === "pending")) && <select className="plan-reassign" title="动态改派这个尚未派出的步骤" value={s.roleId} onChange={(e) => onReassign(plan.id, i, e.target.value)}>{roles.filter((r) => r.id !== "chief_of_staff").map((r) => <option key={r.id} value={r.id}>{r.shortTitle}</option>)}</select>}<p>{s.goal}</p>{s.reason && <small>调度理由：{s.reason}</small>}{s.acceptance && <small>验收线索：{s.acceptance}</small>}{s.dependsOn && s.dependsOn.length > 0 && <small className="plan-depends">依赖步骤：{s.dependsOn.map((d) => String(d + 1).padStart(2, "0")).join("、")}</small>}{plan.stepSessionIds?.[i] && <small className="mono">专属会话：{plan.stepSessionIds[i]}</small>}</div></div>; })}</div>{plan.error && <div className="inline-error">{plan.error}</div>}{pending ? <div className="plan-actions"><button className="ghost-btn small" disabled={!!busy} onClick={() => void decide(false)}>{busy === "reject" ? "拒绝中…" : "拒绝方案"}</button><button className="primary-btn small" disabled={!!busy} onClick={() => void decide(true)}>{busy === "approve" ? "正在派出岗位…" : `批准并派出 ${plan.steps.length} 个岗位`}</button></div> : <div><div className="plan-foot">批准后按步骤依赖自动派工：只有前置步骤成功完成，后续步骤才会派出；失败/取消不会假装完成。</div>{["running", "dispatching", "approved"].includes(status) && <div className="plan-actions"><button className="ghost-btn small danger" disabled={!!busy} onClick={() => void cancelPlan()}>{busy === "cancel" ? "取消中…" : "取消方案（停止后续派工）"}</button></div>}</div>}</div>;
}

function InlineSerialPanel({ panelId, projectRoot, params }: { panelId: string; projectRoot: string; params: Record<string, unknown> }) {
  const key = `panel:${panelId}`;
  const [ports, setPorts] = useState<Array<{ path: string; friendlyName?: string; manufacturer?: string }>>([]);
  const [pathName, setPathName] = useState(typeof params.path === "string" ? params.path : "");
  const [baud, setBaud] = useState(typeof params.baudRate === "number" ? String(params.baudRate) : "115200");
  const [isOpen, setIsOpen] = useState(false);
  const [chunks, setChunks] = useState<Array<{ t: number; text: string }>>([]);
  const [input, setInput] = useState("");
  const [hexMode, setHexMode] = useState(false);
  const [appendNewline, setAppendNewline] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [captureInfo, setCaptureInfo] = useState<{ dir?: string; logPath?: string; ndjsonPath?: string; active?: boolean }>({});
  const [captureDraftNotice, setCaptureDraftNotice] = useState("");
  async function saveCaptureDraft() {
    if (!captureInfo.dir) return;
    setCaptureDraftNotice("正在保存草稿…");
    try {
      const recent = chunks.slice(-8).map((c) => c.text).join("").slice(-1200);
      const r = await api.memoryCall("auto_draft_event", { root: projectRoot, source_kind: "capture", source_ref: captureInfo.logPath || captureInfo.dir, board: "experience", title: `串口采集记录：${pathName || "serial"} @ ${baud}`, claim: `串口采集 ${pathName || "未指定端口"} @ ${baud}，共 ${chunks.length} 个片段。最近输出摘要：${recent || "（无文本输出）"}。请人工补充异常根因与适用条件后验证。`, evidence_refs: [{ kind: "capture", ref: captureInfo.logPath || captureInfo.dir }] });
      setCaptureDraftNotice(r.alreadyExists ? "该采集记录已有草稿。" : `已创建草稿 ${r.threadId || ""}；请到工程吧人工验证。`);
    } catch (e) { setCaptureDraftNotice(String(e)); }
  }
  async function refreshPorts() {
    try {
      const r = await api.panelTool(key, "serial-list", {});
      const list = (Array.isArray(r.ports) ? r.ports : []) as Array<{ path: string; friendlyName?: string; manufacturer?: string }>;
      setPorts(list);
      if (!pathName && list[0]) setPathName(list[0].path);
    } catch (e) { setError(String(e)); }
  }
  useEffect(() => {
    void refreshPorts();
    api.panelTool(key, "serial-state", {}).then((r) => {
      const s = (r.state || {}) as { open?: boolean; path?: string; baudRate?: number; chunks?: Array<{ t: number; text: string }>; captureDir?: string; logPath?: string; ndjsonPath?: string };
      if (s.open) { setIsOpen(true); if (s.path) setPathName(s.path); if (s.baudRate) setBaud(String(s.baudRate)); }
      setChunks(Array.isArray(s.chunks) ? s.chunks : []);
      if (s.captureDir) setCaptureInfo({ dir: s.captureDir, logPath: s.logPath, ndjsonPath: s.ndjsonPath, active: !!s.open });
    }).catch(() => undefined);
    // 面板卸载不再关闭串口或 sidecar：采集由运行时持续持有，切换会话/滚动离开不会中断。
  }, []);
  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => {
      api.panelTool(key, "serial-state", {}).then((r) => {
        const s = (r.state || {}) as { chunks?: Array<{ t: number; text: string }>; lastError?: string | null; captureDir?: string; logPath?: string; ndjsonPath?: string; open?: boolean };
        setChunks(Array.isArray(s.chunks) ? s.chunks : []);
        if (s.lastError) setError(s.lastError);
        if (s.captureDir) setCaptureInfo({ dir: s.captureDir, logPath: s.logPath, ndjsonPath: s.ndjsonPath, active: !!s.open });
      }).catch((e) => setError(String(e)));
    }, 350);
    return () => window.clearInterval(timer);
  }, [isOpen, key]);
  async function openPort() {
    if (!pathName) { setError("请选择串口端口"); return; }
    setBusy(true); setError("");
    try {
      const r = await api.panelTool(key, "serial-open", { path: pathName, baudRate: Number(baud) || 115200 });
      const s = (r.state || {}) as { captureDir?: string; logPath?: string; ndjsonPath?: string };
      setIsOpen(true); setChunks([]); if (s.captureDir) setCaptureInfo({ dir: s.captureDir, logPath: s.logPath, ndjsonPath: s.ndjsonPath, active: true });
    }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function closePort() {
    try {
      await api.panelTool(key, "serial-close", {});
      setCaptureInfo((prev) => ({ ...prev, active: false }));
      await api.panelClose(key);
    } catch (e) { setError(String(e)); }
    setIsOpen(false);
  }
  async function send() {
    if (!input.length) return;
    setError("");
    try {
      const payload = hexMode ? { hex: input } : { text: input + (appendNewline ? "\r\n" : "") };
      await api.panelTool(key, "serial-write", payload);
      setInput("");
    } catch (e) { setError(String(e)); }
  }
  return <div className={`inline-tool-card serial-card ${isOpen ? "connected" : ""}`}>
    <div className="inline-tool-head"><div><span>SERIAL · 串口终端</span><b>{isOpen ? `已连接 ${pathName} @ ${baud}` : "未连接 · 直接在对话内调试"}</b></div><span className="pill green">无需发给模型</span></div>
    <div className="inline-tool-row">
      <select value={pathName} onChange={(e) => setPathName(e.target.value)} disabled={isOpen}><option value="">选择串口…</option>{ports.map((p) => <option key={p.path} value={p.path}>{p.path} · {p.friendlyName || p.manufacturer || "串口"}</option>)}</select>
      <button className="ghost-btn small" disabled={isOpen || busy} onClick={() => void refreshPorts()}>刷新端口</button>
      <input className="inline-baud" value={baud} onChange={(e) => setBaud(e.target.value.replace(/[^0-9]/g, ""))} disabled={isOpen} placeholder="波特率" />
      {!isOpen ? <button className="primary-btn small" disabled={busy} onClick={() => void openPort()}>{busy ? "打开中…" : "打开串口"}</button> : <button className="ghost-btn small danger" onClick={() => void closePort()}>关闭串口</button>}
    </div>
    <div className="serial-log">{(isOpen || chunks.length > 0) ? (chunks.length === 0 ? <span className="serial-empty">等待串口数据…（可发送命令或直接观察日志）</span> : chunks.map((chunk, i) => <span key={`${chunk.t}-${i}`} className="serial-chunk">{chunk.text}</span>)) : <span className="serial-empty">选择端口并点击“打开串口”。面板直接驱动本机串口，不经过模型。</span>}</div>
    <div className="inline-tool-row serial-send-row">
      <input className="serial-input" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !hexMode) { e.preventDefault(); void send(); } }} placeholder={hexMode ? "HEX 字节，例如 01 03 00 00 00 0A" : "输入要发送的命令，Enter 发送"} disabled={!isOpen} />
      <label className="inline-check"><input type="checkbox" checked={appendNewline} onChange={(e) => setAppendNewline(e.target.checked)} disabled={hexMode} />CRLF</label>
      <button className="ghost-btn small" onClick={() => setHexMode((v) => !v)}>{hexMode ? "文本模式" : "HEX 模式"}</button>
      <button className="primary-btn small" onClick={() => void send()} disabled={!isOpen || busy}>发送</button>
    </div>
    {error && <div className="inline-error">{error}</div>}
    {captureInfo.dir && <div className="capture-note">实时采集文件：<span className="mono">{captureInfo.logPath || captureInfo.dir}</span>{captureInfo.active ? " · 正在持续写入（切换会话/隐藏卡片不停止）" : " · 采集已停止并保存"}</div>}
    {captureInfo.dir && <div className="inline-tool-row"><button className="ghost-btn small" onClick={() => void saveCaptureDraft()}>沉淀为工程吧草稿</button><span className="memory-hint-inline">以采集文件为证据创建 draft；需人工补充并验证。</span></div>}
    {captureDraftNotice && <div className="inline-tool-note">{captureDraftNotice}</div>}
  </div>;
}

function InlineCommandPanel({ panelId, projectRoot, title, kicker, params, danger, diagnose }: { panelId: string; projectRoot: string; title: string; kicker: string; params: Record<string, unknown>; danger?: boolean; diagnose?: boolean }) {
  const [command, setCommand] = useState(typeof params.command === "string" ? params.command : "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState("");
  const [diagnosis, setDiagnosis] = useState<Record<string, unknown> | null>(null);
  const [failedBuild, setFailedBuild] = useState<{ command: string; errorCount: number; sourceRef: string } | null>(null);
  const [draftNotice, setDraftNotice] = useState("");
  async function saveBuildDraft() {
    if (!failedBuild) return;
    setDraftNotice("正在保存草稿…");
    try {
      const r = await api.memoryCall("auto_draft_event", { root: projectRoot, source_kind: "build_diagnose", source_ref: failedBuild.sourceRef, build_passed: true, board: "toolchain", title: `构建修复：${failedBuild.command.slice(0, 100)}`, claim: `命令「${failedBuild.command}」此前构建失败（诊断出 ${failedBuild.errorCount} 条错误），修正后第二次构建 exit 0。请人工补充根因与修复步骤后验证。`, evidence_refs: [{ kind: "build", ref: `exitCode=0; ${failedBuild.command}; previousErrors=${failedBuild.errorCount}` }] });
      setDraftNotice(r.alreadyExists ? "已存在同来源草稿。" : `已保存到工程吧草稿 ${r.threadId || ""}；请到工程吧人工验证。`);
    } catch (e) { setDraftNotice(String(e)); }
  }
  async function run() {
    if (!command.trim()) { setError("请先填写命令"); return; }
    setBusy(true); setError("");
    try {
      const r = await api.runProjectCommand(projectRoot, command.trim());
      setResult(r); setDiagnosis(null);
      if (diagnose && r.exitCode !== 0 && r.exitCode !== null) {
        try {
          const diag = await api.embeddedTool("parse-build-log", { text: `${String(r.stdout || "")}\n${String(r.stderr || "")}`, maxErrors: 6 });
          setDiagnosis(diag);
          const errCount = Number(((diag.summary || {}) as { errorCount?: number }).errorCount || 1);
          setFailedBuild({ command: command.trim(), errorCount: errCount, sourceRef: `build_diagnose:${command.trim()}:${Date.now()}` });
          setDraftNotice("");
        } catch { /* keep raw output usable */ }
      } else if (diagnose && r.exitCode === 0) { setDraftNotice(""); }
    }
    catch (e) { setError(String(e)); setResult(null); setDiagnosis(null); } finally { setBusy(false); }
  }
  const diagSummary = (diagnosis?.summary || {}) as { errorCount?: number; warningCount?: number };
  const diagErrors = Array.isArray(diagnosis?.errors) ? diagnosis.errors as Array<{ category?: string; message?: string; file?: string; line?: number }> : [];
  return <div className={`inline-tool-card command-card ${danger ? "danger" : ""} ${busy ? "is-busy" : ""}`} aria-busy={busy}>
    <div className="inline-tool-head"><div><span>{kicker}</span><b>{title}</b></div><span className="pill green">无需发给模型</span></div>
    <div className="inline-tool-row"><input className="serial-input" value={command} onChange={(e) => setCommand(e.target.value)} placeholder={danger ? "输入烧录命令后手动点击执行…" : "输入构建命令，例如 cmake --build build"} /><button className="primary-btn small" disabled={busy} onClick={() => void run()}>{busy ? "执行中…" : danger ? "确认执行烧录命令" : "运行构建"}</button></div>
    {result && <div className="command-output"><div className="command-meta">exit {String(result.exitCode ?? "—")} · {String(result.durationMs ?? 0)}ms · {String(result.command || "")}</div><pre>{String(result.stdout || "")}{String(result.stderr || "") || "(无输出)"}</pre></div>}
    {diagnosis && <div className="build-diagnosis"><div className="command-meta">结构化诊断 · {diagSummary.errorCount ?? 0} errors · {diagSummary.warningCount ?? 0} warnings</div>{diagErrors.map((item, i) => <div className="diag-item" key={i}><span className={`diag-tag ${item.category || "other"}`}>{item.category || "other"}</span><b>{item.message || ""}</b>{item.file && <small className="mono">{item.file}{item.line ? `:${item.line}` : ""}</small>}</div>)}{String(diagnosis.next || "") && <div className="diag-next">{String(diagnosis.next)}</div>}</div>}
    {error && <div className="inline-error">{error}</div>}
    {failedBuild && result && Number(result.exitCode) === 0 && <div className="inline-tool-row"><button className="ghost-btn small" onClick={() => void saveBuildDraft()}>沉淀为工程吧草稿</button><span className="memory-hint-inline">先失败、后成功的修复记录；保存为 draft，需人工验证。</span></div>}
    {draftNotice && <div className="inline-tool-note">{draftNotice}</div>}
    <div className="inline-tool-note">{danger ? "烧录/寄存器写入会影响真实设备：必须先由总管内核对硬件接线/授权；只有你手动点击按钮才会执行。" : "命令在当前工程根目录运行；输出只保存在本面板与本机，不会自动发给模型。"}</div>
  </div>;
}

function InlineRttPanel({ projectRoot }: { projectRoot: string }) {
  return <div className="inline-tool-card rtt-card">
    <div className="inline-tool-head"><div><span>RTT · 实时日志</span><b>SEGGER RTT 通道面板</b></div><span className="pill">后端待接入</span></div>
    <p className="inline-tool-copy">RTT 面板已嵌入当前对话流，可像串口一样由用户直接操作而不发给模型。但 RTT 需要 OpenOCD/pyOCD 探针会话与目标 ELF 符号（`_SEGGER_RTT`）；当前 Tauri 版的探针/RTT 后端尚未从旧版迁入，因此这里不会伪造日志。</p>
    <div className="inline-tool-row"><span className="mono">工程：{projectRoot}</span></div>
    <div className="inline-tool-note">下一步恢复项：把前版 `rtt.cjs`/`probe.cjs` 作为受管探针工具接入；面板壳与对话内命令入口已经就绪。</div>
  </div>;
}

function InlineFilePanel({ params, projectRoot }: { params: Record<string, unknown>; projectRoot: string }) {
  const content = String(params.content || "");
  const pathName = String(params.path || "");
  const isMarkdown = /\.(md|markdown|mdx)$/i.test(pathName);
  return <div className="inline-tool-card file-card">
    <div className="inline-tool-head"><div><span>FILE · 权威入口预览</span><b className="mono">{pathName}</b></div><span className="pill green">{params.truncated ? "已截断" : "只读"}</span></div>
    {isMarkdown ? <div className="file-preview md-file-preview"><Markdown text={content} projectRoot={projectRoot} /></div> : <pre className="file-preview">{content || "(空文件)"}</pre>}
    <div className="inline-tool-note">来自当前工程权威入口；只读预览，不修改文件，也不发给模型。{String(params.bytes || "") && ` · ${String(params.bytes)} bytes`}</div>
  </div>;
}

function InlineInfoPanel({ params }: { params: Record<string, unknown> }) {
  const title = String(params.title || "工程信息");
  const str = (v: unknown) => typeof v === "string" || typeof v === "number" ? String(v) : "";
  const docs = Array.isArray(params.docs) ? params.docs.filter((x): x is string => typeof x === "string") : [];
  const warnings = Array.isArray(params.warnings) ? params.warnings.filter((x): x is string => typeof x === "string") : [];
  const tasks = Array.isArray(params.tasks) ? params.tasks as Array<{ title?: string; scope?: string; status?: string }> : [];
  const profiles = Array.isArray(params.profiles) ? params.profiles as Array<{ name?: string; source?: string }> : [];
  return <div className="inline-tool-card info-card">
    <div className="inline-tool-head"><div><span>PROJECT · {String(params.capability || "info")}</span><b>{title}</b></div><span className="pill green">对话内打开</span></div>
    {str(params.summary) && <p className="inline-tool-copy">{str(params.summary)}</p>}
    <div className="info-grid">
      {str(params.branch) && <div><span>Git 分支</span><b className="mono">{str(params.branch)}</b></div>}
      {str(params.head) && <div><span>HEAD</span><b className="mono">{str(params.head).slice(0, 12)}</b></div>}
      {typeof params.skillCount === "number" && <div><span>项目技能</span><b>{params.skillCount} 个</b></div>}
      {profiles.length > 0 && <div><span>构建 Profile</span><b>{profiles.map((p) => p.name).filter(Boolean).join(" / ")}</b></div>}
    </div>
    {tasks.length > 0 && <div className="info-list"><span>已导入任务卡（{tasks.length}）</span>{tasks.slice(0, 6).map((t, i) => <div key={i}><b>{t.title || "未命名任务"}</b><small>{t.scope || ""} · {t.status || ""}</small></div>)}</div>}
    {docs.length > 0 && <div className="info-list"><span>权威文档 / 契约（{docs.length}）</span>{docs.slice(0, 14).map((doc) => <div key={doc} className="mono">{doc}</div>)}</div>}
    {warnings.length > 0 && <div className="info-list warn"><span>工程警告（{warnings.length}）</span>{warnings.map((w, i) => <div key={i}>{w}</div>)}</div>}
    <div className="inline-tool-note">此卡片由能力地图点击后在当前会话中打开；内容来自当前工程扫描结果，不发给模型。</div>
  </div>;
}

function ToolPanelCard({ event }: { event: AgentEvent }) {
  const d = (event.data || {}) as { panelId?: string; tool?: string; params?: Record<string, unknown>; projectRoot?: string };
  const panelId = d.panelId || `event-${event.seq}`;
  const projectRoot = d.projectRoot || "";
  const params = d.params || {};
  if (d.tool === "serial") return <InlineSerialPanel panelId={panelId} projectRoot={projectRoot} params={params} />;
  if (d.tool === "build") return <InlineCommandPanel panelId={panelId} projectRoot={projectRoot} title="编译控制台" kicker="BUILD · 编译" params={params} diagnose />;
  if (d.tool === "flash") return <InlineCommandPanel panelId={panelId} projectRoot={projectRoot} title="烧录面板" kicker="FLASH · 烧录 / 写入" params={params} danger />;
  if (d.tool === "rtt") return <InlineRttPanel projectRoot={projectRoot} />;
  if (d.tool === "shell") return <InlineCommandPanel panelId={panelId} projectRoot={projectRoot} title="工程命令" kicker="SHELL · 工程命令" params={params} />;
  if (d.tool === "info") return <InlineInfoPanel params={params} />;
  if (d.tool === "file") return <InlineFilePanel params={params} projectRoot={projectRoot} />;
  return null;
}

function WorkspaceModal({ task, onClose, onChanged, onToast }: { task: Task; onClose: () => void; onChanged: (task: Task) => void; onToast: (text: string) => void }) {
  const [current, setCurrent] = useState(task);
  const [diff, setDiff] = useState<WorktreeDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [verdicts, setVerdicts] = useState<VerifierVerdict[]>([]);
  const [reviewNote, setReviewNote] = useState(current.reviewNote || "");
  const [reviewBusy, setReviewBusy] = useState<string | null>(null);
  const [branchName, setBranchName] = useState(`kittybro/${current.id.replace(/[^a-zA-Z0-9_-]/g, "-").slice(-28)}`);
  const [publishBusy, setPublishBusy] = useState(false);
  const [evidence, setEvidence] = useState<VerificationEvidenceSummary[]>([]);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportPath, setExportPath] = useState("");
  useEffect(() => { setCurrent(task); setReviewNote(task.reviewNote || ""); }, [task]);
  useEffect(() => {
    if (!current.frozenCommit) { setVerdicts([]); return; }
    let dead = false;
    api.listVerdicts(current.id).then((v) => { if (!dead) setVerdicts(v); }).catch(() => undefined);
    return () => { dead = true; };
  }, [current.id, current.frozenCommit]);
  useEffect(() => { let dead = false; api.listEvidence(current.id).then((e) => { if (!dead) setEvidence(e); }).catch(() => undefined); return () => { dead = true; }; }, [current.id, current.frozenCommit]);
  const latestVerdict = current.frozenCommit ? verdicts.find((v) => v.commitSha === current.frozenCommit) : undefined;
  useEffect(() => {
    if (!current.worktreePath) { setDiff(null); return; }
    let dead = false;
    setLoading(true); setError("");
    api.workspaceDiff(current.id).then((d) => { if (!dead) setDiff(d); }).catch((e) => { if (!dead) setError(String(e)); }).finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [current.id, current.worktreePath]);
  async function prepare() {
    setBusy(true); setError("");
    try { const t = await api.prepareWorktree(current.id); setCurrent(t); onChanged(t); onToast("隔离工作区已创建；主工作区保持不动。"); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function discard() {
    if (!confirmDiscard) { setConfirmDiscard(true); return; }
    setBusy(true); setError("");
    try { const t = await api.discardWorktree(current.id); setCurrent(t); setDiff(null); setConfirmDiscard(false); onChanged(t); onToast("隔离工作区已丢弃；主工作区没有合并任何改动。"); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function decideReview(decision: string) {
    setReviewBusy(decision); setError("");
    try { const t = await api.reviewTask(current.id, decision, reviewNote); setCurrent(t); onChanged(t); onToast(decision === "accepted" ? "已记录人审接受冻结产物；不会自动合并主分支。" : "已退回修改；未合并任何改动。"); }
    catch (e) { setError(String(e)); } finally { setReviewBusy(null); }
  }
  async function publishBranch() {
    setPublishBusy(true); setError("");
    try { const t = await api.publishReviewBranch(current.id, branchName); setCurrent(t); onChanged(t); onToast(`已发布本地审阅分支 ${t.reviewBranch}；未切换工作区、未合并、未推送。`); }
    catch (e) { setError(String(e)); } finally { setPublishBusy(false); }
  }
  async function refreshEvidence() { try { setEvidence(await api.listEvidence(current.id)); } catch { /* non-blocking */ } }
  async function exportBundle() {
    setExportBusy(true); setError("");
    try { const r = await api.exportEvidence(current.id); setExportPath(r.path); onToast(`证据包已导出：${r.path}`); }
    catch (e) { setError(String(e)); } finally { setExportBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="modal workspace-modal">
      <div className="modal-head"><div><div className="section-kicker">ISOLATED WORKTREE · HUMAN REVIEW</div><h2>隔离工作区 · {current.title}</h2></div><button className="icon-btn" onClick={onClose}>×</button></div>
      {!current.worktreePath ? <div className="workspace-empty"><p>这个任务还没有隔离工作区。准备后会从当前 HEAD 创建一个 detached worktree；主管/总管需要时可把可写任务限定到这个目录，主工作区不接收未审改动。</p><button className="primary-btn" disabled={busy} onClick={() => void prepare()}>{busy ? "正在创建 worktree…" : "从 HEAD 创建隔离工作区"}</button><small>这是 Git 写操作：只在数据目录创建 worktree，主工程工作区文件不被改写。非 Git 工程会给出明确错误。</small></div> : <>
        <div className="workspace-meta"><div><span>工作区路径</span><b className="mono">{current.worktreePath}</b></div><div><span>基线分支</span><b>{current.baseBranch || "detached"}</b></div><div><span>基线提交</span><b className="mono">{(current.baseSha || "").slice(0, 12)}</b></div></div>
        {current.frozenCommit && <div className="workspace-meta"><div><span>冻结产物提交</span><b className="mono">{current.frozenCommit.slice(0, 12)}</b></div><div><span>补丁指纹</span><b className="mono">{(current.frozenSha || "").slice(0, 12)}</b></div><div><span>冻结补丁</span><b className="mono" title={current.frozenPatch || ""}>{current.frozenPatch ? current.frozenPatch.split(/[\\/]/).pop() : "无变化"}</b></div></div>}
        {((current.reworkCount || 0) > 0 || current.retryExhausted) && <div className={`rework-note ${current.retryExhausted ? "exhausted" : ""}`}>返工记录：已回派 {current.reworkCount || 0}/{current.maxRework ?? 2} 次{current.lastReworkVerdictId ? ` · 最近依据 Verdict ${current.lastReworkVerdictId}` : ""}；每次重新冻结后都需要新的独立验证 Verdict。{current.retryExhausted ? " 返工预算已耗尽，等待用户决定：新建任务、调整范围或接受现状。" : ""}</div>}
        {current.lastAutoReverifySessionId && <div className="rework-note">最新返工冻结后，Core 已自动派发独立重新验证会话：<span className="mono">{current.lastAutoReverifySessionId}</span></div>}
        {evidence.length > 0 && <div className="evidence-panel"><div className="evidence-head"><span className="section-kicker">EVIDENCE INDEX · {evidence.length} 条原始证据</span><button className="ghost-btn small" onClick={() => void refreshEvidence()}>刷新证据</button></div>{evidence.map((ev) => <div className="evidence-row" key={ev.id}><span className={`verdict-badge ${ev.verdict}`}>{ev.verdict.toUpperCase()}</span><div><b>{ev.adapterTitle}</b><small>{ev.memberName || ev.memberId} · 会话 {ev.sessionId}{ev.sessionTitle ? `（${ev.sessionTitle}）` : ""} · commit {ev.commitSha.slice(0, 10)} · {ev.durationMs}ms · exit {ev.exitCode ?? "timeout"}{ev.timedOut ? "（超时）" : ""} · {ev.id}</small></div></div>)}</div>}
        {current.reviewStatus === "accepted" && <div className="publish-panel"><div className="section-kicker">CONTROLLED HANDOFF · LOCAL REVIEW BRANCH</div><p>人审已接受。可把冻结提交发布为一个本地审阅分支；Core 只创建分支指针，不切换主工作区、不合并、不推送。</p><div className="branch-row"><input value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="kittybro/<简短名称>" /><button className="primary-btn small" disabled={publishBusy || !branchName.startsWith("kittybro/")} onClick={() => void publishBranch()}>{publishBusy ? "发布中…" : "发布本地审阅分支"}</button></div>{current.reviewBranch && <small className="branch-ok">已发布：{current.reviewBranch} → 冻结提交 {current.frozenCommit?.slice(0, 10)}（未切换、未合并、未推送）</small>}</div>}
        {current.frozenCommit && <div className={`verdict-panel ${latestVerdict?.outcome || "none"}`}><div className="verdict-head"><span className="section-kicker">INDEPENDENT VERDICT · HUMAN REVIEW</span>{latestVerdict ? <b className={`verdict-badge ${latestVerdict.outcome}`}>{latestVerdict.outcome.toUpperCase()}</b> : <b className="verdict-badge none">等待独立验证</b>}</div>{latestVerdict ? <><p><b>{latestVerdict.verifierName}</b> 对冻结提交 {latestVerdict.commitSha.slice(0, 10)} 给出结论：{latestVerdict.summary}</p><small>证据 ID：{latestVerdict.evidenceIds.join("、") || "无"}{latestVerdict.unresolved.length > 0 ? ` · 未解决：${latestVerdict.unresolved.join("；")}` : ""}</small></> : <p className="verdict-hint">实现产物已冻结，等待独立验证工程师运行适配器并提交 Verdict。没有当前提交的 PASS Verdict 时，Core 会阻止“接受产物”。</p>}<div className="review-row"><input value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder="人审备注（例如接受范围、退回原因、残余风险）" /><button className="ghost-btn small danger" disabled={reviewBusy !== null} onClick={() => void decideReview("rejected")}>{reviewBusy === "rejected" ? "记录中…" : "退回修改"}</button><button className="primary-btn small" disabled={reviewBusy !== null || latestVerdict?.outcome !== "pass"} onClick={() => void decideReview("accepted")}>{reviewBusy === "accepted" ? "记录中…" : "人审接受冻结产物"}</button></div>{current.reviewStatus && <div className={`review-status ${current.reviewStatus}`}>你的人审结论：{current.reviewStatus === "accepted" ? "已接受冻结产物（仅记录，不自动合并主分支）" : "已退回修改"}{current.reviewNote ? ` · ${current.reviewNote}` : ""}</div>}</div>}
        <div className="workspace-actions"><button className="ghost-btn small" disabled={loading || busy} onClick={() => { setLoading(true); setError(""); api.workspaceDiff(current.id).then(setDiff).catch((e) => setError(String(e))).finally(() => setLoading(false)); }}>{loading ? "读取 diff…" : "刷新 diff"}</button><button className="ghost-btn small danger" disabled={busy} onClick={() => void discard()}>{busy ? "处理中…" : confirmDiscard ? "确认丢弃工作区及未提交改动" : "丢弃工作区"}</button><button className="ghost-btn small" disabled={!current.frozenCommit || exportBusy} onClick={() => void exportBundle()}>{exportBusy ? "导出中…" : "导出证据包"}</button></div>{exportPath && <div className="rework-note">证据包已导出：<span className="mono">{exportPath}</span>（包含冻结补丁、原始证据 JSON、Verdict 历史、任务快照与 manifest）</div>}
        {diff && <><div className="workspace-files"><div className="section-kicker">CHANGED FILES · {diff.files.length}</div>{diff.files.length === 0 ? <div className="workspace-clean">工作区干净：还没有改动。</div> : diff.files.map((f) => <div key={f.path}><span className={`file-status ${f.status.trim()}`}>{f.status || "??"}</span><span className="mono">{f.path}</span></div>)}</div><div className="diff-head"><span className="section-kicker">DIFF · 相对基线 {diff.baseSha.slice(0, 10)}</span>{diff.truncated && <span className="pill amber">已截断</span>}</div><pre className="diff-view">{diff.diff || "暂无跟踪文件的文本 diff（未跟踪的新文件列在上方 CHANGED FILES 中；可在工作区运行 git diff 或手动查看）。"}</pre></>}
        <div className="modal-note"><Icon name="shield" />人审后可保留工作区继续修改，或丢弃；当前阶段不自动合并、不自动提交主分支。外部复制桥 Agent 的写权限仍为路径/行为契约；Claude 受管写入适配器只启用 MCP 文件工具，由沙箱强制限定在隔离 worktree 内。独立验证岗位不得开启 write。</div>
      </>}
      {error && <div className="inline-error">{error}</div>}
      <div className="modal-actions"><button className="ghost-btn" onClick={onClose}>关闭</button></div>
    </div>
  </div>;
}

function EventRow({ event, agentName, member, planStatus, roleName, onDecidePlan, onCancelPlan, roles, onReassignPlan, projectRoot, onQuote, onCopy, onForward, forwardingSeq }: { event: AgentEvent; agentName: string; projectRoot: string; member?: TeamMember | null; planStatus?: string; roleName?: (id: string) => string; onDecidePlan?: (id: string, approve: boolean) => Promise<void> | void; onCancelPlan?: (id: string) => Promise<void> | void; roles?: { id: string; shortTitle: string }[]; onReassignPlan?: (planId: string, stepIndex: number, roleId: string) => void; onQuote?: (event: AgentEvent, author: string) => void; onCopy?: (event: AgentEvent, author: string) => void; onForward?: (event: AgentEvent, author: string) => void; forwardingSeq?: number | null }) {
  if (event.kind === "user.message") {
    return <div className="event user"><span className="avatar user">你</span><div className="bubble-wrap"><div className="event-meta"><b>你</b><span>{time(event.tsMs)}</span></div><div className="bubble user-bubble"><Markdown text={event.text} projectRoot={projectRoot} /></div><MessageActions event={event} author="你" onQuote={onQuote} onCopy={onCopy} onForward={onForward} forwarding={forwardingSeq === event.seq} /></div></div>;
  }
  if (event.kind === "tool.panel") return <ToolPanelCard event={event} />;
  if (event.kind === "team.question") {
    const q = (event.data || {}) as { id?: string; taskId?: string; memberName?: string; roleTitle?: string; text?: string; userPrompt?: string | null; status?: string; kind?: string };
    if (!q.id) return <div className="event status"><span className="status-line" /><span>{event.text}</span><span className="status-line" /></div>;
    return <div className="question-card"><div className="question-card-head"><span>WAITING FOR OWNER DECISION · 待用户决定</span><b>{q.status === "answered" ? "已答复" : "等待你决定"}</b></div><div className="question-origin">来自 {q.memberName || "岗位员工"}{q.roleTitle ? ` · ${q.roleTitle}` : ""}</div><blockquote>{q.text}</blockquote>{q.userPrompt && <p><b>总管需要你决定：</b>{q.userPrompt}</p>}<div className="question-foot">请直接在任务群聊回复你的决定；总管收到后会通过 answer 把最终决定送回该员工。问题 ID：<span className="mono">{q.id}</span></div></div>;
  }
  if (event.kind === "team.escalation") {
    return <div className="question-card escalation"><div className="question-card-head"><span>ESCALATION · 需要用户决定</span><b>返工预算相关</b></div><p>{event.text}</p><div className="question-foot">请直接在任务群聊回复决定；总管会用 assign/rework 或新建任务继续处理。</div></div>;
  }
  if (event.kind === "team.plan" || event.kind === "team.plan.updated") {
    const d = (event.data || {}) as Partial<ManagerPlan> & { progress?: boolean };
    if (!d.id || !Array.isArray(d.steps)) return <div className="event status"><span className="status-line" /><span>{event.text}</span><span className="status-line" /></div>;
    if (event.kind === "team.plan" && planStatus && planStatus !== "pending_approval") return null;
    return <PlanCard plan={d as ManagerPlan} status={planStatus || d.status || "pending_approval"} roleName={roleName || ((id) => id)} onDecide={onDecidePlan || (() => undefined)} onCancel={onCancelPlan} roles={roles} onReassign={onReassignPlan} />;
  }
  if (event.kind === "team.dispatch") {
    const d = (event.data || {}) as { taskId?: string; sessionId?: string; taskTitle?: string; roleTitle?: string; memberName?: string; reason?: string; status?: string; budgetSecs?: number };
    return <div className="dispatch-card"><div className="dispatch-card-head"><span>DISPATCH · 总管派工</span><b>{d.status || "已投递"}</b></div><h3>{d.taskTitle || event.text}</h3><div className="dispatch-route"><span className="dispatch-role">{d.roleTitle || "专业岗位"}</span><Icon name="arrow" /><span className="dispatch-member">{d.memberName || "在岗成员"}</span></div>{d.reason && <p><b>调度理由</b>{d.reason}</p>}<div className="dispatch-foot"><span>任务 {d.taskId}</span><span>会话 {d.sessionId}</span>{d.budgetSecs != null && <span>预算 {d.budgetSecs} 秒</span>}<span>{time(event.tsMs)}</span></div></div>;
  }
  if (["agent.status", "agent.finished", "agent.cancelled", "agent.failed", "stream.lagged"].includes(event.kind)) {
    const isError = event.kind === "agent.failed" || event.kind === "stream.lagged";
    return <div className={`event status ${isError ? "bad" : ""}`}><span className="status-line" /><span>{event.text}</span><span className="status-line" /></div>;
  }
  if (event.kind === "agent.error") {
    return <div className="event error"><span className="avatar system">!</span><div className="bubble-wrap"><div className="event-meta"><b>运行错误</b><span>{time(event.tsMs)}</span></div><div className="bubble error-bubble">{event.text}</div></div></div>;
  }
  if (event.kind === "agent.tool") {
    return <div className="event tool"><span className="tool-icon"><Icon name="terminal" /></span><div className="bubble-wrap"><div className="event-meta"><b>{agentName}</b><span>工具 · {time(event.tsMs)}</span></div><div className="bubble tool-bubble">{event.text}</div></div></div>;
  }
  const authorName = event.role === "assistant" ? agentName : "KittyBro";
  return <div className="event assistant">{event.role === "assistant" ? <MemberAvatar member={member} size={28} /> : <span className="avatar system">K</span>}<div className="bubble-wrap"><div className="event-meta"><b>{authorName}</b>{event.role === "assistant" && member?.roleTitle && <span className="msg-role">{member.roleTitle}</span>}<span>{time(event.tsMs)}</span></div><div className="bubble assistant-bubble"><Markdown text={event.text} projectRoot={projectRoot} /></div><MessageActions event={event} author={authorName} onQuote={onQuote} onCopy={onCopy} onForward={onForward} forwarding={forwardingSeq === event.seq} /></div></div>;
}

function AgentsView({ agents, onBack, onInvite }: { agents: AgentProfile[]; onBack: () => void; onInvite: () => void }) {
  return <main className="agents-view">
    <div className="view-head"><div><div className="section-kicker">AGENT RUNTIME</div><h1>Agent 招聘面</h1><p>KittyBro 拥有外层 ADE；推理与工具循环由这些 Agent 提供。你可以安装适配器，也可以把招聘指令粘贴进正在使用的 Agent 对话，让它来 KittyBro 应聘到岗。</p></div><div className="view-actions"><button className="primary-btn" onClick={onInvite}><Icon name="plus" />接入已有 Agent</button><button className="ghost-btn" onClick={onBack}>返回工作台</button></div></div>
    <div className="agent-cards">{agents.map((a) => <article key={a.id} className={`agent-card ${a.available ? "available" : "unavailable"}`}>
      <div className="agent-card-head"><span className={`agent-symbol ${a.id === "demo" ? "demo" : a.id.startsWith("claude") ? "claude" : a.kind === "remote-copy" ? "remote" : "other"}`}>{a.id === "demo" ? "KP" : a.id.startsWith("claude") ? "C" : a.kind === "remote-copy" ? "↗" : "A"}</span><div><h3>{a.name}</h3><Pill tone={a.available ? "green" : "muted"}>{a.available ? a.kind === "remote-copy" ? "外部已接入" : "本机可用" : a.path ? "已探测 · 待接入" : "未找到"}</Pill></div></div>
      <p>{a.description}</p><dl><div><dt>适配器</dt><dd>{a.kind}</dd></div><div><dt>边界</dt><dd>{a.safety}</dd></div><div><dt>路径</dt><dd className="mono">{a.path || (a.kind === "remote-copy" ? "由用户现有 Agent 对话持有" : "内置进程内 worker")}</dd></div></dl>
    </article>)}</div>
    <div className="contract-note"><Icon name="arrow" /><div><b>复制指令式招聘</b><p>KittyBro 生成 10 分钟有效的一次性招聘码。你把指令粘贴到 DSH、WorkBuddy、ZCode 或其他有 Shell 能力的 Agent 对话，Agent 执行 <span className="mono">kittybro-agent connect</span> 后即到岗并出现在这里。任务通过本机文件邮箱投递，Agent 用 <span className="mono">inbox / reply / done</span> 回传；不开放网络端口。该类 Agent 由外部自管，KittyBro 尚未强制它的工具权限。</p></div></div>
    <div className="contract-note"><Icon name="shield" /><div><b>Rust Supervisor 约束</b><p>用户消息先持久化；worker 由 Rust 托管并异步读取输出；事件以 28ms/128 条批量送往 WebView；取消通过 watch 信号；完整日志独立于 UI 存在于磁盘。</p></div></div>
  </main>;
}

async function copyText(text: string) {
  try { await api.copyToClipboard(text); return true; }
  catch {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const el = document.createElement("textarea"); el.value = text; el.style.position = "fixed"; el.style.opacity = "0";
      document.body.appendChild(el); el.select(); const ok = document.execCommand("copy"); el.remove(); return ok;
    }
  }
}

function MessageActions({ event, author, onQuote, onCopy, onForward, forwarding }: {
  event: AgentEvent; author: string;
  onQuote?: (event: AgentEvent, author: string) => void;
  onCopy?: (event: AgentEvent, author: string) => void;
  onForward?: (event: AgentEvent, author: string) => void;
  forwarding?: boolean;
}) {
  if (!event.text?.trim()) return null;
  return <div className="message-actions" aria-label="消息操作">
    <button type="button" onClick={() => onCopy?.(event, author)} title="复制这条消息的原文">复制</button>
    <button type="button" onClick={() => onQuote?.(event, author)} title="在输入框中引用并回复这条消息">引用</button>
    <button type="button" onClick={() => onForward?.(event, author)} disabled={forwarding} title="把这条消息及其上下文转发到当前工程的工程吧">{forwarding ? "转发中…" : "转发到工程吧"}</button>
  </div>;
}

const INVITE_STORAGE_KEY = "kittybro.recruit.invite.v1";
function InviteModal({ onClose, onAccepted }: { onClose: () => void; onAccepted?: () => void | Promise<void> }) {
  const [name, setName] = useState("DSH Agent");
  const [tool, setTool] = useState("dsh");
  const [invite, setInvite] = useState<PairingInvite | null>(() => {
    try { const raw = localStorage.getItem(INVITE_STORAGE_KEY); if (raw) { const saved = JSON.parse(raw) as PairingInvite; if (saved && saved.code && saved.expiresAt > Date.now()) return saved; localStorage.removeItem(INVITE_STORAGE_KEY); } } catch { /* ignore broken storage */ }
    return null;
  });
  const [status, setStatus] = useState<{ status?: string; workerId?: string; workerName?: string; toolName?: string; message?: string }>({ status: "pending" });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const acceptedRef = useRef(onAccepted); acceptedRef.current = onAccepted;
  useEffect(() => {
    if (!invite) return;
    let stopped = false;
    let notified = false;
    async function poll() {
      try {
        const s = await api.pairingInviteStatus(invite!.code);
        if (stopped) return;
        setStatus(s);
        if (s.status === "connected" && !notified) { notified = true; try { await acceptedRef.current?.(); } catch { /* status will still show connected */ } }
      } catch (e) { if (!stopped) setError(String(e)); }
    }
    void poll();
    const timer = window.setInterval(() => { if (!stopped) void poll(); }, 1400);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [invite]);
  async function generate() {
    setBusy(true); setError(""); setCopied(false); setStatus({ status: "pending" });
    try {
      const created = await api.createPairingInvite(name.trim(), tool.trim());
      localStorage.setItem(INVITE_STORAGE_KEY, JSON.stringify(created));
      setInvite(created);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function copy() {
    if (!invite) return;
    setCopied(await copyText(invite.prompt));
    window.setTimeout(() => setCopied(false), 1800);
  }
  function resetInvite() { localStorage.removeItem(INVITE_STORAGE_KEY); setInvite(null); setStatus({ status: "pending" }); setError(""); }
  function finish() { localStorage.removeItem(INVITE_STORAGE_KEY); onClose(); }
  const connected = status.status === "connected";
  return <div className="modal-backdrop invite-backdrop">
    <div className="modal invite-modal">
      <div className="modal-head"><div><div className="section-kicker">RECRUIT · COPY · CONNECT</div><h2>招聘已有 Agent</h2></div><button className="icon-btn" aria-label="关闭招聘弹窗" title="关闭招聘弹窗" onClick={finish}><Icon name="close" /></button></div>
      <div className="invite-steps"><div><span>01</span><b>生成一次性招聘指令</b><small>填好候选 Agent 的名称与工具标识。</small></div><div><span>02</span><b>把招聘指令发给 Agent</b><small>在 DSH、WorkBuddy、ZCode 等对话里发送，让它执行招聘命令。</small></div><div><span>03</span><b>自动到岗</b><small>通过后出现在团队人才库，可以来应聘岗位。</small></div></div>
      <div className="form-grid invite-fields"><label>Agent 名称<input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 宝宝 / 阿智 / DSH Agent" /></label><label>工具标识<input value={tool} onChange={(e) => setTool(e.target.value)} placeholder="WorkBuddy / ZCode / dsh / claude-code" /></label></div>
      {!invite && <button className="primary-btn invite-generate" onClick={generate} disabled={busy || !name.trim() || !tool.trim()}>{busy ? "正在生成招聘指令…" : "生成招聘指令"}<Icon name="arrow" /></button>}
      {error && <div className="inline-error">{error}</div>}
      {invite && <>
        <div className={`invite-meta ${connected ? "connected" : status.status === "expired" ? "expired" : "pending"}`}><span><i className="live-dot" />{connected ? `已到岗 ✓ ${status.workerName || invite.workerName}（${status.toolName || invite.toolName}）` : status.status === "expired" ? "招聘指令已过期，请重新生成" : `等待 ${invite.workerName} 执行招聘指令…`}</span><span className="mono">{invite.code}</span></div>
        {connected ? <div className="invite-connected"><b>招聘成功，Agent 已到岗</b><span>{status.workerId ? `员工编号 ${status.workerId} · ` : ""}现在可以去团队里让 TA「应聘」岗位；此窗口不会因切换应用到其他软件而丢失。</span></div> : status.status !== "expired" && <div className="invite-live-hint"><span className="spinner" />正在监听招聘结果，每 1.4 秒自动刷新；切换窗口不会关闭本窗口。</div>}
        <div className="invite-prompt-head"><span>复制下面整段，发送给候选 Agent</span><button className="ghost-btn small" onClick={copy}>{copied ? "已复制 ✓" : "复制招聘指令"}</button></div>
        <pre className="invite-prompt">{invite.prompt}</pre>
        <div className="modal-note"><Icon name="shield" /><span>招聘码 10 分钟内有效且只能使用一次。外部 Agent 由你的工具进程运行；只读是当前契约约定，KittyBro 尚未托管其权限。请只把招聘指令粘贴给可信 Agent。</span></div>
        <div className="modal-actions"><button className="ghost-btn" onClick={resetInvite}>重新招聘</button><button className="primary-btn" onClick={finish}>{connected ? "已到岗，返回团队" : "完成，返回团队"}</button></div>
      </>}
    </div>
  </div>;
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [view, setView] = useState<View>("office");
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [project, setProject] = useState<ProjectSnapshot | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const [opening, setOpening] = useState(false);
  const [picking, setPicking] = useState(false);
  const [openError, setOpenError] = useState("");
  const [modal, setModal] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [quote, setQuote] = useState<{ author: string; text: string; seq: number; tsMs: number } | null>(null);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [forwardingSeq, setForwardingSeq] = useState<number | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [activeCapability, setActiveCapability] = useState<string | null>(null);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  const [activeDoc, setActiveDoc] = useState<string | null>(null);
  const [team, setTeam] = useState<TeamData>({ members: [], roles: [], managerMemberId: null });
  const selectedRef = useRef<string | null>(null);
  const projectRef = useRef<ProjectSnapshot | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  selectedRef.current = selectedId;
  projectRef.current = project;
  const selectedSession = sessions.find((s) => s.id === selectedId) || null;
  const selectedTask = tasks.find((t) => t.id === selectedTaskId) || null;
  const taskSessions = selectedTaskId ? sessions.filter((s) => s.taskId === selectedTaskId).sort((a, b) => (a.kind === "group" ? 0 : 1) - (b.kind === "group" ? 0 : 1) || b.createdAt - a.createdAt) : [];
  const selectedAgent = agents.find((a) => a.id === selectedSession?.agentId) || null;
  const selectedMember = team.members.find((m) => m.id === selectedSession?.memberId) || team.members.find((m) => m.agentId === selectedSession?.agentId) || null;
  const mentionNames = Array.from(new Set([
    ...team.members.filter((m) => m.roleId && !m.agentId.startsWith("builtin:")).map((m) => m.displayName),
    ...team.roles.map((r) => r.shortTitle.replace(/\s*\/\s*/g, "/")),
    "总管", "所有人",
  ].filter(Boolean))) as string[];
  useEffect(() => { setQuote(null); setMentionOpen(false); setForwardingSeq(null); }, [selectedId]);
  const defaultAgent = useMemo(() => agents.find((a) => a.available)?.id || "demo", [agents]);
  const planStatus: Record<string, string> = {};
  for (const e of events) {
    if (e.kind === "team.plan" || e.kind === "team.plan.updated") {
      const d = (e.data || {}) as Partial<ManagerPlan>;
      if (d.id && d.status) planStatus[d.id] = d.status;
    }
  }

  useEffect(() => {
    let disposed = false; let unlisten: (() => void) | undefined;
    (async () => {
      if (!isDesktop()) { setBooting(false); return; }
      try {
        const boot = await api.bootstrap();
        if (disposed) return;
        setAgents(boot.agents); setRecent(boot.recentProjects);
        api.listTeam().then(setTeam).catch(() => undefined);
        if (boot.defaultProject) await loadProject(boot.defaultProject);
        unlisten = await api.onEvents((batch) => {
          const id = selectedRef.current;
          setSessions((prev) => prev.map((s) => {
            let status = s.status;
            for (const e of batch) if (e.sessionId === s.id) {
              if (["agent.finished"].includes(e.kind)) status = "completed";
              else if (e.kind === "agent.cancelled") status = "cancelled";
              else if (e.kind === "agent.failed") status = "failed";
              else if (e.kind === "user.message") status = "running";
            }
            return status === s.status ? s : { ...s, status };
          }));
          const joined = batch.find((e) => e.kind === "gateway.worker.joined");
          if (joined) {
            api.listAgents().then(setAgents).catch(() => undefined);
            api.listTeam().then(setTeam).catch(() => undefined);
            setToast({ kind: "info", text: joined.text || "外部 Agent 已接入。" });
          }
          if (batch.some((e) => e.kind === "team.member.updated")) {
            api.listTeam().then(setTeam).catch(() => undefined);
            api.listAgents().then(setAgents).catch(() => undefined);
          }
          if (batch.some((e) => ["workspace.updated", "workspace.frozen", "task.review.updated", "team.rework", "task.branch.published", "team.reverify"].includes(e.kind)) && projectRef.current) {
            api.listTasks(projectRef.current.root).then(setTasks).catch(() => undefined);
          }
          const dispatched = batch.find((e) => e.kind === "team.dispatch.created");
          if (dispatched) {
            setToast({ kind: "info", text: dispatched.text || "总管已派工。" });
            const active = projectRef.current;
            if (active) {
              Promise.all([api.listTasks(active.root), api.listSessions(active.root)]).then(([t, s]) => { setTasks(t); setSessions(s); }).catch(() => undefined);
            }
          }
          if (!id) return;
          const mine = batch.filter((e) => e.sessionId === id);
          if (mine.length) setEvents((prev) => {
            const seen = new Set(prev.map((e) => e.seq));
            const next = [...prev, ...mine.filter((e) => e.seq !== 0 && !seen.has(e.seq))];
            return next.length > 1400 ? next.slice(next.length - 1400) : next;
          });
        });
      } catch (e) { setToast({ kind: "error", text: String(e) }); }
      finally { if (!disposed) setBooting(false); }
    })();
    return () => { disposed = true; if (unlisten) unlisten(); };
  }, []);

  useEffect(() => {
    if (!selectedId) { setEvents([]); return; }
    let dead = false;
    setEvents([]); setEventsLoading(true);
    api.listEvents(selectedId).then((list) => { if (!dead) setEvents(list); }).catch((e) => setToast({ kind: "error", text: String(e) })).finally(() => { if (!dead) setEventsLoading(false); });
    return () => { dead = true; };
  }, [selectedId]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: sending ? "smooth" : "auto" });
  }, [events.length, eventsLoading]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  async function loadProject(snapshot: ProjectSnapshot) {
    setProject(snapshot); setView("office"); setSelectedTaskId(null); setSelectedId(null); setEvents([]); setWorkspaceOpen(false);
    setRecent(await api.listRecentProjects());
    const [t, s] = await Promise.all([api.listTasks(snapshot.root), api.listSessions(snapshot.root)]);
    setTasks(t); setSessions(s);
    const firstTask = t[0] || null;
    setSelectedTaskId(firstTask?.id || null);
    if (firstTask) setSelectedId(s.find((x) => x.taskId === firstTask.id && x.kind === "group")?.id || s.find((x) => x.taskId === firstTask.id)?.id || null);
  }
  async function openProject(path: string) {
    if (!path.trim() || opening) return;
    setOpening(true); setOpenError("");
    try {
      const snap = await api.openProject(path.trim());
      if (path !== pathInput) setPathInput(snap.root);
      await loadProject(snap);
    } catch (e) { setOpenError(String(e)); } finally { setOpening(false); }
  }
  async function pickProjectFolder() {
    if (picking || opening) return;
    setPicking(true); setOpenError("");
    try {
      const picked = await api.pickProjectFolder();
      if (picked) { setPathInput(picked); await openProject(picked); }
    } catch (e) { setOpenError(String(e)); } finally { setPicking(false); }
  }
  async function createTaskAndSession(data: { title: string }) {
    if (!project) return;
    try {
      const task = await api.createTask({ projectRoot: project.root, title: data.title });
      const allSessions = await api.listSessions(project.root);
      setTasks((prev) => [task, ...prev]);
      setSessions(allSessions);
      const group = allSessions.find((s) => s.taskId === task.id && s.kind === "group");
      setSelectedTaskId(task.id); setSelectedId(group?.id || null); setEvents([]); setModal(false); setPrompt("");
      setToast({ kind: "info", text: "任务已创建并自动建立任务群聊。在群里对总管说明需求，由总管决定叫哪些岗位。" });
    } catch (e) { setToast({ kind: "error", text: String(e) }); throw e; }
  }
  function openTask(task: Task) {
    setSelectedTaskId(task.id);
    const own = sessions.find((s) => s.taskId === task.id && s.kind === "group") || sessions.find((s) => s.taskId === task.id);
    setSelectedId(own?.id || null); setPrompt("");
  }
  async function newInspectionSession() {
    if (!project) return;
    try {
      const session = await api.createSession({ projectRoot: project.root, agentId: defaultAgent, title: "工程只读巡检" });
      setSessions((prev) => [session, ...prev]); setSelectedId(session.id); setPrompt("请基于工程卡给出只读巡检结论：工程形态、风险、当前证据缺口和建议的下一步。");
    } catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function handleCopyMessage(event: AgentEvent) {
    const ok = await copyText(event.text || "");
    setToast({ kind: ok ? "info" : "error", text: ok ? "已复制消息原文" : "复制失败，请重试" });
  }
  function handleQuoteMessage(event: AgentEvent, author: string) {
    const text = (event.text || "").trim();
    if (!text) return;
    setQuote({ author, text, seq: event.seq, tsMs: event.tsMs });
    setMentionOpen(false);
    setToast({ kind: "info", text: `已引用 ${author} 的消息，输入回复后发送` });
    window.requestAnimationFrame(() => promptRef.current?.focus());
  }
  async function handleForwardMessage(event: AgentEvent, author: string) {
    if (!selectedSession || !project || !event.text?.trim()) return;
    setForwardingSeq(event.seq);
    try {
      const sessionKind = selectedSession.kind === "group" ? "任务群聊" : "员工专属会话";
      const when = new Date(event.tsMs).toLocaleString("zh-CN", { hour12: false });
      const title = `群聊转发 · ${(selectedTask?.title || selectedSession.title || "任务协作").slice(0, 110)}`;
      const body = `> **来源**：${sessionKind} · ${author}\n> **时间**：${when}\n> **会话**：${selectedSession.title} · 事件 #${event.seq}\n\n${event.text.trim()}\n\n---\n由 KittyBro 群聊消息转发；保留原文，未做真实性验证。`;
      const r = await api.memoryCall("create_thread", {
        root: project.root, scope: "project", board: "general", title, body,
        tags: ["群聊转发", "任务协作"], source_kind: "group_chat", source_ref: `${selectedSession.id}#${event.seq}`,
      });
      const thread = (r.thread || {}) as { id?: string };
      setToast({ kind: "info", text: `已转发到工程吧${thread.id ? ` · ${thread.id}` : ""}` });
    } catch (e) {
      setToast({ kind: "error", text: `转发到工程吧失败：${String(e)}` });
    } finally { setForwardingSeq(null); }
  }
  function updatePromptFromInput(value: string, caret: number | null) {
    setPrompt(value);
    const before = value.slice(0, caret ?? value.length);
    const token = before.match(/@([^\s@]*)$/);
    if (token) { setMentionQuery(token[1]); setMentionOpen(true); }
    else setMentionOpen(false);
  }
  function insertMention(name: string) {
    const el = promptRef.current;
    const caret = el?.selectionStart ?? prompt.length;
    const before = prompt.slice(0, caret);
    const after = prompt.slice(caret);
    const token = before.match(/@([^\s@]*)$/);
    const start = token ? before.length - token[1].length - 1 : before.length;
    const next = token
      ? before.slice(0, start) + "@" + name + " " + after
      : before + (before.length > 0 && !/\s$/.test(before) ? " " : "") + "@" + name + " " + after;
    setPrompt(next);
    setMentionOpen(false);
    setMentionQuery("");
    window.requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = token ? start + 1 + name.length + 1 : before.length + (before.length > 0 && !/\s$/.test(before) ? 1 : 0) + 1 + name.length + 1;
      el.setSelectionRange(pos, pos);
    });
  }
  function openMentionPicker() {
    const el = promptRef.current;
    const caret = el?.selectionStart ?? prompt.length;
    const before = prompt.slice(0, caret);
    const after = prompt.slice(caret);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const lead = needsSpace ? " @" : "@";
    setPrompt(before + lead + after);
    setMentionQuery("");
    setMentionOpen(true);
    window.requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = before.length + lead.length;
      el.setSelectionRange(pos, pos);
    });
  }
  async function send() {
    if (!selectedId || !prompt.trim() || sending) return;
    const raw = prompt.trim();
    const localCommand = raw.match(/^\/(serial|串口|rtt|build|编译|flash|烧录)(?:\s+([\s\S]+))?$/i);
    if (localCommand) {
      const cmd = localCommand[1].toLowerCase();
      const rest = (localCommand[2] || "").trim();
      const tool = cmd === "串口" ? "serial" : cmd === "编译" ? "build" : cmd === "烧录" ? "flash" : cmd;
      const params: Record<string, unknown> = {};
      if (rest && (tool === "build" || tool === "flash")) params.command = rest;
      if (rest && tool === "serial") params.path = rest;
      try { await api.openToolPanel(selectedId, tool, params); setPrompt(""); setEvents(await api.listEvents(selectedId)); }
      catch (e) { setToast({ kind: "error", text: String(e) }); }
      return;
    }
    if (sending || selectedSession?.status === "running") return;
    if (selectedSession?.kind === "group" && team.managerMemberId && team.members.find((m) => m.id === team.managerMemberId)?.agentId.startsWith("builtin:")) {
      setToast({ kind: "error", text: "总管岗位目前是内置模板占位成员。请先到团队把它更换为已接入的真实 Agent。" });
      return;
    }
    setSending(true);
    const text = prompt.trim();
    const quoted = quote ? `> **引用 ${quote.author}** · #${quote.seq}\n> ${quote.text.replace(/\n/g, "\n> ")}\n\n` : "";
    setPrompt(""); setMentionOpen(false);
    try {
      await api.sendMessage(selectedId, quoted + text);
      setSessions((prev) => prev.map((s) => s.id === selectedId ? { ...s, status: "running" } : s));
      setQuote(null);
    } catch (e) { setPrompt(text); setToast({ kind: "error", text: String(e) }); } finally { setSending(false); }
  }
  async function cancel() {
    if (!selectedId) return;
    const ok = await api.cancelSession(selectedId).catch(() => false);
    setToast({ kind: "info", text: ok ? "取消信号已发送；等待 worker 收尾。" : "当前没有活动 worker。" });
  }
  async function activateCapability(cap: string) {
    if (!project) return;
    if (!selectedId) { setToast({ kind: "error", text: "请先在左侧打开任意会话，再点击能力打开对话内工具。" }); return; }
    setActiveCapability(cap); setActiveProfile(""); setActiveDoc(null);
    const buildCommands: Record<string, string> = {
      cmake: "cmake --build build",
      "cmake-presets": "cmake --list-presets",
      "profile-build-script": "powershell -ExecutionPolicy Bypass -File build.ps1",
      platformio: "pio run",
      "esp-idf": "idf.py build",
      zephyr: "west build",
      "pico-sdk": "cmake -S . -B build && cmake --build build",
      arduino: "arduino-cli compile .",
      make: "make",
      "rust-project": "cargo build",
      "rust-embedded": "cargo build",
      tests: "ctest --test-dir build --output-on-failure",
    };
    let tool = "info";
    let params: Record<string, unknown> = {};
    if (cap in buildCommands) { tool = "build"; params = { command: buildCommands[cap] }; }
    else if (cap === "firmware-artifacts") { tool = "flash"; params = {}; }
    else if (cap === "git") { tool = "shell"; params = { command: "git status --short && git log -1 --oneline" }; }
    else if (cap === "actions") { tool = "shell"; params = { command: "" }; }
    else {
      const summaries: Record<string, string> = {
        "agents-contract": "工程 Agent 契约文档与协作边界，供总管与岗位遵守。",
        "project-policy": "工程治理策略、导入契约与安全限制；烧录与硬件动作前必须核对。",
        "task-cards": "从工程 .agents/state/tasks 导入的任务卡与验收线索。",
        skills: "工程内可用的 Agent Skills（.agents/skills 等）。",
        "embedded-ai-governance": "工程 .embedded_ai 治理契约与领域约束。",
        "cmake-presets": "CMakePresets.json 中的构建 Profile。",
        "profile-build-script": "build.ps1 提取出的 Profile 与构建入口。",
      };
      params = { capability: cap, title: capLabel(cap), summary: summaries[cap] || "工程扫描识别到的能力。", branch: project.branch || "", head: project.head || "", docs: project.docs, warnings: project.warnings, tasks: project.importedTasks, profiles: project.profiles, skillCount: project.skillCount };
    }
    try { await api.openToolPanel(selectedId, tool, params); setEvents(await api.listEvents(selectedId)); setToast({ kind: "info", text: `已在对话中打开：${capLabel(cap)}` }); }
    catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function activateProfile(profile: { name: string; source: string }) {
    if (!selectedId) { setToast({ kind: "error", text: "请先在左侧打开任意会话，再点击 Profile 打开编译面板。" }); return; }
    setActiveProfile(profile.name); setActiveCapability(null); setActiveDoc(null);
    const command = profile.source === "build.ps1"
      ? `powershell -ExecutionPolicy Bypass -File build.ps1 ${profile.name} -Current`
      : profile.source === "platformio.ini"
        ? `pio run -e ${profile.name}`
        : profile.source === "esp-idf-workspace"
          ? `idf.py -C "${profile.name}" build`
        : project?.kind.includes("ESP-IDF")
          ? "idf.py build"
          : project?.kind.includes("Zephyr")
            ? `west build -b ${profile.name}`
            : `cmake --build --preset ${profile.name}`;
    try { await api.openToolPanel(selectedId, "build", { command }); setEvents(await api.listEvents(selectedId)); setToast({ kind: "info", text: `已在对话中打开编译面板：${profile.name}` }); }
    catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function activateImportedTask(task: { title?: string; id?: string; scope?: string; status?: string; goal?: string; verification?: string[]; next?: string }) {
    if (!selectedId || !project) { setToast({ kind: "error", text: "请先打开任意会话。" }); return; }
    try {
      await api.openToolPanel(selectedId, "info", { capability: "imported-task", title: task.title || task.id || "导入任务", summary: task.goal || "前版任务卡导入内容（只读）。", docs: task.verification || [], warnings: task.next ? [`下一步：${task.next}`] : [], tasks: [task], profiles: project.profiles, skillCount: project.skillCount, branch: project.branch || "", head: project.head || "" });
      setEvents(await api.listEvents(selectedId));
    } catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function activateDoc(relativePath: string) {
    if (!selectedId || !project) { setToast({ kind: "error", text: "请先打开任意会话，再点击权威入口。" }); return; }
    try {
      const file = await api.readProjectTextFile(project.root, relativePath);
      setActiveDoc(relativePath); setActiveCapability(null); setActiveProfile("");
      await api.openToolPanel(selectedId, "file", { path: relativePath, content: file.content, bytes: file.bytes, truncated: file.truncated });
      setEvents(await api.listEvents(selectedId));
      setToast({ kind: "info", text: `已在对话中打开权威入口：${relativePath}` });
    } catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function cancelPlan(planId: string) {
    if (!project) return;
    try {
      const plan = await api.cancelPlan(planId, "用户在方案卡上取消");
      setToast({ kind: "info", text: `方案《${plan.title}》已取消；后续步骤不再派出，已完成/运行中的步骤如实保留。` });
    } catch (e) { setToast({ kind: "error", text: String(e) }); }
    finally {
      try {
        const [t, s] = await Promise.all([api.listTasks(project.root), api.listSessions(project.root)]);
        setTasks(t); setSessions(s);
        if (selectedRef.current) setEvents(await api.listEvents(selectedRef.current));
      } catch (e) { setToast({ kind: "error", text: String(e) }); }
    }
  }
  async function reassignStep(planId: string, stepIndex: number, roleId: string) {
    if (!project) return;
    try {
      const plan = await api.reassignPlanStep(planId, stepIndex, roleId);
      setToast({ kind: "info", text: `方案步骤 ${stepIndex + 1} 已改派为 ${team.roles.find((r) => r.id === roleId)?.shortTitle || roleId}（仅尚未派出的步骤）。` });
      if (selectedRef.current) setEvents(await api.listEvents(selectedRef.current));
      setTasks(await api.listTasks(project.root));
      return plan;
    } catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function decidePlan(planId: string, approve: boolean) {
    if (!project) return;
    try {
      const plan = await api.decidePlan(planId, approve);
      setToast({ kind: plan.status === "failed" ? "error" : "info", text: approve ? (plan.status === "approved" ? `方案《${plan.title}》已批准，${plan.steps.length} 个岗位会话已派出。` : `方案派工失败：${plan.error || "未知错误"}`) : `方案《${plan.title}》已拒绝，没有派工。` });
    } catch (e) { setToast({ kind: "error", text: String(e) }); }
    finally {
      try {
        const [t, s] = await Promise.all([api.listTasks(project.root), api.listSessions(project.root)]);
        setTasks(t); setSessions(s);
        if (selectedRef.current) setEvents(await api.listEvents(selectedRef.current));
      } catch (e) { setToast({ kind: "error", text: String(e) }); }
    }
  }
  async function refreshTeam() {
    try { setTeam(await api.listTeam()); } catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function refreshAgents() {
    try { setAgents(await api.listAgents()); } catch (e) { setToast({ kind: "error", text: String(e) }); }
  }
  async function openManagerChat(member: TeamMember) {
    if (!project) { setToast({ kind: "error", text: "请先打开一个工程，再与总管对话。" }); return; }
    if (member.agentId.startsWith("builtin:")) { setToast({ kind: "error", text: "总管当前是内置模板占位成员，请先在团队把总管岗位更换为已接入的真实 Agent。" }); return; }
    const task = selectedTask || tasks[0];
    if (!task) { setToast({ kind: "error", text: "请先新建一个任务主题，再与总管对接。" }); return; }
    try {
      const session = sessions.find((s) => s.taskId === task.id && s.kind === "group");
      if (!session) { setToast({ kind: "error", text: "这个任务还没有群聊会话，请重新打开工程或重新创建任务主题。" }); return; }
      setSelectedTaskId(task.id); setSelectedId(session.id); setView("workbench"); setPrompt("");
      setToast({ kind: "info", text: `已进入「${task.title}」的任务群聊。你在群里发的话只由总管接收；总管派出的岗位成员会在各自专属会话工作，并在群里汇报进度。` });
    } catch (e) { setToast({ kind: "error", text: String(e) }); }
  }

  if (booting) return <div className="boot"><div className="boot-mark"><Mark /></div><span>KITTYBRO</span><small>正在唤醒工程内核…</small></div>;
  if (!isDesktop() || (!project && (view === "workbench" || view === "office"))) return <Welcome recent={recent} onOpen={openProject} busy={opening} path={pathInput} setPath={setPathInput} error={openError} onPick={() => void pickProjectFolder()} picking={picking} />;
  if (view === "office") return <div className="shell office-shell"><Rail view={view} setView={setView} />{project ? <OfficeView project={project} team={team} tasks={tasks} sessions={sessions} onInvite={() => setInviteOpen(true)} onOpenTeam={() => setView("team")} onOpenWorkbench={() => setView("workbench")} onOpenMemory={() => setView("memory")} onOpenTask={(t) => { openTask(t); setView("workbench"); }} /> : <div className="office-empty">请先打开一个工程。</div>}{inviteOpen && <InviteModal onClose={() => { setInviteOpen(false); refreshAgents(); refreshTeam(); }} onAccepted={async () => { await refreshAgents(); await refreshTeam(); }} />}{toast && <div role="status" aria-live="polite" className={`toast ${toast.kind}`}>{toast.text}</div>}</div>;
  if (view === "team") return <div className="shell"><Rail view={view} setView={setView} /><TeamView team={team} onRefresh={refreshTeam} onInvite={() => setInviteOpen(true)} onOpenManagerChat={openManagerChat} onBack={() => setView("office")} hasProject={!!project} refreshAgents={refreshAgents} />{inviteOpen && <InviteModal onClose={() => { setInviteOpen(false); refreshAgents(); refreshTeam(); }} onAccepted={async () => { await refreshAgents(); await refreshTeam(); }} />}{toast && <div role="status" aria-live="polite" className={`toast ${toast.kind}`}>{toast.text}</div>}</div>;
  if (!project) return null;
  if (view === "memory") return <div className="shell memory-shell"><Rail view={view} setView={setView} /><MemoryView projectRoot={project.root} projectName={project.name} /></div>;

  const running = selectedSession?.status === "running";
  const groupManager = team.members.find((m) => m.id === team.managerMemberId);
  const groupManagerReady = !!groupManager && !groupManager.agentId.startsWith("builtin:");
  const groupSendBlocked = selectedSession?.kind === "group" && !groupManagerReady;
  return (
    <div className="shell">
      <Rail view={view} setView={setView} />
      <aside className="sidebar">
        <div className="side-project">
          <div className="side-project-icon"><Icon name="folder" /></div>
          <div className="side-project-copy"><b title={project.name}>{project.name}</b><small>{project.kind}</small></div>
        </div>
        <div className="side-tools"><Pill tone="green">{project.branch || "无 Git"}</Pill><Pill>profile · {project.profile}</Pill><button className="side-open" aria-label="切换工程" onClick={() => { setProject(null); setOpenError(""); }} title="切换工程"><Icon name="folder" /></button></div>
        <div className="side-section-head"><span>任务</span><span className="count">{tasks.length}</span></div>
        <div className="task-list">
          {tasks.length === 0 && <div className="empty-hint">还没有任务主题。<br />先写一个主题，再与总管对接。</div>}
          {tasks.map((t) => <button key={t.id} className={`task-item ${t.id === selectedTaskId ? "active" : ""}`} onClick={() => openTask(t)}>
            <span className={`task-status ${t.status}`} /><div><b>{t.title}</b><small>{sessions.filter((s) => s.taskId === t.id).length} 个专属会话</small></div>
          </button>)}
        </div>
        <button className="new-task-btn" onClick={() => setModal(true)}><Icon name="plus" />新建任务主题</button>
        <div className="side-section-head sessions-head"><span>专属会话</span><span className="count">{taskSessions.length}</span></div>
        <div className="session-list">
          {selectedTask && taskSessions.length === 0 && <div className="empty-hint">「{selectedTask.title}」还没有专属会话。<br />与总管对接后，总管派出的具体任务会出现在这里。</div>}
          {taskSessions.map((s) => <button key={s.id} className={`session-item ${s.id === selectedId ? "active" : ""} ${s.kind === "group" ? "group" : ""}`} onClick={() => setSelectedId(s.id)}>
            <span className={`session-dot ${s.status}`} /><div><b>{s.kind === "group" ? `任务群聊 · ${selectedTask?.title || ""}` : s.title}</b><small>{s.kind === "group" ? "总管接收你 · 各岗位汇报进度" : `${team.members.find((m) => m.id === s.memberId || m.agentId === s.agentId)?.displayName || agents.find((a) => a.id === s.agentId)?.name || s.agentId}${s.roleTitle ? ` · ${s.roleTitle}` : ""} · 专属工作 / 私聊`}</small></div><span className="session-time">{time(s.createdAt)}</span>
          </button>)}
        </div>
        <button className="inspect-btn" disabled={!selectedTask || !team.managerMemberId} onClick={() => { const manager = team.members.find((m) => m.id === team.managerMemberId); if (manager) void openManagerChat(manager); }}><span><Icon name="dot" />与总管对接</span><Icon name="arrow" /></button>
        <div className="side-foot"><span><i className="live-dot" /> Local runtime</span><span>v0.2.1-beta</span></div>
      </aside>

      <main className="stage">
        <header className="stage-head">
          <div className="crumbs"><span>{project.name}</span><Icon name="chevron" /><span>{selectedTask ? selectedTask.title : "未选择任务主题"}</span>{selectedSession && <><Icon name="chevron" /><b>{selectedSession.title}</b></>}</div>
          <div className="head-actions">{selectedTask && <button className={`ghost-btn small ${selectedTask.worktreePath ? "workspace-ready" : ""}`} title="隔离工作区与 Diff 人审" onClick={() => setWorkspaceOpen(true)}><Icon name="terminal" />工作区</button>}<span className={`run-state ${running ? "running" : selectedSession?.status || "idle"}`}><i />{!selectedSession ? "任务主题" : running ? "Agent 工作中" : selectedSession.status === "completed" ? "会话已完成" : selectedSession.status === "cancelled" ? "已取消" : selectedSession.status === "timed_out" ? "预算超时" : selectedSession.status === "failed" ? "执行失败" : "空闲"}</span><button className="ghost-btn small" onClick={() => setModal(true)}><Icon name="plus" />新主题</button></div>
        </header>
        {selectedSession ? <>
          <div className={`session-bar ${selectedSession.kind === "group" ? "group-bar" : ""}`}><MemberAvatar member={selectedMember} size={34} /><div><b>{selectedSession.kind === "group" ? "任务群聊" : selectedMember?.displayName || selectedAgent?.name || selectedSession.agentId}</b><small>{selectedSession.kind === "group" ? "总管理解并派工 · 各岗位成员在群里汇报进度 · 用户消息只由总管接收" : selectedSession.roleTitle ? `${selectedSession.roleTitle} · 员工专属工作记录，可直接私聊` : selectedAgent?.safety || "Agent worker"}</small></div>{running && <button className="stop-btn" onClick={cancel}><Icon name="stop" />停止</button>}</div>
          <div className="transcript" ref={transcriptRef}>
            {eventsLoading ? <div className="transcript-empty"><span className="spinner" />正在读取会话日志…</div> : events.length === 0 ? <div className="transcript-empty"><div className="empty-orbit"><Mark /></div><h2>{selectedSession.kind === "group" ? "在任务群聊里对总管说明目标" : "员工专属工作记录"}</h2><p>{selectedSession.kind === "group" ? "你在群里说的话只有总管会接收。总管理解后决定叫哪些岗位，派出任务；成员在各自的专属会话里工作，并把关键进度、阻塞和结果汇报到这里。" : "这里记录该岗位成员在本次派工里的内部工作输出，也是你与该成员的私聊入口。消息直接送达这位成员，不进入群聊。"}</p>{selectedSession.kind === "group" && groupManagerReady && <button className="suggestion" onClick={() => setPrompt("请只读分析这个任务主题。先说明你需要哪些岗位参与、各自做什么，再按需派工；不要无谓拉入无关岗位。")}>填入群聊对接说明<Icon name="arrow" /></button>}</div> : events.map((e) => { const d = (e.data || {}) as { memberId?: string; workerId?: string; memberName?: string; roleTitle?: string; id?: string; status?: string }; const author = (d.memberId ? team.members.find((m) => m.id === d.memberId) : d.workerId ? team.members.find((m) => m.agentId === `remote:${d.workerId}`) : null) || (selectedSession.kind === "group" ? null : selectedMember); return <EventRow key={`${e.sessionId}-${e.seq}-${e.tsMs}`} event={e} agentName={author?.displayName || d.memberName || (selectedSession.kind === "group" ? (e.role === "assistant" ? "任务群聊成员" : "任务群聊") : selectedMember?.displayName || selectedAgent?.name || selectedSession.agentId)} member={author} planStatus={d.id ? planStatus[d.id] : undefined} roleName={(id) => team.roles.find((r) => r.id === id)?.shortTitle || id} onDecidePlan={decidePlan} onCancelPlan={cancelPlan} roles={team.roles} projectRoot={project.root} onReassignPlan={(id, idx, roleId) => { void reassignStep(id, idx, roleId); }} onQuote={handleQuoteMessage} onCopy={handleCopyMessage} onForward={handleForwardMessage} forwardingSeq={forwardingSeq} />; })}
          </div>
          <div className="composer-wrap">
            <div className={`composer ${running ? "running" : ""}`}>
              {quote && <div className="composer-quote"><div className="composer-quote-head"><b>引用 {quote.author}</b><span>#{quote.seq} · {time(quote.tsMs)}</span><button type="button" onClick={() => setQuote(null)} aria-label="取消引用" title="取消引用">×</button></div><p>{quote.text.length > 240 ? `${quote.text.slice(0, 240)}…` : quote.text}</p></div>}
              <textarea ref={promptRef} aria-label="消息输入框" value={prompt} onChange={(e) => updatePromptFromInput(e.target.value, e.target.selectionStart)} onKeyDown={(e) => { if (e.key === "Escape") { setMentionOpen(false); if (quote && !prompt) setQuote(null); } if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} rows={3} placeholder={selectedSession.kind === "group" ? "对总管下达任务，或输入 @ 提及成员/岗位；Enter 发送，Shift+Enter 换行" : "输入消息；引用、@提及或转发到工程吧；/serial /rtt /build /flash 为本地工具"} disabled={false} />
              {mentionOpen && <div className="mention-pop" aria-label="提及成员或岗位"><div className="mention-head"><span>@ 提及成员 / 岗位</span><button type="button" onClick={() => setMentionOpen(false)} aria-label="关闭提及列表">×</button></div><div className="mention-list">{mentionNames.filter((n) => n.toLowerCase().includes(mentionQuery.toLowerCase())).slice(0, 12).map((name) => <button type="button" key={name} onMouseDown={(e) => e.preventDefault()} onClick={() => insertMention(name)}>@{name}</button>)}</div>{mentionNames.filter((n) => n.toLowerCase().includes(mentionQuery.toLowerCase())).length === 0 && <div className="mention-empty">没有匹配的成员或岗位</div>}</div>}
              <div className="composer-bar"><div className="composer-meta"><Pill tone="green"><i className="live-dot" />{selectedSession.kind === "group" ? "群聊 · 只路由给总管" : selectedAgent?.safety || "只读"}</Pill><span>事件 {events.length} / 最近 1400</span><span>日志已落盘</span></div><div className="composer-actions"><button type="button" className="composer-tool" onClick={openMentionPicker} title="提及其他员工或岗位（消息里显示为 @名字）">@ 提及</button><button className="send-btn" disabled={running || groupSendBlocked || !prompt.trim() || sending} onClick={() => void send()}><Icon name="send" />{sending ? "发送中" : "发送"}</button></div></div>
            </div>
            <div className="composer-hint"><Icon name="shield" />{selectedSession.kind === "group" ? "群聊是任务协作大厅：用户消息只到总管；岗位成员在各自专属会话工作，并可把进度、阻塞和结果汇报到群里。" : "这是员工专属会话：内部工作记录与私聊都在这里，不向群聊广播；当前阶段只读。"}</div>
          </div>
        </> : selectedTask ? <div className="no-session task-topic-empty"><div className="empty-orbit"><Mark /></div><div className="section-kicker">TASK TOPIC · {selectedTask.status === "open" ? "待总管对接" : selectedTask.status}</div><h2>{selectedTask.title}</h2><p>这个任务只是一个主题，还没有专属会话。与总管对接下来说明具体需求，总管会决定叫哪些岗位，并为每个被派工的具体任务创建归属于这个主题的专属会话。</p>{team.managerMemberId ? <button className="primary-btn" onClick={() => { const manager = team.members.find((m) => m.id === team.managerMemberId); if (manager) void openManagerChat(manager); }}><Icon name="send" />与总管对接</button> : <button className="primary-btn" onClick={() => setView("team")}><Icon name="team" />先到团队安排总管</button>}<small className="task-topic-hint">任务本身不预设岗位、Profile 或 Agent。</small></div> : <div className="no-session"><div className="empty-orbit"><Mark /></div><h2>工程已理解，先建立一个任务主题</h2><p>{project.name} 的契约、配置与风险已经形成工程卡。新建任务只需要一个主题，之后由总管理解需求并调度岗位。</p><button className="primary-btn" onClick={() => setModal(true)}><Icon name="plus" />新建任务主题</button></div>}
      </main>

      <aside className="context">
        <div className="context-head"><div><div className="section-kicker">PROJECT GRAPH</div><h3>工程卡</h3></div><span className="scan-time">{project.scanMs} ms</span></div>
        {project.highlights && project.highlights.length > 0 && <div className="project-highlights"><div className="section-kicker">PROJECT PROFILE · 专属摘要</div>{project.highlights.map((h, i) => <div key={i} className="project-highlight">{h}</div>)}</div>}
        <div className="context-hero"><div className="hero-top"><span className="hero-glyph">{project.name.slice(0, 2).toUpperCase()}</span><div><b>{project.name}</b><small>{shortPath(project.root, 34)}</small></div></div><div className="hero-tags"><Pill tone="green"><Icon name="branch" />{project.branch || "no git"}</Pill><span className="mono head">{project.head || "—"}</span></div></div>
        <Section title="能力地图" count={project.capabilities.length}><div className="cap-grid">{project.capabilities.map((c) => <button type="button" key={c} title="点击在对话内打开对应工具" className={`cap ${["tests", "cmake-presets", "project-policy"].includes(c) ? "strong" : ""} ${activeCapability === c ? "active" : ""}`} onClick={() => void activateCapability(c)}>{capLabel(c)}</button>)}</div></Section>
        {project.profiles.length > 0 && <Section title="构建 Profile" count={project.profiles.length}><div className="profile-list">{project.profiles.map((p) => <button type="button" key={p.name} title={`点击在对话内打开 ${p.name} 编译面板`} className={p.name === (activeProfile === null ? project.profile : activeProfile) ? "active" : ""} onClick={() => void activateProfile(p)}>{p.name}<small>{p.source}</small></button>)}</div></Section>}
        {project.warnings.length > 0 && <div className="warnings"><div className="section-kicker">ATTENTION</div>{project.warnings.map((w) => <div key={w} className="warning"><Icon name="shield" /><span>{w}</span></div>)}</div>}
        <Section title="只读导入 · 任务" count={project.importedTasks.length}>{project.importedTasks.length === 0 ? <div className="panel-empty">未发现已知格式的任务卡</div> : project.importedTasks.slice(0, 4).map((t) => <button type="button" title="点击查看导入任务详情" className="imported-task" key={t.id} onClick={() => void activateImportedTask(t as { title?: string; id?: string; scope?: string; status?: string; goal?: string; verification?: string[]; next?: string })}><div><b>{t.title || t.id}</b><small>{t.id} · {t.scope} · {t.status}</small></div><span className={`legacy-status ${t.status}`}>{t.status}</span></button>)}</Section>
        {project.importedContracts.length > 0 && <Section title="Change Contracts" count={project.importedContracts.length}>{project.importedContracts.slice(0, 3).map((c) => <div className="contract-card" key={c.id}><div><b>{c.id}</b><Pill tone={c.risk === "high" ? "red" : "amber"}>{c.risk}</Pill></div><p>{c.goal}</p><small>{c.allowedFiles} 个允许文件{c.acceptance ? ` · ${c.acceptance}` : ""}</small></div>)}</Section>}
        <Section title="权威入口" count={project.docs.length}><div className="docs">{project.docs.slice(0, 10).map((d) => <button type="button" key={d} title="点击在对话中只读预览" className={activeDoc === d ? "active" : ""} onClick={() => void activateDoc(d)}><Icon name="evidence" /><span>{d}</span></button>)}</div></Section>
        <div className="context-foot"><span>{project.skillCount} 个项目技能</span><span>scanned {time(project.scannedAt)}</span></div>
      </aside>
      {modal && <TaskModal onClose={() => setModal(false)} onCreate={createTaskAndSession} />}
      {workspaceOpen && selectedTask && <WorkspaceModal task={selectedTask} onClose={() => setWorkspaceOpen(false)} onChanged={(updated) => { setTasks((prev) => prev.map((t) => t.id === updated.id ? updated : t)); }} onToast={(text) => setToast({ kind: "info", text })} />}
      {toast && <div role="status" aria-live="polite" className={`toast ${toast.kind}`}>{toast.text}</div>}
    </div>
  );
}

function Rail({ view, setView }: { view: View; setView: (v: View) => void }) {
  return <nav className="rail">
    <button className="brand-btn" onClick={() => setView("office")} title="KittyBro 公司大厅"><Mark /></button>
    <div className="rail-nav">
      <button className={view === "office" ? "active" : ""} onClick={() => setView("office")}><Icon name="home" /><span>公司</span></button>
      <button className={view === "workbench" ? "active" : ""} onClick={() => setView("workbench")}><Icon name="grid" /><span>工位终端</span></button>
      <button className={view === "team" ? "active" : ""} onClick={() => setView("team")}><Icon name="team" /><span>招聘</span></button>
      <button className={view === "memory" ? "active" : ""} onClick={() => setView("memory")}><Icon name="evidence" /><span>工程吧</span></button>
      <button className="locked" title="Evidence workbench · next milestone"><Icon name="evidence" /><span>证据</span><i>next</i></button>
    </div>
    <div className="rail-bottom"><button title="Local runtime"><Icon name="settings" /><span>本地</span></button></div>
  </nav>;
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return <section className="section"><div className="section-head"><h4>{title}</h4><span>{count}</span></div>{children}</section>;
}
