import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Analytics } from "pixelarticons/react/Analytics.js";
import { BatteryFull } from "pixelarticons/react/BatteryFull.js";
import { BookOpen } from "pixelarticons/react/BookOpen.js";
import { Briefcase } from "pixelarticons/react/Briefcase.js";
import { Brush } from "pixelarticons/react/Brush.js";
import { Bug } from "pixelarticons/react/Bug.js";
import { Check } from "pixelarticons/react/Check.js";
import { CircuitBoard } from "pixelarticons/react/CircuitBoard.js";
import { Clock } from "pixelarticons/react/Clock.js";
import { Code } from "pixelarticons/react/Code.js";
import { Coffee } from "pixelarticons/react/Coffee.js";
import { Cpu } from "pixelarticons/react/Cpu.js";
import { FileText } from "pixelarticons/react/FileText.js";
import { Gear } from "pixelarticons/react/Gear.js";
import { MagicEdit } from "pixelarticons/react/MagicEdit.js";
import { Package } from "pixelarticons/react/Package.js";
import { Plus } from "pixelarticons/react/Plus.js";
import { Robot } from "pixelarticons/react/Robot.js";
import { RobotFaceHappy } from "pixelarticons/react/RobotFaceHappy.js";
import { Search } from "pixelarticons/react/Search.js";
import { Server } from "pixelarticons/react/Server.js";
import { Shield } from "pixelarticons/react/Shield.js";
import { Signal } from "pixelarticons/react/Signal.js";
import { Sparkles } from "pixelarticons/react/Sparkles.js";
import { Terminal } from "pixelarticons/react/Terminal.js";
import { Trophy } from "pixelarticons/react/Trophy.js";
import { Zap } from "pixelarticons/react/Zap.js";
import type { ProjectSnapshot, RoleTemplate, Session, Task, TeamMember, TeamView } from "./types";

type OfficeProps = {
  project: ProjectSnapshot;
  team: TeamView;
  tasks: Task[];
  sessions: Session[];
  onInvite: () => void;
  onOpenTeam: () => void;
  onOpenWorkbench: () => void;
  onOpenMemory: () => void;
  onOpenTask: (task: Task) => void;
};

type StationStyle = { accent: string; icon: ReactNode; post: string; caption: string; chips: string[]; prop: ReactNode; anim: string };
type EmployeeState = { key: string; label: string; color: string; busy: boolean };

const ROLE_STATIONS: Record<string, StationStyle> = {
  chief_of_staff: { accent: "#f2c879", icon: <Briefcase />, post: "TASK CONTROL", caption: "拆解目标 · 调度岗位 · 汇总升级", chips: ["任务板", "派工", "升级"], prop: <ClipboardBoard />, anim: "talk" },
  firmware_bsp: { accent: "#59e3ba", icon: <Cpu />, post: "BSP LAB", caption: "启动 · 驱动 · RTOS · 构建", chips: ["SWD", "CAN", "DMA"], prop: <ChipBoard />, anim: "type" },
  verification: { accent: "#7aa7ff", icon: <Shield />, post: "QA BENCH", caption: "独立验证 · 证据 · Verdict", chips: ["TEST", "EVIDENCE", "PASS"], prop: <ProbeBoard />, anim: "scan" },
  debug: { accent: "#ff8a93", icon: <Bug />, post: "DEBUG PORT", caption: "复现 · 日志 · 根因定位", chips: ["RTT", "UART", "TRACE"], prop: <ScopeBoard />, anim: "trace" },
  hardware: { accent: "#f6a85f", icon: <CircuitBoard />, post: "HW LAB", caption: "原理图 · 引脚 · 电源 · 器件", chips: ["SCHEMA", "POWER", "PINMAP"], prop: <CircuitBoard />, anim: "solder" },
  application: { accent: "#c59bff", icon: <Code />, post: "CTRL ROOM", caption: "控制律 · 状态机 · 通信协议", chips: ["PID", "FSM", "CAN"], prop: <PlotBoard />, anim: "plot" },
  release: { accent: "#52d3ea", icon: <Package />, post: "RELEASE BAY", caption: "构建矩阵 · 残余风险 · 发布", chips: ["TAG", "BOM", "REL"], prop: <ClawBoard />, anim: "pack" },
  docs: { accent: "#b7c7d9", icon: <BookOpen />, post: "DOCS DESK", caption: "设计文档 · 手册 · 交接", chips: ["ADR", "README", "WIKI"], prop: <DocsStack />, anim: "write" },
};

function ClipboardBoard() { return <span className="pixel-prop clipboard"><span /><span /><span /></span>; }
function ChipBoard() { return <span className="pixel-prop chip"><i /><i /><i /><i /><b /></span>; }
function ProbeBoard() { return <span className="pixel-prop probe"><span>✓</span><i /><i /></span>; }
function ScopeBoard() { return <span className="pixel-prop scope"><i /><i /><i /><i /><i /><i /><i /></span>; }
function PlotBoard() { return <span className="pixel-prop plot"><i /><i /><i /><i /><i /></span>; }
function ClawBoard() { return <span className="pixel-prop claw"><i /><i /><b /></span>; }
function DocsStack() { return <span className="pixel-prop docs"><i /><i /><i /></span>; }

function stationFor(role: RoleTemplate): StationStyle {
  return ROLE_STATIONS[role.id] || {
    accent: "#a8b9cc", icon: <Gear />, post: "LAB BENCH", caption: role.mission,
    chips: (role.capabilities || []).slice(0, 3).map((c) => c.split(".").pop()?.toUpperCase() || c),
    prop: <Gear />, anim: "idle",
  };
}

function stateOf(member?: TeamMember | null, manager = false): EmployeeState {
  if (!member || member.agentId.startsWith("builtin:")) return { key: "vacant", label: manager ? "等待总管应聘" : "等待应聘", color: "#8b9bb0", busy: false };
  if (member.status === "working") return { key: "working", label: "工位忙碌", color: "#f2c879", busy: true };
  if (member.status === "ready") return { key: "ready", label: "待命中", color: "#59e3ba", busy: false };
  return { key: member.status || "idle", label: member.status === "idle" ? "待命" : "远程", color: "#7aa7ff", busy: member.status === "working" };
}

function roleTask(roleId: string, member: TeamMember | undefined, tasks: Task[], sessions: Session[]): { title: string; status: string } | null {
  if (!member || member.agentId.startsWith("builtin:")) return null;
  const mine = sessions.filter((s) => s.memberId === member.id || s.agentId === member.agentId || s.roleId === roleId);
  const live = mine.find((s) => s.status === "running") || mine.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (live?.taskId) {
    const t = tasks.find((x) => x.id === live.taskId);
    if (t) return { title: t.title, status: live.status === "running" ? "正在处理" : t.status };
  }
  const t = tasks.find((x) => x.roleId === roleId && x.status !== "completed");
  return t ? { title: t.title, status: t.status } : null;
}

export default function OfficeView({ project, team, tasks, sessions, onInvite, onOpenTeam, onOpenWorkbench, onOpenMemory, onOpenTask }: OfficeProps) {
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const [clock, setClock] = useState(() => new Date());
  const viewRef = useRef<HTMLElement | null>(null);
  useEffect(() => { const raf = window.requestAnimationFrame(() => viewRef.current?.scrollTo({ top: 0 })); return () => window.cancelAnimationFrame(raf); }, []);
  useEffect(() => { const timer = window.setInterval(() => setClock(new Date()), 30000); return () => window.clearInterval(timer); }, []);
  const realMembers = team.members.filter((m) => !m.agentId.startsWith("builtin:"));
  const bench = realMembers.filter((m) => m.connectionMode === "remote-copy" && !m.roleId);
  const occupant = (roleId: string) => team.members.find((m) => m.roleId === roleId);
  const manager = team.members.find((m) => m.id === team.managerMemberId) || occupant("chief_of_staff");
  const onDuty = team.roles.filter((r) => { const m = occupant(r.id); return m && !m.agentId.startsWith("builtin:"); }).length;
  const working = realMembers.filter((m) => m.status === "working").length;
  const liveTasks = tasks.filter((t) => ["open", "in_progress", "running", "assigned"].includes(t.status));
  const projectLine = project.highlights?.find((h) => h.startsWith("芯片/生态")) || project.highlights?.find((h) => h.startsWith("README 首行")) || project.kind;
  const motionOn = !paused && !reduced;
  const intro = { initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, transition: motionOn ? { duration: 0.28, ease: [0.2, 0.8, 0.2, 1] as const } : { duration: 0 } };

  return <main ref={viewRef} className={`office-view ${paused ? "office-paused" : ""}`} aria-label="KittyBro 像素公司大厅">
    <header className="office-hero">
      <div className="office-brand">
        <div className="pixel-logo" aria-hidden="true"><RobotFaceHappy /><i className="logo-led" /></div>
        <div>
          <div className="pixel-kicker">KITTYBRO EMBEDDED SYSTEMS · 像素风嵌入式公司</div>
          <h1>把工程师放进<span>同一间</span>实验室。</h1>
          <p>每个工位都有它的岗位装备，每一位员工都在这里打卡、钻研、交付。</p>
        </div>
      </div>
      <div className="office-hero-actions">
        <button type="button" className="pixel-btn ghost" onClick={() => setPaused((v) => !v)} title="暂停或恢复工位装饰动画；不影响实际任务">{paused ? <PlayGlyph /> : <PauseGlyph />}{paused ? "恢复动画" : "暂停动画"}</button>
        <button type="button" className="pixel-btn recruit" onClick={onInvite}><Plus />招聘 Agent</button>
        <button type="button" className="pixel-btn" onClick={onOpenTeam}><Search />人才市场 / 应聘</button>
      </div>
    </header>

    <section className="office-stats" aria-label="公司实时状态">
      <motion.div layout className="stat-tile mint" {...intro}><span className="stat-icon"><BatteryFull /></span><div><small>ON DUTY · 在岗员工</small><b>{onDuty}<em> / {team.roles.length} 工位</em></b></div></motion.div>
      <motion.div layout className="stat-tile amber" {...intro}><span className="stat-icon"><Zap /></span><div><small>WORKING · 工位忙碌</small><b>{working}<em> 位</em></b></div></motion.div>
      <motion.div layout className="stat-tile blue" {...intro}><span className="stat-icon"><Briefcase /></span><div><small>TALENT POOL · 待命人才</small><b>{bench.length}<em> 位</em></b></div></motion.div>
      <motion.div layout className="stat-tile violet" {...intro}><span className="stat-icon"><Terminal /></span><div><small>LIVE TASKS · 进行中的任务</small><b>{liveTasks.length}<em> 个</em></b></div></motion.div>
      <motion.div layout className="stat-tile clock" {...intro}><span className="stat-icon"><Clock /></span><div><small>LAB TIME · 实验室时间</small><b>{clock.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" })}</b></div></motion.div>
    </section>

    <section className="office-project-strip" aria-label="当前工程">
      <div className="project-chip"><span className="project-chip-icon"><CircuitBoard /></span><div><small>ACTIVE PROJECT · 当前项目</small><b>{project.name}</b></div></div>
      <span className="pixel-sep" />
      <div className="project-signal"><Signal />{project.kind}</div>
      <div className="project-signal"><Cpu />{projectLine}</div>
      <div className="project-signal"><Analytics />{project.capabilities.length} 项工程能力</div>
      <button type="button" className="pixel-link" onClick={onOpenWorkbench}>进入工位终端 →</button>
      <button type="button" className="pixel-link" onClick={onOpenMemory}>打开工程吧 →</button>
    </section>

    <div className="office-layout">
      <div className="office-main">
        <section className="office-floor" aria-label="岗位工位">
          <div className="floor-head">
            <div><div className="pixel-kicker">FLOOR 01 · EMBEDDED LAB</div><h2>岗位工位图 <span>{team.roles.length} 个工位 · {onDuty} 位就坐</span></h2></div>
            <div className="floor-legend"><span className="led-dot working" />忙碌 <span className="led-dot ready" />待命 <span className="led-dot vacant" />等待应聘</div>
          </div>
          <div className="floor-grid">
            {team.roles.map((role, index) => {
              const cfg = stationFor(role);
              const occ = occupant(role.id);
              const state = stateOf(occ, role.id === "chief_of_staff");
              const work = roleTask(role.id, occ, tasks, sessions);
              const isManager = role.id === "chief_of_staff";
              return <motion.article layout key={role.id} className={`workstation ws-${state.key} ws-anim-${cfg.anim} ${isManager ? "is-manager" : ""}`} style={{ "--ws-accent": cfg.accent } as React.CSSProperties} {...intro}>
                <div className="ws-head"><span className="ws-id">ST-{String(index + 1).padStart(2, "0")}</span><i className="pixel-led" style={{ background: state.color }} /><b>{role.shortTitle}</b>{isManager && <span className="ws-manager-tag">总管</span>}<span className="ws-state">{state.label}</span></div>
                <div className="ws-stage">
                  <div className="ws-scene" aria-hidden="true">
                    <div className="ws-wall-panel">{cfg.post}<span>{state.key === "vacant" ? "VACANT" : state.key === "working" ? "BUSY" : "ONLINE"}</span></div>
                    <div className="ws-screen"><div className="ws-screen-icon">{cfg.icon}</div><div className="ws-screen-lines"><i /><i /><i /></div></div>
                    <div className="ws-prop">{cfg.prop}</div>
                    <div className={`ws-bot ${state.busy ? "typing" : state.key === "ready" ? "idle" : "vacant"}`}>{occ && !occ.agentId.startsWith("builtin:") ? <Robot /> : <span>?</span>}</div>
                    <div className="ws-desk"><span className="ws-desk-light" /><span className="ws-desk-mug"><Coffee /></span></div>
                    <div className="ws-floor-pixels" />
                  </div>
                  <div className="ws-info">
                    <h3>{occ && !occ.agentId.startsWith("builtin:") ? occ.displayName : (isManager ? "总管席位空缺" : "虚位以待")}</h3>
                    <p>{cfg.caption}</p>
                    <div className="ws-chips">{cfg.chips.map((c) => <span key={c}>{c}</span>)}</div>
                    {work ? <button type="button" className="ws-work" onClick={() => { const t = tasks.find((x) => x.title === work.title); if (t) onOpenTask(t); }} title="打开对应任务"><MagicEdit />{work.status === "正在处理" ? "正在处理：" : "待办："}{work.title}</button> : <div className="ws-idle-line">{occ && !occ.agentId.startsWith("builtin:") ? `${occ.tool} · 随时待命` : "去人才市场让 Agent 应聘此岗位"}</div>}
                  </div>
                </div>
                <div className="ws-foot"><span className="ws-env">{occ?.tool || "EMPTY SLOT"}</span><span>{occ && !occ.agentId.startsWith("builtin:") ? "已到岗" : "招聘中"}</span><button type="button" className="pixel-link" onClick={onOpenTeam}>{occ && !occ.agentId.startsWith("builtin:") ? "查看 / 应聘" : "去应聘 →"}</button></div>
              </motion.article>;
            })}
          </div>
        </section>
      </div>

      <aside className="office-side">
        <section className="office-panel pulse-panel">
          <div className="panel-title"><RobotFaceHappy /><div><div className="pixel-kicker">EMPLOYEE PULSE</div><h3>员工实时状态</h3></div><span className="live-tag"><i />LIVE</span></div>
          <div className="office-roster">
            {realMembers.length === 0 && <div className="office-empty"><span>No employees yet</span>点击“招聘 Agent”，让第一位员工到岗。</div>}
            {realMembers.map((m) => {
              const state = stateOf(m);
              const role = m.roleId ? team.roles.find((r) => r.id === m.roleId) : null;
              return <motion.div layout key={m.id} className={`roster-row ${state.key}`} {...intro}>
                <span className="roster-avatar"><Robot />{state.busy && <i className="typing-dots">···</i>}</span>
                <div className="roster-copy"><b>{m.displayName}</b><small>{role ? role.shortTitle : "人才库 · 等待应聘"} · {m.tool}</small></div>
                <span className="roster-state" style={{ color: state.color }}><i style={{ background: state.color }} />{state.label}</span>
              </motion.div>;
            })}
          </div>
          <div className="office-panel-foot"><span><Check /> 状态来自真实团队成员/任务会话</span></div>
        </section>

        <section className="office-panel">
          <div className="panel-title"><Trophy /><div><div className="pixel-kicker">TALENT POOL</div><h3>待命人才库</h3></div><span className="count-badge">{bench.length}</span></div>
          {bench.length === 0 ? <div className="office-empty small"><span>暂无待命员工</span>招聘 WorkBuddy、ZCode、DSH 等 Agent 来应聘。</div> : <div className="bench-list">{bench.map((m) => <div className="bench-row" key={m.id}><Robot /><div><b>{m.displayName}</b><small>{m.tool} · {stateOf(m).label}</small></div><span className="bench-status">可应聘</span></div>)}</div>}
          <div className="office-panel-actions"><button type="button" className="pixel-btn small" onClick={onInvite}><Plus />招聘 Agent</button><button type="button" className="pixel-btn small ghost" onClick={onOpenTeam}>人才市场 →</button></div>
        </section>

        <section className="office-panel project-panel">
          <div className="panel-title"><FileText /><div><div className="pixel-kicker">PROJECT BRIEF</div><h3>工程速报</h3></div></div>
          <div className="brief-rows">{(project.highlights || []).slice(0, 5).map((h, i) => <div key={i} className="brief-row"><span>{String(i + 1).padStart(2, "0")}</span><p>{h}</p></div>)}</div>
          {(!project.highlights || project.highlights.length === 0) && <div className="office-empty small"><span>还没有项目摘要</span>打开真实源码工程，工程卡会按文件和配置自动生成。</div>}
        </section>

        <section className="office-panel mission-panel">
          <div className="panel-title"><Sparkles /><div><div className="pixel-kicker">COMPANY VALUES</div><h3>我们的工作方式</h3></div></div>
          <div className="mission-grid"><div><span><Search />先看证据</span><small>工程卡来自真实文件</small></div><div><span><Shield />独立验证</span><small>先验证，再交付</small></div><div><span><Brush />像素风格</span><small>一眼看懂每个岗位</small></div><div><span><Server />本地优先</span><small>数据留在本机</small></div></div>
        </section>
      </aside>
    </div>
  </main>;
}

function PlayGlyph() { return <PlayIcon />; }
function PauseGlyph() { return <PauseIcon />; }
function PlayIcon() { return <span className="pixel-glyph" aria-hidden="true">▶</span>; }
function PauseIcon() { return <span className="pixel-glyph" aria-hidden="true">Ⅱ</span>; }
