/* 手册文本抽取（P2-2）：只做“把本机文档变成带页码的纯文本”，不自研 PDF 解析器。
 * PDF 复用 pdftotext（poppler）或 mutool；都没有时明确 blocked，并提示导出 txt。
 * txt/md 支持 \f 分页（厂商文档导出/人工整理时常见）；html 去标签后单页。 */
const fs = require('fs');
const path = require('path');
const elfLib = require('../elf.cjs');

const PDF_EXTRACTORS = [
  { bin: 'pdftotext', args: (file) => ['-layout', file, '-'], note: 'poppler-utils' },
  { bin: 'mutool', args: (file) => ['draw', '-F', 'txt', '-o', '-', file], note: 'mupdf-tools' },
];

function detectPdfTool() {
  for (const t of PDF_EXTRACTORS) {
    const p = elfLib.which(t.bin);
    if (p) return { bin: t.bin, path: p, note: t.note, args: t.args };
  }
  return null;
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');
}

/** 按页切分：优先用 \f（pdf/文本导出分页符）；没有分页符时识别 [page N] / --- page N --- 标记 */
function splitPages(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const byForm = raw.split('\f');
  if (byForm.length > 1) return byForm.map((p, i) => ({ page: i + 1, text: p.trim() })).filter((p) => p.text);
  const marker = /^[ \t]*(?:\[page[ \t]+(\d+)\]|---[ \t]*page[ \t]+(\d+)[ \t]*---)[ \t]*$/gim;
  const parts = [];
  let last = 0;
  let lastPage = 0;
  let m;
  while ((m = marker.exec(raw)) !== null) {
    const page = Number(m[1] || m[2]);
    const body = raw.slice(last, m.index).trim();
    if (body) parts.push({ page: lastPage || 1, text: body });
    last = m.index + m[0].length;
    lastPage = page;
  }
  if (lastPage) {
    const tail = raw.slice(last).trim();
    if (tail) parts.push({ page: lastPage, text: tail });
    return parts;
  }
  return raw.trim() ? [{ page: 1, text: raw.trim() }] : [];
}

/**
 * 抽取单个文件 → {ok, pages:[{page,text}], tool, warning}
 * 支持 .pdf/.txt/.md/.markdown/.html/.htm/.rst
 */
function extractFile(file) {
  const abs = path.resolve(String(file || ''));
  if (!fs.existsSync(abs)) return { ok: false, error: `文件不存在：${abs}` };
  const st = fs.statSync(abs);
  if (st.size > 80 * 1024 * 1024) return { ok: false, error: `文件过大（${st.size} 字节），超过 80MB 上限` };
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.pdf') {
    const tool = detectPdfTool();
    if (!tool) return { ok: false, blocked: true, error: '未找到 PDF 抽取工具（pdftotext / mutool）', hint: '安装 poppler-utils 或 mupdf-tools；或在阅读器里导出为 txt（保留分页符）后放到 docs 目录。' };
    const { spawnSync } = require('child_process');
    const r = spawnSync(tool.path, tool.args(abs), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60000, windowsHide: true });
    if (r.status !== 0) return { ok: false, error: `PDF 抽取失败（${tool.bin}）：${String(r.stderr || '').slice(0, 300)}`, tool: tool.bin };
    const pages = splitPages(r.stdout);
    const empty = pages.filter((p) => p.text.length > 20).length;
    return { ok: pages.length > 0, pages, tool: tool.bin, warning: empty === 0 ? '抽取结果几乎没有文字：可能是扫描版 PDF，需要 OCR。' : '' };
  }
  if (['.txt', '.md', '.markdown', '.rst', '.log'].includes(ext)) {
    const text = fs.readFileSync(abs, 'utf8');
    return { ok: true, pages: splitPages(text), tool: 'text' };
  }
  if (['.html', '.htm'].includes(ext)) {
    const text = stripHtml(fs.readFileSync(abs, 'utf8'));
    return { ok: true, pages: splitPages(text), tool: 'html' };
  }
  return { ok: false, error: `不支持的文档类型：${ext || '无扩展名'}（支持 pdf/txt/md/html/rst）` };
}

module.exports = { extractFile, splitPages, stripHtml, detectPdfTool };
