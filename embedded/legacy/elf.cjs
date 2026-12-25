/* ELF / MAP / 工具链辅助：内置轻量 ELF 解析（无外部工具也可用符号与段大小），
 * 并在本机有 arm-none-eabi 工具链时补充 addr2line / objdump。只读。 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseSizeBytes } = require('./numexpr.cjs');

/* ------------------------------ 本机命令 ------------------------------ */
const whichCache = new Map();
function which(cmd) {
  if (!cmd) return '';
  if (whichCache.has(cmd)) return whichCache.get(cmd);
  let hit = '';
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    if (r.status === 0 && r.stdout) hit = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
  } catch (_e) { /* ignore */ }
  whichCache.set(cmd, hit);
  return hit;
}

/** 找到工程可用的 binutils 工具：优先与工程 toolchains.armGcc 同目录，其次 PATH 中的 arm-none-eabi-* */
function findBin(project, tool) {
  const armName = `arm-none-eabi-${tool}`;
  try {
    const gcc = project && project.toolchains && project.toolchains.armGcc;
    if (gcc) {
      const dir = path.dirname(gcc);
      const ext = path.extname(gcc) || (process.platform === 'win32' ? '.exe' : '');
      const p = path.join(dir, armName + ext);
      if (fs.existsSync(p)) return p;
      const p2 = path.join(dir, armName);
      if (fs.existsSync(p2)) return p2;
    }
  } catch (_e) { /* ignore */ }
  const w = which(armName);
  if (w) return w;
  if (tool === 'size' || tool === 'nm' || tool === 'objdump' || tool === 'addr2line' || tool === 'readelf') {
    return which(tool);
  }
  return '';
}

function runSync(bin, args, timeoutMs) {
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: timeoutMs || 10000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    return { ok: r.status === 0, status: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || ''), error: r.error ? String(r.error.message || r.error) : '' };
  } catch (e) {
    return { ok: false, status: -1, stdout: '', stderr: '', error: String(e && e.message ? e.message : e) };
  }
}

/* ------------------------------ ELF 解析 ------------------------------ */
const elfCache = new Map();

function cstr(buf, off) {
  if (off < 0 || off >= buf.length) return '';
  let end = off;
  while (end < buf.length && buf[end] !== 0 && end - off < 512) end++;
  return buf.slice(off, end).toString('utf8');
}

function parseElfBuffer(buf, filePath) {
  if (buf.length < 52 || buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) {
    throw new Error('不是有效的 ELF 文件');
  }
  const is64 = buf[4] === 2;
  if (buf[5] === 2) throw new Error('仅支持小端 ELF（当前为大端）');
  if (!is64 && buf[4] !== 1) throw new Error('未知 ELF 类型');
  const u16 = (o) => buf.readUInt16LE(o);
  const u32 = (o) => buf.readUInt32LE(o);
  const u64 = (o) => Number(buf.readBigUInt64LE(o));
  const machine = u16(18);
  const entry = is64 ? u64(24) : u32(24);
  const shoff = is64 ? u64(40) : u32(32);
  const shentsize = u16(is64 ? 58 : 46);
  const shnum = u16(is64 ? 60 : 48);
  const shstrndx = u16(is64 ? 62 : 50);
  if (!shoff || !shnum || !shentsize) throw new Error('ELF 缺少节表（可能是目标文件而非可执行文件）');
  const sections = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shentsize;
    if (o + shentsize > buf.length) break;
    const s = is64 ? {
      nameOff: u32(o), type: u32(o + 4), flags: u64(o + 8), addr: u64(o + 16),
      offset: u64(o + 24), size: u64(o + 32), link: u32(o + 40), info: u32(o + 44),
      align: u64(o + 48), entsize: u64(o + 56),
    } : {
      nameOff: u32(o), type: u32(o + 4), flags: u32(o + 8), addr: u32(o + 12),
      offset: u32(o + 16), size: u32(o + 20), link: u32(o + 24), info: u32(o + 28),
      align: u32(o + 32), entsize: u32(o + 36),
    };
    sections.push(s);
  }
  let shstr = null;
  if (shstrndx < sections.length) shstr = sections[shstrndx];
  for (const s of sections) {
    s.name = shstr ? cstr(buf, shstr.offset + s.nameOff) : '';
  }
  // 符号表
  const symbols = [];
  const symtab = sections.find((s) => s.type === 2 && s.entsize > 0);
  if (symtab && symtab.link < sections.length) {
    const strtab = sections[symtab.link];
    const count = Math.min(Math.floor(symtab.size / symtab.entsize), 300000);
    for (let i = 0; i < count; i++) {
      const o = symtab.offset + i * symtab.entsize;
      if (o + symtab.entsize > buf.length) break;
      let nameOff, info, value, size;
      if (is64) {
        nameOff = u32(o); info = buf[o + 4]; value = u64(o + 8); size = u64(o + 16);
      } else {
        nameOff = u32(o); value = u32(o + 4); size = u32(o + 8); info = buf[o + 12];
      }
      const type = info & 0xf;
      const bind = info >> 4;
      if (type === 3 || type === 4) continue; // SECTION / FILE
      const name = cstr(buf, strtab.offset + nameOff);
      if (!name || name.startsWith('$')) continue;
      symbols.push({ name, addr: value, size, type, bind });
    }
  }
  return { file: filePath, bits: is64 ? 64 : 32, machine, entry, sections, symbols };
}

function readElf(filePath) {
  let st;
  try { st = fs.statSync(filePath); } catch (_e) { throw new Error('ELF 文件不存在: ' + filePath); }
  if (st.size > 128 * 1024 * 1024) throw new Error('ELF 过大，跳过解析');
  const key = `${filePath}|${st.mtimeMs}|${st.size}`;
  if (elfCache.has(key)) return elfCache.get(key);
  const buf = fs.readFileSync(filePath);
  const info = parseElfBuffer(buf, filePath);
  for (const k of Array.from(elfCache.keys())) { if (k.startsWith(filePath + '|')) elfCache.delete(k); }
  if (elfCache.size > 8) elfCache.clear();
  elfCache.set(key, info);
  return info;
}

function machineName(m) {
  return ({ 40: 'ARM', 183: 'AArch64', 243: 'RISC-V', 3: 'x86', 62: 'x86-64', 20: 'PowerPC', 8: 'MIPS' })[m] || `machine#${m}`;
}

function symTypeName(t) {
  return ({ 0: 'notype', 1: 'object', 2: 'func', 5: 'section' })[t] || `type${t}`;
}

/* ------------------------------ 链接脚本 / MAP ------------------------------ */
function parseLinkerRegions(text) {
  const out = [];
  const src = String(text || '');
  const re = /(?:^|\n)[ \t]*([A-Za-z_][\w.-]*)\s*(?:\(([^)]*)\))?\s*:\s*(?:ORIGIN|org|o)\s*=\s*([^,;\n]+?)\s*,\s*(?:LENGTH|len|l)\s*=\s*([^;\n]+)/gi;
  let m;
  while ((m = re.exec(src))) {
    const origin = parseSizeBytes(m[3]);
    const length = parseSizeBytes(m[4]);
    if (Number.isFinite(origin) && Number.isFinite(length) && length > 0) {
      out.push({ name: m[1], attrs: (m[2] || '').trim(), origin, length, lengthKb: Math.round(length / 1024 * 10) / 10 });
    }
    if (out.length >= 12) break;
  }
  return out;
}

function parseMapFile(text) {
  const src = String(text || '');
  const sections = [];
  const re = /^(\.\S+)\s+0x([0-9a-fA-F]+)\s+0x([0-9a-fA-F]+)/gm;
  let m;
  const seen = new Set();
  while ((m = re.exec(src))) {
    const name = m[1];
    if (seen.has(name)) continue;
    seen.add(name);
    sections.push({ name, addr: parseInt(m[2], 16), size: parseInt(m[3], 16) });
    if (sections.length >= 400) break;
  }
  return sections;
}

/* ------------------------------ 内存账 ------------------------------ */
const FLASH_SECTION_HINT = /^\.(text|rodata|data|isr_vector|init_array|fini_array|ARM\.exidx|ARM\.extab|gnu\.linkonce|eh_frame|vectors|app_desc|flash\.)/i;
const SKIP_ALLOC = /^\.(debug|comment|ARM\.attributes|note|stab|shstrtab|symtab|strtab)/i;

function computeMemory(elf, caps) {
  const alloc = elf.sections.filter((s) => (s.flags & 2) && s.size > 0 && !SKIP_ALLOC.test(s.name));
  const flashSecs = alloc.filter((s) => s.type !== 8); // NOBITS(8)=.bss 不占 Flash
  const ramSecs = alloc.filter((s) => (s.flags & 1) || s.type === 8);
  const sum = (arr) => arr.reduce((a, s) => a + s.size, 0);
  const flashUsed = sum(flashSecs);
  const ramUsed = sum(ramSecs);
  const flashKb = caps && Number(caps.flashKb) > 0 ? Number(caps.flashKb) : null;
  const ramKb = caps && Number(caps.ramKb) > 0 ? Number(caps.ramKb) : null;
  const pct = (used, kb) => (kb ? Math.round((used / (kb * 1024)) * 1000) / 10 : null);
  const region = (used, kb) => {
    if (!kb) return { used_bytes: used, used_kb: Math.round(used / 1024 * 10) / 10, capacity_kb: null, free_kb: null, used_pct: null, status: 'unknown' };
    const cap = kb * 1024;
    const free = cap - used;
    const p = pct(used, kb);
    return {
      used_bytes: used, used_kb: Math.round(used / 1024 * 10) / 10, capacity_kb: kb,
      free_kb: Math.round(free / 1024 * 10) / 10, used_pct: p,
      status: free < 0 ? 'overflow' : p >= 90 ? 'tight' : 'ok',
    };
  };
  const brief = (arr) => arr
    .slice().sort((a, b) => b.size - a.size).slice(0, 10)
    .map((s) => ({ name: s.name, size: s.size, addr: '0x' + s.addr.toString(16).toUpperCase() }));
  return {
    flash: region(flashUsed, flashKb),
    ram: region(ramUsed, ramKb),
    flash_sections: brief(flashSecs),
    ram_sections: brief(ramSecs),
  };
}

function topSymbols(elf, limit) {
  const n = Math.min(Math.max(Number(limit) || 15, 1), 60);
  return elf.symbols
    .filter((s) => s.size > 0 && (s.type === 1 || s.type === 2))
    .sort((a, b) => b.size - a.size)
    .slice(0, n)
    .map((s) => ({ name: s.name, size: s.size, type: symTypeName(s.type), addr: '0x' + s.addr.toString(16).toUpperCase() }));
}

function symbolSizeHeuristics(elf) {
  const floatRe = /(printf|vfprintf|_dtoa|_ftoa|__aeabi_d|__aeabi_f|libm|pow|sqrt|sinf?|cosf?|tanf?|logf?|expf?|fmod)/i;
  const heapRe = /^(malloc|free|calloc|realloc|_malloc_r|_free_r|_sbrk|pvPortMalloc|vPortFree)$/;
  let floatBytes = 0;
  const floatSyms = [];
  let heapSyms = [];
  for (const s of elf.symbols) {
    if (!s.size) continue;
    if (floatRe.test(s.name)) { floatBytes += s.size; if (floatSyms.length < 8) floatSyms.push({ name: s.name, size: s.size }); }
    if (heapRe.test(s.name)) heapSyms.push({ name: s.name, size: s.size });
  }
  return { float_or_printf_bytes: floatBytes, float_or_printf_sample: floatSyms, heap_symbols: heapSyms.slice(0, 6) };
}

function findSymbolByAddress(elf, addr) {
  const target = (Number(addr) & ~1) >>> 0; // 去掉 Thumb 位后比较
  let best = null;
  for (const s of elf.symbols) {
    if (!s.size || s.type === 0) continue;
    const base = (s.addr & ~1) >>> 0;
    if (base <= target && target < base + s.size) {
      if (!best || s.size < best.size) best = s;
    }
  }
  if (best) {
    const base = (best.addr & ~1) >>> 0;
    return { name: best.name, base: '0x' + base.toString(16).toUpperCase(), offset: target - base, size: best.size, type: symTypeName(best.type) };
  }
  // 没有大小信息时找地址最近的前一个函数符号
  let nearest = null;
  for (const s of elf.symbols) {
    if (s.type !== 2 && s.type !== 1) continue;
    const base = (s.addr & ~1) >>> 0;
    if (base <= target && (!nearest || base > ((nearest.addr & ~1) >>> 0))) nearest = s;
  }
  if (nearest) {
    const base = (nearest.addr & ~1) >>> 0;
    if (target - base < 0x4000) return { name: nearest.name, base: '0x' + base.toString(16).toUpperCase(), offset: target - base, size: nearest.size, type: symTypeName(nearest.type), approximate: true };
  }
  return null;
}

function addr2line(project, elfPath, addresses) {
  const bin = findBin(project, 'addr2line');
  if (!bin) return { ok: false, error: '未找到 arm-none-eabi-addr2line（不影响符号表查询）' };
  const args = ['-f', '-C', '-e', elfPath, ...addresses.map((a) => '0x' + Number(a).toString(16))];
  const r = runSync(bin, args, 8000);
  if (!r.ok) return { ok: false, error: r.error || r.stderr || 'addr2line 执行失败' };
  const lines = r.stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  const out = [];
  for (let i = 0; i < addresses.length; i++) {
    const fn = lines[i * 2] || '';
    const loc = lines[i * 2 + 1] || '';
    out.push({ addr: '0x' + Number(addresses[i]).toString(16).toUpperCase(), function: fn === '??' ? '' : fn, source: loc === '??:0' || loc === '??:?' ? '' : loc });
  }
  return { ok: true, items: out };
}

function disassemble(project, elfPath, { symbol, start, stop, lines }) {
  const bin = findBin(project, 'objdump');
  if (!bin) return { ok: false, error: '未找到 arm-none-eabi-objdump（可只用 symbol_lookup 查符号与地址）' };
  const args = ['-d'];
  if (symbol) args.push(`--disassemble=${symbol}`);
  if (start !== undefined) args.push(`--start-address=0x${Number(start).toString(16)}`);
  if (stop !== undefined) args.push(`--stop-address=0x${Number(stop).toString(16)}`);
  args.push(elfPath);
  const r = runSync(bin, args, 12000);
  if (!r.ok) return { ok: false, error: r.error || r.stderr || 'objdump 执行失败' };
  const maxLines = Math.min(Math.max(Number(lines) || 40, 4), 200);
  const all = r.stdout.split(/\r?\n/).filter((l) => l.trim() !== '');
  const body = all.slice(0, maxLines + 2);
  return { ok: true, tool: 'objdump', lines: body, truncated: all.length > body.length, total_lines: all.length };
}

module.exports = {
  which, findBin, runSync, readElf, parseElfBuffer, machineName, symTypeName,
  parseLinkerRegions, parseMapFile, computeMemory, topSymbols, symbolSizeHeuristics,
  findSymbolByAddress, addr2line, disassemble,
};
