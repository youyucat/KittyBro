import React from 'react';
import type { EmbedCtx } from '../lib/types';
import { ProbeBar } from './DebugCommon';
import { FirmwareDebugSection } from './FirmwarePanels';
import ScopePage from './ScopePage';
import MemoryPage from './MemoryPage';
import RttPage from './RttPage';
import ScriptsPanel from './ScriptsPanel';
import { IconScope, IconMemory, IconRtt, IconBook } from './Icons';

type DebugTab = 'scope' | 'memory' | 'rtt' | 'scripts';

const TABS: { key: DebugTab; label: string; desc: string; icon: React.ReactNode }[] = [
  { key: 'scope', label: '示波器', desc: '实时波形与采样', icon: <IconScope size={13} /> },
  { key: 'memory', label: '内存', desc: '内存读写 / 寄存器 / 实时变量', icon: <IconMemory size={13} /> },
  { key: 'rtt', label: 'RTT', desc: 'RTT 日志与输入可视化', icon: <IconRtt size={13} /> },
  { key: 'scripts', label: '脚本', desc: 'GDB / pyOCD / OpenOCD / J-Link / 串口调试脚本库', icon: <IconBook size={13} /> },
];

/** 在线调试工作台：示波器 / 内存 / RTT / 脚本库；前三个共用同一个探针会话与连接配置 */
export default function DebugWorkbench({ ctx, tab }: { ctx: EmbedCtx; tab: DebugTab }) {
  return (
    <div className="flex-1 min-h-0 flex flex-col px-3 pb-3 gap-3">
      {tab !== 'scripts' && <ProbeBar ctx={ctx} />}
      {tab !== 'scripts' && <FirmwareDebugSection ctx={ctx} />}

      <div className="shrink-0 flex items-center gap-1.5 flex-wrap">
        <div className="inline-flex items-center gap-0.5 p-0.5 rounded-[12px] bg-black/[0.035] border border-black/[0.04]">
          {TABS.map((t) => {
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                onClick={() => ctx.setView(t.key)}
                title={`${t.label} · ${t.desc}`}
                className={`inline-flex items-center gap-1.5 rounded-[10px] px-3 py-[6px] text-[11.5px] font-medium transition-all ${
                  active
                    ? 'bg-white text-ink shadow-[0_1px_2px_rgba(0,0,0,0.05),0_3px_10px_rgba(0,0,0,0.04)] border border-black/[0.04]'
                    : 'text-subink hover:text-ink'
                }`}
              >
                <span className={active ? 'text-accent' : 'text-subink/70'}>{t.icon}</span>
                {t.label}
              </button>
            );
          })}
        </div>
        <span className="text-[10px] text-subink/55 ml-1">
          {tab === 'scripts' ? '内置常用嵌入式调试脚本，可复制或保存到工程 .embedagent/scripts 后直接运行' : '三个调试工具共用上方同一个探针连接，无需重复配置'}
        </span>
        <span className="ml-auto text-[10px] text-subink/55 hidden md:inline">
          {tab === 'scripts' ? '也可在「对话」里让模型调用 debug_script_list / debug_script_get' : '也可以直接在「对话」里让模型调用 watch_variables / target_* / rtt_* 工具'}
        </span>
      </div>

      {tab === 'scope' && <ScopePage ctx={ctx} />}
      {tab === 'memory' && <MemoryPage ctx={ctx} />}
      {tab === 'rtt' && <RttPage ctx={ctx} />}
      {tab === 'scripts' && <ScriptsPanel ctx={ctx} />}
    </div>
  );
}
