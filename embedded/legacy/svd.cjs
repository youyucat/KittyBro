/* 外设寄存器定义检索：
 * 1) CMSIS-SVD XML 解析（外设 → 寄存器 → 位域 → 枚举值，支持 derivedFrom 继承）
 * 2) CMSIS C 头文件回退解析（*_BASE、((XXX_TypeDef *) XXX_BASE)、XXX_TypeDef 结构体、位宏 *_Pos/_Msk）
 * 只读、无第三方依赖；结果按文件 mtime 缓存。 */
const fs = require('fs');
const path = require('path');
const { resolveDefine, evalIntExpr } = require('./numexpr.cjs');

/* ------------------------------ 通用工具 ------------------------------ */
function parseHexOrDec(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return NaN;
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (/^#[0-9a-f]+$/i.test(s)) return parseInt(s.slice(1), 16);
  const n = evalIntExpr(s, null);
  return Number.isFinite(n) ? n : NaN;
}
function hex(n, pad) {
  if (!Number.isFinite(Number(n))) return '';
  return '0x' + Math.max(0, Number(n)).toString(16).toUpperCase().padStart(pad || 8, '0');
}
function decodeXml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');
}

/* ------------------------------ SVD 解析 ------------------------------ */
const SVD_TAGS = new Set([
  'device', 'name', 'version', 'description', 'cpu', 'peripherals', 'peripheral', 'baseAddress',
  'registers', 'register', 'addressOffset', 'size', 'resetValue', 'access', 'fields', 'field',
  'bitOffset', 'bitWidth', 'bitRange', 'lsb', 'msb', 'enumeratedValues', 'enumeratedValue',
  'value', 'isDefault', 'dim', 'dimIncrement', 'dimIndex', 'headerStructName',
]);
const SVD_CONTAINERS = new Set(['device', 'peripherals', 'peripheral', 'registers', 'register', 'fields', 'field', 'enumeratedValues']);

function parseXmlTree(xml) {
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const parent = stack[stack.length - 1];
    if (m[1] !== undefined) { // CDATA
      if (parent && parent.tag !== '#root') parent.text += m[1];
      continue;
    }
    if (m[2]) { // closing
      if (stack.length > 1 && stack[stack.length - 1].tag === m[2]) stack.pop();
      continue;
    }
    if (m[3]) { // opening
      const tag = m[3];
      const attrs = {};
      const attrStr = m[4] || '';
      const are = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"|([A-Za-z_][\w:.-]*)\s*=\s*'([^']*)'/g;
      let am;
      while ((am = are.exec(attrStr))) {
        attrs[am[1] || am[3]] = decodeXml(am[2] !== undefined ? am[2] : am[4]);
      }
      const selfClose = !!m[5];
      if (SVD_TAGS.has(tag)) {
        const node = { tag, attrs, children: [], text: '' };
        parent.children.push(node);
        if (!selfClose) stack.push(node);
      } else if (!selfClose) {
        // 非白名单标签不建节点，但仍需正确匹配闭合：压入占位
        stack.push({ tag, attrs, children: [], text: '', skip: true });
      }
      continue;
    }
    if (m[6] !== undefined && parent && !parent.skip) parent.text += decodeXml(m[6]);
  }
  return root;
}

function child(node, tag) {
  if (!node) return null;
  return (node.children || []).find((c) => c.tag === tag) || null;
}
function children(node, tag) {
  if (!node) return [];
  return (node.children || []).filter((c) => c.tag === tag);
}
function textOf(node, tag) {
  const c = child(node, tag);
  return c ? String(c.text || '').trim() : '';
}

function parseFieldNode(node) {
  const name = textOf(node, 'name');
  const desc = textOf(node, 'description');
  const access = textOf(node, 'access');
  let bitOffset = parseHexOrDec(textOf(node, 'bitOffset'));
  let bitWidth = parseHexOrDec(textOf(node, 'bitWidth'));
  const bitRange = textOf(node, 'bitRange');
  if (bitRange) {
    const bm = bitRange.match(/\[\s*(\d+)\s*:\s*(\d+)\s*\]/);
    if (bm) { bitWidth = Number(bm[1]) - Number(bm[2]) + 1; bitOffset = Number(bm[2]); }
  }
  if (!Number.isFinite(bitOffset)) {
    const lsb = parseHexOrDec(textOf(node, 'lsb'));
    const msb = parseHexOrDec(textOf(node, 'msb'));
    if (Number.isFinite(lsb) && Number.isFinite(msb)) { bitOffset = lsb; bitWidth = msb - lsb + 1; }
  }
  if (!Number.isFinite(bitOffset)) bitOffset = 0;
  if (!Number.isFinite(bitWidth) || bitWidth <= 0) bitWidth = 1;
  const enumerations = [];
  for (const evs of children(node, 'enumeratedValues')) {
    for (const ev of children(evs, 'enumeratedValue')) {
      enumerations.push({
        name: textOf(ev, 'name'),
        description: textOf(ev, 'description'),
        value: parseHexOrDec(textOf(ev, 'value')),
        isDefault: /^(true|1)$/i.test(textOf(ev, 'isDefault')),
      });
    }
  }
  const out = { name, description: desc, bitOffset, bitWidth };
  if (access) out.access = access;
  if (enumerations.length) out.enumeratedValues = enumerations.slice(0, 24);
  if (node.attrs && node.attrs.derivedFrom) out.derivedFrom = node.attrs.derivedFrom;
  return out;
}

function parseRegisterNode(node) {
  const name = textOf(node, 'name');
  const desc = textOf(node, 'description');
  const offset = parseHexOrDec(textOf(node, 'addressOffset'));
  const size = parseHexOrDec(textOf(node, 'size'));
  const reset = parseHexOrDec(textOf(node, 'resetValue'));
  const access = textOf(node, 'access');
  const dim = parseHexOrDec(textOf(node, 'dim'));
  const dimInc = parseHexOrDec(textOf(node, 'dimIncrement'));
  const fields = [];
  for (const fs2 of children(node, 'fields')) {
    for (const f of children(fs2, 'field')) fields.push(parseFieldNode(f));
  }
  const reg = {
    name, description: desc,
    addressOffset: Number.isFinite(offset) ? offset : 0,
    size: Number.isFinite(size) ? size : 32,
    resetValue: Number.isFinite(reset) ? reset : 0,
    access: access || 'read-write',
    fields,
  };
  if (node.attrs && node.attrs.derivedFrom) reg.derivedFrom = node.attrs.derivedFrom;
  if (Number.isFinite(dim) && dim > 1 && Number.isFinite(dimInc)) { reg.dim = dim; reg.dimIncrement = dimInc; }
  return reg;
}

function parseSvdXml(xml) {
  const root = parseXmlTree(xml);
  const device = root.children.find((n) => n.tag === 'device') || root;
  const peripherals = [];
  for (const ps of children(device, 'peripherals')) {
    for (const pn of children(ps, 'peripheral')) {
      const regs = [];
      for (const rs of children(pn, 'registers')) {
        for (const rn of children(rs, 'register')) regs.push(parseRegisterNode(rn));
      }
      peripherals.push({
        name: textOf(pn, 'name'),
        description: textOf(pn, 'description'),
        baseAddress: parseHexOrDec(textOf(pn, 'baseAddress')),
        derivedFrom: (pn.attrs && pn.attrs.derivedFrom) || '',
        registers: regs,
      });
    }
  }
  // 外设 derivedFrom 继承
  const byName = new Map(peripherals.map((p) => [p.name, p]));
  const resolvePeriph = (p, seen) => {
    if (!p.derivedFrom || !byName.has(p.derivedFrom)) return p;
    if (seen.has(p.name)) return p;
    seen.add(p.name);
    const base = resolvePeriph(byName.get(p.derivedFrom), seen);
    if (!p.registers.length) p.registers = base.registers.map((r) => ({ ...r, fields: (r.fields || []).map((f) => ({ ...f })) }));
    if (!p.baseAddress && Number.isFinite(base.baseAddress)) p.baseAddress = base.baseAddress;
    return p;
  };
  for (const p of peripherals) resolvePeriph(p, new Set());
  // 寄存器 derivedFrom 继承（同外设内查找）
  for (const p of peripherals) {
    const regMap = new Map(p.registers.map((r) => [r.name, r]));
    for (const r of p.registers) {
      if (r.derivedFrom && regMap.has(r.derivedFrom) && !r.fields.length) {
        const b = regMap.get(r.derivedFrom);
        r.fields = (b.fields || []).map((f) => ({ ...f }));
      }
    }
  }
  return {
    device: textOf(device, 'name') || path.basename(''),
    version: textOf(device, 'version') || '',
    description: textOf(device, 'description') || '',
    peripherals: peripherals.filter((p) => p.name),
  };
}

/* ------------------------------ CMSIS 头文件解析 ------------------------------ */
const TYPE_SIZES = {
  uint8_t: 1, int8_t: 1, char: 1, uint16_t: 2, int16_t: 2, short: 2,
  uint32_t: 4, int32_t: 4, int: 4, long: 4, uint64_t: 8, int64_t: 8, double: 8, float: 4,
};
const RESERVED_RE = /^(RESERVED|reserved|_reserved|RSVD|rsvd)/;

function stripCComments(text) {
  return String(text || '')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

function parseCmsisHeader(text, filePath) {
  const clean = stripCComments(text).replace(/\\\r?\n/g, ' ');
  const defines = {};
  const dRe = /^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)[ \t]+(.+?)\s*$/gm;
  let dm;
  while ((dm = dRe.exec(clean))) {
    const name = dm[1];
    if (defines[name] === undefined) defines[name] = dm[2].trim();
  }
  const resolveCache = new Map();
  const resolve = (name) => {
    if (resolveCache.has(name)) return resolveCache.get(name);
    resolveCache.set(name, NaN); // 防环
    const v = resolveDefine(name, defines, 0);
    resolveCache.set(name, v);
    return v;
  };
  // 结构体：typedef struct { ... } XXX_TypeDef;
  const structs = {};
  const sRe = /typedef\s+struct\s*(?:__packed\s*)?\{([\s\S]*?)\}\s*([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
  let sm;
  while ((sm = sRe.exec(clean))) {
    const body = sm[1];
    const typeName = sm[2];
    const regs = [];
    let offset = 0;
    const stmts = body.split(';');
    for (const rawStmt of stmts) {
      const stmt = rawStmt.replace(/\s+/g, ' ').trim();
      if (!stmt) continue;
      // 跳过位域声明（uint32_t x : 1）
      if (/:\s*\d+\s*$/.test(stmt)) continue;
      const mm = stmt.match(/^(?:(?:volatile|__IO|__I|__O|__IOM|const|__IM|__OM)\s+)*(?:(?:unsigned|signed)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[\s*([^\]]+?)\s*\])?\s*$/);
      if (!mm) continue;
      const typeWord = mm[1];
      const baseSize = TYPE_SIZES[typeWord];
      if (!baseSize) continue;
      const name = mm[2];
      let count = 1;
      if (mm[3] !== undefined) {
        const c = /^\d+$/.test(mm[3].trim()) ? Number(mm[3].trim()) : resolve(mm[3].trim());
        count = Number.isFinite(c) && c > 0 ? c : 1;
      }
      const entry = { name, offset, size: baseSize, count, isReserved: RESERVED_RE.test(name) };
      regs.push(entry);
      offset += baseSize * count;
    }
    structs[typeName] = { name: typeName, sizeBytes: offset, members: regs };
  }

  // 外设实例： #define TIM1 ((TIM_TypeDef *) TIM1_BASE)
  const instances = {};
  const iRe = /#\s*define\s+([A-Z][A-Za-z0-9_]*)\s+\(\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\*\s*\)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g;
  let im;
  while ((im = iRe.exec(clean))) {
    const inst = im[1];
    const type = im[2];
    if (!structs[type]) continue;
    const base = resolve(im[3]);
    instances[inst] = { name: inst, type, base };
  }
  // 回退：通过 XXX_BASE 宏 + 类型前缀猜实例（GD32 / 部分厂商头文件）
  const lowerTypes = Object.keys(structs).map((t) => ({ type: t, prefix: t.replace(/_(TypeDef|Type|typedef)$/i, '').toUpperCase() }));
  for (const k of Object.keys(defines)) {
    if (!/_BASE$/.test(k)) continue;
    const inst = k.slice(0, -5);
    if (instances[inst] || !/^[A-Z][A-Z0-9_]*$/.test(inst)) continue;
    const cands = [];
    let stripped = inst.replace(/\d+[A-Z]?$/, '');
    cands.push(stripped, inst.replace(/[A-Z]$/, ''), inst.replace(/\d+$/, ''));
    let hit = null;
    for (const cand of cands) {
      hit = lowerTypes.find((t) => t.prefix === cand);
      if (hit) break;
    }
    if (hit) {
      const base = resolve(k);
      if (Number.isFinite(base)) instances[inst] = { name: inst, type: hit.type, base };
    }
  }
  return { file: filePath, defines, structs, instances, resolve };
}

function popcount(n) {
  let v = (Number(n) >>> 0);
  let c = 0;
  while (v) { v &= (v - 1); c++; }
  return c;
}
function trailingZeros(n) {
  let v = Number(n) >>> 0;
  if (!v) return 0;
  let c = 0;
  while ((v & 1) === 0) { v >>>= 1; c++; }
  return c;
}

function extractHeaderFields(index, typePrefix, regName) {
  const prefix = `${typePrefix}_${regName}_`.toUpperCase();
  const groups = new Map();
  for (const key of Object.keys(index.defines)) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    if (!rest) continue;
    let fieldName = rest;
    let kind = 'raw';
    const restU = rest.toUpperCase();
    if (/_POS$/.test(restU)) { fieldName = rest.slice(0, -4); kind = 'pos'; }
    else if (/_MSK$/.test(restU)) { fieldName = rest.slice(0, -4); kind = 'msk'; }
    else if (/_(MASK|POS|BASE|IRQN)$/.test(restU)) continue;
    if (!/^[A-Z0-9_]+$/.test(fieldName)) continue;
    const g = groups.get(fieldName) || {};
    g[kind] = key;
    if (!g._order && g._order !== 0) g._order = groups.size;
    groups.set(fieldName, g);
  }
  const out = [];
  for (const [name, g] of groups) {
    let bitOffset = NaN;
    let bitWidth = 1;
    if (g.pos) {
      bitOffset = index.resolve(g.pos);
      if (g.msk) {
        const mask = index.resolve(g.msk);
        if (Number.isFinite(mask) && mask) bitWidth = popcount(mask);
      }
    } else if (g.msk) {
      const mask = index.resolve(g.msk);
      if (Number.isFinite(mask) && mask) { bitOffset = trailingZeros(mask); bitWidth = popcount(mask); }
    } else if (g.raw) {
      const mask = index.resolve(g.raw);
      if (Number.isFinite(mask) && mask > 0) { bitOffset = trailingZeros(mask); bitWidth = popcount(mask); }
    }
    if (!Number.isFinite(bitOffset)) continue;
    out.push({ name, bitOffset, bitWidth });
  }
  out.sort((a, b) => a.bitOffset - b.bitOffset || a.name.localeCompare(b.name));
  return out.slice(0, 64);
}

/* ESP-IDF 风格寄存器宏解析：GPIO_OUT_REG / GPIO_OUT_DATA_S / GPIO_OUT_DATA_V */
function extractRegMacroFields(index, fullKey) {
  const pre = fullKey + '_';
  const groups = new Map();
  for (const k of Object.keys(index.defines)) {
    if (!k.startsWith(pre)) continue;
    const rest = k.slice(pre.length);
    if (!rest) continue;
    let field = rest;
    let kind = 'raw';
    if (/_S$/.test(rest)) { field = rest.slice(0, -2); kind = 'S'; }
    else if (/_V$/.test(rest)) { field = rest.slice(0, -2); kind = 'V'; }
    else if (/_M$/.test(rest)) { field = rest.slice(0, -2); kind = 'M'; }
    else if (/_REG$/.test(rest) || /_(?:S|V|M)$/.test(rest)) continue;
    if (!/^[A-Z0-9_]+$/.test(field)) continue;
    const g = groups.get(field) || {};
    g[kind] = k;
    groups.set(field, g);
  }
  const out = [];
  for (const [name, g] of groups) {
    let bitOffset = NaN;
    let bitWidth = 1;
    if (g.S) {
      const s = index.resolve(g.S);
      if (Number.isFinite(s)) bitOffset = s;
    }
    const maskKey = g.V || g.M || g.raw;
    if (maskKey) {
      const v = index.resolve(maskKey);
      if (Number.isFinite(v) && v > 0) {
        bitWidth = popcount(v);
        if (!Number.isFinite(bitOffset)) bitOffset = trailingZeros(v);
      }
    }
    if (!Number.isFinite(bitOffset)) continue;
    out.push({ name, bitOffset, bitWidth });
  }
  out.sort((a, b) => a.bitOffset - b.bitOffset || a.name.localeCompare(b.name));
  return out.slice(0, 64);
}

function lookupRegMacroStyle(index, { peripheral, register, query }) {
  const pU = String(peripheral || '').trim().toUpperCase();
  if (!pU) return null;
  const prefix = pU + '_';
  const regDefs = [];
  for (const k of Object.keys(index.defines)) {
    if (!k.startsWith(prefix) || !k.endsWith('_REG')) continue;
    const regName = k.slice(prefix.length, -4);
    if (!regName || !/^[A-Z0-9_]+$/.test(regName)) continue;
    const addr = index.resolve(k);
    if (Number.isFinite(addr) && addr > 0) regDefs.push({ key: k, name: regName, addr });
  }
  if (!regDefs.length) return null;
  let base = NaN;
  for (const cand of [`DR_REG_${pU}_BASE`, `${pU}_BASE`, `REG_${pU}_BASE`]) {
    if (index.defines[cand] !== undefined) {
      const v = index.resolve(cand);
      if (Number.isFinite(v)) { base = v; break; }
    }
  }
  if (!Number.isFinite(base)) base = Math.min(...regDefs.map((r) => r.addr));
  const view = (r) => ({
    name: r.name,
    offset: r.addr - base,
    offset_hex: hex(r.addr - base, 2),
    address: hex(r.addr),
    sizeBytes: 4,
  });
  const result = {
    found: true,
    source: 'cmsis-header(reg-macro)',
    file: index.file,
    peripheral: { name: pU, type: null, base: hex(base), base_dec: base },
    note: '由寄存器宏（*_REG / *_S / *_V）解析（常见于 ESP-IDF soc/*_reg.h）；字段宽度为掩码位宽，枚举/复位值详见头文件与手册。',
  };
  const q = query ? String(query).toUpperCase() : '';
  if (!register) {
    let list = regDefs;
    if (q) {
      list = regDefs.filter((r) => r.name.includes(q) || extractRegMacroFields(index, `${pU}_${r.name}`).some((f) => f.name.includes(q)));
    }
    result.registers = list.slice(0, 80).map(view);
    result.register_count = regDefs.length;
    result.match_count = list.length;
    return result;
  }
  const rq = String(register).trim().toUpperCase();
  let hit = regDefs.find((r) => r.name === rq);
  if (!hit) {
    result.error = `外设 ${pU} 没有找到寄存器「${register}」`;
    result.similar = regDefs.filter((r) => r.name.includes(rq) || rq.includes(r.name)).slice(0, 12).map(view);
    result.available_sample = regDefs.slice(0, 32).map((r) => r.name);
    return result;
  }
  let fields = extractRegMacroFields(index, `${pU}_${hit.name}`);
  if (q) fields = fields.filter((f) => f.name.includes(q));
  result.register = { ...view(hit), fields };
  result.fields = fields;
  return result;
}

function lookupInHeader(index, { peripheral, register, query }) {
  const pQ = String(peripheral || '').trim().toUpperCase();
  const instNames = Object.keys(index.instances);
  let inst = index.instances[pQ] || index.instances[instNames.find((n) => n.toUpperCase() === pQ)];
  if (!inst) {
    // 允许直接传类型前缀（如 TIM / GPIO）或与实际实例名部分匹配
    const typeKey = Object.keys(index.structs).find((t) => t.replace(/_(TypeDef|Type|typedef)$/i, '').toUpperCase() === pQ);
    if (typeKey) {
      const sample = instNames.find((n) => index.instances[n].type === typeKey);
      if (sample) inst = { ...index.instances[sample], name: typeKey.replace(/_(TypeDef|Type|typedef)$/i, ''), aliasOf: sample };
    }
  }
  if (!inst) {
    // 回退：ESP-IDF 风格的寄存器宏（<PERIPH>_<REG>_REG + <REG>_<FIELD>_S/_V/_M），无 *_TypeDef 结构体
    const macroResult = lookupRegMacroStyle(index, { peripheral, register, query });
    if (macroResult) return macroResult;
    const similar = instNames.filter((n) => n.toUpperCase().startsWith(pQ)).slice(0, 12);
    return {
      found: false,
      error: `头文件里没有找到外设实例「${peripheral}」`,
      available_sample: instNames.slice(0, 24),
      similar,
    };
  }
  const st = index.structs[inst.type];
  if (!st) return { found: false, error: `找不到结构体类型 ${inst.type}` };
  const typePrefix = String(inst.type).replace(/_(TypeDef|Type|typedef)$/i, '').toUpperCase();
  const base = inst.base;
  const regEntry = (m) => {
    const regName = m.name;
    const regs = [];
    if (m.count > 1) {
      for (let i = 0; i < Math.min(m.count, 8); i++) regs.push({ name: `${regName}[${i}]`, offset: m.offset + m.size * i, address: base + m.offset + m.size * i, sizeBytes: m.size });
      if (m.count > 8) regs.push({ name: `${regName}[...]`, offset: m.offset, address: base + m.offset, sizeBytes: m.size, count: m.count });
      return regs;
    }
    return [{ name: regName, offset: m.offset, address: base + m.offset, sizeBytes: m.size }];
  };
  const allRegs = [];
  for (const m of st.members) {
    if (m.isReserved) continue;
    allRegs.push(...regEntry(m));
  }
  const result = {
    found: true,
    source: 'cmsis-header',
    file: index.file,
    peripheral: { name: inst.name, type: inst.type, base: hex(base), base_dec: base },
    note: '由 CMSIS 头文件结构体与宏解析；未包含复位值与完整描述，详见头文件与数据手册。',
  };
  if (query && !register) {
    const q = String(query).toUpperCase();
    const hitRegs = [];
    for (const r of allRegs) {
      if (r.name.toUpperCase().includes(q)) { hitRegs.push(r); continue; }
      const fields = extractHeaderFields(index, typePrefix, r.name.replace(/\[.*\]$/, ''));
      const matched = fields.filter((f) => f.name.includes(q));
      if (matched.length) hitRegs.push({ ...r, matched_fields: matched });
    }
    result.registers = hitRegs.slice(0, 48);
    result.match_count = hitRegs.length;
    return result;
  }
  if (!register) {
    result.registers = allRegs.slice(0, 96);
    result.register_count = allRegs.length;
    return result;
  }
  const rq = String(register).trim().toUpperCase();
  const mm = rq.match(/^([A-Z0-9_]+)\[(\d+)\]$/);
  let hit = null;
  if (mm) {
    const idx = Number(mm[2]);
    hit = allRegs.find((r) => r.name.toUpperCase() === `${mm[1]}[${idx}]`);
    if (!hit) {
      const baseMem = st.members.find((m) => m.name.toUpperCase() === mm[1] && m.count > idx);
      if (baseMem) hit = { name: `${baseMem.name}[${idx}]`, offset: baseMem.offset + baseMem.size * idx, address: base + baseMem.offset + baseMem.size * idx, sizeBytes: baseMem.size };
    }
  } else {
    hit = allRegs.find((r) => r.name.toUpperCase() === rq) || allRegs.find((r) => !r.name.includes('[') && st.members.find((m) => m.name.toUpperCase() === rq));
  }
  if (!hit) {
    const similar = allRegs.filter((r) => r.name.toUpperCase().includes(rq) || rq.includes(r.name.toUpperCase())).slice(0, 12);
    result.error = `外设 ${inst.name} 没有找到寄存器「${register}」`;
    result.similar = similar;
    result.available_sample = allRegs.slice(0, 32).map((r) => r.name);
    return result;
  }
  const fields = extractHeaderFields(index, typePrefix, hit.name.replace(/\[.*\]$/, ''));
  let normHit = hit;
  if (!hit.name.includes('[')) {
    const mem = st.members.find((m) => m.name === hit.name);
    if (mem && mem.size !== 4) normHit = { ...hit, sizeBytes: mem.size };
  }
  Object.assign(result, {
    register: {
      name: normHit.name,
      offset: normHit.offset,
      offset_hex: hex(normHit.offset, 2),
      address: hex(normHit.address),
      sizeBytes: normHit.sizeBytes,
    },
    fields,
  });
  if (query) {
    const q = String(query).toUpperCase();
    result.fields = fields.filter((f) => f.name.includes(q));
  }
  return result;
}

/* ------------------------------ 文件发现与缓存 ------------------------------ */
const svdCache = new Map();
const headerCache = new Map();

function loadSvd(file) {
  let st;
  try { st = fs.statSync(file); } catch (_e) { return null; }
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  if (svdCache.has(key)) return svdCache.get(key);
  let parsed = null;
  try {
    const xml = fs.readFileSync(file, 'utf8');
    parsed = parseSvdXml(xml);
    parsed.file = file;
  } catch (_e) { parsed = null; }
  for (const k of Array.from(svdCache.keys())) { if (k.startsWith(file + '|')) svdCache.delete(k); }
  if (svdCache.size > 12) svdCache.clear();
  svdCache.set(key, parsed);
  return parsed;
}

function loadHeaderIndex(file) {
  let st;
  try { st = fs.statSync(file); } catch (_e) { return null; }
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  if (headerCache.has(key)) return headerCache.get(key);
  let idx = null;
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (text.length > 3 * 1024 * 1024) return null;
    idx = parseCmsisHeader(text, file);
    const hasStructStyle = Object.keys(idx.structs).length && Object.keys(idx.instances).length;
    const hasRegMacroStyle = Object.keys(idx.defines).some((k) => /_REG$/.test(k));
    if (!hasStructStyle && !hasRegMacroStyle) idx = null;
  } catch (_e) { idx = null; }
  for (const k of Array.from(headerCache.keys())) { if (k.startsWith(file + '|')) headerCache.delete(k); }
  if (headerCache.size > 24) headerCache.clear();
  headerCache.set(key, idx);
  return idx;
}

/** 在若干根目录下按文件名线索找 SVD（限制深度与数量，避免全盘扫描） */
function findSvdFiles(roots, hints) {
  const out = [];
  const seen = new Set();
  const hintRe = (hints || []).filter(Boolean).map((h) => String(h).toUpperCase().replace(/\.SVD$/, ''));
  const matchesHint = (name) => {
    if (!hintRe.length) return true;
    const up = name.toUpperCase();
    return hintRe.some((h) => up.includes(h) || h.includes(up.replace(/\.SVD$/, '')));
  };
  const visit = (dir, depth, maxDepth) => {
    if (depth > maxDepth || out.length >= 60) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }
    for (const ent of ents) {
      if (out.length >= 60) return;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (/^(node_modules|\.git|build|dist|out)$/i.test(ent.name)) continue;
        visit(abs, depth + 1, maxDepth);
      } else if (/\.svd$/i.test(ent.name)) {
        if (seen.has(abs)) continue;
        seen.add(abs);
        out.push({ path: abs, name: ent.name, match: matchesHint(ent.name) });
      }
    }
  };
  for (const r of roots) {
    if (!r) continue;
    try { if (!fs.existsSync(r)) continue; } catch (_e) { continue; }
    visit(r, 0, 5);
  }
  out.sort((a, b) => Number(b.match) - Number(a.match) || a.name.length - b.name.length);
  return out;
}

function lookupInSvd(svd, { peripheral, register, query }) {
  const pQ = String(peripheral || '').trim().toLowerCase();
  let p = svd.peripherals.find((x) => x.name.toLowerCase() === pQ);
  if (!p) p = svd.peripherals.find((x) => x.name.toLowerCase().startsWith(pQ));
  if (!p) {
    return {
      found: false,
      error: `SVD 里没有找到外设「${peripheral}」`,
      available_sample: svd.peripherals.slice(0, 40).map((x) => x.name),
    };
  }
  const base = p.baseAddress;
  const regView = (r, idx) => ({
    name: Number.isFinite(r.dim) && idx === undefined ? `${r.name}[0..${r.dim - 1}]` : r.name,
    description: r.description || '',
    offset: r.addressOffset + (idx !== undefined ? r.dimIncrement * idx : 0),
    offset_hex: hex(r.addressOffset + (idx !== undefined ? r.dimIncrement * idx : 0), 2),
    address: hex(base + r.addressOffset + (idx !== undefined ? r.dimIncrement * idx : 0)),
    size: r.size,
    resetValue: r.resetValue,
    resetValue_hex: hex(r.resetValue),
    access: r.access,
  });
  const result = {
    found: true,
    source: 'svd',
    file: svd.file,
    peripheral: { name: p.name, description: p.description || '', base: hex(base), base_dec: base },
  };
  const q = query ? String(query).toUpperCase() : '';
  if (!register) {
    let list = p.registers;
    if (q) {
      list = list.filter((r) => r.name.toUpperCase().includes(q)
        || (r.description || '').toUpperCase().includes(q)
        || (r.fields || []).some((f) => f.name.toUpperCase().includes(q)));
    }
    result.registers = list.slice(0, 80).map((r) => regView(r));
    result.register_count = p.registers.length;
    result.match_count = list.length;
    return result;
  }
  const rq = String(register).trim().toLowerCase();
  const rm = rq.match(/^([a-z0-9_]+)\[(\d+)\]$/);
  let r = null;
  let arrayIdx;
  if (rm) {
    const baseReg = p.registers.find((x) => x.name.toLowerCase() === rm[1]);
    if (baseReg && Number.isFinite(baseReg.dim) && Number(rm[2]) < baseReg.dim) { r = baseReg; arrayIdx = Number(rm[2]); }
  } else {
    r = p.registers.find((x) => x.name.toLowerCase() === rq);
  }
  if (!r) {
    result.error = `外设 ${p.name} 没有找到寄存器「${register}」`;
    result.similar = p.registers.filter((x) => x.name.toLowerCase().includes(rq) || rq.includes(x.name.toLowerCase())).slice(0, 12).map((x) => regView(x));
    result.available_sample = p.registers.slice(0, 32).map((x) => x.name);
    return result;
  }
  const rv = regView(r, arrayIdx);
  let fields = (r.fields || []).map((f) => {
    const fv = {
      name: f.name, description: f.description || '',
      bitOffset: f.bitOffset, bitWidth: f.bitWidth,
      bitRange: f.bitWidth > 1 ? `[${f.bitOffset + f.bitWidth - 1}:${f.bitOffset}]` : `[${f.bitOffset}]`,
      access: f.access || r.access || 'read-write',
    };
    if (f.enumeratedValues) fv.enumeratedValues = f.enumeratedValues.map((e) => ({ name: e.name, description: e.description || '', value: e.value, isDefault: e.isDefault || undefined }));
    return fv;
  });
  if (q) fields = fields.filter((f) => f.name.toUpperCase().includes(q) || f.description.toUpperCase().includes(q));
  result.register = { ...rv, description: r.description || '', fields };
  result.fields = fields;
  return result;
}

module.exports = {
  parseSvdXml, parseCmsisHeader, lookupInHeader, lookupInSvd,
  loadSvd, loadHeaderIndex, findSvdFiles, parseHexOrDec, hex,
};
