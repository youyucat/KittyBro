import React from 'react';
import type { EmbedCtx, MainView } from '../lib/types';
import { SkillsTab } from './ContextPane';
import SerialPanel from './SerialPanel';
import ProjectPage from './ProjectPage';
import BuildPage from './BuildPage';
import DebugWorkbench from './DebugWorkbench';
import { IconFolder, IconUsb, IconHammer, IconBook, IconScope } from './Icons';

type PageKind = 'project' | 'device' | 'build' | 'skills' | 'debug';

const META: Record<PageKind, { title: string; subtitle: string; scroll: boolean; icon: React.ReactNode }> = {
  project: {
    title: '工程', subtitle: '工程信息、识别结果与产物；编译 / 烧录 / 串口配置分别在「构建」「串口」页', scroll: true,
    icon: <IconFolder size={18} />,
  },
  device: {
    title: '串口', subtitle: '串口观测与日志：时间戳、HEX 收发、过滤、暂停、发送历史与字节统计', scroll: false,
    icon: <IconUsb size={18} />,
  },
  build: {
    title: '构建', subtitle: '自选编译工具与烧录工具（LINK），默认按工程与本机环境自动识别', scroll: false,
    icon: <IconHammer size={18} />,
  },
  skills: {
    title: '技能', subtitle: '当前工程的 AGENTS.md、ai/contract.md 与可用技能', scroll: true,
    icon: <IconBook size={18} />,
  },
  debug: {
    title: '调试', subtitle: '示波器 / 内存访问 / RTT / 调试脚本库，共用同一个探针会话；模型可在对话中直接调用对应工具', scroll: false,
    icon: <IconScope size={18} />,
  },
};

export default function WorkspacePage({ ctx, kind }: { ctx: EmbedCtx; kind: MainView }) {
  const isDebug = kind === 'scope' || kind === 'memory' || kind === 'rtt' || kind === 'scripts';
  const k: PageKind = isDebug
    ? 'debug'
    : ((['project', 'device', 'build', 'skills'].includes(kind) ? kind : 'project') as PageKind);
  const meta = META[k];
  const debugTab = (kind === 'memory' || kind === 'rtt' || kind === 'scripts') ? kind : 'scope';
  return (
    <div className="flex-1 min-w-0 min-h-0 bg-white border-t border-black/[0.055] rounded-tl-[20px] rounded-tr-[20px] flex flex-col shadow-[0_-1px_0_rgba(0,0,0,0.02)]">
      <div className="mx-auto max-w-[1020px] w-full px-8 pt-6 flex-1 min-h-0 flex flex-col">
        <div className="shrink-0 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 rounded-[12px] bg-[#f5f7fa] border border-black/[0.055] text-ink/75 flex items-center justify-center shrink-0">
              {meta.icon}
            </span>
            <div className="min-w-0">
              <h1 className="text-[21px] font-semibold tracking-[-0.025em] leading-tight">{meta.title}</h1>
              <p className="mt-0.5 text-[12px] text-subink truncate">{meta.subtitle}</p>
            </div>
          </div>
          {ctx.project && (
            <span className="chip bg-black/[0.035] text-subink border border-black/[0.05] shrink-0 max-w-[280px]">
              <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
              <span className="truncate">{ctx.project.name}{ctx.project.mcu ? ` · ${ctx.project.mcu}` : ''}</span>
            </span>
          )}
        </div>
        {meta.scroll ? (
          <div className="flex-1 min-h-0 overflow-y-auto scroll-area mt-4 -mx-3 pb-6">
            {k === 'project' && <ProjectPage ctx={ctx} />}
            {k === 'skills' && <SkillsTab ctx={ctx} />}
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex flex-col mt-4 -mx-3">
            {k === 'device' && <SerialPanel ctx={ctx} />}
            {k === 'build' && <BuildPage ctx={ctx} />}
            {k === 'debug' && <DebugWorkbench ctx={ctx} tab={debugTab} />}
          </div>
        )}
      </div>
    </div>
  );
}
