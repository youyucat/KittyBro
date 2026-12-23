/* 验证/判定工具（P0-2）：test_plan_validate / test_run / test_report + serial_capture / serial_timeline。 */
const fs = require('fs');
const path = require('path');
const { parseYaml } = require('./testplan/yaml.cjs');
const { validatePlan } = require('./testplan/schema.cjs');
const { capture, timeline } = require('./testplan/capture.cjs');
const { createTestRunner } = require('./testplan/runner.cjs');
const { verifyManifest } = require('./testplan/evidence.cjs');

function resolveInside(baseDir, relPath) {
  const abs = path.resolve(baseDir, String(relPath || ''));
  const base = path.resolve(baseDir);
  const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  if (abs !== base && !norm(abs).startsWith(norm(base) + path.sep)) throw new Error(`路径超出工程目录：${relPath}`);
  return abs;
}

function createTestTools(deps) {
  const { getProject, projectStore, serial, probe, runTool } = deps;
  const runner = createTestRunner({ getProject, projectStore, serial, probe, runTool });

  function requireProject() {
    const p = getProject();
    if (!p || !p.dir) throw new Error('尚未打开工程');
    return p;
  }

  function loadPlan(a) {
    const p = requireProject();
    let text = '';
    let file = '';
    if (a && a.plan !== undefined) {
      if (typeof a.plan === 'string') text = a.plan;
      else if (a.plan && typeof a.plan === 'object') return { plan: a.plan, file: '' };
      else throw new Error('plan 必须是 YAML 字符串或对象');
    } else {
      const rel = String((a && (a.path || a.name)) || '').trim();
      if (!rel) throw new Error('需要 name（.kittybro/tests/<name>.test.yaml）或 path（工程内 YAML 路径）或 plan（内联 YAML）');
      const candidates = [];
      if (a && a.path) candidates.push(resolveInside(p.dir, rel));
      else {
        const base = String(a.name || '').replace(/\.test\.ya?ml$/i, '');
        candidates.push(path.join(p.dir, '.kittybro', 'tests', `${base}.test.yaml`));
        candidates.push(path.join(p.dir, '.kittybro', 'tests', `${base}.test.yml`));
        candidates.push(path.join(p.dir, '.kittybro', 'tests', rel));
      }
      file = candidates.find((f) => fs.existsSync(f)) || '';
      if (!file) throw new Error(`找不到测试计划：${candidates.map((f) => path.relative(p.dir, f)).join(' / ')}（可用 test_plan_validate 前先 write_file 创建）`);
      try {
        const st = fs.statSync(file);
        if (st.size > 256 * 1024) throw new Error('计划文件超过 256KB');
        text = fs.readFileSync(file, 'utf8');
      } catch (e) { throw new Error(`读取计划失败：${String(e && e.message ? e.message : e)}`); }
    }
    let parsed;
    try { parsed = parseYaml(text); } catch (e) { throw new Error(`YAML 解析失败：${String(e && e.message ? e.message : e)}`); }
    if (file) parsed.__path = path.relative(p.dir, file).replace(/\\/g, '/');
    return { plan: parsed, file };
  }

  function summaryOf(plan) {
    return {
      name: plan.name,
      target: plan.target || {},
      steps: (plan.steps || []).map((s, i) => ({ index: i, action: s.capture ? 'capture' : s.registers ? 'registers' : s.memory ? 'memory' : 'delay_ms' })),
    };
  }

  const defs = [
    {
      name: 'test_plan_validate',
      description: '只校验测试计划（不碰硬件）：结构/断言/停止条件/串口与探针前置是否自洽。计划放在 <工程>/.kittybro/tests/<name>.test.yaml，或直接传 path / 内联 plan。执行前先跑它，避免把“计划写错”误当成“代码失败”。',
      group: 'verify',
      readonly: true,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '计划名（对应 .kittybro/tests/<name>.test.yaml）' },
          path: { type: 'string', description: '工程内计划文件相对路径（优先于 name）' },
          plan: { type: 'string', description: '内联 YAML（调试用）' },
        },
      },
      handler: async (a) => {
        const p = requireProject();
        const loaded = loadPlan(a || {});
        const v = validatePlan(loaded.plan);
        return {
          ok: v.ok,
          errors: v.errors,
          warnings: v.warnings,
          needs: v.needs,
          plan: v.plan ? summaryOf(v.plan) : null,
          record: '目标是“0 误拒”：只有结构错误/无法判定才 ok=false；建议类问题放 warnings。',
        };
      },
    },
    {
      name: 'test_run',
      description: '执行硬件测试计划（高风险，会烧录/复位/串口激励）：校验 → 烧录（setup.flash）→ 复位 → capture/registers/memory 断言 → 证据包。返回三态 pass / fail / blocked；fail 必带原始帧与上一条通过步骤，blocked 表示缺硬件/产物/串口而不是代码错误。默认执行完复位；只有计划要求才关闭串口。',
      group: 'verify',
      risk: 'high',
      readonly: false,
      cost: 'large',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '计划名（对应 .kittybro/tests/<name>.test.yaml）' },
          path: { type: 'string', description: '工程内计划文件相对路径' },
          plan: { type: 'string', description: '内联 YAML（调试用）' },
          skip_flash: { type: 'boolean', description: 'true 时跳过烧录（板子里已是本次固件）' },
        },
      },
      handler: async (a) => {
        const loaded = loadPlan(a || {});
        const v = validatePlan(loaded.plan);
        if (!v.ok) {
          return {
            ok: false, status: 'blocked', exit_code: 2, stage: 'validate',
            error: '测试计划未通过校验，未触达硬件', errors: v.errors, warnings: v.warnings,
            hint: '先按 errors 修正计划（test_plan_validate 可反复调用）。',
          };
        }
        const plan = a && a.skip_flash ? { ...v.plan, setup: { ...(v.plan.setup || {}), flash: false } } : v.plan;
        const r = await runner.run(plan);
        return { ...r, plan: summaryOf(plan), ...(loaded.file ? { plan_path: loaded.file } : {}) };
      },
    },
    {
      name: 'test_report',
      description: '返回最近一次测试计划的结构化结果与证据路径（run.json / serial.log / registers.json / artifact.json + manifest.sha256 校验）。不需要重新上板。',
      group: 'verify',
      readonly: true,
      inputSchema: { type: 'object', properties: {} },
      handler: async () => {
        const r = runner.latestReport();
        if (!r.ok) return r;
        const mf = verifyManifest(r.evidence_dir);
        return { ...r, evidence_files: fs.existsSync(r.evidence_dir) ? fs.readdirSync(r.evidence_dir) : [], manifest: mf };
      },
    },
    {
      name: 'serial_capture',
      description: '串口条件捕获（一次调用完成“发送→等待截止→取回带 tMs 的帧”）：stop 支持 untilText / untilRegex / bytes / silenceMs + timeoutMs；expect 支持 contains / not_contains / regex / exact_hex / equals / in_range。用于问答式协议、启动 banner、二进制帧，避免多轮轮询错过毫秒窗口。串口未打开时自动按参数/工程配置打开。',
      group: 'serial',
      risk: (a) => (a && a.send ? 'high' : 'low'),
      readonly: false,
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          port: { type: 'string', description: '可选：串口（默认工程配置；未打开时用）' },
          baud: { type: 'number', description: '可选：波特率，默认 115200' },
          send: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '发送文本（不含换行，按 eol 追加）' },
              hex: { type: 'string', description: '发送十六进制字节串（优先级高于 text）' },
              eol: { type: 'string', enum: ['lf', 'crlf', 'cr', 'none'], description: '文本行尾，默认 lf' },
            },
            description: '可选：发送激励',
          },
          stop: {
            type: 'object',
            properties: {
              untilText: { type: 'string' },
              untilRegex: { type: 'string' },
              bytes: { type: 'number' },
              silenceMs: { type: 'number' },
              timeoutMs: { type: 'number', description: '默认 1500，最大 60000' },
            },
          },
          expect: { type: 'array', description: '断言数组 [{kind, value|min|max}]' },
          include_recent: { type: 'boolean', description: 'true 时把打开前缓冲里的行也算进捕获窗口' },
        },
        required: ['stop'],
      },
      handler: async (a) => {
        const p = getProject();
        return await capture({
          serial, project: p, send: a && a.send, stop: a && a.stop, expect: a && a.expect,
          port: a && a.port, baud: a && a.baud, include_recent: !!(a && a.include_recent),
        });
      },
    },
    {
      name: 'serial_timeline',
      description: '串口时间线：固定窗口收集帧，返回相对 tMs、帧间隔与抖动统计（mean/std/min/max），用于周期日志、控制环节拍与时序抖动分析。可在窗口开始时发送一次激励。',
      group: 'serial',
      risk: (a) => (a && a.send ? 'high' : 'low'),
      readonly: false,
      cost: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          duration_ms: { type: 'number', description: '采集窗口 50~60000ms，默认 2000' },
          port: { type: 'string' },
          baud: { type: 'number' },
          send: { type: 'object', properties: { text: { type: 'string' }, hex: { type: 'string' }, eol: { type: 'string' } } },
        },
      },
      handler: async (a) => {
        const p = getProject();
        return await timeline({ serial, project: p, duration_ms: a && a.duration_ms, send: a && a.send, port: a && a.port, baud: a && a.baud });
      },
    },
  ];
  return defs;
}

module.exports = { createTestTools };
