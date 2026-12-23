import React, { useEffect, useState } from 'react';
import type { EmbedCtx, MainView } from '../lib/types';
import { fmtBytes, fmtShortTime } from '../lib/toolMeta';
import { FirmwareStatusSection } from './FirmwarePanels';
import {
  IconFolder, IconRefresh, IconChip, IconExternal, IconBox, IconHammer, IconUsb, IconScope, IconBook, IconChevronRight,
} from './Icons';

export default function ProjectPage({ ctx }: { ctx: EmbedCtx }) {
  const { project } = ctx;
  const [name, setName] = useState('');
  const [mcu, setMcu] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!project) return;
    setName(project.name || '');
    setMcu(project.mcu || '');
  }, [project?.dir, project?.updatedAt]);

  if (!project) {
    return (
      <div className="px-3 py-10 flex flex-col items-center">
        <div className="ui-card px-8 py-9 w-full max-w-[520px] flex flex-col items-center text-center">
          <span className="icon-tile w-12 h-12"><IconFolder size={22} /></span>
          <div className="mt-3 text-[14px] font-semibold">还没有打开工程</div>
          <div className="mt-1 text-[11.5px] text-subink/75 leading-relaxed">
            支持 Keil / IAR / CMake / PlatformIO / ESP-IDF / Zephyr / Arduino / Makefile 工程；导入后自动识别 MCU、工具链与产物。
          </div>
          <button className="btn-primary mt-4" onClick={() => void ctx.openProject()}>导入工程…</button>
        </div>
        {ctx.recent.length > 0 && (
          <div className="mt-4 w-full max-w-[520px] ui-card overflow-hidden text-left">
            <div className="px-3.5 py-2 text-[10px] font-semibold tracking-[0.1em] text-subink/60 uppercase border-b border-black/[0.045] bg-[#fbfbfd]">最近工程</div>
            <div className="divide-y divide-black/[0.045]">
              {ctx.recent.slice(0, 5).map((r) => (
                <button key={r.dir} onClick={() => void ctx.openRecent(r.dir)}
                  className="w-full text-left px-3.5 py-2.5 hover:bg-[#fafafa] transition-colors">
                  <div className="text-[12px] font-medium truncate">{r.name}</div>
                  <div className="text-[10px] text-subink truncate font-mono mt-0.5">{r.dir}</div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  const tc = project.toolchains || {};
  const tcList: [string, string][] = [
    ['keil', 'Keil UV4'], ['cmake', 'CMake'], ['armGcc', 'arm-none-eabi-gcc'], ['make', 'Make'],
    ['ninja', 'Ninja'], ['pio', 'PlatformIO'], ['idf', 'ESP-IDF'], ['west', 'Zephyr west'],
  ];
  const tcAvail = tcList.filter(([k]) => !!tc[k]).length;
  const save = async () => {
    setSaving(true);
    try { await ctx.updateProject({ name: name.trim() || project.name, mcu: mcu.trim() }); }
    finally { setSaving(false); }
  };
  const dirty = name.trim() !== (project.name || '') || mcu.trim() !== (project.mcu || '');
  const artifacts = project.artifacts || [];

  const quickLinks: { view: MainView; icon: React.ReactNode; title: string; desc: string }[] = [
    { view: 'build', icon: <IconHammer size={14} />, title: '构建', desc: '选择编译工具 / 烧录工具（默认自动识别）并编译烧录' },
    { view: 'device', icon: <IconUsb size={14} />, title: '串口', desc: '串口端口、波特率与 HEX 收发都在这里设置' },
    { view: 'scope', icon: <IconScope size={14} />, title: '调试', desc: '示波器 / 内存访问 / RTT 共用同一个探针会话' },
    { view: 'skills', icon: <IconBook size={14} />, title: '技能', desc: '查看或生成 AGENTS.md 与工程契约' },
  ];

  return (
    <div className="px-3 pb-5 flex flex-col gap-4">
      {/* 工程总览 */}
      <div className="ui-card px-4 py-3.5 flex items-center gap-3">
        <span className="w-10 h-10 rounded-[12px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconChip size={18} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[14px] font-semibold truncate">{project.name}</span>
            <span className="chip bg-accent/10 text-accent">{project.kindLabel}</span>
            {project.mcu && <span className="chip bg-black/[0.045] text-subink">{project.mcu}</span>}
          </div>
          <div className="mt-1 text-[10.5px] text-subink font-mono break-all leading-relaxed">{project.dir}</div>
        </div>
        <div className="flex flex-wrap gap-1.5 shrink-0 justify-end">
          <button className="btn-soft !py-1.5 !px-2.5 !text-[11px]" onClick={() => void ctx.openProject()}>切换工程</button>
          <button className="btn-soft !py-1.5 !px-2.5 !text-[11px]" onClick={() => void ctx.redetectProject()}><IconRefresh size={11} />重新识别</button>
          <button className="btn-soft !py-1.5 !px-2.5 !text-[11px]" onClick={() => void window.api.revealPath(project.dir)}><IconExternal size={11} />目录</button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_330px] gap-4 items-start">
        <div className="flex flex-col gap-4 min-w-0">
          {/* 工程信息 */}
          <section className="ui-card p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="section-title">工程信息</h3>
              <button className="btn-primary !py-1 !px-2.5 !text-[10.5px]" disabled={saving || !dirty} onClick={() => void save()}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="field-label">显示名称</label>
                <input className="field" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && dirty) void save(); }} />
              </div>
              <div>
                <label className="field-label">MCU / 板卡</label>
                <input className="field" value={mcu} onChange={(e) => setMcu(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && dirty) void save(); }} placeholder="如 STM32F407 / ESP32-S3 / STC89C52" />
                <div className={`mt-1 text-[9.5px] leading-relaxed ${!project.mcu ? 'text-[#b06a00]' : 'text-subink/60'}`}>
                  {mcu.trim() !== (project.mcu || '') ? '有未保存修改，点击右上角「保存」生效'
                    : !project.mcu ? '未识别到 MCU：请手动填写（用于芯片资料、探针与烧录配置）'
                      : project.mcuSource === 'heuristic' ? '来源：由工程目录名 / 文件内容推断（启发式），请核对'
                        : project.mcuSource === 'project-file' ? '来源：工程配置文件'
                          : '来源：已识别'}
                </div>
              </div>
            </div>
            <div className="divider-soft my-3.5" />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                ['工程类型', project.kindLabel || '未识别'],
                ['Flash', project.flashKb ? `${project.flashKb} KB` : '未识别'],
                ['RAM', project.ramKb ? `${project.ramKb} KB` : '未识别'],
                ['工程自带技能', `${project.skillCount || 0} 个`],
              ].map(([label, val]) => (
                <div key={label} className="ui-card-soft px-3 py-2">
                  <div className="text-[9.5px] text-subink/65">{label}</div>
                  <div className="mt-0.5 text-[12.5px] font-semibold mono-num truncate">{val}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[10.5px] text-subink">
              <span className={project.agentsMd ? 'text-[#1d8f3f] font-medium' : ''}>AGENTS.md：{project.agentsMd ? '已有' : '暂无（可在「技能」页生成模板）'}</span>
              <span className="min-w-0 truncate">识别线索：<span className="font-mono text-[10px]">{(project.markers || []).join(', ') || '—'}</span></span>
            </div>
          </section>

          {/* 固件引擎：状态 / 后台任务 / 画布与手册入口（动作交给 Agent） */}
          <FirmwareStatusSection ctx={ctx} />

          {/* 最近产物 */}
          <section className="ui-card p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <h3 className="section-title">最近产物</h3>
                <span className="text-[9.5px] text-subink/50 mono-num">{artifacts.length} 个</span>
              </div>
              <button className="btn-ghost !px-1.5 !py-0.5 !text-[10px]" onClick={() => void ctx.refreshProject()} title="重新扫描产物">
                <IconRefresh size={10} />刷新
              </button>
            </div>
            {artifacts.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-black/[0.1] px-4 py-6 text-center">
                <span className="icon-tile w-9 h-9 mx-auto"><IconBox size={16} /></span>
                <div className="mt-2 text-[11.5px] font-medium text-ink/80">还没有找到构建产物</div>
                <div className="mt-0.5 text-[10.5px] text-subink/65">构建一次后会生成 ELF / HEX / BIN / MAP，并出现在这里</div>
                <button className="btn-soft mt-3 !py-1 !px-2.5 !text-[10.5px]" onClick={() => ctx.setView('build')}><IconHammer size={11} />去「构建」页编译</button>
              </div>
            ) : (
              <div className="divide-y divide-black/[0.045]">
                {artifacts.slice(0, 10).map((a) => (
                  <button key={a.path}
                    onClick={() => { void navigator.clipboard.writeText(a.absPath || a.path).then(() => ctx.toast('已复制产物路径')).catch(() => ctx.toast('复制失败')); }}
                    title="点击复制完整路径"
                    className="w-full flex items-center gap-2.5 py-2 text-left hover:bg-black/[0.025] rounded-md px-1 -mx-1 transition-colors">
                    <span className="w-6 h-6 rounded-[7px] bg-black/[0.035] text-subink/70 flex items-center justify-center shrink-0"><IconBox size={12} /></span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-mono truncate">{a.path}</div>
                      <div className="text-[9.5px] text-subink mt-0.5">{fmtBytes(a.size)} · {fmtShortTime(a.mtime)}</div>
                    </div>
                    <IconExternal size={11} className="text-subink/35 shrink-0" />
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* 右侧：工具链 + 快捷入口 */}
        <div className="flex flex-col gap-4">
          <section className="ui-card p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="section-title">本机工具链</h3>
              <span className="text-[10px] text-subink/60 mono-num">{tcAvail} / {tcList.length} 可用</span>
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
              {tcList.map(([key, label]) => {
                const ok = !!tc[key];
                return (
                  <div key={key} className="flex items-center gap-2 text-[10.5px] min-w-0" title={tc[key] || '未找到'}>
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${ok ? 'bg-[#34c759]' : 'bg-black/15'}`} />
                    <span className={`truncate ${ok ? 'text-ink' : 'text-subink/50'}`}>{label}</span>
                  </div>
                );
              })}
            </div>
            <div className="divider-soft my-3" />
            <button className="w-full flex items-center justify-between gap-2 text-left rounded-[10px] px-2 py-1.5 -mx-1 hover:bg-black/[0.03] transition-colors group"
              onClick={() => ctx.setView('build')}>
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-ink">编译工具 / 烧录工具（LINK）</div>
                <div className="text-[9.5px] text-subink/65 font-mono truncate mt-0.5">{project.buildCommand ? project.buildCommand.slice(0, 44) : '尚未配置编译命令'}</div>
              </div>
              <IconChevronRight size={12} className="text-subink/35 group-hover:text-accent shrink-0 transition-colors" />
            </button>
          </section>

          <section className="ui-card p-4">
            <h3 className="section-title mb-2">快捷入口</h3>
            <div className="flex flex-col gap-1 -mx-1">
              {quickLinks.map((q) => (
                <button key={q.view} onClick={() => ctx.setView(q.view)}
                  className="flex items-center gap-2.5 rounded-[10px] px-2 py-2 text-left hover:bg-black/[0.03] transition-colors group">
                  <span className="w-7 h-7 rounded-[8px] bg-[#f5f7fa] border border-black/[0.05] text-ink/70 flex items-center justify-center shrink-0 group-hover:bg-accent/10 group-hover:text-accent group-hover:border-accent/15 transition-colors">
                    {q.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11.5px] font-medium">{q.title}</span>
                    <span className="block text-[9.5px] text-subink/65 truncate mt-0.5">{q.desc}</span>
                  </span>
                  <IconChevronRight size={11} className="text-subink/30 group-hover:text-accent shrink-0 transition-colors" />
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
