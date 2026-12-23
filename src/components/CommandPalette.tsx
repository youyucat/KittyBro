import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EmbedCtx } from '../lib/types';
import { fmtRelative } from '../lib/toolMeta';
import {
  IconSearch, IconPlus, IconFolder, IconHammer, IconUsb, IconBook, IconPlugin, IconChip,
  IconShield, IconStop, IconRefresh, IconTrash, IconPlay, IconActivity, IconChevronRight,
  IconScope, IconMemory, IconRtt, IconGit,
} from './Icons';

type PaletteMode = 'commands' | 'shortcuts';

interface Cmd {
  id: string;
  group: string;
  title: string;
  desc?: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
}

const SHORTCUTS: [string, string][] = [
  ['Ctrl K', '打开命令面板'],
  ['Ctrl N', '新建会话（空白会话自动复用）'],
  ['Ctrl B', '折叠 / 展开侧栏'],
  ['Ctrl 1 … 7', '切换页面：对话 / 工程 / 串口 / 构建 / 调试 / 技能 / 插件与技能'],
  ['调试页标签', '示波器 / 内存 / RTT 三个调试工具共用同一个探针连接'],
  ['Ctrl /', '聚焦输入框'],
  ['/', '输入框开头：命令菜单（/verify /clear /new /build /device …）'],
  ['@', '输入框中：引用工程文件（↑↓ 选择，Enter 确认）'],
  ['↑', '输入框为空时：召回上一条提问进行编辑重发'],
  ['Enter', '发送（Shift+Enter 换行；中文输入法组合中不会误发送）'],
  ['↑ ↓ / Enter / Esc', '命令面板、/ 命令、@ 文件、弹出菜单内选择 / 确认 / 关闭'],
  ['?', '非输入状态：打开本快捷键面板'],
  ['双击会话标题', '重命名会话（也可通过右键 / ⋮ 菜单）'],
  ['拖动侧栏边缘', '调整侧栏宽度（双击复位）'],
  ['右键会话或工程行', '打开操作菜单（置顶 / 复制 / 归档 / 删除等）'],
];

export default function CommandPalette({ open, mode: initialMode, onClose, ctx }: {
  open: boolean;
  mode: PaletteMode;
  onClose: () => void;
  ctx: EmbedCtx;
}) {
  const [mode, setMode] = useState<PaletteMode>(initialMode);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setQuery('');
    setActive(0);
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open, initialMode]);

  const commands = useMemo<Cmd[]>(() => {
    const perms = (ctx.agentCfg && ctx.agentCfg.permission) || 'safe';
    const list: Cmd[] = [
      {
        id: 'focus-composer', group: '操作', title: '聚焦输入框', desc: '回到对话页并把光标放进输入框', shortcut: 'Ctrl /',
        icon: <IconActivity size={14} />,
        run: () => { ctx.setView('agent'); window.dispatchEvent(new CustomEvent('ea:focus-composer')); },
      },
      {
        id: 'new-session', group: '操作', title: '新建会话', desc: '新建空白会话并回到对话', shortcut: 'Ctrl N',
        icon: <IconPlus size={14} />, run: () => { void ctx.newSession(); },
      },
      {
        id: 'stop', group: '操作', title: '停止当前生成', desc: '中止正在运行的 Agent', shortcut: 'Esc（运行中）',
        icon: <IconStop size={14} />, disabled: !ctx.running, run: () => { void ctx.stopAgent(); },
      },
      {
        id: 'clear', group: '操作', title: '清空当前会话…', desc: '清除当前会话的全部消息与工具记录', danger: true,
        icon: <IconTrash size={14} />, run: () => { window.dispatchEvent(new CustomEvent('ea:request-clear')); },
      },
      {
        id: 'view-agent', group: '页面', title: '对话', desc: '与模型对话；工具由模型调用并直接展示结果', shortcut: 'Ctrl 1', icon: <IconActivity size={14} />,
        run: () => ctx.setView('agent'),
      },
      {
        id: 'view-project', group: '页面', title: '工程', desc: '工程信息、识别结果与产物', shortcut: 'Ctrl 2', icon: <IconFolder size={14} />,
        run: () => ctx.setView('project'),
      },
      {
        id: 'view-device', group: '页面', title: '串口', desc: '串口观测、HEX 收发与日志', shortcut: 'Ctrl 3', icon: <IconUsb size={14} />,
        run: () => ctx.setView('device'),
      },
      {
        id: 'view-build', group: '页面', title: '构建', desc: '自选编译工具 / 烧录工具（LINK）并编译烧录', shortcut: 'Ctrl 4', icon: <IconHammer size={14} />,
        run: () => ctx.setView('build'),
      },
      {
        id: 'view-scope', group: '页面', title: '调试 · 示波器', desc: '实时波形：目标变量 / 串口数值 / 演示信号', shortcut: 'Ctrl 5', icon: <IconScope size={14} />,
        run: () => ctx.setView('scope'),
      },
      {
        id: 'view-memory', group: '页面', title: '调试 · 内存', desc: '内存 HEX 读写、内核寄存器、实时变量观测', icon: <IconMemory size={14} />,
        run: () => ctx.setView('memory'),
      },
      {
        id: 'view-rtt', group: '页面', title: '调试 · RTT', desc: 'SEGGER RTT 日志读取、下行输入与数值可视化', icon: <IconRtt size={14} />,
        run: () => ctx.setView('rtt'),
      },
      {
        id: 'view-scripts', group: '页面', title: '调试 · 脚本库', desc: 'GDB / pyOCD / OpenOCD / J-Link / 串口调试脚本', icon: <IconBook size={14} />,
        run: () => ctx.setView('scripts'),
      },
      {
        id: 'view-skills', group: '页面', title: '技能', desc: 'AGENTS.md / 契约 / 技能内容', shortcut: 'Ctrl 6', icon: <IconBook size={14} />,
        run: () => ctx.setView('skills'),
      },
      {
        id: 'view-plugins', group: '页面', title: '插件与技能', desc: '全部内置技能与工具能力', shortcut: 'Ctrl 7', icon: <IconPlugin size={14} />,
        run: () => ctx.setView('plugins'),
      },
      {
        id: 'import', group: '工程', title: '导入工程…', desc: '选择嵌入式工程目录并识别', icon: <IconFolder size={14} />,
        run: () => { void ctx.openProject(); },
      },
      {
        id: 'clone', group: '工程', title: '克隆 Git / GitHub 仓库…', desc: '输入仓库地址，克隆到文档目录并自动识别嵌入式工程', icon: <IconGit size={14} />,
        run: () => { ctx.openCloneDialog(); },
      },
      {
        id: 'compact', group: '操作', title: '压缩上下文为会话摘要', desc: '把当前会话要点写入长期跨轮记忆，释放上下文', icon: <IconBook size={14} />,
        disabled: !ctx.session || ctx.running, run: () => { void ctx.compactSession(); },
      },
      {
        id: 'redetect', group: '工程', title: '重新识别当前工程', desc: '重新扫描工程类型、MCU 与工具链', icon: <IconRefresh size={14} />,
        disabled: !ctx.project, run: () => { void ctx.redetectProject(); },
      },
      {
        id: 'refresh', group: '工程', title: '刷新工程与产物', desc: '重新扫描构建产物与状态', icon: <IconRefresh size={14} />,
        disabled: !ctx.project, run: () => { void ctx.refreshProject(); },
      },
      {
        id: 'protocol', group: '工程', title: '生成通用协议模板到工程', desc: '写入 AGENTS.md、ai/contract.md 与内置技能', icon: <IconBook size={14} />,
        disabled: !ctx.project, run: () => { void ctx.initProtocol(false); },
      },
      {
        id: 'model', group: '设置', title: '切换模型 / API 设置', desc: '选择模型或修改 Base URL / API Key',
        icon: <IconChip size={14} />,
        run: () => { ctx.setView('agent'); setTimeout(() => ctx.openModelMenu(), 80); },
      },
      {
        id: 'perm-safe', group: '设置', title: '权限：安全模式', desc: '高风险操作需要确认', icon: <IconShield size={14} />,
        disabled: perms === 'safe', run: () => { void ctx.saveAgentConfig({ permission: 'safe' }, '权限已切换：安全模式'); },
      },
      {
        id: 'perm-full', group: '设置', title: '权限：允许完全访问', desc: '所有工具自动执行（谨慎）', icon: <IconShield size={14} />,
        disabled: perms === 'full', run: () => { void ctx.saveAgentConfig({ permission: 'full' }, '权限已切换：允许完全访问'); },
      },
      {
        id: 'perm-readonly', group: '设置', title: '权限：只读模式', desc: '禁止写工程、构建、串口等操作', icon: <IconShield size={14} />,
        disabled: perms === 'readonly', run: () => { void ctx.saveAgentConfig({ permission: 'readonly' }, '权限已切换：只读模式'); },
      },
      {
        id: 'toggle-sidebar', group: '设置', title: '折叠 / 展开侧栏', shortcut: 'Ctrl B', icon: <IconActivity size={14} />,
        run: () => { window.dispatchEvent(new CustomEvent('ea:toggle-sidebar')); },
      },
      {
        id: 'shortcuts', group: '设置', title: '键盘快捷键…', desc: '查看全部键盘操作', shortcut: '?', icon: <IconBook size={14} />,
        run: () => { setMode('shortcuts'); setQuery(''); setActive(0); },
      },
    ];
    ctx.sessions.slice(0, 8).forEach((s) => {
      list.push({
        id: `session-${s.id}`, group: '会话', title: `跳转到会话：${s.title}`,
        desc: `${s.pinned ? '已置顶 · ' : ''}${s.messageCount} 条消息 · ${fmtRelative(s.updatedAt)}`,
        icon: <IconPlay size={14} />,
        run: () => { void ctx.selectSession(s.id); },
      });
    });
    ctx.recent.filter((r) => !ctx.project || r.dir !== ctx.project.dir).slice(0, 5).forEach((r) => {
      list.push({
        id: `project-${r.dir}`, group: '最近工程', title: `打开最近工程：${r.name}`,
        desc: `${r.kindLabel}${r.mcu ? ' · ' + r.mcu : ''} · ${r.dir}`,
        icon: <IconFolder size={14} />,
        run: () => { void ctx.openRecent(r.dir); },
      });
    });
    return list;
  }, [ctx]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!q) return commands.filter((c) => c.group !== '会话' || c.id === 'focus-composer').slice(0, 60);
    return commands.filter((c) => `${c.title} ${c.desc || ''} ${c.group}`.toLowerCase().includes(q)).slice(0, 40);
  }, [commands, q]);

  useEffect(() => {
    if (active >= filtered.length) setActive(0);
  }, [filtered.length, active]);

  useEffect(() => {
    if (!open || mode !== 'commands') return;
    const el = listRef.current?.querySelector(`[data-idx="${active}"]`);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }, [active, open, mode]);

  if (!open) return null;

  const execute = (c: Cmd | undefined) => {
    if (!c || c.disabled) return;
    if (c.id === 'shortcuts') { c.run(); return; }
    onClose();
    setTimeout(() => c.run(), 0);
  };

  const groups: { label: string; items: Cmd[] }[] = [];
  for (const c of filtered) {
    const g = groups.find((x) => x.label === c.group);
    if (g) g.items.push(c); else groups.push({ label: c.group, items: [c] });
  }
  let flatIdx = -1;

  return (
    <div className="fixed inset-0 z-[110] bg-black/25 backdrop-blur-[2px] flex items-start justify-center pt-[12vh] px-4" onMouseDown={onClose}>
      <div
        className="w-[620px] max-w-[94vw] rounded-[18px] bg-white border border-black/[0.08] shadow-float overflow-hidden event-enter"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {mode === 'shortcuts' ? (
          <div>
            <div className="px-4 py-3 border-b border-black/[0.05] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-[7px] bg-accent/10 text-accent flex items-center justify-center"><IconBook size={13} /></span>
                <span className="text-[13px] font-semibold">键盘快捷键</span>
                <span className="text-[10px] text-subink/60">对齐顶级 Agent 工具的操作方式</span>
              </div>
              <button className="btn-ghost !px-2 !py-1 !text-[10.5px]" onClick={() => { setMode('commands'); setQuery(''); setActive(0); setTimeout(() => inputRef.current?.focus(), 20); }}>
                返回命令面板
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto scroll-area p-2">
              {SHORTCUTS.map(([keys, desc]) => (
                <div key={keys} className="flex items-center gap-3 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.03]">
                  <span className="w-[150px] shrink-0 flex justify-end">
                    <span className="kbd !text-[10px] !py-[2px] whitespace-nowrap">{keys}</span>
                  </span>
                  <span className="text-[11.5px] text-ink/85 leading-snug">{desc}</span>
                </div>
              ))}
            </div>
            <div className="px-4 py-2.5 border-t border-black/[0.05] flex items-center justify-between text-[10px] text-subink/60">
              <span>Esc 关闭</span>
              <span>输入框内支持中文输入法安全发送、/ 命令与 @ 文件引用</span>
            </div>
          </div>
        ) : (
          <div>
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-black/[0.055]">
              <IconSearch size={15} className="text-subink/55 shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => { setQuery(e.target.value); setActive(0); }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'ArrowDown') { e.preventDefault(); if (filtered.length) setActive((a) => (a + 1) % filtered.length); }
                  else if (e.key === 'ArrowUp') { e.preventDefault(); if (filtered.length) setActive((a) => (a - 1 + filtered.length) % filtered.length); }
                  else if (e.key === 'Enter') { e.preventDefault(); execute(filtered[active]); }
                  else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
                  else if (e.key === 'Tab') { e.preventDefault(); }
                }}
                placeholder="输入命令，搜索页面、会话、工程或设置…"
                className="flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-subink/45 select-text"
              />
              <span className="kbd shrink-0">Esc</span>
            </div>
            <div ref={listRef} className="max-h-[54vh] overflow-y-auto scroll-area p-1.5">
              {filtered.length === 0 ? (
                <div className="py-10 text-center text-[12px] text-subink/65">没有匹配「{query}」的命令</div>
              ) : groups.map((g) => (
                <div key={g.label} className="mb-1">
                  <div className="px-2.5 pt-2 pb-1 text-[9.5px] font-semibold tracking-[0.1em] text-subink/50 uppercase">{g.label}</div>
                  {g.items.map((c) => {
                    flatIdx = filtered.indexOf(c);
                    const isActive = flatIdx === active;
                    return (
                      <button
                        key={c.id}
                        data-idx={flatIdx}
                        disabled={c.disabled}
                        onMouseEnter={() => setActive(flatIdx)}
                        onClick={() => execute(c)}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] text-left transition-colors ${
                          c.disabled ? 'opacity-40 cursor-not-allowed' : isActive ? 'bg-accent/[0.07]' : 'hover:bg-black/[0.035]'
                        }`}
                      >
                        <span className={`w-7 h-7 rounded-[8px] flex items-center justify-center shrink-0 border ${c.danger ? 'bg-[#ff3b30]/[0.07] text-[#d92c22] border-[#ff3b30]/15' : isActive ? 'bg-accent/10 text-accent border-accent/15' : 'bg-[#f5f7fa] text-ink/70 border-black/[0.05]'}`}>
                          {c.icon}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block text-[12.5px] font-medium truncate ${c.danger ? 'text-[#d92c22]' : 'text-ink'}`}>{c.title}</span>
                          {c.desc && <span className="block text-[10.5px] text-subink truncate mt-0.5">{c.desc}</span>}
                        </span>
                        {c.shortcut && <span className="kbd shrink-0">{c.shortcut}</span>}
                        {isActive && <IconChevronRight size={12} className="text-subink/40 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="px-4 py-2.5 border-t border-black/[0.055] flex items-center justify-between text-[10px] text-subink/60">
              <span className="inline-flex items-center gap-1.5">
                <span className="kbd">↑</span><span className="kbd">↓</span>选择
                <span className="kbd ml-1">Enter</span>执行
                <span className="kbd ml-1">Esc</span>关闭
              </span>
              <span className="inline-flex items-center gap-1.5"><span className="kbd">?</span>快捷键</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
