/* 技能知识工具（P0-3）：skill_lint（质量门）与 skill_promote（草稿转正）。 */
const fs = require('fs');
const path = require('path');
const { lintFile, lintTargets } = require('./skill-lint.cjs');

function createKnowledgeTools(deps) {
  const { getProject, templatesDir } = deps;
  const builtinDir = templatesDir ? path.join(templatesDir, 'skills') : '';

  function requireProject() {
    const p = getProject();
    if (!p || !p.dir) throw new Error('尚未打开工程');
    return p;
  }
  function findSkillFile(name, projectDir) {
    const dirs = [
      projectDir ? path.join(projectDir, 'skills', name) : '',
      builtinDir ? path.join(builtinDir, name) : '',
      projectDir ? path.join(projectDir, '.kittybro', 'skills-draft', name) : '',
    ].filter(Boolean);
    for (const d of dirs) {
      const f = path.join(d, 'SKILL.md');
      if (fs.existsSync(f)) return f;
    }
    return '';
  }

  const defs = [
    {
      name: 'skill_lint',
      description: '技能质量门（只读）：检查 frontmatter 必填字段（name/description/platforms|mcu_family/peripherals|applies_when/verified_on）、正文 ≤8KB、代码块 ≤3 段且每段 ≤20 行、必须含 "## 完成判据"、禁止凭据/本机绝对路径、verified_on 超 12 个月告警、同名/高相似度重复提示。用于内置技能、工程 skills/ 与 .kittybro/skills-draft/ 草稿。',
      group: 'knowledge',
      readonly: true,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '只检查某个技能（可选）；省略则检查全部' },
          include_drafts: { type: 'boolean', description: '是否包含 .kittybro/skills-draft 草稿，默认 true' },
          check_duplicates: { type: 'boolean', description: '是否做跨技能相似度检查，默认 true' },
        },
      },
      handler: async (a) => {
        const p = getProject();
        if (a && a.name) {
          const file = findSkillFile(String(a.name), p ? p.dir : '');
          if (!file) return { ok: false, error: `找不到技能 ${a.name}（工程 skills/、内置模板、草稿目录都没有）` };
          const r = lintFile(file, { scope: /skills-draft/.test(file) ? 'draft' : (p && file.startsWith(p.dir) ? 'project' : 'builtin') });
          return { ok: r.errors.length === 0, summary: { skills: 1, errors: r.errors.length, warnings: r.warnings.length }, results: [r] };
        }
        const r = lintTargets({
          builtinDir,
          projectDir: p ? p.dir : '',
          includeDrafts: !(a && a.include_drafts === false),
          checkDuplicates: !(a && a.check_duplicates === false),
        });
        return {
          ...r,
          results: r.results.map((x) => ({ name: x.name, scope: x.scope, file: x.file, errors: x.errors, warnings: x.warnings, stats: x.stats })),
          note: 'errors 必须清零才允许 promote；warnings 按性价比处理（不要为降 warning 灌水正文）。',
        };
      },
    },
    {
      name: 'skill_promote',
      description: '把 LLM 写好的草稿技能从 <工程>/.kittybro/skills-draft/<name>/ 提升到 <工程>/skills/<name>/：先跑质量门，errors>0 直接拒绝；已存在同名工程技能时需 overwrite:true。内置技能目录只读，不允许改写。',
      group: 'knowledge',
      risk: 'medium',
      readonly: false,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能名（字母/数字/._-）' },
          confirm: { type: 'boolean', description: '必须为 true 表示确认写入工程 skills/' },
          overwrite: { type: 'boolean', description: '同名工程技能已存在时是否覆盖，默认 false' },
        },
        required: ['name', 'confirm'],
      },
      handler: async (a) => {
        const p = requireProject();
        const name = String((a && a.name) || '').trim();
        if (!/^[A-Za-z0-9._-]{1,60}$/.test(name) || name.includes('..')) return { ok: false, error: '技能名非法（只允许字母/数字/._-）' };
        if (!a || a.confirm !== true) return { ok: false, error: '需要 confirm:true 才写入工程 skills/' };
        const draftDir = path.join(p.dir, '.kittybro', 'skills-draft', name);
        const draftFile = path.join(draftDir, 'SKILL.md');
        if (!fs.existsSync(draftFile)) return { ok: false, error: `草稿不存在：${path.relative(p.dir, draftFile)}` };
        const lint = lintFile(draftFile, { scope: 'draft' });
        if (lint.errors.length) return { ok: false, error: '草稿未通过质量门，拒绝提升', errors: lint.errors, warnings: lint.warnings };
        const destDir = path.join(p.dir, 'skills', name);
        const destFile = path.join(destDir, 'SKILL.md');
        if (fs.existsSync(destFile) && !(a && a.overwrite === true)) {
          return { ok: false, error: `工程技能 ${name} 已存在；如需覆盖请传 overwrite:true` };
        }
        fs.mkdirSync(destDir, { recursive: true });
        const copied = [];
        for (const ent of fs.readdirSync(draftDir, { withFileTypes: true })) {
          if (!ent.isFile()) continue;
          const src = path.join(draftDir, ent.name);
          const dst = path.join(destDir, ent.name);
          fs.copyFileSync(src, dst);
          copied.push(ent.name);
        }
        return {
          ok: true, name, path: path.relative(p.dir, destFile).replace(/\\/g, '/'), copied,
          warnings: lint.warnings,
          note: '工程技能会覆盖同名内置技能；已通过质量门。建议随后用 list_skills 确认可见，并在真机任务后补充 verified_on。',
        };
      },
    },
  ];
  return defs;
}

module.exports = { createKnowledgeTools };
