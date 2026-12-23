import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Markdown } from './ToolRow';
import { fileBadge } from '../lib/fileTypes';
import { IconX, IconRefresh, IconFile, IconChevronRight } from './Icons';

export interface PreviewTab {
  path: string;
  name: string;
}

function highlightLine(line: string, lang: string): React.ReactNode {
  const isCommentLine = /^\s*(\/\/|#(?!include|define|if|ifdef|ifndef|endif|pragma|error|warning)|\/\*)/.test(line);
  if (isCommentLine) return <span className="text-subink/55 italic">{line}</span>;
  const out: React.ReactNode[] = [];
  // 简单高亮：字符串、行内注释、预处理指令、数字、关键字
  const re = /(\/\/.*$|\/\*[\s\S]*?\*\/|^\s*#\s*[a-z]+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:if|else|for|while|do|switch|case|default|break|continue|return|goto|struct|typedef|enum|union|static|const|volatile|extern|inline|register|sizeof|void|int|char|short|long|float|double|unsigned|signed|uint8_t|uint16_t|uint32_t|int8_t|int16_t|int32_t|bool|true|false|NULL|class|public|private|protected|namespace|template|using|function|const|let|var|import|export|from|def|async|await|try|catch|throw|new|this|self|None|True|False)\b|\b\d+(?:\.\d+)?(?:[uUlLfF]+)?\b)/g;
  let last = 0; let m: RegExpExecArray | null; let k = 0;
  while ((m = re.exec(line))) {
    if (m.index > last) out.push(<span key={`t${k++}`}>{line.slice(last, m.index)}</span>);
    const tok = m[0];
    let cls = 'text-ink';
    if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'text-subink/55 italic';
    else if (/^#/.test(tok.trim())) cls = 'text-[#9a5b00]';
    else if (tok.startsWith('"') || tok.startsWith("'")) cls = 'text-[#1d8f3f]';
    else if (/^\d/.test(tok)) cls = 'text-[#0550ae]';
    else cls = 'text-[#cf222e]';
    out.push(<span key={`k${k++}`} className={cls}>{tok}</span>);
    last = m.index + tok.length;
  }
  if (last < line.length) out.push(<span key={`e${k++}`}>{line.slice(last)}</span>);
  return <>{out}</>;
}

export default function PreviewPane({
  tabs, active, projectDir, refreshRev, width,
  onSelect, onCloseTab, onCloseAll, onResizeStart,
}: {
  tabs: PreviewTab[];
  active: string;
  projectDir?: string;
  refreshRev: string;
  width: number;
  onSelect: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseAll: () => void;
  onResizeStart: (e: React.MouseEvent) => void;
}) {
  const [state, setState] = useState<{ loading: boolean; error: string; content: string; size: number; truncated: boolean; absPath: string }>({ loading: false, error: '', content: '', size: 0, truncated: false, absPath: '' });
  const [mode, setMode] = useState<'preview' | 'raw'>('preview');
  const [manualSeq, setManualSeq] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeTab = tabs.find((t) => t.path === active) || tabs[0];
  const activePath = activeTab ? activeTab.path : '';
  const info = fileBadge(activePath);

  useEffect(() => {
    let cancelled = false;
    if (!activePath) { setState({ loading: false, error: '', content: '', size: 0, truncated: false, absPath: '' }); return; }
    setState((prev) => ({ ...prev, loading: true, error: '' }));
    void window.api.projectReadFile(activePath).then((r) => {
      if (cancelled) return;
      if (r && r.ok) {
        setState({ loading: false, error: '', content: String(r.content || ''), size: Number(r.size) || 0, truncated: !!r.truncated, absPath: String(r.absPath || '') });
        if (scrollRef.current) scrollRef.current.scrollTop = 0;
      } else {
        setState({ loading: false, error: (r && r.error) || '读取文件失败', content: '', size: 0, truncated: false, absPath: '' });
      }
    }).catch((e) => {
      if (!cancelled) setState({ loading: false, error: String(e && e.message ? e.message : e), content: '', size: 0, truncated: false, absPath: '' });
    });
    return () => { cancelled = true; };
  }, [activePath, projectDir, refreshRev, manualSeq]);

  useEffect(() => { setMode('preview'); }, [activePath]);

  const lines = useMemo(() => state.content.replace(/\r\n?/g, '\n').split('\n'), [state.content]);
  const shownLines = lines.length > 4000 ? lines.slice(0, 4000) : lines;
  const renderMarkdown = info.isMarkdown && mode === 'preview';

  return (
    <aside style={{ width }} className="preview-pane relative z-20 shrink-0 h-full min-h-0 flex flex-col">
      {/* 左侧拖拽调整宽度 */}
      <div
        onMouseDown={onResizeStart}
        title="拖动调整预览面板宽度"
        className="no-drag absolute left-0 top-0 bottom-0 w-[7px] -translate-x-[3px] cursor-col-resize z-30 group"
      >
        <div className="absolute left-[3px] top-0 bottom-0 w-[1.5px] bg-black/[0.08] group-hover:bg-accent/40 transition-colors" />
      </div>

      {/* 标签栏 */}
      <div className="shrink-0 flex items-stretch h-[40px] border-b border-black/[0.06] bg-white/60">
        <div className="flex-1 min-w-0 flex items-stretch overflow-x-auto scroll-area">
          {tabs.map((tab) => {
            const b = fileBadge(tab.path);
            const isActive = tab.path === activePath;
            return (
              <div
                key={tab.path}
                role="tab"
                aria-selected={isActive}
                title={tab.path}
                onClick={() => onSelect(tab.path)}
                className={`group/tab relative flex items-center gap-1.5 px-3 min-w-[96px] max-w-[210px] shrink-0 border-r border-black/[0.055] cursor-pointer transition-colors ${
                  isActive ? 'bg-white text-ink' : 'text-subink hover:bg-black/[0.03] hover:text-ink'
                }`}
              >
                <span className={`shrink-0 px-1 h-[15px] rounded-[3px] text-[8px] font-bold inline-flex items-center ${b.cls}`}>{b.label}</span>
                <span className="text-[11.5px] font-medium truncate flex-1">{tab.name}</span>
                <button
                  type="button"
                  title="关闭标签"
                  onClick={(e) => { e.stopPropagation(); onCloseTab(tab.path); }}
                  className="no-drag w-[16px] h-[16px] rounded-[4px] flex items-center justify-center text-subink/45 hover:text-ink hover:bg-black/[0.07] opacity-0 group-hover/tab:opacity-100 transition-opacity shrink-0"
                >
                  <IconX size={9} />
                </button>
                {isActive && <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-accent rounded-t-full" />}
              </div>
            );
          })}
        </div>
        <div className="shrink-0 flex items-center gap-0.5 px-1.5 border-l border-black/[0.05]">
          {info.isMarkdown && (
            <button
              type="button"
              onClick={() => setMode((m) => (m === 'preview' ? 'raw' : 'preview'))}
              title={mode === 'preview' ? '查看 Markdown 源码' : '渲染 Markdown 预览'}
              className="no-drag h-6 px-2 rounded-[7px] text-[10px] font-medium text-subink hover:text-ink hover:bg-black/[0.05] transition-colors"
            >
              {mode === 'preview' ? '源码' : '预览'}
            </button>
          )}
          <button type="button" title="重新读取文件" onClick={() => setManualSeq((n) => n + 1)}
            className="no-drag w-6 h-6 rounded-[7px] flex items-center justify-center text-subink/70 hover:text-ink hover:bg-black/[0.05] transition-colors">
            <IconRefresh size={12} />
          </button>
          <button type="button" title="关闭全部预览" onClick={onCloseAll}
            className="no-drag w-6 h-6 rounded-[7px] flex items-center justify-center text-subink/70 hover:text-ink hover:bg-black/[0.05] transition-colors">
            <IconX size={12} />
          </button>
        </div>
      </div>

      {/* 文件信息条 */}
      <div className="shrink-0 flex items-center gap-2 px-3.5 py-1.5 border-b border-black/[0.045] text-[10px] text-subink/70 bg-white/35">
        <span className={`shrink-0 px-1 h-[15px] rounded-[3px] text-[8px] font-bold inline-flex items-center ${info.cls}`}>{info.label}</span>
        <span className="font-mono truncate flex-1" title={activePath}>{activePath}</span>
        {state.size > 0 && <span className="mono-num shrink-0">{lines.length} 行 · {(state.size / 1024).toFixed(1)} KB</span>}
        {state.absPath && (
          <button type="button" title="用系统默认程序打开" onClick={() => void window.api.openPath(state.absPath)}
            className="no-drag shrink-0 inline-flex items-center gap-1 text-subink hover:text-accent transition-colors">
            打开
          </button>
        )}
      </div>

      {/* 内容区 */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto scroll-area select-text">
        {state.loading && !state.content ? (
          <div className="h-full flex items-center justify-center gap-2 text-[11.5px] text-subink"><span className="spinner" />读取文件…</div>
        ) : state.error ? (
          <div className="m-4 rounded-[12px] border border-[#ff3b30]/20 bg-[#ff3b30]/[0.04] px-3.5 py-3 text-[11.5px] text-[#b3261e] flex items-start gap-2">
            <IconFile size={14} className="shrink-0 mt-[1px]" />
            <span className="break-all">{state.error}</span>
          </div>
        ) : renderMarkdown ? (
          <div className="preview-md px-5 py-4">
            <Markdown text={state.content} />
            {state.truncated && <div className="mt-4 text-[10px] text-subink/60">文件较大，仅预览前 1.5MB 内容。</div>}
          </div>
        ) : (
          <div className="preview-code py-2">
            {shownLines.map((line, i) => (
              <div key={i} className="flex hover:bg-black/[0.025]">
                <span className="w-[46px] shrink-0 text-right pr-3 select-none text-subink/30 mono-num">{i + 1}</span>
                <span className="flex-1 min-w-0 whitespace-pre pr-4">{line ? highlightLine(line, info.lang) : '\u00A0'}</span>
              </div>
            ))}
            {lines.length > 4000 && (
              <div className="px-4 py-3 text-[10.5px] text-subink/60 flex items-center gap-1.5"><IconChevronRight size={10} />文件较长，仅展示前 4000 行（共 {lines.length} 行）。</div>
            )}
            {state.truncated && (
              <div className="px-4 py-3 text-[10.5px] text-subink/60">文件较大，仅预览前 1.5MB 内容。</div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
