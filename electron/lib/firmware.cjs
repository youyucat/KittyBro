/* 固件引擎桥（dsh-firmware → KittyBro 专属适配层）
 *
 * 背景：dsh-firmware 是一个 DSH 插件，随包带有完整的固件开发全流程引擎
 * （STM32 41 项工具 + ESP32 22 项工具 + 16 个跨芯片公共入口），引擎本身只依赖
 * Node 内置模块，宿主依赖面只有 subprocess / jobs / workingDirectory 三个服务。
 * 因此这里不做重写，而是把引擎整棵 ESM 子树 vendor 到 electron/vendor/dsh-firmware，
 * 再用本文件把「宿主服务 + 工具契约」补齐，做到能力 1:1 平移。
 *
 * 本层的职责只有四件事：
 *   1. 目录与状态适配：引擎的用户级状态全部收拢到 KittyBro 的 userData 下，
 *      工程级状态目录统一为 `.kittybro`（引擎内已做品牌化替换）；
 *   2. 宿主服务适配：subprocess.spawn / resolveExecutable、jobs、workingDirectory；
 *   3. 工具契约适配：DSH 的 {parameters, execute, output.render} → KittyBro 的
 *      {inputSchema, handler}，并把 render 产出的紧凑文本作为模型可见结果；
 *   4. 暴露给 UI 的调用入口（IPC / 工作台页面共用同一套执行路径）。
 *
 * 失败不致命：引擎加载失败时只记录错误并返回空工具集，KittyBro 其余能力照常可用。
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

/* ------------------------------ 目录与状态 ------------------------------ */

/** 引擎根目录；打包成 asar 后必须走 asar.unpacked（ESM 加载器读不到 asar 虚拟文件系统）。 */
function resolveVendorRoot() {
  const raw = path.join(__dirname, '..', 'vendor', 'dsh-firmware');
  const unpacked = raw.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  if (unpacked !== raw && fs.existsSync(path.join(unpacked, 'lib', 'index.js'))) return unpacked;
  return raw;
}

/** 把引擎的用户级目录重定向到 KittyBro userData/firmware，避免往用户主目录散落文件。 */
function applyUserStateEnv(userDataPath) {
  const root = path.join(userDataPath, 'firmware');
  const defaults = {
    DSH_STM32_HOME: root,
    DSH_STM32_CONFIG: path.join(root, 'config.json'),
    DSH_STM32_CACHE: path.join(root, 'cache'),
    DSH_STM32_DFP: path.join(root, 'dfp'),
    DSH_STM32_DOWNLOADS: path.join(root, 'downloads'),
    DSH_STM32_EVIDENCE: path.join(root, 'evidence'),
    DSH_STM32_FACTS: path.join(root, 'facts'),
    DSH_STM32_SNAPSHOTS: path.join(root, 'ioc-snapshots'),
    DSH_STM32_SERIAL_HOME: path.join(root, 'serial'),
    DSH_STM32_SERIAL_CONFIG: path.join(root, 'serial.json'),
    DSH_STM32_DATASHEETS: path.join(root, 'datasheets'),
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (!process.env[key] || String(process.env[key]).trim() === '') process.env[key] = value;
  }
  return root;
}

/* ------------------------------ 子进程服务 ------------------------------ */

/** 输出收集器：按字符游标读取，超出上限时从头部丢弃并同步游标（引擎按 nextOffset 增量续读）。 */
function createCollector(maxBytes) {
  const limit = Math.max(4096, Number(maxBytes) || 256 * 1024);
  let text = '';
  let dropped = 0;
  return {
    push(chunk) {
      text += chunk;
      if (text.length > limit) {
        const cut = text.length - limit;
        text = text.slice(cut);
        dropped += cut;
      }
    },
    readFrom(offset) {
      const from = Math.max(0, (Number(offset) || 0) - dropped);
      return { text: text.slice(from), nextOffset: dropped + text.length };
    },
    tail(max) {
      return text.slice(-(Number(max) || 2000));
    },
  };
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
  } catch (_e) { /* ignore */ }
}

function createSubprocessService() {
  const pending = new Set();

  function spawnProcess(request) {
    const argv = Array.isArray(request && request.argv) ? request.argv.map(String) : [];
    if (!argv.length) throw new Error('subprocess.spawn 需要 argv');
    const file = argv[0];
    const args = argv.slice(1);
    const cwd = request.cwd || process.cwd();
    const stdout = createCollector(request.stdio && request.stdio.stdout && request.stdio.stdout.maxBytes);
    const stderr = createCollector(request.stdio && request.stdio.stderr && request.stdio.stderr.maxBytes);
    const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
    const child = spawn(file, args, {
      cwd,
      env: { ...process.env, ...(request.env || {}) },
      windowsHide: true,
      shell,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    pending.add(child);
    child.stdout.on('data', (buf) => stdout.push(buf.toString('utf8')));
    child.stderr.on('data', (buf) => stderr.push(buf.toString('utf8')));
    let settled = false;
    const done = new Promise((resolve) => {
      const finish = (exitCode, signal) => {
        if (settled) return;
        settled = true;
        pending.delete(child);
        resolve({ exitCode, signal });
      };
      child.on('error', (err) => {
        stderr.push(String(err && err.message ? err.message : err));
        finish(null, null);
      });
      child.on('close', (code, signal) => finish(code, signal));
    });
    // 引擎把超时表达为 abort：这里连带杀掉进程树，避免 openocd/gdb 残留占住探针。
    let aborted = false;
    if (request.signal && typeof request.signal.addEventListener === 'function') {
      const onAbort = () => {
        aborted = true;
        killTree(child);
      };
      if (request.signal.aborted) onAbort();
      else request.signal.addEventListener('abort', onAbort, { once: true });
    }
    return {
      pid: child.pid,
      get aborted() { return aborted; },
      done: done.catch(() => ({ exitCode: null, signal: null })),
      collected: { stdout, stderr },
      async waitForExit() {
        await done.catch(() => undefined);
      },
      kill(reason) {
        killTree(child);
        return reason === undefined ? Promise.resolve() : Promise.resolve();
      },
      append() { /* Job 范围日志由 jobs 服务负责，进程句柄本身不需要 */ },
    };
  }

  /** 把命令名解析成可执行文件的绝对路径（引擎用它判断工具链是否就位）。 */
  async function resolveExecutable(name, cwd, signal) {
    const raw = String(name || '').trim();
    if (!raw) throw new Error('空的可执行文件名');
    if (path.isAbsolute(raw) || raw.includes('/') || raw.includes('\\')) {
      if (fs.existsSync(raw)) return raw;
      throw new Error('找不到可执行文件：' + raw);
    }
    if (signal && signal.aborted) throw new Error('已取消');
    const probe = process.platform === 'win32'
      ? spawnSync('where', [raw], { encoding: 'utf8', windowsHide: true, cwd: cwd || undefined })
      : spawnSync('which', [raw], { encoding: 'utf8', windowsHide: true, cwd: cwd || undefined });
    const line = String(probe.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (line && fs.existsSync(line)) return line;
    throw new Error('命令不在 PATH 中：' + raw);
  }

  function disposeAll() {
    for (const child of [...pending]) killTree(child);
    pending.clear();
  }

  return { spawn: spawnProcess, resolveExecutable, disposeAll };
}

/* ------------------------------ 后台任务服务 ------------------------------ */

/** 引擎的 jobs 服务：只做「后台执行 + 日志追加 + 取消」，进度通过回调推给界面。 */
function createJobService(onEvent) {
  const jobs = new Map();
  let seq = 0;

  function emit(payload) {
    try { if (typeof onEvent === 'function') onEvent(payload); } catch (_e) { /* ignore */ }
  }

  function start(spec) {
    const id = 'fwjob-' + (++seq);
    const job = {
      id,
      kind: String((spec && spec.kind) || 'firmware'),
      label: String((spec && spec.label) || id),
      owner: spec && spec.owner ? String(spec.owner) : '',
      status: 'running',
      detail: '',
      startedAt: Date.now(),
      endedAt: 0,
      log: [],
      cancel: null,
    };
    jobs.set(id, job);
    const handle = {
      append(text) {
        const line = String(text == null ? '' : text);
        job.log.push(line);
        if (job.log.length > 4000) job.log.splice(0, 2000);
        emit({ type: 'log', id, text: line });
      },
      setStatus(status, detail) {
        job.status = String(status || job.status);
        if (detail !== undefined) job.detail = String(detail);
        emit({ type: 'status', id, status: job.status, detail: job.detail });
      },
    };
    let outcome = null;
    try {
      outcome = spec.run(handle);
    } catch (error) {
      job.status = 'failed';
      job.detail = String(error && error.message ? error.message : error);
      job.endedAt = Date.now();
      emit({ type: 'status', id, status: job.status, detail: job.detail });
      return id;
    }
    if (outcome && typeof outcome.cancel === 'function') job.cancel = outcome.cancel;
    if (outcome && outcome.done && typeof outcome.done.then === 'function') {
      outcome.done.then((result) => {
        job.status = (result && result.status) || 'completed';
        job.detail = (result && result.detail) || '';
        job.endedAt = Date.now();
        emit({ type: 'status', id, status: job.status, detail: job.detail });
      }, (error) => {
        job.status = 'failed';
        job.detail = String(error && error.message ? error.message : error);
        job.endedAt = Date.now();
        emit({ type: 'status', id, status: job.status, detail: job.detail });
      });
    } else {
      job.status = 'completed';
      job.endedAt = Date.now();
    }
    emit({ type: 'status', id, status: job.status, detail: job.detail });
    return id;
  }

  function list(limit) {
    const all = [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, Number(limit) || 20);
    return all.map((job) => ({
      id: job.id, kind: job.kind, label: job.label, status: job.status, detail: job.detail,
      startedAt: job.startedAt, endedAt: job.endedAt, cancellable: !!job.cancel, log_tail: job.log.slice(-40).join(''),
    }));
  }

  function get(id) {
    const job = jobs.get(String(id));
    if (!job) return null;
    return { ...job, cancel: undefined, log: job.log.slice(-400).join('') };
  }

  function cancel(id, reason) {
    const job = jobs.get(String(id));
    if (!job) return { ok: false, error: '没有该任务：' + id };
    if (job.status !== 'running') return { ok: false, error: '任务已结束：' + job.status };
    try { if (typeof job.cancel === 'function') job.cancel(reason || '用户取消'); } catch (_e) { /* ignore */ }
    return { ok: true };
  }

  return { start, list, get, cancel };
}

/* ------------------------------ 工具契约适配 ------------------------------ */

/** 只读工具白名单：风险分级用，避免每个只读工具都要人工确认。 */
const READ_ONLY_TOOLS = new Set([
  'firmware_doctor', 'stm32_doctor', 'esp32_doctor', 'esp32_probe', 'esp32_project_info', 'esp32_target_facts', 'esp32_target_matrix',
  'stm32_env_probe', 'stm32_route_plan', 'stm32_ioc_inspect', 'stm32_ioc_plan', 'stm32_ioc_verify',
  'stm32_regs_read', 'stm32_assets', 'stm32_cache', 'stm32_board_info',
  'stm32_sch_read', 'stm32_sch_pins', 'stm32_sch_check', 'stm32_sch_to_ioc', 'stm32_sch_review',
  'stm32_pdf_read', 'stm32_ds_list', 'stm32_ds_lookup', 'stm32_part_search', 'stm32_project_export',
  'stm32_canvas', 'stm32_wave', 'stm32_wave_action', 'firmware_pdf_read', 'firmware_datasheet_list', 'firmware_datasheet_lookup', 'firmware_part_search',
]);

/** 高风险工具：会改写真实芯片 / 生成区 / 工程文件，或安装软件。 */
const HIGH_RISK_TOOLS = new Set([
  'firmware_flash', 'stm32_flash', 'esp32_flash', 'firmware_build', 'stm32_build', 'esp32_build',
  'firmware_debug_run', 'stm32_debug_run', 'stm32_generate', 'stm32_code_patch', 'stm32_ioc_apply',
  'stm32_project_create', 'esp32_project_create', 'stm32_env_install', 'esp32_env_install',
  'stm32_firmware_install', 'stm32_download', 'stm32_dfp', 'stm32_layout_fix', 'esp32_project_ops',
  'esp32_partition', 'esp32_ota_package', 'esp32_config', 'stm32_serial', 'firmware_serial',
]);

function vendorRisk(name, args) {
  const n = String(name || '');
  const a = args || {};
  if (n === 'stm32_serial') {
    const action = String(a.action || '').toLowerCase();
    return action === 'send' || action === 'transact' || action === 'open' ? 'high' : 'low';
  }
  if (n === 'stm32_canvas' && String(a.action || '').toLowerCase() === 'apply') return 'high';
  if (n === 'stm32_watch' && (a.kind === 'write' || a.kind === 'read' || a.kind === 'access')) return 'medium';
  if (n === 'stm32_env_install' || n === 'esp32_env_install') return a.confirm === true && a.dryRun === false ? 'high' : 'medium';
  if (n === 'stm32_ds_fetch' || n === 'firmware_datasheet_fetch') return 'medium';
  if (n === 'stm32_cache' && String(a.action || '').toLowerCase() === 'purge') return 'medium';
  if (HIGH_RISK_TOOLS.has(n)) return 'high';
  if (READ_ONLY_TOOLS.has(n)) return 'low';
  return 'medium';
}

/** 描述裁剪：引擎描述很详细，但模型侧工具列表有长度预算，这里只压缩纯排版空白。 */
function compactDescription(text) {
  return String(text || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** 把 DSH 的 output.render 结果转成模型可见文本。 */
function renderValue(def, args, value) {
  try {
    const render = def && def.output && def.output.render;
    if (typeof render === 'function') {
      const parts = render(args, value);
      if (Array.isArray(parts) && parts.length) {
        const text = parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
        if (text.trim()) return text;
      }
    }
  } catch (_e) { /* 渲染失败时退回 JSON */ }
  if (typeof value === 'string') return value;
  if (value && typeof value.message === 'string') return value.message;
  try { return JSON.stringify(value); } catch (_e) { return String(value); }
}

/**
 * 创建固件桥。
 * @param {object} options
 * @param {() => string} options.getUserDataPath KittyBro 用户数据目录
 * @param {() => (string|null)} options.getProjectDir 当前工程目录（引擎的 workingDirectory）
 * @param {(payload: object) => void} [options.onJobEvent] 后台任务日志/状态回调（推给界面）
 */
function createFirmwareBridge(options) {
  const opts = options || {};
  const getUserDataPath = typeof opts.getUserDataPath === 'function' ? opts.getUserDataPath : () => process.cwd();
  const getProjectDir = typeof opts.getProjectDir === 'function' ? opts.getProjectDir : () => null;
  const conflictHint = typeof opts.conflictHint === 'function' ? opts.conflictHint : () => '';

  const subprocess = createSubprocessService();
  const jobs = createJobService(opts.onJobEvent);

  const state = {
    loaded: false,
    loading: null,
    error: '',
    root: '',
    defs: [],
    vendor: null,
    collected: [],
    providers: [],
  };

  /** 引擎看到的宿主上下文：只补它真实用到的服务，其余按「没有该服务」处理。 */
  function createHostContext() {
    const collect = [];
    const workingDirectory = {
      async ensure() {
        const dir = getProjectDir();
        return dir || process.cwd();
      },
    };
    const ctx = {
      // 引擎里两种取法并存：ctx.get("subprocess") 与 ctx.subprocess，两条都要给。
      subprocess,
      jobs,
      workingDirectory,
      tools: {
        register(definition) {
          collect.push(definition);
          return () => {
            const index = collect.indexOf(definition);
            if (index >= 0) collect.splice(index, 1);
          };
        },
      },
      get(name) {
        if (name === 'subprocess') return subprocess;
        if (name === 'jobs') return jobs;
        if (name === 'workingDirectory') return workingDirectory;
        // skills / agentDefaultModel / llm 等宿主服务本层不提供：引擎会静默跳过对应增强层。
        return undefined;
      },
      // 事件订阅不影响工具行为（会话收尾由 KittyBro 自己维护），这里保持空实现。
      on() { return () => undefined; },
      inject(names, callback) {
        if (typeof callback === 'function') {
          callback({
            get: ctx.get,
            tools: ctx.tools,
            on: ctx.on,
            commands: undefined,
            skills: undefined,
          });
        }
        return () => undefined;
      },
    };
    return { ctx, collect };
  }

  async function load() {
    if (state.loaded) return state;
    if (state.loading) return state.loading;
    state.loading = (async () => {
      const root = resolveVendorRoot();
      state.root = root;
      applyUserStateEnv(getUserDataPath());
      const entry = path.join(root, 'lib', 'providers', 'registry.js');
      if (!fs.existsSync(entry)) throw new Error('固件引擎缺失：' + entry);
      const mod = await import(pathToFileURL(entry).href);
      const registry = mod.createBuiltinProviderRegistry();
      const { ctx, collect } = createHostContext();
      const activations = registry.activate(ctx);
      state.vendor = { registry, activations };
      state.collected = collect;
      state.providers = registry.list();
      state.defs = collect.map((definition) => adaptTool(definition));
      state.loaded = true;
      return state;
    })().catch((error) => {
      state.error = String(error && error.stack ? error.stack : error);
      state.loading = null;
      throw error;
    });
    return state.loading;
  }

  /** DSH 工具定义 → KittyBro 工具定义。 */
  function adaptTool(definition) {
    const name = String(definition.name || '');
    const parameters = definition.parameters && typeof definition.parameters === 'object'
      ? definition.parameters
      : { type: 'object', properties: {} };
    return {
      name,
      description: compactDescription(definition.description),
      inputSchema: parameters,
      risk: vendorRisk(name, {}),
      riskOf: (args) => vendorRisk(name, args),
      handler: async (args) => {
        // 硬件只有一份：KittyBro 原生串口/探针占用时，先说明冲突而不是让用户看两个栈互相报错。
        const hint = conflictHint(name, args || {});
        if (hint) return hint;
        const controller = new AbortController();
        const value = await definition.execute(args || {}, {
          signal: controller.signal,
          agent: { id: 'kittybro' },
        });
        return renderValue(definition, args || {}, value);
      },
      // UI / 其它模块需要原始定义（例如公共路由的 provider 选择、output schema）
      vendor: definition,
    };
  }

  /** 直接调用（UI 工作台与 IPC 用）：返回渲染后的文本 + 原始结构化结果。 */
  async function runTool(name, args) {
    const def = state.defs.find((item) => item.name === name);
    if (!def) return { ok: false, error: '没有固件工具：' + name };
    const hint = conflictHint(name, args || {});
    if (hint) return { ok: true, text: hint, value: { ok: false, message: hint } };
    const controller = new AbortController();
    try {
      const value = await def.vendor.execute(args || {}, { signal: controller.signal, agent: { id: 'kittybro' } });
      return { ok: true, text: renderValue(def.vendor, args || {}, value), value };
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) };
    }
  }

  function listTools() {
    return state.defs.map((def) => ({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
      risk: def.risk,
    }));
  }

  return {
    load,
    runTool,
    listTools,
    jobs: {
      list: (limit) => jobs.list(limit),
      get: (id) => jobs.get(id),
      cancel: (id, reason) => jobs.cancel(id, reason),
    },
    info() {
      return {
        loaded: state.loaded,
        error: state.error,
        root: state.root,
        providers: state.providers,
        toolCount: state.defs.length,
      };
    },
    dispose() {
      subprocess.disposeAll();
      try {
        if (state.vendor) for (const activation of state.vendor.activations) activation.dispose();
      } catch (_e) { /* ignore */ }
    },
    vendorRisk,
  };
}

module.exports = { createFirmwareBridge, vendorRisk, READ_ONLY_TOOLS, HIGH_RISK_TOOLS };
