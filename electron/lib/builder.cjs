/* 通用构建执行器：执行工程配置的构建命令，流式输出并统计错误/警告。 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function createBuilder({ onOutput, onStatus }) {
  let child = null;
  let running = false;
  let current = null;
  let lastResult = null;
  let log = [];
  let doneWaiters = [];

  function notifyDone(r) {
    const ws = doneWaiters;
    doneWaiters = [];
    for (const w of ws) { try { w(r); } catch (_e) { /* ignore */ } }
  }
  function waitDone(timeoutMs) {
    if (!running && lastResult) return Promise.resolve(lastResult);
    const limit = Math.min(Math.max(Number(timeoutMs) || 600000, 1000), 1800000);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: `构建等待超时（${Math.round(limit / 1000)}s）`, timeout: true }), limit);
      doneWaiters.push((r) => { clearTimeout(timer); resolve(r); });
    });
  }

  function pushLine(line, stream) {
    log.push(line);
    if (log.length > 4000) log.splice(0, log.length - 4000);
    if (onOutput) { try { onOutput({ line, stream }); } catch (_e) { /* ignore */ } }
  }

  function start(project, opts) {
    if (running) return { ok: false, error: '已有构建/烧录在运行，请先停止或等待完成' };
    const o = opts || {};
    const kind = o.kind || 'build';
    const cmd = o.command !== undefined ? String(o.command || '').trim() : String((project && project.buildCommand) || '').trim();
    const emptyMsg = kind === 'flash' ? '未配置烧录命令（请在右侧「工程」里填写烧录命令）' : '未配置构建命令（请在右侧「工程」标签里填写构建命令）';
    if (!cmd) {
      const msg = (project && project.buildHint) ? project.buildHint : emptyMsg;
      return { ok: false, error: msg };
    }
    running = true;
    log = [];
    const startedAt = Date.now();
    current = { dir: project.dir, command: cmd, kind };
    let errors = 0;
    let warnings = 0;
    let keilSummary = null;
    const errorLines = [];
    pushLine(`$ ${cmd}`, 'sys');
    pushLine(`  (cwd: ${project.dir})`, 'sys');
    try { if (onStatus) onStatus({ running: true, startedAt, command: cmd, kind }); } catch (_e) { /* ignore */ }

    let proc;
    try {
      proc = spawn(cmd, { cwd: project.dir, shell: true, windowsHide: true, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
    } catch (e) {
      running = false; current = null;
      const r = { ok: false, error: String(e && e.message ? e.message : e), command: cmd, dir: project.dir, kind };
      lastResult = r;
      if (onStatus) onStatus({ running: false, result: r });
      return r;
    }
    child = proc;

    const onChunk = (stream) => (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line === '' && log.length <= 2) continue;
        pushLine(line, stream);
        const keil = line.match(/(\d+)\s+Error\(s\),\s*(\d+)\s+Warning\(s\)/i);
        if (keil) keilSummary = { errors: Number(keil[1]), warnings: Number(keil[2]) };
        if (/\berror:\s|\bfatal error:|\bundefined reference to\b|CMake Error|\berror\s+[A-Z]?\d+:|^\s*(Error|ERROR)\s*[:：]/i.test(line)) {
          if (!keil) errors++;
          if (errorLines.length < 20) errorLines.push(line.trim().slice(0, 300));
        } else if (/\bwarning:\s|\bwarning\s+[A-Z]?\d+:|CMake Warning/i.test(line)) {
          if (!keil) warnings++;
        }
      }
    };
    proc.stdout.on('data', onChunk('stdout'));
    proc.stderr.on('data', onChunk('stderr'));
    proc.on('error', (e) => pushLine('[builder] ' + String(e && e.message ? e.message : e), 'stderr'));
    proc.on('close', (code, signal) => {
      if (child === proc) child = null;
      running = false;
      const isKeilCmd = /uv4(\.exe)?\b/i.test(cmd);
      // Keil UV4 把构建输出写入 -o 指定的日志文件（stdout 为空），结束后读取并回放
      if (isKeilCmd) {
        try {
          const m = cmd.match(/(?:^|\s)-o\s+(?:"([^"]+)"|(\S+))/i);
          if (m) {
            const logPath = path.resolve(project.dir, m[1] || m[2]);
            if (fs.existsSync(logPath)) {
              const buf = fs.readFileSync(logPath);
              let text = buf.toString('utf8');
              if (text.includes('\uFFFD')) {
                try { text = new TextDecoder('gbk').decode(buf); } catch (_e) { /* keep utf8 */ }
              }
              for (const line of text.split(/\r?\n/)) if (line.trim() !== '') onChunk('stdout')(line);
            }
          }
        } catch (_e) { /* 读取 Keil 日志失败不影响构建结果 */ }
      }
      if (keilSummary) { errors = keilSummary.errors; warnings = keilSummary.warnings; }
      const keilLog = log.join('\n');
      const keilFailed = isKeilCmd && /Target not created|Toolchain which is not installed|failed to execute/i.test(keilLog);
      const ok = isKeilCmd
        ? (keilSummary ? (keilSummary.errors === 0 && !keilFailed && code === 0 && !signal) : (code === 0 && !signal && !keilFailed))
        : (code === 0 && !signal);
      const r = {
        ok,
        exitCode: code,
        signal: signal || null,
        durationMs: Date.now() - startedAt,
        errors, warnings, errorLines,
        command: cmd, dir: project.dir, kind,
        tail: log.slice(-160),
      };
      lastResult = r;
      current = null;
      notifyDone(r);
      if (onStatus) { try { onStatus({ running: false, result: r }); } catch (_e) { /* ignore */ } }
    });
    return { started: true, command: cmd };
  }

  function stop() {
    if (!child) return { ok: false, error: '没有正在运行的构建' };
    const pid = child.pid;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      else child.kill('SIGTERM');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  function state() {
    return { running, lastResult, log: log.slice(-400), command: current ? current.command : '', kind: current ? current.kind : 'build' };
  }

  return { start, stop, state, waitDone, isRunning: () => running };
}

module.exports = { createBuilder };
