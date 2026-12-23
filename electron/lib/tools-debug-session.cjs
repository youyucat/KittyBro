/* 调试工作流工具（P1-1）：一套工具面覆盖 OpenOCD / probe-rs / J-Link / GDB-MI 后端。
 * - debug_session_start：选后端 → 连接 →（可选）起 RTT/defmt → 回读启动日志
 * - debug_snapshot：PC/SP/寄存器/故障寄存器/栈窗口/RTT 尾部（可选 DWARF 变量展开）
 * - diagnose_crash：故障寄存器解码 + 出错指令 addr2line + 最近日志 + 可疑源码行，一次给结论
 * 能力不足时由后端能力表诚实返回，不假装成功；RTT/defmt 目前只走 OpenOCD TCL-RPC 后端。 */
const fs = require('fs');
const path = require('path');
const elfLib = require('./elf.cjs');
const faultLib = require('./fault.cjs');
const dwarf = require('./debug/dwarf.cjs');

const FAULT_BASE = 0xE000ED28; // CFSR
const HEX32 = (n) => '0x' + (Number(n) >>> 0).toString(16).toUpperCase().padStart(8, '0');

function regValue(regs, names) {
  const want = names.map((n) => String(n).toLowerCase());
  const hit = (regs || []).find((r) => want.includes(String(r.name).toLowerCase()));
  return hit ? Number(hit.value) >>> 0 : null;
}
function u32le(bytes, off) {
  if (!Array.isArray(bytes) || bytes.length < off + 4) return null;
  return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
}
function relOf(base, abs) {
  try { return path.relative(base, abs).replace(/\\/g, '/'); } catch (_e) { return abs; }
}

function createDebugSessionTools(deps) {
  const { getProject, probe, rtt, debugBackend, defmtBridge } = deps;

  function projectDir() {
    const p = getProject ? getProject() : null;
    return p && p.dir ? p.dir : '';
  }

  function elfAbs(explicit) {
    if (explicit) {
      try {
        const p = projectDir();
        const abs = p ? path.resolve(p, String(explicit)) : String(explicit);
        return fs.existsSync(abs) ? abs : '';
      } catch (_e) { return ''; }
    }
    try {
      if (debugBackend && debugBackend.elfPath) {
        const e = debugBackend.elfPath();
        if (e) return e;
      }
    } catch (_e) { /* ignore */ }
    return '';
  }

  function backendOpts(a) {
    const o = a || {};
    return {
      backend: o.backend,
      interface: o.interface,
      target: o.target,
      openocd_cfg: o.openocd_cfg,
      speed: o.speed,
      chip: o.chip,
      gdb_server: o.gdb_server,
      gdb_path: o.gdb_path,
      elf: o.elf,
      force: !!o.force,
    };
  }

  async function ensureSession(a) {
    if (!debugBackend) return { ok: false, error: '调试后端未初始化' };
    return debugBackend.ensure(backendOpts(a));
  }

  /** 读 Cortex-M 故障状态寄存器（CFSR/HFSR/DFSR/MMFAR/BFAR） */
  async function readFaultRegisters() {
    const cap = debugBackend.requireCap('memory_read');
    if (!cap.ok) return { ok: false, ...cap };
    const backend = debugBackend.current();
    const r = await backend.readMemory(FAULT_BASE, 20);
    if (!r.ok) return r;
    const b = r.bytes;
    return {
      ok: true,
      registers: {
        cfsr: u32le(b, 0), hfsr: u32le(b, 4), dfsr: u32le(b, 8), mmfar: u32le(b, 12), bfar: u32le(b, 16),
      },
    };
  }

  async function rttTail(lines) {
    try {
      if (!rtt || !rtt.state || !rtt.state().running) return null;
      const r = rtt.recent(Number(lines) || 40);
      return { running: true, lines: (r.lines || []).slice(-Number(lines || 40)) };
    } catch (_e) { return null; }
  }

  /** 用 DWARF 类型信息按变量名读取结构体成员 */
  async function readVariables(list, elf) {
    const out = [];
    const capAddr = debugBackend.requireCap('memory_read');
    if (!capAddr.ok) return [{ ok: false, error: capAddr.error }];
    const backend = debugBackend.current();
    for (const item of list) {
      const name = typeof item === 'string' ? item : String((item && item.name) || '');
      if (!name) continue;
      let addr = null;
      try {
        if (probe && probe.resolveSymbol) addr = (probe.resolveSymbol(name).addr & ~1) >>> 0;
      } catch (_e) { addr = null; }
      let d = { ok: false, error: '' };
      try { d = dwarf.lookupVariable(elf, name); } catch (e) { d = { ok: false, error: String(e && e.message ? e.message : e) }; }
      if (addr === null) {
        out.push({ name, ok: false, error: 'ELF 中没有该符号地址', dwarf: d.ok ? { type: d.type, members: d.members } : d });
        continue;
      }
      const size = Math.min(256, Math.max(4, Number(item && item.size) || 64));
      const mem = await backend.readMemory(addr, size);
      if (!mem.ok) { out.push({ name, address: HEX32(addr), ok: false, error: mem.error, dwarf: d.ok ? { type: d.type, members: d.members } : d }); continue; }
      const members = (d.ok ? d.members : []).map((m) => {
        const off = Number(m.offset);
        let value = null;
        if (Number.isFinite(off) && m.byte_size && m.byte_size <= 4) {
          let v = 0;
          for (let i = 0; i < m.byte_size; i++) v |= (mem.bytes[off + i] || 0) << (8 * i);
          value = v >>> 0;
        }
        return { name: m.name, type: m.type || '', offset: Number.isFinite(off) ? off : null, byte_size: m.byte_size || null, value, value_hex: value === null ? '' : HEX32(value) };
      });
      out.push({
        name, address: HEX32(addr), ok: true,
        raw_hex: mem.bytes.slice(0, 64).map((b) => b.toString(16).padStart(2, '0')).join(' '),
        dwarf: d.ok ? { type: d.type, confidence: d.confidence, members } : { error: d.error },
        note: members.length ? '成员值按 DWARF 偏移解码（小端）；未标注 byte_size 的成员只给原始字节。' : '没有可用的 DWARF 成员布局：仅返回原始字节。',
      });
    }
    return out;
  }

  async function sourceSnippet(source, around) {
    const n = Math.max(0, Math.min(Number(around) || 0, 8));
    if (!n || !source) return null;
    const m = String(source).match(/^(.*?):(\d+)/);
    if (!m) return null;
    const dir = projectDir();
    const abs = path.isAbsolute(m[1]) ? m[1] : path.join(dir, m[1]);
    try {
      const text = fs.readFileSync(abs, 'utf8');
      const lines = text.split(/\r?\n/);
      const line = Number(m[2]);
      const from = Math.max(1, line - n);
      const to = Math.min(lines.length, line + n);
      const body = [];
      for (let i = from; i <= to; i++) body.push(`${i === line ? '>' : ' '} ${i}: ${String(lines[i - 1] || '').slice(0, 240)}`);
      return { file: relOf(dir, abs), line, from, to, lines: body };
    } catch (_e) { return null; }
  }

  const defs = [
    {
      name: 'debug_session_start',
      description: '建立调试会话（一套工具面覆盖多后端）：backend=auto 时按 OpenOCD TCL-RPC → probe-rs → J-Link → GDB/MI 依次尝试。OpenOCD 后端可选同时启动 RTT（format=raw/defmt，defmt 需 defmt-print 与带 .defmt 段的 ELF），并回读启动日志。返回后端能力表：不支持的能力后续会明确拒绝而不是假装成功。只读连接，不复位、不烧录。',
      group: 'debug',
      risk: 'low',
      readonly: false,
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          backend: { type: 'string', enum: ['auto', 'openocd-tcl', 'probe-rs', 'jlink', 'gdb-mi'], description: '调试后端，默认 auto' },
          interface: { type: 'string', description: 'OpenOCD interface（stlink/cmsis-dap/jlink）' },
          target: { type: 'string', description: 'OpenOCD target 脚本（如 target/stm32f4x.cfg）' },
          openocd_cfg: { type: 'string', description: '工程内 openocd 配置相对路径' },
          speed: { type: 'number', description: 'SWD/JTAG 速率 kHz' },
          chip: { type: 'string', description: 'probe-rs/J-Link 的芯片名（默认用工程 MCU）' },
          gdb_server: { type: 'string', description: 'gdb-mi 后端的 gdbserver 端点，如 localhost:3333' },
          gdb_path: { type: 'string', description: 'gdb 可执行文件路径（默认自动找 arm-none-eabi-gdb）' },
          elf: { type: 'string', description: '调试用 ELF（默认取工程最新产物）' },
          start_rtt: { type: 'boolean', description: 'OpenOCD 后端是否顺带启动 RTT，默认 true' },
          rtt_address: { type: 'string', description: '手动指定 RTT 控制块地址' },
          format: { type: 'string', enum: ['raw', 'defmt'], description: 'RTT 输出格式，defmt 需要 defmt-print', default: 'raw' },
          channel: { type: 'number', description: 'RTT 上行通道，默认 0' },
          wait_boot_ms: { type: 'number', description: '连接后等待启动日志的毫秒数，默认 300' },
        },
      },
      handler: async (a) => {
        const o = a || {};
        const started = await debugBackend.open(backendOpts(o));
        if (!started.ok) return started;
        const wantRtt = o.start_rtt !== false;
        const canRtt = started.capabilities.includes('rtt');
        const result = {
          ok: true,
          backend: started.backend,
          label: started.label,
          capabilities: started.capabilities,
          info: started.info || {},
          ...(started.attempts && started.attempts.length ? { attempts: started.attempts } : {}),
          elf: elfAbs(o.elf) || '',
        };
        if (!wantRtt) return { ...result, rtt: { started: false, reason: 'start_rtt=false' } };
        if (!canRtt) {
          return { ...result, rtt: { started: false, reason: `后端 ${started.label} 不提供 RTT；需要 RTT 请用 openocd-tcl 后端` } };
        }
        const fmt = String(o.format || 'raw');
        const elf = result.elf;
        const rs = await rtt.start({
          channel: o.channel,
          address: o.rtt_address,
          mode: 'auto',
        });
        if (!rs || !rs.ok) return { ...result, rtt: { started: false, error: (rs && rs.error) || 'RTT 启动失败', hint: (rs && rs.hint) || '' } };
        let df = null;
        if (fmt === 'defmt') {
          if (!defmtBridge) return { ...result, rtt: { started: true, mode: rs.mode, format: fmt, degraded: true, error: 'defmt 解码桥未初始化' } };
          const r = await defmtBridge.start({ elf });
          if (r.ok) { try { rtt.setRawSink((buf) => defmtBridge.push(buf)); } catch (_e) { /* ignore */ } }
          df = r.ok ? { ok: true, tool: r.tool, elf: path.basename(r.elf) } : { ok: false, error: r.error, hint: r.hint };
        }
        const wait = Math.min(Math.max(Number(o.wait_boot_ms) || 300, 0), 10000);
        if (wait) await new Promise((res) => setTimeout(res, wait));
        const tail = await rttTail(40);
        return {
          ...result,
          rtt: { started: true, mode: rs.mode, format: fmt, ...(df || {}), ...(df && !df.ok ? { degraded: true } : {}) },
          boot_log: tail ? tail.lines.map((l) => l.text) : [],
          ...(df && !df.ok ? { note: 'defmt 解码不可用，原始字节不会当成日志返回；先安装 defmt-print 或改用 format=raw。' } : {}),
        };
      },
    },
    {
      name: 'debug_snapshot',
      description: '一次取回调试现场快照：内核寄存器（PC/SP/LR 等）、Cortex-M 故障状态寄存器（CFSR/HFSR/MMFAR/BFAR）、SP 附近栈窗口、RTT 尾部日志；可选 variables 用 DWARF 按变量名展开结构体成员。不改变运行状态，除非显式 halt=true。',
      group: 'debug',
      risk: (a) => (a && a.halt ? 'medium' : 'low'),
      readonly: false,
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          backend: { type: 'string', enum: ['auto', 'openocd-tcl', 'probe-rs', 'jlink', 'gdb-mi'] },
          halt: { type: 'boolean', description: 'true 时先暂停内核再取快照（会改变运行状态）' },
          stack_bytes: { type: 'number', description: 'SP 附近读取的栈字节数 16~256，默认 64' },
          rtt_lines: { type: 'number', description: '附带最近 RTT 日志行数，默认 30' },
          variables: { type: 'array', description: '按变量名展开的结构体：[{name:"g_state", size:64}]', items: { type: 'object' } },
          elf: { type: 'string', description: 'DWARF/符号用 ELF（默认工程最新产物）' },
        },
      },
      handler: async (a) => {
        const o = a || {};
        const s = await ensureSession(o);
        if (!s.ok) return s;
        const backend = debugBackend.current();
        const out = { ok: true, backend: s.backend, label: s.label, capabilities: s.capabilities, info: s.info || {} };
        if (o.halt) {
          const h = await backend.halt();
          out.halted = !!h.ok;
          if (!h.ok) out.halt_error = h.error || '';
        }
        const regCap = debugBackend.requireCap('registers');
        let regs = [];
        if (regCap.ok) {
          const r = await backend.readRegisters();
          if (r.ok) regs = r.registers || [];
          else out.registers_error = r.error;
        } else out.registers_error = regCap.error;
        out.registers = regs;
        out.core = {
          pc: regValue(regs, ['pc', 'r15']),
          sp: regValue(regs, ['sp', 'r13', 'msp', 'psp']),
          lr: regValue(regs, ['lr', 'r14']),
          xpsr: regValue(regs, ['xpsr', 'psr']),
        };
        const fr = await readFaultRegisters();
        if (fr.ok) {
          out.fault_registers = {
            cfsr: HEX32(fr.registers.cfsr), hfsr: HEX32(fr.registers.hfsr), dfsr: HEX32(fr.registers.dfsr),
            mmfar: HEX32(fr.registers.mmfar), bfar: HEX32(fr.registers.bfar),
          };
          if (fr.registers.cfsr || fr.registers.hfsr) {
            const dec = faultLib.decodeFault(fr.registers);
            out.fault = { flags: dec.flags, likely_causes: dec.likely_causes.slice(0, 2) };
          }
        } else out.fault_registers_error = fr.error || '不可读';
        const memCap = debugBackend.requireCap('memory_read');
        if (memCap.ok && out.core.sp !== null) {
          const n = Math.min(Math.max(Number(o.stack_bytes) || 64, 16), 256);
          const r = await backend.readMemory((out.core.sp - 16) >>> 0, n);
          if (r.ok) out.stack_window = { base: HEX32((out.core.sp - 16) >>> 0), bytes_hex: r.bytes.map((b) => b.toString(16).padStart(2, '0')).join(' '), note: '从 SP-16 开始的小端字节流，用于人工核对返回地址/局部变量。' };
          else out.stack_error = r.error;
        }
        const tail = await rttTail(o.rtt_lines || 30);
        if (tail) out.rtt = tail;
        if (Array.isArray(o.variables) && o.variables.length) {
          const elf = elfAbs(o.elf) || (debugBackend.elfPath ? debugBackend.elfPath() : '');
          if (!elf) out.variables_error = '没有 ELF：无法解析 DWARF 变量';
          else out.variables = await readVariables(o.variables, elf);
        }
        return out;
      },
    },
    {
      name: 'diagnose_crash',
      description: 'Cortex-M 崩溃一次出结论：读真实故障寄存器（CFSR/HFSR/MMFAR/BFAR）→ 解码故障类型 → 用 PC/LR/栈帧做 addr2line 得到源码行 → 合并 RTT/串口日志尾部 → 返回可疑源码行与下一步检查项。日志文本可用 log 传入（离线时也能解码）。',
      group: 'debug',
      risk: 'low',
      readonly: false,
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          backend: { type: 'string', enum: ['auto', 'openocd-tcl', 'probe-rs', 'jlink', 'gdb-mi'] },
          log: { type: 'string', description: '故障日志文本（HardFault 打印的寄存器/栈）' },
          fault_registers: { type: 'object', description: '已知的故障寄存器（cfsr/hfsr/mmfar/bfar），与在线读取合并（显式优先）' },
          rtt_lines: { type: 'number', description: '附带最近 RTT 行数，默认 60' },
          source_lines: { type: 'number', description: '出错源码行前后各取几行 0~8，默认 3' },
          elf: { type: 'string', description: '符号化用 ELF（默认工程最新产物）' },
        },
      },
      handler: async (a) => {
        const o = a || {};
        const project = getProject ? getProject() : null;
        const out = { ok: true, findings: [] };
        const s = await ensureSession(o);
        let regs = [];
        if (s.ok) {
          out.backend = s.backend;
          out.capabilities = s.capabilities;
          const regCap = debugBackend.requireCap('registers');
          if (regCap.ok) {
            const r = await debugBackend.current().readRegisters();
            if (r.ok) regs = r.registers || [];
          }
        } else out.backend_error = s.error || '调试后端不可用';
        const fr = s.ok ? await readFaultRegisters() : { ok: false, error: '后端未连接' };
        const provided = o.fault_registers && typeof o.fault_registers === 'object' ? o.fault_registers : {};
        const logs = [];
        if (o.log) logs.push(String(o.log));
        const tail = await rttTail(o.rtt_lines || 60);
        if (tail) logs.push(tail.lines.map((l) => l.text).join('\n'));
        const fromLog = faultLib.extractFaultRegisters(logs.join('\n'));
        const merged = {
          ...(fr.ok ? fr.registers : {}),
          ...fromLog,
          ...Object.fromEntries(Object.entries(provided).map(([k, v]) => [String(k).toLowerCase(), Number(v) >>> 0])),
        };
        const hasAny = Object.values(merged).some((v) => v !== undefined && v !== null);
        out.fault_registers = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, HEX32(v)]));
        out.fault = faultLib.decodeFault(merged);
        if (!hasAny) out.note = '没有读到故障寄存器：确认目标已连接/停在故障现场，或把 HardFault 打印的寄存器文本传给 log。';
        // 出错指令与调用帧
        const elf = elfAbs(o.elf) || (debugBackend && debugBackend.elfPath ? debugBackend.elfPath() : '');
        const pc = regValue(regs, ['pc', 'r15']);
        const lr = regValue(regs, ['lr', 'r14']);
        const sp = regValue(regs, ['sp', 'r13', 'msp', 'psp']);
        const addrs = [pc, lr].filter((v) => v !== null && v !== undefined && v !== 0);
        const frameAddrs = [];
        if (s.ok && sp !== null && debugBackend.requireCap('memory_read').ok) {
          const st = await debugBackend.current().readMemory(sp, 32);
          if (st.ok) {
            const stackedPc = u32le(st.bytes, 24);
            const stackedLr = u32le(st.bytes, 20);
            if (stackedPc && stackedPc !== 0xffffffff) frameAddrs.push(stackedPc);
            if (stackedLr && stackedLr !== 0xffffffff) frameAddrs.push(stackedLr);
            out.stacked_frame = { r0: HEX32(u32le(st.bytes, 0) || 0), r1: HEX32(u32le(st.bytes, 4) || 0), r2: HEX32(u32le(st.bytes, 8) || 0), r3: HEX32(u32le(st.bytes, 12) || 0), r12: HEX32(u32le(st.bytes, 16) || 0), lr: HEX32(stackedLr || 0), pc: HEX32(stackedPc || 0) };
          }
        }
        const all = [...new Set([...addrs, ...frameAddrs])];
        const frames = [];
        let az = null;
        if (elf && all.length) {
          if (project) { try { az = elfLib.addr2line(project, elf, all); } catch (_e) { az = null; } }
          for (let i = 0; i < all.length; i++) {
            const a = all[i];
            let sym = null;
            try {
              const e = elfLib.readElf(elf);
              sym = elfLib.findSymbolByAddress(e, a);
            } catch (_e) { sym = null; }
            const item = az && az.ok ? az.items[i] : null;
            frames.push({
              role: i === 0 ? 'pc' : i === 1 ? 'lr' : 'stacked',
              addr: HEX32(a),
              function: (item && item.function) || (sym && sym.name) || '',
              source: (item && item.source) || '',
              offset: sym && Number.isFinite(sym.offset) ? sym.offset : null,
            });
          }
        }
        out.frames = frames;
        const primary = frames.find((f) => f.source) || frames[0];
        if (primary) {
          out.instruction = { function: primary.function || '', source: primary.source || '', addr: primary.addr };
          const snip = await sourceSnippet(primary.source, o.source_lines === undefined ? 3 : o.source_lines);
          if (snip) out.source = snip;
        }
        out.recent_logs = logs.join('\n').split(/\r?\n/).filter(Boolean).slice(-40);
        out.next = (out.fault && out.fault.checklist ? out.fault.checklist.slice(0, 4) : []).concat(
          primary && primary.source ? [`优先检查 ${primary.source} 附近的指针/数组/DMA 长度`] : [],
        );
        return out;
      },
    },
  ];

  return {
    defs,
  };
}

module.exports = { createDebugSessionTools };
