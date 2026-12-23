/* 评估用无头工具宿主（P1-2）：不启动 Electron UI，直接复用 electron/lib 的工具层。
 * - 工程：用 detectProject 识别 fixture 目录，projectStore 只做内存态（不写用户 projects.json）
 * - 串口：Mock 串口（按脚本回复），让断言/捕获类任务在无硬件时可判定
 * - 构建：可注入“上次构建结果”，用于 diagnose_build(run=false) 的离线首因回归
 * - 探针/RTT：默认不可用（诚实 blocked），需要真机的任务在 meta.hardware 标记 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createTools } = require('../../electron/lib/tools.cjs');
const { detectProject, scanArtifacts } = require('../../electron/lib/project.cjs');
const { createBuilder } = require('../../electron/lib/builder.cjs');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

/** Mock 串口：write 时按 replies 匹配并推入回复行/字节，供 capture/test_run 离线判定 */
export function createMockSerial(cfg = {}) {
  let open = false;
  let port = '';
  let baud = 115200;
  let lines = [];
  let byteLog = [];
  const replies = Array.isArray(cfg.replies) ? cfg.replies : [];
  const defaultLines = Array.isArray(cfg.default_lines) ? cfg.default_lines : [];

  function pushText(text) {
    const ts = Date.now();
    lines.push({ ts, dir: 'rx', text: String(text) });
    for (const b of Buffer.from(String(text) + '\n', 'utf8')) byteLog.push({ t: ts, b });
    if (lines.length > 2000) lines = lines.slice(-2000);
  }
  function pushHex(hex) {
    const ts = Date.now();
    const bytes = [];
    const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
    for (let i = 0; i + 1 < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16));
    for (const b of bytes) byteLog.push({ t: ts, b });
    lines.push({ ts, dir: 'rx', text: Buffer.from(bytes).toString('utf8') });
  }

  return {
    state() { return { open, path: port, baud }; },
    async open(p, b) {
      port = String(p || cfg.port || 'MOCK');
      baud = Number(b) || 115200;
      open = true;
      return { ok: true, path: port, baud };
    },
    async close() { open = false; return { ok: true }; },
    write(text, opts = {}) {
      if (!open) return { ok: false, error: '串口未打开' };
      const sent = String(text == null ? '' : text);
      const reply = replies.find((r) => {
        if (!r || !r.match) return false;
        const m = r.match;
        if (m.hex !== undefined) return String(opts.hex ? sent : '').replace(/[^0-9a-fA-F]/g, '').toUpperCase() === String(m.hex).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
        if (m.text !== undefined) return sent.includes(String(m.text));
        return false;
      });
      const use = reply || (defaultLines.length ? { lines: defaultLines } : null);
      if (use) {
        if (use.hex !== undefined) pushHex(use.hex);
        for (const l of use.lines || []) pushText(l);
      }
      return { ok: true, sent, written: Buffer.byteLength(sent) };
    },
    recent(n) {
      const k = Math.max(1, Math.min(Number(n) || 100, 2000));
      return { lines: lines.slice(-k), total_buffered: lines.length, state: this.state() };
    },
    bytesSince(mark) {
      const hit = byteLog.filter((x) => x.t >= Number(mark || 0));
      return { length: hit.length, hex: hit.map((x) => x.b.toString(16).padStart(2, '0')).join('').toUpperCase() };
    },
  };
}

/** 注入式 builder 状态：用于离线分析“上次构建日志” */
function createCannedBuilder(canned) {
  if (!canned) return createBuilder({});
  const log = String(canned.log || '').split(/\r?\n/);
  const lastResult = {
    ok: !!canned.ok,
    exitCode: Number.isFinite(Number(canned.exitCode)) ? Number(canned.exitCode) : (canned.ok ? 0 : 1),
    durationMs: 1200,
    errors: Number(canned.errors) || (canned.ok ? 0 : 1),
    warnings: Number(canned.warnings) || 0,
    errorLines: log.filter((l) => /error|undefined reference|fatal/i.test(l)).slice(0, 20),
    command: canned.command || '(fixture build)',
    dir: canned.dir || '',
    kind: 'build',
    tail: log.slice(-160),
  };
  return {
    start() { return { started: false, error: '评测环境不执行真实构建（使用注入的构建结果）' }; },
    stop() { return { ok: false }; },
    state() { return { running: false, lastResult, log, command: lastResult.command, kind: 'build' }; },
    waitDone() { return Promise.resolve(lastResult); },
    isRunning() { return false; },
  };
}

function makeProjectStore(project) {
  let cur = project;
  return {
    getCurrent: () => cur,
    open: () => cur,
    redetect: () => cur,
    refreshArtifacts: (dir) => scanArtifacts(dir || (cur && cur.dir) || ''),
    updateCurrent(patch) { cur = { ...cur, ...(patch || {}) }; return cur; },
  };
}

/**
 * 创建无头工具宿主。
 * opts: { projectDir, serial, cannedBuild, userDataDir }
 */
export function createHarness(opts = {}) {
  const projectDir = path.resolve(String(opts.projectDir || ''));
  const detected = detectProject(projectDir);
  const project = { ...detected, dir: projectDir, artifacts: scanArtifacts(projectDir) };
  const store = makeProjectStore(project);
  const serial = createMockSerial(opts.serial || {});
  const builder = createCannedBuilder(opts.cannedBuild);
  const skills = {
    guide: () => ({ skills: [], builtin_contract: '', contract: null }),
    listForPrompt: () => [],
    list: () => [],
    read: () => ({ ok: false, error: '评测环境未加载技能正文' }),
  };
  const probeStub = {
    status: () => ({ ready: false, running: false }),
    start: async () => ({ ok: false, error: '评测环境无真实探针', hint: '需要真机的任务应返回 blocked' }),
    stop: async () => ({ ok: true }),
    elfPath: () => {
      try {
        const a = scanArtifacts(projectDir).find((x) => ['elf', 'axf', 'out'].includes(String(x.ext || '').toLowerCase()));
        return a ? a.absPath : '';
      } catch (_e) { return ''; }
    },
    resolveSymbol: () => { throw new Error('评测环境无真实探针符号表'); },
    readMem: async () => [],
    registers: async () => [],
    tcl: async () => '',
  };
  const rttStub = {
    state: () => ({ running: false }),
    start: async () => ({ ok: false, error: '评测环境无 RTT' }),
    stop: async () => ({ ok: true }),
    recent: () => ({ lines: [] }),
    write: () => ({ ok: false, error: '评测环境无 RTT' }),
    waitFor: async () => ({ ok: false, error: '评测环境无 RTT' }),
    setRawSink: () => ({ ok: true }),
    injectLine: () => ({ ok: true }),
  };
  const userDataDir = opts.userDataDir || path.join(os.tmpdir(), 'kittybro-evals');
  const tools = createTools({
    getProject: () => store.getCurrent(),
    projectStore: store,
    builder,
    serial,
    skills,
    probe: probeStub,
    rtt: rttStub,
    askUser: async () => ({ ok: false, error: '评测环境不支持交互' }),
    projectMemory: null,
    cloneAndOpenProject: async () => ({ ok: false, error: '评测环境不支持克隆' }),
    updatePlan: async () => ({ ok: true }),
    runSubagent: async () => ({ ok: false, error: '评测环境不支持子代理' }),
    mcp: null,
    getUserDataPath: () => userDataDir,
  });
  return {
    project,
    projectDir,
    tools,
    serial,
    dispose: () => { try { tools.dispose(); } catch (_e) { /* ignore */ } },
  };
}

export { copyDir };
