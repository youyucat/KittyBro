/* 远程 bench 客户端（P2-4）：bench_submit / bench_status。
 * 只提交测试计划（validate/test）并取回报告；不远程执行任意命令。
 * 远程 test 作业必须显式 confirm="RUN_TESTS"，与本机 test_run 的安全口径一致。 */
const fs = require('fs');
const path = require('path');

function createBenchTools(deps) {
  const { getProject } = deps;
  const fetchImpl = typeof deps.fetchImpl === 'function' ? deps.fetchImpl : (typeof fetch === 'function' ? fetch : null);

  function requireProject() {
    const p = getProject ? getProject() : null;
    if (!p || !p.dir) throw new Error('尚未打开工程');
    return p;
  }
  function endpointOf(a) {
    const raw = String((a && a.endpoint) || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(raw)) throw new Error('endpoint 需为 http(s)://host:port，如 http://192.168.1.20:7332');
    return raw;
  }
  function headers(a) {
    const h = { 'Content-Type': 'application/json' };
    if (a && a.token) h['X-Bench-Token'] = String(a.token);
    return h;
  }
  async function req(a, method, urlPath, body) {
    if (!fetchImpl) throw new Error('当前运行环境没有 fetch');
    const res = await fetchImpl(endpointOf(a) + urlPath, { method, headers: headers(a), ...(body ? { body: JSON.stringify(body) } : {}) });
    let json = null;
    try { json = await res.json(); } catch (_e) { /* ignore */ }
    return { status: res.status, ok: res.ok, json: json || {} };
  }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function planYamlFrom(a, projectDir) {
    if (a && a.plan_yaml) return String(a.plan_yaml);
    if (a && a.plan) return String(a.plan);
    if (a && a.plan_file) {
      const abs = path.resolve(projectDir, String(a.plan_file));
      if (!abs.startsWith(path.resolve(projectDir))) throw new Error(`计划文件超出工程目录：${a.plan_file}`);
      if (!fs.existsSync(abs)) throw new Error(`计划文件不存在：${a.plan_file}`);
      return fs.readFileSync(abs, 'utf8');
    }
    return '';
  }

  const defs = [
    {
      name: 'bench_submit',
      description: '向局域网/本机的 KittyBro bench 提交测试计划并（默认）等待报告：kind=validate 只校验计划；kind=test 会占用对端板卡执行（必须 confirm="RUN_TESTS"，可能烧录）。计划用 plan_yaml 或工程内 plan_file 传；返回 pass/fail/blocked 与证据目录（在 bench 主机上）。',
      inputSchema: {
        type: 'object',
        properties: {
          endpoint: { type: 'string', description: 'bench 地址，如 http://192.168.1.20:7332' },
          token: { type: 'string', description: 'bench 启动时打印的 token' },
          kind: { type: 'string', enum: ['validate', 'test'], description: '默认 test' },
          plan_yaml: { type: 'string', description: '测试计划 YAML 文本' },
          plan_file: { type: 'string', description: '工程内计划文件相对路径（读取后上传）' },
          skip_flash: { type: 'boolean', description: '对端跳过烧录（板子里已是本次固件）' },
          confirm: { type: 'string', description: 'kind=test 时必须为 RUN_TESTS' },
          wait: { type: 'boolean', description: '是否等待作业完成，默认 true' },
          timeout_ms: { type: 'number', description: '等待超时，默认 180000，上限 900000' },
        },
        required: ['endpoint'],
      },
      handler: async (a) => {
        const p = requireProject();
        const kind = String((a && a.kind) || 'test');
        if (!['validate', 'test'].includes(kind)) return { ok: false, error: 'kind 需为 validate 或 test' };
        if (kind === 'test' && String((a && a.confirm) || '') !== 'RUN_TESTS') {
          return { ok: false, error: '远程执行 test 作业必须显式 confirm="RUN_TESTS"', hint: '只想检查计划结构请用 kind=validate。' };
        }
        const planYaml = planYamlFrom(a || {}, p.dir).trim();
        if (!planYaml) return { ok: false, error: '需要 plan_yaml 或 plan_file' };
        const sub = await req(a, 'POST', '/api/jobs', { kind, plan_yaml: planYaml, skip_flash: !!(a && a.skip_flash), confirm: (a && a.confirm) || '' });
        if (!sub.ok) return { ok: false, status: 'blocked', http_status: sub.status, error: sub.json.error || `bench 拒绝提交（HTTP ${sub.status}）` };
        const jobId = sub.json.job_id;
        const wait = a && a.wait === false ? false : true;
        if (!wait) return { ok: true, job_id: jobId, status: sub.json.status, endpoint: endpointOf(a), next: 'bench_status 查询进度' };
        const timeout = Math.min(Math.max(Number(a && a.timeout_ms) || 180000, 5000), 900000);
        const deadline = Date.now() + timeout;
        let last = null;
        while (Date.now() < deadline) {
          await sleep(1000);
          const st = await req(a, 'GET', `/api/jobs/${jobId}`);
          if (!st.ok) return { ok: false, job_id: jobId, http_status: st.status, error: st.json.error || '查询作业失败' };
          last = st.json.job;
          if (last && (last.status === 'done' || last.status === 'error')) break;
        }
        if (!last || (last.status !== 'done' && last.status !== 'error')) {
          return { ok: false, job_id: jobId, status: 'timeout', error: `等待作业超时（${timeout}ms），作业可能仍在运行`, next: '用 bench_status 再查' };
        }
        const result = last.result || {};
        return {
          ok: last.status === 'done',
          job_id: jobId, status: last.status, verdict: result.status || (result.ok ? 'pass' : 'fail'),
          plan_name: last.plan_name, started_at: last.started_at, finished_at: last.finished_at,
          result,
          evidence: result.evidence_dir ? { dir: result.evidence_dir, note: '证据在 bench 主机上，可用 /api/jobs/<id>/evidence 列目录' } : undefined,
          ...(last.error ? { error: last.error } : {}),
          endpoint: endpointOf(a),
        };
      },
    },
    {
      name: 'bench_status',
      description: '查询远程 bench 作业状态/报告（不重新执行）。job_id 为空时列出最近作业与队列。',
      inputSchema: {
        type: 'object',
        properties: {
          endpoint: { type: 'string', description: 'bench 地址' },
          token: { type: 'string', description: 'bench token' },
          job_id: { type: 'string', description: '作业 id；不传则列最近作业' },
        },
        required: ['endpoint'],
      },
      handler: async (a) => {
        const id = String((a && a.job_id) || '').trim();
        if (!id) {
          const r = await req(a, 'GET', '/api/jobs');
          return { ...r.json, ok: r.ok, endpoint: endpointOf(a) };
        }
        const r = await req(a, 'GET', `/api/jobs/${encodeURIComponent(id)}`);
        return { ...r.json, ok: r.ok, http_status: r.status, endpoint: endpointOf(a) };
      },
    },
  ];
  return { defs };
}

module.exports = { createBenchTools };
