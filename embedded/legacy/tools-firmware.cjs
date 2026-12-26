/* 固件工程安全闭环工具（借鉴 dsh-firmware）：
 *  - firmware_doctor：烧录前体检（产物 / .ioc SWD 与 USER CODE / 残留调试进程 / 常见 GDB/OpenOCD 端口）；
 *  - ioc_inspect / ioc_plan / ioc_apply / ioc_restore：CubeMX .ioc 事务（diff → 校验 → 备份 → 原子替换/回滚）；
 *  - schematic_review：原理图一键评审 + 引脚矩阵 + .ioc 草案建议（只读）。
 * 所有写入都必须显式确认；.ioc 不满足 Serial Wire / KeepUserCode 约束时拒绝落盘。 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawnSync } = require('child_process');
const { walk, readText, sha256File } = require('./project.cjs');
const elfLib = require('./elf.cjs');
const iocLib = require('./ioc.cjs');
const schematic = require('./schematic.cjs');

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.idea', '.vs', 'dist', 'out', 'obj', '__pycache__', '.venv', 'venv', 'third_party', '.workbuddy', '.embedagent', '.agents', '.claude', '.trae', '.cursor', '.cache', '.screenshots', '.assets', '.codex_tmp_csv_analysis', 'build', 'release']);

function relOf(base, abs) { return path.relative(base, abs).replace(/\\/g, '/'); }

function findIocFiles(projectDir) {
  const files = walk(projectDir, { maxDepth: 5, skipDirs: new Set([...SKIP_DIRS, 'Drivers', 'CMSIS', 'Middlewares']), fileTest: (n) => /\.ioc$/i.test(n) });
  return files.sort((a, b) => relOf(projectDir, a).split('/').length - relOf(projectDir, b).split('/').length || a.length - b.length);
}

function listResidualProcesses() {
  const re = /(openocd|arm-none-eabi-gdb|gdb-multiarch|gdb\.exe|jlink|j-link|pyocd|st-flash|probe-rs|st-link_gdbserver)/i;
  const rows = [];
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      for (const line of String(r.stdout || '').split(/\r?\n/)) {
        const cols = (line.match(/"([^"]*)"/g) || []).map((x) => x.slice(1, -1));
        if (cols.length >= 2 && re.test(cols[0])) rows.push({ name: cols[0], pid: Number(cols[1]) || cols[1], mem: cols[4] || '' });
      }
    } else {
      const r = spawnSync('ps', ['-axo', 'pid=,comm=,args='], { encoding: 'utf8', timeout: 5000 });
      for (const line of String(r.stdout || '').split(/\r?\n/)) {
        if (!re.test(line)) continue;
        const m = line.trim().match(/^(\d+)\s+(\S+)\s*(.*)$/);
        if (m) rows.push({ name: path.basename(m[2]), pid: Number(m[1]), args: m[3].slice(0, 180) });
      }
    }
  } catch (_e) { /* ignore */ }
  return rows.slice(0, 20);
}

function checkPorts(ports) {
  const list = (Array.isArray(ports) && ports.length ? ports : [3333, 3334, 4444, 6666]).filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  const one = (port) => new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const fin = (v) => { if (done) return; done = true; try { s.destroy(); } catch (_e) { /* ignore */ } resolve(v); };
    s.setTimeout(320, () => fin(false));
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
  });
  return Promise.all(list.map(async (p) => ({ port: p, busy: await one(p) }))).then((r) => r.filter((x) => x.busy));
}

function createFirmwareTools(deps) {
  const { getProject, projectStore, getUserDataPath } = deps;
  const notify = typeof deps.onProjectChanged === 'function' ? deps.onProjectChanged : null;

  function requireProject() {
    const p = getProject();
    if (!p) throw new Error('还没有打开工程：请让用户在界面左侧点击「打开工程」选择嵌入式项目目录，然后重试。');
    return p;
  }
  function resolveInside(baseDir, rel) {
    const raw = String(rel || '').trim();
    if (!raw) throw new Error('缺少文件路径');
    const abs = path.resolve(baseDir, raw);
    const base = path.resolve(baseDir);
    const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    if (norm(abs) !== norm(base) && !norm(abs).startsWith(norm(base) + path.sep)) throw new Error(`路径超出当前工程目录：${raw}`);
    return abs;
  }
  function backupRoot() {
    let base = '';
    try { base = typeof getUserDataPath === 'function' ? getUserDataPath() : ''; } catch (_e) { base = ''; }
    if (!base) base = path.join(process.env.USERPROFILE || process.cwd(), '.kittybro');
    return path.join(base, 'ioc-backups');
  }
  function targetIoc(p, explicit) {
    const files = findIocFiles(p.dir);
    if (explicit) {
      const abs = resolveInside(p.dir, explicit);
      if (!fs.existsSync(abs)) throw new Error(`找不到 .ioc 文件: ${explicit}`);
      return { abs, rel: relOf(p.dir, abs), candidates: files.map((f) => relOf(p.dir, f)).slice(0, 10) };
    }
    if (!files.length) {
      return { error: '工程内未找到 STM32CubeMX .ioc 文件（支持自动搜索工程目录，最多 5 层）', candidates: [] };
    }
    const abs = files[0];
    return { abs, rel: relOf(p.dir, abs), candidates: files.map((f) => relOf(p.dir, f)).slice(0, 10) };
  }
  function opsOf(a) {
    const x = a || {};
    return {
      set: x.set && typeof x.set === 'object' && !Array.isArray(x.set) ? x.set : undefined,
      remove: Array.isArray(x.remove) ? x.remove : (x.remove ? [x.remove] : undefined),
      serial_wire: x.serial_wire === true,
      keep_user_code: x.keep_user_code === true,
      allow_no_debug: x.allow_no_debug === true,
    };
  }
  function opsSchema(extra) {
    return {
      type: 'object',
      properties: {
        path: { type: 'string', description: '工程内 .ioc 相对路径；省略自动搜第一个' },
        set: { type: 'object', description: '要写入/更新的键值对，如 {"PA0.Signal":"GPIO_Input"}；值统一按字符串写入' },
        remove: { type: 'array', items: { type: 'string' }, description: '要删除的键列表（默认禁止与 set 同键）' },
        serial_wire: { type: 'boolean', description: 'true 时补齐 PA13/PA14 的 SWDIO/SWCLK（Serial_Wire）并登记 SYS；同时清掉 VP_SYS_VS_ND 残留' },
        keep_user_code: { type: 'boolean', description: 'true 时确保 ProjectManager.KeepUserCode=true（保留 USER CODE）' },
        allow_no_debug: { type: 'boolean', description: '明确允许结果不带 Serial Wire（默认不含 SWD 会阻止写入；仅在确认有其它调试口时使用）' },
        ...(extra || {}),
      },
    };
  }

  function writeAtomic(abs, text) {
    const tmp = `${abs}.kittybro-tmp-${process.pid}-${Date.now()}`;
    try {
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, abs);
    } catch (e) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_e2) { /* ignore */ }
      fs.writeFileSync(abs, text, 'utf8');
    }
  }

  const defs = [
    /* ------------------------------ 烧录前体检 ------------------------------ */
    {
      name: 'firmware_doctor',
      description: '固件烧录前只读体检（一次汇总，省去多轮排查）：检查最新固件产物 SHA/大小、构建与烧录通路、CubeMX .ioc 的 Serial Wire 调试口与 KeepUserCode 约束、残留 openocd/gdb/J-Link/pyOCD 进程、常见 GDB/OpenOCD 端口占用（3333/3334/4444/6666）。返回 pass/warn/fail 体检项与下一步建议；不连接探针、不写任何文件。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '可选：指定 .ioc 相对路径（省略自动搜索）' },
          ports: { type: 'array', items: { type: 'number' }, description: '要检查的本地端口列表，默认 [3333,3334,4444,6666]' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const checks = [];
        const add = (id, status, summary, detail) => checks.push({ id, status, summary, ...(detail || {}) });
        let arts = [];
        try { arts = projectStore.refreshArtifacts(p.dir) || []; } catch (_e) { arts = []; }
        const main = arts.find((x) => ['elf', 'axf', 'out'].includes(String(x.ext || '').toLowerCase()))
          || arts.find((x) => ['hex', 'bin'].includes(String(x.ext || '').toLowerCase())) || null;
        if (main) {
          let abs = main.absPath || path.join(p.dir, main.path || '');
          let sha = '';
          let size = main.size || 0;
          try { if (fs.existsSync(abs)) { sha = sha256File(abs); size = fs.statSync(abs).size; } } catch (_e) { /* ignore */ }
          add('artifact', 'pass', `发现最新产物 ${relOf(p.dir, abs)}（${size ? Math.round(size / 102.4) / 10 + ' KB' : '—'}）`, { artifact: { path: relOf(p.dir, abs), ext: main.ext, size, sha256: sha || undefined, mtime: main.mtime } });
        } else {
          add('artifact', 'fail', '工程内未找到 ELF/HEX/BIN 产物：先 build_project / diagnose_build 生成固件再烧录');
        }
        const buildOk = !!(p.buildCommand || p.kind);
        add('build', buildOk ? 'pass' : 'warn', buildOk ? `构建通路：${p.buildCommand ? p.buildCommand : (p.kindLabel || p.kind)}` : '未识别到构建命令/工程类型，请先 project_update 或 toolchain_doctor');
        const toolChecks = {};
        for (const t of ['openocd', 'pyocd', 'probe-rs', 'arm-none-eabi-gcc', 'cmake', 'ninja', 'gdb', 'arm-none-eabi-gdb', 'JLink.exe', 'esptool']) {
          try { toolChecks[t] = elfLib.which(t) || ''; } catch (_e) { toolChecks[t] = ''; }
        }
        const hasFlashTool = !!(p.flashCommand || toolChecks.openocd || toolChecks.pyocd || toolChecks['probe-rs'] || toolChecks['JLink.exe'] || toolChecks.esptool);
        add('flash-path', hasFlashTool ? 'pass' : 'warn', hasFlashTool ? (p.flashCommand ? `烧录通路：工程 flashCommand` : `烧录工具可用：${['openocd', 'pyocd', 'probe-rs', 'JLink.exe', 'esptool'].filter((k) => toolChecks[k]).join(' / ')}`) : '未发现可用烧录命令/工具（openocd/pyocd/probe-rs/J-Link/esptool）', { tools: toolChecks });
        // .ioc
        let iocInfo = null;
        try {
          const target = targetIoc(p, a && a.path);
          if (target.error) add('ioc', 'skip', target.error);
          else {
            const text = readText(target.abs, 800000);
            iocInfo = iocLib.inspectIoc(text, target.rel);
            const debug = iocInfo.debug;
            add('ioc-serial-wire', debug.serialWire ? 'pass' : 'fail', debug.serialWire ? `Serial Wire 已配置（${debug.swdio}/${debug.swclk}）` : '.ioc 未配置 Serial Wire（SWDIO/SWCLK）：烧录后可能连不上，先 ioc_plan { serial_wire:true, keep_user_code:true }', { file: target.rel, sha256: iocInfo.sha256 });
            add('ioc-keep-user-code', debug.keepUserCode ? 'pass' : 'fail', debug.keepUserCode ? 'ProjectManager.KeepUserCode=true' : 'ProjectManager.KeepUserCode 不是 true：重新生成会覆盖 USER CODE', { file: target.rel });
          }
        } catch (e) {
          add('ioc', 'warn', `.ioc 检查失败：${String(e && e.message ? e.message : e)}`);
        }
        // residual processes
        const procs = listResidualProcesses();
        if (procs.length) add('residual-processes', 'warn', `发现 ${procs.length} 个调试相关进程（可能占用探针/端口）：${procs.slice(0, 4).map((x) => `${x.name}#${x.pid}`).join(', ')}`, { processes: procs });
        else add('residual-processes', 'pass', '未发现残留 openocd/gdb/J-Link/pyOCD 进程');
        // local ports
        let busy = [];
        try { busy = await checkPorts(a && a.ports); } catch (_e) { busy = []; }
        if (busy.length) add('debug-ports', 'warn', `本地调试端口被占用：${busy.map((x) => x.port).join(', ')}（可能已有 GDB/OpenOCD 会话）`, { busy_ports: busy.map((x) => x.port) });
        else add('debug-ports', 'pass', '常见调试端口空闲（3333/3334/4444/6666）');
        const fail = checks.filter((c) => c.status === 'fail');
        const warn = checks.filter((c) => c.status === 'warn');
        const status = fail.length ? 'fail' : warn.length ? 'warn' : 'pass';
        const next = [];
        if (fail.some((c) => c.id === 'artifact')) next.push('先构建：diagnose_build 或 build_project');
        if (fail.some((c) => c.id === 'ioc-serial-wire' || c.id === 'ioc-keep-user-code')) next.push('修复 .ioc：ioc_plan { serial_wire:true, keep_user_code:true } → 确认 diff → ioc_apply');
        if (warn.some((c) => c.id === 'residual-processes')) next.push('关闭其它调试器/残留进程，或先 target_disconnect；释放探针后再烧录');
        if (warn.some((c) => c.id === 'debug-ports')) next.push('调试端口被占用：复用现有会话，或关闭占用进程后重试');
        if (next.length === 0 && main) next.push('可执行烧录（flash_firmware confirm:"FLASH"，安全模式需批准）；烧录后建议 register_read 回读关键寄存器/GPIO 验证');
        return {
          ok: true, status, checks,
          artifact: main ? { path: main.path, ext: main.ext, sha256: checks.find((c) => c.id === 'artifact')?.artifact?.sha256 } : null,
          ioc: iocInfo ? { file: iocInfo.file, summary: iocInfo.summary, checks: iocInfo.checks } : null,
          residual_processes: procs, busy_ports: busy.map((x) => x.port),
          tools: Object.fromEntries(Object.entries(toolChecks).map(([k, v]) => [k, !!v])),
          summary: { pass: checks.filter((c) => c.status === 'pass').length, warn: warn.length, fail: fail.length },
          next_steps: next,
          note: '只读体检；烧录/写 .ioc 仍需高风险确认。体检通过 ≠ 真机功能通过，烧录后应回读寄存器/GPIO 或看串口日志验证。',
        };
      },
    },

    /* ------------------------------ .ioc 只读体检 ------------------------------ */
    {
      name: 'ioc_inspect',
      description: '只读解析 STM32CubeMX .ioc：列出 MCU/封装/工程名、引脚（signal/mode/label）、使能外设、Serial Wire 调试口（SWDIO/SWCLK）与 ProjectManager.KeepUserCode 约束，输出 pass/warn/fail 体检项。改 .ioc 前先调用它。',
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: '工程内 .ioc 相对路径；省略自动搜索' } } },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const target = targetIoc(p, a && a.path);
        if (target.error) return { ok: false, error: target.error, candidates: target.candidates || [] };
        const text = readText(target.abs, 800000);
        const info = iocLib.inspectIoc(text, target.rel);
        return { ...info, candidates: target.candidates, pins: info.pins.slice(0, 120), pin_count: info.pins.length };
      },
    },

    /* ------------------------------ .ioc 事务：plan ------------------------------ */
    {
      name: 'ioc_plan',
      description: '计算 .ioc 修改方案（不写盘）：支持 set（键值对象）、remove（键列表）、serial_wire（补齐 PA13/PA14 SWDIO/SWCLK + SYS/清 No_Debug 残留）、keep_user_code（确保 KeepUserCode=true）。返回逐键 changes、统一 diff、plan_sha 及安全校验（Serial Wire / KeepUserCode）。安全约束不通过时 plan.safe=false；确认后把同样参数 + plan_sha 传给 ioc_apply。',
      inputSchema: opsSchema(),
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const target = targetIoc(p, a && a.path);
        if (target.error) return { ok: false, error: target.error, candidates: target.candidates || [] };
        const text = readText(target.abs, 800000);
        const plan = iocLib.planIoc(text, target.rel, opsOf(a));
        if (!plan.ok) return plan;
        return { ...plan, candidates: target.candidates };
      },
    },

    /* ------------------------------ .ioc 事务：apply ------------------------------ */
    {
      name: 'ioc_apply',
      description: '把 ioc_plan 的结果写入 .ioc（高风险写操作）：必须传 confirm:true，并原样传 ioc_plan 返回的 plan_sha 与相同操作参数（set/remove/serial_wire/keep_user_code/allow_no_debug）。写入前重新计算并校验 plan_sha、Serial Wire 与 KeepUserCode；不满足安全约束则拒绝。写前自动备份原文件（返回 backup_id 可用 ioc_restore 回滚），再用临时文件原子替换。',
      inputSchema: opsSchema({
        plan_sha: { type: 'string', description: 'ioc_plan 返回的 plan_sha；文件或参数变化后必须重新 plan' },
        confirm: { type: 'boolean', description: '必须为 true，表示确认写入 .ioc' },
      }),
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        if (!a || a.confirm !== true) {
          return { ok: false, error: '修改 .ioc 需要显式 confirm:true，并先调用 ioc_plan 获取 plan_sha。', required: ['plan_sha', 'confirm:true'] };
        }
        const target = targetIoc(p, a && a.path);
        if (target.error) return { ok: false, error: target.error, candidates: target.candidates || [] };
        const text = readText(target.abs, 800000);
        const plan = iocLib.planIoc(text, target.rel, opsOf(a), { include_after_text: true });
        if (!plan.ok) return plan;
        if (!a.plan_sha) {
          return { ok: false, error: '缺少 plan_sha：请先调用 ioc_plan 查看差异，再把返回的 plan_sha 与相同参数传给 ioc_apply。', plan_sha: plan.plan_sha, safe: plan.safe, issues: plan.issues, changes: plan.changes, diff: plan.diff };
        }
        if (String(a.plan_sha) !== plan.plan_sha) {
          return { ok: false, error: 'plan_sha 不匹配：.ioc 或操作参数在 plan 之后发生了变化，请重新调用 ioc_plan。', plan_sha: plan.plan_sha, safe: plan.safe, issues: plan.issues, changes: plan.changes, diff: plan.diff };
        }
        if (!plan.safe) {
          return { ok: false, error: '安全校验未通过，未写入 .ioc：' + plan.issues.filter((x) => x.severity === 'error').map((x) => x.message).join('；'), issues: plan.issues, checks_after: plan.checks_after, diff: plan.diff };
        }
        if (!plan.changed_keys && !plan.diff.added && !plan.diff.removed && !plan.diff.changed) {
          return { ok: true, changed: false, file: target.rel, message: '目标状态已满足，没有需要写入的变化。', checks_after: plan.checks_after, summary: plan.summary_after };
        }
        const backup = iocLib.makeBackup(p.dir, target.abs, text, backupRoot());
        let writeErr = null;
        try { writeAtomic(target.abs, plan.after_text); } catch (e) { writeErr = e; }
        if (writeErr) {
          return { ok: false, error: `写入失败，已保留备份 ${backup.id}：${String(writeErr && writeErr.message ? writeErr.message : writeErr)}`, backup_id: backup.id };
        }
        try { if (notify) notify(projectStore && projectStore.getCurrent ? projectStore.getCurrent() : p); } catch (_e) { /* ignore */ }
        return {
          ok: true, changed: true, file: target.rel,
          backup_id: backup.id,
          sha_before: plan.sha_before,
          sha_after: iocLib.sha256Text(plan.after_text),
          changes: plan.changes,
          total_changes: plan.total_changes,
          diff: plan.diff,
          checks_after: plan.checks_after,
          summary: plan.summary_after,
          issues: plan.issues,
          hint: '已原子替换 .ioc 并备份原文件；请回到 CubeMX 重新生成代码（或用工程生成命令），确认 USER CODE 保留、SWD 仍可连接。回滚用 ioc_restore { backup_id, confirm:true }。',
        };
      },
    },

    /* ------------------------------ .ioc 回滚 ------------------------------ */
    {
      name: 'ioc_restore',
      description: '回滚 .ioc 到 ioc_apply 生成的备份：不传 backup_id 时列出当前工程的 .ioc 备份；传 backup_id 时必须 confirm:true，会先把当前 .ioc 也备份一份再原子恢复（返回 safety_backup）。',
      inputSchema: {
        type: 'object',
        properties: {
          backup_id: { type: 'string', description: '要恢复的备份 ID（来自 ioc_apply 返回或省略参数列出）' },
          path: { type: 'string', description: '要恢复的目标 .ioc 相对路径；省略自动选工程内第一个 .ioc' },
          confirm: { type: 'boolean', description: '恢复备份会覆盖当前 .ioc，必须为 true' },
        },
      },
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        if (!a || !a.backup_id) {
          return { ok: true, backups: iocLib.listBackups(p.dir, backupRoot()), hint: '传 backup_id + confirm:true 执行回滚。' };
        }
        if (a.confirm !== true) return { ok: false, error: '回滚 .ioc 需要 confirm:true。', backup_id: a.backup_id };
        const target = targetIoc(p, a.path);
        if (target.error) return { ok: false, error: target.error, candidates: target.candidates || [] };
        const r = iocLib.restoreBackup(p.dir, target.abs, a.backup_id, backupRoot());
        if (r.ok) { try { if (notify) notify(projectStore && projectStore.getCurrent ? projectStore.getCurrent() : p); } catch (_e) { /* ignore */ } }
        return { ...r, file: target.rel };
      },
    },

    /* ------------------------------ 原理图评审 + .ioc 草案 ------------------------------ */
    {
      name: 'schematic_review',
      description: '原理图一键评审（只读）：在 schematic_analyze 基础上汇总引脚矩阵（MCU 脚→网络/外设/连接器件）、与 .ioc 固件配置的交叉校验、关键告警（SWD/电源等），并针对 GPIO/调试脚给出带置信度的 .ioc 引脚配置草案（建议 signal/mode/label）。不写盘；确认后的改动交给 ioc_plan → ioc_apply。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '原理图/网表相对路径；省略自动搜索（KiCad XML/Eagle/KiCad6/Protel）' },
          mcu_ref: { type: 'string', description: '可选：指定 MCU 位号（如 U1）' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const r = schematic.analyze(p.dir, { file: (a && a.path) || undefined, mcuRef: (a && a.mcu_ref) || undefined });
        if (!r || !r.ok) return r || { ok: false, error: '原理图分析失败' };
        const pinMatrix = (r.pins || []).map((x) => ({
          pin: x.pinName, net: x.net || '', kind: x.kind || '', peripheral: x.peripheral || '',
          connected: (x.connections || []).slice(0, 4).map((c) => `${c.ref}${c.value ? '(' + c.value + ')' : ''}${c.pin ? ':' + c.pin : ''}`),
        }));
        const issues = [];
        for (const w of r.warnings || []) issues.push({ severity: 'warn', source: 'schematic', message: w });
        const fc = r.firmwareCheck;
        if (fc && fc.mismatches && fc.mismatches.length) {
          for (const m of fc.mismatches) issues.push({ severity: 'warn', source: 'ioc-crosscheck', pin: m.pin, message: m.issue });
        }
        // SWD 存在性
        const debugPins = (r.pins || []).filter((x) => x.kind === 'debug');
        const hasSwdio = debugPins.some((x) => /SWDIO|JTMS/i.test(`${x.net || ''} ${x.pinName || ''}`));
        const hasSwclk = debugPins.some((x) => /SWCLK|JTCK/i.test(`${x.net || ''} ${x.pinName || ''}`));
        if (!(hasSwdio && hasSwclk)) issues.push({ severity: 'warn', source: 'schematic', message: '未同时识别到 SWDIO/SWCLK 调试口：确认调试口是否引出（或导出网表后重试）' });
        if (!(r.summary && r.summary.powerPins > 0)) issues.push({ severity: 'warn', source: 'schematic', message: '未识别到电源引脚：检查网表/库符号是否完整' });
        // .ioc 草案建议
        const suggestions = [];
        const seen = new Set();
        for (const x of r.pins || []) {
          const pinBase = String(x.pinName || '').toUpperCase().match(/^P[A-K]\d+/);
          if (!pinBase) continue;
          const pin = pinBase[0];
          if (seen.has(pin)) continue;
          const hay = `${x.net || ''} ${(x.connections || []).map((c) => `${c.ref} ${c.value || ''}`).join(' ')}`;
          if (x.kind === 'debug' || /SWDIO|SWCLK|JTMS|JTCK/i.test(hay)) {
            if (/SWDIO|JTMS/i.test(hay)) { suggestions.push({ pin, signal: 'SYS_JTMS-SWDIO', mode: 'Serial_Wire', confidence: 'high', reason: `原理图调试口网络 ${x.net || ''}` }); seen.add(pin); }
            else if (/SWCLK|JTCK/i.test(hay)) { suggestions.push({ pin, signal: 'SYS_JTCK-SWCLK', mode: 'Serial_Wire', confidence: 'high', reason: `原理图调试口网络 ${x.net || ''}` }); seen.add(pin); }
            continue;
          }
          if (x.kind !== 'gpio') continue;
          let signal = 'GPIO_Input';
          let confidence = 'low';
          let why = '未命中关键字，默认按输入待确认';
          if (/led|light|指示灯|灯|relay|继电器|buzzer|beeper|蜂鸣|enable|en_/i.test(hay)) {
            signal = 'GPIO_Output'; confidence = 'medium'; why = `网络/连接含负载线索：${String(x.net || hay).slice(0, 48)}`;
          } else if (/key|btn|button|按键|开关|switch|sensor|传感器|irq|trig/i.test(hay)) {
            signal = 'GPIO_Input'; confidence = 'medium'; why = `网络/连接含输入线索：${String(x.net || hay).slice(0, 48)}`;
          }
          const labelRaw = String(x.net || '').replace(/^__net_/, '').replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
          suggestions.push({ pin, signal, ...(labelRaw ? { label: labelRaw } : {}), confidence, reason: why, net: x.net || '', connected: (x.connections || []).slice(0, 2).map((c) => `${c.ref}${c.value ? '(' + c.value + ')' : ''}`).join(', ') });
          seen.add(pin);
        }
        let iocSummary = null;
        try {
          const target = targetIoc(p, '');
          if (!target.error) {
            const iocInfo = iocLib.inspectIoc(readText(target.abs, 800000), target.rel);
            iocSummary = { file: target.rel, sha256: iocInfo.sha256, summary: iocInfo.summary, checks: iocInfo.checks };
          }
        } catch (_e) { /* ignore */ }
        return {
          ok: true,
          source: r.source, format: r.format, confidence: r.confidence,
          mcu: r.mcu, summary: r.summary,
          pin_matrix: pinMatrix.slice(0, 120),
          firmwareCheck: fc,
          ioc: iocSummary,
          issues,
          ioc_draft: {
            suggestions: suggestions.slice(0, 60),
            note: '草案为只读推断：高/中置信度仍需对照芯片数据手册与实物；.ioc 键名可能与 Mcu.Pin 值（如 PC13-TAMPER-RTC）带后缀不同，请先用 ioc_inspect 核对，再用 ioc_plan → ioc_apply 落盘。',
          },
          next: [
            issues.some((x) => x.source === 'ioc-crosscheck') ? '对 .ioc 与原理图不一致项逐条确认后再改固件' : '',
            suggestions.length ? '把确认后的引脚建议用 ioc_plan 生成 diff，再 ioc_apply' : '',
          ].filter(Boolean),
          warnings: r.warnings || [],
        };
      },
    },
  ];
  return defs;
}

module.exports = { createFirmwareTools, findIocFiles, listResidualProcesses, checkPorts };
