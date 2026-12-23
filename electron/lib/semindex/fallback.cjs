/* 无 clangd 时的降级索引（P0-1）：正则级 C/C++ 结构抽取。
 * 明确标注 confidence=low：它只能回答“这份实现大概率是否参与构建、谁调用了它”，
 * 不能替代编译器语义。绝不把降级结果伪装成 clangd 结论。 */
const fs = require('fs');
const path = require('path');
const { walk, readText } = require('../project.cjs');
const { collectDefines, isFileInDb, SOURCE_EXT } = require('./compiledb.cjs');

const KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'else', 'do', 'return', 'sizeof', 'case', 'default',
  'goto', 'break', 'continue', 'typeof', '__typeof__', 'asm', '__asm', 'defined',
]);
const NON_CALL = new Set([
  ...KEYWORDS, 'static', 'inline', 'extern', 'const', 'volatile', 'unsigned', 'signed', 'struct', 'union', 'enum',
  'void', 'char', 'short', 'int', 'long', 'float', 'double', 'bool', '_Bool',
]);

const fileCache = new Map(); // abs -> { mtimeMs, size, parsed }

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}
function lineOf(starts, index) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

/* 注释与字符串替换为空格（保留换行与字符位置），避免把注释里的“调用”当成真实调用 */
function maskCode(text) {
  const out = text.split('');
  const n = text.length;
  let i = 0;
  const blank = (a, b) => { for (let k = a; k < b && k < n; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' '; };
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      let j = i;
      while (j < n && text[j] !== '\n') j++;
      blank(i, j);
      i = j;
    } else if (c === '/' && text[i + 1] === '*') {
      let j = i + 2;
      while (j < n && !(text[j] === '*' && text[j + 1] === '/')) j++;
      blank(i, Math.min(n, j + 2));
      i = j + 2;
    } else if (c === '"' || c === "'") {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === q) { j++; break; }
        if (text[j] === '\n') break;
        j++;
      }
      blank(i + 1, Math.max(i + 1, j - 1));
      i = j;
    } else i++;
  }
  return out.join('');
}

function matchBrace(masked, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < masked.length; i++) {
    if (masked[i] === '{') depth++;
    else if (masked[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function collectGuards(lines) {
  const guards = [];
  const stack = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*#\s*(if|ifdef|ifndef|elif|else|endif)\b(.*)$/);
    if (!m) continue;
    const kind = m[1];
    const rest = String(m[2] || '').trim();
    if (kind === 'if' || kind === 'ifdef' || kind === 'ifndef') {
      let cond = rest;
      if (kind === 'ifdef') cond = `defined(${rest})`;
      if (kind === 'ifndef') cond = `!defined(${rest})`;
      stack.push({ cond, startLine: i + 1, endLine: lines.length });
    } else if (kind === 'elif' && stack.length) {
      stack[stack.length - 1].cond = `(${stack[stack.length - 1].cond}) || (${rest})`;
    } else if (kind === 'else' && stack.length) {
      stack[stack.length - 1].cond = `!(${stack[stack.length - 1].cond})`;
    } else if (kind === 'endif' && stack.length) {
      const g = stack.pop();
      g.endLine = i + 1;
      guards.push(g);
    }
  }
  for (const g of stack) guards.push(g);
  return guards;
}

function guardAt(guards, line) {
  let best = null;
  for (const g of guards) {
    if (g.startLine <= line && line <= g.endLine) best = g;
  }
  return best;
}

function evalCond(cond, defines) {
  if (!cond) return null;
  let s = String(cond);
  s = s.replace(/defined\s*\(\s*([A-Za-z_]\w*)\s*\)/g, (_m, n) => (Object.prototype.hasOwnProperty.call(defines, n) ? '1' : '0'));
  s = s.replace(/\b([A-Za-z_]\w*)\b/g, (m, n) => {
    if (Object.prototype.hasOwnProperty.call(defines, n)) {
      const v = String(defines[n]);
      return /^-?\d+$/.test(v) ? v : '1';
    }
    return '0';
  });
  s = s.replace(/!=\s*/g, '!== ');
  s = s.replace(/(?<![=!<>])=(?!=)/g, '===');
  if (!/^[\d\s()!&|<>=+\-*/.]+$/.test(s)) return null;
  try {
    // 已限制为布尔/数值表达式字符集，且不含标识符
    const v = Function(`"use strict";return (${s});`)();
    return !!v;
  } catch (_e) { return null; }
}

function parseFile(abs, rel) {
  let text = '';
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > 512 * 1024) return null;
    const cached = fileCache.get(abs);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.parsed;
    text = readText(abs, 512 * 1024);
    if (!text) return null;
    const parsed = parseText(text, rel);
    fileCache.set(abs, { mtimeMs: st.mtimeMs, size: st.size, parsed });
    return parsed;
  } catch (_e) { return null; }
}

function parseText(text, rel) {
  const masked = maskCode(text);
  const starts = buildLineStarts(masked);
  const lines = masked.split('\n');
  const origLines = text.split('\n');
  const guards = collectGuards(lines);

  const macros = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*#\s*define\s+([A-Za-z_]\w*)(?:\s+(.*))?$/);
    if (m) macros.push({ name: m[1], value: String(m[2] || '1').trim(), line: i + 1 });
  }

  const defs = [];
  const defRegex = /(^|\n)([ \t]*)([A-Za-z_][\w \t\*\[\]]*?)\b([A-Za-z_]\w*)[ \t]*\(([^;{}()]*)\)[ \t\r\n]*\{/g;
  let m;
  while ((m = defRegex.exec(masked))) {
    const name = m[4];
    if (KEYWORDS.has(name)) continue;
    const head = String(m[3] || '').trim();
    if (!head) continue;
    const firstWords = head.split(/\s+/);
    if (firstWords.every((w) => KEYWORDS.has(w.replace(/[*\[\]]/g, '')))) continue;
    const openIdx = masked.indexOf('{', m.index + m[0].length - 1);
    const closeIdx = openIdx >= 0 ? matchBrace(masked, openIdx) : -1;
    const line = lineOf(starts, m.index + (m[1] ? 1 : 0));
    const endLine = closeIdx >= 0 ? lineOf(starts, closeIdx) : line;
    const g = guardAt(guards, line);
    defs.push({
      name, kind: 'function', file: rel, line, endLine,
      returnType: head,
      params: String(m[5] || '').trim().slice(0, 300),
      guard: g ? g.cond : '',
      // body 只在需要时切片，索引里只存位置
      bodyStart: openIdx,
      bodyEnd: closeIdx,
    });
  }

  // 直接调用 + 函数指针引用
  const calls = [];
  const refs = [];
  const callRegex = /\b([A-Za-z_]\w*)[ \t]*\(/g;
  while ((m = callRegex.exec(masked))) {
    const name = m[1];
    if (KEYWORDS.has(name)) continue;
    const line = lineOf(starts, m.index);
    calls.push({ name, line, index: m.index });
  }
  const fpRegex = /(?:&|\.\s*[A-Za-z_]\w*\s*=|=\s*&?)\s*([A-Za-z_]\w*)\s*[;,)\n}]/g;
  while ((m = fpRegex.exec(masked))) {
    const name = m[1];
    if (KEYWORDS.has(name)) continue;
    const line = lineOf(starts, m.index);
    refs.push({ name, line, via: 'function_pointer' });
  }
  const isrRegex = /^\s*(?:void|__attribute__[^\n]*)\s+([A-Za-z_]\w*(?:_IRQHandler|_Handler|Handler))\s*\(/gm;
  while ((m = isrRegex.exec(masked))) {
    defs.push({
      name: m[1], kind: 'isr', file: rel, line: lineOf(starts, m.index),
      endLine: lineOf(starts, m.index), params: '', returnType: 'void',
      guard: '', bodyStart: -1, bodyEnd: -1,
    });
  }
  // 行号 -> 原文片段（给调用点/引用点用）
  const snippet = (line, width) => {
    const l = origLines[line - 1] || '';
    return l.trim().slice(0, width || 160);
  };
  return { rel, text, masked, starts, guards, macros, defs, calls, refs, origLines, snippet };
}

function sourceFiles(projectDir, db) {
  const out = [];
  const seen = new Set();
  const add = (f) => {
    const abs = path.isAbsolute(f) ? f : path.resolve(projectDir, f);
    const norm = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(norm)) return;
    try { if (!fs.statSync(abs).isFile()) return; } catch (_e) { return; }
    seen.add(norm);
    out.push(abs.slice(0, 400));
  };
  if (db && db.ok && Array.isArray(db.entries) && db.entries.length) {
    for (const e of db.entries) {
      const ext = path.extname(String(e.file || '')).toLowerCase();
      if (SOURCE_EXT.has(ext)) add(e.file);
    }
  }
  // 再补源码树：用于发现“同名但没参与构建”的候选实现（active_implementation / excluded）
  try {
    for (const f of walk(projectDir, {
      maxDepth: 7,
      skipDirs: new Set(['node_modules', '.git', 'build', 'out', 'obj', 'Objects', 'Listings', 'dist', 'release', 'third_party', '.kittybro']),
      fileTest: (name) => SOURCE_EXT.has(path.extname(name).toLowerCase()),
    })) add(f);
  } catch (_e) { /* ignore */ }
  return out.slice(0, 1200);
}

function buildIndex(projectDir, db) {
  const files = sourceFiles(projectDir, db);
  const parsed = [];
  for (const abs of files) {
    let rel = abs;
    try { rel = path.relative(projectDir, abs).replace(/\\/g, '/'); } catch (_e) { rel = abs; }
    const p = parseFile(abs, rel);
    if (p) parsed.push({ abs, ...p });
  }
  return {
    backend: 'regex',
    projectDir,
    files: parsed,
    byName: buildByName(parsed),
    builtAt: Date.now(),
  };
}

function buildByName(files) {
  const map = new Map();
  for (const f of files) {
    for (const d of f.defs) {
      if (!map.has(d.name)) map.set(d.name, []);
      map.get(d.name).push({ file: f.rel, abs: f.abs, def: d });
    }
  }
  return map;
}

function findEntries(index, symbol) {
  return (index.byName.get(String(symbol || '')) || []).slice();
}

function activeStatus(index, db, projectDir, relFile) {
  if (!db || !db.ok) return { in_build: false, reason: 'no-compiledb', approximate: false };
  if (typeof relFile !== 'string') return { in_build: false, reason: 'no-file' };
  const abs = path.resolve(projectDir, relFile);
  const inDb = isFileInDb(db.entries, abs, projectDir);
  return {
    in_build: inDb,
    reason: db.approximate ? 'approximate-compiledb（Keil/IAR 近似参数，无法据此判定真实构建成员）' : (inDb ? 'in-compile-commands' : 'not-in-compile-commands'),
    approximate: !!db.approximate,
  };
}

function collectMacros(index, symbol, dbDefs) {
  const out = [];
  for (const f of index.files) {
    for (const m of f.macros) {
      if (m.name === symbol) out.push({ name: m.name, value: m.value, file: f.rel, line: m.line, source: 'source' });
    }
  }
  if (!out.length && dbDefs && Object.prototype.hasOwnProperty.call(dbDefs, symbol)) {
    out.push({ name: symbol, value: dbDefs[symbol], source: 'compile-command -D' });
  }
  return out.slice(0, 10);
}

function query(index, db, args) {
  const symbol = String((args && args.symbol) || '').trim();
  const wantFile = String((args && args.file) || '').trim().replace(/\\/g, '/');
  const include = new Set(Array.isArray(args && args.include) && args.include.length
    ? args.include
    : ['definition', 'signature', 'callers', 'callees', 'refs', 'macros', 'active_impl', 'indirect_calls']);
  const maxItems = Math.min(Math.max(Number(args && args.max_items) || 20, 1), 100);
  const depth = Math.min(Math.max(Number(args && args.depth) || 1, 1), 3);
  const dbDefs = db && db.ok ? collectDefines(db.entries.flatMap((e) => e.arguments || [])) : {};

  const entries = findEntries(index, symbol);
  if (!entries.length) {
    // 宏查询也算命中
    const macros = collectMacros(index, symbol, dbDefs);
    return {
      ok: true,
      found: !!(macros.length),
      symbol, kind: macros.length ? 'macro' : 'unknown',
      ...(macros.length ? { macros } : {}),
      confidence: 'low',
      note: macros.length ? '只找到宏定义：该符号不是函数/变量，或定义位于未索引的文件（第三方/生成目录）。' : `降级索引未找到符号 ${symbol}：可能定义在未索引文件、宏生成代码或外部库；请先构建生成 compile_commands.json，或用 read_file/search_text 精确定位。`,
      index: { backend: 'regex', compiledb: db && db.path ? db.path : '', compiledb_age_s: db ? db.age_s : null, approximate: !!(db && db.approximate) },
    };
  }

  let chosen = entries;
  if (wantFile) {
    const exact = entries.filter((e) => e.file === wantFile || e.file.endsWith('/' + wantFile) || wantFile.endsWith('/' + e.file));
    if (exact.length) chosen = exact;
  }
  let selected = chosen[0];
  if (db && db.ok && !db.approximate) {
    const inDb = chosen.find((e) => isFileInDb(db.entries, e.abs, index.projectDir));
    if (inDb) selected = inDb;
  }
  const f = index.files.find((x) => x.abs === selected.abs);
  const def = selected.def;
  const defLine = def.line;

  const result = { ok: true, found: true, symbol, kind: def.kind, file: selected.file };

  if (include.has('definition') || include.has('signature')) {
    const bodyLines = f ? f.origLines.slice(defLine - 1, Math.min(def.endLine, defLine + 39)) : [];
    const g = f ? guardAt(f.guards, defLine) : null;
    const active = g ? evalCond(g.cond, dbDefs) : null;
    result.definition = {
      file: selected.file,
      range: [defLine, def.endLine],
      signature: `${def.returnType || ''} ${def.name}(${def.params || ''})`.replace(/\s+/g, ' ').trim(),
      body: bodyLines.join('\n').slice(0, 3000),
      ifdef_active: active,
      ...(g ? { guard: g.cond } : {}),
    };
  }

  const entriesByFile = new Set(entries.map((e) => e.file));
  if (include.has('active_impl')) {
    const excluded = [];
    for (const e of entries) {
      if (e === selected) continue;
      const st = activeStatus(index, db, index.projectDir, e.file);
      if (st.in_build === false) excluded.push(e.file);
    }
    const selStatus = activeStatus(index, db, index.projectDir, selected.file);
    result.active_impl = {
      selected: selected.file,
      excluded,
      in_build: selStatus.in_build,
      reason: selStatus.reason,
      ...(entriesByFile.size > 1 ? { candidates: Array.from(entriesByFile) } : {}),
    };
  }

  if (include.has('callers') || include.has('indirect_calls')) {
    const callers = [];
    const seen = new Set();
    for (const file of index.files) {
      for (const c of file.calls) {
        if (c.name !== symbol) continue;
        if (file.abs === selected.abs && c.line === defLine) continue;
        const isr = /(?:_IRQHandler|_Handler)$/.test(file.rel.split('/').pop().replace(/\.[^.]+$/, ''));
        const key = `${file.rel}:${c.line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        callers.push({ symbol: file.rel.split('/').pop().replace(/\.[^.]+$/, ''), file: file.rel, line: c.line, via: isr ? 'isr' : 'direct', snippet: file.snippet(c.line, 140) });
        if (callers.length >= maxItems) break;
      }
      if (callers.length >= maxItems) break;
    }
    if (include.has('indirect_calls')) {
      for (const file of index.files) {
        for (const r of file.refs) {
          if (r.name !== symbol) continue;
          const key = `${file.rel}:${r.line}:fp`;
          if (seen.has(key)) continue;
          seen.add(key);
          callers.push({ symbol: file.rel.split('/').pop().replace(/\.[^.]+$/, ''), file: file.rel, line: r.line, via: 'function_pointer', snippet: file.snippet(r.line, 140) });
          if (callers.length >= maxItems) break;
        }
        if (callers.length >= maxItems) break;
      }
    }
    result.callers = callers;
    // 递归层数：depth>1 时继续找“调用者的调用者”（只沿直接调用扩展，函数指针不再递归）
    if (depth > 1 && callers.length) {
      const seenSyms = new Set([symbol, ...callers.map((c) => c.symbol)]);
      let frontier = Array.from(new Set(callers.filter((c) => c.via === 'direct').map((c) => c.symbol)));
      for (let level = 2; level <= depth && frontier.length && result.callers.length < maxItems; level++) {
        const next = [];
        for (const sym of frontier) {
          for (const file of index.files) {
            for (const c of file.calls) {
              if (c.name !== sym) continue;
              const callerSym = file.rel.split('/').pop().replace(/\.[^.]+$/, '');
              if (seenSyms.has(callerSym)) continue;
              seenSyms.add(callerSym);
              result.callers.push({
                symbol: callerSym, file: file.rel, line: c.line, via: 'direct', depth: level,
                snippet: file.snippet(c.line, 140),
              });
              next.push(callerSym);
              if (result.callers.length >= maxItems) break;
            }
            if (result.callers.length >= maxItems) break;
          }
          if (result.callers.length >= maxItems) break;
        }
        frontier = next;
      }
    }
  }

  if (include.has('callees') && f && def.bodyStart >= 0 && def.bodyEnd > def.bodyStart) {
    const bodyMasked = f.masked.slice(def.bodyStart, def.bodyEnd);
    const callees = [];
    const seen = new Set();
    const re = /\b([A-Za-z_]\w*)[ \t]*\(/g;
    let mm;
    while ((mm = re.exec(bodyMasked))) {
      const name = mm[1];
      if (NON_CALL.has(name) || name === symbol || seen.has(name)) continue;
      seen.add(name);
      callees.push({ symbol: name, line: lineOf(f.starts, def.bodyStart + mm.index) });
      if (callees.length >= maxItems) break;
    }
    result.callees = callees;
  }

  if (include.has('refs')) {
    const refs = [];
    const re = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
    for (const file of index.files) {
      let mm;
      while ((mm = re.exec(file.masked))) {
        const line = lineOf(file.starts, mm.index);
        refs.push({ file: file.rel, line, snippet: file.snippet(line, 140) });
        if (refs.length >= maxItems * 2) break;
      }
      if (refs.length >= maxItems * 2) break;
    }
    result.refs = refs;
  }

  if (include.has('macros')) {
    const macros = [];
    const seen = new Set();
    // 定义文件里可见的 #define（含未被函数体直接使用的超时/配置宏）
    if (f) {
      for (const m of f.macros) {
        if (seen.has(m.name) || macros.length >= maxItems) continue;
        seen.add(m.name);
        macros.push({ name: m.name, value: m.value, file: f.rel, line: m.line, source: 'source' });
      }
    }
    // 函数体里实际引用的宏（补上其它文件/编译参数带来的值）
    if (f && def.bodyStart >= 0) {
      const body = f.text.slice(def.bodyStart, def.bodyEnd);
      for (const mm of body.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)) {
        const name = mm[1];
        if (seen.has(name) || macros.length >= maxItems) continue;
        seen.add(name);
        const hit = collectMacros(index, name, dbDefs);
        if (hit.length) macros.push(hit[0]);
      }
    }
    result.macros = macros;
  }

  result.confidence = 'low';
  result.note = '降级索引（正则级）结论：置信度 low。若需编译器级语义（重载/模板/宏展开/函数指针可达），请生成 compile_commands.json 并安装 clangd 后重试。';
  result.index = {
    backend: 'regex',
    compiledb: db && db.path ? db.path : '',
    compiledb_age_s: db ? db.age_s : null,
    approximate: !!(db && db.approximate),
    files_indexed: index.files.length,
  };
  return result;
}

function impact(index, db, args) {
  const target = String((args && args.target) || 'func');
  const symbol = String((args && args.symbol) || '').trim();
  const q = query(index, db, { symbol, include: ['definition', 'callers', 'refs', 'indirect_calls', 'callees'], depth: 2, max_items: 100 });
  if (!q.found) return { ok: true, found: false, symbol, target, confidence: 'low', note: q.note, index: q.index };
  const callers = q.callers || [];
  const files = Array.from(new Set([q.file, ...callers.map((c) => c.file), ...(q.refs || []).map((r) => r.file)].filter(Boolean)));
  const direct = callers.filter((c) => c.via === 'direct');
  const indirect = callers.filter((c) => c.via !== 'direct');
  const isrCallers = callers.filter((c) => c.via === 'isr');
  const risk = [];
  if (isrCallers.length) risk.push(`ISR 上下文调用：${isrCallers.map((c) => c.symbol).join('、')}（注意阻塞/可重入）`);
  if (indirect.length) risk.push(`存在函数指针/回调引用 ${indirect.length} 处：改签名可能编译通过但运行期跳错`);
  if (target === 'struct' || target === 'macro') risk.push('宏/结构体变更影响面可能被条件编译放大：请核对 -D 宏与 #if 分支');
  if (!files.length) risk.push('未找到调用/引用：可能是导出符号、仅在汇编/链接脚本使用，或降级索引未覆盖');
  return {
    ok: true,
    found: true,
    symbol,
    target,
    direct_callers: direct.slice(0, 50),
    indirect_paths: indirect.slice(0, 50),
    files: files.slice(0, 50),
    tests_or_asserts_affected: [],
    risk_notes: risk,
    confidence: 'low',
    note: q.note,
    index: q.index,
  };
}

function activeImpl(index, db, args) {
  const file = String((args && args.file) || '').trim().replace(/\\/g, '/');
  if (!file) return { ok: false, found: false, error: '需要 file' };
  const st = activeStatus(index, db, index.projectDir, file);
  // 同名/同目录候选：找其它定义了相同函数集合的文件
  const baseName = path.basename(file).replace(/\.[^.]+$/, '');
  const siblings = new Set();
  for (const f of index.files) {
    const b = path.basename(f.rel).replace(/\.[^.]+$/, '');
    if (b === baseName) continue;
    const shared = f.defs.some((d) => d.kind === 'function' && (index.byName.get(d.name) || []).some((x) => x.file === file));
    if (shared) siblings.add(f.rel);
  }
  return {
    ok: true,
    file,
    in_build: st.in_build,
    reason: st.reason,
    counterpart: Array.from(siblings)[0] || '',
    candidates: Array.from(siblings).slice(0, 10),
    compiledb: db && db.path ? db.path : '',
    approximate: !!st.approximate,
    confidence: 'low',
    note: db && db.ok ? '' : (db && db.hint) || '未找到 compile_commands.json：无法可靠判断该文件是否参与构建。',
  };
}

module.exports = { buildIndex, query, impact, activeImpl, maskCode, evalCond, parseText, clearCache: () => fileCache.clear() };
