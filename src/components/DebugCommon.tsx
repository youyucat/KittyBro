import React, { useEffect, useState } from 'react';
import type { EmbedCtx } from '../lib/types';
import { IconChip, IconPause, IconPlay, IconRefresh } from './Icons';

/** 目标探针连接条（示波器 / 内存 / RTT 页共用）：连接、断开、暂停/运行/复位 */
export function ProbeBar({ ctx, showControl = true }: { ctx: EmbedCtx; showControl?: boolean }) {
  const { probe, project } = ctx;
  // 手动填写 target 时同时作为 probePlan 的覆盖项
  const ready = !!probe.ready;
  const [iface, setIface] = useState(() => { try { return localStorage.getItem('ea.probe.iface') || 'stlink'; } catch (_e) { return 'stlink'; } });
  const [target, setTarget] = useState(() => { try { return localStorage.getItem('ea.probe.target') || ''; } catch (_e) { return ''; } });
  const [speed, setSpeed] = useState(() => { try { return localStorage.getItem('ea.probe.speed') || '1000'; } catch (_e) { return '1000'; } });
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<{ ok: boolean; config?: { source?: string }; error?: string; hint?: string } | null>(null);

  /* 如实预览当前工程能否自动识别 OpenOCD 配置（未识别就明确显示未识别，不假装可自动匹配） */
  useEffect(() => {
    let cancelled = false;
    void window.api.probePlan({}).then((r) => { if (!cancelled) setPlan(r); }).catch(() => { if (!cancelled) setPlan({ ok: false, error: '配置预检失败' }); });
    return () => { cancelled = true; };
  }, [project?.dir, project?.updatedAt]);

  const connect = async () => {
    if (busy) return;
    setBusy(true);
    try {
      try {
        localStorage.setItem('ea.probe.iface', iface);
        localStorage.setItem('ea.probe.target', target);
        localStorage.setItem('ea.probe.speed', speed);
      } catch (_e) { /* ignore */ }
      // 未填 target 时不传 interface：让后端按当前工程 MCU 自动映射 OpenOCD interface/target
      const r = await ctx.probeStart({
        ...(target.trim() ? { interface: iface, target: target.trim() } : {}),
        speed: Number(speed) || 1000,
        force: true,
      });
      ctx.toast(r.ok ? '探针已连接' : (r.error || '连接探针失败'));
    } finally { setBusy(false); }
  };

  const ctrl = async (action: 'halt' | 'resume' | 'reset_run' | 'reset_halt') => {
    const r = await ctx.probeControl(action);
    if (!r.ok) { ctx.toast(r.error || '操作失败'); return; }
    ctx.toast(action === 'halt' ? '内核已暂停' : action === 'resume' ? '内核已恢复运行' : action === 'reset_halt' ? '已复位并暂停' : '已复位并运行');
  };

  return (
    <div className="ui-card px-3.5 py-2.5 shrink-0">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 min-w-0 mr-1">
          <span className="w-8 h-8 rounded-[9px] bg-[#f5f7fa] border border-black/[0.055] flex items-center justify-center shrink-0 text-ink/75">
            <IconChip size={15} />
          </span>
          <div className="leading-tight min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[12px] font-semibold">目标探针</span>
              <span className={`chip ${ready ? 'bg-[#34c759]/10 text-[#1d8f3f]' : probe.running ? 'bg-[#ff9f0a]/10 text-[#b06a00]' : 'bg-black/[0.045] text-subink'}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${ready ? 'bg-[#34c759] pulse-dot' : probe.running ? 'bg-[#ff9f0a]' : 'bg-subink/40'}`} />
                {ready ? '已连接' : probe.running ? '连接中' : '未连接'}
              </span>
            </div>
            <div
              className={`text-[9.5px] truncate mt-0.5 max-w-[420px] ${!ready && !target.trim() && plan && !plan.ok ? 'text-[#b06a00]' : 'text-subink/70'}`}
              title={ready ? (probe.config?.source || '') : (plan?.error || '')}
            >
              {ready
                ? `${probe.config?.source || 'OpenOCD'}${probe.version ? ' · ' + probe.version.slice(0, 36) : ''}`
                : target.trim()
                  ? `将使用手动填写的 target：${target.trim()}`
                  : plan === null
                    ? '正在检查本机 OpenOCD 配置与芯片 target 映射…'
                    : plan.ok
                      ? `已识别：${plan.config?.source || 'OpenOCD 配置'}`
                      : `未识别到 OpenOCD 配置：${plan.error || '缺少 target 脚本'}（可手动填写 target 或放 openocd.cfg）`}
            </div>
          </div>
        </div>

        {!ready ? (
          <>
            <select
              className="field !w-auto !py-1 !px-2 !text-[10.5px] font-mono shrink-0"
              value={iface}
              onChange={(e) => setIface(e.target.value)}
              disabled={probe.running}
              title="OpenOCD 调试接口"
            >
              <option value="stlink">stlink</option>
              <option value="cmsis-dap">cmsis-dap</option>
              <option value="jlink">jlink</option>
              <option value="stlink-dap">stlink-dap</option>
            </select>
            <input
              className="field !w-[130px] !py-1 font-mono !text-[10.5px] shrink-0"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="target 自动"
              title="OpenOCD target 脚本（如 target/stm32f4x.cfg）；留空按工程 MCU 自动映射"
              disabled={probe.running}
            />
            <input
              className="field !w-[58px] !py-1 font-mono !text-[10.5px] shrink-0"
              value={speed}
              onChange={(e) => setSpeed(e.target.value)}
              title="SWD/JTAG 速率 kHz"
              disabled={probe.running}
            />
            <button className="btn-primary !py-1.5 !px-3 !text-[11px] ml-auto shrink-0" disabled={busy || probe.running} onClick={() => void connect()}>
              {busy || probe.running ? '连接中…' : '连接目标'}
            </button>
          </>
        ) : (
          <div className="flex items-center gap-1.5 ml-auto flex-wrap">
            {showControl && (
              <>
                <button className="btn-soft !py-1 !px-2 !text-[10.5px]" onClick={() => void ctrl('halt')} title="暂停内核（halt）"><IconPause size={10} />暂停</button>
                <button className="btn-soft !py-1 !px-2 !text-[10.5px]" onClick={() => void ctrl('resume')} title="恢复运行（resume）"><IconPlay size={10} />运行</button>
                <button className="btn-soft !py-1 !px-2 !text-[10.5px]" onClick={() => void ctrl('reset_run')} title="复位并运行（reset run）"><IconRefresh size={10} />复位</button>
              </>
            )}
            <button className="btn-ghost !py-1 !px-2 !text-[10.5px] !text-bad hover:!bg-[#ff3b30]/[0.07]" onClick={() => void ctx.probeStop()}>断开</button>
          </div>
        )}
      </div>

      {(probe.error || probe.hint) && (
        <div className="mt-2 rounded-lg px-2.5 py-1.5 border border-[#ff9f0a]/25 bg-[#ff9f0a]/[0.06] text-[10px] leading-relaxed text-[#8a5200]">
          {probe.error && <div className="font-medium break-all">连接提示：{probe.error}</div>}
          {probe.hint && <div className="text-[#8a5200]/80 mt-0.5 break-all">{probe.hint}</div>}
        </div>
      )}
    </div>
  );
}

/** 小徽标：数值标签 */
export function StatPill({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'blue' | 'green' | 'orange' }) {
  const cls = tone === 'green' ? 'text-[#1d8f3f]' : tone === 'orange' ? 'text-[#b06a00]' : tone === 'blue' ? 'text-accent' : 'text-ink';
  return (
    <span className="ui-card-soft inline-flex items-center gap-1.5 px-2.5 py-1 text-[10.5px]">
      <span className="text-subink/70">{label}</span>
      <span className={`font-semibold mono-num ${cls}`}>{value}</span>
    </span>
  );
}
