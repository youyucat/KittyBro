/* 仪器后端探测与采集命令执行（P2-1）：只做“发现工具 + 跑采集命令 + 落文件”，
 * 协议解码在 decode.cjs，功耗积分也在那里。没有安装任何仪器 CLI 时，
 * 仍然支持导入 Saleae/DSLogic 导出的 CSV（file 参数），不会假装采集成功。 */
const fs = require('fs');
const path = require('path');
const elfLib = require('../elf.cjs');
const { runCli } = require('../debug/cli.cjs');

const BACKENDS = [
  {
    name: 'sigrok-cli',
    kind: 'logic',
    bins: ['sigrok-cli'],
    hint: '支持大量廉价逻辑分析仪（fx2lafw/DSLogic 等）。示例：sigrok-cli -d fx2lafw --channels D0,D1 --samples 1M -O csv > {out}',
    template: 'sigrok-cli -d fx2lafw --channels {channels} --samples {samples} -O csv > {out}',
  },
  {
    name: 'dsview-cli',
    kind: 'logic',
    bins: ['dsview-cli', 'DSView'],
    hint: 'DSLogic 官方 DSView 无稳定 CLI；优先在 DSView 里导出 CSV，再用 file 导入。',
    template: '',
  },
  {
    name: 'saleae',
    kind: 'logic',
    bins: ['Logic', 'saleae-cli'],
    hint: 'Saleae Logic 2 的采集需 automation API；最稳妥是导出 CSV 后用 file 导入。',
    template: '',
  },
  {
    name: 'joulescope',
    kind: 'power',
    bins: ['joulescope', 'joulescope-bin'],
    hint: 'Joulescope CLI 可导出 CSV；示例：joulescope export --duration 10 --out {out}（以本机版本参数为准）',
    template: '',
  },
  {
    name: 'nrfutil-ppk2',
    kind: 'power',
    bins: ['nrfutil'],
    hint: 'Nordic PPK2 通过 nrfutil device 命令采集；也可用 PPK2 官方软件导出 CSV 再导入。',
    template: '',
  },
  {
    name: 'otii',
    kind: 'power',
    bins: ['otii'],
    hint: 'Otii 提供 CLI/自动化接口；不同版本参数不同，建议导出 CSV 后导入。',
    template: '',
  },
];

function detect() {
  return BACKENDS.map((b) => {
    let hit = '';
    for (const bin of b.bins) { const w = elfLib.which(bin); if (w) { hit = w; break; } }
    return { name: b.name, kind: b.kind, available: !!hit, path: hit, hint: b.hint, template: b.template };
  });
}

/** 把模板里的占位符替换成实际参数；返回 null 表示模板缺少占位符 */
function renderCommand(template, vars) {
  const tpl = String(template || '');
  if (!tpl.includes('{out}')) return null;
  let cmd = tpl;
  for (const [k, v] of Object.entries(vars || {})) cmd = cmd.split(`{${k}}`).join(String(v));
  return cmd.replace(/\{[a-z_]+\}/gi, '');
}

/**
 * 执行采集命令：必须显式给 command（或工具模板 + 参数），输出写到 outFile。
 * 返回 {ok, command, code, stdout_tail, file, error}
 */
function runCapture({ command, template, vars, outFile, cwd, timeout_ms }) {
  let cmd = String(command || '').trim();
  if (!cmd && template) cmd = renderCommand(template, { ...(vars || {}), out: outFile });
  if (!cmd) return { ok: false, error: '没有可执行的采集命令', hint: '传 command（含输出路径）或改用 file 导入 CSV。' };
  if (outFile) {
    cmd = cmd.replace(/\{out\}/g, outFile);
    try { fs.mkdirSync(path.dirname(outFile), { recursive: true }); } catch (_e) { /* ignore */ }
  }
  // 用系统 shell 执行（采集命令通常带重定向/管道），超时由 runCli 控制
  const shellBin = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh';
  const shellArgs = process.platform === 'win32' ? ['-NoProfile', '-Command', cmd] : ['-c', cmd];
  const r = runCli(shellBin, shellArgs, { cwd, timeout_ms: timeout_ms || 60000 });
  const exists = outFile ? fs.existsSync(outFile) : false;
  return {
    ok: r.ok && (!outFile || exists),
    command: cmd,
    code: r.code,
    stdout_tail: String(r.stdout || '').split(/\r?\n/).filter(Boolean).slice(-8),
    stderr_tail: String(r.stderr || '').split(/\r?\n/).filter(Boolean).slice(-6),
    file: exists ? outFile : '',
    error: r.ok ? (outFile && !exists ? '采集命令执行完成但没有生成输出文件' : '') : (r.error || '采集命令失败'),
  };
}

module.exports = { detect, runCapture, renderCommand, BACKENDS };
