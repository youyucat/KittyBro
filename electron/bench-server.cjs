#!/usr/bin/env node
/* 共享 bench 服务入口（P2-4）：npm run bench:serve -- --project <dir> [--port 7332] [--host 0.0.0.0] [--token xxx]
 * 只跑测试计划（validate/test），报告与证据留在 bench 主机；不提供任意命令执行。 */
const crypto = require('crypto');
const { createBenchService } = require('./lib/bench-server.cjs');

function parseArgs(argv) {
  const out = { project: process.cwd(), userData: '', host: '127.0.0.1', port: 7332, token: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project') out.project = argv[++i] || out.project;
    else if (a === '--user-data') out.userData = argv[++i] || '';
    else if (a === '--host') out.host = argv[++i] || out.host;
    else if (a === '--port') out.port = Number(argv[++i]) || out.port;
    else if (a === '--token') out.token = argv[++i] || '';
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stderr.write('用法: node electron/bench-server.cjs --project <dir> [--host 127.0.0.1] [--port 7332] [--token <token>]\n');
    return;
  }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(args.host);
  let token = args.token;
  if (!loopback && !token) {
    process.stderr.write('拒绝启动：监听非回环地址必须提供 --token（避免局域网内任意人占用板卡）。\n');
    process.exit(2);
  }
  if (!token && loopback) {
    token = crypto.randomBytes(12).toString('hex');
    process.stderr.write(`未指定 --token，已生成一次性 token：${token}\n`);
  }
  const svc = createBenchService({ projectDir: args.project, userDataDir: args.userData || undefined, token });
  const r = await svc.createHttp({ host: args.host, port: args.port });
  process.stderr.write(`KittyBro bench: http://${r.host}:${r.port}（工程：${svc.host.projectDir}，鉴权：token）\n`);
  const shutdown = async () => { try { await svc.dispose(); } catch (_e) { /* ignore */ } process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((e) => { process.stderr.write(String(e && e.stack ? e.stack : e) + '\n'); process.exit(1); });
}

module.exports = { parseArgs };
