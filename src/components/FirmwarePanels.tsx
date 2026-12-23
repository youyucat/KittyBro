import React, { useCallback, useEffect, useState } from 'react';
import type { EmbedCtx } from '../lib/types';
import { IconChip, IconRefresh } from './Icons';

/* 固件能力（dsh-firmware 引擎）在界面里的定位：**给 Agent 用的工具，不是第二套 IDE**。
 * 因此这里只做三件事：
 *  1) 观察：引擎是否就绪、后台任务（编译/生成/调试会话）状态；
 *  2) 少量必要控制：取消任务、释放探针；
 *  3) 把需要人来发起的动作转成“对 Agent 说一句话”，由 Agent 自己选工具调用。
 * 手动逐工具调用（原「通用调用台」）只在开发模式（localStorage ea.devMode=1）下出现。 */

type FwJob = { id: string; label: string; status: string; detail: string; log_tail: string };
type FwEngine = { loaded: boolean; toolCount: number; providers: string[]; error?: string };
type FwTool = { name: string; description: string; risk: string };

function useFirmware() {
  const [engine, setEngine] = useState<FwEngine>({ loaded: false, toolCount: 0, providers: [] });
  const [jobs, setJobs] = useState<FwJob[]>([]);

  const refreshJobs = useCallback(async () => {
    try {
      const r = await window.api.fwJobs();
      if (r && r.ok) setJobs(r.jobs || []);
    } catch (_e) { /* ignore */ }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const r = await window.api.fwInfo();
      if (r && r.ok) setEngine({ loaded: !!r.loaded, toolCount: r.toolCount || 0, providers: (r.providers || []).map((p: { displayName?: string; id?: string }) => p.displayName || p.id || '') });
      else setEngine({ loaded: false, toolCount: 0, providers: [], error: (r && r.error) || '引擎未就绪' });
    } catch (_e) {
      setEngine({ loaded: false, toolCount: 0, providers: [], error: '固件引擎未初始化' });
    }
    await refreshJobs();
  }, [refreshJobs]);

  useEffect(() => {
    void refresh();
    const off = window.api.onFwJob((p) => {
      if (p && p.type === 'status') void refreshJobs();
    });
    return off;
  }, [refresh, refreshJobs]);

  return { engine, jobs, refresh, refreshJobs };
}

function dot(status: string) {
  if (status === 'running') return 'bg-accent';
  if (status === 'failed') return 'bg-[#d9483b]';
  return 'bg-[#34a853]';
}

function JobList({ jobs, onCancel, limit = 3 }: { jobs: FwJob[]; onCancel: (id: string) => void; limit?: number }) {
  if (!jobs.length) return null;
  return (
    <div className="mt-2.5 rounded-[10px] border border-black/[0.06] bg-white/70 divide-y divide-black/[0.045]">
      {jobs.slice(0, limit).map((j) => (
        <div key={j.id} className="px-3 py-2 flex items-center gap-2 text-[11px]">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dot(j.status)}`} />
          <span className="truncate max-w-[260px]">{j.label}</span>
          <span className="text-subink truncate">{j.status}{j.detail ? ` · ${j.detail.slice(0, 48)}` : ''}</span>
          {j.status === 'running' && (
            <button className="ml-auto text-[10.5px] text-[#a4342b] shrink-0" onClick={() => onCancel(j.id)}>取消</button>
          )}
        </div>
      ))}
    </div>
  );
}

function cancelJob(id: string) {
  void window.api.fwJobCancel(id, '界面取消');
}

/** 工程页：引擎状态 + 后台任务 + 画布/手册入口（动作都转成对 Agent 的指令） */
export function FirmwareStatusSection({ ctx }: { ctx: EmbedCtx }) {
  const { engine, jobs, refresh } = useFirmware();
  const [devTools, setDevTools] = useState<FwTool[]>([]);
  const [devOpen, setDevOpen] = useState(false);
  const [devTool, setDevTool] = useState('');
  const [devArgs, setDevArgs] = useState('{}');
  const [devOut, setDevOut] = useState('');
  const devMode = (() => { try { return localStorage.getItem('ea.devMode') === '1'; } catch (_e) { return false; } })();

  const projectDir = ctx.project?.dir || '';
  const ask = (text: string) => { void ctx.sendMessage(text); };

  useEffect(() => {
    if (!devMode || !devOpen || devTools.length) return;
    void window.api.fwTools().then((r) => {
      if (r && r.ok) { setDevTools(r.tools || []); if (!devTool && r.tools?.length) setDevTool(r.tools[0].name); }
    }).catch(() => { /* ignore */ });
  }, [devMode, devOpen, devTools.length, devTool]);

  const runDev = async () => {
    let args: Record<string, unknown> = {};
    try { args = JSON.parse(devArgs || '{}'); } catch (_e) { setDevOut((p) => p + '参数不是合法 JSON\n'); return; }
    const withProject = projectDir && /^(stm32_|firmware_|esp32_)/.test(devTool) ? { projectDir, ...args } : args;
    setDevOut((p) => `${p}▶ ${devTool} ${JSON.stringify(withProject)}\n`);
    const r = await window.api.fwTool(devTool, withProject);
    setDevOut((p) => (p + (r && r.ok ? (r.text || '（无输出）') : `失败：${(r && r.error) || '未知错误'}`) + '\n').slice(-20000));
  };

  return (
    <section className="ui-card p-4">
      <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="section-title">固件引擎</h3>
          <span className={`chip ${engine.loaded ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-black/[0.045] text-subink'}`}>
            <IconChip size={11} />
            {engine.loaded ? `${engine.toolCount} 项工具` : (engine.error || '未加载')}
          </span>
          {engine.loaded && engine.providers.length > 0 && (
            <span className="text-[10px] text-subink/55 truncate">{engine.providers.join(' / ')}</span>
          )}
        </div>
        <button className="btn-ghost !text-[10.5px]" onClick={() => void refresh()}><IconRefresh size={11} />刷新状态</button>
      </div>
      <p className="text-[10.5px] text-subink/70 leading-relaxed">
        固件工具由对话里的 Agent 自己调用（体检 / 建工程 / 生成 / 编译烧录 / 调试会话 / 画布 / 手册），这里只显示状态与后台任务。
        烧录、写 .ioc、生成代码这类高风险动作仍会先请你确认。
      </p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]"
          onClick={() => ask('请对当前工程做固件体检：调用 firmware_doctor（必要时补 stm32_env_probe / stm32_doctor），按 pass/warn/fail 汇总并给出下一步。不要修改任何文件。')}>
          让 AI 体检
        </button>
        <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]"
          onClick={() => ask('请读取当前固件画布摘要（stm32_canvas {"action":"get"}）。如果我要改结构，你先给出要改的节点/连线与影响，再走 apply；没有明确要求不要写入。')}>
          画布摘要
        </button>
        <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]"
          onClick={() => ask('请帮我查器件手册：先用 datasheet_query 检索当前工程相关寄存器/参数（需要时先 datasheet_index 建索引）；本地没有就用 firmware_datasheet_fetch 按型号抓取。回答必须带文件名与页码出处。')}>
          查手册 / 器件
        </button>
      </div>
      <JobList jobs={jobs} onCancel={cancelJob} />

      {devMode && (
        <details className="mt-3" open={devOpen} onToggle={(e) => setDevOpen((e.target as HTMLDetailsElement).open)}>
          <summary className="text-[10.5px] text-subink cursor-pointer select-none">开发模式：直接调用固件工具（正常界面不显示）</summary>
          <div className="mt-2 flex flex-col gap-2">
            <div className="flex gap-2 items-center">
              <select className="field !py-1 !px-2 !text-[11px] flex-1" value={devTool} onChange={(e) => setDevTool(e.target.value)}>
                {devTools.map((t) => <option key={t.name} value={t.name}>{t.name} · {t.risk}</option>)}
              </select>
              <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]" onClick={() => void runDev()}>调用</button>
            </div>
            <textarea className="field font-mono !text-[10.5px]" rows={4} value={devArgs} onChange={(e) => setDevArgs(e.target.value)} />
            {devOut && (
              <pre className="rounded-[8px] bg-[#0f1115] text-[#d7dce5] p-2 text-[10.5px] max-h-[160px] overflow-auto whitespace-pre-wrap break-words">{devOut}</pre>
            )}
          </div>
        </details>
      )}
    </section>
  );
}

/** 构建页：只展示固件引擎的后台编译/烧录任务，不重复提供“编译/烧录”按钮 */
export function FirmwareJobsSection() {
  const { engine, jobs, refreshJobs } = useFirmware();
  if (!engine.loaded && jobs.length === 0) return null;
  return (
    <div className="ui-card mt-3 px-3.5 py-2.5 shrink-0">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="section-title">固件引擎任务</span>
        <span className={`chip ${engine.loaded ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-black/[0.045] text-subink'}`}>
          {engine.loaded ? `${engine.toolCount} 项工具` : (engine.error || '未加载')}
        </span>
        <span className="text-[10px] text-subink/60">编译 / 烧录由上方按钮或对话里的 Agent 发起；这里只跟踪后台任务</span>
        <button className="ml-auto btn-ghost !text-[10px]" onClick={() => void refreshJobs()}><IconRefresh size={10} />刷新</button>
      </div>
      <JobList jobs={jobs} onCancel={cancelJob} />
      {jobs.length === 0 && <div className="mt-1.5 text-[10.5px] text-subink/60">暂无后台任务。</div>}
    </div>
  );
}

/** 调试页：固件调试会话状态 + 释放探针（必要控制），启动会话交给 Agent */
export function FirmwareDebugSection({ ctx }: { ctx: EmbedCtx }) {
  const { engine, jobs, refreshJobs } = useFirmware();
  const ask = (text: string) => { void ctx.sendMessage(text); };
  if (!engine.loaded) return null;
  return (
    <div className="shrink-0 ui-card px-3.5 py-2">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="section-title">固件调试</span>
        <span className="chip bg-black/[0.045] text-subink">{engine.toolCount} 项工具</span>
        <span className="text-[10px] text-subink/60">会话由 Agent 管理；这里只观察与释放</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button className="btn-ghost !text-[10.5px]"
            onClick={() => ask('请开启固件调试会话（firmware_debug_session），停在 main 后告诉我 PC/SP/LR 与调用栈；只读，不要复位或写入。')}>
            让 AI 启动会话
          </button>
          <button className="btn-ghost !text-[10.5px] text-[#a4342b]"
            title="关闭固件调试会话与 RTT，释放探针"
            onClick={() => { void window.api.fwTool('firmware_debug_stop', {}).then(() => { ctx.toast('已请求释放探针'); void refreshJobs(); }); }}>
            释放探针
          </button>
          <button className="btn-ghost !text-[10px]" onClick={() => void refreshJobs()}><IconRefresh size={10} /></button>
        </div>
      </div>
      <JobList jobs={jobs} onCancel={cancelJob} limit={2} />
    </div>
  );
}
