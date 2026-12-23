/* 测试计划校验（P0-2）：只做结构与语义检查，不碰硬件。
 * 三态判定的前提是计划本身可判定：断言必须明确、停止条件必须有超时。 */

const CAPTURE_EXPECT_KINDS = new Set(['contains', 'not_contains', 'regex', 'exact_hex', 'equals', 'in_range']);
const REG_EXPECT_KINDS = new Set(['bits', 'mask', 'equals', 'not_equals', 'in_range']);
const MEM_EXPECT_KINDS = new Set(['equals', 'not_equals', 'in_range']);
const EVIDENCE_KEEP = new Set(['serial_log', 'registers', 'memory', 'artifact_sha256', 'run_json']);

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }

function validateExpect(list, kinds, where, errors) {
  if (!Array.isArray(list) || !list.length) {
    errors.push(`${where}: expect 必须是非空数组`);
    return;
  }
  list.forEach((e, i) => {
    if (!isObj(e)) { errors.push(`${where}.expect[${i}]: 必须是对象`); return; }
    const kind = String(e.kind || '');
    if (!kinds.has(kind)) { errors.push(`${where}.expect[${i}]: 不支持 kind=${kind || '(空)'}（可用 ${Array.from(kinds).join('/')}）`); return; }
    if (kind === 'bits') {
      if (!isObj(e.bits) || !Object.keys(e.bits).length) errors.push(`${where}.expect[${i}]: bits 需要对象，如 {13: 1}`);
      else for (const [bit, v] of Object.entries(e.bits)) {
        if (!/^\d+$/.test(bit) || Number(bit) > 31) errors.push(`${where}.expect[${i}].bits: 位号 ${bit} 必须是 0~31`);
        if (![0, 1, '0', '1'].includes(v)) errors.push(`${where}.expect[${i}].bits[${bit}]: 必须是 0/1`);
      }
    } else if (kind === 'mask') {
      if (!Number.isFinite(Number(e.mask)) || !Number.isFinite(Number(e.value))) errors.push(`${where}.expect[${i}]: mask 需要 mask 与 value 两个数值`);
    } else if (kind === 'in_range') {
      if (!isNum(Number(e.min)) || !isNum(Number(e.max))) errors.push(`${where}.expect[${i}]: in_range 需要 min/max 数值`);
    } else if (kind === 'exact_hex') {
      const v = String(e.value || '').replace(/0x/gi, '').replace(/[\s:_-]/g, '');
      if (!v || !/^[0-9a-fA-F]+$/.test(v) || v.length % 2) errors.push(`${where}.expect[${i}]: exact_hex 需要偶数个十六进制字符`);
    } else if (e.value === undefined || e.value === null || e.value === '') {
      errors.push(`${where}.expect[${i}]: kind=${kind} 需要 value`);
    } else if (kind === 'regex') {
      try { new RegExp(String(e.value)); } catch (err) { errors.push(`${where}.expect[${i}]: 正则非法：${err.message}`); }
    }
  });
}

function validatePlan(plan) {
  const errors = [];
  const warnings = [];
  if (!isObj(plan)) return { ok: false, errors: ['计划必须是 YAML 映射对象'], warnings, plan: null };
  const p = JSON.parse(JSON.stringify(plan));

  if (p.version === undefined) warnings.push('缺少 version：按 version=1 处理');
  else if (Number(p.version) !== 1) errors.push(`不支持的 version=${p.version}（当前仅支持 1）`);
  p.version = 1;
  if (!p.name || typeof p.name !== 'string') errors.push('缺少 name（计划名，用于证据目录）');
  if (p.name && !/^[A-Za-z0-9._-]{1,60}$/.test(p.name)) warnings.push('name 建议只含字母/数字/._-，避免证据路径异常');

  // target
  p.target = isObj(p.target) ? p.target : {};
  const t = p.target;
  if (t.mode !== undefined && !['auto', 'sim', 'bench'].includes(String(t.mode))) errors.push(`target.mode 必须是 auto/sim/bench，当前 ${t.mode}`);
  if (t.mode === undefined) t.mode = 'auto';
  if (t.serial !== undefined) {
    if (!isObj(t.serial)) errors.push('target.serial 必须是对象，如 { port: auto, baud: 115200 }');
    else {
      if (t.serial.baud === undefined) t.serial.baud = 115200;
      if (typeof t.serial.baud !== 'number' || t.serial.baud < 1200 || t.serial.baud > 12000000) errors.push('target.serial.baud 必须是 1200~12000000 的数字');
    }
  }
  if (t.probe !== undefined && !['st-link', 'jlink', 'cmsis-dap', 'none', ''].includes(String(t.probe))) warnings.push(`target.probe=${t.probe} 不是已知别名（st-link/jlink/cmsis-dap/none），将按原样传给 OpenOCD`);

  // setup / teardown
  p.setup = isObj(p.setup) ? p.setup : {};
  if (p.setup.wait_boot_ms !== undefined && (!isNum(Number(p.setup.wait_boot_ms)) || Number(p.setup.wait_boot_ms) < 0 || Number(p.setup.wait_boot_ms) > 60000)) {
    errors.push('setup.wait_boot_ms 必须是 0~60000 的数字');
  }
  if (p.setup.wait_boot_ms === undefined) p.setup.wait_boot_ms = 300;
  if (p.setup.flash === undefined) p.setup.flash = true;
  if (p.setup.reset === undefined) p.setup.reset = true;
  p.teardown = isObj(p.teardown) ? p.teardown : {};
  if (p.teardown.reset === undefined) p.teardown.reset = true;
  if (p.teardown.close_serial === undefined) p.teardown.close_serial = false;

  // steps
  if (!Array.isArray(p.steps) || !p.steps.length) {
    errors.push('steps 必须是非空数组');
    p.steps = [];
  }
  p.steps.forEach((step, i) => {
    const where = `steps[${i}]`;
    if (!isObj(step)) { errors.push(`${where}: 必须是对象（capture/registers/memory/delay_ms 之一）`); return; }
    const keys = Object.keys(step).filter((k) => !['name', 'description'].includes(k));
    if (keys.length !== 1) { errors.push(`${where}: 每步只能有一个动作键（capture/registers/memory/delay_ms），当前 ${keys.join(',') || '空'}`); return; }
    const kind = keys[0];
    if (kind === 'delay_ms') {
      if (!isNum(Number(step.delay_ms)) || Number(step.delay_ms) < 0) errors.push(`${where}.delay_ms: 必须是非负数字`);
      return;
    }
    if (kind === 'capture') {
      const c = step.capture;
      if (!isObj(c)) { errors.push(`${where}.capture: 必须是对象`); return; }
      if (c.send !== undefined) {
        if (!isObj(c.send)) errors.push(`${where}.capture.send: 必须是 { text | hex, eol } 对象`);
        else {
          const hasText = typeof c.send.text === 'string' && c.send.text.length > 0;
          const hasHex = typeof c.send.hex === 'string' && c.send.hex.length > 0;
          if (!hasText && !hasHex) errors.push(`${where}.capture.send: 需要 text 或 hex`);
          if (hasHex && String(c.send.hex).replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '').length % 2) errors.push(`${where}.capture.send.hex: 需要偶数个十六进制字符`);
        }
      }
      const st = c.stop;
      if (!isObj(st)) errors.push(`${where}.capture.stop: 必须是对象（untilText/untilRegex/bytes/silenceMs + timeoutMs）`);
      else {
        const conds = ['untilText', 'untilRegex', 'bytes', 'silenceMs'].filter((k) => st[k] !== undefined);
        if (!conds.length) errors.push(`${where}.capture.stop: 至少需要 untilText / untilRegex / bytes / silenceMs 之一`);
        if (st.untilRegex !== undefined) { try { new RegExp(String(st.untilRegex)); } catch (err) { errors.push(`${where}.capture.stop.untilRegex: ${err.message}`); } }
        if (st.bytes !== undefined && (!isNum(Number(st.bytes)) || Number(st.bytes) <= 0)) errors.push(`${where}.capture.stop.bytes: 必须是正整数`);
        if (st.silenceMs !== undefined && (!isNum(Number(st.silenceMs)) || Number(st.silenceMs) < 10)) errors.push(`${where}.capture.stop.silenceMs: 必须 >=10ms`);
        if (st.timeoutMs === undefined) st.timeoutMs = 1500;
        if (!isNum(Number(st.timeoutMs)) || Number(st.timeoutMs) < 100 || Number(st.timeoutMs) > 60000) errors.push(`${where}.capture.stop.timeoutMs: 必须是 100~60000`);
      }
      if (c.expect !== undefined) validateExpect(c.expect, CAPTURE_EXPECT_KINDS, `${where}.capture`, errors);
      if (c.expect === undefined) warnings.push(`${where}.capture 没有 expect：只抓日志不断言，容易“看起来通过”`);
      return;
    }
    if (kind === 'registers') {
      if (!Array.isArray(step.registers) || !step.registers.length) { errors.push(`${where}.registers: 必须是非空数组`); return; }
      step.registers.forEach((r, j) => {
        const w = `${where}.registers[${j}]`;
        if (!isObj(r) || !r.name) { errors.push(`${w}: 需要 name，如 "GPIOC.ODR"`); return; }
        if (!/^[A-Za-z_]\w*\.[A-Za-z_]\w*$/.test(String(r.name))) errors.push(`${w}.name: 需要 "外设.寄存器" 格式，如 GPIOC.ODR`);
        if (r.expect !== undefined) {
          const list = (Array.isArray(r.expect) ? r.expect : [r.expect]).map((e) => {
            if (!isObj(e) || e.kind) return e;
            // 兼容文档里的写法：expect: { bits: {...} } / { mask, value } / { equals } / { in_range }
            if (isObj(e.bits)) return { ...e, kind: 'bits' };
            if (e.mask !== undefined && e.value !== undefined) return { ...e, kind: 'mask' };
            if (e.equals !== undefined) return { ...e, kind: 'equals', value: e.equals };
            if (e.not_equals !== undefined) return { ...e, kind: 'not_equals', value: e.not_equals };
            if (e.value !== undefined) return { ...e, kind: 'equals' };
            if (e.min !== undefined && e.max !== undefined) return { ...e, kind: 'in_range' };
            return e;
          });
          r.expect = list;
          validateExpect(list, REG_EXPECT_KINDS, w, errors);
        } else errors.push(`${w}: 缺少 expect（至少给 bits/mask/equals 之一）`);
      });
      return;
    }
    if (kind === 'memory') {
      if (!Array.isArray(step.memory) || !step.memory.length) { errors.push(`${where}.memory: 必须是非空数组`); return; }
      step.memory.forEach((mm, j) => {
        const w = `${where}.memory[${j}]`;
        if (!isObj(mm)) { errors.push(`${w}: 必须是对象`); return; }
        if (!mm.symbol && (mm.address === undefined || mm.address === '')) errors.push(`${w}: 需要 symbol 或 address`);
        if (mm.width !== undefined && ![8, 16, 32].includes(Number(mm.width))) errors.push(`${w}.width: 必须是 8/16/32`);
        if (mm.width === undefined) mm.width = 32;
        if (mm.expect !== undefined) {
          const list = (Array.isArray(mm.expect) ? mm.expect : [mm.expect]).map((e) => {
            if (!isObj(e) || e.kind) return e;
            if (e.equals !== undefined) return { ...e, kind: 'equals', value: e.equals };
            if (e.not_equals !== undefined) return { ...e, kind: 'not_equals', value: e.not_equals };
            if (e.value !== undefined) return { ...e, kind: 'equals' };
            if (e.min !== undefined && e.max !== undefined) return { ...e, kind: 'in_range' };
            return e;
          });
          mm.expect = list;
          validateExpect(list, MEM_EXPECT_KINDS, w, errors);
        } else errors.push(`${w}: 缺少 expect（equals/in_range）`);
      });
      return;
    }
    errors.push(`${where}: 未知动作 ${kind}（支持 capture/registers/memory/delay_ms）`);
  });

  // evidence
  p.evidence = isObj(p.evidence) ? p.evidence : {};
  if (p.evidence.keep !== undefined) {
    if (!Array.isArray(p.evidence.keep)) errors.push('evidence.keep 必须是数组');
    else for (const k of p.evidence.keep) if (!EVIDENCE_KEEP.has(String(k))) warnings.push(`evidence.keep 中的 ${k} 不会被单独保留（可用 ${Array.from(EVIDENCE_KEEP).join('/')}）`);
  } else p.evidence.keep = ['serial_log', 'registers', 'artifact_sha256'];

  // 需要硬件的步骤提示
  const needsSerial = p.steps.some((s) => isObj(s) && s.capture);
  const needsProbe = p.steps.some((s) => isObj(s) && (s.registers || s.memory)) || p.setup.reset || p.teardown.reset;
  if (needsSerial && !t.serial) warnings.push('计划有 capture 步骤但没有 target.serial：执行时会尝试使用工程默认串口，否则返回 blocked');
  if (needsProbe && String(t.probe || '') === 'none') errors.push('计划需要寄存器/内存/复位，但 target.probe=none：无法判定');

  return { ok: errors.length === 0, errors, warnings, plan: p, needs: { serial: needsSerial, probe: needsProbe } };
}

module.exports = { validatePlan, CAPTURE_EXPECT_KINDS, REG_EXPECT_KINDS, MEM_EXPECT_KINDS };
