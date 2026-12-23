/* 轻量 MCP（Model Context Protocol）客户端：stdio JSON-RPC。
 * 配置：userData/mcp.json  { "mcpServers": { "name": { "command": "npx", "args": [...], "env": {...}, "disabled": false } } }
 * 工具暴露为 mcp__<server>__<tool>，只读/写风险由 MCP 服务器决定（默认按 medium 处理）。 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function sanitizeName(s) {
  return String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
}

function createMcpManager({ getUserDataPath, getExtraServers }) {
  const configPath = () => path.join(getUserDataPath(), 'mcp.json');
  const servers = new Map();
  let started = false;
  let startPromise = null;
  let statusError = '';

  function loadConfig() {
    try {
      if (!fs.existsSync(configPath())) return { mcpServers: {} };
      const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
      const serversCfg = raw && (raw.mcpServers || raw.servers);
      return serversCfg && typeof serversCfg === 'object' ? { mcpServers: serversCfg } : { mcpServers: {} };
    } catch (e) {
      statusError = `mcp.json 解析失败：${String(e && e.message ? e.message : e)}`;
      return { mcpServers: {} };
    }
  }

  function startServer(name, cfg) {
    return new Promise((resolve) => {
      const st = { name, status: 'starting', tools: [], pending: new Map(), nextId: 1, child: null, buffer: '', error: '' };
      servers.set(name, st);
      if (!cfg || !cfg.command) { st.status = 'error'; st.error = '缺少 command'; return resolve(st); }
      let child;
      try {
        child = spawn(String(cfg.command), Array.isArray(cfg.args) ? cfg.args.map(String) : [], {
          cwd: cfg.cwd || getUserDataPath(),
          env: { ...process.env, ...(cfg.env && typeof cfg.env === 'object' ? cfg.env : {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(cfg.command)),
        });
      } catch (e) {
        st.status = 'error'; st.error = String(e && e.message ? e.message : e); return resolve(st);
      }
      st.child = child;
      const fail = (msg) => {
        st.status = 'error'; st.error = String(msg || '').slice(0, 300);
        for (const [, p] of st.pending) { clearTimeout(p.timer); p.reject(new Error(st.error)); }
        st.pending.clear();
        resolve(st);
      };
      const handleLine = (line) => {
        const s = line.trim();
        if (!s) return;
        let msg;
        try { msg = JSON.parse(s); } catch (_e) { return; }
        if (msg.id !== undefined && st.pending.has(msg.id)) {
          const p = st.pending.get(msg.id);
          st.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      };
      child.stdout.on('data', (d) => {
        st.buffer += String(d);
        let idx;
        while ((idx = st.buffer.indexOf('\n')) >= 0) {
          const line = st.buffer.slice(0, idx);
          st.buffer = st.buffer.slice(idx + 1);
          handleLine(line);
        }
        if (st.buffer.length > 2 * 1024 * 1024) st.buffer = st.buffer.slice(-1024 * 1024);
      });
      child.stderr.on('data', (d) => { st.error = (st.error + String(d)).slice(-500); });
      child.on('error', (e) => fail(e && e.message ? e.message : e));
      child.on('close', (code) => { if (st.status !== 'error') { st.status = 'stopped'; st.error = st.error || `进程退出（code=${code}）`; } for (const [, p] of st.pending) { clearTimeout(p.timer); p.reject(new Error('MCP 服务器已退出')); } st.pending.clear(); });
      const request = (method, params, timeoutMs) => new Promise((res, rej) => {
        const id = st.nextId++;
        const timer = setTimeout(() => { st.pending.delete(id); rej(new Error(`MCP ${name}.${method} 超时`)); }, timeoutMs || 8000);
        st.pending.set(id, { resolve: res, reject: rej, timer });
        try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n'); }
        catch (e) { clearTimeout(timer); st.pending.delete(id); rej(new Error(String(e && e.message ? e.message : e))); }
      });
      (async () => {
        try {
          await request('initialize', {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'KittyBro', version: '0.1.0-beta.1' },
          }, 9000);
          try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n'); } catch (_e) { /* ignore */ }
          const listed = await request('tools/list', {}, 9000);
          const list = Array.isArray(listed && listed.tools) ? listed.tools : [];
          st.tools = list.slice(0, 80).map((t) => ({
            server: name,
            remoteName: String(t.name || ''),
            fullName: `mcp__${sanitizeName(name)}__${sanitizeName(t.name)}`,
            description: String(t.description || `MCP ${name}/${t.name}`),
            inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
          }));
          st.status = 'ready';
          st.error = '';
        } catch (e) {
          try { child.kill(); } catch (_e) { /* ignore */ }
          st.status = 'error'; st.error = String(e && e.message ? e.message : e);
        }
        resolve(st);
      })();
    });
  }

  async function startAll() {
    if (started) return startPromise;
    started = true;
    startPromise = (async () => {
      const cfg = loadConfig().mcpServers;
      let extra = {};
      try { extra = (getExtraServers ? getExtraServers() : {}) || {}; } catch (_e) { extra = {}; }
      for (const [name, c] of Object.entries(extra)) if (!cfg[name]) cfg[name] = c;
      const entries = Object.entries(cfg).filter(([, c]) => c && !c.disabled);
      await Promise.all(entries.map(([name, c]) => startServer(sanitizeName(name), c).catch(() => null)));
    })();
    return startPromise;
  }

  function listToolsSync() {
    const out = [];
    for (const st of servers.values()) {
      if (st.status !== 'ready') continue;
      for (const t of st.tools) out.push({ name: t.fullName, description: `[MCP ${st.name}] ${t.description}`.slice(0, 900), inputSchema: t.inputSchema });
    }
    return out;
  }

  async function callTool(fullName, args) {
    for (const st of servers.values()) {
      const hit = st.tools.find((t) => t.fullName === fullName);
      if (!hit) continue;
      if (st.status !== 'ready' || !st.child) return { ok: false, error: `MCP 服务器 ${st.name} 未就绪（${st.error || st.status}）` };
      const id = st.nextId++;
      const timeoutMs = Math.max(5000, Math.min(120000, Number(args && args.__timeout_ms) || 60000));
      const res = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { st.pending.delete(id); reject(new Error(`MCP ${st.name}/${hit.remoteName} 超时（${timeoutMs}ms）`)); }, timeoutMs);
        st.pending.set(id, { resolve, reject, timer });
        try { st.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: hit.remoteName, arguments: args && typeof args === 'object' ? args : {} } }) + '\n'); }
        catch (e) { clearTimeout(timer); st.pending.delete(id); reject(new Error(String(e && e.message ? e.message : e))); }
      }).catch((e) => ({ __error: String(e && e.message ? e.message : e) }));
      if (res && res.__error) return { ok: false, server: st.name, tool: hit.remoteName, error: res.__error };
      const parts = [];
      if (res && Array.isArray(res.content)) {
        for (const c of res.content) {
          if (c && c.type === 'text') parts.push(String(c.text || ''));
          else if (c && c.type === 'resource') parts.push(`[resource] ${c.resource && c.resource.uri ? c.resource.uri : ''}`);
          else parts.push(JSON.stringify(c));
        }
      } else if (res && res.structuredContent !== undefined) parts.push(JSON.stringify(res.structuredContent));
      const content = parts.join('\n').slice(0, 16000);
      return { ok: !(res && res.isError), server: st.name, tool: hit.remoteName, content, ...(res && res.isError ? { error: content.slice(0, 300) } : {}) };
    }
    return { ok: false, error: `未知 MCP 工具：${fullName}` };
  }

  function status() {
    return {
      started, config: configPath(), error: statusError,
      servers: Array.from(servers.values()).map((s) => ({ name: s.name, status: s.status, tools: s.tools.length, error: s.error ? s.error.slice(0, 200) : '' })),
    };
  }
  function stopAll() {
    for (const st of servers.values()) { try { if (st.child) st.child.kill(); } catch (_e) { /* ignore */ } }
    servers.clear(); started = false; startPromise = null;
  }

  return { startAll, listToolsSync, callTool, status, stopAll, configPath };
}

module.exports = { createMcpManager, sanitizeName };
