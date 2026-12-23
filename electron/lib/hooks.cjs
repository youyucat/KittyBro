/* 轻量 Hooks：在工具调用前后运行用户配置的本地确定性脚本（如 post_tool 自动 lint/静态检查/记录证据）。
 * 配置：<projectDir>/.embedagent/hooks.json
 * 格式：{ "hooks": [ { "event": "pre_tool"|"post_tool", "matcher": "edit_file|write_file", "command": "npm run lint", "timeout_ms": 15000 } ] }
 * 也兼容直接数组。环境变量：EA_EVENT/EA_TOOL/EA_ARGS/EA_RESULT/EA_PROJECT/EA_CWD，stdin 也传同一 JSON。
 * pre_tool 退出码非 0 可阻止工具执行；post_tool 输出会附加到工具结果 _hooks。 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
let extraLoader = null;
function setExtraHookLoader(fn) { extraLoader = typeof fn === 'function' ? fn : null; }
function normalizeHooks(arr) {
  return (Array.isArray(arr) ? arr : []).filter((h) => h && typeof h.command === 'string' && h.command.trim() && ['pre_tool', 'post_tool'].includes(String(h.event || 'post_tool'))).slice(0, 40).map((h) => ({
    event: String(h.event || 'post_tool'),
    matcher: String(h.matcher || '.*'),
    command: String(h.command).trim(),
    timeout_ms: Math.max(1000, Math.min(120000, Number(h.timeout_ms) || 15000)),
    label: String(h.label || '').slice(0, 60),
    cwd: h.cwd || '',
  }));
}
function loadHooks(projectDir) {
  const out = [];
  if (projectDir) {
    const file = path.join(projectDir, '.embedagent', 'hooks.json');
    try {
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        out.push(...normalizeHooks(Array.isArray(raw) ? raw : (raw && Array.isArray(raw.hooks) ? raw.hooks : [])));
      }
    } catch (_e) { /* ignore */ }
  }
  try { if (extraLoader) out.push(...normalizeHooks(extraLoader())); } catch (_e) { /* ignore */ }
  return out.slice(0, 40);
}

function matchTool(hook, tool) {
  try { return new RegExp(hook.matcher || '.*', 'i').test(String(tool || '')); } catch (_e) { return false; }
}

function runToolHooks(projectDir, event, tool, args, result) {
  const hooks = loadHooks(projectDir).filter((h) => h.event === event && matchTool(h, tool));
  if (!hooks.length) return { blocked: false, notes: [], output: '' };
  const payload = {
    event, tool, args: args || {}, project: projectDir || '',
    ...(event === 'post_tool' ? { result: (() => { try { return JSON.parse(JSON.stringify(result)); } catch (_e) { return String(result); } })() } : {}),
  };
  const input = (() => { try { return JSON.stringify(payload); } catch (_e) { return '{}'; } })();
  const env = {
    ...process.env,
    EA_EVENT: event, EA_TOOL: String(tool || ''), EA_PROJECT: String(projectDir || ''), EA_CWD: String(projectDir || ''),
    EA_ARGS: JSON.stringify(args || {}).slice(0, 6000),
    EA_RESULT: event === 'post_tool' ? JSON.stringify(payload.result).slice(0, 12000) : '',
  };
  const notes = [];
  let output = '';
  let blocked = false;
  for (const h of hooks) {
    const r = spawnSync(h.command, {
      cwd: h.cwd || projectDir || process.cwd(), env, input, encoding: 'utf8',
      timeout: h.timeout_ms, shell: true, windowsHide: true, maxBuffer: 1024 * 1024,
    });
    const code = r.status === null ? -1 : r.status;
    const text = String((r.stdout || '') + (r.stderr || '')).trim();
    if (text) output += (output ? '\n' : '') + `[hook ${h.label || h.command}] ${text.slice(0, 1200)}`;
    if (code !== 0) {
      if (event === 'pre_tool') blocked = true;
      notes.push({ event, command: h.command.slice(0, 120), exit_code: code, output: text.slice(0, 800) });
    } else if (text) {
      notes.push({ event, command: h.command.slice(0, 120), exit_code: 0, output: text.slice(0, 800) });
    }
  }
  return { blocked, notes: notes.slice(-6), output: output.slice(0, 3000) };
}

module.exports = { loadHooks, runToolHooks, matchTool, setExtraHookLoader };
