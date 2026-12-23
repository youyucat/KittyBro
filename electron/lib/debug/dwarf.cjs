/* DWARF 最小子集（P1-1）：只做“按类型名取结构体成员偏移 / 按变量名找类型”，
 * 依赖 llvm-dwarfdump 或 readelf --debug-dump=info，不自研完整 DWARF 解析器（方案文档明确不做）。
 * 解析失败时返回 ok:false + 原始片段，不猜测成员布局。 */
const elfLib = require('../elf.cjs');
const { runCli } = require('./cli.cjs');

function tools() {
  return {
    llvmDwarfdump: elfLib.which('llvm-dwarfdump') || '',
    readelf: elfLib.which('readelf') || elfLib.which('arm-none-eabi-readelf') || '',
  };
}

function stripIndent(line) {
  const m = String(line || '').match(/^(\s*)/);
  return { indent: m ? m[1].length : 0, body: String(line || '').trim() };
}

/** 解析 llvm-dwarfdump 文本里的结构体成员（导出便于离线自测） */
function parseMembersFromDwarfdump(text, typeName) {
  const lines = String(text || '').split(/\r?\n/);
  const want = String(typeName || '').trim();
  const out = [];
  let inType = false;
  let typeIndent = -1;
  let pendingStructIndent = -1; // 最近一个结构体 tag 的缩进，等待它的 DW_AT_name
  let current = null;
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    const { indent, body } = stripIndent(lines[i]);
    if (!body) continue;
    if (/DW_TAG_(structure|class|union)_type\b/.test(body)) {
      pendingStructIndent = indent;
      if (inType) { inType = false; if (current && current.name) out.push(current); current = null; }
      continue;
    }
    if (inType && /DW_TAG_/.test(body) && !/DW_TAG_member\b/.test(body)) {
      // 同一层出现新的 DIE（非 member）说明当前结构体块结束；缩进不可靠时以 tag 为准
      if (indent <= typeIndent) break;
    }
    if (!inType && pendingStructIndent >= 0) {
      const nm = body.match(/DW_AT_name\s*\("([^"]+)"\)/);
      if (nm) {
        if (nm[1] === want) { inType = true; found = true; typeIndent = pendingStructIndent; }
        pendingStructIndent = -1;
        continue;
      }
    }
    if (!inType) continue;
    if (/DW_TAG_member\b/.test(body)) {
      if (current && current.name) out.push(current);
      current = { name: '', type: '', offset: null, byte_size: null };
      continue;
    }
    if (current) {
      const mn = body.match(/DW_AT_name\s*\("([^"]+)"\)/);
      if (mn) current.name = mn[1];
      const mt = body.match(/DW_AT_type\s*\([^)]*?"([^"]+)"\)/);
      if (mt) current.type = mt[1];
      const ms = body.match(/DW_AT_byte_size\s*\(\s*(\d+|0x[0-9a-fA-F]+)\s*\)/);
      if (ms) current.byte_size = parseInt(ms[1], ms[1].startsWith('0x') ? 16 : 10);
      const mo = body.match(/DW_AT_data_member_location\s*\(\s*(?:DW_OP_plus_uconst\s*)?(?:0x([0-9a-fA-F]+)|(\d+))\s*\)/);
      if (mo) current.offset = parseInt(mo[1] || mo[2], mo[1] ? 16 : 10);
    }
  }
  if (current && current.name) out.push(current);
  return { found, members: out };
}

/** 解析 readelf --debug-dump=info 文本里的结构体成员（llvm-dwarfdump 缺失时兜底） */
function parseMembersFromReadelf(text, typeName) {
  const lines = String(text || '').split(/\r?\n/);
  const want = String(typeName || '').trim();
  const out = [];
  let inType = false;
  let depth = -1;
  let pendingStructDepth = -1;
  let current = null;
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    const line = String(lines[i] || '');
    const die = line.match(/^\s*<(\d+)><[0-9a-fA-F]+>:\s*Abbrev Number:.*\(DW_TAG_(\w+)\)/);
    if (die) {
      const d = Number(die[1]);
      const tag = die[2];
      if (inType && d <= depth && tag !== 'member') { inType = false; if (current && current.name) out.push(current); current = null; }
      if (tag === 'structure_type' || tag === 'class_type' || tag === 'union_type') {
        pendingStructDepth = d;
        continue;
      }
      if (tag === 'member' && inType) {
        if (current && current.name) out.push(current);
        current = { name: '', type: '', offset: null, byte_size: null };
        continue;
      }
    }
    if (!inType) {
      const nm = line.match(/DW_AT_name\s*:\s*(?:\(indirect string[^)]*\):\s*)?(\S+)\s*$/);
      if (nm && pendingStructDepth >= 0) {
        if (nm[1] === want) { inType = true; depth = pendingStructDepth; found = true; }
        pendingStructDepth = -1;
      }
      continue;
    }
    if (!current) continue;
    const mn = line.match(/DW_AT_name\s*:\s*(?:\(indirect string[^)]*\):\s*)?(\S+)\s*$/);
    if (mn) current.name = mn[1];
    const mt = line.match(/DW_AT_type\s*:.*?DW_AT_name\s*:\s*(\S+)/);
    if (mt) current.type = mt[1];
    const mo = line.match(/DW_AT_data_member_location\s*:\s*(\d+)/);
    if (mo) current.offset = Number(mo[1]);
    const ms = line.match(/DW_AT_byte_size\s*:\s*(\d+)/);
    if (ms) current.byte_size = Number(ms[1]);
  }
  if (current && current.name) out.push(current);
  return { found, members: out };
}

function lookupType(elfPath, typeName, opts) {
  const o = opts || {};
  const ts = tools();
  const name = String(typeName || '').trim().replace(/^struct\s+/, '');
  if (!name) return { ok: false, error: '需要类型名' };
  if (!elfPath) return { ok: false, error: '需要 ELF 路径（带调试信息）' };
  if (ts.llvmDwarfdump) {
    const r = runCli(ts.llvmDwarfdump, ['--name=' + name, '--debug-info', elfPath], { timeout_ms: o.timeout_ms || 20000 });
    if (r.ok) {
      const p = parseMembersFromDwarfdump(r.stdout, name);
      if (p.found || p.members.length) return { ok: true, tool: 'llvm-dwarfdump', type: name, members: p.members, confidence: p.members.length ? 'high' : 'low', ...(p.members.length ? {} : { raw: String(r.stdout || '').slice(0, 1200) }) };
    }
  }
  if (ts.readelf) {
    const r = runCli(ts.readelf, ['--debug-dump=info', elfPath], { timeout_ms: o.timeout_ms || 30000 });
    if (r.ok) {
      const p = parseMembersFromReadelf(r.stdout, name);
      if (p.found || p.members.length) return { ok: true, tool: 'readelf', type: name, members: p.members, confidence: p.members.length ? 'medium' : 'low' };
      return { ok: false, error: `DWARF 中没有找到类型 ${name}`, tool: 'readelf' };
    }
    return { ok: false, error: r.error || 'readelf 执行失败', tool: 'readelf' };
  }
  return { ok: false, error: '未找到 llvm-dwarfdump / readelf', hint: '安装 LLVM 或 binutils（arm-none-eabi-readelf）后可解析 DWARF 类型。', tools: ts };
}

/** 按变量名查类型并展开成员：{ var, type, members } */
function lookupVariable(elfPath, varName, opts) {
  const o = opts || {};
  const ts = tools();
  const name = String(varName || '').trim();
  if (!name) return { ok: false, error: '需要变量名' };
  if (!ts.llvmDwarfdump) return { ok: false, error: '按变量名展开 DWARF 需要 llvm-dwarfdump', tools: ts };
  const r = runCli(ts.llvmDwarfdump, ['--name=' + name, '--debug-info', elfPath], { timeout_ms: o.timeout_ms || 20000 });
  if (!r.ok) return { ok: false, error: r.error || 'llvm-dwarfdump 执行失败' };
  const text = String(r.stdout || '');
  const varBlock = text.split(/DW_TAG_variable/).slice(1).join('\n');
  if (!varBlock) return { ok: false, error: `DWARF 中没有找到变量 ${name}`, raw: text.slice(0, 800) };
  const tm = varBlock.match(/DW_AT_type\s*\([^)]*?"([^"]+)"\)/);
  const typeName = tm ? tm[1].replace(/^struct\s+/, '') : '';
  if (!typeName) return { ok: false, error: `变量 ${name} 的类型无法从 DWARF 解析（可能是基础类型或已优化掉）`, raw: varBlock.slice(0, 600) };
  const t = lookupType(elfPath, typeName, o);
  return { ok: true, variable: name, type: typeName, members: t.ok ? t.members : [], confidence: t.ok ? t.confidence : 'low', ...(t.ok ? {} : { type_error: t.error }) };
}

module.exports = { tools, lookupType, lookupVariable, parseMembersFromDwarfdump, parseMembersFromReadelf };
