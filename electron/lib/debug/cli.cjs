/* 调试后端命令行公共执行器：统一超时、编码、工作目录与输出截断。
 * 只负责“把命令跑完并拿回 stdout/stderr”，不解析任何调试语义。 */
const { spawnSync } = require('child_process');

function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(Math.round(n), lo), hi);
}

/** 同步执行命令行工具；ok 表示进程成功退出（调用方仍需自行判断输出语义） */
function runCli(bin, args, opts) {
  const o = opts || {};
  const timeout = clampInt(o.timeout_ms, 500, 120000, 15000);
  const r = spawnSync(bin, Array.isArray(args) ? args : [], {
    cwd: o.cwd || undefined,
    input: o.input,
    timeout,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ...(o.env || {}) },
  });
  if (r.error) {
    const msg = String(r.error.message || r.error);
    return { ok: false, timeout: /ETIMEDOUT/i.test(msg), error: msg, stdout: '', stderr: '', code: null };
  }
  return {
    ok: r.status === 0,
    code: r.status,
    signal: r.signal || null,
    timeout: false,
    stdout: String(r.stdout || ''),
    stderr: String(r.stderr || ''),
    error: r.status === 0 ? '' : String(r.stderr || r.stdout || `退出码 ${r.status}`).slice(0, 600),
  };
}

/** 取文本里的前 N 个十六进制字节（用于 J-Link/probe-rs 输出解析） */
function hexBytesOf(text, limit) {
  const out = [];
  const re = /\b([0-9a-fA-F]{2})\b/g;
  let m;
  const src = String(text || '');
  while ((m = re.exec(src)) && out.length < (limit || 4096)) out.push(parseInt(m[1], 16));
  return out;
}

module.exports = { runCli, hexBytesOf, clampInt };
