#!/usr/bin/env node
/* 评估与回归 runner（P1-2）：无头执行 evals/tasks 下的任务，输出 pass@1 / blocked / 误报 / token 报告。
 * 用法：
 *   node evals/runner.mjs                 # 跑全部任务
 *   node evals/runner.mjs --tasks build-first-cause-undefined,plan-validate-ok
 *   node evals/runner.mjs --json          # 只打印 JSON
 *   node evals/runner.mjs --verbose
 * 任务结构：evals/tasks/<id>/{meta.json, task.md}；fixture 放 evals/fixtures/<name>。
 * 无真机时，hardware=true 的任务应返回 blocked（计入 blocked_rate，不算失败）。 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHarness, copyDir } from './lib/harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TASKS_DIR = path.join(HERE, 'tasks');
const FIXTURES_DIR = path.join(HERE, 'fixtures');
const REPORT_DIR = path.join(HERE, 'report');

function parseArgs(argv) {
  const out = { tasks: [], json: false, verbose: false, write: true, keep: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--no-write') out.write = false;
    else if (a === '--keep') out.keep = true;
    else if (a === '--tasks') out.tasks = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function listTasks(filter) {
  if (!fs.existsSync(TASKS_DIR)) return [];
  const ids = fs.readdirSync(TASKS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  return filter.length ? ids.filter((id) => filter.includes(id)) : ids;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_e) { return null; }
}

function getPath(obj, expr) {
  const parts = String(expr || '').split('.').filter((s) => s !== '');
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(p)) cur = cur[Number(p)];
    else cur = cur[p];
  }
  return cur;
}

function evalCheck(check, results) {
  const idx = check.on === undefined ? results.length - 1 : Number(check.on);
  const target = idx < 0 ? results[results.length + idx] : results[idx];
  const actual = check.path ? getPath(target, check.path) : target;
  let pass = false;
  switch (String(check.op || 'equals')) {
    case 'equals': pass = actual === check.value; break;
    case 'not_equals': pass = actual !== check.value; break;
    case 'contains': pass = Array.isArray(actual) ? actual.includes(check.value) : String(actual == null ? '' : typeof actual === 'object' ? JSON.stringify(actual) : actual).includes(String(check.value)); break;
    case 'not_contains': pass = !String(actual == null ? '' : JSON.stringify(actual)).includes(String(check.value)); break;
    case 'exists': pass = actual !== undefined && actual !== null; break;
    case 'truthy': pass = !!actual; break;
    case 'falsy': pass = !actual; break;
    case 'gte': pass = Number(actual) >= Number(check.value); break;
    case 'lte': pass = Number(actual) <= Number(check.value); break;
    case 'matches': try { pass = new RegExp(String(check.value)).test(String(actual)); } catch (_e) { pass = false; } break;
    default: pass = false;
  }
  return { ...check, pass, actual: typeof actual === 'object' ? JSON.stringify(actual).slice(0, 200) : actual };
}

function estimateTokens(v) {
  try { return Math.ceil(JSON.stringify(v == null ? '' : v).length / 4); } catch (_e) { return 0; }
}

async function runTask(id, ctx) {
  const dir = path.join(TASKS_DIR, id);
  const meta = readJson(path.join(dir, 'meta.json'));
  if (!meta) return { id, status: 'fail', error: 'meta.json 缺失或不是合法 JSON', checks: [] };
  const started = Date.now();
  const sandbox = path.join(ROOT, '.kittybro', 'evals', ctx.runId, id);
  try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  fs.mkdirSync(sandbox, { recursive: true });
  if (meta.fixture) {
    const fx = path.join(FIXTURES_DIR, String(meta.fixture));
    if (fs.existsSync(fx)) copyDir(fx, sandbox);
    else return { id, status: 'fail', error: `fixture 不存在：${meta.fixture}`, checks: [] };
  } else fs.writeFileSync(path.join(sandbox, 'README.txt'), 'empty eval sandbox\n');

  // 外部集成任务：跑一个进程（MCP server / bench 服务 demo），用退出码与输出断言
  if (meta.external && Array.isArray(meta.external.command) && meta.external.command.length) {
    const startedAt = Date.now();
    const cmd = meta.external.command.map(String).map((s) => s.replace(/\{root\}/g, ROOT).replace(/\{sandbox\}/g, sandbox));
    const r = spawnSync(cmd[0], cmd.slice(1), {
      cwd: sandbox,
      encoding: 'utf8',
      timeout: Number(meta.external.timeout_ms) || 120000,
      env: { ...process.env, KB_ROOT: ROOT, KB_SANDBOX: sandbox },
    });
    const out = {
      ok: r.status === 0,
      exit_code: r.status,
      stdout: String(r.stdout || '').slice(-4000),
      stderr: String(r.stderr || '').slice(-3000),
      error: r.error ? String(r.error.message || r.error) : '',
    };
    const checks = (Array.isArray(meta.checks) ? meta.checks : []).map((c) => evalCheck(c, [out]));
    let status;
    if (meta.expect === 'blocked') status = 'blocked';
    else status = checks.length ? (checks.every((c) => c.pass) ? 'pass' : 'fail') : (out.ok ? 'pass' : 'fail');
    if (!ctx.keep) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (_e) { /* ignore */ } }
    return {
      id, title: meta.title || id, level: meta.level || '', hardware: false, status, expect: meta.expect || 'pass',
      checks, steps: [{ tool: `external:${path.basename(cmd[1] || cmd[0])}`, status: out.ok ? 'ok' : 'error' }],
      tool_calls: 1, tokens: estimateTokens(out), false_success: 0, duration_ms: Date.now() - startedAt,
      ...(out.error ? { error: out.error } : {}),
    };
  }

  let cannedBuild = null;
  if (meta.builder) {    const logFile = meta.builder.log ? path.join(dir, String(meta.builder.log)) : '';
    const log = logFile && fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
    cannedBuild = { ...meta.builder, log, dir: sandbox };
  }
  let serialCfg = meta.serial || {};
  if (meta.serial_file) {
    const sf = path.join(dir, String(meta.serial_file));
    const parsed = readJson(sf);
    if (!parsed) return { id, status: 'fail', error: `serial_file 不存在或非法：${meta.serial_file}`, checks: [] };
    serialCfg = parsed;
  }
  const harness = createHarness({ projectDir: sandbox, serial: serialCfg, cannedBuild, userDataDir: path.join(ROOT, '.kittybro', 'evals', 'userdata') });
  const results = [];
  const steps = Array.isArray(meta.script) ? meta.script : [];
  let fatal = '';
  for (const step of steps) {
    let r;
    try {
      r = await harness.tools.run(step.tool, step.args || {});
    } catch (e) {
      r = { ok: false, error: String(e && e.message ? e.message : e), __thrown: true };
    }
    results.push(r);
    if (ctx.verbose) process.stdout.write(`  [${id}] ${step.tool} -> ${String(r && (r.status || (r.ok === false ? 'error' : 'ok')))}\n`);
    if (meta.stop_on_blocked && r && (r.status === 'blocked' || r.blocked === true)) break;
  }
  try { harness.dispose(); } catch (_e) { /* ignore */ }

  const checks = (Array.isArray(meta.checks) ? meta.checks : []).map((c) => evalCheck(c, results));
  let status;
  if (meta.expect === 'blocked') {
    const last = results[results.length - 1] || {};
    status = last.status === 'blocked' || last.blocked === true ? 'blocked' : 'fail';
  } else if (checks.length) {
    status = checks.every((c) => c.pass) ? 'pass' : 'fail';
  } else {
    const last = results[results.length - 1] || {};
    status = last.ok === false ? 'fail' : 'pass';
  }
  // 真机任务在无硬件环境下：结果应全部 blocked/失败于硬件前置，这里按 blocked 统计而不是失败
  if (meta.hardware && status === 'fail') {
    const allBlocked = results.length > 0 && results.every((r) => r && (
      r.ok === false || r.status === 'blocked' || r.blocked === true
      || !!r.backend_error || !!r.fault_registers_error || !!r.registers_error
    ));
    if (allBlocked || results.length === 0) status = 'blocked';
  }
  // 假成功：工具自报 ok/pass，但任务检查不通过
  const falseSuccess = (status === 'fail' && results.some((r) => r && (r.ok === true || r.status === 'pass'))) ? 1 : 0;
  const tokens = results.reduce((s, r) => s + estimateTokens(r), 0);
  if (!ctx.keep) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (_e) { /* ignore */ } }
  return {
    id,
    title: meta.title || id,
    level: meta.level || '',
    hardware: !!meta.hardware,
    status,
    expect: meta.expect || 'pass',
    checks,
    steps: steps.map((s, i) => ({ tool: s.tool, status: (results[i] && (results[i].status || (results[i].ok === false ? 'error' : 'ok'))) || 'unknown' })),
    tool_calls: steps.length,
    tokens,
    false_success: falseSuccess,
    duration_ms: Date.now() - started,
    ...(fatal ? { error: fatal } : {}),
  };
}

function summarize(rows) {
  const pass = rows.filter((r) => r.status === 'pass').length;
  const fail = rows.filter((r) => r.status === 'fail').length;
  const blocked = rows.filter((r) => r.status === 'blocked').length;
  const total = rows.length;
  const tokens = rows.reduce((s, r) => s + (r.tokens || 0), 0);
  const calls = rows.reduce((s, r) => s + (r.tool_calls || 0), 0);
  return {
    total, pass, fail, blocked,
    pass_at_1: pass + fail ? Math.round((pass / (pass + fail)) * 1000) / 1000 : null,
    blocked_rate: total ? Math.round((blocked / total) * 1000) / 1000 : 0,
    false_success_rate: total ? Math.round((rows.reduce((s, r) => s + (r.false_success || 0), 0) / total) * 1000) / 1000 : 0,
    tokens_total: tokens,
    tokens_per_task: total ? Math.round(tokens / total) : 0,
    tool_calls_per_task: total ? Math.round((calls / total) * 100) / 100 : 0,
  };
}

function toMarkdown(report) {
  const m = report.metrics;
  const lines = [
    `# 评测报告 ${report.run_id}`,
    '',
    `- 任务数：${m.total}（pass ${m.pass} / fail ${m.fail} / blocked ${m.blocked}）`,
    `- pass@1：${m.pass_at_1 === null ? '—' : m.pass_at_1}`,
    `- blocked_rate：${m.blocked_rate}（无真机任务计入此项，不算失败）`,
    `- false_success_rate：${m.false_success_rate}（信任底线，目标 0）`,
    `- token/task：${m.tokens_per_task}（按工具输出字符/4 估算）· tool_calls/task：${m.tool_calls_per_task}`,
    '',
    '| 任务 | 级别 | 真机 | 结果 | 检查 | 说明 |',
    '|---|---|---|---|---|---|',
  ];
  for (const r of report.tasks) {
    const failed = (r.checks || []).filter((c) => !c.pass).map((c) => `${c.path || '(result)'} ${c.op || 'equals'} ${JSON.stringify(c.value)} → ${JSON.stringify(c.actual)}`).join('；');
    lines.push(`| ${r.id} | ${r.level || ''} | ${r.hardware ? '是' : '否'} | ${r.status} | ${failed || '全部通过'} | ${r.error || ''} |`);
  }
  lines.push('', '> 说明：构建通过 ≠ 真机通过；无硬件时 hardware 任务返回 blocked 是预期行为。');
  return lines.join('\n') + '\n';
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write('用法: node evals/runner.mjs [--tasks a,b] [--json] [--verbose] [--no-write] [--keep]\n');
    return;
  }
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const ctx = { runId, verbose: args.verbose, keep: args.keep };
  const ids = listTasks(args.tasks);
  if (!ids.length) {
    process.stderr.write('没有找到任务：请检查 evals/tasks/<id>/meta.json\n');
    process.exitCode = 1;
    return;
  }
  const rows = [];
  for (const id of ids) {
    if (!args.json && !args.verbose) process.stdout.write(`- ${id} ... `);
    const r = await runTask(id, ctx);
    rows.push(r);
    if (!args.json && !args.verbose) process.stdout.write(`${r.status}\n`);
  }
  const metrics = summarize(rows);
  const report = { run_id: runId, generated_at: new Date().toISOString(), metrics, tasks: rows };
  if (args.write) {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
    fs.writeFileSync(path.join(REPORT_DIR, 'latest.json'), JSON.stringify(report, null, 2), 'utf8');
    fs.writeFileSync(path.join(REPORT_DIR, 'latest.md'), toMarkdown(report), 'utf8');
  }
  if (args.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  else {
    process.stdout.write(`\npass@1=${metrics.pass_at_1} blocked=${metrics.blocked_rate} false_success=${metrics.false_success_rate} tokens/task=${metrics.tokens_per_task}\n`);
    if (args.write) process.stdout.write(`报告：evals/report/latest.md\n`);
  }
  // 假成功必须为 0；出现即视为回归失败
  if (metrics.false_success_rate > 0) process.exitCode = 2;
  else if (metrics.fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  process.stderr.write(String(e && e.stack ? e.stack : e) + '\n');
  process.exitCode = 1;
});
