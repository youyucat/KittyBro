import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EmbedCtx } from '../lib/types';
import { fmtDuration } from '../lib/toolMeta';
import { FirmwareJobsSection } from './FirmwarePanels';
import {
  IconPlay, IconStop, IconFlash, IconBuildFlash, IconRefresh, IconCheck, IconAlert, IconTerminal,
} from './Icons';

interface ToolOpt {
  key: string; label: string; available: boolean; command: string;
  note?: string; auto?: boolean; custom?: boolean; tool?: string;
}
interface ToolOpts {
  ok: boolean; build: ToolOpt[]; flash: ToolOpt[];
  detected?: { build?: { tool?: string }; flash?: { tool?: string } };
  error?: string;
}

const selKey = (dir: string) => `ea.toolsel.${dir}`;
function loadSel(dir: string, hasFlashCmd: boolean): { build: string; flash: string } {
  try {
    const raw = localStorage.getItem(selKey(dir));
    if (raw) {
      const o = JSON.parse(raw);
      return {
        build: typeof o.build === 'string' && o.build ? o.build : 'auto',
        flash: typeof o.flash === 'string' && o.flash ? o.flash : (hasFlashCmd ? 'custom' : 'auto'),
      };
    }
  } catch (_e) { /* ignore */ }
  return { build: 'auto', flash: hasFlashCmd ? 'custom' : 'auto' };
}
function saveSel(dir: string, sel: { build: string; flash: string }) {
  try { localStorage.setItem(selKey(dir), JSON.stringify(sel)); } catch (_e) { /* ignore */ }
}
const hasPlaceholder = (cmd: string) => /<[^>]+>/.test(cmd || '');

function TerminalDots() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]" />
      <i className="w-2.5 h-2.5 rounded-full bg-[#febc2e]" />
      <i className="w-2.5 h-2.5 rounded-full bg-[#28c840]" />
    </span>
  );
}

export default function BuildPage({ ctx }: { ctx: EmbedCtx }) {
  const { project, build } = ctx;
  const [opts, setOpts] = useState<ToolOpts | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  const [sel, setSel] = useState<{ build: string; flash: string }>({ build: 'auto', flash: 'auto' });
  const [draftBuild, setDraftBuild] = useState('');
  const [draftFlash, setDraftFlash] = useState('');
  const [dirtyBuild, setDirtyBuild] = useState(false);
  const [dirtyFlash, setDirtyFlash] = useState(false);
  const [savingCmd, setSavingCmd] = useState<'' | 'build' | 'flash'>('');
  const outRef = useRef<HTMLDivElement | null>(null);

  const dir = project?.dir || '';
  const artifactsSig = (project?.artifacts || []).map((a) => a.path).join('|');

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [build.output.length, build.running]);

  /* 切换工程：恢复该工程上次选择的工具 */
  useEffect(() => {
    if (!dir) return;
    setSel(loadSel(dir, !!(project && project.flashCommand)));
    setDirtyBuild(false);
    setDirtyFlash(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir]);

  /* 加载可选工具列表（工程变化 / 产物变化 / 构建结束都会刷新路径） */
  const loadOptions = useCallback(async () => {
    if (!dir) { setOpts(null); return; }
    setLoading(true);
    setLoadErr('');
    try {
      const r = await window.api.toolchainOptions();
      if (r && r.ok) setOpts(r as ToolOpts);
      else { setOpts(null); setLoadErr((r && r.error) || '获取工具列表失败'); }
    } catch (e) { setLoadErr(String(e)); }
    finally { setLoading(false); }
  }, [dir]);
  useEffect(() => { void loadOptions(); }, [loadOptions, project?.updatedAt, artifactsSig]);

  const buildOpt = useMemo(
    () => (opts?.build.find((o) => o.key === sel.build) || opts?.build.find((o) => o.key === 'auto') || null),
    [opts, sel.build],
  );
  const flashOpt = useMemo(
    () => (opts?.flash.find((o) => o.key === sel.flash) || opts?.flash.find((o) => o.key === 'auto') || null),
    [opts, sel.flash],
  );

  /* 命令草稿：随所选工具/工程配置同步；手工编辑后保留用户输入 */
  useEffect(() => {
    if (!project || dirtyBuild) return;
    if (sel.build === 'custom') setDraftBuild(project.buildCommand || '');
    else if (buildOpt) setDraftBuild(buildOpt.command || project.buildCommand || '');
    else setDraftBuild(project.buildCommand || '');
  }, [project?.buildCommand, sel.build, buildOpt, dirtyBuild, project]);
  useEffect(() => {
    if (!project || dirtyFlash) return;
    if (sel.flash === 'custom') setDraftFlash(project.flashCommand || '');
    else if (flashOpt) setDraftFlash(flashOpt.command || project.flashCommand || '');
    else setDraftFlash(project.flashCommand || '');
  }, [project?.flashCommand, sel.flash, flashOpt, dirtyFlash, project]);

  const choose = (kind: 'build' | 'flash', key: string) => {
    const next = { ...sel, [kind]: key };
    setSel(next);
    saveSel(dir, next);
    if (kind === 'build') setDirtyBuild(false); else setDirtyFlash(false);
    const o = (kind === 'build' ? opts?.build : opts?.flash)?.find((x) => x.key === key);
    if (o && !o.auto && !o.custom && !o.available) ctx.toast(`${o.label} 尚未安装：${o.note || ''}`);
    else if (o && o.command && !o.auto) ctx.toast(`已选择：${o.label}（点「编译 / 烧录」时自动生效）`);
  };

  const saveBuildCmd = async () => {
    if (!project) return;
    setSavingCmd('build');
    try {
      await ctx.updateProject({ buildCommand: draftBuild.trim() });
      const next = { ...sel, build: 'custom' };
      setSel(next); saveSel(dir, next); setDirtyBuild(false);
    } finally { setSavingCmd(''); }
  };
  const saveFlashCmd = async () => {
    if (!project) return;
    setSavingCmd('flash');
    try {
      await ctx.updateProject({ flashCommand: draftFlash.trim() });
      const next = { ...sel, flash: 'custom' };
      setSel(next); saveSel(dir, next); setDirtyFlash(false);
    } finally { setSavingCmd(''); }
  };

  /* 把当前草稿与工程配置对齐（用户选了工具但未点保存时，编译/烧录前自动落盘） */
  const syncDrafts = async () => {
    if (!project) return;
    const patch: Record<string, string> = {};
    if (draftBuild.trim() !== (project.buildCommand || '').trim()) patch.buildCommand = draftBuild.trim();
    if (draftFlash.trim() !== (project.flashCommand || '').trim()) patch.flashCommand = draftFlash.trim();
    if (Object.keys(patch).length) await ctx.updateProject(patch, true);
  };

  const checkBuild = (): boolean => {
    if (!project) { ctx.toast('尚未打开工程'); return false; }
    if (!draftBuild.trim()) { ctx.toast('请先选择编译工具或填写编译命令'); return false; }
    if (hasPlaceholder(draftBuild)) { ctx.toast('编译命令包含占位符 <...>，请先补全参数'); return false; }
    return true;
  };
  const checkFlash = (): boolean => {
    if (!project) { ctx.toast('尚未打开工程'); return false; }
    if (!draftFlash.trim()) { ctx.toast('请先选择烧录工具（LINK）或填写烧录命令'); return false; }
    if (hasPlaceholder(draftFlash)) { ctx.toast('烧录命令包含占位符 <...>（如 <target> / <PORT>），请先补全或修改后再烧录'); return false; }
    return true;
  };

  const runBuild = async () => {
    if (build.running || !checkBuild()) return;
    await syncDrafts();
    await ctx.buildStart();
  };
  const runFlash = async () => {
    if (build.running || !checkFlash()) return;
    await syncDrafts();
    await ctx.flashStart();
  };
  const runBuildFlash = async () => {
    if (build.running || !checkBuild() || !checkFlash()) return;
    await syncDrafts();
    await ctx.buildFlashStart();
  };

  const buildChanged = draftBuild.trim() !== (project?.buildCommand || '').trim();
  const flashChanged = draftFlash.trim() !== (project?.flashCommand || '').trim();

  return (
    <div className="flex-1 min-h-0 flex flex-col px-3 pb-3">
      <div className="ui-card p-3.5 shrink-0">
        <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="section-title">编译与烧录</h3>
            {build.running ? (
              <span className="chip bg-accent/10 text-accent">
                <span className="spinner" />{build.kind === 'flash' ? '烧录中…' : '编译中…'}
              </span>
            ) : build.result ? (
              <span className={`chip ${build.result.ok ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-[#ff3b30]/[0.08] text-bad'}`}>
                {build.result.ok ? <IconCheck size={11} /> : <IconAlert size={11} />}
                {build.result.ok ? (build.result.kind === 'flash' ? '烧录成功' : '编译成功') : (build.result.kind === 'flash' ? '烧录失败' : '编译失败')}
              </span>
            ) : (
              <span className="chip bg-black/[0.045] text-subink">尚未执行</span>
            )}
            {loading && <span className="text-[10px] text-subink/55 inline-flex items-center gap-1"><span className="spinner" />检测本机工具…</span>}
          </div>
          <div className="flex items-center flex-wrap gap-1.5 justify-end">
            {build.running ? (
              <button className="btn-danger !py-1.5 !px-2.5 !text-[11px]" onClick={() => void ctx.buildStop()}><IconStop size={11} />停止</button>
            ) : (
              <>
                <button className="btn-primary !py-1.5 !px-2.5 !text-[11px]" disabled={!project} onClick={() => void runBuild()} title="用当前编译命令构建">
                  <IconPlay size={11} />编译
                </button>
                <button className="btn-soft !py-1.5 !px-2.5 !text-[11px]" disabled={!project} onClick={() => void runFlash()} title="用当前烧录命令烧录到芯片">
                  <IconFlash size={11} />烧录
                </button>
                <button className="btn-soft !py-1.5 !px-2.5 !text-[11px]" disabled={!project} onClick={() => void runBuildFlash()} title="先编译，成功后烧录">
                  <IconBuildFlash size={11} />编译烧录
                </button>
              </>
            )}
            <button className="btn-ghost !text-[10.5px]" onClick={() => ctx.buildClear()}>清空</button>
            {project && <button className="btn-ghost !text-[10.5px]" onClick={() => { void ctx.redetectProject(); void loadOptions(); }}><IconRefresh size={11} />重新识别</button>}
          </div>
        </div>

        {loadErr && <div className="mb-2 text-[10px] text-bad">工具检测失败：{loadErr}</div>}

        {/* 编译工具 + 烧录工具（LINK）自选 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="ui-card-soft p-3 flex flex-col gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-subink/70 uppercase shrink-0">编译工具</span>
              <select
                className="field !flex-1 !min-w-0 !py-1 !px-2 !text-[11px] font-medium"
                value={sel.build}
                onChange={(e) => choose('build', e.target.value)}
                title="选择编译器 / 构建系统；默认自动识别"
              >
                {(opts?.build || [{ key: 'auto', label: '自动识别', available: true, command: '', auto: true } as ToolOpt]).map((o) => (
                  <option key={o.key} value={o.key} disabled={!o.available && !o.auto}>
                    {o.auto ? `自动识别${o.tool ? `：${o.tool}` : '（未识别到）'}` : `${o.label}${!o.available && !o.custom ? '（未安装）' : ''}`}
                  </option>
                ))}
              </select>
            </div>
            {buildOpt?.note && (
              <div className={`text-[9.5px] leading-relaxed ${buildOpt.auto && !buildOpt.available ? 'text-[#b06a00]' : 'text-subink/65'}`}>{buildOpt.note}</div>
            )}
            <textarea
              className="field font-mono !text-[10.5px] !leading-relaxed !bg-white min-h-[52px]"
              rows={2}
              value={draftBuild}
              onChange={(e) => { setDraftBuild(e.target.value); setDirtyBuild(true); }}
              placeholder="编译命令：选择上方工具后自动填入，也可手工编辑（如 make -j / cmake --build build）"
            />
            <div className="flex items-center justify-between gap-2 text-[9.5px]">
              <span className={hasPlaceholder(draftBuild) ? 'text-[#b06a00]' : 'text-subink/50'}>
                {hasPlaceholder(draftBuild) ? '命令含占位符 <...>，请补全' : buildChanged ? '有未保存修改（点编译时自动保存）' : '与工程配置一致'}
              </span>
              <button className="btn-ghost !py-0.5 !px-2 !text-[10px] shrink-0" disabled={savingCmd === 'build' || !project || !buildChanged} onClick={() => void saveBuildCmd()}>
                {savingCmd === 'build' ? '保存中…' : '保存'}
              </button>
            </div>
          </div>

          <div className="ui-card-soft p-3 flex flex-col gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-subink/70 uppercase shrink-0">烧录工具（LINK）</span>
              <select
                className="field !flex-1 !min-w-0 !py-1 !px-2 !text-[11px] font-medium"
                value={sel.flash}
                onChange={(e) => choose('flash', e.target.value)}
                title="选择下载器 / 烧录工具；默认自动识别"
              >
                {(opts?.flash || [{ key: 'auto', label: '自动识别', available: true, command: '', auto: true } as ToolOpt]).map((o) => (
                  <option key={o.key} value={o.key} disabled={!o.available && !o.auto && !o.custom}>
                    {o.auto ? `自动识别${o.tool ? `：${o.tool}` : '（未识别到）'}` : `${o.label}${!o.available && !o.custom ? '（未安装）' : ''}`}
                  </option>
                ))}
              </select>
            </div>
            {flashOpt?.note && (
              <div className={`text-[9.5px] leading-relaxed ${flashOpt.auto && !flashOpt.available ? 'text-[#b06a00]' : 'text-subink/65'}`}>{flashOpt.note}</div>
            )}
            <textarea
              className="field font-mono !text-[10.5px] !leading-relaxed !bg-white min-h-[52px]"
              rows={2}
              value={draftFlash}
              onChange={(e) => { setDraftFlash(e.target.value); setDirtyFlash(true); }}
              placeholder="烧录命令：选择上方工具后自动填入；未配置时也可手写（如 OpenOCD / pyOCD / probe-rs / J-Link）"
            />
            <div className="flex items-center justify-between gap-2 text-[9.5px]">
              <span className={hasPlaceholder(draftFlash) ? 'text-[#b06a00]' : 'text-subink/50'}>
                {hasPlaceholder(draftFlash) ? '命令含占位符 <target> / <firmware> / <PORT> 等，请按实际补全' : flashChanged ? '有未保存修改（点烧录时自动保存）' : (draftFlash.trim() ? '与工程配置一致' : '尚未配置烧录命令')}
              </span>
              <button className="btn-ghost !py-0.5 !px-2 !text-[10px] shrink-0" disabled={savingCmd === 'flash' || !project || !flashChanged} onClick={() => void saveFlashCmd()}>
                {savingCmd === 'flash' ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>

        {build.result && (
          <>
            <div className="divider-soft my-3" />
            <div className="grid grid-cols-4 gap-2">
              {[
                ['退出码', build.result.exitCode ?? '—', build.result.ok ? 'text-[#1d8f3f]' : 'text-bad'],
                ['错误', String(build.result.errors), build.result.errors ? 'text-bad' : 'text-ink'],
                ['警告', String(build.result.warnings), build.result.warnings ? 'text-[#b06a00]' : 'text-ink'],
                ['耗时', fmtDuration(build.result.durationMs), 'text-ink'],
              ].map(([label, val, cls]) => (
                <div key={label as string} className="ui-card-soft px-2.5 py-2">
                  <div className="text-[9.5px] text-subink/70">{label}</div>
                  <div className={`mt-0.5 text-[13px] font-semibold mono-num ${cls as string}`}>{val}</div>
                </div>
              ))}
            </div>
            {build.result.errorLines && build.result.errorLines.length > 0 && (
              <div className="mt-2.5 rounded-[10px] bg-[#ff3b30]/[0.055] border border-[#ff3b30]/15 px-2.5 py-2 font-mono text-[10px] text-bad space-y-0.5 max-h-[90px] overflow-y-auto scroll-area">
                {build.result.errorLines.slice(0, 8).map((l, i) => <div key={i} className="break-all">{l}</div>)}
              </div>
            )}
          </>
        )}
      </div>

      {/* 固件引擎的后台任务（编译 / 生成 / 烧录）：只观察，不重复提供按钮 */}
      <FirmwareJobsSection />

      <div className="ui-card mt-3 flex-1 min-h-0 flex flex-col overflow-hidden !rounded-[14px]">
        <div className="shrink-0 flex items-center gap-3 px-3.5 py-2 bg-[#f7f8fa] border-b border-black/[0.05]">
          <TerminalDots />
          <span className="text-[10px] font-medium text-subink/70 font-mono tracking-wide">TERMINAL · {build.kind === 'flash' ? 'FLASH' : 'BUILD'}</span>
          <span className="ml-auto text-[9.5px] text-subink/50 mono-num">{build.output.length} 行输出</span>
        </div>
        <div ref={outRef} className="flex-1 min-h-0 overflow-y-auto scroll-area bg-[#111318] text-[#e8e8ed] p-3 font-mono text-[10.5px] leading-[1.6] select-text">
          {build.output.length === 0 ? (
            <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center text-white/35 font-sans">
              <IconTerminal size={22} className="opacity-60" />
              <div className="mt-2 text-[11px]">{project ? '点击「编译 / 烧录 / 编译烧录」运行对应命令，输出会实时显示在这里' : '先打开工程'}</div>
            </div>
          ) : (
            build.output.map((line, i) => {
              const isErr = /\berror:\s|\bfatal error:|\bundefined reference to\b|CMake Error|\berror\s+[A-Z]?\d+:|^\s*(Error|ERROR)\s*[:：]/i.test(line);
              const isWarn = /\bwarning:\s|\bwarning\s+[A-Z]?\d+:|CMake Warning/i.test(line);
              return (
                <div key={i} className={`break-all whitespace-pre-wrap ${isErr ? 'text-[#ff6b63]' : isWarn ? 'text-[#ffd60a]' : line.startsWith('$ ') || line.startsWith('  (cwd') ? 'text-[#8e8e93]' : 'text-[#e8e8ed]/90'}`}>
                  {line || ' '}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
