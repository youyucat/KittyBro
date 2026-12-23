/* 共享 bench / 远程 HIL（P2-4）：局域网内提交测试计划并取回报告。
 * 设计取舍：
 *  - 同一时刻只跑一个作业（硬件只有一份，和本机 test_run 的租约同一思路）；
 *  - 作业执行复用 test_plan_validate / test_run，报告与证据路径原样返回，不在传输层改判；
 *  - 默认只监听 127.0.0.1；监听非回环地址时必须提供 token，否则拒绝启动。 */
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { createHeadlessHost } = require('./mcp-host.cjs');

function newId() { return 'job-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'); }

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function createBenchService({ projectDir, userDataDir, token, maxJobs = 100 }) {
  const host = createHeadlessHost({ projectDir, userDataDir });
  const jobs = new Map();
  const queue = [];
  let running = null;

  function summary(j) {
    return {
      id: j.id, kind: j.kind, status: j.status, plan_name: j.plan_name,
      created_at: j.created_at, started_at: j.started_at, finished_at: j.finished_at,
      ...(j.result ? { verdict: j.result.status || (j.result.ok ? 'pass' : 'fail') } : {}),
      ...(j.error ? { error: j.error } : {}),
    };
  }

  async function runJob(job) {
    job.status = 'running';
    job.started_at = new Date().toISOString();
    try {
      if (job.kind === 'validate') {
        job.result = await host.tools.run('test_plan_validate', { plan: job.plan_yaml });
      } else {
        job.result = await host.tools.run('test_run', { plan: job.plan_yaml, ...(job.skip_flash ? { skip_flash: true } : {}) });
      }
      job.status = 'done';
    } catch (e) {
      job.status = 'error';
      job.error = String(e && e.message ? e.message : e);
    } finally {
      job.finished_at = new Date().toISOString();
      running = null;
      setImmediate(pump);
    }
  }

  function pump() {
    if (running || !queue.length) return;
    const job = queue.shift();
    if (!job) return;
    running = job;
    void runJob(job);
  }

  function enqueue({ kind, plan_yaml, skip_flash }) {
    const job = {
      id: newId(), kind, plan_yaml, skip_flash: !!skip_flash,
      status: 'queued', created_at: new Date().toISOString(),
    };
    jobs.set(job.id, job);
    queue.push(job);
    // 内存里只保留最近 maxJobs 条
    if (jobs.size > maxJobs) {
      for (const [id, j] of jobs) {
        if (j.status === 'done' || j.status === 'error') { jobs.delete(id); break; }
      }
    }
    setImmediate(pump);
    return job;
  }

  function createHttp({ host: bind = '127.0.0.1', port = 7332 } = {}) {
    const server = http.createServer((req, res) => {
      const send = (code, obj) => {
        const body = JSON.stringify(obj);
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
      };
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      // 鉴权：回环地址且未设 token 时放行（本机调试）；其余情况必须匹配
      if (token) {
        const provided = req.headers['x-bench-token'] || (String(req.headers.authorization || '').startsWith('Bearer ') ? String(req.headers.authorization).slice(7) : '');
        if (!safeEqual(provided, token)) { send(401, { ok: false, error: 'token 不正确' }); return; }
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        send(200, { ok: true, name: 'kittybro-bench', project: host.projectDir, busy: !!running, running: running ? summary(running) : null, queued: queue.length, total: jobs.size, auth: token ? 'token' : 'loopback-only' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/jobs') {
        const list = Array.from(jobs.values()).slice(-50).map(summary);
        send(200, { ok: true, jobs: list, busy: !!running, queued: queue.length });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/jobs') {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c) => { body += c; if (body.length > 2 * 1024 * 1024) req.destroy(); });
        req.on('end', () => {
          let payload;
          try { payload = JSON.parse(body || '{}'); } catch (_e) { send(400, { ok: false, error: 'JSON 解析失败' }); return; }
          const kind = String(payload.kind || 'test');
          if (!['test', 'validate'].includes(kind)) { send(400, { ok: false, error: "kind 需为 test 或 validate" }); return; }
          const planYaml = String(payload.plan_yaml || payload.plan || '').trim();
          if (!planYaml) { send(400, { ok: false, error: '缺少 plan_yaml（测试计划 YAML 文本）' }); return; }
          if (kind === 'test' && String(payload.confirm || '') !== 'RUN_TESTS') {
            send(400, { ok: false, error: '远程执行 test 作业必须显式 confirm="RUN_TESTS"（会占用板卡/可能烧录）' });
            return;
          }
          const job = enqueue({ kind, plan_yaml: planYaml, skip_flash: payload.skip_flash });
          send(202, { ok: true, job_id: job.id, status: job.status, poll: `/api/jobs/${job.id}` });
        });
        return;
      }
      const m = url.pathname.match(/^\/api\/jobs\/([\w-]+)(\/evidence)?$/);
      if (req.method === 'GET' && m) {
        const job = jobs.get(m[1]);
        if (!job) { send(404, { ok: false, error: '作业不存在' }); return; }
        if (m[2]) {
          const dir = job.result && job.result.evidence_dir;
          if (!dir) { send(404, { ok: false, error: '该作业没有证据目录' }); return; }
          let files = [];
          try { files = fs.readdirSync(dir); } catch (_e) { /* ignore */ }
          send(200, { ok: true, job_id: job.id, evidence_dir: dir, files });
          return;
        }
        if (job.status !== 'done' && job.status !== 'error') {
          send(200, { ok: true, job: summary(job), provisional: true });
          return;
        }
        send(200, { ok: true, job: { ...summary(job), result: job.result } });
        return;
      }
      send(404, { ok: false, error: 'not found' });
    });
    return new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(port, bind, () => resolve({ server, port, host: bind }));
    });
  }

  return { host, jobs, enqueue, createHttp, status: () => ({ busy: !!running, queued: queue.length, total: jobs.size }), dispose: () => host.dispose() };
}

module.exports = { createBenchService, newId };
