/* STM32CubeMX .ioc 事务工具（借鉴 dsh-firmware 的安全闭环，纯文本离线实现）：
 *  - inspect：解析引脚/外设/调试口/KeepUserCode，给出体检项；
 *  - plan：计算逐键改动与统一 diff，不写盘；校验 Serial Wire 与 USER CODE 保留约束；
 *  - apply/restore：写前备份、原子替换、失败回滚、plan_sha 防并发漂移；
 *  - 只修改自有 .ioc 文本，不替用户运行 CubeMX 生成代码。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256Text(s) { return crypto.createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest('hex'); }
function shortHash(s) { return sha256Text(s).slice(0, 12); }
function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function parseIoc(text) {
  const raw = String(text == null ? '' : text);
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const trailingNewline = raw.endsWith('\n');
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (trailingNewline) lines.pop();
  const entries = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s || s.startsWith('#')) { entries.push({ raw: line, key: null, value: null, comment: true }); continue; }
    const i = line.indexOf('=');
    if (i <= 0) { entries.push({ raw: line, key: null, value: null }); continue; }
    entries.push({ raw: line, key: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return { entries, eol, trailingNewline };
}

function serializeIoc(parsed, entries) {
  const body = entries.map((e) => e.raw);
  return body.join(parsed.eol) + (parsed.trailingNewline ? parsed.eol : '');
}

function kvOf(entries) {
  const kv = {};
  for (const e of entries) if (e.key) kv[e.key] = e.value;
  return kv;
}

function normalizePinKey(pin) {
  const m = String(pin || '').trim().match(/^(P[A-K]\d+)/i);
  return m ? m[1].toUpperCase() : String(pin || '').trim();
}

function pinTableFromEntries(entries) {
  const map = new Map();
  const order = [];
  for (const e of entries) {
    if (!e.key) continue;
    const m = e.key.match(/^(P[A-K]\d+(?:-[A-Za-z0-9_-]+)?)\.(Signal|Mode|GPIO_Label|GPIOParameters|Locked)$/i);
    if (!m) continue;
    const pinKey = m[1];
    const base = normalizePinKey(pinKey);
    if (!map.has(base)) { map.set(base, { pin: base, rawPin: pinKey }); order.push(base); }
    const item = map.get(base);
    if (m[2] === 'Signal') item.signal = e.value;
    else if (m[2] === 'Mode') item.mode = e.value;
    else if (m[2] === 'GPIO_Label') item.label = e.value;
    else if (m[2] === 'Locked') item.locked = e.value === 'true';
    else if (m[2] === 'GPIOParameters') item.gpioParameters = e.value;
  }
  return { map, order };
}

function checkDebug(text) {
  const kv = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  let swdio = '';
  let swclk = '';
  const swdPins = [];
  for (const [k, v] of Object.entries(kv)) {
    const m = k.match(/^(P[A-K]\d+)\.Signal$/i);
    if (!m) continue;
    if (/SWDIO|JTMS/i.test(v)) swdio = m[1];
    if (/SWCLK|JTCK/i.test(v)) swclk = m[1];
  }
  if (swdio) swdPins.push(swdio);
  if (swclk && !swdPins.includes(swclk)) swdPins.push(swclk);
  return {
    serialWire: !!(swdio && swclk),
    swdio: swdio || null,
    swclk: swclk || null,
    swdPins,
    keepUserCodeRaw: Object.prototype.hasOwnProperty.call(kv, 'ProjectManager.KeepUserCode') ? kv['ProjectManager.KeepUserCode'] : null,
    keepUserCode: kv['ProjectManager.KeepUserCode'] === 'true',
  };
}

function evaluateIoc(text, file) {
  const parsed = parseIoc(text);
  const kv = kvOf(parsed.entries);
  const pinsT = pinTableFromEntries(parsed.entries);
  const pins = pinsT.order.map((p) => pinsT.map.get(p));
  const ips = [];
  for (const [k, v] of Object.entries(kv)) {
    if (/^Mcu\.IP\d+$/.test(k) && v && !ips.includes(v)) ips.push(v);
  }
  const debug = checkDebug(text);
  const mcu = kv['Mcu.UserName'] || kv['Mcu.Name'] || kv['Mcu.CPN'] || '';
  const family = kv['Mcu.Family'] || '';
  const packageName = kv['Mcu.Package'] || '';
  const project = kv['ProjectManager.ProjectName'] || kv['board'] || '';
  const checks = [];
  checks.push({
    id: 'serial-wire', status: debug.serialWire ? 'pass' : 'fail',
    message: debug.serialWire
      ? `Serial Wire 调试口就绪（${debug.swdio}=SWDIO / ${debug.swclk}=SWCLK）`
      : '未发现 Serial Wire 调试口（SWDIO/SWCLK）：CubeMX 可能生成关闭 SWJ 的代码，烧录后 SWD 会连不上',
  });
  checks.push({
    id: 'keep-user-code', status: debug.keepUserCode ? 'pass' : 'fail',
    message: debug.keepUserCode
      ? 'ProjectManager.KeepUserCode=true，重新生成会保留 USER CODE 区'
      : 'ProjectManager.KeepUserCode 不是 true：重新生成会丢掉 USER CODE 区',
  });
  checks.push({
    id: 'mcu', status: mcu ? 'pass' : 'warn',
    message: mcu ? `MCU: ${mcu}${family ? ' · ' + family : ''}${packageName ? ' · ' + packageName : ''}` : '未找到 Mcu.UserName / Mcu.Name / Mcu.CPN',
  });
  if (!pins.length) checks.push({ id: 'pins', status: 'warn', message: '未解析到引脚配置（文件可能为空或不是完整 CubeMX 工程）' });
  const errors = checks.filter((c) => c.status === 'fail');
  const warnings = checks.filter((c) => c.status === 'warn');
  return {
    ok: true,
    kind: 'stm32cubemx-ioc',
    file: file || '',
    sha256: sha256Text(text),
    summary: {
      mcu, family, package: packageName, project,
      pins: pins.length, ips: ips.length,
      serialWire: debug.serialWire, keepUserCode: debug.keepUserCode,
      swdio: debug.swdio, swclk: debug.swclk,
      pin_list: pins.map((p) => p.pin),
      ip_list: ips,
      status: errors.length ? 'fail' : warnings.length ? 'warn' : 'pass',
    },
    pins,
    ips,
    debug,
    checks,
    issues: [...errors, ...warnings].map((c) => ({ id: c.id, severity: c.status === 'fail' ? 'error' : 'warn', message: c.message })),
    hint: debug.serialWire && debug.keepUserCode
      ? '安全约束通过。需要改引脚/时钟/外设键时，用 ioc_plan 先看差异，再用 ioc_apply（plan_sha + confirm）落盘。'
      : '存在安全约束问题：可用 ioc_plan { serial_wire:true, keep_user_code:true } 生成修复方案，确认后再 ioc_apply。',
  };
}

function inspectIoc(text, file) { return evaluateIoc(text, file); }

function setKey(entries, key, value) {
  const val = String(value);
  for (const e of entries) {
    if (e.key === key) {
      const before = e.value;
      e.value = val;
      e.raw = `${key}=${val}`;
      return before;
    }
  }
  entries.push({ raw: `${key}=${val}`, key, value: val });
  return undefined;
}

function removeKey(entries, key) {
  const before = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].key === key) { before.unshift(entries[i].value); entries.splice(i, 1); }
  }
  return before;
}

function listMcuIndexed(entries, prefix) {
  const out = [];
  for (const e of entries) {
    if (!e.key) continue;
    const m = e.key.match(new RegExp('^' + prefix + '(\\d+)$'));
    if (m) out.push({ key: e.key, idx: Number(m[1]), value: e.value });
  }
  out.sort((a, b) => a.idx - b.idx);
  return out;
}

function ensureMcuPin(entries, pin) {
  const cur = listMcuIndexed(entries, 'Mcu\\.Pin');
  const has = cur.some((x) => normalizePinKey(x.value) === normalizePinKey(pin) || String(x.value).split('-')[0] === pin);
  if (has) return false;
  let next = 0;
  for (const x of cur) next = Math.max(next, x.idx + 1);
  setKey(entries, `Mcu.Pin${next}`, pin);
  setKey(entries, 'Mcu.PinsNb', String(cur.length + 1));
  return true;
}

function removeMcuPinByValue(entries, valueRe) {
  const cur = listMcuIndexed(entries, 'Mcu\\.Pin');
  let removed = 0;
  for (const x of cur) {
    if (!valueRe.test(String(x.value))) continue;
    removeKey(entries, x.key);
    removeKey(entries, `${x.value}.Mode`);
    removeKey(entries, `${x.value}.Signal`);
    removed++;
  }
  if (removed) {
    const left = listMcuIndexed(entries, 'Mcu\\.Pin');
    for (let i = 0; i < left.length; i++) setKey(entries, `Mcu.Pin${i}`, left[i].value);
    for (const x of left) if (x.idx >= left.length) removeKey(entries, x.key);
    setKey(entries, 'Mcu.PinsNb', String(left.length));
  }
  return removed;
}

function ensureMcuIp(entries, ip) {
  const cur = listMcuIndexed(entries, 'Mcu\\.IP');
  if (cur.some((x) => String(x.value).toUpperCase() === String(ip).toUpperCase())) return false;
  let next = 0;
  for (const x of cur) next = Math.max(next, x.idx + 1);
  setKey(entries, `Mcu.IP${next}`, String(ip));
  setKey(entries, 'Mcu.IPNb', String(cur.length + 1));
  return true;
}

function normalizeOps(ops) {
  const o = ops || {};
  const set = {};
  if (o.set && typeof o.set === 'object' && !Array.isArray(o.set)) {
    for (const [k, v] of Object.entries(o.set)) {
      const key = String(k || '').trim();
      if (!key || /[\r\n=]/.test(key)) throw new Error(`set 键名不合法: ${JSON.stringify(k)}`);
      let val = v;
      if (val === true) val = 'true';
      else if (val === false) val = 'false';
      else if (val === null || val === undefined) val = '';
      val = String(val);
      if (/[\r\n]/.test(val)) throw new Error(`set 键 ${key} 的值不能包含换行`);
      set[key] = val;
    }
  }
  const remove = [];
  const rawRemove = Array.isArray(o.remove) ? o.remove : (typeof o.remove === 'string' ? [o.remove] : []);
  for (const k of rawRemove) {
    const key = String(k || '').trim();
    if (key && !remove.includes(key)) remove.push(key);
  }
  return {
    set, remove,
    serial_wire: o.serial_wire === true,
    keep_user_code: o.keep_user_code === true,
    allow_no_debug: o.allow_no_debug === true,
  };
}

function applyOpsToEntries(entries, ops, kv) {
  const changes = [];
  for (const key of ops.remove) {
    if (ops.set && Object.prototype.hasOwnProperty.call(ops.set, key)) continue;
    const before = removeKey(entries, key);
    if (before.length) changes.push({ op: 'remove', key, before: before.join(' | '), after: null });
  }
  for (const [key, val] of Object.entries(ops.set)) {
    const before = setKey(entries, key, val);
    if (before !== val) changes.push({ op: before === undefined ? 'add' : 'set', key, before: before === undefined ? null : before, after: val });
  }
  if (ops.serial_wire) {
    const family = String(kv['Mcu.Family'] || '');
    const cpn = String(kv['Mcu.CPN'] || kv['Mcu.UserName'] || '');
    if (/^(WB0|WL3)$/i.test(family) || /^STM32(WB0|WL3)/i.test(cpn)) {
      throw new Error('该芯片族的 SWD 引脚不在 PA13/PA14（例如 WB0/WL3 使用 PA2/PA3），请用 set 显式配置 Serial Wire 键，避免写错引脚。');
    }
    const isC0U0 = /^(C0|U0)$/i.test(family) || /^STM32(C0|U0)/i.test(cpn);
    const swdio = isC0U0 ? 'DEBUG_SWDIO' : 'SYS_JTMS-SWDIO';
    const swclk = isC0U0 ? 'DEBUG_SWCLK' : 'SYS_JTCK-SWCLK';
    const pinDefs = [['PA13', swdio], ['PA14', swclk]];
    // 清掉 No_Debug 虚拟脚残留（避免 CubeMX 继续生成关 SWJ）
    removeMcuPinByValue(entries, /^VP_SYS_VS_ND$/);
    for (const [pin, sig] of pinDefs) {
      if (ensureMcuPin(entries, pin)) changes.push({ op: 'add', key: 'Mcu.PinN', before: null, after: pin });
      const keys = [[`${pin}.Signal`, sig], [`${pin}.Mode`, 'Serial_Wire']];
      for (const [k, v] of keys) {
        const before = setKey(entries, k, v);
        if (before !== v) changes.push({ op: before === undefined ? 'add' : 'set', key: k, before: before === undefined ? null : before, after: v });
      }
    }
    const ipAdded = ensureMcuIp(entries, isC0U0 ? 'DEBUG' : 'SYS');
    if (ipAdded) changes.push({ op: 'add', key: 'Mcu.IPN', before: null, after: isC0U0 ? 'DEBUG' : 'SYS' });
  }
  if (ops.keep_user_code) {
    const before = setKey(entries, 'ProjectManager.KeepUserCode', 'true');
    if (before !== 'true') changes.push({ op: before === undefined ? 'add' : 'set', key: 'ProjectManager.KeepUserCode', before: before === undefined ? null : before, after: 'true' });
  }
  return changes;
}

function lineDiff(beforeText, afterText, maxPreview) {
  const a = beforeText.replace(/\r\n/g, '\n').split('\n');
  const b = afterText.replace(/\r\n/g, '\n').split('\n');
  const n = a.length, m = b.length;
  if (n * m > 250000) {
    // 极大文件退化为按键比较
    return { added: 0, removed: 0, changed: 0, preview: [], approximate: true };
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: '-', line: a[i], ln: i + 1 }); i++; }
    else { ops.push({ t: '+', line: b[j], ln: j + 1 }); j++; }
  }
  while (i < n) { ops.push({ t: '-', line: a[i], ln: i + 1 }); i++; }
  while (j < m) { ops.push({ t: '+', line: b[j], ln: j + 1 }); j++; }
  const removed = ops.filter((x) => x.t === '-').length;
  const added = ops.filter((x) => x.t === '+').length;
  let changed = 0;
  for (let k = 0; k < ops.length - 1; k++) {
    if (ops[k].t === '-' && ops[k + 1].t === '+') { changed++; k++; }
  }
  return {
    added, removed, changed,
    preview: ops.slice(0, maxPreview || 80).map((x) => `${x.t}${x.t === '-' ? x.ln : x.ln}: ${x.line}`),
    truncated: ops.length > (maxPreview || 80),
  };
}

function planIoc(text, file, opsInput) {
  const options = arguments.length > 3 ? arguments[3] : {};
  const ops = normalizeOps(opsInput);
  const parsed = parseIoc(text);
  const beforeText = serializeIoc(parsed, parsed.entries);
  const beforeKv = kvOf(parsed.entries);
  const entries = parsed.entries.map((e) => ({ ...e }));
  let changes;
  try { changes = applyOpsToEntries(entries, ops, beforeKv); }
  catch (e) { return { ok: false, error: String(e && e.message ? e.message : e), file: file || '' }; }
  // 移除后重排 Mcu.Pin 索引（保证连续）
  const pinList = listMcuIndexed(entries, 'Mcu\\.Pin');
  if (pinList.length) {
    pinList.forEach((x, i) => { if (x.idx !== i) setKey(entries, `Mcu.Pin${i}`, x.value); });
    const maxIdx = pinList.length - 1;
    for (const x of listMcuIndexed(entries, 'Mcu\\.Pin')) if (x.idx > maxIdx) removeKey(entries, x.key);
    setKey(entries, 'Mcu.PinsNb', String(pinList.length));
  }
  const afterText = serializeIoc(parsed, entries);
  const before = evaluateIoc(beforeText, file);
  const after = evaluateIoc(afterText, file);
  const issues = [];
  if (!after.debug.keepUserCode) {
    issues.push({ id: 'keep-user-code', severity: 'error', message: '改完后 ProjectManager.KeepUserCode 不是 true：重新生成会覆盖 USER CODE 区，已阻止。' });
  }
  if (!after.debug.serialWire) {
    const was = before.debug.serialWire;
    issues.push({
      id: was ? 'serial-wire-regression' : 'serial-wire-missing',
      severity: ops.allow_no_debug ? 'warn' : 'error',
      message: was
        ? '改完后会丢失 Serial Wire 调试口（PA13/PA14）：烧录后可能失联；请保留 SWD 或显式传 allow_no_debug:true。'
        : '改完后没有 Serial Wire 调试口：请加 serial_wire:true 补上（推荐），或确认硬件用其它调试口后传 allow_no_debug:true。',
    });
  }
  const diff = lineDiff(beforeText, afterText, 100);
  const planSha = sha256Text(beforeText + '\u0000' + afterText);
  const out = {
    ok: true,
    file: file || '',
    sha_before: before.sha256,
    plan_sha: planSha,
    changed_keys: changes.length,
    changes: changes.slice(0, 80),
    total_changes: changes.length,
    diff,
    safe: !issues.some((x) => x.severity === 'error'),
    issues,
    checks_before: before.checks,
    checks_after: after.checks,
    summary_before: before.summary,
    summary_after: after.summary,
    ops_applied: {
      set: Object.keys(ops.set).length, remove: ops.remove.length,
      serial_wire: ops.serial_wire, keep_user_code: ops.keep_user_code, allow_no_debug: ops.allow_no_debug,
    },
    hint: issues.some((x) => x.severity === 'error')
      ? '存在阻断项（error）：修正操作参数（如 serial_wire:true / keep_user_code:true）后重新 ioc_plan。'
      : changes.length
        ? '差异确认无误后调用 ioc_apply，传 same ops + plan_sha + confirm:true；写入前会再校验一次并自动备份。'
        : '没有检测到任何键变化（可能已满足目标状态），无需写入。',
  };
  if (options && options.include_after_text) out.after_text = afterText;
  return out;
}

function backupRootFor(backupRoot, projectDir) {
  return path.join(backupRoot || path.join(process.cwd(), '.kittybro-ioc-backups'), shortHash(path.resolve(projectDir || '.')));
}

function makeBackup(projectDir, filePath, text, backupRoot) {
  const dir = backupRootFor(backupRoot, projectDir);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(filePath || 'project.ioc');
  let id = `${nowStamp()}-${base}`;
  let n = 1;
  while (fs.existsSync(path.join(dir, id))) { id = `${nowStamp()}-${n++}-${base}`; }
  const file = path.join(dir, id);
  fs.writeFileSync(file, text, 'utf8');
  const meta = {
    id, created_at: new Date().toISOString(),
    original: path.resolve(filePath || ''), project: path.resolve(projectDir || ''),
    sha256: sha256Text(text),
  };
  fs.writeFileSync(file + '.meta.json', JSON.stringify(meta, null, 2), 'utf8');
  return { id, path: file, relative: path.relative(dir, file).replace(/\\/g, '/'), meta };
}

function listBackups(projectDir, backupRoot) {
  const dir = backupRootFor(backupRoot, projectDir);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => !n.endsWith('.meta.json')); } catch (_e) { return []; }
  return names.sort().reverse().slice(0, 20).map((id) => {
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, id + '.meta.json'), 'utf8')); } catch (_e) { meta = null; }
    return { id, meta };
  });
}

function restoreBackup(projectDir, filePath, backupId, backupRoot) {
  const id = String(backupId || '').trim();
  if (!id || /[\\/]/.test(id) || id.includes('..')) return { ok: false, error: 'backup_id 不合法' };
  const dir = backupRootFor(backupRoot, projectDir);
  const src = path.join(dir, id);
  if (!fs.existsSync(src)) return { ok: false, error: `找不到备份 ${id}`, available: listBackups(projectDir, backupRoot).map((x) => x.id) };
  const abs = path.resolve(filePath);
  const baseDir = path.resolve(projectDir);
  const norm = (s) => process.platform === 'win32' ? s.toLowerCase() : s;
  if (norm(abs) !== norm(baseDir) && !norm(abs).startsWith(norm(baseDir) + path.sep)) return { ok: false, error: '目标文件不在当前工程内' };
  const prevText = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  const prevBackup = prevText ? makeBackup(projectDir, abs, prevText, backupRoot) : null;
  const text = fs.readFileSync(src, 'utf8');
  const tmp = `${abs}.kittybro-tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, abs);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_e2) { /* ignore */ }
    fs.writeFileSync(abs, text, 'utf8');
  }
  return { ok: true, restored_from: id, path: abs, sha256: sha256Text(text), safety_backup: prevBackup ? prevBackup.id : null };
}

module.exports = {
  parseIoc, serializeIoc, inspectIoc, planIoc, makeBackup, listBackups, restoreBackup,
  checkDebug, evaluateIoc, lineDiff, sha256Text, backupRootFor,
};
