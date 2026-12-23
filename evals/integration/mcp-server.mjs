#!/usr/bin/env node
/* 集成用例：MCP server 双向 demo（stdio）。
 * 断言：initialize / tools/list 暴露 4 个工具 / project_overview 可调用 / test_run 缺 confirm 被拒。 */
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = process.env.KB_ROOT || process.cwd();
const SANDBOX = process.env.KB_SANDBOX || process.cwd();
const SERVER = path.join(ROOT, 'electron', 'mcp-server.cjs');

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

const child = spawn(process.execPath, [SERVER, '--project', SANDBOX, '--user-data', path.join(SANDBOX, '.ud')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
const pending = new Map();
const timer = setTimeout(() => { child.kill(); fail('MCP server 超时'); }, 30000);

child.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (_e) { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  }
});
child.stderr.on('data', () => {});

function rpc(id, method, params) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${method} 超时`)), 20000);
    pending.set(id, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
  });
}

const init = await rpc(1, 'initialize', {});
if (!init.result || init.result.protocolVersion !== '2024-11-05') fail('initialize 响应不正确');
const list = await rpc(2, 'tools/list', {});
const names = (list.result && list.result.tools || []).map((t) => t.name).sort();
const expect = ['project_overview', 'semantic_query', 'serial_capture', 'test_run'];
if (JSON.stringify(names) !== JSON.stringify(expect)) fail(`工具列表不符：${names.join(',')}`);
const call = await rpc(3, 'tools/call', { name: 'project_overview', arguments: {} });
if (!call.result || call.result.isError) fail('project_overview 调用失败');
const denied = await rpc(4, 'tools/call', { name: 'test_run', arguments: {} });
if (!denied.result || denied.result.isError !== true) fail('test_run 未强制 confirm=RUN_TESTS');
clearTimeout(timer);
child.kill();
console.log('mcp-exposure ok:', names.join(','));
