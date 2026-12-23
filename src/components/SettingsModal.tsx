import React, { useEffect, useMemo, useState } from 'react';
import type { EmbedCtx, PluginInfo, RecentProject, SkillInfo, WallpaperSettings } from '../lib/types';
import {
  IconBox, IconGear, IconSliders, IconSparkles, IconChip, IconFile, IconShield, IconMemory,
  IconGit, IconPlug, IconServer, IconBook, IconTerminal, IconDownload, IconActivity, IconFolder,
  IconRefresh, IconExternal, IconTrash, IconCheck,
} from './Icons';

type TabKey =
  | 'general' | 'appearance' | 'models' | 'shortcuts'
  | 'personal' | 'behavior' | 'memory' | 'subagents' | 'plugins' | 'mcp' | 'skills' | 'commands'
  | 'sync' | 'stats' | 'projects' | 'worktrees' | 'archive';

const NAV: { key: TabKey; label: string; icon: React.ReactNode; desc: string }[][] = [
  [
    { key: 'general', label: '常规', icon: <IconGear size={14} />, desc: '工程、配置路径与基础信息' },
    { key: 'appearance', label: '外观', icon: <IconSliders size={14} />, desc: '壁纸、透明玻璃与明暗自动适配' },
    { key: 'models', label: '模型设置', icon: <IconChip size={14} />, desc: '模型档案与当前激活模型' },
    { key: 'shortcuts', label: '键盘快捷键', icon: <IconFile size={14} />, desc: '全局快捷键一览' },
  ],
  [
    { key: 'personal', label: '个性化', icon: <IconSparkles size={14} />, desc: '助手身份与账号资料' },
    { key: 'behavior', label: '行为与能力', icon: <IconShield size={14} />, desc: '权限模式、温度与最大步数' },
    { key: 'memory', label: '记忆', icon: <IconMemory size={14} />, desc: '用户长期记忆与工程长期记忆' },
    { key: 'subagents', label: '子智能体', icon: <IconGit size={14} />, desc: '只读子代理角色与边界' },
    { key: 'plugins', label: '插件', icon: <IconPlug size={14} />, desc: '原生插件与 DSH 插件识别' },
    { key: 'mcp', label: 'MCP 服务器', icon: <IconServer size={14} />, desc: 'MCP 工具服务器运行状态' },
    { key: 'skills', label: '技能', icon: <IconBook size={14} />, desc: '内置与工程技能启停' },
    { key: 'commands', label: '命令', icon: <IconTerminal size={14} />, desc: '自定义斜杠命令' },
  ],
  [
    { key: 'sync', label: '数据同步', icon: <IconDownload size={14} />, desc: 'GitHub 账号与云端仓库同步' },
    { key: 'stats', label: '使用统计', icon: <IconActivity size={14} />, desc: '会话、消息与工具调用统计' },
    { key: 'projects', label: '项目管理', icon: <IconFolder size={14} />, desc: '最近工程列表' },
    { key: 'worktrees', label: 'Worktrees', icon: <IconGit size={14} />, desc: '当前仓库的 git worktree' },
    { key: 'archive', label: '归档管理', icon: <IconBox size={14} />, desc: '已归档会话的恢复与删除' },
  ],
];
const GROUP_TITLES = ['基础设置', 'Agent 能力', '数据与统计'];
const TAB_MAP: Record<string, { key: TabKey; label: string; desc: string }> = {};
NAV.forEach((g) => g.forEach((t) => { TAB_MAP[t.key] = t; }));

function Card({ title, desc, right, children }: { title?: string; desc?: string; right?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="rounded-[14px] border border-black/[0.07] bg-white p-3.5">
      {(title || right) && (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && <div className="text-[12.5px] font-semibold">{title}</div>}
            {desc && <div className="mt-0.5 text-[10.5px] text-subink leading-relaxed">{desc}</div>}
          </div>
          {right && <div className="shrink-0 flex items-center gap-1.5">{right}</div>}
        </div>
      )}
      {children && <div className={title ? 'mt-2.5' : ''}>{children}</div>}
    </div>
  );
}
function Switch({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
      className={`relative w-[36px] h-[20px] rounded-full shrink-0 transition-colors ${checked ? 'bg-accent' : 'bg-black/[0.16]'} ${disabled ? 'opacity-45 pointer-events-none' : ''}`}>
      <span className={`absolute left-[2px] top-[2px] w-4 h-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[16px]' : ''}`} />
    </button>
  );
}
function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-3 py-1.5 border-b border-black/[0.04] last:border-0 text-[11px]"><span className="text-subink shrink-0">{k}</span><span className="min-w-0 truncate text-ink text-right">{v}</span></div>;
}
function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-[12px] border border-dashed border-black/[0.1] px-4 py-6 text-center text-[11.5px] text-subink leading-relaxed">{children}</div>;
}
function fmtTime(ts?: number): string {
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString('zh-CN', { hour12: false }); } catch (_e) { return '—'; }
}

export default function SettingsModal({ open, ctx, onClose }: { open: boolean; ctx: EmbedCtx; onClose: () => void }) {
  const [tab, setTab] = useState<TabKey>('general');
  const [wallpaper, setWallpaper] = useState<WallpaperSettings | null>(null);
  const [mem, setMem] = useState<{ user: { entries: Array<{ id: string; category: string; text: string; updatedAt: number }>; total: number; file: string }; project: { entries: Array<{ id: string; category: string; text: string; updatedAt: number }>; total: number; file: string; dir?: string } } | null>(null);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [mcp, setMcp] = useState<{ started?: boolean; config?: string; servers?: Array<{ name: string; status: string; tools: number; error?: string }>; error?: string } | null>(null);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [commands, setCommands] = useState<Array<{ key: string; title: string; description: string; source?: string }>>([]);
  const [ws, setWs] = useState<any | null>(null);
  const [prefs, setPrefs] = useState<{ cloneDir?: string; gitName?: string; gitEmail?: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [temp, setTemp] = useState(0.2);
  const [maxSteps, setMaxSteps] = useState(16);
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [behaviorTouched, setBehaviorTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMsg(''); setBehaviorTouched(false);
    setRecent(ctx.recent || []);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  useEffect(() => {
    if (ctx.agentCfg) { setTemp(Number(ctx.agentCfg.temperature)); setMaxSteps(Number(ctx.agentCfg.maxSteps) || 16); }
  }, [ctx.agentCfg, open]);
  useEffect(() => { setRecent(ctx.recent || []); }, [ctx.recent]);
  useEffect(() => { if (open) void loadTab(tab); }, [open, tab]);

  async function loadTab(t: TabKey) {
    try {
      if (t === 'appearance') { const r = await window.api.wallpaperGet(); if (r && r.ok) setWallpaper(r.wallpaper || null); }
      else if (t === 'memory') { const r = await window.api.memoryList(); if (r && r.ok) setMem({ user: r.user, project: r.project }); }
      else if (t === 'plugins') { const r = await window.api.pluginsList(); if (r && r.ok) setPlugins(r.plugins || []); }
      else if (t === 'mcp') { const r = await window.api.mcpStatus(); setMcp(r || null); }
      else if (t === 'skills') { const r = await window.api.skillsList(); setSkills(r.skills || []); }
      else if (t === 'commands') { const r = await window.api.commandsList(); if (r && r.ok) setCommands(r.commands || []); }
      else if (t === 'worktrees') { const r = await window.api.gitWorkspaceInfo(); setWs(r || null); }
      else if (t === 'sync') { const r = await window.api.githubPrefsGet(); if (r && r.ok) setPrefs(r.prefs || null); }
      else if (t === 'projects') { const r = await window.api.projectRecent(); setRecent(r || []); }
    } catch (_e) { /* ignore */ }
  }
  const goto = (fn: () => void) => { onClose(); setTimeout(fn, 60); };

  const archived = useMemo(() => (ctx.sessions || []).filter((s) => s.archived), [ctx.sessions]);
  const stats = useMemo(() => {
    const list = ctx.sessions || [];
    return {
      total: list.length,
      pinned: list.filter((s) => s.pinned).length,
      archived: list.filter((s) => s.archived).length,
      messages: list.reduce((n, s) => n + (Number(s.messageCount) || 0), 0),
      tools: list.reduce((n, s) => n + (Number(s.toolCount) || 0), 0),
    };
  }, [ctx.sessions]);

  if (!open) return null;
  const cur = TAB_MAP[tab] || TAB_MAP.general;

  async function toggleWallpaperAuto(v: boolean) {
    const r = await window.api.wallpaperSet({ autoContrast: v });
    if (r && r.ok && r.wallpaper) {
      setWallpaper(r.wallpaper);
      window.dispatchEvent(new CustomEvent('ea:wallpaper-updated', { detail: r.wallpaper }));
      ctx.toast(v ? '已开启壁纸明暗自动适配' : '已关闭自动适配（使用手动滑块）');
    } else ctx.toast((r && r.error) || '设置失败');
  }
  async function saveBehavior() {
    await ctx.saveAgentConfig({ temperature: temp, maxSteps }, '行为与能力设置已保存');
    setBehaviorTouched(false);
  }
  async function delMemory(scope: 'user' | 'project', id: string) {
    const r = await window.api.memoryDelete(scope, id);
    if (r && r.ok) { ctx.toast('已删除记忆'); await loadTab('memory'); } else ctx.toast((r && r.error) || '删除失败');
  }
  async function togglePlugin(p: PluginInfo) {
    setBusy(p.id);
    try {
      const r = await window.api.pluginsToggle(p.id, !p.enabled);
      if (r && r.ok && r.plugins) { setPlugins(r.plugins); ctx.toast(`已${p.enabled ? '停用' : '启用'}插件：${p.name}`); }
      else ctx.toast((r && r.error) || '切换失败');
    } finally { setBusy(''); }
  }
  async function toggleSkill(s: SkillInfo) {
    setBusy(s.name);
    try {
      const r = await window.api.skillsToggle(s.name, !!s.disabled);
      if (r && r.ok && r.skills) { setSkills(r.skills); ctx.toast(`${s.disabled ? '已启用' : '已停用'}技能：${s.name}`); }
      else ctx.toast((r && r.error) || '切换失败');
    } finally { setBusy(''); }
  }
  async function switchModel(id: string) {
    await ctx.saveAgentConfig({ activeModelId: id });
  }
  async function removeRecent(dir: string) {
    const r = await window.api.projectRemoveRecent(dir);
    if (r && r.ok) { setRecent(r.recent || []); ctx.toast('已从最近项目移除（磁盘文件不受影响）'); }
    else ctx.toast((r && r.error) || '移除失败');
  }

  const shortcuts: Array<[string, string]> = [
    ['Ctrl K', '打开命令面板'], ['Ctrl N', '新建会话'], ['Ctrl B', '折叠 / 展开侧栏'], ['Ctrl /', '聚焦输入框'],
    ['Ctrl 1', '对话'], ['Ctrl 2', '工程'], ['Ctrl 3', '串口'], ['Ctrl 4', '构建'], ['Ctrl 5', '调试'], ['Ctrl 6', '技能'], ['Ctrl 7', '插件与技能'],
    ['Enter', '发送消息'], ['Shift + Enter', '输入换行'], ['/', '斜杠命令（输入框开头）'], ['@', '引用工程文件'], ['?', '快捷键帮助'], ['Esc', '关闭弹窗 / 面板'],
  ];

  return (
    <div className="fixed inset-0 z-[85] bg-black/30 backdrop-blur-[3px] flex items-center justify-center" onClick={onClose}>
      <div className="w-[1000px] max-w-[95vw] h-[720px] max-h-[90vh] rounded-[18px] bg-white border border-black/[0.08] shadow-float overflow-hidden flex event-enter" onClick={(e) => e.stopPropagation()}>
        {/* 左侧分类 */}
        <aside className="w-[200px] shrink-0 bg-[#f7f7f9] border-r border-black/[0.06] flex flex-col">
          <div className="px-4 pt-4 pb-3 flex items-center gap-2">
            <span className="w-7 h-7 rounded-[9px] bg-black text-white flex items-center justify-center"><IconGear size={14} /></span>
            <div className="text-[13.5px] font-semibold">设置</div>
            <button className="ml-auto w-6 h-6 rounded-md hover:bg-black/[0.06] flex items-center justify-center text-subink" title="关闭 (Esc)" onClick={onClose}>✕</button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto scroll-area px-2 pb-3">
            {NAV.map((group, gi) => (
              <div key={gi} className="mb-2.5">
                <div className="px-2 py-1 text-[9.5px] font-semibold tracking-[0.06em] text-subink/55">{GROUP_TITLES[gi]}</div>
                {group.map((it) => (
                  <button key={it.key} onClick={() => setTab(it.key)}
                    className={`w-full flex items-center gap-2 rounded-[9px] px-2 py-[7px] mb-[2px] text-left text-[11.5px] transition-colors ${tab === it.key ? 'bg-accent/[0.10] text-accent font-medium' : 'text-ink/80 hover:bg-black/[0.045]'}`}>
                    <span className={tab === it.key ? 'text-accent' : 'text-subink/70'}>{it.icon}</span>
                    <span className="truncate">{it.label}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
          <div className="px-4 py-2.5 border-t border-black/[0.06] text-[9.5px] text-subink/55">KittyBro v0.2 · Rust Core</div>
        </aside>

        {/* 右侧内容 */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="px-5 pt-4 pb-3 border-b border-black/[0.055] flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[16px] font-semibold tracking-tight">{cur.label}</h2>
              <div className="mt-0.5 text-[10.5px] text-subink">{cur.desc}</div>
            </div>
            <button className="btn-soft !py-1.5 !px-3 !text-[11px]" onClick={onClose}>关闭</button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto scroll-area p-5 space-y-3 bg-[#fbfbfd]">
            {/* 常规 */}
            {tab === 'general' && (
              <>
                <Card title="当前工程" desc="在工程、串口、构建、调试等页面间共享的当前工程。">
                  {ctx.project ? (
                    <div className="space-y-1 text-[11px]">
                      <KV k="工程名" v={ctx.project.name} />
                      <KV k="路径" v={<span className="font-mono text-[10.5px]">{ctx.project.dir}</span>} />
                      <KV k="类型 / MCU" v={`${ctx.project.kindLabel || '—'}${ctx.project.mcu ? ` · ${ctx.project.mcu}` : ''}`} />
                      <KV k="Flash / RAM" v={`${ctx.project.flashKb ? `${ctx.project.flashKb} KB` : '—'} / ${ctx.project.ramKb ? `${ctx.project.ramKb} KB` : '—'}`} />
                      <KV k="AGENTS.md" v={ctx.project.agentsMd ? '已就绪' : '暂无'} />
                    </div>
                  ) : (
                    <Empty>尚未打开工程。<button className="btn-primary ml-2 !py-1 !px-2.5 !text-[11px]" onClick={() => void ctx.openProject()}>导入工程</button></Empty>
                  )}
                </Card>
                <Card title="配置与数据目录" desc="所有配置、会话、记忆与插件都只保存在本机；模型 API Key 只留在主进程配置文件中。">
                  <div className="space-y-1 text-[11px]">
                    <KV k="配置文件" v={<span className="font-mono text-[10px]">{ctx.agentCfg?.configPath || '—'}</span>} />
                    <KV k="模型就绪" v={ctx.agentCfg?.ready ? '是' : '否（请在模型设置中配置）'} />
                    <KV k="当前模型" v={ctx.agentCfg?.model ? `${ctx.agentCfg.model}` : '未配置'} />
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                    {ctx.agentCfg?.configPath && <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]" onClick={() => void window.api.revealPath(ctx.agentCfg!.configPath)}><IconFolder size={11} />打开配置位置</button>}
                    <button className="btn-ghost !py-1 !px-2.5 !text-[10.5px]" onClick={() => void window.api.pluginsOpenDir()}><IconFolder size={11} />打开插件目录</button>
                  </div>
                </Card>
              </>
            )}

            {/* 外观 */}
            {tab === 'appearance' && (
              <>
                <Card title="壁纸与透明玻璃" desc="支持本地图片/视频/GIF 与 Wallpaper Engine（video/web 可直接播放/渲染；scene 仅预览）。设置只保存在本机，不发送给模型、不消耗 token。"
                  right={<button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => goto(() => ctx.openWallpaperDialog())}>打开壁纸与外观</button>}>
                  <div className="space-y-1 text-[11px]">
                    <KV k="当前壁纸" v={wallpaper?.configured ? `${wallpaper.name || wallpaper.path}` : '未配置'} />
                    <KV k="状态" v={wallpaper?.enabled ? `已启用 · ${wallpaper.kind === 'video' ? '视频' : wallpaper.kind === 'web' ? '网页' : '图片'}${wallpaper.limited ? ' · 预览' : ''}` : '未启用'} />
                    {wallpaper?.configured && <KV k="填充方式" v={wallpaper.fit === 'smart' ? 'smart 智能适配（完整显示）' : wallpaper.fit} />}
                  </div>
                </Card>
                <Card title="自动适配壁纸明暗" desc="深色壁纸自动切换深色玻璃面板 + 浅色文字；浅色/花哨壁纸使用浅色玻璃并适度提高不透明度，避免看不清字。">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[11px] text-subink">关闭后使用「壁纸与外观」里的手动不透明度滑块（固定浅色界面）。</span>
                    <Switch checked={wallpaper?.autoContrast !== false} onChange={(v) => void toggleWallpaperAuto(v)} />
                  </div>
                </Card>
                <Card title="视觉说明" desc="面板不使用整屏 backdrop 模糊，壁纸保持清晰；输入区外层透明、仅圆角输入框为半透明玻璃；视频/网页壁纸静音循环，窗口隐藏时暂停。">
                  <div className="text-[10.5px] text-subink/70">如需调整透明度，打开「壁纸与外观」调节「界面面板不透明度」。</div>
                </Card>
              </>
            )}

            {/* 模型设置 */}
            {tab === 'models' && (
              <>
                <Card title="模型档案" desc="点击切换当前激活模型；添加、编辑、测试连接与删除模型请打开模型菜单。"
                  right={<button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => goto(() => ctx.openModelMenu())}>管理 / 添加模型</button>}>
                  {ctx.agentCfg?.models?.length ? (
                    <div className="space-y-1.5">
                      {ctx.agentCfg.models.map((m) => (
                        <div key={m.id} className={`rounded-[10px] border px-3 py-2 flex items-center gap-2 ${m.active ? 'border-accent/35 bg-accent/[0.05]' : 'border-black/[0.06] bg-white'}`}>
                          <span className={`w-7 h-7 rounded-[8px] flex items-center justify-center shrink-0 ${m.active ? 'bg-accent/10 text-accent' : 'bg-black/[0.04] text-subink'}`}><IconChip size={13} /></span>
                          <div className="min-w-0 flex-1">
                            <div className="text-[11.5px] font-semibold truncate flex items-center gap-1.5">{m.label}{m.active && <span className="chip !text-[8.5px] bg-accent/10 text-accent">当前</span>}</div>
                            <div className="text-[10px] text-subink font-mono truncate">{m.model} · {m.baseUrl}</div>
                            <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[9.5px] text-subink">
                              <span>上下文长度</span>
                              <select
                                value={String(m.contextLength || 0)}
                                onChange={(e) => void ctx.saveAgentConfig({ modelPatch: { id: m.id, contextLength: Number(e.target.value) } }, `已更新「${m.label}」上下文长度`)}
                                className="bg-black/[0.045] rounded-md px-1.5 py-[2px] text-[10px] text-ink outline-none border border-transparent focus:border-accent/30"
                                title="设置模型的上下文窗口容量（0 = 自动按模型估算）"
                              >
                                {[
                                  ['0', '自动（按模型估算）'], ['8000', '8K'], ['16000', '16K'], ['32000', '32K'], ['64000', '64K'],
                                  ['128000', '128K'], ['200000', '200K'], ['256000', '256K'], ['512000', '512K'], ['1000000', '1M'],
                                ].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                {m.contextLength && !['0', '8000', '16000', '32000', '64000', '128000', '200000', '256000', '512000', '1000000'].includes(String(m.contextLength)) && (
                                  <option value={String(m.contextLength)}>{m.contextLength >= 1000 ? `${Math.round(m.contextLength / 1000)}K` : m.contextLength}</option>
                                )}
                              </select>
                              <span className="text-subink/55">· 思考强度 {({ low: '快速', medium: '均衡', high: '深度', xhigh: '极致' } as Record<string, string>)[m.reasoningEffort || 'medium'] || '均衡'}</span>
                            </div>
                          </div>
                          <span className={`chip !text-[9px] ${m.apiKeySet ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-[#ff9f0a]/12 text-[#9a5b00]'}`}>{m.apiKeySet ? `Key ${m.apiKeyHint}` : '未填 Key'}</span>
                          {!m.active && <button className="btn-soft !py-1 !px-2 !text-[10px]" onClick={() => void switchModel(m.id)}>设为当前</button>}
                        </div>
                      ))}
                    </div>
                  ) : <Empty>还没有模型。点击右上角「管理 / 添加模型」添加一个模型。</Empty>}
                </Card>
              </>
            )}

            {/* 快捷键 */}
            {tab === 'shortcuts' && (
              <Card title="全局快捷键" desc="在应用任意页面可用（输入框内仍可用的除外）。">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
                  {shortcuts.map(([k, d]) => (
                    <div key={k} className="flex items-center justify-between gap-3 py-1.5 border-b border-black/[0.04] text-[11px]">
                      <span className="text-subink">{d}</span>
                      <span className="kbd shrink-0">{k}</span>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {/* 个性化 */}
            {tab === 'personal' && (
              <>
                <Card title="助手身份" desc="KittyBro（小猫工程师）—— 专精嵌入式的本地 AI 工程师，内置 58 个工具、26 个技能与 111 个芯片系列。">
                  <div className="text-[11px] text-subink leading-relaxed">系统提示词与工具集由应用内置维护；你可以在「行为与能力」中调整权限、温度与步数，在「模型设置」中切换模型。</div>
                </Card>
                <Card title="账号与资料" desc="资料来自 GitHub 账号，只保存在本机。"
                  right={ctx.account?.connected ? <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]" onClick={() => goto(() => ctx.openGithubDialog())}>GitHub 中心</button> : <button className="btn-primary !py-1 !px-2.5 !text-[10.5px]" onClick={() => goto(() => ctx.openAccountDialog())}>登录 GitHub</button>}>
                  {ctx.account?.connected ? (
                    <div className="flex items-center gap-2.5">
                      {ctx.account.avatarUrl ? <img src={ctx.account.avatarUrl} alt="" className="w-10 h-10 rounded-full object-cover border border-black/10" /> : <span className="w-10 h-10 rounded-full bg-black text-white flex items-center justify-center text-[14px] font-semibold">{(ctx.account.login || 'G').slice(0, 1).toUpperCase()}</span>}
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold truncate">{ctx.account.name || ctx.account.login}</div>
                        <div className="text-[10.5px] text-subink font-mono truncate">@{ctx.account.login}{ctx.account.email ? ` · ${ctx.account.email}` : ''}</div>
                      </div>
                    </div>
                  ) : <Empty>尚未登录 GitHub。登录后可使用仓库管理、克隆与推送，并保存账号专属配置。</Empty>}
                </Card>
                <Card title="界面个性化" desc="壁纸与透明玻璃、深浅壁纸自动适配都在「外观」中设置。">
                  <button className="btn-soft !py-1.5 !px-3 !text-[11px]" onClick={() => setTab('appearance')}>前往外观设置</button>
                </Card>
              </>
            )}

            {/* 行为与能力 */}
            {tab === 'behavior' && (
              <Card title="Agent 行为与能力" desc="这些设置会写入本机模型配置，立即影响后续对话。"
                right={<button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => void saveBehavior()} disabled={!behaviorTouched}>保存修改</button>}>
                <div className="space-y-4">
                  <div>
                    <div className="field-label">权限模式</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {([
                        { key: 'readonly', label: '只读', desc: '禁止写文件、执行命令、烧录与串口写入' },
                        { key: 'safe', label: '安全（默认）', desc: '高风险操作前弹窗向你确认' },
                        { key: 'full', label: '完全访问', desc: '自动允许，不再逐项确认高风险操作' },
                      ] as const).map((p) => {
                        const active = ctx.agentCfg?.permission === p.key;
                        return (
                          <button key={p.key} onClick={() => void ctx.saveAgentConfig({ permission: p.key }, `权限已切换：${p.label}`)}
                            className={`text-left rounded-[10px] border px-3 py-2 transition-colors ${active ? 'border-accent/45 bg-accent/[0.06]' : 'border-black/[0.07] hover:bg-black/[0.02]'}`}>
                            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">{active && <IconCheck size={11} className="text-accent" />}{p.label}</div>
                            <div className="mt-0.5 text-[9.5px] text-subink leading-snug">{p.desc}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-[11px] text-subink mb-1"><span>温度（temperature）</span><span className="mono-num text-ink">{temp.toFixed(2)}</span></div>
                    <input type="range" min={0} max={2} step={0.05} value={temp} onChange={(e) => { setTemp(Number(e.target.value)); setBehaviorTouched(true); }} className="w-full accent-accent" />
                    <div className="mt-0.5 text-[9.5px] text-subink/60">越低越严谨（嵌入式默认 0.2）；越高越发散。</div>
                  </div>
                  <div>
                    <div className="field-label">最大工具步数（maxSteps，1~40）</div>
                    <div className="flex items-center gap-2">
                      <input type="number" min={1} max={40} value={maxSteps} onChange={(e) => { setMaxSteps(Math.max(1, Math.min(40, Number(e.target.value) || 1))); setBehaviorTouched(true); }} className="field !w-[100px] mono-num" />
                      <span className="text-[10px] text-subink/65">单轮任务中模型可连续调用工具的最大步数。</span>
                    </div>
                  </div>
                </div>
              </Card>
            )}

            {/* 记忆 */}
            {tab === 'memory' && (
              <>
                <Card title="用户长期记忆" desc="跨工程生效，保存在用户数据目录；删除后模型不再使用该条记忆。"
                  right={<span className="text-[10px] text-subink">{mem?.user.total ?? 0} 条</span>}>
                  {mem?.user.entries?.length ? (
                    <div className="space-y-1.5 max-h-[180px] overflow-y-auto scroll-area pr-1">
                      {mem.user.entries.map((e) => (
                        <div key={e.id} className="rounded-[9px] border border-black/[0.06] bg-[#fafafa] px-2.5 py-1.5 flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 text-[9px] text-subink/60"><span className="chip !text-[8.5px] bg-black/[0.05] text-subink">{e.category}</span><span>{fmtTime(e.updatedAt)}</span></div>
                            <div className="mt-0.5 text-[11px] text-ink/85 leading-relaxed break-words">{e.text}</div>
                          </div>
                          <button className="btn-ghost !p-1 text-bad hover:text-bad shrink-0" onClick={() => void delMemory('user', e.id)} title="删除记忆"><IconTrash size={11} /></button>
                        </div>
                      ))}
                    </div>
                  ) : <Empty>暂无用户长期记忆。对话中让模型记住你的偏好后会出现，例如“记住：以后都用中文回答并给寄存器位域表”。</Empty>}
                </Card>
                <Card title={`工程长期记忆${ctx.project ? ` · ${ctx.project.name}` : ''}`} desc="只对当前工程生效；不同工程相互隔离。"
                  right={<span className="text-[10px] text-subink">{mem?.project.total ?? 0} 条</span>}>
                  {!ctx.project ? <Empty>打开工程后显示该工程的长期记忆。</Empty>
                    : mem?.project.entries?.length ? (
                      <div className="space-y-1.5 max-h-[180px] overflow-y-auto scroll-area pr-1">
                        {mem.project.entries.map((e) => (
                          <div key={e.id} className="rounded-[9px] border border-black/[0.06] bg-[#fafafa] px-2.5 py-1.5 flex items-start gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-[9px] text-subink/60"><span className="chip !text-[8.5px] bg-black/[0.05] text-subink">{e.category}</span><span>{fmtTime(e.updatedAt)}</span></div>
                              <div className="mt-0.5 text-[11px] text-ink/85 leading-relaxed break-words">{e.text}</div>
                            </div>
                            <button className="btn-ghost !p-1 text-bad hover:text-bad shrink-0" onClick={() => void delMemory('project', e.id)} title="删除记忆"><IconTrash size={11} /></button>
                          </div>
                        ))}
                      </div>
                    ) : <Empty>当前工程暂无长期记忆。</Empty>}
                </Card>
              </>
            )}

            {/* 子智能体 */}
            {tab === 'subagents' && (
              <Card title="只读子智能体" desc="主 Agent 可把调查/审查/调试取证拆给独立上下文的只读子代理，只返回结论，节省主上下文。子代理禁止修改文件、执行危险命令、烧录、写串口/内存与 Git 提交。">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {[
                    ['explorer', '探索', '快速定位代码/工程事实：project_overview、code_map、search_text、read_file、原理图与寄存器工具。'],
                    ['reviewer', '审查', '从内存账、静态风险、配置/链接/向量表/栈与 git diff 角度审查工程。'],
                    ['debugger', '调试辅助', '基于最近串口日志、探针只读查询、故障寄存器/回溯解码收集证据。'],
                    ['general', '通用只读', '使用全部允许的只读工具做综合查证。'],
                  ].map(([k, l, d]) => (
                    <div key={k} className="rounded-[11px] border border-black/[0.06] bg-[#fafafa] p-3">
                      <div className="flex items-center gap-1.5 text-[11.5px] font-semibold"><span className="w-6 h-6 rounded-[7px] bg-accent/10 text-accent flex items-center justify-center"><IconGit size={12} /></span>{l}<span className="font-mono text-[9.5px] text-subink/60">{k}</span></div>
                      <div className="mt-1 text-[10.5px] text-subink leading-relaxed">{d}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-2 text-[10px] text-subink/60">每个子代理最多 6~12 步（由主 Agent 指定）；上方为内置角色，当前版本不提供自定义子代理配置。</div>
              </Card>
            )}

            {/* 插件 */}
            {tab === 'plugins' && (
              <Card title="已安装插件" desc="原生插件可贡献技能 / 命令 / MCP / Hooks / 壁纸；DSH 插件仅识别与提取壁纸/皮肤静态资源，不保证兼容所有 DSH 插件。"
                right={<button className="btn-soft !py-1 !px-2.5 !text-[10.5px]" onClick={() => void window.api.pluginsOpenDir()}><IconFolder size={11} />打开插件目录</button>}>
                {plugins.length ? (
                  <div className="space-y-1.5">
                    {plugins.map((p) => (
                      <div key={p.id} className="rounded-[10px] border border-black/[0.06] px-3 py-2 flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] font-semibold truncate flex items-center gap-1.5">{p.name}<span className="text-[9.5px] text-subink/50 mono-num">v{p.version || '?'}</span>
                            <span className={`chip !text-[8.5px] ${p.surface === 'dsh' ? 'bg-[#ff9f0a]/12 text-[#9a5b00]' : 'bg-accent/10 text-accent'}`}>{p.surface === 'dsh' ? (p.dshCompat === 'partial-wallpaper' ? 'DSH 部分兼容（壁纸）' : 'DSH 需运行时') : 'KittyBro 原生'}</span>
                          </div>
                          {p.description && <div className="text-[10px] text-subink truncate">{p.description}</div>}
                        </div>
                        <Switch checked={p.enabled} onChange={() => void togglePlugin(p)} disabled={busy === p.id} />
                      </div>
                    ))}
                  </div>
                ) : <Empty>还没有安装插件。可到「插件与技能」页面安装 KittyBro 原生插件或识别 DSH 插件。</Empty>}
              </Card>
            )}

            {/* MCP */}
            {tab === 'mcp' && (
              <Card title="MCP 服务器" desc="在用户数据目录的 mcp.json 配置 MCP 服务器后，启动时自动连接并把工具暴露给主 Agent。"
                right={<><button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void loadTab('mcp')}><IconRefresh size={11} />刷新</button>{mcp?.config && <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]" onClick={() => void window.api.revealPath(mcp.config!)}><IconFolder size={11} />配置位置</button>}</>}>
                <div className="space-y-1 text-[11px] mb-2">
                  <KV k="状态" v={mcp?.started ? '已启动' : '未启动 / 未配置'} />
                  <KV k="配置文件" v={<span className="font-mono text-[10px]">{mcp?.config || '—'}</span>} />
                </div>
                {mcp?.servers?.length ? (
                  <div className="space-y-1.5">
                    {mcp.servers.map((s) => (
                      <div key={s.name} className="rounded-[10px] border border-black/[0.06] px-3 py-2 flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${s.status === 'ready' ? 'bg-[#34c759]' : s.status === 'error' ? 'bg-bad' : 'bg-[#ff9f0a]'}`} />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] font-semibold truncate">{s.name} <span className="font-mono text-[9.5px] text-subink/60">{s.status}</span></div>
                          {s.error && <div className="text-[10px] text-bad truncate" title={s.error}>{s.error}</div>}
                        </div>
                        <span className="chip !text-[9px] bg-black/[0.05] text-subink">{s.tools} 个工具</span>
                      </div>
                    ))}
                  </div>
                ) : <Empty>当前没有运行中的 MCP 服务器。<br />在 <span className="font-mono">mcp.json</span> 中按 <span className="font-mono">{`{ "mcpServers": { "name": { "command": "...", "args": [] } } }`}</span> 配置后重启应用，或安装带 mcpServers 的 KittyBro 插件。</Empty>}
              </Card>
            )}

            {/* 技能 */}
            {tab === 'skills' && (
              <Card title="技能启停" desc="技能为 Agent 提供按需加载的嵌入式方法论（如 bringup、构建、故障分析、寄存器等）。停用后模型不再加载。"
                right={<button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void loadTab('skills')}><IconRefresh size={11} />刷新</button>}>
                {skills.length ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[380px] overflow-y-auto scroll-area pr-1">
                    {skills.map((s) => (
                      <div key={s.name} className={`rounded-[10px] border border-black/[0.06] px-2.5 py-2 flex items-center gap-2 ${s.disabled ? 'opacity-60' : ''}`}>
                        <span className="w-6 h-6 rounded-[7px] bg-[#f5f7fa] flex items-center justify-center shrink-0"><IconBook size={12} /></span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-medium truncate flex items-center gap-1">{s.name}{s.hasProject && <span className="chip !text-[8px] bg-[#34c759]/10 text-[#1d8f3f]">工程</span>}</div>
                          <div className="text-[9.5px] text-subink truncate" title={s.description}>{s.description || '—'}</div>
                        </div>
                        <Switch checked={!s.disabled} onChange={() => void toggleSkill(s)} disabled={busy === s.name} />
                      </div>
                    ))}
                  </div>
                ) : <Empty>暂无技能。</Empty>}
              </Card>
            )}

            {/* 命令 */}
            {tab === 'commands' && (
              <Card title="自定义斜杠命令" desc="在工程 .embedagent/commands、.claude/commands、.opencode/commands 或用户数据目录 commands 中放置 *.md 即可出现在输入框 / 菜单。"
                right={<button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void loadTab('commands')}><IconRefresh size={11} />刷新</button>}>
                {commands.length ? (
                  <div className="space-y-1.5">
                    {commands.map((c) => (
                      <div key={c.key} className="rounded-[10px] border border-black/[0.06] px-3 py-2 flex items-center gap-2">
                        <span className="font-mono text-[11px] text-accent font-semibold shrink-0">{c.title}</span>
                        <span className="text-[10.5px] text-subink truncate flex-1">{c.description || '—'}</span>
                        {c.source && <span className="text-[9px] text-subink/50 font-mono truncate max-w-[160px]" title={c.source}>{c.source}</span>}
                      </div>
                    ))}
                  </div>
                ) : <Empty>暂无自定义命令。创建示例：<span className="font-mono">.embedagent/commands/review.md</span>，正文中用 <span className="font-mono">$ARGUMENTS</span> 引用输入参数。</Empty>}
              </Card>
            )}

            {/* 数据同步 */}
            {tab === 'sync' && (
              <>
                <Card title="GitHub 账号与远程仓库" desc="登录后可克隆/新建仓库、发布当前工程、推送与拉取；Token 只在主进程内存与加密本地存储中使用。">
                  {ctx.account?.connected ? (
                    <>
                      <div className="flex items-center gap-2.5">
                        {ctx.account.avatarUrl ? <img src={ctx.account.avatarUrl} alt="" className="w-9 h-9 rounded-full object-cover border border-black/10" /> : <span className="w-9 h-9 rounded-full bg-black text-white flex items-center justify-center text-[13px] font-semibold">{(ctx.account.login || 'G').slice(0, 1).toUpperCase()}</span>}
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-semibold truncate">{ctx.account.name || ctx.account.login}</div>
                          <div className="text-[10.5px] text-subink font-mono truncate">@{ctx.account.login}</div>
                        </div>
                        <button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => goto(() => ctx.openGithubDialog())}>打开 GitHub 中心</button>
                      </div>
                      <div className="mt-2.5 space-y-1 text-[11px]">
                        <KV k="默认克隆目录" v={<span className="font-mono text-[10px]">{prefs?.cloneDir || '—'}</span>} />
                        <KV k="提交署名" v={`${prefs?.gitName || '—'}${prefs?.gitEmail ? ` <${prefs.gitEmail}>` : ''}`} />
                      </div>
                    </>
                  ) : <Empty>尚未登录 GitHub。<button className="btn-primary ml-2 !py-1 !px-2.5 !text-[11px]" onClick={() => goto(() => ctx.openAccountDialog())}>登录 GitHub</button></Empty>}
                </Card>
                <Card title="本地数据" desc="会话、记忆、插件、壁纸与模型配置全部保存在本机用户数据目录，不上传到任何 KittyBro 服务器。">
                  <div className="text-[10.5px] text-subink/70 leading-relaxed">跨设备同步目前通过 GitHub 仓库推送/拉取完成（GitHub 中心）；应用配置本身不自动同步。</div>
                </Card>
              </>
            )}

            {/* 使用统计 */}
            {tab === 'stats' && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    ['会话总数', stats.total], ['消息总数', stats.messages], ['工具调用', stats.tools], ['归档会话', stats.archived],
                  ].map(([k, v]) => (
                    <div key={k as string} className="rounded-[12px] border border-black/[0.07] bg-white p-3">
                      <div className="text-[10px] text-subink">{k}</div>
                      <div className="mt-1 text-[20px] font-semibold mono-num tracking-tight">{v}</div>
                    </div>
                  ))}
                </div>
                <Card title="明细">
                  <div className="space-y-1 text-[11px]">
                    <KV k="置顶会话" v={stats.pinned} />
                    <KV k="最近工程数" v={ctx.recent.length} />
                    <KV k="已启用技能 / 总数" v={ctx.agentCfg ? `${ctx.agentCfg.models.length} 个模型档案` : '—'} />
                    <KV k="当前模型" v={ctx.agentCfg?.model || '未配置'} />
                    <KV k="最近使用工具次数（当前会话）" v={ctx.session?.events?.length || 0} />
                    <KV k="账号" v={ctx.account?.connected ? `@${ctx.account.login} · ${fmtTime(ctx.account.connectedAt || undefined)}` : '未登录'} />
                  </div>
                </Card>
                <Card title="Token 与额度" desc="在输入框底部可实时查看生成速度（tok/s）；OpenCode Go 等模型可在底部查看 5 小时 / 周 / 月额度。">
                  <div className="text-[10.5px] text-subink/70">统计基于本机会话数据；应用不记录提示词与回复到任何服务器。</div>
                </Card>
              </>
            )}

            {/* 项目管理 */}
            {tab === 'projects' && (
              <Card title="最近工程" desc="移除只从最近项目列表隐藏，不会删除磁盘上的工程文件与会话记录。"
                right={<button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void loadTab('projects')}><IconRefresh size={11} />刷新</button>}>
                {recent.length ? (
                  <div className="rounded-[10px] border border-black/[0.06] overflow-hidden bg-white">
                    {recent.map((r) => (
                      <div key={r.dir} className="px-3 py-2 flex items-center gap-2.5 border-b border-black/[0.04] last:border-0">
                        <span className={`w-7 h-7 rounded-[8px] flex items-center justify-center shrink-0 ${ctx.project?.dir === r.dir ? 'bg-accent/10 text-accent' : 'bg-black/[0.04] text-subink'}`}><IconFolder size={13} /></span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] font-medium truncate flex items-center gap-1.5">{r.name}{ctx.project?.dir === r.dir && <span className="chip !text-[8.5px] bg-accent/10 text-accent">当前</span>}</div>
                          <div className="text-[9.5px] text-subink font-mono truncate" title={r.dir}>{r.dir}</div>
                        </div>
                        <span className="chip !text-[9px] bg-black/[0.04] text-subink shrink-0 hidden sm:inline-flex">{r.mcu || r.kindLabel}</span>
                        <button className="btn-soft !py-1 !px-2 !text-[10px] shrink-0" onClick={() => { onClose(); void ctx.openRecent(r.dir); }}>打开</button>
                        <button className="btn-ghost !py-1 !px-2 !text-[10px] shrink-0" onClick={() => void window.api.openPath(r.dir)} title="在资源管理器打开"><IconExternal size={10} /></button>
                        <button className="btn-ghost !py-1 !px-2 !text-[10px] text-bad hover:text-bad shrink-0" onClick={() => void removeRecent(r.dir)} title="从最近列表移除"><IconTrash size={10} /></button>
                      </div>
                    ))}
                  </div>
                ) : <Empty>暂无最近工程。</Empty>}
              </Card>
            )}

            {/* Worktrees */}
            {tab === 'worktrees' && (
              <Card title="当前仓库 Worktrees" desc="为分支创建独立工作目录后，可在不同分支并行开发/构建；主工作区与各 worktree 共享同一仓库历史。"
                right={<button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void loadTab('worktrees')}><IconRefresh size={11} />刷新</button>}>
                {!ctx.project ? <Empty>打开工程后查看 Git worktree。</Empty>
                  : !ws || ws.repo === false ? <Empty>{ws?.error || '当前工程不是 Git 仓库。'}</Empty>
                    : (
                      <>
                        <div className="space-y-1 text-[11px] mb-2">
                          <KV k="当前分支" v={<span className="font-mono">{ws.branch || '—'}</span>} />
                          <KV k="主仓库" v={<span className="font-mono text-[10px]">{ws.mainRoot}</span>} />
                          <KV k="当前是否 worktree" v={ws.isWorktree ? '是' : '否'} />
                        </div>
                        <div className="space-y-1.5">
                          {(ws.worktrees || []).map((w: any) => (
                            <div key={w.path} className={`rounded-[10px] border px-3 py-2 flex items-center gap-2 ${w.main ? 'border-accent/30 bg-accent/[0.04]' : 'border-black/[0.06] bg-white'}`}>
                              <span className="w-7 h-7 rounded-[8px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconGit size={13} /></span>
                              <div className="min-w-0 flex-1">
                                <div className="text-[11.5px] font-semibold truncate flex items-center gap-1.5"><span className="font-mono">{w.branch || '(detached)'}</span>{w.main && <span className="chip !text-[8.5px] bg-accent/10 text-accent">主工作区</span>}{w.detached && <span className="chip !text-[8.5px] bg-[#ff9f0a]/12 text-[#9a5b00]">detached</span>}</div>
                                <div className="text-[9.5px] text-subink font-mono truncate" title={w.path}>{w.path}</div>
                              </div>
                              <button className="btn-ghost !py-1 !px-2 !text-[10px] shrink-0" onClick={() => void window.api.openPath(w.path)}><IconFolder size={10} />打开</button>
                            </div>
                          ))}
                        </div>
                        <div className="mt-2 text-[10px] text-subink/60">提示：在顶部 Git 栏勾选「worktree」可为当前分支创建/打开独立 worktree。</div>
                      </>
                    )}
              </Card>
            )}

            {/* 归档管理 */}
            {tab === 'archive' && (
              <Card title="已归档会话" desc="取消归档后会话会回到对应工程分组；删除会话会从本机移除消息与工具记录（不可恢复）。"
                right={<span className="text-[10px] text-subink">{archived.length} 个</span>}>
                {archived.length ? (
                  <div className="space-y-1.5">
                    {archived.map((s) => (
                      <div key={s.id} className="rounded-[10px] border border-black/[0.06] bg-white px-3 py-2 flex items-center gap-2.5">
                        <span className="w-7 h-7 rounded-[8px] bg-black/[0.04] text-subink flex items-center justify-center shrink-0"><IconBox size={13} /></span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] font-medium truncate">{s.title || '未命名会话'}</div>
                          <div className="text-[9.5px] text-subink/60 truncate">{s.projectDir || '未归类'} · {s.messageCount || 0} 条消息 · {s.toolCount || 0} 次工具调用 · {fmtTime(s.updatedAt)}</div>
                        </div>
                        <button className="btn-soft !py-1 !px-2 !text-[10px] shrink-0" onClick={() => void ctx.setSessionFlags(s.id, { archived: false })}>取消归档</button>
                        <button className="btn-danger !py-1 !px-2 !text-[10px] shrink-0" onClick={() => { if (window.confirm(`确定删除会话「${s.title || '未命名会话'}」？此操作不可恢复。`)) void ctx.deleteSession(s.id); }}>删除</button>
                      </div>
                    ))}
                  </div>
                ) : <Empty>暂无归档会话。在侧栏会话右键菜单里选择「归档任务」可归档会话。</Empty>}
              </Card>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
