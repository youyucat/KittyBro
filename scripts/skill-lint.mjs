#!/usr/bin/env node
/* 技能质量门 CLI（P0-3）：
 *   node scripts/skill-lint.mjs [--project <dir>] [--builtin <dir>] [--drafts] [--json]
 * 默认检查仓库内置技能；给了 --project 时一并检查 <project>/skills 与（--drafts 时）.kittybro/skills-draft。
 * 退出码：0=无 error；1=有 error。 */
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { lintTargets } = require('../electron/lib/skill-lint.cjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const builtinDir = opt('--builtin', path.join(repoRoot, 'electron', 'templates', 'skills'));
const projectDir = opt('--project', '');
const json = args.includes('--json');
const includeDrafts = args.includes('--drafts');

const r = lintTargets({ builtinDir, projectDir, includeDrafts, checkDuplicates: true });
if (json) {
  console.log(JSON.stringify(r, null, 2));
} else {
  console.log(`技能质量门：${r.summary.skills} 个 · ${r.summary.errors} error / ${r.summary.warnings} warning`);
  for (const x of r.results) {
    if (!x.errors.length && !x.warnings.length) continue;
    console.log(`\n[${x.scope || '?'}] ${x.name}  (${path.relative(repoRoot, x.file)})`);
    for (const e of x.errors) console.log(`  ERROR  ${e}`);
    for (const w of x.warnings) console.log(`  WARN   ${w}`);
  }
  console.log(r.ok ? '\n通过（无 error）。' : '\n未通过：先修 ERROR。');
}
process.exit(r.ok ? 0 : 1);
