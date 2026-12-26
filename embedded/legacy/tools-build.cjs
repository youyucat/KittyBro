/* 构建事实工具（P1-3）：build_plan（可执行构建计划 + 编译数据库状态/生成命令）、facts_read / facts_write。
 * 只产出计划与事实，不执行构建/烧录；执行仍走 build_project / diagnose_build。 */
const path = require('path');
const buildfacts = require('./buildfacts.cjs');
const factsLib = require('./facts.cjs');
const { detectToolchainMatrix, buildPlan: toolchainBuildPlan } = require('./tools-toolchain.cjs');

function createBuildTools(deps) {
  const { getProject, projectStore } = deps;

  function requireProject() {
    const p = getProject ? getProject() : null;
    if (!p || !p.dir) throw new Error('尚未打开工程');
    return p;
  }

  function pickConfig(configs, a) {
    const o = a || {};
    const wantName = String(o.configuration || '').trim();
    const wantType = String(o.build_type || '').toLowerCase();
    const wantBoard = String(o.board || '').trim();
    let hit = null;
    if (wantName) hit = configs.find((c) => c.name === wantName);
    if (!hit && wantBoard) hit = configs.find((c) => String(c.board || '').toLowerCase() === wantBoard.toLowerCase());
    if (!hit && wantType) hit = configs.find((c) => String(c.build_type || '').toLowerCase() === wantType);
    return hit || configs[0] || null;
  }

  const defs = [
    {
      name: 'build_plan',
      description: '产出可执行构建计划（不执行）：识别构建系统与多配置（Debug/Release/board/PlatformIO env）→ 选定配置 → 返回 cwd、命令、环境提示、预计产物与编译数据库状态（是否存在、如何生成、是否只能近似）。改构建配置或换目标前先用它确认要跑的到底是什么命令，再用 build_project/diagnose_build 执行。',
      group: 'build',
      readonly: true,
      risk: 'low',
      cost: 'small',
      inputSchema: {
        type: 'object',
        properties: {
          configuration: { type: 'string', description: '配置名（build_plan 返回的 configurations[].name）' },
          board: { type: 'string', description: '板卡名（Zephyr board / 自定义配置）' },
          build_type: { type: 'string', description: 'Debug / Release' },
        },
      },
      handler: async (a) => {
        const p = requireProject();
        const arts = (() => { try { return projectStore.refreshArtifacts(p.dir) || []; } catch (_e) { return []; } })();
        const matrix = detectToolchainMatrix(p);
        let tb = { build: { command: p.buildCommand || '', tool: '', available: !!p.buildCommand, note: '' } };
        try {
          // 只把带绝对路径的产物交给 toolchain 计划，避免不完整产物对象导致路径解析异常
          tb = toolchainBuildPlan(p, matrix, arts.filter((x) => x && x.absPath)) || tb;
        } catch (_e) { /* 回退到工程配置的构建命令 */ }
        const configs = buildfacts.detectConfigurations(p);
        const sel = pickConfig(configs, a || {});
        const buildDir = (sel && sel.build_dir) || 'build';
        const command = (sel && sel.command) || tb.build.command || p.buildCommand || '';
        const dbPlan = buildfacts.compileDbPlan(p, buildDir);
        const existing = buildfacts.findCompileDb(p, buildDir);
        const notes = [];
        if (!command) notes.push('没有可用构建命令：先 toolchain_doctor 看缺什么工具，或在「工程」页填写构建命令。');
        if (dbPlan.approximate) notes.push(dbPlan.note);
        const needs = [];
        if (p.kind === 'esp-idf') needs.push('在已 export IDF_PATH/PATH 的终端执行');
        if (p.kind === 'zephyr') needs.push('需设置 ZEPHYR_BASE；未指定 board 时沿用工程配置');
        if (p.kind === 'platformio') needs.push('多 env 时用 pio run -e <env>');
        if (sel && sel.build_type && /release/i.test(sel.build_type)) needs.push('Release 会改变优化等级，行为问题优先用 Debug 复现');
        return {
          ok: !!command,
          build_system: { kind: p.kind || '', label: p.kindLabel || '', tool: tb.build.tool || '', tool_available: !!tb.build.available },
          selected_configuration: sel,
          configurations: configs,
          plan: {
            cwd: p.dir,
            command,
            build_dir: buildDir,
            env_hints: needs,
            artifact_hint: (sel && sel.artifact) || (arts[0] && arts[0].path) || '',
            note: tb.build.note || '',
          },
          compiledb: {
            path: existing ? buildfacts.relOf(p.dir, existing) : dbPlan.path,
            exists: !!existing,
            generate_command: dbPlan.generate_command,
            approximate: dbPlan.approximate,
            note: dbPlan.note,
          },
          notes,
          next: existing
            ? ['语义层可直接用现有编译数据库；需要构建时 build_project / diagnose_build。']
            : [dbPlan.generate_command ? `需要语义查询时先执行：${dbPlan.generate_command}` : '无法生成真实编译数据库时，语义工具会返回 confidence=low（正则近似）。'],
        };
      },
    },
    {
      name: 'facts_read',
      description: '读取工程事实文件 .kittybro/facts.json（MCU/封装/时钟/引脚/外设分配/工具链/已验证的烧录与调试配置）。文件不存在时用工程识别结果生成一份草稿（seeded=true），不猜未知字段。',
      group: 'knowledge',
      readonly: true,
      risk: 'low',
      inputSchema: {
        type: 'object',
        properties: { save: { type: 'boolean', description: 'true 时把生成的草稿写入 .kittybro/facts.json' } },
      },
      handler: async (a) => {
        const p = requireProject();
        return { ok: true, ...factsLib.read(p.dir, p, { save: !!(a && a.save), source: 'facts_read' }) };
      },
    },
    {
      name: 'facts_write',
      description: '合并写入工程事实 .kittybro/facts.json（对象深合并一层、数组整体替换）：只写已验证事实（引脚接线、外设分配、时钟、工具链版本、已验证的烧录/调试配置），不要写猜测值或密钥。写入前先 facts_read 看现状。',
      group: 'knowledge',
      readonly: false,
      risk: 'medium',
      inputSchema: {
        type: 'object',
        properties: {
          facts: { type: 'object', description: '要合并的事实，例如 {"mcu":{"model":"STM32F407VGTx","clock_hz":168000000},"pins":[{"name":"LED","pin":"PC13"}]}' },
          source: { type: 'string', description: '来源标记（默认 agent）' },
        },
        required: ['facts'],
      },
      handler: async (a) => {
        const p = requireProject();
        if (!a || !a.facts || typeof a.facts !== 'object' || Array.isArray(a.facts)) throw new Error('facts 必须是对象');
        const r = factsLib.merge(p.dir, a.facts, { source: (a && a.source) || 'agent' });
        if (!r.ok) return r;
        return {
          ok: true,
          file: path.relative(p.dir, r.file).replace(/\\/g, '/'),
          facts: r.facts,
          note: '事实已合并；只有“已验证”的内容才应写入，未实测的请标 [待实测]。',
        };
      },
    },
  ];
  return defs;
}

module.exports = { createBuildTools };
