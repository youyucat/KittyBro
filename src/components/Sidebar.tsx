import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { EmbedCtx, MainView, SessionSummary } from '../lib/types';
import { fmtRelative } from '../lib/toolMeta';
import {
  IconPlus, IconChip, IconFolder, IconTrash, IconPlugin, IconSearch, IconUsb, IconHammer, IconBook, IconGit,
  IconRefresh, IconCompile, IconFlash, IconBuildFlash, IconPanel, IconScope, IconActivity, IconGear,
} from './Icons';

interface WorkspaceGroup {
  dir: string;
  name: string;
  kindLabel: string;
  mcu: string;
  sessions: SessionSummary[];
}

function baseName(dir: string): string {
  const parts = String(dir || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '未命名工程';
}

const NAV: { key: MainView; label: string; desc: string; icon: React.ReactNode; hint: string }[] = [
  { key: 'device', label: '串口', desc: '串口观测、HEX 收发与日志', icon: <IconUsb size={15} />, hint: 'Ctrl 3' },
  { key: 'build', label: '构建', desc: '自选编译 / 烧录工具并编译烧录', icon: <IconHammer size={15} />, hint: 'Ctrl 4' },
  { key: 'scope', label: '调试', desc: '示波器 / 内存 / RTT 在线调试', icon: <IconScope size={15} />, hint: 'Ctrl 5' },
];

function isNavActive(navKey: MainView, view: MainView): boolean {
  if (navKey === view) return true;
  // 示波器 / 内存 / RTT 合并为「调试」一个入口
  if (navKey === 'scope' && (view === 'memory' || view === 'rtt' || view === 'scripts')) return true;
  return false;
}

/* 轻量线性图标（菜单 / 项目行专用，避免改动全局 Icons） */
function Mi({ name, size = 13 }: { name: string; size?: number }) {
  const p: Record<string, React.ReactNode> = {
    edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></>,
    pin: <><path d="M12 17v5" /><path d="M9 11V4h6v7l2 3H7l2-3Z" /></>,
    share: <><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" /><path d="M12 15V3" /><path d="m8 7 4-4 4 4" /></>,
    copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>,
    folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></>,
    list: <><path d="M8 6h13M8 12h13M8 18h13" /><path d="M3 6h.01M3 12h.01M3 18h.01" /></>,
    cloud: <><path d="M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19 10a4 4 0 0 1 0 8H7Z" /></>,
    archive: <><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" /><path d="M10 12h4" /></>,
    trash: <><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6" /><path d="M10 11v6M14 11v6" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    dots: <><circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" /></>,
    chatPlus: <><path d="M20 12a7.5 7.5 0 0 1-7.5 7.5H8l-4 2 1.2-4.2A7.5 7.5 0 1 1 20 12Z" /><path d="M12 8.5v7M8.5 12h7" /></>,
    chevron: <><path d="m6 9 6 6 6-6" /></>,
    refresh: <><path d="M20 11a8 8 0 1 0-2.3 6.3" /><path d="M20 4v7h-7" /></>,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {p[name] || p.dots}
    </svg>
  );
}

interface MenuState {
  x: number;
  y: number;
  dir: string;
  session?: SessionSummary;
  isProject?: boolean;
}

export default function Sidebar({ ctx }: { ctx: EmbedCtx }) {
  const { view, setView, project, recent, sessions, activeId, agentCfg, serialStatus, running } = ctx;
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [showArchived, setShowArchived] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [renamingId, setRenamingId] = useState('');
  const [renameText, setRenameText] = useState('');
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('ea.sidebar.width'));
      return Number.isFinite(v) && v >= 236 && v <= 380 ? v : 276;
    } catch (_e) { return 276; }
  });
  const widthRef = useRef(width);
  useEffect(() => { widthRef.current = width; }, [width]);
  const [confirmState, setConfirmState] = useState<{ title: string; desc: string; label: string; onConfirm: () => void } | null>(null);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('ea.sidebar.collapsed') === '1'; } catch (_e) { return false; }
  });
  // 全局 Ctrl+B 切换侧栏折叠
  useEffect(() => {
    const h = () => setCollapsed((v) => !v);
    window.addEventListener('ea:toggle-sidebar', h);
    return () => window.removeEventListener('ea:toggle-sidebar', h);
  }, []);
  // 导航项的快捷键提示（Ctrl+1..9 与 App 映射保持一致）
  useEffect(() => {
    if (!confirmState) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setConfirmState(null); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmState]);
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: MouseEvent) => {
      const w = Math.max(236, Math.min(380, Math.round(startW + (ev.clientX - startX))));
      setWidth(w);
      widthRef.current = w;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try { localStorage.setItem('ea.sidebar.width', String(widthRef.current)); } catch (_e) { /* ignore */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  useEffect(() => {
    try { localStorage.setItem('ea.sidebar.collapsed', collapsed ? '1' : '0'); } catch (_e) { /* ignore */ }
  }, [collapsed]);
  useEffect(() => {
    if (renamingId) { setTimeout(() => { renameInputRef.current && renameInputRef.current.focus(); renameInputRef.current && renameInputRef.current.select(); }, 20); }
  }, [renamingId]);
  // 菜单渲染后按实际尺寸夹紧到窗口内，避免底部被裁剪
  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let left = menu.x;
    let top = menu.y;
    if (left + r.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - r.width - 8);
    if (top + r.height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - r.height - 8);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }, [menu]);

  // 点击其他地方关闭菜单
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('resize', close); };
  }, [menu]);

  const visibleSessions = useMemo(() => (showArchived ? sessions : sessions.filter((s) => !s.archived)), [sessions, showArchived]);
  const archivedCount = useMemo(() => sessions.filter((s) => s.archived).length, [sessions]);

  const groups = useMemo<WorkspaceGroup[]>(() => {
    const map = new Map<string, WorkspaceGroup>();
    const ensure = (dir: string, name?: string, kindLabel?: string, mcu?: string) => {
      if (!dir) {
        if (!map.has('')) map.set('', { dir: '', name: '未归类会话', kindLabel: '', mcu: '', sessions: [] });
        return map.get('')!;
      }
      if (!map.has(dir)) {
        map.set(dir, { dir, name: name || baseName(dir), kindLabel: kindLabel || '', mcu: mcu || '', sessions: [] });
      } else {
        const g = map.get(dir)!;
        if (name) g.name = name;
        if (kindLabel) g.kindLabel = kindLabel;
        if (mcu) g.mcu = mcu;
      }
      return map.get(dir)!;
    };
    for (const r of recent || []) ensure(r.dir, r.name, r.kindLabel, r.mcu);
    if (project) ensure(project.dir, project.name, project.kindLabel, project.mcu);
    const targetDir = (s: SessionSummary) => s.projectDir || (project ? project.dir : '');
    for (const s of visibleSessions) ensure(targetDir(s));
    for (const s of visibleSessions) {
      const g = map.get(targetDir(s));
      if (g) g.sessions.push(s);
    }
    const list = Array.from(map.values()).map((g) => ({
      ...g,
      sessions: [...g.sessions].sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || (b.updatedAt - a.updatedAt)),
    }));
    const visible = list.filter((g) => (g.dir === '' ? g.sessions.length > 0 : true));
    visible.sort((a, b) => {
      const cd = project && project.dir;
      if (a.dir === cd) return -1;
      if (b.dir === cd) return 1;
      const ta = a.sessions[0] ? a.sessions[0].updatedAt : 0;
      const tb = b.sessions[0] ? b.sessions[0].updatedAt : 0;
      return tb - ta;
    });
    return visible;
  }, [recent, project, visibleSessions]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return groups;
    return groups
      .map((g) => ({
        ...g,
        sessions: g.sessions.filter((s) => s.title.toLowerCase().includes(q) || g.name.toLowerCase().includes(q)),
      }))
      .filter((g) => g.sessions.length > 0 || g.name.toLowerCase().includes(q));
  }, [groups, q]);

  const openWorkspace = (dir: string) => {
    if (!dir) return;
    if (project && project.dir === dir) { setView('agent'); return; }
    if (running) { ctx.toast('Agent 运行中，请先停止或等待完成再切换工程'); return; }
    void ctx.openRecent(dir);
  };
  const modelReady = !!(agentCfg && agentCfg.ready);
  const modelLabel = modelReady
    ? (((agentCfg!.models || []).find((m) => m.active) || {}).label || agentCfg!.model || '模型已配置')
    : '模型未配置';
  const totalSessions = sessions.length;

  /* ------------------------------ 项目 / 会话动作 ------------------------------ */
  const openMenuAt = (x: number, y: number, payload: Omit<MenuState, 'x' | 'y'>) => {
    // 先按粗略边界放置，真实尺寸由 useLayoutEffect 测量后再夹紧到视口内
    const nx = Math.max(8, Math.min(x, Math.max(8, window.innerWidth - 224)));
    const ny = Math.max(8, Math.min(y, Math.max(8, window.innerHeight - 60)));
    setMenu({ ...payload, x: nx, y: ny });
  };
  const openMenuFromBtn = (e: React.MouseEvent, payload: Omit<MenuState, 'x' | 'y'>) => {
    e.stopPropagation(); e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenuAt(r.left - 150, r.bottom + 4, payload);
  };
  const openSessionMenuAt = (e: React.MouseEvent, s: SessionSummary, dir: string) => {
    e.preventDefault(); e.stopPropagation();
    if (e.type === 'contextmenu') openMenuAt(e.clientX, e.clientY, { dir: dir || s.projectDir || '', session: s });
    else openMenuFromBtn(e, { dir: dir || s.projectDir || '', session: s });
  };
  const startRename = (s: SessionSummary) => {
    setMenu(null);
    setRenamingId(s.id);
    setRenameText(s.title || '');
  };
  const commitRename = async (s: SessionSummary) => {
    const text = renameText.trim();
    setRenamingId('');
    if (!text || text === s.title) return;
    await ctx.renameSession(s.id, text);
  };
  const newSessionInDir = async (dir: string) => {
    setMenu(null);
    if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; }
    if (dir && (!project || project.dir !== dir)) {
      await ctx.openRecent(dir);
    }
    await ctx.newSession(dir || undefined);
  };
  const openFiles = async (dir: string) => {
    setMenu(null);
    if (!dir) { setView('project'); return; }
    if (project && project.dir === dir) { setView('project'); return; }
    await ctx.openRecent(dir);
    setView('project');
  };
  const openExplorer = (dir: string) => {
    setMenu(null);
    if (!dir) { ctx.toast('没有关联工程目录'); return; }
    void window.api.revealPath(dir);
  };
  const copyShare = async (s: SessionSummary) => {
    setMenu(null);
    const text = `【KittyBro 会话】${s.title}\n工程：${s.projectDir || '未关联'}\n消息 ${s.messageCount} 条 · 工具调用 ${s.toolCount} 次\n更新时间：${new Date(s.updatedAt).toLocaleString()}`;
    try { await navigator.clipboard.writeText(text); ctx.toast('已复制会话摘要'); }
    catch (_e) { ctx.toast('复制失败'); }
  };
  const togglePinned = (s: SessionSummary) => { setMenu(null); void ctx.setSessionFlags(s.id, { pinned: !s.pinned }); };
  const toggleArchived = (s: SessionSummary) => { setMenu(null); void ctx.setSessionFlags(s.id, { archived: !s.archived }); };
  const duplicate = (s: SessionSummary) => { setMenu(null); void ctx.duplicateSession(s.id); };
  const removeSession = (s: SessionSummary) => {
    setMenu(null);
    setConfirmState({
      title: '删除会话',
      desc: `确定删除「${s.title}」吗？消息与工具记录将无法恢复。`,
      label: '删除',
      onConfirm: () => { setConfirmState(null); void ctx.deleteSession(s.id); },
    });
  };

  /* ------------------------------ 折叠态：图标导航栏 ------------------------------ */
  if (collapsed) {
    return (
      <aside className="relative z-10 w-[64px] shrink-0 h-full sidebar-glass flex flex-col items-center pt-9 pb-3 px-2">
        <button
          onClick={() => setCollapsed(false)}
          title="展开侧栏"
          className="no-drag absolute left-1.5 top-1.5 z-30 w-8 h-8 rounded-[9px] flex items-center justify-center text-subink hover:text-ink hover:bg-black/[0.06] transition-colors"
        >
          <IconPanel size={15} />
        </button>
        <div className="mt-2 w-9 h-9 shrink-0" title="KittyBro">
          <img src="./icon-transparent.png" alt="KittyBro" className="w-full h-full object-contain drop-shadow-[0_1px_2px_rgba(0,0,0,0.12)]" draggable={false} />
        </div>
        <button
          onClick={() => void ctx.newSession()}
          disabled={running}
          title="新建任务"
          className="no-drag mt-2 w-10 h-10 rounded-[12px] bg-white border border-black/[0.06] text-accent flex items-center justify-center hover:border-accent/30 shadow-pill transition-colors disabled:opacity-40"
        >
          <IconPlus size={16} />
        </button>
        <div className="my-3 w-7 h-px bg-black/[0.07]" />
        <nav className="flex flex-col items-center gap-1">
          {NAV.map((n) => {
            const active = isNavActive(n.key, view);
            return (
              <button
                key={n.key}
                onClick={() => setView(n.key)}
                title={`${n.label} · ${n.desc}（${n.hint}）`}
                className={`no-drag relative w-10 h-10 rounded-[12px] flex items-center justify-center transition-all ${
                  active ? 'bg-white text-accent shadow-pill border border-black/[0.04]' : 'text-subink hover:bg-black/[0.045] hover:text-ink'
                }`}
              >
                {n.icon}
                {active && <span className="absolute -left-2 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-accent" />}
              </button>
            );
          })}
        </nav>
        <div className="flex-1" />
        {project && (
          <button
            onClick={() => setView('project')}
            title={`${project.name} · ${project.kindLabel}`}
            className="no-drag w-10 h-10 rounded-[12px] flex items-center justify-center bg-white border border-black/[0.06] text-ink/80 hover:border-accent/30 hover:text-accent transition-colors shadow-pill text-[11px] font-semibold"
          >
            {(project.name || '?').slice(0, 1).toUpperCase()}
          </button>
        )}
      </aside>
    );
  }

  /* ------------------------------ 展开态：完整侧栏 ------------------------------ */
  return (
    <aside style={{ width }} className="relative z-10 shrink-0 h-full sidebar-glass flex flex-col pt-9 pb-3 px-3">
      {/* 拖拽调整宽度 */}
      <div
        onMouseDown={startResize}
        onDoubleClick={() => { setWidth(276); try { localStorage.setItem('ea.sidebar.width', '276'); } catch (_e) { /* ignore */ } }}
        title="拖动调整侧栏宽度（双击复位）"
        className="no-drag absolute right-0 top-0 bottom-0 w-[6px] translate-x-[1px] cursor-col-resize z-30 group"
      >
        <div className="absolute right-[2px] top-1/2 -translate-y-1/2 w-[2px] h-12 rounded-full bg-black/15 opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity" />
      </div>
      {/* 折叠按钮固定到软件窗口最左上角 */}
      <button
        onClick={() => setCollapsed(true)}
        title="折叠侧栏"
        className="no-drag absolute left-1.5 top-1.5 z-30 w-7 h-7 rounded-lg flex items-center justify-center text-subink/60 hover:text-ink hover:bg-black/[0.06] transition-colors"
      >
        <IconPanel size={14} />
      </button>
      {/* Logo / 品牌 */}
      <div className="px-1.5 pb-3.5 flex items-center gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 shrink-0">
            <img src="./icon-transparent.png" alt="KittyBro" className="w-full h-full object-contain drop-shadow-[0_1px_2px_rgba(0,0,0,0.12)]" draggable={false} />
          </div>
          <div className="leading-tight min-w-0">
            <div className="text-[15px] font-semibold tracking-[-0.02em] flex items-center gap-1.5">
              KittyBro
              <span className="text-[8px] font-semibold px-1.5 py-[1.5px] rounded-full bg-accent/10 text-accent leading-none">BETA</span>
            </div>
            <div className="text-[8.5px] tracking-[0.13em] text-subink/75 font-semibold mt-0.5 truncate">EMBEDDED WORKBENCH</div>
          </div>
        </div>
      </div>

      {/* 新建会话 */}
      <button
        onClick={() => void ctx.newSession()}
        disabled={running}
        className="no-drag group w-full flex items-center gap-2.5 rounded-[12px] bg-white border border-black/[0.06] px-2.5 py-2 text-left text-[12.5px] font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_14px_rgba(0,0,0,0.045)] hover:border-accent/30 hover:bg-white transition-all active:scale-[0.99] disabled:opacity-40 disabled:pointer-events-none"
      >
        <span className="w-6 h-6 rounded-[7px] bg-accent/10 text-accent flex items-center justify-center shrink-0 transition-colors group-hover:bg-accent group-hover:text-white"><IconPlus size={13} /></span>
        <span className="flex-1 truncate">新建任务</span>
      </button>

      {/* 导航 */}
      <div className="mt-4">
        <div className="px-2 mb-1.5 flex items-center justify-between">
          <span className="text-[10px] font-semibold tracking-[0.1em] text-subink/55 uppercase">工作台</span>
        </div>
        <nav className="flex flex-col gap-0.5">
          {NAV.map((n) => {
            const active = isNavActive(n.key, view);
            return (
              <button
                key={n.key}
                onClick={() => setView(n.key)}
                title={`${n.label} · ${n.desc}`}
                className={`no-drag group relative flex items-center gap-2.5 px-2.5 py-[7px] rounded-[10px] text-left transition-all ${
                  active
                    ? 'bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_14px_rgba(0,0,0,0.045)]'
                    : 'text-subink hover:bg-black/[0.04] hover:text-ink'
                }`}
              >
                {active && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-r-full bg-accent" />}
                <span className={`w-6 h-6 rounded-[7px] flex items-center justify-center shrink-0 transition-colors ${
                  active ? 'bg-accent/10 text-accent' : 'text-subink/75 group-hover:text-ink/80'
                }`}>{n.icon}</span>
                <span className="text-[12.5px] font-medium flex-1 truncate">{n.label}</span>
                {active && <span className="w-1.5 h-1.5 rounded-full bg-accent/70 shrink-0" />}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 工作区 */}
      <div className="mt-4 flex-1 min-h-0 flex flex-col">
        <div className="px-2 mb-1 flex items-center justify-between">
          <span className="text-[10px] font-semibold tracking-[0.1em] text-subink/55 uppercase">工作区 · {totalSessions}</span>
          <div className="flex items-center gap-0.5">
            <button className="no-drag w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-ink hover:bg-black/[0.05] transition-colors"
              title="搜索会话与工程" onClick={() => { setSearchOpen((v) => !v); if (searchOpen) setQuery(''); }}>
              <IconSearch size={13} />
            </button>
            <button className="no-drag w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-ink hover:bg-black/[0.05] transition-colors"
              title="刷新工程列表" onClick={() => ctx.refreshProject()}>
              <IconRefresh size={13} />
            </button>
            <button className="no-drag w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-ink hover:bg-black/[0.05] transition-colors"
              title="导入工程…" onClick={() => void ctx.openProject()}>
              <IconFolder size={13} />
            </button>
            <button className="no-drag w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-ink hover:bg-black/[0.05] transition-colors"
              title="克隆 Git 仓库…" onClick={() => ctx.openCloneDialog()}>
              <IconGit size={13} />
            </button>
          </div>
        </div>
        {searchOpen && (
          <div className="px-1 mb-1.5">
            <input
              autoFocus
              className="field !py-1 !px-2 !text-[11px]"
              placeholder="搜索工程或会话…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto scroll-area pr-0.5 pb-2">
          {filtered.length === 0 ? (
            <div className="mx-1 rounded-[10px] border border-dashed border-black/[0.1] px-2.5 py-3 text-[11px] text-subink/65 leading-relaxed">
              {q ? '没有匹配的会话或工程' : '还没有工程。点击上方文件夹图标导入嵌入式工程，或直接新建会话。'}
            </div>
          ) : filtered.map((g) => {
            const isCurrent = !!g.dir && !!project && g.dir === project.dir;
            const key = g.dir || '__none__';
            const groupCollapsed = !!collapsedGroups[key];
            const isExpanded = !!expanded[key];
            const limit = q ? 20 : 4;
            const shown = isExpanded ? g.sessions : g.sessions.slice(0, limit);
            const rest = g.sessions.length - shown.length;
            const latest = g.sessions[0];
            return (
              <div key={key} className="mb-2.5">
                {/* 工程行：名称 + 新建会话 / 更多 / 折叠 */}
                <div
                  onContextMenu={(e) => {
                    e.preventDefault(); e.stopPropagation();
                    if (latest) openMenuAt(e.clientX, e.clientY, { dir: g.dir || '', session: latest, isProject: true });
                    else openMenuAt(e.clientX, e.clientY, { dir: g.dir || '', isProject: true });
                  }}
                  className={`group relative flex items-center gap-0.5 rounded-[10px] pr-1 transition-colors ${isCurrent ? 'bg-white/75 border border-black/[0.045]' : 'hover:bg-black/[0.035] border border-transparent'}`}>
                  {/* 折叠会话按钮：放在最左侧，默认宽度为 0 隐藏；悬停工程行时展开并把文字向右推 */}
                  {g.dir && (
                    <button
                      title={groupCollapsed ? '展开会话' : '折叠会话'}
                      onClick={(e) => { e.stopPropagation(); setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] })); }}
                      className="no-drag ml-0 w-0 h-[18px] rounded-[5px] flex items-center justify-center overflow-hidden shrink-0 text-subink/60 hover:text-ink hover:bg-black/[0.06] opacity-0 pointer-events-none group-hover:ml-1 group-hover:w-[18px] group-hover:opacity-100 group-hover:pointer-events-auto transition-all duration-200 ease-out"
                    >
                      <span className={`transition-transform ${groupCollapsed ? '-rotate-90' : ''}`}><Mi name="chevron" size={11} /></span>
                    </button>
                  )}
                  <button
                    onClick={() => openWorkspace(g.dir)}
                    disabled={!g.dir}
                    title={g.dir || '历史会话'}
                    className={`no-drag flex-1 min-w-0 flex items-center gap-2 pl-2 pr-1 py-[6px] text-left transition-colors disabled:pointer-events-none ${
                      isCurrent ? 'text-ink' : 'text-subink hover:text-ink'
                    }`}
                  >
                    <span className={`w-6 h-6 rounded-[7px] flex items-center justify-center shrink-0 ${isCurrent ? 'bg-accent/10 text-accent' : 'bg-black/[0.035] text-subink/70'}`}>
                      <IconFolder size={13} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[12px] truncate leading-tight ${isCurrent ? 'font-semibold' : 'font-medium'}`}>{g.name}</span>
                      {isCurrent && (
                        <span className="block text-[9px] text-subink/60 truncate mt-0.5">
                          {g.kindLabel}{g.mcu ? ` · ${g.mcu}` : ''}
                        </span>
                      )}
                    </span>
                  </button>
                  {/* 新建会话 / 更多操作：默认隐藏（宽度为 0），悬停工程行时展开 */}
                  <div className="max-w-0 opacity-0 overflow-hidden pointer-events-none group-hover:max-w-[56px] group-hover:opacity-100 group-hover:pointer-events-auto transition-all duration-200 ease-out shrink-0">
                    <div className="flex items-center gap-0.5">
                      {g.dir && (
                        <button title="新建会话" onClick={(e) => { e.stopPropagation(); void newSessionInDir(g.dir); }}
                          className="no-drag w-[21px] h-[21px] rounded-[6px] flex items-center justify-center text-subink/55 hover:text-accent hover:bg-accent/10 transition-colors">
                          <Mi name="chatPlus" size={13} />
                        </button>
                      )}
                      <button
                        title="更多操作"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (latest) openMenuFromBtn(e, { dir: g.dir || '', session: latest, isProject: true });
                          else openMenuFromBtn(e, { dir: g.dir || '', isProject: true });
                        }}
                        className="no-drag w-[21px] h-[21px] rounded-[6px] flex items-center justify-center text-subink/55 hover:text-ink hover:bg-black/[0.06] transition-colors">
                        <Mi name="dots" size={13} />
                      </button>
                    </div>
                  </div>
                </div>

                {/* 会话列表 */}
                {!groupCollapsed && (
                  <div className="mt-0.5 ml-2 pl-2 border-l border-black/[0.055] flex flex-col gap-[1px]">
                    {shown.map((s) => {
                      const active = s.id === activeId && view === 'agent';
                      const isRenaming = renamingId === s.id;
                      return (
                        <div key={s.id}
                          onContextMenu={(e) => openSessionMenuAt(e, s, g.dir)}
                          className={`group relative flex items-center rounded-[9px] transition-colors ${
                            active ? 'bg-white shadow-[0_1px_2px_rgba(0,0,0,0.045),0_3px_10px_rgba(0,0,0,0.04)]'
                              : s.archived ? 'opacity-65 hover:opacity-100 hover:bg-black/[0.04]' : 'hover:bg-black/[0.04]'
                          }`}>
                          {active && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-3.5 rounded-full bg-accent" />}
                          {isRenaming ? (
                            <input
                              ref={renameInputRef}
                              value={renameText}
                              onChange={(e) => setRenameText(e.target.value)}
                              onBlur={() => void commitRename(s)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') { e.preventDefault(); void commitRename(s); }
                                if (e.key === 'Escape') { e.preventDefault(); setRenamingId(''); }
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="mx-1.5 my-1 flex-1 min-w-0 rounded-[7px] border border-accent/40 bg-white px-2 py-[4px] text-[11.5px] outline-none focus:ring-2 focus:ring-accent/10 select-text"
                            />
                          ) : (
                            <>
                              <button
                                onClick={() => { void ctx.selectSession(s.id); setView('agent'); }}
                                onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); startRename(s); }}
                                className="no-drag flex-1 min-w-0 text-left pl-3 pr-1 py-[6px]"
                                title={`${s.title}${s.archived ? '（已归档）' : ''} · 双击重命名`}
                              >
                                <span className="flex items-center gap-1.5">
                                  {s.pinned && <span className="text-accent shrink-0" title="已置顶"><Mi name="pin" size={10} /></span>}
                                  <span className={`text-[11.5px] truncate flex-1 ${active ? 'text-ink font-medium' : 'text-subink group-hover:text-ink'}`}>{s.title}</span>
                                  <span className="text-[9px] text-subink/50 mono-num shrink-0 group-hover:hidden">{fmtRelative(s.updatedAt)}</span>
                                </span>
                              </button>
                              <button
                                title="更多操作"
                                onClick={(e) => openSessionMenuAt(e, s, g.dir)}
                                className="no-drag w-5 h-5 mr-1 rounded-md hidden group-hover:flex items-center justify-center text-subink/60 hover:text-ink hover:bg-black/[0.06] transition-colors shrink-0"
                              >
                                <Mi name="dots" size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })}
                    {!q && g.sessions.length > limit && (
                      <button
                        onClick={() => setExpanded((prev) => ({ ...prev, [key]: !isExpanded }))}
                        className="no-drag text-left pl-3 pr-2 py-[5px] rounded-[8px] text-[10.5px] text-subink/65 hover:text-ink hover:bg-black/[0.035] transition-colors inline-flex items-center gap-1"
                      >
                        <span className={`transition-transform ${isExpanded ? 'rotate-180' : ''}`}><Mi name="chevron" size={10} /></span>
                        {isExpanded ? '收起会话' : `展开其余 ${rest} 个会话`}
                      </button>
                    )}
                    {g.sessions.length === 0 && (
                      <div className="pl-3 pr-2 py-[4px] text-[10px] text-subink/45">暂无会话</div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {archivedCount > 0 && (
            <button
              onClick={() => setShowArchived((v) => !v)}
              className="no-drag mt-1 w-full flex items-center gap-1.5 px-2 py-1.5 rounded-[9px] text-[10.5px] text-subink/70 hover:text-ink hover:bg-black/[0.04] transition-colors"
              title={showArchived ? '隐藏已归档会话' : '显示已归档会话'}
            >
              <Mi name="archive" size={12} />
              {showArchived ? '隐藏' : '查看'}已归档会话（{archivedCount}）
            </button>
          )}
        </div>
      </div>

      {/* 底部：用户（左） + 设置齿轮（右），无分割线/版本栏 */}
      <div className="mt-1 px-1.5 pb-0.5">
        <div className="flex items-center gap-1">
          <button
            onClick={() => { if (ctx.account?.connected) ctx.openGithubDialog(); else ctx.openAccountDialog(); }}
            title={ctx.account?.connected ? `GitHub 中心：@${ctx.account.login}（仓库管理 / 账号配置）` : '登录 GitHub 账号'}
            className="no-drag flex-1 min-w-0 flex items-center gap-1.5 rounded-lg px-1.5 py-1.5 hover:bg-black/[0.045] text-[10.5px] text-ink/80 transition-colors"
          >
            {ctx.account?.connected && ctx.account.avatarUrl ? (
              <img src={ctx.account.avatarUrl} alt="" className="w-4 h-4 rounded-full object-cover border border-black/10 shrink-0" />
            ) : (
              <span className="w-4 h-4 rounded-full bg-black/[0.07] flex items-center justify-center shrink-0"><IconGit size={10} /></span>
            )}
            <span className="truncate">{ctx.account?.connected ? (ctx.account.name || ctx.account.login) : '登录 GitHub'}</span>
          </button>
          <button
            onClick={() => ctx.openSettingsDialog()}
            title="设置（常规 / 外观 / 模型 / Agent 能力 / 数据与统计）"
            className="no-drag w-7 h-7 rounded-lg hover:bg-black/[0.045] text-subink hover:text-ink flex items-center justify-center transition-colors shrink-0"
          ><IconGear size={14} /></button>
        </div>
      </div>

      {/* 右键/更多菜单（Portal，避免被侧栏滚动或 backdrop-filter 裁剪） */}
      {menu && createPortal(
        <div
          className="fixed inset-0 z-[90]"
          onMouseDown={(e) => { e.stopPropagation(); setMenu(null); }}
          onContextMenu={(e) => { e.preventDefault(); setMenu(null); }}
        >
          <div
            ref={menuRef}
            className="absolute w-[212px] max-h-[calc(100vh-16px)] overflow-y-auto scroll-area rounded-[13px] bg-white border border-black/[0.08] shadow-float p-1.5 event-enter"
            style={{ left: menu.x, top: menu.y }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {menu.session ? (
              <>
                <div className="px-2.5 pb-1.5 pt-1">
                  <div className="text-[10px] font-semibold tracking-[0.06em] text-subink/50 uppercase truncate">
                    {menu.isProject ? '会话操作' : '任务操作'}
                  </div>
                  <div className="text-[11px] text-subink truncate mt-0.5">{menu.session.title}</div>
                </div>
                <div className="divider-soft mb-1" />
                {menu.isProject && menu.dir && (
                  <MenuItem icon="chatPlus" label="在此工程新建会话" onClick={() => void newSessionInDir(menu.dir)} />
                )}
                <MenuItem icon="edit" label="重命名" onClick={() => startRename(menu.session!)} />
                <MenuItem icon="pin" label={menu.session.pinned ? '取消置顶' : '置顶任务'} onClick={() => togglePinned(menu.session!)} />
                <MenuItem icon="share" label="分享" onClick={() => void copyShare(menu.session!)} />
                <MenuItem icon="copy" label="复制会话" onClick={() => duplicate(menu.session!)} />
                <div className="divider-soft my-1" />
                <MenuItem icon="folder" label="在资源管理器打开" onClick={() => openExplorer(menu.dir)} />
                <MenuItem icon="list" label="文件管理" onClick={() => void openFiles(menu.dir)} />
                <MenuItem icon="cloud" label="转至云端执行" disabled onClick={() => { /* 本地版不支持 */ }} />
                <div className="divider-soft my-1" />
                <MenuItem icon="archive" label={menu.session.archived ? '取消归档' : '归档任务'} onClick={() => toggleArchived(menu.session!)} />
                <MenuItem icon="trash" label="删除任务" danger onClick={() => removeSession(menu.session!)} />
              </>
            ) : (
              <>
                <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-semibold tracking-[0.06em] text-subink/50 uppercase">工程操作</div>
                <div className="divider-soft mb-1" />
                {menu.dir && <MenuItem icon="chatPlus" label="新建会话" onClick={() => void newSessionInDir(menu.dir)} />}
                <MenuItem icon="folder" label="在资源管理器打开" onClick={() => openExplorer(menu.dir)} />
                <MenuItem icon="list" label="文件管理" onClick={() => void openFiles(menu.dir)} />
                <MenuItem icon="refresh" label="刷新工程" onClick={() => { setMenu(null); ctx.refreshProject(); }} />
                <MenuItem icon="copy" label="复制工程路径" onClick={async () => { setMenu(null); try { await navigator.clipboard.writeText(menu.dir); ctx.toast('已复制工程路径'); } catch (_e) { ctx.toast('复制失败'); } }} />
              </>
            )}
          </div>
        </div>,
        document.body,
      )}

      {/* 删除确认弹窗 */}
      {confirmState && createPortal(
        <div className="fixed inset-0 z-[100] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => setConfirmState(null)}>
          <div className="w-[370px] max-w-[90vw] rounded-[16px] bg-white border border-black/[0.08] shadow-float p-4 event-enter" onClick={(e) => e.stopPropagation()}>
            <div className="text-[13.5px] font-semibold">{confirmState.title}</div>
            <div className="mt-1.5 text-[11.5px] text-subink leading-relaxed">{confirmState.desc}</div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button autoFocus className="btn-soft !py-1.5 !px-3 !text-[11.5px]" onClick={() => setConfirmState(null)}>取消</button>
              <button className="btn-danger !py-1.5 !px-3 !text-[11.5px]" onClick={confirmState.onConfirm}>{confirmState.label}</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </aside>
  );
}

function MenuItem({ icon, label, onClick, danger, disabled }: {
  icon: string; label: string; onClick: () => void; danger?: boolean; disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-[9px] text-left transition-colors ${
        disabled ? 'text-subink/35 cursor-not-allowed'
          : danger ? 'text-[#ff3b30] hover:bg-[#ff3b30]/[0.07]'
            : 'text-ink/85 hover:bg-black/[0.045] hover:text-ink'
      }`}
    >
      <span className="w-4 h-4 flex items-center justify-center shrink-0"><Mi name={icon} size={14} /></span>
      <span className="text-[12px] font-medium truncate">{label}</span>
      {disabled && <span className="ml-auto text-[9px] px-1.5 py-[1px] rounded bg-black/[0.04] text-subink/60">本地版</span>}
    </button>
  );
}
