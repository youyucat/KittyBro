#!/usr/bin/env node
/* 集成用例：共享 bench / 远程 HIL。
 * 断言：token 鉴权、validate 作业 pass、test 缺 confirm 被拒、错误 token 401、报告可取回。 */
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.env.KB_ROOT || process.cwd();
const SANDBOX = process.env.KB_SANDBOX || process.cwd();
const { createBenchService } = require(path.join(ROOT, 'electron', 'lib', 'bench-server.cjs'));
const { createBenchTools } = require(path.join(ROOT, 'electron', 'lib', 'tools-bench.cjs'));

function fail(msg) { console.error(`FAIL: ${msg}`); process.exit(1); }

const PLAN = `version: 1
name: remote-smoke
target:
  serial:
    port: COM_TEST
    baud: 115200
setup:
  flash: false
  reset: false
teardown:
  reset: false
steps:
  - capture:
      stop:
        untilText: READY
        timeoutMs: 500
      expect:
        - kind: contains
          value: READY
`;

const port = 7500 + Math.floor(Math.random() * 300);
const token = 'eval-token';
const svc = createBenchService({ projectDir: SANDBOX, userDataDir: path.join(SANDBOX, '.ud'), token });
const srv = await svc.createHttp({ host: '127.0.0.1', port });
const tools = createBenchTools({ getProject: () => ({ dir: SANDBOX }) }).defs;
const call = (n, a) => tools.find((d) => d.name === n).handler(a);
const base = { endpoint: `http://127.0.0.1:${port}`, token };

try {
  const v = await call('bench_submit', { ...base, kind: 'validate', plan_yaml: PLAN });
  if (!v.ok || v.verdict !== 'pass') fail(`validate 作业未通过：${JSON.stringify(v).slice(0, 300)}`);
  const noConfirm = await call('bench_submit', { ...base, kind: 'test', plan_yaml: PLAN });
  if (noConfirm.ok) fail('远程 test 未强制 confirm=RUN_TESTS');
  const bad = await call('bench_submit', { endpoint: `http://127.0.0.1:${port}`, token: 'wrong', kind: 'validate', plan_yaml: PLAN });
  if (bad.ok || bad.http_status !== 401) fail('错误 token 未被拒绝');
  const list = await call('bench_status', base);
  if (!list.ok || !Array.isArray(list.jobs) || !list.jobs.length) fail('作业列表不可用');
  console.log(`bench-remote ok: jobs=${list.jobs.length} port=${port}`);
} finally {
  try { await svc.dispose(); } catch (_e) { /* ignore */ }
  srv.server.close();
}
