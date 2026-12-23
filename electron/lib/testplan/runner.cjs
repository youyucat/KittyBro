/* 硬件闭环测试计划执行器（P0-2）。
 * 复用现有 serial / probe / register_read / target_memory / flash_firmware，不重写硬件访问；
 * 新增的只是编排、断言与证据。三态判定：pass / fail / blocked，绝不“部分成功”。 */
const fs = require('fs');
const path = require('path');
const { capture, ensureSerial } = require('./capture.cjs');
const { createRunDir, artifactInfo, writeFiles, writeManifest } = require('./evidence.cjs');

function delay(ms) { return new Promise((r) => setTimeout(r, Math.max(0, ms))); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function parsePeripheralRegister(name) {
  const m = String(name || '').match(/^([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/);
  return m ? { peripheral: m[1], register: m[2] } : null;
}
function relOf(projectDir, abs) {
  try { return path.relative(projectDir, abs).replace(/\\/g, '/'); } catch (_e) { return abs; }
}
function pickPort(serialCfg) {
  const p = serialCfg && serialCfg.port;
  if (!p || /^auto$/i.test(String(p))) return '';
  return String(p);
}

function evalRegisters(raw, expect) {
  const list = Array.isArray(expect) ? expect : [expect];
  return list.map((e) => {
    const kind = String(e.kind || '');
    let pass = false;
    let actual = '';
    if (kind === 'bits') {
      const bad = [];
      for (const [bit, want] of Object.entries(e.bits || {})) {
        const got = (raw >>> Number(bit)) & 1;
        if (got !== Number(want)) bad.push(`bit${bit}=${got}(期望${want})`);
      }
      pass = bad.length === 0;
      actual = bad.length ? bad.join(', ') : 'bits ok';
    } else if (kind === 'mask') {
      const got = (raw & Number(e.mask)) >>> 0;
      pass = got === (Number(e.value) >>> 0);
      actual = `0x${got.toString(16).toUpperCase()}`;
    } else if (kind === 'equals') {
      pass = (raw >>> 0) === (Number(e.value) >>> 0);
      actual = `0x${(raw >>> 0).toString(16).toUpperCase()}`;
    } else if (kind === 'not_equals') {
      pass = (raw >>> 0) !== (Number(e.value) >>> 0);
      actual = `0x${(raw >>> 0).toString(16).toUpperCase()}`;
    } else if (kind === 'in_range') {
      pass = raw >= Number(e.min) && raw <= Number(e.max);
      actual = String(raw);
    }
    return { kind, pass, actual, expect: e };
  });
}

function evalMemory(value, expect) {
  const list = Array.isArray(expect) ? expect : [expect];
  return list.map((e) => {
    const kind = String(e.kind || '');
    let pass = false;
    if (kind === 'equals') pass = Number(value) === Number(e.value);
    else if (kind === 'not_equals') pass = Number(value) !== Number(e.value);
    else if (kind === 'in_range') pass = Number(value) >= Number(e.min) && Number(value) <= Number(e.max);
    return { kind, pass, actual: String(value), expect: e };
  });
}

function latestArtifact(project, projectStore) {
  try {
    const arts = projectStore && projectStore.refreshArtifacts ? (projectStore.refreshArtifacts(project.dir) || []) : [];
    const order = ['elf', 'axf', 'out', 'bin', 'hex'];
    for (const ext of order) {
      const hit = arts.find((a) => String(a.ext || '').toLowerCase() === ext);
      if (hit) return hit.absPath || hit.path;
    }
  } catch (_e) { /* ignore */ }
  return '';
}

function createTestRunner(deps) {
  const { getProject, projectStore, serial, probe, runTool } = deps;

  async function probeReady() {
    try { return !!(probe && probe.status && probe.status().ready); } catch (_e) { return false; }
  }

  async function ensureProbe(plan) {
    if (await probeReady()) return { ok: true, connected: false };
    if (!probe) return { ok: false, blocked: true, error: '探针模块不可用' };
    const t = plan.target || {};
    const r = await runTool('target_connect', {
      ...(t.probe && t.probe !== 'none' ? { interface: t.probe } : {}),
      ...(t.speed ? { speed: t.speed } : {}),
    });
    if (!r || !r.ok) return { ok: false, blocked: true, error: `探针连接失败：${(r && r.error) || 'unknown'}`, hint: (r && r.hint) || '' };
    return { ok: true, connected: true };
  }

  async function readMemory(entry, project) {
    const width = [8, 16, 32].includes(Number(entry.width)) ? Number(entry.width) : 32;
    if (await probeReady() && entry.symbol) {
      try {
        const sym = probe.resolveSymbol(String(entry.symbol));
        const vals = await probe.readMem(((sym.addr & ~1) >>> 0) + (Number(entry.offset) || 0), width, 1);
        const v = vals && vals.length ? (width === 8 ? vals[0] & 0xff : width === 16 ? vals[0] & 0xffff : vals[0] >>> 0) : 0;
        return { ok: true, value: v >>> 0, via: 'probe', symbol: sym.name };
      } catch (_e) { /* fall through to tool */ }
    }
    const r = await runTool('target_memory', {
      ...(entry.symbol ? { symbol: entry.symbol } : { address: entry.address }),
      width, count: 1, ...(entry.offset ? { offset: entry.offset } : {}),
    });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '读取内存失败', blocked: /openocd|探针|连接|target/i.test(String((r && r.error) || '')) };
    let v = null;
    if (Array.isArray(r.values) && r.values.length) v = typeof r.values[0] === 'object' ? r.values[0].dec : Number(r.values[0]);
    else if (Array.isArray(r.flat_values) && r.flat_values.length) v = r.flat_values[0].dec;
    if (!Number.isFinite(Number(v))) return { ok: false, error: '内存读取结果无法解析' };
    return { ok: true, value: Number(v), via: 'target_memory', symbol: r.target && r.target.symbol };
  }

  async function run(plan) {
    const project = getProject();
    if (!project || !project.dir) return { ok: false, status: 'blocked', error: '尚未打开工程', hint: '先在界面打开工程目录。' };
    const projectDir = project.dir;
    const startedAt = new Date();
    const mode = String((plan.target && plan.target.mode) || 'auto');

    // 早退的 blocked 也落证据：test_report 才能看到“为什么没上板”
    const writeBlocked = (reason, hint, extra) => {
      const d = createRunDir(projectDir, plan.name);
      const runJson = {
        version: 1, run_id: d.id, status: 'blocked',
        plan: { name: plan.name, path: plan.__path || '', mode },
        project: { dir: projectDir, name: project.name, kind: project.kindLabel || project.kind, mcu: project.mcu || '' },
        timings: { start: startedAt.toISOString(), end: new Date().toISOString() },
        blocked_reason: reason, failure: null, steps: [],
        ...(extra || {}),
      };
      const entries = writeFiles(d.dir, [
        { name: 'run.json', content: JSON.stringify(runJson, null, 2) },
        ...(extra && extra.artifact ? [{ name: 'artifact.json', content: JSON.stringify(extra.artifact, null, 2) }] : []),
      ]);
      const mf = writeManifest(d.dir, entries);
      return {
        ok: false, status: 'blocked', exit_code: 2, error: reason, hint, run_id: d.id, evidence_dir: d.dir,
        manifest: { head: mf.head, entries: mf.entries }, ...(extra ? { ...extra } : {}),
        note: '前置条件缺失（不是代码失败）：按 blocked 原因补齐硬件/产物/串口后重跑。',
      };
    };

    if (mode === 'sim') {
      return writeBlocked(
        'sim 模式尚未接入 QEMU/Renode（P0 先保证 bench 判定可靠）',
        '把 target.mode 改为 auto/bench 并连接真实板卡；或先用构建+静态检查验证。',
      );
    }

    // 产物解析
    const relArtifact = plan.target && plan.target.artifact ? String(plan.target.artifact) : '';
    const artifactAbs = relArtifact
      ? path.resolve(projectDir, relArtifact)
      : latestArtifact(project, projectStore);
    const artInfo = artifactAbs ? artifactInfo(artifactAbs) : null;
    if (!artifactAbs || !fs.existsSync(artifactAbs)) {
      return writeBlocked(
        `找不到固件产物${relArtifact ? '：' + relArtifact : ''}`,
        '先在 target.artifact 指定产物路径，或先构建生成 ELF/BIN/HEX。',
        { artifact: { requested: relArtifact || '(auto)', ...(artInfo || { path: artifactAbs || '', error: '不存在' }) } },
      );
    }

    const serialCfg = (plan.target && plan.target.serial) || null;
    const port = pickPort(serialCfg);
    const baud = Number(serialCfg && serialCfg.baud) || 115200;

    const evidenceDirInfo = createRunDir(projectDir, plan.name);
    const evidence = { dir: evidenceDirInfo.dir, id: evidenceDirInfo.id };
    const serialLog = [];
    const registersLog = [];
    const memoryLog = [];
    const steps = [];
    let blocking = null;
    let failed = null;
    let lastPassed = null;
    let serialOpenedByRunner = false;
    const timings = { start: startedAt.toISOString(), end: '' };

    const pushStep = (idx, action, status, detail, data) => {
      const rec = { index: idx, action, status, ...(detail ? { detail } : {}), atMs: Date.now() - startedAt.getTime(), ...(data ? { data } : {}) };
      steps.push(rec);
      if (status === 'pass') lastPassed = { index: idx, action };
      if (status === 'fail' && !failed) failed = rec;
      if (status === 'blocked' && !blocking) blocking = rec;
      return rec;
    };

    // 串口：如果计划要 capture，先 probe 打开也行；这里只检查端口可用性（blocked 早退）
    const needsSerial = plan.steps.some((s) => s && s.capture);
    if (needsSerial) {
      const st = serial && serial.state ? serial.state() : null;
      if (!(st && st.open) && !port) {
        blocking = { action: 'serial', status: 'blocked', detail: '串口未打开且计划没有指定 target.serial.port（也不是 auto 可解析）' };
      }
    }

    try {
      // setup: flash
      if (!blocking && plan.setup && plan.setup.flash) {
        const r = await runTool('flash_firmware', { confirm: 'FLASH', file: relOf(projectDir, artifactAbs) });
        if (!r || !r.ok) {
          const envIssue = /未配置|未找到|无法自动选择|需要串口|工程内没有/.test(String((r && r.error) || ''));
          pushStep(-1, 'flash', envIssue ? 'blocked' : 'fail', String((r && r.error) || '烧录失败'), { artifact: relOf(projectDir, artifactAbs) });
        } else pushStep(-1, 'flash', 'pass', `已烧录 ${relOf(projectDir, artifactAbs)}`);
      }

      // setup: reset
      if (!blocking && plan.setup && plan.setup.reset && String((plan.target && plan.target.probe) || '') !== 'none') {
        const pr = await ensureProbe(plan);
        if (!pr.ok) pushStep(-1, 'probe', 'blocked', pr.error, { hint: pr.hint });
        else {
          const r = await runTool('target_control', { action: 'reset_run' });
          if (!r || !r.ok) pushStep(-1, 'reset', 'fail', String((r && r.error) || '复位失败'));
          else pushStep(-1, 'reset', 'pass', '已复位并运行');
        }
      }
      if (!blocking && Number(plan.setup && plan.setup.wait_boot_ms) > 0) {
        await delay(Number(plan.setup.wait_boot_ms));
        pushStep(-1, 'wait_boot', 'pass', `等待 ${Number(plan.setup.wait_boot_ms)}ms`);
      }

      // steps
      for (let i = 0; i < plan.steps.length; i++) {
        if (blocking) break;
        const step = plan.steps[i];
        const action = step.capture ? 'capture' : step.registers ? 'registers' : step.memory ? 'memory' : 'delay_ms';
        if (step.delay_ms !== undefined) {
          await delay(Number(step.delay_ms));
          pushStep(i, 'delay_ms', 'pass', `${Number(step.delay_ms)}ms`);
          continue;
        }
        if (step.capture) {
          const c = step.capture;
          const r = await capture({
            serial, project, send: c.send, stop: c.stop || {}, expect: c.expect,
            port, baud, include_recent: !!c.include_recent,
          });
          if (r.blocked) {
            pushStep(i, 'capture', 'blocked', r.error, { step });
            break;
          }
          const frames = r.frames || [];
          serialLog.push(...frames.map((f) => ({ step: i, ...f })));
          if (!r.ok) {
            pushStep(i, 'capture', 'fail', `断言失败${r.timed_out ? '（等待超时）' : ''}`, {
              checks: r.checks, frames: frames.slice(-60), bytes: r.bytes, elapsed_ms: r.elapsed_ms,
            });
            break;
          }
          pushStep(i, 'capture', 'pass', `${frames.length} 帧 · ${r.elapsed_ms}ms`, { checks: r.checks, frames: frames.slice(-20) });
          if (r.serial && r.serial.opened_by_capture) serialOpenedByRunner = true;
          continue;
        }
        if (step.registers) {
          const reads = [];
          for (const item of step.registers) {
            const pr = parsePeripheralRegister(item.name);
            if (!pr) { pushStep(i, 'registers', 'fail', `寄存器名格式错误：${item.name}`); break; }
            const r = await runTool('register_read', { ...pr, ...(item.field ? { field: item.field } : {}) });
            if (!r || !r.ok) {
              const blocked = /探针未连接|连接失败|查找失败|未收录|SVD|没有找到/.test(String((r && r.error) || ''));
              reads.push({ name: item.name, ok: false, status: blocked ? 'blocked' : 'fail', error: (r && r.error) || '读取失败' });
              pushStep(i, 'registers', blocked ? 'blocked' : 'fail', `${item.name}: ${(r && r.error) || '读取失败'}`);
              break;
            }
            const raw = Number(r.value && r.value.raw);
            const checks = evalRegisters(raw >>> 0, item.expect);
            registersLog.push({ step: i, name: item.name, raw: raw >>> 0, hex: r.value && r.value.hex, fields: r.fields || [], checks });
            reads.push({ name: item.name, value: r.value, checks });
            if (checks.some((c) => !c.pass)) {
              pushStep(i, 'registers', 'fail', `${item.name} 断言失败：${checks.filter((c) => !c.pass).map((c) => `${c.kind}(${c.actual})`).join(', ')}`, { reads });
              break;
            }
          }
          if (!blocking && (!failed || failed.index !== i)) pushStep(i, 'registers', 'pass', `${(step.registers || []).length} 个寄存器断言通过`, { reads });
          continue;
        }
        if (step.memory) {
          const reads = [];
          let stepFailed = false;
          for (const item of step.memory) {
            const r = await readMemory(item, project);
            if (!r.ok) {
              pushStep(i, 'memory', r.blocked ? 'blocked' : 'fail', `${item.symbol || item.address}: ${r.error}`);
              stepFailed = true;
              break;
            }
            const checks = evalMemory(r.value, item.expect);
            memoryLog.push({ step: i, symbol: item.symbol || item.address, value: r.value, via: r.via, checks });
            reads.push({ symbol: item.symbol || item.address, value: r.value, checks });
            if (checks.some((c) => !c.pass)) {
              pushStep(i, 'memory', 'fail', `${item.symbol || item.address} 断言失败：实际 ${r.value}`, { reads });
              stepFailed = true;
              break;
            }
          }
          if (!stepFailed) pushStep(i, 'memory', 'pass', `${(step.memory || []).length} 个内存断言通过`, { reads });
          continue;
        }
      }
    } catch (e) {
      pushStep(-1, 'internal', 'fail', String(e && e.message ? e.message : e));
    }

    // teardown
    try {
      if (plan.teardown && plan.teardown.reset && !blocking) {
        const r = await runTool('target_control', { action: 'reset_run' });
        if (!r || !r.ok) pushStep(-1, 'teardown_reset', 'fail', String((r && r.error) || '复位失败'));
        else pushStep(-1, 'teardown_reset', 'pass', '已复位并运行');
      }
      if (plan.teardown && plan.teardown.close_serial && serialOpenedByRunner) {
        await serial.close();
        pushStep(-1, 'teardown_close_serial', 'pass', '已关闭本次打开的串口');
      }
    } catch (_e) { /* teardown 失败不改判 */ }

    timings.end = new Date().toISOString();
    const status = failed ? 'fail' : blocking ? 'blocked' : 'pass';

    // 证据包
    const runJson = {
      version: 1,
      run_id: evidence.id,
      plan: { name: plan.name, path: plan.__path || '', mode },
      project: { dir: projectDir, name: project.name, kind: project.kindLabel || project.kind, mcu: project.mcu || '' },
      timings,
      status,
      steps: steps.map((s) => ({ index: s.index, action: s.action, status: s.status, detail: s.detail || '' })),
      last_passed_step: lastPassed,
      failure: failed ? { step: failed.index, action: failed.action, detail: failed.detail, data: failed.data || null } : null,
      blocked_reason: blocking ? (blocking.detail || blocking.error || '') : '',
      tools: { node: process.versions.node, electron: process.versions.electron || '', platform: process.platform },
    };
    const files = [];
    files.push({ name: 'run.json', content: JSON.stringify(runJson, null, 2) });
    files.push({ name: 'artifact.json', content: JSON.stringify({ requested: relArtifact || '(auto)', ...(artInfo || {}) }, null, 2) });
    if (serialLog.length) files.push({ name: 'serial.log', content: serialLog.map((f) => JSON.stringify(f)).join('\n') + '\n' });
    if (registersLog.length) files.push({ name: 'registers.json', content: JSON.stringify(registersLog, null, 2) });
    if (memoryLog.length) files.push({ name: 'memory.json', content: JSON.stringify(memoryLog, null, 2) });
    const entries = writeFiles(evidence.dir, files);
    const manifest = writeManifest(evidence.dir, entries);

    const stepRecs = steps.filter((s) => s.index >= 0);
    return {
      ok: status === 'pass',
      status,
      exit_code: status === 'pass' ? 0 : status === 'fail' ? 1 : 2,
      run_id: evidence.id,
      evidence_dir: evidence.dir,
      manifest: { head: manifest.head, entries: manifest.entries },
      artifact: artInfo,
      summary: {
        steps: plan.steps.length,
        pass: stepRecs.filter((s) => s.status === 'pass').length,
        fail: stepRecs.filter((s) => s.status === 'fail').length,
        blocked: stepRecs.filter((s) => s.status === 'blocked').length,
      },
      ...(failed ? { failure: failed } : {}),
      ...(blocking ? { blocked: blocking } : {}),
      note: status === 'pass'
        ? '所有断言通过，证据已落盘；构建通过 ≠ 真机通过，本结论仅覆盖计划中的断言。'
        : status === 'blocked'
          ? '前置条件缺失（不是代码失败）：按 blocked 原因补齐硬件/产物/串口后重跑。'
          : '断言失败：failure 含原始帧/寄存器/内存读数与上一条通过步骤，可直接据此定位。',
    };
  }

  function latestReport() {
    const project = getProject();
    if (!project || !project.dir) return { ok: false, error: '尚未打开工程' };
    const root = path.join(project.dir, '.kittybro', 'evidence');
    let dirs = [];
    try {
      dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    } catch (_e) { return { ok: false, error: '还没有测试证据（先运行 test_run）' }; }
    if (!dirs.length) return { ok: false, error: '还没有测试证据（先运行 test_run）' };
    const id = dirs[dirs.length - 1];
    const dir = path.join(root, id);
    let runJson = null;
    try { runJson = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')); } catch (_e) { runJson = null; }
    if (!runJson) return { ok: false, error: `证据目录 ${id} 缺少 run.json`, dir };
    return { ok: true, run_id: id, evidence_dir: dir, ...runJson };
  }

  return { run, latestReport };
}

module.exports = { createTestRunner };
