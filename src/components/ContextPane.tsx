import React, { useEffect, useRef, useState } from 'react';
import type { EmbedCtx, GuideInfo, SerialPortInfo, SkillInfo } from '../lib/types';
import { fmtBytes, fmtClock, fmtDuration, fmtShortTime } from '../lib/toolMeta';
import { skillSummary, skillCategory, CAT_STYLE, SKILL_CATS } from '../lib/skillMeta';
import {
  IconFolder, IconRefresh, IconPlay, IconStop, IconBook, IconExternal,
  IconCheck, IconAlert, IconUsb, IconTerminal, IconBox, IconChevronRight,
  IconFlash, IconBuildFlash, IconChip, IconSearch, IconTrash,
} from './Icons';

function TerminalDots() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]" />
      <i className="w-2.5 h-2.5 rounded-full bg-[#febc2e]" />
      <i className="w-2.5 h-2.5 rounded-full bg-[#28c840]" />
    </span>
  );
}

/* ---------------------------------- 技能 / 协议 ---------------------------------- */
export function SkillsTab({ ctx }: { ctx: EmbedCtx }) {
  const { project } = ctx;
  const [guide, setGuide] = useState<GuideInfo | null>(null);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [selected, setSelected] = useState<{ name: string; content: string; project?: boolean; loading?: boolean; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAgents, setShowAgents] = useState(false);
  const [query, setQuery] = useState('');
  type MemEntry = { id: string; category: string; text: string; updatedAt: number };
  const [memory, setMemory] = useState<{ user: { entries: MemEntry[]; total: number; file: string }; project: { entries: MemEntry[]; total: number; file: string } }>({ user: { entries: [], total: 0, file: '' }, project: { entries: [], total: 0, file: '' } });

  const load = async () => {
    const [g, ls, mem] = await Promise.all([window.api.guideGet(), window.api.skillsList(), window.api.memoryList()]);
    setGuide(g);
    setSkills(ls.skills || []);
    if (mem && (mem as any).ok !== false) setMemory({ user: mem.user || { entries: [], total: 0, file: '' }, project: mem.project || { entries: [], total: 0, file: '' } });
  };
  const deleteMemory = async (scope: 'user' | 'project', id: string) => {
    await window.api.memoryDelete(scope, id);
    await load();
    ctx.toast(scope === 'user' ? '已删除该条用户长期记忆' : '已删除该条工程长期记忆');
  };
  useEffect(() => { void load(); }, [project?.dir, project?.updatedAt, project?.agentsMd]);

  const openSkill = async (s: SkillInfo) => {
    const isProject = !!s.hasProject && !s.hasBuiltin;
    if (selected && selected.name === s.name && !selected.loading) { setSelected(null); return; }
    setSelected({ name: s.name, content: '', project: isProject, loading: true });
    const r = await window.api.skillRead(s.name);
    if (r.ok) setSelected({ name: r.name || s.name, content: r.content || '', project: isProject });
    else setSelected({ name: s.name, content: '', project: isProject, error: r.error || '读取失败' });
  };

  const initProto = async () => {
    setBusy(true);
    try { await ctx.initProtocol(false); await load(); }
    finally { setBusy(false); }
  };

  const q = query.trim().toLowerCase();
  const filtered = skills.filter((s) => {
    if (!q) return true;
    const hay = `${s.name} ${skillSummary(s.name, s.description)} ${s.description || ''}`.toLowerCase();
    return hay.includes(q);
  });
  const enabledCount = skills.filter((s) => !s.disabled).length;

  return (
    <div className="px-3 pb-5 flex flex-col gap-4">
      {/* 工程协议（横向汇总条） */}
      <section className="ui-card p-4">
        <div className="flex flex-col xl:flex-row xl:items-center gap-4">
          <div className="flex items-start gap-3 min-w-0 xl:w-[270px] shrink-0">
            <span className="w-9 h-9 rounded-[10px] bg-[#f5f7fa] border border-black/[0.055] flex items-center justify-center shrink-0"><IconBook size={16} /></span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-[13px] font-semibold">工程协议</h3>
                <button className="btn-ghost !px-1.5 !py-0.5 !text-[10px]" onClick={() => void load()} title="刷新协议与技能状态"><IconRefresh size={10} />刷新</button>
              </div>
              <p className="mt-0.5 text-[10.5px] text-subink leading-relaxed">AGENTS.md 与 ai/contract.md 定义当前工程的专属约定；内置技能由 Agent 按需加载。</p>
            </div>
          </div>

          <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="ui-card-soft px-3 py-2">
              <div className="text-[9.5px] font-semibold tracking-[0.08em] text-subink/60 uppercase">AGENTS.md</div>
              <div className={`mt-1 text-[12px] font-medium ${project?.agentsMd ? 'text-[#1d8f3f]' : 'text-[#b06a00]'}`}>
                {project ? (project.agentsMd ? '已有' : '暂无') : '—'}
              </div>
              <div className="text-[9.5px] text-subink/60 mt-0.5">工程专属约定</div>
            </div>
            <div className="ui-card-soft px-3 py-2">
              <div className="text-[9.5px] font-semibold tracking-[0.08em] text-subink/60 uppercase">ai/contract.md</div>
              <div className={`mt-1 text-[12px] font-medium ${guide?.contract ? 'text-[#1d8f3f]' : 'text-[#b06a00]'}`}>
                {guide?.contract ? '已有' : '暂无'}
              </div>
              <div className="text-[9.5px] text-subink/60 mt-0.5">通用嵌入式底线</div>
            </div>
            <div className="ui-card-soft px-3 py-2">
              <div className="text-[9.5px] font-semibold tracking-[0.08em] text-subink/60 uppercase">工程自带技能</div>
              <div className="mt-1 text-[12px] font-medium mono-num">{project ? `${project.skillCount || 0} 个` : '—'}</div>
              <div className="text-[9.5px] text-subink/60 mt-0.5">skills/*/SKILL.md</div>
            </div>
          </div>

          <div className="flex flex-col gap-1.5 xl:w-[190px] shrink-0">
            <button className="btn-soft w-full !py-2 !text-[11px] justify-center" disabled={busy || !project} onClick={() => void initProto()}>
              <IconBook size={12} />{busy ? '写入中…' : project?.agentsMd ? '补全/检查协议模板' : '生成通用协议模板'}
            </button>
            {guide?.agents_md && (
              <button className="btn-ghost w-full !py-1.5 !text-[11px] justify-center" onClick={() => setShowAgents((v) => !v)}>
                {showAgents ? '收起 AGENTS.md' : '查看工程 AGENTS.md'}
              </button>
            )}
          </div>
        </div>
        <div className="mt-2.5 text-[10px] text-subink/60 leading-relaxed">
          会写入 AGENTS.md、ai/contract.md 与内置技能模板；默认跳过已有同名文件，不覆盖工程自己的约定。
        </div>
        {showAgents && guide?.agents_md && (
          <pre className="mt-3 max-h-[220px] overflow-auto scroll-area whitespace-pre-wrap rounded-[12px] bg-[#fafafa] border border-black/[0.055] p-3.5 font-mono text-[10.5px] leading-[1.7] text-ink/85 select-text">{guide.agents_md.content}</pre>
        )}
      </section>

      {/* 长期记忆：用户全局 + 工程专属（按项目隔离，自动注入后续对话） */}
      <section className="ui-card p-4">
        <div className="flex items-start gap-3">
          <span className="w-9 h-9 rounded-[10px] bg-[#f5f7fa] border border-black/[0.055] flex items-center justify-center shrink-0"><IconBook size={16} /></span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-[13px] font-semibold">长期记忆</h3>
              <span className="chip bg-black/[0.045] text-subink">用户 {memory.user.total} 条 · 工程 {memory.project.total} 条</span>
              <span className="text-[10px] text-subink/60">按项目隔离 · 跨会话持久化 · 自动注入后续对话</span>
              <button className="btn-ghost !px-1.5 !py-0.5 !text-[10px] ml-auto" onClick={() => void load()} title="刷新记忆列表"><IconRefresh size={10} />刷新</button>
            </div>
            <div className="mt-2 grid grid-cols-1 xl:grid-cols-2 gap-2.5">
              {([
                { scope: 'user' as const, title: '用户长期记忆（全局）', desc: '跨所有项目生效：个人偏好 / 习惯 / 通用约定', data: memory.user, hint: '如“回答用简洁中文”“高风险操作前先分析影响”' },
                { scope: 'project' as const, title: `工程长期记忆（仅当前工程${project ? '：' + project.name : ''}）`, desc: '每个工程独立文件隔离，不会串到其他项目', data: memory.project, hint: '如“普中板 74HC138 Y0 接最右”“默认用 stcgal COM4 烧录”' },
              ]).map((sec) => (
                <div key={sec.scope} className="rounded-[12px] border border-black/[0.055] bg-[#fbfbfd] p-2.5 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[11.5px] font-semibold">{sec.title}</span>
                    <span className="chip bg-black/[0.045] text-subink !text-[9.5px] !px-1.5 !py-[1px]">{sec.data.total} 条</span>
                    <span className="text-[9.5px] text-subink/55">{sec.desc}</span>
                  </div>
                  {sec.scope === 'project' && !project ? (
                    <div className="mt-1.5 text-[10.5px] text-subink/65">打开工程后显示该工程专属长期记忆。</div>
                  ) : sec.data.entries.length === 0 ? (
                    <div className="mt-1.5 text-[10.5px] text-subink/65 leading-relaxed">暂无记忆。{sec.hint}；对 Agent 说“记住：…”或调用 <span className="font-mono">memory</span> 保存。</div>
                  ) : (
                    <div className="mt-1.5 space-y-1 max-h-[170px] overflow-y-auto scroll-area pr-1">
                      {sec.data.entries.map((e) => (
                        <div key={e.id} className="group flex items-start gap-1.5 rounded-[9px] border border-black/[0.05] bg-white px-2 py-1.5">
                          <span className="text-[9px] px-1.5 py-[1px] rounded bg-accent/10 text-accent shrink-0 mt-[1px]">{e.category || 'other'}</span>
                          <span className="text-[10.5px] text-ink/85 leading-relaxed flex-1 break-words">{e.text}</span>
                          <button className="opacity-0 group-hover:opacity-100 text-subink/50 hover:text-bad shrink-0" title="删除这条记忆" onClick={() => void deleteMemory(sec.scope, e.id)}><IconTrash size={10} /></button>
                        </div>
                      ))}
                    </div>
                  )}
                  {sec.data.file && <div className="mt-1.5 text-[9px] text-subink/40 font-mono truncate" title={sec.data.file}>存储：{sec.data.file}</div>}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 技能库 + 内容预览 */}
      <section className="ui-card overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] min-h-[480px]">
          {/* 左：技能列表 */}
          <div className="border-b lg:border-b-0 lg:border-r border-black/[0.055] flex flex-col min-h-0">
            <div className="p-3.5 pb-2.5 shrink-0">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-[13px] font-semibold">可用技能</h3>
                  <span className="chip bg-black/[0.045] text-subink">{skills.length}</span>
                  <span className="chip bg-[#34c759]/10 text-[#1d8f3f]">已启用 {enabledCount}</span>
                </div>
              </div>
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subink/45"><IconSearch size={12} /></span>
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索技能名或能力…"
                  className="h-8 w-full rounded-[10px] border border-black/[0.07] bg-[#fafafa] pl-7 pr-2.5 text-[11px] outline-none focus:border-accent/40 focus:bg-white focus:ring-2 focus:ring-accent/[0.07] placeholder:text-subink/45" />
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto scroll-area px-2 pb-3 max-h-[520px]">
              {filtered.length === 0 ? (
                <div className="mx-1 mt-2 rounded-[10px] border border-dashed border-black/[0.1] px-3 py-4 text-center text-[11px] text-subink/65">没有匹配「{query}」的技能</div>
              ) : filtered.map((s) => {
                const isProject = !!s.hasProject && !s.hasBuiltin;
                const active = selected?.name === s.name;
                return (
                  <button key={`${isProject ? 'project' : 'builtin'}-${s.name}`} onClick={() => void openSkill(s)}
                    className={`w-full text-left rounded-[10px] px-2.5 py-2 mb-0.5 transition-colors border ${s.disabled ? 'opacity-55' : ''} ${active ? 'bg-accent/[0.06] border-accent/20' : 'border-transparent hover:bg-black/[0.035]'}`}>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={`text-[11.5px] font-medium truncate ${active ? 'text-accent' : 'text-ink'}`}>{s.name}</span>
                      <span className={`text-[9px] px-1.5 py-[1px] rounded-full shrink-0 ${isProject ? 'bg-[#34c759]/[0.12] text-[#1d8f3f]' : 'bg-black/[0.05] text-subink'}`}>{isProject ? '工程' : '内置'}</span>
                      {s.disabled && <span className="text-[9px] px-1.5 py-[1px] rounded-full bg-black/[0.06] text-subink shrink-0">已停用</span>}
                    </div>
                    <div className="text-[10px] text-subink mt-1 leading-relaxed line-clamp-2">{skillSummary(s.name, s.description)}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 右：技能内容 */}
          <div className="flex flex-col min-w-0 bg-[#fcfcfd]">
            <div className="px-4 py-3 border-b border-black/[0.05] flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="text-[9.5px] font-semibold tracking-[0.1em] text-subink/50 uppercase">技能内容</div>
                {selected ? (
                  <div className="mt-1 flex items-center gap-2 min-w-0">
                    <span className="text-[13.5px] font-semibold truncate">{selected.name}</span>
                    <span className={`text-[9px] px-1.5 py-[1px] rounded-full shrink-0 ${selected.project ? 'bg-[#34c759]/[0.12] text-[#1d8f3f]' : 'bg-black/[0.05] text-subink'}`}>{selected.project ? '工程自带' : '内置技能'}</span>
                    <span className={`text-[9px] px-1.5 py-[1px] rounded-full shrink-0 ${CAT_STYLE[skillCategory(selected.name)]}`}>{SKILL_CATS.find((c) => c.key === skillCategory(selected.name))?.label}</span>
                  </div>
                ) : (
                  <div className="mt-0.5 text-[12px] text-subink">未选择技能</div>
                )}
              </div>
              {selected && <button className="btn-ghost !px-2 !py-1 !text-[10.5px] shrink-0" onClick={() => setSelected(null)}>收起</button>}
            </div>
            <div className="flex-1 min-h-0 p-4">
              {!selected ? (
                <div className="h-full min-h-[340px] flex flex-col items-center justify-center text-center">
                  <span className="icon-tile w-11 h-11"><IconBook size={19} /></span>
                  <div className="mt-3 text-[12px] font-medium text-subink">在左侧点击一个技能查看完整内容</div>
                  <div className="mt-1.5 text-[10.5px] text-subink/60 max-w-[330px] leading-relaxed">
                    Agent 通过 <span className="font-mono">list_skills / read_skill</span> 按需加载技能内容，不会一次性占用上下文窗口。
                  </div>
                </div>
              ) : selected.loading ? (
                <div className="text-[11px] text-subink py-3 flex items-center gap-1.5"><span className="spinner" />读取技能内容…</div>
              ) : selected.error ? (
                <div className="text-[11px] text-bad py-2">{selected.error}</div>
              ) : (
                <>
                  <div className="mb-3 text-[11.5px] text-subink leading-relaxed">{skillSummary(selected.name, skills.find((x) => x.name === selected.name)?.description)}</div>
                  <pre className="max-h-[520px] overflow-auto scroll-area rounded-[12px] bg-white border border-black/[0.06] p-4 text-[11px] leading-[1.75] whitespace-pre-wrap font-mono text-ink/85 select-text">{selected.content}</pre>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 契约摘要 */}
      <section className="ui-card px-4 py-3 flex items-start gap-3">
        <span className="icon-tile w-8 h-8 shrink-0"><IconAlert size={14} /></span>
        <div className="min-w-0">
          <div className="text-[12px] font-medium">内置通用契约（摘要）</div>
          <div className="mt-1 text-[10.5px] text-subink leading-relaxed">
            通用嵌入式底线：先量后改、先时序后算法、先失效后功能、证据分三级、烧录/硬件动力默认由人执行。工程专属协议写在工程自己的 AGENTS.md 里。
          </div>
        </div>
      </section>
    </div>
  );
}
