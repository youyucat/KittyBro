/* 在线调试工具：探针会话（内存/寄存器/内核控制）、实时变量采样（示波器能力）、RTT 读写。
 * 依赖 probe.cjs（OpenOCD TCL-RPC 持久会话）与 rtt.cjs；写入类工具为高风险需确认。 */
const path = require('path');
const probeLib = require('./probe.cjs');
const debugScripts = require('./debug-scripts.cjs');

function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(Math.round(n), lo), hi);
}
function delay(ms) { return new Promise((r) => setTimeout(r, Math.max(0, ms))); }
function hexAddr(n) { return '0x' + (Number(n) >>> 0).toString(16).toUpperCase().padStart(8, '0'); }
function parseAddress(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16) >>> 0;
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  return NaN;
}
function roundNum(v) {
  if (!Number.isFinite(v)) return v;
  return Math.abs(v) >= 1e6 ? Math.round(v) : Math.round(v * 1e4) / 1e4;
}
function downsample(arr, maxN) {
  if (arr.length <= maxN) return arr.slice();
  const out = [];
  const step = (arr.length - 1) / (maxN - 1);
  for (let i = 0; i < maxN; i++) out.push(arr[Math.round(i * step)]);
  return out;
}
function compareOp(v, op, target) {
  switch (String(op || '==')) {
    case '>': return v > target;
    case '>=': return v >= target;
    case '<': return v < target;
    case '<=': return v <= target;
    case '!=': return v !== target;
    default: return v === target;
  }
}
const TYPES = ['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'f32'];

function createDebugTools(deps) {
  const { getProject, probe, rtt, defmtBridge } = deps;

  /** rtt_start 的 defmt 分支：解码不可用就失败并说明，不把原始字节当日志 */
  async function startDefmt(elfRel) {
    if (!defmtBridge) return { ok: false, error: 'defmt 解码桥未初始化' };
    let elf = '';
    try {
      elf = elfRel ? String(elfRel) : (probe.elfPath ? probe.elfPath() : '');
      const p = getProject ? getProject() : null;
      if (elf && p && p.dir && !path.isAbsolute(elf)) elf = path.join(p.dir, elf);
    } catch (_e) { elf = ''; }
    const r = await defmtBridge.start({ elf });
    if (r.ok) {
      try { rtt.setRawSink((buf) => defmtBridge.push(buf)); } catch (_e) { /* ignore */ }
    }
    return r;
  }

  function stopDefmt() {
    if (!defmtBridge) return { ok: true };
    try { if (rtt && rtt.setRawSink) rtt.setRawSink(null); } catch (_e) { /* ignore */ }
    return defmtBridge.stop();
  }

  function resolveTarget(a, allowOffset) {
    const offset = allowOffset && Number.isFinite(Number(a && a.offset)) ? Math.round(Number(a.offset)) : 0;
    if (a && a.symbol) {
      const s = probe.resolveSymbol(String(a.symbol));
      return { addr: ((s.addr & ~1) >>> 0) + offset, symbol: s };
    }
    if (a && a.address !== undefined && a.address !== null && String(a.address).trim() !== '') {
      const base = parseAddress(a.address);
      if (!Number.isFinite(base)) throw new Error('address 格式不正确（示例：0x20000000）');
      return { addr: (base + offset) >>> 0, symbol: null };
    }
    throw new Error('需要提供 symbol 或 address 之一');
  }

  async function ensureProbe() {
    const st = probe.status();
    if (st.ready) return { ok: true };
    const r = await probe.start({});
    if (!r.ok) return { ok: false, error: r.error || '探针连接失败', hint: r.hint || '先确认探针/接线，或用 target_connect 指定 interface/target/openocd_cfg。' };
    return { ok: true };
  }

  function normalizeItems(a) {
    const raw = Array.isArray(a && a.items) ? a.items : (Array.isArray(a && a.symbols) ? a.symbols : []);
    if (!raw.length) throw new Error('缺少 items：例如 [{"symbol":"g_counter","type":"u32"},{"symbol":"g_temp","type":"f32"}] 或 ["g_counter","adc_value:i16"]');
    if (raw.length > 8) throw new Error('单次最多采样 8 个变量（示波器/实时变量更适合 4~6 个）');
    return raw.map((it) => {
      let addr = NaN, symbol = null, type = 'u32', offset = 0, label = '';
      if (typeof it === 'string') {
        let body = it.trim();
        const tm = body.match(/^(.+?):(u8|i8|u16|i16|u32|i32|f32)$/i);
        if (tm) { body = tm[1].trim(); type = tm[2].toLowerCase(); }
        if (/^0x[0-9a-f]+$/i.test(body) || /^\d+$/.test(body)) {
          addr = parseAddress(body);
          label = hexAddr(addr);
        } else {
          const s = probe.resolveSymbol(body);
          addr = s.addr; symbol = s.name; label = s.name;
        }
      } else if (it && typeof it === 'object') {
        type = TYPES.includes(String(it.type || '').toLowerCase()) ? String(it.type).toLowerCase() : 'u32';
        offset = Number.isFinite(Number(it.offset)) ? Math.round(Number(it.offset)) : 0;
        if (it.symbol) {
          const s = probe.resolveSymbol(String(it.symbol));
          addr = (s.addr + offset) >>> 0; symbol = s.name; label = s.name + (offset ? `+${offset}` : '');
        } else if (it.address !== undefined && it.address !== null && String(it.address).trim() !== '') {
          const base = parseAddress(it.address);
          if (!Number.isFinite(base)) throw new Error('items 中 address 格式不正确: ' + it.address);
          addr = (base + offset) >>> 0; label = hexAddr(addr);
        } else throw new Error('items 每项需要 symbol 或 address');
      } else throw new Error('items 每项需为字符串或对象');
      if (!Number.isFinite(addr)) throw new Error('无法解析采样地址: ' + JSON.stringify(it));
      return { addr: addr >>> 0, symbol, type, label, width: probeLib.widthOfType(type) };
    });
  }

  const defs = [
    /* ------------------------------ 探针持久会话 ------------------------------ */
    {
      name: 'target_connect',
      description: '建立持久化的 OpenOCD TCL-RPC 探针会话（低延迟读写目标内存/寄存器，供示波器、实时变量、内存访问与 RTT 使用）。支持 interface=stlink/cmsis-dap/jlink、target 脚本、工程内 openocd.cfg；省略时按当前工程 MCU 自动映射。只读连接，不写目标、不烧录。',
      inputSchema: {
        type: 'object',
        properties: {
          interface: { type: 'string', description: 'OpenOCD interface 名，如 stlink / cmsis-dap / jlink，默认 stlink' },
          target: { type: 'string', description: 'OpenOCD target 脚本，如 target/stm32f4x.cfg；省略按工程 MCU 自动映射' },
          openocd_cfg: { type: 'string', description: '工程内 openocd 配置相对路径（优先于 interface/target）' },
          speed: { type: 'number', description: 'SWD/JTAG 速率 kHz，默认 1000' },
          timeout_ms: { type: 'number', description: '连接超时毫秒，默认 9000' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const r = await probe.start(a || {});
        return r.ok
          ? { ...r, note: '探针会话保持连接：可继续 target_registers / target_memory_write / watch_variables / rtt_start；界面「示波器」「内存」「RTT」页共用此会话。' }
          : r;
      },
    },
    {
      name: 'target_disconnect',
      description: '断开 OpenOCD 探针会话（界面上的目标连接状态会同步为未连接；不会复位或改写目标）。',
      inputSchema: { type: 'object', properties: {} },
      risk: 'low',
      handler: async () => {
        try { await rtt.stop({ silent: true }); } catch (_e) { /* ignore */ }
        return probe.stop();
      },
    },
    {
      name: 'target_registers',
      description: '读取目标内核寄存器（R0~R15、xPSR、MSP、PSP、CONTROL、PRIMASK 等）当前值；需要已建立探针会话（target_connect，或自动尝试连接）。用于定位 HardFault 现场、调用栈与 RTOS 上下文。',
      inputSchema: { type: 'object', properties: {} },
      risk: 'low',
      handler: async () => {
        const c = await ensureProbe();
        if (!c.ok) return c;
        try {
          const regs = await probe.registers();
          return { ok: true, count: regs.length, registers: regs, note: '这是目标在读取瞬间的寄存器快照；若正在运行，数值可能随指令推进变化，需要稳定现场时先 target_control halt。' };
        } catch (e) {
          return { ok: false, error: String(e && e.message ? e.message : e) };
        }
      },
    },
    {
      name: 'target_control',
      description: '控制目标运行状态：halt（暂停内核）/ resume（恢复运行）/ reset_run（复位后运行）/ reset_halt（复位后暂停）。复位会重启芯片外设与固件（安全模式会弹审批）；需要探针会话（未连接时自动连接）。',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['halt', 'resume', 'reset_run', 'reset_halt'], description: 'halt=暂停；resume=恢复；reset_run=复位并运行；reset_halt=复位并暂停' } },
        required: ['action'],
      },
      risk: 'medium',
      handler: async (a) => {
        const action = String((a && a.action) || '').toLowerCase();
        if (!['halt', 'resume', 'reset_run', 'reset_halt'].includes(action)) return { ok: false, error: 'action 必须是 halt / resume / reset_run / reset_halt' };
        const c = await ensureProbe();
        if (!c.ok) return c;
        try {
          const r = await probe.control(action);
          return {
            ...r,
            note: action.startsWith('reset') ? '已执行复位（会重启外设与固件）；请核对串口日志或重新读取状态。' : action === 'halt' ? '内核已暂停（halt）；读取内存/寄存器更稳定，完事记得 resume。' : '内核已恢复运行。',
          };
        } catch (e) {
          return { ok: false, error: String(e && e.message ? e.message : e) };
        }
      },
    },
    {
      name: 'target_memory_write',
      description: '写入目标内存/外设寄存器（高风险写操作）：必须显式传 confirm="WRITE"，安全模式下还需界面批准。通过探针会话写入 8/16/32 位整数并自动回读校验。支持 address 或 ELF symbol（可加 offset），values 为待写入整数数组（最多 16 个，连续写入）。用于在线调参（如控制变量、PWM/阈值）、恢复被改写的状态；不确定地址/影响时先只读 target_memory 核对。',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'string', description: '必须为 "WRITE" 表示确认写目标内存（会改变芯片运行状态）' },
          symbol: { type: 'string', description: 'ELF 符号名（如 g_target_speed）' },
          address: { type: 'string', description: '显式地址（如 0x20000010），与 symbol 二选一' },
          offset: { type: 'number', description: '在符号/地址基础上加偏移（字节），默认 0' },
          width: { type: 'number', enum: [8, 16, 32], description: '写入宽度（位），默认 32' },
          values: { type: 'array', items: { type: 'number' }, description: '要写入的整数/浮点位模式（十进制或十六进制数值），最多 16 个' },
        },
        required: ['confirm'],
      },
      risk: 'high',
      handler: async (a) => {
        if (!a || a.confirm !== 'WRITE') {
          return { ok: false, error: '写入目标内存会直接改变芯片运行状态：必须显式传 confirm:"WRITE"，并在安全模式下于界面批准。', required: { confirm: 'WRITE' } };
        }
        let target;
        try { target = resolveTarget(a, true); } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
        const width = [8, 16, 32].includes(Number(a.width)) ? Number(a.width) : 32;
        const rawVals = Array.isArray(a.values) ? a.values : (a.values !== undefined ? [a.values] : (a.value !== undefined ? [a.value] : []));
        if (!rawVals.length) return { ok: false, error: '缺少 values（要写入的整数数组）' };
        if (rawVals.length > 16) return { ok: false, error: '单次最多写入 16 个值' };
        const nums = [];
        for (const v of rawVals) {
          let n;
          if (typeof v === 'string') n = (/^0x[0-9a-f]+$/i.test(v.trim()) ? parseInt(v.trim(), 16) : Number(v));
          else n = Number(v);
          if (!Number.isFinite(n)) return { ok: false, error: 'values 含非法数字: ' + JSON.stringify(v) };
          const signed = BigInt(Math.trunc(n));
          const mask = (1n << BigInt(width)) - 1n;
          nums.push(Number(BigInt.asUintN(width, signed) & mask));
        }
        const c = await ensureProbe();
        if (!c.ok) return c;
        try {
          const before = await probe.readMem(target.addr, width, nums.length);
          const w = await probe.writeMem(target.addr, width, nums);
          const readback = (w.readback || []).map((v) => ({ hex: '0x' + (v >>> 0).toString(16).toUpperCase(), dec: v >>> 0 }));
          const verified = readback.length === nums.length && readback.every((r, i) => (parseInt(r.hex, 16) >>> 0) === (nums[i] & 0xffffffff));
          return {
            ok: true,
            address: hexAddr(target.addr),
            ...(target.symbol ? { symbol: target.symbol.name } : {}),
            width,
            written: nums,
            before: before.map((v) => ({ hex: '0x' + (v >>> 0).toString(16).toUpperCase(), dec: v >>> 0 })),
            readback,
            verified,
            ...(verified ? {} : { warning: '回读值与写入值不一致：目标可能处于运行中/总线被占用或该地址不可写（例如 Flash/只读寄存器）。' }),
            note: '写入已执行并回读校验；若改写了外设寄存器，请结合手册确认位域影响。',
          };
        } catch (e) {
          return { ok: false, error: String(e && e.message ? e.message : e) };
        }
      },
    },
    /* ------------------------------ 示波器 / 实时变量采样 ------------------------------ */
    {
      name: 'watch_variables',
      description: '在一段时间内按固定间隔采样目标变量/内存地址（类似软件示波器 / 实时示波采样）：items 支持 ELF 符号名或地址，类型 u8/i8/u16/i16/u32/i32/f32；返回每个变量的 latest/min/max/avg/delta 以及降采样后的时间序列（≤ max_points），用于分析波形幅度、漂移、抖动、控制环响应。支持可选 trigger 触发条件（先等某变量满足条件再采样，适合抓偶发事件后的波形）。只读，需要探针会话（未连接时自动连接）。单次时长 ≤10s，最多 8 个变量。',
      inputSchema: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: '采样项：字符串（"g_counter" 或 "adc_raw:u16" 或 "0x20000000:u32"）或对象 {"symbol"|"address", "type", "offset"}',
            items: { type: 'object' },
          },
          symbols: { type: 'array', items: { type: 'string' }, description: '（可选简写）变量名/地址列表，等价于 items' },
          duration_ms: { type: 'number', description: '采样时长毫秒 100~10000，默认 1000' },
          interval_ms: { type: 'number', description: '采样间隔毫秒 50~5000，默认 100' },
          max_points: { type: 'number', description: '每个变量返回的序列点数上限 5~200，默认 60' },
          trigger: {
            type: 'object',
            description: '可选触发条件：先等待某变量满足条件再开始采样（用于抓偶发事件后的波形），例如 {"symbol":"g_flag","type":"u8","op":"==","value":1}',
            properties: {
              symbol: { type: 'string' }, address: { type: 'string' }, type: { type: 'string' },
              op: { type: 'string', enum: ['==', '!=', '>', '>=', '<', '<='] }, value: { type: 'number' },
            },
          },
          trigger_timeout_ms: { type: 'number', description: '触发等待超时毫秒 100~60000，默认 5000' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        let items;
        try { items = normalizeItems(a || {}); } catch (e) { return { ok: false, error: String(e && e.message ? e.message : e) }; }
        const c = await ensureProbe();
        if (!c.ok) return c;
        const durationMs = clampInt(a && a.duration_ms, 100, 10000, 1000);
        const intervalMs = clampInt(a && a.interval_ms, 50, 5000, 100);
        const maxPoints = clampInt(a && a.max_points, 5, 200, 60);
        const sampleCount = Math.min(200, Math.max(1, Math.floor(durationMs / intervalMs) + 1));
        let lastErr = '';

        /* 可选触发：先等待条件满足（如 flag==1 / 计数器>阈值），再抓取后续波形 */
        let triggerInfo = null;
        let waitedMs = 0;
        if (a && a.trigger && typeof a.trigger === 'object') {
          try {
            const trig = normalizeItems({ items: [a.trigger] })[0];
            const val = Number(a.trigger.value);
            if (Number.isFinite(val)) triggerInfo = { ...trig, op: String(a.trigger.op || '=='), value: val };
          } catch (e) { return { ok: false, error: 'trigger 配置无效：' + String(e && e.message ? e.message : e) }; }
          if (triggerInfo) {
            const timeoutMs = clampInt(a && a.trigger_timeout_ms, 100, 60000, 5000);
            const t0 = Date.now();
            let hit = false;
            while (Date.now() - t0 <= timeoutMs) {
              try {
                const tv = await probe.sampleValues([{ key: 0, address: triggerInfo.addr, type: triggerInfo.type }]);
                if (compareOp(Number(tv[0]) || 0, triggerInfo.op, triggerInfo.value)) { hit = true; break; }
              } catch (e) { lastErr = String(e && e.message ? e.message : e); break; }
              await delay(Math.min(intervalMs, 50));
            }
            waitedMs = Date.now() - t0;
            if (!hit) {
              return {
                ok: true, triggered: false, waited_ms: waitedMs,
                trigger: { name: triggerInfo.label, address: hexAddr(triggerInfo.addr), type: triggerInfo.type, op: triggerInfo.op, value: triggerInfo.value },
                variables: [],
                ...(lastErr ? { error: lastErr } : {}),
                note: `在 ${timeoutMs} ms 内未等到触发条件（${triggerInfo.label} ${triggerInfo.op} ${triggerInfo.value}）；请确认变量名/类型/条件，或增大 trigger_timeout_ms。`,
              };
            }
          }
        }

        const started = Date.now();
        const times = [];
        const series = items.map(() => []);
        for (let k = 0; k < sampleCount; k++) {
          const t = Date.now() - started;
          try {
            const vals = await probe.sampleValues(items.map((it, i) => ({ key: i, address: it.addr, type: it.type })));
            times.push(t);
            items.forEach((it, i) => series[i].push(Number(vals[i]) || 0));
          } catch (e) {
            lastErr = String(e && e.message ? e.message : e);
            break;
          }
          if (k < sampleCount - 1) await delay(intervalMs);
        }
        if (!times.length) return { ok: false, error: lastErr || '采样失败（探针连接异常）' };
        const variables = items.map((it, i) => {
          const arr = series[i];
          const first = arr[0];
          const latest = arr[arr.length - 1];
          let min = Infinity, max = -Infinity, sum = 0;
          for (const v of arr) { if (v < min) min = v; if (v > max) max = v; sum += v; }
          return {
            name: it.label,
            ...(it.symbol ? { symbol: it.symbol } : {}),
            address: hexAddr(it.addr),
            type: it.type,
            samples: arr.length,
            latest: roundNum(latest),
            first: roundNum(first),
            min: roundNum(min),
            max: roundNum(max),
            avg: roundNum(sum / arr.length),
            delta: roundNum(latest - first),
            series: downsample(arr, maxPoints).map(roundNum),
          };
        });
        return {
          ok: true,
          ...(triggerInfo ? {
            triggered: true, waited_ms: waitedMs,
            trigger: { name: triggerInfo.label, address: hexAddr(triggerInfo.addr), type: triggerInfo.type, op: triggerInfo.op, value: triggerInfo.value },
          } : {}),
          duration_ms: Date.now() - started,
          interval_ms: intervalMs,
          samples: times.length,
          times_ms: downsample(times, maxPoints),
          variables,
          ...(lastErr ? { partial_error: lastErr } : {}),
          note: '波形数据来自目标真实内存读取（轮询采样）；采样率受探针/SWD 速率限制，高频信号请用示波器/逻辑分析仪硬件采集。',
        };
      },
    },
    /* ------------------------------ RTT ------------------------------ */
    {
      name: 'rtt_start',
      description: '启动 SEGGER RTT 日志/交互通道：若探针未连接会先自动连接；优先从 ELF 符号 _SEGGER_RTT 定位控制块（失败则扫描 RAM 中的 "SEGGER RTT" 标识）；兼容 OpenOCD 内置 RTT 与软件轮询模式（通过探针 TCL-RPC 直接按 SEGGER RTT 协议读写 RAM，支持任意 OpenOCD 版本）。启动后可用 rtt_read 读取日志、rtt_write 向目标输入通道发送数据。',
      inputSchema: {
        type: 'object',
        properties: {
          address: { type: 'string', description: '手动指定 RTT 控制块地址（如 0x20000000）；省略自动查找' },
          size: { type: 'number', description: '控制块查找/大小参数，默认 0x400' },
          channel: { type: 'number', description: '上行输出通道号，默认 0（终端输出通常为 0）' },
          write_channel: { type: 'number', description: '下行输入通道号，默认 1（终端输入通常为 1）' },
          mode: { type: 'string', enum: ['auto', 'openocd', 'software'], description: 'auto（默认）：优先 OpenOCD 内置 RTT，不可用时自动软件轮询；software：强制软件轮询' },
          auto_scan: { type: 'boolean', description: 'ELF 无符号时是否扫描 RAM，默认 true' },
          format: { type: 'string', enum: ['raw', 'defmt'], description: '输出格式：raw=原始文本（默认）；defmt=用 defmt-print 解码（需要带 .defmt 段的 ELF）' },
          elf: { type: 'string', description: 'defmt 解码/符号定位用的 ELF 路径（默认工程最新产物）' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const r = await rtt.start(a || {});
        if (!r.ok) return r;
        const fmt = String((a && a.format) || 'raw');
        let df = null;
        if (fmt === 'defmt') {
          df = await startDefmt(a && a.elf);
          if (!df.ok) {
            try { await rtt.stop({ silent: true }); } catch (_e) { /* ignore */ }
            return {
              ok: false, status: 'blocked', error: 'defmt 解码不可用：' + (df.error || 'unknown'),
              hint: df.hint || '安装 defmt-print 后重试，或把 format 改为 raw 看原始输出。',
              rtt: { stopped: true }, defmt: df,
            };
          }
        }
        return {
          ...r,
          ...(df ? { format: 'defmt', defmt: { tool: df.tool, elf: path.basename(df.elf || '') } } : {}),
          hint: '用 rtt_read 查看/等待日志（如 rtt_read {contains:"ERROR", timeout_ms:3000}），用 rtt_write 发送输入；结束后 rtt_stop。',
        };
      },
    },
    {
      name: 'rtt_read',
      description: '读取 RTT 最近收到的日志行（含通道号、时间戳、方向）；或传 contains / pattern 等待匹配的一行（带超时），类似 wait_serial 但走 RTT 通道，不占用串口。',
      inputSchema: {
        type: 'object',
        properties: {
          lines: { type: 'number', description: '返回最近多少行，默认 100，最大 1000' },
          contains: { type: 'string', description: '等待包含该子串的行（先查已有缓冲）' },
          pattern: { type: 'string', description: '等待匹配该 JavaScript 正则的行' },
          timeout_ms: { type: 'number', description: '等待超时毫秒，默认 5000，最大 120000' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        if (!rtt.state().running) return { ok: false, error: 'RTT 未启动：请先调用 rtt_start（会自动连接探针并定位 _SEGGER_RTT）' };
        if (a && (a.contains || a.pattern)) return rtt.waitFor(a);
        const r = rtt.recent(a && a.lines);
        return { ok: true, ...r };
      },
    },
    {
      name: 'rtt_write',
      description: '向目标 RTT 下行输入通道发送一行文本（默认通道 1，自动补换行）。高风险：可能驱动真实设备/执行器，属于高风险操作，需要用户批准。',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要发送的文本' },
          eol: { type: 'string', enum: ['lf', 'crlf', 'cr', 'none'], description: '行尾，默认 lf（\\n）' },
        },
        required: ['text'],
      },
      risk: 'high',
      handler: async (a) => {
        if (!a || !a.text) throw new Error('缺少 text');
        return rtt.write(String(a.text), { eol: a.eol });
      },
    },
    {
      name: 'rtt_stop',
      description: '停止 RTT 采集与 defmt 解码（关闭通道，不关闭探针会话、不影响目标运行）。',
      inputSchema: { type: 'object', properties: {} },
      risk: 'low',
      handler: async () => {
        try { stopDefmt(); } catch (_e) { /* ignore */ }
        return rtt.stop();
      },
    },
    {
      name: 'debug_script_list',
      description: '列出内置嵌入式调试脚本库（GDB Python/TCL、pyOCD、OpenOCD TCL、J-Link Commander、串口抓取/启动打点、Cortex-M Fault 离线解码等），返回 id、名称、分类、依赖工具与用法；需要具体内容或保存到工程时再用 debug_script_get。',
      inputSchema: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '可选分类过滤：fault / gdb / pyocd / openocd / jlink / serial' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const cat = String((a && a.category) || '').trim().toLowerCase();
        const all = debugScripts.listScripts();
        const scripts = cat ? all.filter((s) => s.category === cat) : all;
        return {
          count: scripts.length,
          categories: debugScripts.CAT_LABEL,
          scripts,
          hint: '用 debug_script_get(id) 查看完整脚本；save=true 可保存到工程 .embedagent/scripts/ 后再执行。',
        };
      },
    },
    {
      name: 'debug_script_get',
      description: '获取内置调试脚本完整内容（可直接放入 GDB -x / python / OpenOCD source / JLink -CommanderScript 使用）。可选 save=true 将脚本写入当前工程 .embedagent/scripts/ 并返回路径；执行前按 usage 替换芯片型号/串口/地址等参数。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '脚本 id（先用 debug_script_list 获取）' },
          save: { type: 'boolean', description: 'true 时同时保存到当前工程 .embedagent/scripts/ 目录' },
        },
        required: ['id'],
      },
      risk: 'low',
      handler: async (a) => {
        const id = String((a && a.id) || '').trim();
        const s = debugScripts.getScript(id);
        if (!s) {
          return { ok: false, error: `未知脚本 id: ${id}`, available: debugScripts.listScripts().map((x) => x.id) };
        }
        const res = {
          ok: true, ...s,
          note: '运行前请按你的芯片型号/探针/端口/内存地址修改示例参数（见 usage）；涉及硬件的命令建议先确认目标与供电。',
        };
        if (a && a.save) {
          const p = getProject();
          res.saved = debugScripts.saveScript(p && p.dir, id);
        }
        return res;
      },
    },
  ];
  return defs;
}

module.exports = { createDebugTools };
