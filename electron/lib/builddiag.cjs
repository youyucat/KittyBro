/* 构建日志解析：把 GCC/Keil/CMake/ESP-IDF/ld 的原始输出提炼成结构化诊断。确定性、无模型调用。 */

const GCC_RE = /^(.+?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.+)$/i;
const KEIL_RE = /^(.+?)\((\d+)\):\s*(fatal error|error|warning)\s*(?:[:：]\s*)?(?:#?([A-Z]?\d+)(?:-[A-Za-z])?\s*[:：]\s*)?(.+)$/i;
const LINK_UNDEF_RE = /undefined reference to\s+[`'"]([^`'"]+)[`'"]?/i;
const LINK_UNDEF_KEIL_RE = /Undefined symbol\s+([A-Za-z_@][\w@$]*)/i;
const LINK_MULTI_RE = /multiple definition of\s+[`'"]([^`'"]+)[`'"]?/i;
const LINK_MULTI_KEIL_RE = /Symbol\s+([A-Za-z_]\w*)\s+multiply defined/i;
const REGION_OVERFLOW_RE = /region\s+[`'"]?([A-Za-z0-9_.-]+)[`'"]?\s+overflowed by\s+(\d+)\s+bytes/i;
const NO_ROOM_KEIL_RE = /(?:No space in execution regions|No room in execution regions|Execution region.*?exceeds|L6406E|L6407E|L6220E)[^\n]*/i;
const ENV_PATTERNS = [
  /'[^']+' is not recognized as an internal or external command/i,
  /"[^"]+" is not recognized as an internal or external command/i,
  /'[^']+' 不是内部或外部命令/i,
  /command not found/i,
  /No such file or directory.*(?:gcc|g\+\+|make|cmake|idf\.py|west|pio|ninja|arm-none-eabi)/i,
  /(?:gcc|g\+\+|make|cmake|idf\.py|west|pio|ninja|arm-none-eabi[\w-]*)\s*:\s*(?:not found|No such file|Permission denied)/i,
  /CMake Error[^\n]*Could NOT find/i,
  /CMake Error[^\n]*could not find/i,
  /The term '[^']+' is not recognized/i,
  /(?:python|py)\s*:\s*(?:can't open file|No such file)/i,
  /ModuleNotFoundError:\s*No module named\s+'([^']+)'/i,
  /Permission denied/i,
];

function cleanMsg(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function inferCategory(message, code, severity) {
  const m = String(message || '').toLowerCase();
  if (severity === 'warning') return 'warning';
  if (code && /^L6(?:218|207)|^L6218|^L6200/i.test(String(code))) return 'undefined-symbol';
  if (/no such file or directory|file not found|cannot open source/.test(m) && /(\.h\b|header)/.test(m)) return 'missing-header';
  if (/no such file or directory/.test(m) && /#include/.test(m)) return 'missing-header';
  if (/undefined reference|undefined symbol|unresolved external|未定义/.test(m) || /^20$/.test(String(code || ''))) return 'undefined-symbol';
  if (/multiple definition|multiply defined|redefinition of|重定义/.test(m)) return 'multiple-definition';
  if (/overflowed by|will not fit|no space in execution|no room in execution|region .* overflow/.test(m)) return 'linker-overflow';
  if (/invalid operands|expected .* before|syntax error|stray|missing terminating|expected ';'|expected '\)'|格式化|标识符/.test(m)) return 'syntax';
  if (/incompatible|invalid conversion|cannot convert|no matching function|too few arguments|too many arguments|implicit declaration|assignment .* from|undeclared|not declared|undefined identifier|unknown type name|no member named|类型/.test(m)) return 'type';
  if (/warning/.test(severity)) return 'warning';
  return 'other';
}

function parseBuildLog(lines) {
  const arr = Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/);
  const errors = [];
  const warnings = [];
  const notes = [];
  const envIssues = [];
  const undefinedSymbols = [];
  const multipleDefinitions = [];
  const regionOverflows = [];
  const warningCodes = {};
  let keilSummary = null;
  const seen = new Set();

  const pushDiag = (list, d) => {
    const key = `${d.file || ''}|${d.line || ''}|${d.col || ''}|${d.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (list.length < 80) list.push(d);
  };

  for (let i = 0; i < arr.length; i++) {
    const rawLine = String(arr[i] || '');
    const line = rawLine.replace(/\s+$/, '');
    if (!line.trim()) continue;
    // 跳过构建器自己的 "$ cmd" / "(cwd: ...)" 提示
    if (/^\s*\$ /.test(line) || /^\s*\(cwd:/.test(line)) continue;

    const ks = line.match(/(\d+)\s+Error\(s\),\s*(\d+)\s+Warning\(s\)/i);
    if (ks) { keilSummary = { errors: Number(ks[1]), warnings: Number(ks[2]) }; continue; }

    // 编译器诊断（GCC / armclang / clang）
    let m = line.match(GCC_RE);
    if (m && !/^\s*In file included/.test(m[1])) {
      const sevRaw = m[4].toLowerCase();
      const sev = sevRaw.includes('error') ? 'error' : sevRaw === 'warning' ? 'warning' : 'note';
      let msg = cleanMsg(m[5]);
      let code = '';
      const codeM = msg.match(/\[(-W[^\]]+)\]$/);
      if (codeM) { code = codeM[1]; msg = msg.slice(0, codeM.index).trim(); }
      const d = { file: m[1].trim(), line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined, severity: sev, message: msg, code, category: inferCategory(msg, code, sev) };
      if (sev === 'error') pushDiag(errors, d);
      else if (sev === 'warning') { pushDiag(warnings, d); warningCodes[code || 'other'] = (warningCodes[code || 'other'] || 0) + 1; }
      else pushDiag(notes, d);
      continue;
    }

    // Keil armcc / armclang 诊断：file(line): error: #20: ...
    m = line.match(KEIL_RE);
    if (m) {
      const sev = m[3].toLowerCase();
      const code = m[4] ? (/^[A-Za-z]/.test(m[4]) ? m[4] : `#${m[4]}`) : '';
      const msg = cleanMsg(m[5]);
      const d = { file: m[1].trim(), line: Number(m[2]), severity: sev, message: msg, code, category: inferCategory(msg, m[4], sev) };
      if (sev === 'error') pushDiag(errors, d);
      else { pushDiag(warnings, d); warningCodes[m[4] ? `#${m[4]}` : 'other'] = (warningCodes[m[4] ? `#${m[4]}` : 'other'] || 0) + 1; }
      continue;
    }

    // 链接错误：undefined reference / Undefined symbol
    m = line.match(LINK_UNDEF_RE) || line.match(LINK_UNDEF_KEIL_RE);
    if (m && !/^\s*error:/.test(line)) {
      const sym = m[1].trim();
      if (sym && !undefinedSymbols.includes(sym)) undefinedSymbols.push(sym);
      pushDiag(errors, { severity: 'error', category: 'undefined-symbol', message: cleanMsg(line), code: 'L6218E/ld', symbol: sym });
      continue;
    }
    // 多重定义
    m = line.match(LINK_MULTI_RE) || line.match(LINK_MULTI_KEIL_RE);
    if (m) {
      const sym = m[1].trim();
      if (sym && !multipleDefinitions.includes(sym)) multipleDefinitions.push(sym);
      pushDiag(errors, { severity: 'error', category: 'multiple-definition', message: cleanMsg(line), symbol: sym });
      continue;
    }
    // 区域溢出
    m = line.match(REGION_OVERFLOW_RE);
    if (m) {
      regionOverflows.push({ region: m[1], bytes: Number(m[2]) });
      pushDiag(errors, { severity: 'error', category: 'linker-overflow', message: cleanMsg(line) });
      continue;
    }
    if (NO_ROOM_KEIL_RE.test(line)) {
      pushDiag(errors, { severity: 'error', category: 'linker-overflow', message: cleanMsg(line) });
      continue;
    }

    // CMake Error
    if (/^CMake Error/i.test(line)) {
      const parts = [line];
      // CMake Error at file(line): 下一两行通常是原因
      if (i + 1 < arr.length && arr[i + 1] && !/^CMake Error/.test(arr[i + 1])) parts.push(arr[i + 1]);
      const msg = cleanMsg(parts.join(' '));
      const fm = line.match(/^CMake Error at (.+?)\((\d+)\):/i) || line.match(/^CMake Error at (.+?):(\d+)/i);
      pushDiag(errors, {
        severity: 'error', category: /could not find|not found|No such/i.test(msg) ? 'env' : 'other',
        message: msg, file: fm ? fm[1] : undefined, line: fm ? Number(fm[2]) : undefined,
      });
      if (/could not find|not found|No such/i.test(msg)) envIssues.push(msg);
      continue;
    }

    // 驱动/工具链级错误：如 "arm-none-eabi-gcc: error: xxx.c: No such file or directory"
    const drv = line.match(/^(.*?(?:gcc|g\+\+|clang(?:-\d+)?|ld|lld|armclang|armcc|cc1(?:plus)?|collect2|idf\.py|cmake|ninja|make)(?:\.exe)?[^:\n]*):\s*(?:fatal error|error):\s*(.+)$/i);
    if (drv) {
      const msg = cleanMsg(drv[2]);
      const isEnv = /no such file|not found|cannot find|permission denied|invalid argument|unrecognized/i.test(msg);
      pushDiag(errors, { severity: 'error', category: isEnv ? 'env' : 'other', message: cleanMsg(line) });
      if (isEnv && !envIssues.includes(cleanMsg(line))) envIssues.push(cleanMsg(line));
      continue;
    }

    // 环境类错误
    let envHit = '';
    for (const re of ENV_PATTERNS) { if (re.test(line)) { envHit = cleanMsg(line); break; } }
    if (envHit && !/warning/i.test(line)) {
      if (!envIssues.includes(envHit)) envIssues.push(envHit);
      pushDiag(errors, { severity: 'error', category: 'env', message: envHit });
      continue;
    }

    // 通用 error: 行（如 ninja/ESP-IDF/python 输出）
    if (/\bFAILED:\s/.test(line)) {
      pushDiag(errors, { severity: 'error', category: 'other', message: cleanMsg(line) });
      continue;
    }
    if (/^(?:Traceback \(most recent call last\)|ModuleNotFoundError|ImportError|FileNotFoundError)/.test(line)) {
      if (/Error:/.test(line)) pushDiag(errors, { severity: 'error', category: 'env', message: cleanMsg(line) });
      continue;
    }
  }

  const categories = {};
  for (const e of errors) categories[e.category] = (categories[e.category] || 0) + 1;
  return {
    errors, warnings, notes, envIssues, undefinedSymbols, multipleDefinitions, regionOverflows,
    warningCodes, keilSummary, categories,
    error_count: errors.length, warning_count: warnings.length,
  };
}

module.exports = { parseBuildLog, inferCategory };
