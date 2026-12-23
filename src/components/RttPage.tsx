import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EmbedCtx } from '../lib/types';
import { fmtClock } from '../lib/toolMeta';
import { extractNumber, fmtByteCount, fmtValue } from '../lib/wave';
import { LineChart } from './Chart';
import { StatPill } from './DebugCommon';
import { IconPlay, IconRefresh, IconRtt, IconSend, IconStop, IconTrash } from './Icons';

export default function RttPage({ ctx }: { ctx: EmbedCtx }) {
  const { rtt, rttLines, probe } = ctx;
  const [address, setAddress] = useState('');
  const [size, setSize] = useState('0x400');
  const [outCh, setOutCh] = useState(0);
  const [inCh, setInCh] = useState(1);
  const [mode, setMode] = useState<'auto' | 'openocd' | 'software'>('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [input, setInput] = useState('');
  const [eol, setEol] = useState('lf');
  const [showWave, setShowWave] = useState(true);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!autoScroll) return;
    const raf = requestAnimationFrame(() => {
      const el = logRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [rttLines.length, autoScroll]);

  const doStart = async () => {
    if (busy) return;
    setBusy(true); setError(''); setHint('');
    try {
      const sizeNum = /^0x/i.test(size.trim()) ? parseInt(size.trim(), 16) : Number(size);
      const r = await ctx.rttStart({
        address: address.trim() || undefined,
        size: Number.isFinite(sizeNum) && sizeNum > 0 ? sizeNum : undefined,
        channel: outCh,
        write_channel: inCh,
        mode,
        auto_scan: true,
      });
      if (!r.ok) {
        setError(r.error || '启动 RTT 失败');
        if (r.hint) setHint(r.hint);
        ctx.toast(r.error || '启动 RTT 失败');
      } else {
        ctx.toast(r.note ? 'RTT 已启动（已切换为软件轮询模式）' : 'RTT 已启动');
      }
    } finally { setBusy(false); }
  };
  const doStop = async () => {
    await ctx.rttStop();
    ctx.toast('RTT 已停止');
  };
  const doSend = async () => {
    const t = input;
    if (!t.trim()) return;
    setInput('');
    await ctx.rttWrite(t, eol);
  };

  const shownLines = rttLines.slice(-500);

  /* 从 RTT 日志行中解析数字，形成数值波形（可视化） */
  const wave = useMemo(() => {
    const pts: { t: number; v: number }[] = [];
    for (const l of rttLines) {
      if (l.dir !== 'rx') continue;
      const v = extractNumber(l.text);
      if (v !== null) pts.push({ t: l.ts, v });
    }
    const tail = pts.slice(-400);
    if (!tail.length) return null;
    let min = Infinity, max = -Infinity;
    for (const p of tail) { if (p.v < min) min = p.v; if (p.v > max) max = p.v; }
    const span = Math.max(1000, tail[tail.length - 1].t - tail[0].t + 200);
    return { points: tail, min, max, latest: tail[tail.length - 1].v, span };
  }, [rttLines]);

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-y-auto scroll-area pb-1">
      {/* RTT 控制 */}
      <div className="ui-card p-3.5 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 mr-1">
            <span className="w-8 h-8 rounded-[9px] bg-[#f5f7fa] border border-black/[0.055] flex items-center justify-center text-ink/75 shrink-0"><IconRtt size={15} /></span>
            <div className="leading-tight">
              <div className="flex items-center gap-1.5">
                <h3 className="text-[13px] font-semibold">SEGGER RTT 读写通道</h3>
                <span className={`chip ${rtt.running ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-black/[0.045] text-subink'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${rtt.running ? 'bg-[#34c759] pulse-dot' : 'bg-subink/40'}`} />
                  {rtt.running ? '运行中' : '未启动'}
                </span>
                {rtt.running && <span className="chip bg-accent/10 text-accent">{rtt.modeLabel || rtt.mode}</span>}
              </div>
              <div className="text-[9.5px] text-subink/70 mt-0.5">
                {rtt.running
                  ? `${rtt.address || ''}${rtt.addressSource ? ' · ' + rtt.addressSource : ''} · 轮询读取 RAM 环形缓冲，双向收发`
                  : '免串口日志：从 ELF 的 _SEGGER_RTT 符号或 RAM 扫描定位控制块，支持日志输出与下行输入'}
              </div>
            </div>
          </div>

          {!rtt.running ? (
            <div className="flex flex-wrap items-center gap-1.5 ml-auto">
              <input
                className="field !w-[150px] !py-1 !px-2 font-mono !text-[10.5px]"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="控制块地址（自动）"
                title="留空：优先从 ELF 符号 _SEGGER_RTT 定位，失败则扫描 RAM 中的 SEGGER RTT 标识"
              />
              <input
                className="field !w-[62px] !py-1 !px-2 font-mono !text-[10.5px]"
                value={size}
                onChange={(e) => setSize(e.target.value)}
                title="OpenOCD 内置 RTT 搜索大小（默认 0x400）"
              />
              <label className="flex items-center gap-1 text-[10px] text-subink">输出
                <select className="field !w-auto !py-1 !px-1.5 !text-[10.5px] font-mono" value={outCh} onChange={(e) => setOutCh(Number(e.target.value))}>
                  {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-1 text-[10px] text-subink">输入
                <select className="field !w-auto !py-1 !px-1.5 !text-[10.5px] font-mono" value={inCh} onChange={(e) => setInCh(Number(e.target.value))}>
                  {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <select className="field !w-auto !py-1 !px-2 !text-[10.5px]" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)} title="RTT 后端模式">
                <option value="auto">自动</option>
                <option value="software">软件轮询</option>
                <option value="openocd">OpenOCD 内置</option>
              </select>
              <button className="btn-primary !py-1.5 !px-3 !text-[11px] shrink-0" disabled={busy || probe.running} onClick={() => void doStart()}>
                {busy ? <><span className="spinner" />启动中…</> : <><IconPlay size={11} />{probe.running ? '连接探针中…' : '启动 RTT'}</>}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 ml-auto">
              {rtt.channels.map((c) => (
                <span key={c.index} className="chip bg-white border border-black/[0.07] text-subink">
                  通道 {c.index}
                  <span className="text-[#1d8f3f] mono-num">↑{c.up}B</span>
                  <span className="text-[#7a3fb0] mono-num">↓{c.down}B</span>
                </span>
              ))}
              <button className="btn-soft !py-1 !px-2 !text-[10.5px]" onClick={() => void ctx.rttClear()}><IconTrash size={10} />清空</button>
              <button className="btn-danger !py-1 !px-2 !text-[10.5px]" onClick={() => void doStop()}><IconStop size={10} />停止 RTT</button>
            </div>
          )}
        </div>

        {(error || hint || rtt.error || rtt.hint) && (
          <div className="mt-2 rounded-lg px-2.5 py-1.5 border border-[#ff9f0a]/25 bg-[#ff9f0a]/[0.06] text-[10px] leading-relaxed text-[#8a5200]">
            {(error || rtt.error) && <div className="font-medium break-all">启动提示：{error || rtt.error}</div>}
            {(hint || rtt.hint) && <div className="text-[#8a5200]/80 mt-0.5 break-all">{hint || rtt.hint}</div>}
          </div>
        )}

        {rtt.running && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <StatPill label="输出通道" value={`CH ${rtt.channel ?? 0}`} tone="blue" />
            <StatPill label="输入通道" value={`CH ${rtt.writeChannel ?? 1}`} tone="blue" />
            <StatPill label="接收" value={fmtByteCount(rtt.bytesRx)} tone="green" />
            <StatPill label="发送" value={fmtByteCount(rtt.bytesTx)} />
            <StatPill label="日志行" value={rttLines.length} />
            <span className="text-[9.5px] text-subink/55 ml-auto">日志缓冲最近 {rtt.buffered ?? rttLines.length} 行；高频输出时请降低日志量或增大 RTT 上行缓冲</span>
          </div>
        )}
      </div>

      {/* 控制台 + 输入 */}
      <div className="ui-card flex-1 min-h-[240px] flex flex-col overflow-hidden !rounded-[14px]">
        <div className="shrink-0 flex items-center gap-3 px-3.5 py-2 bg-[#f7f8fa] border-b border-black/[0.05]">
          <span className="inline-flex items-center gap-1.5">
            <i className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]" />
            <i className="w-2.5 h-2.5 rounded-full bg-[#febc2e]" />
            <i className="w-2.5 h-2.5 rounded-full bg-[#28c840]" />
          </span>
          <span className="text-[10px] font-medium text-subink/70 font-mono tracking-wide">
            RTT MONITOR{rtt.running ? ` · CH ${rtt.channel ?? 0}` : ''}
          </span>
          <label className="ml-auto flex items-center gap-1.5 text-[10px] text-subink cursor-pointer">
            <input type="checkbox" className="accent-[#0071e3]" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />自动滚动
          </label>
          <span className="text-[9.5px] text-subink/50 mono-num">{rttLines.length} 行</span>
        </div>

        <div ref={logRef} className="flex-1 min-h-[150px] overflow-y-auto scroll-area bg-[#0f1217] p-3 font-mono text-[10.5px] leading-[1.65]">
          {shownLines.length === 0 ? (
            <div className="h-full min-h-[140px] flex flex-col items-center justify-center text-center text-white/35 font-sans px-4">
              <IconRtt size={22} className="opacity-60" />
              <div className="mt-2 text-[11px]">{rtt.running ? '等待目标 RTT 输出…（固件里调用 SEGGER_RTT_WriteString / SEGGER_RTT_printf）' : '启动 RTT 后这里实时显示目标日志；也可向输入通道发送命令'}</div>
              {!rtt.running && <div className="mt-1 text-[10px] text-white/25">需要 ELF 含 _SEGGER_RTT 符号（或手动填控制块地址），并由上方探针连接目标</div>}
            </div>
          ) : (
            shownLines.map((l, i) => (
              <div key={`${l.ts}-${i}`} className="flex gap-2 items-start hover:bg-white/[0.04] rounded px-1 py-[1px]">
                <span className="text-white/30 shrink-0 select-none mono-num">{fmtClock(l.ts, true).slice(0, 12)}</span>
                <span className={`shrink-0 select-none font-semibold ${l.dir === 'tx' ? 'text-[#c58af9]' : 'text-[#64d2ff]'}`}>
                  {l.dir === 'tx' ? 'TX' : 'RX'}{l.channel !== undefined ? l.channel : ''}
                </span>
                <span className={`break-all whitespace-pre-wrap min-w-0 select-text ${l.dir === 'tx' ? 'text-[#e2ccff]' : 'text-white/90'}`}>{l.text}</span>
              </div>
            ))
          )}
        </div>

        <div className="shrink-0 border-t border-black/[0.05] px-3 py-2 bg-white">
          <div className="flex items-center gap-1.5">
            <input
              className="field flex-1 min-w-0 font-mono !text-[11px]"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void doSend(); } }}
              placeholder={rtt.running ? `向 RTT 下行通道 ${rtt.writeChannel ?? 1} 发送一行（如 help / 命令）` : 'RTT 未启动'}
              disabled={!rtt.running}
            />
            <select className="field !w-auto !py-1.5 !px-2 !text-[10.5px] shrink-0" value={eol} onChange={(e) => setEol(e.target.value)} disabled={!rtt.running} title="发送行尾">
              <option value="lf">{'LF (\\n)'}</option>
              <option value="crlf">{'CRLF (\\r\\n)'}</option>
              <option value="cr">CR</option>
              <option value="none">无行尾</option>
            </select>
            <button className="btn-soft !py-1.5 !px-3 !text-[11px] shrink-0" disabled={!rtt.running || !input.trim()} onClick={() => void doSend()}><IconSend size={11} />发送</button>
          </div>
          <div className="mt-1.5 text-[9.5px] text-subink/55 truncate">
            {rtt.running
              ? `下行通道 ${rtt.writeChannel ?? 1} 写入由软件轮询直接写入目标 RAM 环形缓冲（固件需配置 Down Buffer 并读取）；写入会改变目标行为。`
              : 'RTT（Real Time Transfer）通过调试探针访问目标内存，不占用 UART 串口，速度远高于串口。'}
          </div>
        </div>
      </div>

      {/* 可视化：RTT 数值波形 */}
      <div className="ui-card p-3.5 shrink-0">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <h3 className="section-title">RTT 数值可视化</h3>
            <span className="text-[10px] text-subink/55">自动解析 RTT 日志行中的第一个数字（如 temp=25 / 原始数字）绘制实时波形</span>
          </div>
          <div className="flex items-center gap-1.5">
            {wave && (
              <>
                <StatPill label="最新" value={fmtValue(wave.latest)} tone="blue" />
                <StatPill label="范围" value={`${fmtValue(wave.min)} ~ ${fmtValue(wave.max)}`} />
                <StatPill label="点数" value={wave.points.length} />
              </>
            )}
            <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => setShowWave((v) => !v)}><IconRefresh size={10} />{showWave ? '隐藏' : '显示'}</button>
          </div>
        </div>
        {showWave && (
          <LineChart
            series={wave ? [{ key: 'rtt', name: 'RTT', color: '#0071e3', points: wave.points }] : []}
            windowMs={wave ? wave.span : 10000}
            height={170}
            emptyHint={'RTT 收到带数字的日志后，这里实时绘制数值波形（如 SEGGER_RTT_printf(0, "%d\\n", adc_val)）'}
          />
        )}
      </div>
    </div>
  );
}
