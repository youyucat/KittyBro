/* 文件类型徽标 / 预览辅助（时间线与右侧预览面板共用） */
export interface FileBadge {
  label: string;
  cls: string;
  lang: string;
  isMarkdown: boolean;
}

export function fileBadge(path: string): FileBadge {
  const name = String(path || '').split('/').pop() || String(path || '');
  const ext = (name.includes('.') ? name.split('.').pop() || '' : '').toLowerCase();
  const isMarkdown = ext === 'md' || ext === 'markdown' || ext === 'mdx';
  switch (ext) {
    case 'ts': return { label: 'TS', cls: 'bg-[#3178c6]/15 text-[#235f9c]', lang: 'TypeScript', isMarkdown };
    case 'tsx': return { label: 'TS', cls: 'bg-[#3178c6]/15 text-[#235f9c]', lang: 'TSX', isMarkdown };
    case 'js': case 'mjs': case 'cjs': return { label: 'JS', cls: 'bg-[#f7df1e]/30 text-[#7a6000]', lang: 'JavaScript', isMarkdown };
    case 'jsx': return { label: 'JS', cls: 'bg-[#f7df1e]/30 text-[#7a6000]', lang: 'JSX', isMarkdown };
    case 'c': return { label: 'C', cls: 'bg-[#0a84ff]/12 text-accent', lang: 'C', isMarkdown };
    case 'h': return { label: 'H', cls: 'bg-[#0a84ff]/12 text-accent', lang: 'C Header', isMarkdown };
    case 'cpp': case 'cc': case 'cxx': return { label: 'C++', cls: 'bg-[#0a84ff]/12 text-accent', lang: 'C++', isMarkdown };
    case 'hpp': case 'hh': return { label: 'H++', cls: 'bg-[#0a84ff]/12 text-accent', lang: 'C++ Header', isMarkdown };
    case 'md': case 'markdown': case 'mdx': return { label: 'MD', cls: 'bg-[#34c759]/15 text-[#1d8f3f]', lang: 'Markdown', isMarkdown: true };
    case 'json': return { label: '{}', cls: 'bg-[#ff9f0a]/15 text-[#9a5b00]', lang: 'JSON', isMarkdown };
    case 'py': return { label: 'PY', cls: 'bg-[#3776ab]/15 text-[#2b5f8a]', lang: 'Python', isMarkdown };
    case 'sh': case 'bash': return { label: 'SH', cls: 'bg-black/[0.06] text-subink', lang: 'Shell', isMarkdown };
    case 'cmake': case 'mk': return { label: 'MK', cls: 'bg-black/[0.06] text-subink', lang: 'CMake', isMarkdown };
    case 'ld': case 'lds': case 'sct': return { label: 'LD', cls: 'bg-[#af52de]/12 text-[#8944ab]', lang: 'Linker Script', isMarkdown };
    case 'yml': case 'yaml': return { label: 'YML', cls: 'bg-[#af52de]/12 text-[#8944ab]', lang: 'YAML', isMarkdown };
    case 'txt': return { label: 'TXT', cls: 'bg-black/[0.06] text-subink', lang: 'Text', isMarkdown };
    default: return { label: (ext ? ext.slice(0, 3).toUpperCase() : 'TXT'), cls: 'bg-black/[0.06] text-subink', lang: ext ? ext.toUpperCase() : 'Text', isMarkdown };
  }
}

/** 请求打开右侧文件预览面板（任何组件均可调用） */
export function openFilePreview(path: string) {
  const p = String(path || '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
  if (!p) return;
  window.dispatchEvent(new CustomEvent('ea:preview-file', { detail: { path: p } }));
}
