/* 极简 YAML 子集解析器（P0-2 测试计划专用）。
 * 支持：缩进映射/数组、行内 [a, b] / {k: v}、单双引号、注释、数字/布尔/null。
 * 不支持：锚点、多文档、块标量（| / >）、复杂嵌套流式语法。遇到不支持结构时抛错，由校验器转成可读错误。 */

function stripComment(line) {
  let q = '';
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '\\' && q === '"') { i++; continue; }
      if (c === q) q = '';
      continue;
    }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth = Math.max(0, depth - 1);
    else if (c === '#' && depth === 0 && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function indentOf(line) {
  const m = line.match(/^[ \t]*/);
  return m ? m[0].replace(/\t/g, '  ').length : 0;
}

function splitTop(s, sep) {
  const out = [];
  let cur = '';
  let q = '';
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      cur += c;
      if (c === '\\' && q === '"') { cur += s[++i] || ''; continue; }
      if (c === q) q = '';
      continue;
    }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

function findKeyColon(s) {
  let q = '';
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '\\' && q === '"') { i++; continue; }
      if (c === q) q = '';
      continue;
    }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === ':' && depth === 0) {
      if (i === s.length - 1 || /\s/.test(s[i + 1])) return i;
    }
  }
  return -1;
}

function parseScalar(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try { return JSON.parse(s); } catch (_e) { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('[') && s.endsWith(']')) {
    const body = s.slice(1, -1).trim();
    if (!body) return [];
    return splitTop(body, ',').map((x) => parseScalar(x));
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const body = s.slice(1, -1).trim();
    const obj = {};
    if (!body) return obj;
    for (const part of splitTop(body, ',')) {
      const i = findKeyColon(part);
      if (i < 0) { obj[String(parseScalar(part))] = true; continue; }
      const k = parseScalar(part.slice(0, i));
      obj[String(k)] = parseScalar(part.slice(i + 1));
    }
    return obj;
  }
  if (/^(true|yes|on)$/i.test(s)) return true;
  if (/^(false|no|off)$/i.test(s)) return false;
  if (/^(null|~)$/i.test(s)) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
  return s;
}

function parseYaml(text) {
  const rawLines = String(text || '').split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const noComment = stripComment(rawLines[i]);
    if (!noComment.trim()) continue;
    if (/^\s*---\s*$/.test(noComment)) { if (lines.length) break; else continue; }
    lines.push({ text: noComment.replace(/\s+$/, ''), indent: indentOf(noComment), no: i + 1 });
  }
  let pos = 0;

  function parseNode(indent) {
    if (pos >= lines.length) return null;
    const line = lines[pos];
    if (line.indent < indent) return null;
    const isList = /^-\s|^-$/.test(line.text.slice(line.indent));
    return isList ? parseList(line.indent) : parseMap(line.indent);
  }

  function parseMap(indent) {
    const obj = {};
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent !== indent) break;
      const content = line.text.slice(indent);
      if (/^-\s|^-$/.test(content)) break;
      const ci = findKeyColon(content);
      if (ci < 0) throw new Error(`第 ${line.no} 行不是合法的 key: value`);
      const key = String(parseScalar(content.slice(0, ci)));
      const rest = content.slice(ci + 1).trim();
      pos++;
      if (rest) {
        obj[key] = parseScalar(rest);
      } else if (pos < lines.length && lines[pos].indent > indent) {
        obj[key] = parseNode(lines[pos].indent);
      } else obj[key] = null;
    }
    return obj;
  }

  function parseList(indent) {
    const arr = [];
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent !== indent) break;
      const content = line.text.slice(indent);
      const m = content.match(/^-\s?(.*)$/);
      if (!m) break;
      const rest = m[1].trim();
      pos++;
      if (!rest) {
        arr.push(pos < lines.length && lines[pos].indent > indent ? parseNode(lines[pos].indent) : null);
        continue;
      }
      const ci = findKeyColon(rest);
      if (ci >= 0 && !rest.startsWith('{') && !rest.startsWith('[')) {
        // 列表项本身是映射："- key: value" + 后续同缩进子行
        const item = {};
        const key = String(parseScalar(rest.slice(0, ci)));
        const val = rest.slice(ci + 1).trim();
        if (val) item[key] = parseScalar(val);
        else if (pos < lines.length && lines[pos].indent > indent) item[key] = parseNode(lines[pos].indent);
        else item[key] = null;
        if (pos < lines.length && lines[pos].indent > indent) {
          const child = parseMap(lines[pos].indent);
          for (const [k, v] of Object.entries(child)) if (!(k in item)) item[k] = v;
        }
        arr.push(item);
      } else {
        arr.push(parseScalar(rest));
        // 标量列表项后面不应再有更深缩进
        if (pos < lines.length && lines[pos].indent > indent) {
          throw new Error(`第 ${lines[pos].no} 行缩进异常：标量列表项后不应有更深层级`);
        }
      }
    }
    return arr;
  }

  const out = parseNode(lines.length ? lines[0].indent : 0);
  return out === null ? {} : out;
}

module.exports = { parseYaml, parseScalar };
