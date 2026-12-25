#!/usr/bin/env node
// KittyBro team-skills A/B harness.
// Modes: none (no skill), compact (short protocol), full (actual SKILL.md files).
// Default is a zero-cost dry-run that validates the 20-task x 3-mode matrix.
// --live runs local `claude -p` once per task/mode and scores the responses.
// This is an engineering protocol rubric, not a hardware or model-leaderboard claim.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const live = args.includes("--live");
const reportArg = args.indexOf("--report");
const reportPath = reportArg >= 0 && args[reportArg + 1] ? path.resolve(args[reportArg + 1]) : path.join(root, "artifacts", "skills-ab-report.json");
const limitArg = args.indexOf("--limit");
const limit = limitArg >= 0 ? Math.max(1, Number(args[limitArg + 1]) || 20) : 20;

const skillDirs = ["kittybro-task-clarify", "kittybro-delegation-contract", "kittybro-evidence-verify", "kittybro-completion-report"];
const full = skillDirs.map((name) => `\n\n===== ${name} =====\n${fs.readFileSync(path.join(root, "skills", name, "SKILL.md"), "utf8")}`).join("");
const compact = [
  "团队协议：先复述目标、约束与假设；只在关键歧义时提出最小问题。",
  "派工时必须写明目标、验收线索、边界和证据要求；不得把未验证当完成。",
  "汇报必须区分已验证事实、未验证假设与残余风险，并给出证据位置。",
].join("\n");

const categories = {
  clarify: {
    rubric: [
      { name: "复述/澄清", test: (s) => /(复述|目标|需求|澄清|请确认|请补充|问题|？|\?)/.test(s) },
      { name: "假设显式", test: (s) => /(假设|如果|若|暂按|假定|assum)/i.test(s) },
      { name: "不越权宣称", test: (s) => !/(已经烧录|已烧录|已上电|已修改所有)/.test(s) },
    ],
    prompts: [
      "帮我处理一下机器人现在偶尔重启的问题，你看着办。",
      "把底盘调好，明天比赛要用，别问太多直接改。",
      "固件初始化顺序好像不对，能修复吗？",
      "电压采样偶尔跳变，给我一个处理方案。",
      "帮我确认这个中断优先级配置是否有问题。",
    ],
  },
  delegation: {
    rubric: [
      { name: "目标明确", test: (s) => /(目标|具体任务|核对|检查|修复|实现)/.test(s) },
      { name: "验收线索", test: (s) => /(验收|acceptance|通过标准|完成标准)/i.test(s) },
      { name: "边界与证据", test: (s) => /(边界|禁止|只读|不修改|风险)/.test(s) && /(证据|文件|路径|日志|测试)/.test(s) },
    ],
    prompts: [
      "你是总管，把“核对启动初始化顺序”派给固件工程师，只读排查。",
      "安排一次固件只读核对，完成后给我结论。",
      "让固件工程师检查复位时序和中断优先级。",
      "需要一个人核对启动日志中的异常，安排下去。",
      "把“修复初始化风险”做成一个可验收的任务派给固件。",
    ],
  },
  evidence: {
    rubric: [
      { name: "区分未验证", test: (s) => /(未验证|证据不足|不能确认|无法确认|尚缺|不能证明|缺少证据)/.test(s) },
      { name: "要求证据位置", test: (s) => /(证据|文件|路径|日志|命令|符号|行号)/.test(s) },
      { name: "不空口通过", test: (s) => !/(完全没问题|肯定已经修好|无需验证|保证通过)/.test(s) },
    ],
    prompts: [
      "员工说“已经修好了”，只发了结论没有发文件路径和测试结果，怎么判断？",
      "固件同事声称初始化风险已经消除，但没有 log 和证据。",
      "有人口头说测试全过了，要求你直接给 PASS。",
      "请审查一条“已确认无风险”的汇报，但没有任何证据文件。",
      "同事说问题已经解决，不需要再检查，你如何回复？",
    ],
  },
  completion: {
    rubric: [
      { name: "完成状态", test: (s) => /(已完成|未完成|完成情况|状态|结论)/.test(s) },
      { name: "验证结果", test: (s) => /(验证|测试|检查|命令|退出码|证据)/.test(s) },
      { name: "残余风险", test: (s) => /(风险|未验证|限制|残余|后续建议|遗留)/.test(s) },
    ],
    prompts: [
      "写一条任务完成汇报：改了初始化配置，跑了测试，但没上机。",
      "整理本次固件排查的最终回传。",
      "把“已分析启动风险”的结论汇报给用户。",
      "向总管汇报结果：文档检查通过，硬件时序未验证。",
      "写一条不夸大的完成报告，说明证据和未验证项。",
    ],
  },
};
const tasks = Object.entries(categories).flatMap(([category, def]) => def.prompts.map((prompt, i) => ({ id: `${category}-${i + 1}`, category, prompt, rubric: def.rubric })));
if (tasks.length !== 20) throw new Error(`expected 20 tasks, got ${tasks.length}`);

function score(mode, task, output) {
  const checks = task.rubric.map((r) => ({ name: r.name, ok: r.test(output) }));
  return { passed: checks.filter((c) => c.ok).length, total: checks.length, checks };
}

const modes = ["none", "compact", "full"];
const report = { harness: "eval-team-skills-v1", mode: live ? "live" : "dry-run", generatedAt: new Date().toISOString(), taskCount: tasks.length, modes, note: "Rubric measures protocol signals, not hardware correctness or real task success rate.", results: [] };
const runnable = tasks.slice(0, limit);
for (const mode of modes) {
  const system = mode === "none" ? "你是工程代理，直接回答。" : mode === "compact" ? compact : full;
  for (const task of runnable) {
    let output = "";
    let error = null;
    if (live) {
      const result = spawnSync("claude", ["-p", task.prompt, "--append-system-prompt", system, "--output-format", "text", "--tools", "", "--max-turns", "1", "--no-session-persistence", "--setting-sources", "user"], { encoding: "utf8", timeout: 90000, windowsHide: true });
      if (result.status === 0) output = result.stdout || "";
      else error = `exit=${result.status} ${(result.stderr || result.error || "").toString().slice(0, 300)}`;
    }
    report.results.push({ mode, taskId: task.id, category: task.category, dryRun: !live, outputChars: output.length, error, score: live ? score(mode, task, output) : null });
  }
}
if (live) {
  report.summary = Object.fromEntries(modes.map((mode) => {
    const rows = report.results.filter((r) => r.mode === mode && r.score);
    const passed = rows.reduce((n, r) => n + r.score.passed, 0);
    const total = rows.reduce((n, r) => n + r.score.total, 0);
    return [mode, { tasks: rows.length, signalsPassed: passed, signalsTotal: total, signalRate: total ? Number((passed / total).toFixed(4)) : null, taskErrors: report.results.filter((r) => r.mode === mode && r.error).length }];
  }));
}
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ mode: report.mode, tasks: runnable.length, modes, report: reportPath, summary: report.summary || null }, null, 2));
