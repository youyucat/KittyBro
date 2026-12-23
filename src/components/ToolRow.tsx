import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentEvent, ChatMessage } from '../lib/types';
import { TOOL_META, toolLabel, argDigest, fmtClock, fmtDuration } from '../lib/toolMeta';
import {
  IconSparkles, IconFolder, IconFile, IconSearch, IconHammer, IconBox, IconUsb,
  IconPlug, IconSend, IconBook, IconTerminal, IconGear, IconActivity, IconCheck,
  IconChevronRight, IconChip, IconAlert, IconThink, IconQuestion, IconGit,
} from './Icons';
import { fileBadge, openFilePreview } from '../lib/fileTypes';

const TONE_CLS: Record<string, string> = {
  green: 'bg-[#34c759]/10 text-[#1d8f3f] border-[#34c759]/15',
  purple: 'bg-[#af52de]/10 text-[#8944ab] border-[#af52de]/15',
  orange: 'bg-[#ff9f0a]/[0.12] text-[#b06a00] border-[#ff9f0a]/15',
  blue: 'bg-accent/[0.08] text-accent border-accent/15',
  gray: 'bg-black/[0.045] text-subink border-black/[0.05]',
};

function toolIcon(icon: string | undefined, size = 12) {
  switch (icon) {
    case 'folder': return <IconFolder size={size} />;
    case 'file': return <IconFile size={size} />;
    case 'search': return <IconSearch size={size} />;
    case 'hammer': return <IconHammer size={size} />;
    case 'box': return <IconBox size={size} />;
    case 'inspect': return <IconChip size={size} />;
    case 'workspace': return <IconActivity size={size} />;
    case 'usb': return <IconUsb size={size} />;
    case 'plug': return <IconPlug size={size} />;
    case 'unplug': return <IconPlug size={size} />;
    case 'send': return <IconSend size={size} />;
    case 'list': return <IconTerminal size={size} />;
    case 'wait': return <IconActivity size={size} />;
    case 'book': return <IconBook size={size} />;
    case 'read': return <IconBook size={size} />;
    case 'guide': return <IconBook size={size} />;
    case 'question': return <IconQuestion size={size} />;
    case 'git': return <IconGit size={size} />;
    case 'protocol': return <IconGear size={size} />;
    default: return <IconTerminal size={size} />;
  }
}

export function AgentMark({ size = 20 }: { size?: number }) {
  return (
    <div className="shrink-0" style={{ width: size, height: size }}>
      <img src="./icon-transparent.png" alt="KittyBro" className="w-full h-full object-contain drop-shadow-[0_1px_2px_rgba(0,0,0,0.12)]" draggable={false} />
    </div>
  );
}

function renderInline(text: string, keyBase: string): React.ReactNode[] {
  const src = String(text || '');
  const out: React.ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*[^*\n]+\*)/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(<React.Fragment key={`${keyBase}t${i++}`}>{src.slice(last, m.index)}</React.Fragment>);
    const tok = m[0];
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      out.push(<strong key={`${keyBase}b${i++}`} className="font-semibold text-ink">{renderInline(tok.slice(2, -2), `${keyBase}b${i}`)}</strong>);
    } else if (tok.startsWith('~~') && tok.endsWith('~~') && tok.length > 4) {
      out.push(<del key={`${keyBase}d${i++}`} className="line-through text-subink/70">{tok.slice(2, -2)}</del>);
    } else if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      out.push(<code key={`${keyBase}c${i++}`} className="font-mono text-[0.9em] bg-black/[0.055] rounded-[5px] px-1 py-[1px] text-ink break-all [overflow-wrap:anywhere]">{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith('[')) {
      const lm = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      if (lm) out.push(<a key={`${keyBase}l${i++}`} href={lm[2]} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2 break-all">{lm[1]}</a>);
      else out.push(<React.Fragment key={`${keyBase}x${i++}`}>{tok}</React.Fragment>);
    } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
      out.push(<em key={`${keyBase}i${i++}`} className="italic">{tok.slice(1, -1)}</em>);
    } else {
      out.push(<React.Fragment key={`${keyBase}u${i++}`}>{tok}</React.Fragment>);
    }
    last = m.index + tok.length;
  }
  if (last < src.length) out.push(<React.Fragment key={`${keyBase}e`}>{src.slice(last)}</React.Fragment>);
  return out;
}

export function RichText({ text }: { text: string }) {
  return <>{renderInline(text, 'rt')}</>;
}

function splitTableRow(line: string): string[] {
  let s = String(line || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}
function isTableSep(line: string): boolean {
  const s = String(line || '').trim();
  return /\|/.test(s) && /^[\s|:-]+$/.test(s) && /-{2,}/.test(s);
}

/** 完整 Markdown 渲染：标题 / 表格 / 代码块 / 列表 / 引用 / 粗斜体 / 链接（无 HTML 注入） */
export function Markdown({ text }: { text: string }) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const els: React.ReactNode[] = [];
  let i = 0; let key = 0;
  const blockAt = (idx: number): boolean => {
    const l = lines[idx] || '';
    if (/^\s*```/.test(l)) return true;
    if (/^#{1,4}\s+/.test(l)) return true;
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) return true;
    if (/^\s*>\s?/.test(l)) return true;
    if (/^\s*[-*+]\s+/.test(l)) return true;
    if (/^\s*\d+[.)]\s+/.test(l)) return true;
    if (l.includes('|') && isTableSep(lines[idx + 1] || '')) return true;
    return false;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    // 代码块
    if (/^\s*```/.test(line)) {
      const lang = line.trim().slice(3).trim();
      i++;
      const buf: string[] = [];
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
      if (i < lines.length) i++;
      els.push(
        <pre key={key++} className="my-2 max-w-full overflow-x-auto scroll-area rounded-[10px] bg-[#1d1d1f] text-[#f5f5f7] px-3 py-2.5 text-[11.5px] leading-relaxed font-mono select-text whitespace-pre">
          {lang && <span className="block text-[9px] uppercase tracking-wider text-white/40 mb-1">{lang}</span>}
          <code>{buf.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    // 表格
    if (line.includes('|') && isTableSep(lines[i + 1] || '')) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitTableRow(lines[i])); i++; }
      els.push(
        <div key={key++} className="my-2 max-w-full overflow-x-auto scroll-area rounded-[10px] border border-black/[0.07]">
          <table className="w-full text-[12px] leading-relaxed border-collapse">
            <thead>
              <tr>{header.map((h, ci) => <th key={ci} className="border-b border-r border-black/[0.06] last:border-r-0 bg-black/[0.035] px-2.5 py-1.5 text-left font-semibold text-ink/90 whitespace-nowrap">{renderInline(h, `th${key}${ci}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} className="even:bg-black/[0.015]">
                  {header.map((_, ci) => <td key={ci} className="border-b border-r border-black/[0.055] last:border-r-0 last:border-b-0 px-2.5 py-1.5 align-top text-ink/85 break-words [overflow-wrap:anywhere]">{renderInline(r[ci] || '', `td${key}${ri}${ci}`)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    // 标题
    const hm = line.match(/^(#{1,4})\s+(.*)$/);
    if (hm) {
      const lvl = hm[1].length;
      const cls = lvl === 1 ? 'text-[17px] font-semibold mt-3 mb-1.5 tracking-[-0.02em]'
        : lvl === 2 ? 'text-[15.5px] font-semibold mt-3 mb-1.5 tracking-[-0.01em]'
          : lvl === 3 ? 'text-[14px] font-semibold mt-2.5 mb-1'
            : 'text-[13px] font-semibold mt-2 mb-1';
      els.push(<div key={key++} className={`${cls} text-ink first:mt-0`}>{renderInline(hm[2].replace(/\s+#+\s*$/, ''), `hd${key}`)}</div>);
      i++;
      continue;
    }
    // 分割线
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      els.push(<hr key={key++} className="my-3 border-black/[0.08]" />);
      i++;
      continue;
    }
    // 引用
    if (/^\s*>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
      els.push(
        <blockquote key={key++} className="my-2 border-l-2 border-black/[0.14] pl-3 text-subink/90">
          {buf.map((b, bi) => <div key={bi} className="leading-[1.8] break-words [overflow-wrap:anywhere]">{renderInline(b, `q${key}${bi}`)}</div>)}
        </blockquote>,
      );
      continue;
    }
    // 列表
    if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: { indent: number; text: string }[] = [];
      while (i < lines.length) {
        const mm = lines[i].match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
        if (!mm) break;
        items.push({ indent: Math.floor((mm[1] || '').replace(/\t/g, '  ').length / 2), text: mm[2] });
        i++;
      }
      const ListTag = ordered ? 'ol' : 'ul';
      els.push(
        <ListTag key={key++} className={`my-1.5 ${ordered ? 'list-decimal' : 'list-disc'} pl-5 space-y-1 marker:text-subink/55`}>
          {items.map((it, ii) => (
            <li key={ii} className="leading-[1.75] break-words [overflow-wrap:anywhere] pl-0.5" style={it.indent ? { marginLeft: `${Math.min(it.indent, 3) * 14}px` } : undefined}>
              {renderInline(it.text, `li${key}${ii}`)}
            </li>
          ))}
        </ListTag>,
      );
      continue;
    }
    // 段落（保留换行）
    const buf: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !blockAt(i)) { buf.push(lines[i]); i++; }
    els.push(
      <p key={key++} className="my-1.5 leading-[1.8] break-words [overflow-wrap:anywhere] first:mt-0 last:mb-0">
        {buf.flatMap((l, li) => (li === 0 ? renderInline(l, `p${key}${li}`) : [<br key={`br${key}${li}`} />, ...renderInline(l, `p${key}${li}`)]))}
      </p>,
    );
  }
  return <div className="md-body">{els}</div>;
}

function Sparkline({ values, color = '#0071e3' }: { values: number[]; color?: string }) {
  if (!values || values.length < 2) return null;
  const w = 72;
  const h = 20;
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (max - min < 1e-9) { min -= 1; max += 1; }
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - ((v - min) / (max - min)) * (h - 2) - 1).toFixed(1)}`).join(' ');
  return <svg width={w} height={h} className="shrink-0"><polyline points={pts} fill="none" stroke={color} strokeWidth={1.4} strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

function fmtN(v: any): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1000 || Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
  return Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(3);
}

/** 在会话流里直接展示调试类工具的关键结果（不必展开原始 JSON） */
function ResultPreview({ tool, result }: { tool: string; result: any }) {
  if (!result || typeof result !== 'object' || result._truncated) return null;
  if (result.ok === false) {
    const msg = [result.error ? String(result.error) : '', result.hint ? String(result.hint) : ''].filter(Boolean).join('；');
    if (!msg) return null;
    return <div className="mt-1.5 rounded-[9px] bg-[#ff3b30]/[0.055] border border-[#ff3b30]/15 px-2.5 py-1.5 text-[10.5px] text-bad leading-relaxed break-words">{msg}</div>;
  }
  if (tool === 'watch_variables' && result.triggered === false) {
    return <div className="mt-1.5 rounded-[9px] bg-[#ff9f0a]/[0.06] border border-[#ff9f0a]/25 px-2.5 py-1.5 text-[10.5px] text-[#8a5200] leading-relaxed">{String(result.note || `等待触发条件超时（${result.waited_ms || 0} ms）`)}</div>;
  }
  if (tool === 'watch_variables' && Array.isArray(result.variables)) {
    return (
      <div className="mt-2 rounded-[10px] border border-black/[0.055] bg-[#fbfbfd] overflow-hidden">
        <div className="px-2.5 py-1.5 flex items-center gap-2 text-[9.5px] text-subink/60 border-b border-black/[0.045] bg-white/60">
          <span>{result.samples || 0} 个采样点</span><span>·</span><span>间隔 {result.interval_ms} ms</span><span>·</span><span>时长 {result.duration_ms} ms</span>
        </div>
        {result.variables.slice(0, 6).map((v: any) => (
          <div key={v.name} className="px-2.5 py-1.5 flex items-center gap-2 border-b last:border-b-0 border-black/[0.035]">
            <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
            <span className="font-mono text-[10.5px] truncate min-w-0 flex-1">{v.name}<span className="text-subink/50 ml-1">{v.type}</span></span>
            <Sparkline values={Array.isArray(v.series) ? v.series : []} />
            <span className="text-[10px] text-subink/70 mono-num shrink-0">{[fmtN(v.min), fmtN(v.max)].join('~')}</span>
            <span className="text-[11px] font-semibold mono-num shrink-0 min-w-[52px] text-right">{fmtN(v.latest)}</span>
          </div>
        ))}
      </div>
    );
  }
  if ((tool === 'rtt_read' || tool === 'serial_recent') && (Array.isArray(result.lines) || result.line)) {
    const lines = Array.isArray(result.lines) ? result.lines.slice(-6) : [];
    return (
      <div className="mt-2 rounded-[10px] bg-[#111318] text-[#e8e8ed] px-2.5 py-2 font-mono text-[10px] leading-relaxed space-y-0.5 max-h-[160px] overflow-y-auto scroll-area">
        {result.line && <div className="text-[#ffd60a] break-all">{String(result.line)}</div>}
        {lines.map((l: any, i: number) => (
          <div key={i} className="flex gap-2">
            <span className={`shrink-0 ${l.dir === 'tx' ? 'text-[#c58af9]' : 'text-[#64d2ff]'}`}>{l.dir === 'tx' ? 'TX' : 'RX'}{l.channel !== undefined ? l.channel : ''}</span>
            <span className="break-all min-w-0">{l.text}</span>
          </div>
        ))}
        {result.timed_out && <div className="text-white/45">等待超时，未收到匹配的行</div>}
      </div>
    );
  }
  if (tool === 'rtt_start') {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-subink">
        <span className="chip bg-[#34c759]/10 text-[#1d8f3f]">{result.modeLabel || result.mode}</span>
        {result.address && <span className="font-mono">{result.address}</span>}
        {(result.channels || []).map((c: any) => (
          <span key={c.index} className="chip bg-black/[0.045] text-subink">CH{c.index} ↑{c.up}B / ↓{c.down}B</span>
        ))}
      </div>
    );
  }
  if (tool === 'target_connect') {
    const c = result.config || {};
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-subink">
        <span className="chip bg-[#34c759]/10 text-[#1d8f3f]">探针会话已连接</span>
        {c.source && <span className="font-mono">{c.source}</span>}
        {result.version && <span className="font-mono text-subink/60 truncate max-w-[260px]">{String(result.version).slice(0, 48)}</span>}
      </div>
    );
  }
  if (tool === 'target_registers' && Array.isArray(result.registers)) {
    return (
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-1">
        {result.registers.slice(0, 20).map((r: any) => {
          const hot = ['pc', 'sp', 'lr', 'xpsr'].includes(String(r.name).toLowerCase());
          return (
            <div key={r.name} className={`flex items-center justify-between gap-1 rounded-[7px] px-2 py-[3px] font-mono text-[10px] ${hot ? 'bg-accent/[0.06] text-accent font-semibold' : 'bg-black/[0.03] text-ink/80'}`}>
              <span>{r.name}</span><span>{r.hex}</span>
            </div>
          );
        })}
      </div>
    );
  }
  if ((tool === 'target_memory' || tool === 'target_memory_write') && (result.values || result.readback)) {
    const list = tool === 'target_memory' ? result.values : result.readback;
    const items = Array.isArray(list) ? list : [];
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        {tool === 'target_memory_write' && (
          <span className={`chip ${result.verified ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-[#ff9f0a]/10 text-[#b06a00]'}`}>{result.verified ? '回读一致' : '回读不一致'}</span>
        )}
        {items.slice(0, 12).map((v: any, i: number) => (
          <span key={i} className="font-mono text-[10px] bg-black/[0.035] rounded-[6px] px-1.5 py-[2px] text-ink/85">
            {typeof v === 'object' && v ? (v.hex || (v.values || []).map((x: number) => '0x' + (x >>> 0).toString(16).toUpperCase()).join(' ')) : '0x' + (Number(v) >>> 0).toString(16).toUpperCase()}
          </span>
        ))}
      </div>
    );
  }
  if (tool === 'target_control' && result.action) {
    const label: Record<string, string> = { halt: '暂停内核', resume: '恢复运行', reset_run: '复位并运行', reset_halt: '复位并暂停' };
    return <div className="mt-1.5 text-[10.5px] text-subink">已执行：{label[result.action] || result.action}</div>;
  }
  return null;
}

function FileEditIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}
function FileEyeIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.6" />
    </svg>
  );
}

function fileChangeKind(ev: AgentEvent): 'created' | 'edited' {
  if (ev.tool !== 'write_file') return 'edited';
  const r = ev.result && typeof ev.result === 'object' ? ev.result : null;
  const mode = String((r && r.mode) || (ev.args && ev.args.mode) || '').toLowerCase();
  if (mode === 'create') return 'created';
  const sum = String(ev.summary || '');
  if (/create/i.test(sum) || /新建/.test(sum)) return 'created';
  return 'edited';
}

function parseFileChange(ev: AgentEvent): { path: string; added: number; removed: number } {
  const r = ev.result && typeof ev.result === 'object' ? ev.result : null;
  const sum = String(ev.summary || '');
  let path = String((r && r.path) || (ev.args && ev.args.path) || '').replace(/\\/g, '/').trim();
  if (!path) { const m = /^([^\s（(]+)/.exec(sum); if (m) path = m[1]; }
  let added = r && r.diff_summary && Number.isFinite(Number(r.diff_summary.added)) ? Number(r.diff_summary.added) : NaN;
  let removed = r && r.diff_summary && Number.isFinite(Number(r.diff_summary.removed)) ? Number(r.diff_summary.removed) : NaN;
  if (!Number.isFinite(added)) { const m = /(?:^|\s)\+(\d+)/.exec(sum); added = m ? Number(m[1]) : 0; }
  if (!Number.isFinite(removed)) { const m = /(?:^|\s)-(\d+)/.exec(sum); removed = m ? Number(m[1]) : 0; }
  return { path, added, removed };
}

/** 红绿文件改动记录（WorkBuddy 风格）：已编辑 N 个文件 + 文件行 + 绿色新增/红色删除，点击可预览 */
function FileChangeGroup({ evs }: { evs: AgentEvent[] }) {
  const kind = fileChangeKind(evs[0]);
  const label = kind === 'created' ? `已创建 ${evs.length} 个文件` : `已编辑 ${evs.length} 个文件`;
  return (
    <div className="py-1">
      <div className="flex items-center gap-2 py-[4px] text-[11.5px] text-subink/75">
        <FileEditIcon size={12} />
        <span>{label}</span>
      </div>
      <div className="ml-[5px] pl-3 border-l border-black/[0.07] space-y-0.5">
        {evs.map((ev) => {
          const c = parseFileChange(ev);
          if (!c.path) return null;
          const b = fileBadge(c.path);
          return (
            <button
              key={ev.id}
              type="button"
              title={`点击预览 ${c.path}`}
              onClick={() => openFilePreview(c.path)}
              className="w-full flex items-center gap-2 px-2 py-[5px] -ml-1 rounded-[8px] hover:bg-black/[0.035] text-left transition-colors group/file"
            >
              <span className={`shrink-0 px-1 h-[16px] rounded-[4px] text-[8px] font-bold inline-flex items-center ${b.cls}`}>{b.label}</span>
              <span className="text-[12px] text-ink/85 truncate min-w-0 flex-1 font-mono group-hover/file:text-accent transition-colors">{c.path}</span>
              {c.added > 0 && <span className="shrink-0 text-[11px] mono-num font-semibold text-[#1d8f3f]">+{c.added}</span>}
              {c.removed > 0 && <span className="shrink-0 text-[11px] mono-num font-semibold text-[#d93025]">-{c.removed}</span>}
              <span className="shrink-0 opacity-0 group-hover/file:opacity-100 text-subink/45"><FileEyeIcon size={11} /></span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export const ToolRow = React.memo(function ToolRow({ ev }: { ev: AgentEvent }) {
  const meta = TOOL_META[ev.tool];
  const running = ev.status === 'running';
  const interrupted = !!ev.interrupted;
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const previewTools = new Set([
    'watch_variables', 'rtt_read', 'rtt_start', 'target_connect', 'target_registers',
    'target_memory', 'target_memory_write', 'target_control', 'serial_recent',
  ]);
  const defaultOpen = !running && (ev.tool === 'build_project' || ev.tool === 'diagnose_build' || previewTools.has(ev.tool) || ev.ok === false || interrupted);
  const open = toggled ?? defaultOpen;
  const digest = argDigest(ev.tool, ev.args);
  const hasDetail = !!(ev.summary || ev.result);
  const previewPath = ['read_file', 'edit_file', 'write_file', 'restore_backup'].includes(ev.tool)
    ? String((ev.args && ev.args.path) || (ev.result && ev.result.path) || '').replace(/\\/g, '/')
    : '';

  return (
    <div className="event-enter">
      <div className="flex items-center gap-0.5 group/row">
      <button
        type="button"
        onClick={() => { if (hasDetail) setToggled(!open); }}
        className={`flex-1 min-w-0 flex items-center gap-2 px-2 -ml-2 py-[6px] rounded-[10px] text-left transition-colors ${hasDetail ? 'hover:bg-black/[0.03]' : 'cursor-default'}`}
      >
        <IconChevronRight size={11} className={`shrink-0 text-subink/40 transition-transform ${open ? 'rotate-90' : ''} ${hasDetail ? '' : 'opacity-0'}`} />
        <span className={`w-[24px] h-[24px] rounded-[7px] flex items-center justify-center shrink-0 border ${TONE_CLS[meta?.tone || 'gray']}`}>
          {toolIcon(meta?.icon)}
        </span>
        <span className="text-[12.5px] font-medium shrink-0">{toolLabel(ev.tool)}</span>
        <span className="text-[11px] text-subink/65 font-mono truncate min-w-0 flex-1">{digest}</span>
        {running ? (
          <span className="shrink-0 inline-flex items-center gap-1.5 text-[10.5px] text-accent font-medium">
            <span className="spinner" />执行中
          </span>
        ) : interrupted ? (
          <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] text-[#b06a00] font-medium"><IconAlert size={10} />已中断</span>
        ) : (
          <>
            <span className="shrink-0 text-[10px] mono-num text-subink/50">{fmtDuration(ev.duration_ms)}</span>
            {ev.ok
              ? <span className="w-[16px] h-[16px] rounded-full bg-[#34c759]/[0.12] flex items-center justify-center shrink-0"><IconCheck size={10} className="text-[#34c759]" /></span>
              : <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] text-bad font-medium"><IconAlert size={10} />失败</span>}
          </>
        )}
      </button>
      {previewPath && (
        <button
          type="button"
          title={`预览 ${previewPath}`}
          onClick={(e) => { e.stopPropagation(); openFilePreview(previewPath); }}
          className="no-drag shrink-0 w-5 h-5 -mr-1 rounded-md flex items-center justify-center text-subink/45 hover:text-accent hover:bg-accent/10 opacity-0 group-hover/row:opacity-100 focus:opacity-100 transition-opacity"
        >
          <FileEyeIcon size={12} />
        </button>
      )}
      </div>

      {open && hasDetail && (
        <div className="ml-[13px] pl-4 border-l-2 border-accent/10 pb-2.5 mt-0.5">
          {ev.summary && (
            <div className={`text-[12px] leading-relaxed break-words [overflow-wrap:anywhere] ${running ? 'text-accent/90' : ev.ok ? 'text-ink/80' : interrupted ? 'text-[#b06a00]' : 'text-bad'}`}>
              {ev.summary}
            </div>
          )}
          {running && (
            <div className="mt-1.5 h-[3px] w-36 rounded-full bg-accent/10 overflow-hidden">
              <div className="build-glow h-full w-2/5 rounded-full" />
            </div>
          )}
          {!running && <ResultPreview tool={ev.tool} result={ev.result} />}
          {ev.result != null && (
            <div className="mt-1.5">
              <button
                className="text-[10.5px] text-subink hover:text-accent inline-flex items-center gap-1 transition-colors"
                onClick={() => setRawOpen((v) => !v)}
              >
                <IconChevronRight size={10} className={`transition-transform ${rawOpen ? 'rotate-90' : ''}`} />
                {rawOpen ? '收起原始返回' : '原始返回'}
              </button>
              {rawOpen && (
                <pre className="mt-1.5 max-w-full max-h-[240px] overflow-auto scroll-area rounded-[10px] bg-[#1d1d1f] text-[#f5f5f7] p-3 text-[10.5px] leading-relaxed font-mono select-text shadow-inner whitespace-pre-wrap break-all">
                  {JSON.stringify(ev.result, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <button
      type="button"
      title={copied ? '已复制' : '复制内容'}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        }).catch(() => { /* ignore */ });
      }}
      className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity inline-flex items-center gap-1 text-[10px] text-subink/65 hover:text-ink bg-white/90 border border-black/[0.06] rounded-md px-1.5 py-[2px] shadow-sm"
    >
      {copied ? <IconCheck size={10} className="text-[#34c759]" /> : (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>
      )}
      {copied ? '已复制' : '复制'}
    </button>
  );
}

export const UserMessage = React.memo(function UserMessage({ msg }: { msg: ChatMessage }) {
  return (
    <div className="msg-user group flex justify-end mb-5 event-enter">
      <div className="max-w-[80%] min-w-0">
        <div className="flex items-start justify-end gap-1.5">
          <div className="mt-1 hidden group-hover:flex shrink-0"><CopyButton text={msg.text} /></div>
          <div className="min-w-0 rounded-[18px] rounded-br-[6px] bg-[#f1f2f5] border border-black/[0.035] px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-ink shadow-[0_1px_1px_rgba(0,0,0,0.02)]">
            {msg.text}
          </div>
        </div>
        <div className="mt-1 text-right text-[10px] text-subink/50 mono-num">{fmtClock(msg.ts)}</div>
      </div>
    </div>
  );
});

export const AssistantMessage = React.memo(function AssistantMessage({ msg }: { msg: ChatMessage }) {
  return (
    <div className="msg-assistant group flex items-start gap-2.5 mb-5 event-enter">
      <div className="w-5 shrink-0 pt-[3px]"><AgentMark size={20} /></div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 mb-1">
          <span className="text-[12px] font-semibold">KittyBro</span>
          <span className="text-[9.5px] px-1.5 py-[1px] rounded bg-black/[0.04] text-subink/70 font-medium">助手</span>
          <span className="text-[10px] text-subink/55 mono-num">{fmtClock(msg.ts)}</span>
          <span className="ml-auto hidden group-hover:flex"><CopyButton text={msg.text} /></span>
        </div>
        <div className="text-[13px] leading-[1.8] text-ink/90 whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text">
          <Markdown text={msg.text} />
        </div>
      </div>
    </div>
  );
});

export function StreamingMessage({ text, step }: { text: string; step?: number }) {
  return (
    <div className="flex items-start gap-2.5 mb-5 event-enter">
      <div className="w-5 shrink-0 pt-[3px]"><AgentMark size={20} /></div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 mb-1">
          <span className="text-[12px] font-semibold">KittyBro</span>
          <span className="inline-flex items-center gap-1.5 text-[10.5px] text-accent font-medium">
            <span className="typing-dots"><i /><i /><i /></span>
            {step && step > 1 ? `第 ${step} 步` : '生成中'}
          </span>
        </div>
        {text ? (
          <div className="text-[13px] leading-[1.8] text-ink/90 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            <Markdown text={text} /><span className="cursor-blink" />
          </div>
        ) : (
          <div className="text-[12px] text-subink">正在分析并决定下一步操作…</div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ 运行时间线（参考对话式 Agent 的展示逻辑） ------------------------------ */
export type RunEntry =
  | { kind: 'ev'; key: string; ts: number; ev: AgentEvent }
  | { kind: 'reason'; key: string; ts: number; msg: ChatMessage }
  | { kind: 'mid'; key: string; ts: number; msg: ChatMessage };

/** 取推理内容的最后一行作为实时预览 */
function reasoningTail(text: string): string {
  const lines = String(text || '').split(/\r?\n/)
    .map((s) => s.replace(/[#*`>_]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] || '';
  return last.length > 140 ? `…${last.slice(-140)}` : last;
}

export const ReasoningBlock = React.memo(function ReasoningBlock({ text, live, step }: { text: string; live?: boolean; step?: number }) {
  const [open, setOpen] = useState(false);
  const clean = String(text || '').trim();
  if (!clean) return null;
  // 实时预览只需要最后一行：截取尾部再解析，避免长思考每帧全量扫描
  const preview = live && !open ? reasoningTail(clean.length > 1600 ? clean.slice(-1600) : clean) : '';
  return (
    <div className="event-enter">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="max-w-full flex items-start gap-2 py-[4px] -mx-1 px-1 rounded-[8px] text-left hover:bg-black/[0.025] transition-colors"
      >
        <span className={`mt-[1px] w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0 ${live ? 'text-accent' : 'text-subink/45'}`}>
          {live ? <span className="spinner" /> : <IconThink size={13} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`inline-flex items-center gap-1 text-[11.5px] leading-[18px] ${live ? 'text-accent font-medium' : 'text-subink/70'}`}>
            {live ? '正在思考' : '思考'}
            <IconChevronRight size={10} className={`text-subink/40 transition-transform ${open ? 'rotate-90' : ''}`} />
          </span>
          {!open && live && preview && (
            <span className="block text-[11px] leading-relaxed text-subink/70 truncate">{preview}</span>
          )}
        </span>
      </button>
      {open && (
        <div className="ml-[9px] pl-3 border-l border-black/[0.07] py-1 mb-1.5 text-[11.5px] leading-[1.75] text-subink/85 whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text">
          {clean}
          {live && <span className="cursor-blink" />}
        </div>
      )}
    </div>
  );
});

/** 过程说明 / 正在输出的正文（不是最终回答） */
export const IntermediateText = React.memo(function IntermediateText({ text, live }: { text: string; live?: boolean }) {
  if (!String(text || '').trim()) return null;
  return (
    <div className="py-0.5 text-[12.5px] leading-[1.75] text-ink/85 whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text">
      <RichText text={text} />{live && <span className="cursor-blink" />}
    </div>
  );
});

const TOOL_CATEGORY: Record<string, 'read' | 'edit' | 'search' | 'build' | 'cmd'> = {
  read_file: 'read',
  edit_file: 'edit', write_file: 'edit', ioc_apply: 'edit', ioc_restore: 'edit',
  search_text: 'search', register_lookup: 'search', register_read: 'search', symbol_lookup: 'search', code_map: 'search', schematic_analyze: 'search', schematic_review: 'search', board_config: 'search', ioc_inspect: 'search', firmware_doctor: 'search',
  build_project: 'build', diagnose_build: 'build', verify_all: 'build', flash_firmware: 'build',
  run_command: 'cmd',
};

/** 汇总一行：已读取 N 个文件，搜索 N 次，共 M 步 */
function runSummary(entries: RunEntry[]): string {
  const evs = entries.filter((e): e is Extract<RunEntry, { kind: 'ev' }> => e.kind === 'ev');
  let read = 0, edit = 0, search = 0, build = 0, cmd = 0;
  for (const { ev } of evs) {
    const cat = TOOL_CATEGORY[ev.tool];
    if (cat === 'read') read++;
    else if (cat === 'edit') edit++;
    else if (cat === 'search') search++;
    else if (cat === 'build') build++;
    else if (cat === 'cmd') cmd++;
  }
  if (!evs.length) return '';
  const parts: string[] = [];
  if (read) parts.push(`已读取 ${read} 个文件`);
  if (edit) parts.push(`修改 ${edit} 个文件`);
  if (search) parts.push(`搜索 ${search} 次`);
  if (build) parts.push(`构建/验证 ${build} 次`);
  if (cmd) parts.push(`执行 ${cmd} 条命令`);
  return `${parts.length ? parts.join('，') + '，' : ''}共 ${evs.length} 步`;
}

export interface RunBlockProps {
  entries: RunEntry[];
  /** 当前会话正在运行且该块是最后一轮 */
  live?: boolean;
  /** 正在等待高风险操作确认 */
  waiting?: boolean;
  liveReasoning?: string;
  liveText?: string;
  step?: number;
  note?: string;
  /** 本轮最终回答（已完成时） */
  msg?: ChatMessage;
}

export const RunBlock = React.memo(function RunBlock({ entries, live, waiting, liveReasoning, liveText, step, note, msg }: RunBlockProps) {
  const [open, setOpen] = useState<boolean>(!!live);
  const touchedRef = useRef(false);
  useEffect(() => {
    // 运行结束后若用户没手动展开/收起，自动折叠时间线，只留一行摘要与最终回答
    if (!live && !touchedRef.current) setOpen(false);
  }, [live]);

  const summary = useMemo(() => runSummary(entries), [entries]);
  // 静态历史条目只随 entries 变化重建；流式文本更新时不重复创建/协调整条时间线
  const renderedEntries = useMemo(() => {
    const out: React.ReactNode[] = [];
    let i = 0;
    while (i < entries.length) {
      const en = entries[i];
      if (en.kind === 'ev' && en.ev.status === 'done' && en.ev.ok && (en.ev.tool === 'edit_file' || en.ev.tool === 'write_file')) {
        const kind = fileChangeKind(en.ev);
        const group: AgentEvent[] = [en.ev];
        let j = i + 1;
        while (j < entries.length) {
          const nx = entries[j];
          if (nx.kind === 'ev' && nx.ev.status === 'done' && nx.ev.ok && (nx.ev.tool === 'edit_file' || nx.ev.tool === 'write_file') && fileChangeKind(nx.ev) === kind) {
            group.push(nx.ev); j++;
          } else break;
        }
        out.push(<FileChangeGroup key={`chg-${en.key}`} evs={group} />);
        i = j;
        continue;
      }
      if (en.kind === 'ev') out.push(<ToolRow key={en.key} ev={en.ev} />);
      else if (en.kind === 'reason') out.push(<ReasoningBlock key={en.key} text={en.msg.text} step={en.msg.step} />);
      else out.push(<IntermediateText key={en.key} text={en.msg.text} />);
      i++;
    }
    return out;
  }, [entries]);
  const anyRunning = entries.some((e) => e.kind === 'ev' && e.ev.status === 'running');
  const anyInterrupted = entries.some((e) => e.kind === 'ev' && e.ev.interrupted);
  const liveReason = String(liveReasoning || '').trim();
  const liveBody = String(liveText || '');
  const showSummary = entries.length > 0 || !!liveReason;
  const showTimeline = open && (entries.length > 0 || (live && (!!liveReason || !!liveBody)));
  const statusLabel = waiting ? '等待确认' : anyRunning ? '执行中' : '思考中';

  return (
    <div className="msg-run group flex items-start gap-2.5 mb-5 event-enter">
      <div className="w-5 shrink-0 pt-[3px]"><AgentMark size={20} /></div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 mb-1 min-w-0">
          <span className="text-[12px] font-semibold">KittyBro</span>
          {msg ? (
            <>
              <span className="text-[9.5px] px-1.5 py-[1px] rounded bg-black/[0.04] text-subink/70 font-medium">助手</span>
              <span className="text-[10px] text-subink/55 mono-num">{fmtClock(msg.ts)}</span>
              <span className="ml-auto hidden group-hover:flex"><CopyButton text={msg.text} /></span>
            </>
          ) : (
            <span className={`inline-flex items-center gap-1.5 text-[10.5px] font-medium ${live ? 'text-accent' : anyInterrupted ? 'text-[#b06a00]' : 'text-subink/60'}`}>
              {live && <span className="typing-dots"><i /><i /><i /></span>}
              {live ? (step && step > 1 ? `第 ${step} 步` : '执行中') : anyInterrupted ? '上次执行被中断' : '已停止'}
            </span>
          )}
        </div>

        {showSummary && (
          <button
            type="button"
            onClick={() => { touchedRef.current = true; setOpen((v) => !v); }}
            className="flex items-center gap-1.5 max-w-full text-left text-[11.5px] text-subink/75 hover:text-ink transition-colors"
            title={open ? '收起执行过程' : '展开执行过程'}
          >
            <span className="truncate">{summary || '正在整理思路'}</span>
            {live && (
              <span className="shrink-0 inline-flex items-center gap-1 text-accent font-medium">
                <span className="typing-dots"><i /><i /><i /></span>
                {statusLabel}
              </span>
            )}
            {!live && anyInterrupted && <span className="shrink-0 text-[10px] text-[#b06a00]">发送「继续」可接着做</span>}
            {live && note ? <span className="shrink-0 text-[10.5px] text-subink/55 truncate max-w-[180px]">{note}</span> : null}
            <IconChevronRight size={11} className={`shrink-0 text-subink/45 transition-transform ${open ? 'rotate-90' : ''}`} />
          </button>
        )}

        {showTimeline && (
          <div className="mt-1.5 ml-[9px] pl-3 border-l border-black/[0.08] min-w-0">
            <div className="space-y-0.5">
              {renderedEntries}
              {live && liveReason && <ReasoningBlock text={liveReason} live />}
              {live && liveBody && <IntermediateText text={liveBody} live />}
            </div>
          </div>
        )}

        {live && !showSummary && !liveBody && !liveReason && (
          <div className="text-[12px] text-subink">正在理解你的目标并决定下一步操作…</div>
        )}

        {msg && (
          <div className="mt-2 text-[13px] leading-[1.8] text-ink/90 whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text">
            <Markdown text={msg.text} />
          </div>
        )}
      </div>
    </div>
  );
});
