#!/usr/bin/env node
/* MCP server 模式（P2-3）：把 KittyBro 的判定能力暴露给其他 agent / CI。
 * 暴露工具：project_overview / semantic_query / test_run / serial_capture。
 * 传输：stdio（默认，JSON-RPC 按行）与 Streamable HTTP（POST /mcp，GET /healthz）。
 * 安全：test_run 必须显式 confirm="RUN_TESTS"；所有高风险动作仍走工程内审计链与设备租约。 */
const http = require('http');
const readline = require('readline');
const path = require('path');
const crypto = require('crypto');
const { createHeadlessHost } = require('./lib/mcp-host.cjs');

const PROTOCOL_VERSION = '2024-11-05';
const EXPOSED = new Set(['project_overview', 'semantic_query', 'test_run', 'serial_capture']);

function pkgVersion() {
  try { return require('../package.json').version || '0.1.0'; } catch (_e) { return '0.1.0'; }
}

function toolList(host) {
  const defs = new Map((host.tools.defs || []).map((d) => [d.name, d]));
  const out = [];
  for (const name of EXPOSED) {
    const d = defs.get(name);
    if (!d) continue;
    const extra = name === 'test_run' ? ' 通过 MCP 调用时必须传 confirm="RUN_TESTS"。' : '';
    out.push({
      name,
      description: `${d.description || name}（KittyBro MCP）${extra}`.slice(0, 1200),
      inputSchema: d.inputSchema || { type: 'object', properties: {} },
    });
  }
  return out;
}

function createMcpServer({ host, name = 'kittybro' }) {
  const version = pkgVersion();
  async function toolsCall(params) {
    const tool = String((params && params.name) || '');
    const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (!EXPOSED.has(tool)) return { content: [{ type: 'text', text: `未知工具：${tool}` }], isError: true };
    if (tool === 'test_run' && String(args.confirm || '') !== 'RUN_TESTS') {
      return {
        isError: true,
        content: [{ type: 'text', text: '拒绝执行：通过 MCP 运行测试计划必须显式传 confirm="RUN_TESTS"（会烧录/复位/占用设备）。' }],
      };
    }
    let result;
    try {
      result = await host.tools.run(tool, args);
    } catch (e) {
      result = { ok: false, error: String(e && e.message ? e.message : e) };
    }
    const text = JSON.stringify(result == null ? null : result, null, 2);
    const isError = !!(result && result.ok === false && result.status !== 'blocked');
    return {
      isError,
      content: [{ type: 'text', text: text.length > 120000 ? text.slice(0, 120000) + '\n…(truncated)' : text }],
      structuredContent: result && typeof result === 'object' ? result : undefined,
    };
  }

  async function handle(msg) {
    if (!msg || typeof msg !== 'object') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    const id = msg.id;
    const method = String(msg.method || '');
    if (id === undefined) {
      // 通知：initialized / cancelled 等，不需要响应
      return null;
    }
    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name, version, title: 'KittyBro 嵌入式判定服务' },
            instructions: 'project_overview 了解工程；semantic_query 查“真正参与构建的实现”；test_run 需 confirm=RUN_TESTS；serial_capture 读串口。结果里的 status=blocked 表示前置条件缺失，不是代码失败。',
          },
        };
      }
      if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
      if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: toolList(host) } };
      if (method === 'tools/call') return { jsonrpc: '2.0', id, result: await toolsCall(msg.params) };
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (e) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: String(e && e.message ? e.message : e) } };
    }
  }

  async function handlePayload(payload) {
    if (Array.isArray(payload)) {
      const out = [];
      for (const m of payload) { const r = await handle(m); if (r) out.push(r); }
      return out.length ? out : null;
    }
    return handle(payload);
  }

  return { handle, handlePayload, toolList: () => toolList(host), name, version };
}

function serveStdio(server) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    const s = String(line || '').trim();
    if (!s) return;
    let payload;
    try { payload = JSON.parse(s); } catch (_e) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const res = await server.handlePayload(payload);
    if (res) process.stdout.write(JSON.stringify(res) + '\n');
  });
}

function serveHttp(server, opts = {}) {
  const port = Number(opts.port) || 7331;
  const bind = String(opts.host || '127.0.0.1');
  const sessions = new Set();
  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const send = (code, obj, extraHeaders) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...(extraHeaders || {}) });
      res.end(body);
    };
    if (req.method === 'GET' && url.pathname === '/healthz') {
      send(200, { ok: true, name: server.name, version: server.version, tools: server.toolList().map((t) => t.name) });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/mcp') {
      res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '该 MCP server 不提供服务端推送流；请用 POST /mcp 发送 JSON-RPC。' }));
      return;
    }
    if (req.method !== 'POST' || url.pathname !== '/mcp') {
      send(404, { error: 'not found' });
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; if (body.length > 8 * 1024 * 1024) req.destroy(); });
    req.on('end', async () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch (_e) { send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
      const isInit = !Array.isArray(payload) && String(payload.method || '') === 'initialize';
      const sid = isInit ? crypto.randomUUID() : (req.headers['mcp-session-id'] || '');
      if (isInit) sessions.add(sid);
      const out = await server.handlePayload(payload);
      if (!out) { res.writeHead(202); res.end(); return; }
      send(200, out, sid ? { 'Mcp-Session-Id': String(sid) } : {});
    });
  });
  return new Promise((resolve, reject) => {
    httpServer.on('error', reject);
    httpServer.listen(port, bind, () => resolve({ server: httpServer, port, host: bind }));
  });
}

function parseArgs(argv) {
  const out = { stdio: true, port: 0, project: process.cwd(), userData: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project') out.project = argv[++i] || out.project;
    else if (a === '--user-data') out.userData = argv[++i] || '';
    else if (a === '--stdio') out.stdio = true;
    else if (a === '--http') { out.stdio = false; out.port = Number(argv[++i]) || 7331; }
    else if (a.startsWith('--http=')) { out.stdio = false; out.port = Number(a.split('=')[1]) || 7331; }
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stderr.write('用法: node electron/mcp-server.cjs [--project <dir>] [--user-data <dir>] [--stdio] [--http <port>]\n');
    return;
  }
  const host = createHeadlessHost({ projectDir: args.project, userDataDir: args.userData || undefined });
  const server = createMcpServer({ host });
  const shutdown = async () => { try { await host.dispose(); } catch (_e) { /* ignore */ } process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (args.stdio) {
    serveStdio(server);
  } else {
    const r = await serveHttp(server, { port: args.port });
    process.stderr.write(`KittyBro MCP server: http://${r.host}:${r.port}/mcp（工程：${host.projectDir}）\n`);
  }
}

if (require.main === module) {
  main().catch((e) => {
    process.stderr.write(String(e && e.stack ? e.stack : e) + '\n');
    process.exit(1);
  });
}

module.exports = { createMcpServer, serveStdio, serveHttp, EXPOSED };
