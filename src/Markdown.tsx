import { memo, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";

function safeHref(raw: string): string | null {
  const url = raw.trim();
  if (/^(https?:\/\/|mailto:)/i.test(url) || url.startsWith("#")) return url;
  return null;
}

function renderInline(text: string, projectRoot: string | undefined, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let buffer = "";
  let i = 0;
  let k = 0;
  const push = (node: ReactNode) => { if (buffer) { nodes.push(buffer); buffer = ""; } nodes.push(node); };
  const key = (tag: string) => `${keyPrefix}-${tag}-${k++}`;
  while (i < text.length) {
    const rest = text.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^`([^`\n]+)`/))) { push(<code key={key("code")}>{m[1]}</code>); i += m[0].length; continue; }
    if ((m = rest.match(/^@([\p{L}\p{N}_/-]{1,32})/u)) && (i === 0 || !/[A-Za-z0-9._%+-]/.test(text[i - 1]))) { push(<span key={key("mention")} className="md-mention">{m[0]}</span>); i += m[0].length; continue; }
    if ((m = rest.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/))) { push(<ImageEmbed key={key("img")} src={m[2]} alt={m[1] || ""} title={m[3]} projectRoot={projectRoot} />); i += m[0].length; continue; }
    if ((m = rest.match(/^\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/))) {
      const href = safeHref(m[2]);
      push(href ? <a key={key("link")} href={href} title={m[3]} target="_blank" rel="noreferrer noopener">{renderInline(m[1], projectRoot, key("li"))}</a> : <span key={key("link")}>{m[1]} <small>({m[2]})</small></span>);
      i += m[0].length; continue;
    }
    if ((m = rest.match(/^\*\*([^*\n]+)\*\*|^__([^_\n]+)__/))) { push(<strong key={key("b")}>{renderInline(m[1] || m[2], projectRoot, key("bi"))}</strong>); i += m[0].length; continue; }
    if ((m = rest.match(/^~~([^~\n]+)~~/))) { push(<del key={key("s")}>{renderInline(m[1], projectRoot, key("si"))}</del>); i += m[0].length; continue; }
    if ((m = rest.match(/^\*([^*\n]+)\*|^_([^_\n]+)_/))) { push(<em key={key("i")}>{renderInline(m[1] || m[2], projectRoot, key("ii"))}</em>); i += m[0].length; continue; }
    if ((m = rest.match(/^(https?:\/\/[^\s<]+[^\s<.,;:!?)])/))) { push(<a key={key("url")} href={m[1]} target="_blank" rel="noreferrer noopener">{m[1]}</a>); i += m[0].length; continue; }
    buffer += text[i]; i += 1;
  }
  if (buffer) nodes.push(buffer);
  return nodes;
}

function ImageEmbed({ src, alt, title, projectRoot }: { src: string; alt: string; title?: string; projectRoot?: string }) {
  const [data, setData] = useState<{ url: string; width?: number; height?: number; bytes?: number } | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let dead = false;
    if (/^https?:\/\//i.test(src)) { setError("外部图片默认不自动加载"); return; }
    if (!projectRoot) { setError("缺少工程上下文，无法读取本地图片"); return; }
    api.readProjectImage(projectRoot, src).then((r) => { if (!dead) { setData({ url: String(r.dataUrl || ""), width: r.width, height: r.height, bytes: r.bytes }); setError(""); } }).catch((e) => { if (!dead) setError(String(e)); });
    return () => { dead = true; };
  }, [src, projectRoot]);
  if (error) return <span className="md-image-fallback" title={error}>[图片 {alt || src}：{error}]</span>;
  if (!data) return <span className="md-image-loading">正在读取图片 {alt || src}…</span>;
  return <>
    <button type="button" className="md-image-btn" onClick={() => setOpen(true)} title={title || `${alt} · ${data.width || "?"}×${data.height || "?"} · ${Math.ceil((data.bytes || 0) / 1024)} KB`}>
      <img src={data.url} alt={alt} loading="lazy" />
      {(alt || data.width) && <span className="md-image-caption">{alt}{data.width && data.height ? ` · ${data.width}×${data.height}` : ""}</span>}
    </button>
    {open && <div className="md-image-lightbox" role="dialog" aria-modal="true" onClick={() => setOpen(false)}><img src={data.url} alt={alt} /><button type="button" className="md-lightbox-close" onClick={() => setOpen(false)}>关闭 ×</button><span className="md-lightbox-meta">{src}{data.width && data.height ? ` · ${data.width}×${data.height}` : ""} · {Math.ceil((data.bytes || 0) / 1024)} KB</span></div>}
  </>;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopied(true); window.setTimeout(() => setCopied(false), 1400); } catch { setCopied(false); }
  }
  return <div className="md-code">
    <div className="md-code-head"><span>{lang || "text"}</span><button type="button" onClick={() => void copy()}>{copied ? "已复制" : "复制"}</button></div>
    <pre><code>{code}</code></pre>
  </div>;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isBlockStart(line: string, next?: string): boolean {
  if (/^\s*```/.test(line) || /^#{1,6}\s/.test(line) || /^\s*>\s?/.test(line) || /^\s*(---|\*\*\*|___)\s*$/.test(line)) return true;
  if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) return true;
  if (line.includes("|") && next !== undefined && /^\s*\|?\s*:?-{2,}/.test(next)) return true;
  return false;
}

function renderBlocks(text: string, projectRoot: string | undefined): ReactNode[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  const key = (tag: string) => `md-${tag}-${k++}`;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = line.match(/^\s*```\s*([\w.+#-]*)\s*$/);
    if (fence) {
      const code: string[] = []; i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { code.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      out.push(<CodeBlock key={key("code")} lang={fence[1]} code={code.join("\n")} />);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = Math.min(6, heading[1].length);
      const content = renderInline(heading[2], projectRoot, key("heading"));
      const tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
      out.push(<div key={key("h")} className={`md-heading md-h${level}`}>{(() => { const H = tag; return <H>{content}</H>; })()}</div>);
      i += 1; continue;
    }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { out.push(<hr key={key("hr")} />); i += 1; continue; }
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, "")); i += 1; }
      out.push(<blockquote key={key("quote")}>{renderBlocks(quote.join("\n"), projectRoot)}</blockquote>);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const headers = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((c) => c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : undefined);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(splitRow(lines[i])); i += 1; }
      out.push(<div key={key("table")} className="md-table-wrap"><table><thead><tr>{headers.map((h, c) => <th key={c} style={aligns[c] ? { textAlign: aligns[c] } : undefined}>{renderInline(h, projectRoot, key("th"))}</th>)}</tr></thead><tbody>{rows.map((row, r) => <tr key={r}>{headers.map((_, c) => <td key={c} style={aligns[c] ? { textAlign: aligns[c] } : undefined}>{renderInline(row[c] || "", projectRoot, key(`td${r}`))}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (listMatch) {
      const ordered = /\d+\./.test(listMatch[2]);
      const items: Array<{ indent: number; text: string; checked?: boolean }> = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (!m || /\d+\./.test(m[2]) !== ordered) break;
        let body = m[3];
        const task = body.match(/^\[([ xX])\]\s+(.*)$/);
        items.push({ indent: m[1].length, text: task ? task[2] : body, checked: task ? task[1].toLowerCase() === "x" : undefined });
        i += 1;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^(\s*)([-*+]|\d+\.)\s+/.test(lines[i])) { items[items.length - 1].text += `\n${lines[i].trim()}`; i += 1; }
      }
      out.push(ordered ? <ol key={key("ol")} className="md-list">{items.map((it, n) => <li key={n} style={{ marginLeft: Math.max(0, it.indent - 2) * 4 }}>{renderInline(it.text, projectRoot, key("li"))}</li>)}</ol> : <ul key={key("ul")} className="md-list">{items.map((it, n) => <li key={n} style={{ marginLeft: Math.max(0, it.indent - 2) * 4 }}>{it.checked !== undefined && <span className="md-task">{it.checked ? "☑ " : "☐ "}</span>}{renderInline(it.text, projectRoot, key("li"))}</li>)}</ul>);
      continue;
    }
    const para: string[] = [line]; i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i], lines[i + 1])) { para.push(lines[i]); i += 1; }
    out.push(<p key={key("p")}>{renderInline(para.join("\n"), projectRoot, key("p")).map((n, nIdx) => typeof n === "string" ? <span key={nIdx}>{n.split("\n").map((part, idx) => <span key={idx}>{idx > 0 && <br />}{part}</span>)}</span> : n)}</p>);
  }
  return out;
}

export default memo(function Markdown({ text, projectRoot, className }: { text?: string | null; projectRoot?: string; className?: string }) {
  const content = text || "";
  if (!content) return <div className={`md ${className || ""}`} />;
  return <div className={`md ${className || ""}`}>{renderBlocks(content, projectRoot)}</div>;
});
