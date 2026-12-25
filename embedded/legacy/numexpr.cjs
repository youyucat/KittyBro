/* 轻量整数表达式求值：用于 CMSIS 头文件宏、链接脚本 ORIGIN/LENGTH 等纯算术常量表达式。
 * 支持：十进制/十六进制数字、K/M/G 后缀、+ - * / << >> | & ^ ~ 与括号；未知符号返回 NaN。 */

function parseNumberToken(tok) {
  let s = String(tok || '').trim().replace(/[uUlL]+$/g, '');
  if (!s) return NaN;
  let mul = 1;
  const suf = s.match(/^(.*?)([KMG])$/i);
  if (suf) {
    s = suf[1];
    const u = suf[2].toUpperCase();
    mul = u === 'K' ? 1024 : u === 'M' ? 1024 * 1024 : 1024 * 1024 * 1024;
  }
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16) * mul;
  if (/^0b[01]+$/i.test(s)) return parseInt(s.slice(2), 2) * mul;
  if (/^\d+$/.test(s)) return parseInt(s, 10) * mul;
  return NaN;
}

function tokenize(expr, symbols) {
  const out = [];
  let i = 0;
  const s = String(expr || '');
  // 先剥离类型转换，如 (uint32_t) / (size_t) / (BaseType_t)
  const clean = s.replace(/\(\s*(?:unsigned\s+|signed\s+|const\s+)?(?:u?int(?:8|16|32|64)_t|int|long|short|char|[A-Za-z_]\w*_t)\s*\*?\s*\)/gi, ' ');
  while (i < clean.length) {
    const c = clean[i];
    if (/\s/.test(c)) { i++; continue; }
    if (clean.startsWith('<<', i) || clean.startsWith('>>', i)) { out.push({ t: 'op', v: clean.slice(i, i + 2) }); i += 2; continue; }
    if ('+-*/|&^~()'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    if (/[0-9]/.test(c)) {
      let j = i;
      if (clean.startsWith('0x', i) || clean.startsWith('0X', i)) {
        j += 2;
        while (j < clean.length && /[0-9a-fA-F]/.test(clean[j])) j++;
      } else {
        while (j < clean.length && /[0-9]/.test(clean[j])) j++;
      }
      while (j < clean.length && /[uUlLKMGkmg]/.test(clean[j]) && !/[a-fA-F]/.test(clean[j])) j++;
      out.push({ t: 'num', v: parseNumberToken(clean.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < clean.length && /[A-Za-z0-9_]/.test(clean[j])) j++;
      const name = clean.slice(i, j);
      const val = symbols && Object.prototype.hasOwnProperty.call(symbols, name) ? Number(symbols[name]) : NaN;
      out.push({ t: 'num', v: val });
      i = j;
      continue;
    }
    i++;
  }
  return out;
}

function evalTokens(tokens) {
  let pos = 0;
  function peek() { return tokens[pos]; }
  function parsePrimary() {
    const tk = tokens[pos];
    if (!tk) return NaN;
    if (tk.t === 'num') { pos++; return tk.v; }
    if (tk.t === 'op' && tk.v === '(') {
      pos++;
      const v = parseExpr(0);
      if (tokens[pos] && tokens[pos].t === 'op' && tokens[pos].v === ')') pos++;
      return v;
    }
    if (tk.t === 'op' && (tk.v === '~' || tk.v === '-' || tk.v === '+')) {
      pos++;
      const v = parsePrimary();
      if (tk.v === '~') return ~v;
      if (tk.v === '-') return -v;
      return v;
    }
    return NaN;
  }
  const PREC = { '|': 1, '^': 2, '&': 3, '<<': 4, '>>': 4, '+': 5, '-': 5, '*': 6, '/': 6 };
  function parseExpr(minPrec) {
    let left = parsePrimary();
    while (true) {
      const tk = peek();
      if (!tk || tk.t !== 'op' || !(tk.v in PREC)) break;
      const prec = PREC[tk.v];
      if (prec < minPrec) break;
      pos++;
      const right = parseExpr(prec + 1);
      switch (tk.v) {
        case '|': left = (left | right) >>> 0; break;
        case '^': left = (left ^ right) >>> 0; break;
        case '&': left = (left & right) >>> 0; break;
        case '<<': left = left * Math.pow(2, right); break;
        case '>>': left = Math.floor(left / Math.pow(2, right)); break;
        case '+': left = left + right; break;
        case '-': left = left - right; break;
        case '*': left = left * right; break;
        case '/': left = right === 0 ? NaN : Math.trunc(left / right); break;
        default: break;
      }
      if (Number.isNaN(left)) break;
    }
    return left;
  }
  const v = parseExpr(0);
  return Number.isFinite(v) ? v : NaN;
}

function evalIntExpr(expr, symbols) {
  const tokens = tokenize(expr, symbols);
  if (!tokens.length) return NaN;
  const v = evalTokens(tokens);
  if (!Number.isFinite(v)) return NaN;
  return Math.trunc(v);
}

/** 解析 "0x08000000" / "512K" / "128K" 这类容量或地址字面量（字节） */
function parseSizeBytes(s) {
  const v = evalIntExpr(String(s || '').trim().replace(/,$/, ''), null);
  return Number.isFinite(v) ? v : NaN;
}

/** 展开宏（最多 depth 层），用于 #define A (B + 0x10) 形式 */
function resolveDefine(name, defines, depth) {
  const d = depth || 0;
  if (d > 8) return NaN;
  if (!defines || !Object.prototype.hasOwnProperty.call(defines, name)) return NaN;
  const raw = String(defines[name] || '').trim();
  if (!raw) return NaN;
  const direct = parseNumberToken(raw);
  if (!Number.isNaN(direct) && /^[0-9xXa-fA-FuUlLkKmMgG+\s()*&|^~<>-]+$/.test(raw.replace(/^\(+|\)+$/g, ''))) {
    const v = evalIntExpr(raw, null);
    if (!Number.isNaN(v)) return v;
  }
  // 收集表达式中的标识符，尝试递归解析
  const symbols = {};
  const ids = raw.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
  for (const id of ids) {
    if (defines[id] !== undefined) {
      const v = resolveDefine(id, defines, d + 1);
      if (!Number.isNaN(v)) symbols[id] = v;
    }
  }
  return evalIntExpr(raw, symbols);
}

module.exports = { evalIntExpr, parseNumberToken, parseSizeBytes, resolveDefine };
