/* defmt 解码桥（P1-1）：把 RTT 原始字节交给外部 defmt-print（读取 ELF 里的 .defmt 段）解码成日志行。
 * 原则：不静默降级。找不到 defmt-print 时直接报不可用并给出安装命令，
 * 绝不把未解码的原始字节当成“日志内容”返回给模型。 */
const elfLib = require('../elf.cjs');
const { spawn } = require('child_process');

function findDefmtPrint() {
  return elfLib.which('defmt-print') || '';
}

function createDefmtBridge({ onLine, onStatus } = {}) {
  let proc = null;
  let running = false;
  let lastError = '';
  let elf = '';
  let tool = '';
  let lines = 0;
  let exits = 0;

  function state() {
    return { running, tool, elf, lines, error: lastError };
  }

  function emit(st) { if (typeof onStatus === 'function') { try { onStatus(state()); } catch (_e) { /* ignore */ } } }

  async function start(opts) {
    const o = opts || {};
    if (running) return { ok: true, ...state(), note: 'defmt 解码已在运行' };
    tool = String(o.tool || findDefmtPrint());
    if (!tool) {
      lastError = '未找到 defmt-print';
      emit();
      return {
        ok: false,
        error: lastError,
        hint: '安装 defmt-print（cargo install defmt-print，或随 probe-rs-tools 提供的 defmt-print），或把 RTT 格式改为 raw 先看原始输出。',
        available: false,
      };
    }
    elf = String(o.elf || '');
    if (!elf || !require('fs').existsSync(elf)) {
      lastError = 'defmt 解码需要带 .defmt 段的 ELF';
      emit();
      return { ok: false, error: lastError, hint: '先确认已构建 ELF，并传 elf（通常与产物同一路径）。' };
    }
    const args = ['-e', elf, ...(Array.isArray(o.args) ? o.args.map(String) : [])];
    try {
      proc = spawn(tool, args, { windowsHide: true });
    } catch (e) {
      lastError = '启动 defmt-print 失败：' + String(e && e.message ? e.message : e);
      emit();
      return { ok: false, error: lastError };
    }
    running = true;
    lines = 0;
    exits = 0;
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const text = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!text) continue;
        lines++;
        if (typeof onLine === 'function') {
          try { onLine({ ts: Date.now(), dir: 'rx', channel: 0, text, format: 'defmt' }); } catch (_e) { /* ignore */ }
        }
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => { lastError = String(chunk || '').trim().slice(0, 400) || lastError; });
    proc.on('error', (e) => {
      running = false;
      lastError = 'defmt-print 运行出错：' + String(e && e.message ? e.message : e);
      emit();
    });
    proc.on('exit', (code) => {
      exits++;
      running = false;
      if (code !== 0 && !lastError) lastError = `defmt-print 退出码 ${code}`;
      emit();
    });
    emit();
    return { ok: true, ...state(), note: 'defmt 解码已启动：rtt_read 返回的是解码后的日志行。' };
  }

  /** 把 RTT 原始字节送入 defmt-print stdin；未运行时返回错误而不是丢弃 */
  function push(bytes) {
    if (!running || !proc || !proc.stdin.writable) return { ok: false, error: 'defmt 解码未运行' };
    try {
      proc.stdin.write(Buffer.from(bytes));
      return { ok: true };
    } catch (e) {
      lastError = String(e && e.message ? e.message : e);
      return { ok: false, error: lastError };
    }
  }

  function stop() {
    running = false;
    const p = proc;
    proc = null;
    if (p) {
      try { p.stdin.end(); } catch (_e) { /* ignore */ }
      try { p.kill(); } catch (_e) { /* ignore */ }
    }
    emit();
    return { ok: true, ...state() };
  }

  return { start, push, stop, state, available: () => !!findDefmtPrint() };
}

module.exports = { createDefmtBridge, findDefmtPrint };
