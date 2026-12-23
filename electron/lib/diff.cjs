/* 轻量行级 Diff（LCS）：用于 edit_file/write_file 返回统一 diff 预览与增删统计。 */

function splitLines(text) {
  const s = String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return s.split('\n');
}

function computeOps(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ t: ' ', line: a[i] });
  const n = am.length;
  const m = bm.length;
  if (n && m && n * m <= 4000000) {
    const dp = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * (m + 1) + j] = am[i] === bm[j]
          ? dp[(i + 1) * (m + 1) + j + 1] + 1
          : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
      }
    }
    let i = 0; let j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) { ops.push({ t: ' ', line: am[i] }); i++; j++; }
      else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) { ops.push({ t: '-', line: am[i] }); i++; }
      else { ops.push({ t: '+', line: bm[j] }); j++; }
    }
    while (i < n) ops.push({ t: '-', line: am[i++] });
    while (j < m) ops.push({ t: '+', line: bm[j++] });
  } else {
    for (const line of am) ops.push({ t: '-', line });
    for (const line of bm) ops.push({ t: '+', line });
  }
  for (let k = 0; k < suf; k++) ops.push({ t: ' ', line: a[a.length - suf + k] });
  return ops;
}

/** 生成统一 diff（带 3 行上下文），返回 {added, removed, diffLines, truncated} */
function lineDiff(filePath, oldText, newText, opts) {
  const ctx = (opts && opts.context !== undefined) ? opts.context : 3;
  const maxLines = (opts && opts.maxLines) || 160;
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const ops = computeOps(a, b);
  let added = 0; let removed = 0;
  for (const op of ops) { if (op.t === '+') added++; else if (op.t === '-') removed++; }
  if (!added && !removed) {
    return { added: 0, removed: 0, diffLines: [], diff: '', truncated: false };
  }
  // 找变更区间并合并上下文
  const ranges = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].t === ' ') { i++; continue; }
    let j = i;
    while (j < ops.length && ops[j].t !== ' ') j++;
    const s = Math.max(0, i - ctx);
    const e = Math.min(ops.length, j + ctx);
    if (ranges.length && s <= ranges[ranges.length - 1].e) ranges[ranges.length - 1].e = e;
    else ranges.push({ s, e });
    i = j;
  }
  const oldBefore = new Array(ops.length + 1).fill(0);
  const newBefore = new Array(ops.length + 1).fill(0);
  for (let k = 0; k < ops.length; k++) {
    oldBefore[k + 1] = oldBefore[k] + (ops[k].t === '+' ? 0 : 1);
    newBefore[k + 1] = newBefore[k] + (ops[k].t === '-' ? 0 : 1);
  }
  const out = [];
  out.push(`--- a/${filePath}`);
  out.push(`+++ b/${filePath}`);
  for (const r of ranges) {
    let oldCount = 0; let newCount = 0;
    for (let k = r.s; k < r.e; k++) { if (ops[k].t !== '+') oldCount++; if (ops[k].t !== '-') newCount++; }
    const oldStart = oldCount ? oldBefore[r.s] + 1 : oldBefore[r.s];
    const newStart = newCount ? newBefore[r.s] + 1 : newBefore[r.s];
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (let k = r.s; k < r.e; k++) out.push(ops[k].t + ops[k].line);
  }
  const truncated = out.length > maxLines;
  const diffLines = truncated ? out.slice(0, maxLines) : out;
  return {
    added, removed, truncated,
    diffLines,
    diff: diffLines.join('\n') + (truncated ? `\n…（diff 共 ${out.length} 行，已截断显示前 ${maxLines} 行）` : ''),
  };
}

module.exports = { lineDiff, computeOps };
