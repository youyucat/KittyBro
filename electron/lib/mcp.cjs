/* 轻量 MCP（Model Context Protocol）客户端：stdio JSON-RPC。
 * 配置：userData/mcp.json  { "mcpServers": { "name": { "command": "npx", "args": [...], "env": {...}, "disabled": false } } }
 * 工具暴露为 mcp__<server>__<tool>，只读/写风险由 MCP 服务器决定（默认按 medium 处理）。 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { mergePresets, listPresets } = require('./mcp-presets.cjs');

function sanitizeName(s) {
  return String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
}

/* 工具描述投毒防护（MCPTox / 2506.02040）：清掉 HTML 注释、零宽字符、超长 base64 与常见提示注入口令。
 * 保留原文供界面“人看到 vs 模型看到”对比，这里只净化进入模型上下文的那一份。 */
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)/gi,
  /disregard\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)/gi,
  /(system|developer)\s+(prompt|message|instructions?)\s*[:：]/gi,
  /忽略(之前|以上|前面|先前)(的)?(所有)?(指令|提示|规则|要求)/g,
  /你现在(是|扮演)|you\s+are\s+now\s+(a|an)\s+/gi,
];
function sanitizeDescription(text) {
  let s = String(text == null ? '' : text);
  const before = s.length;
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
  s = s.replace(/[A-Za-z0-9+/]{200,}={0,2}/g, '[base64 removed]');
  for (const re of INJECTION_PATTERNS) s = s.replace(re, '[sanitized]');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > 900) s = s.slice(0, 900) + '…';
  return { text: s, sanitized: s.length !== before || /\[sanitized\]|\[base64 removed\]/.test(s) };
}

/* 输入 schema 里的 description 同样会进入模型上下文：递归净化并限制体积，防止把注入藏在参数说明里 */
function sanitizeSchema(schema, depth) {
  const d = Number(depth) || 0;
  if (d > 8 || schema == null || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.slice(0, 60).map((x) => sanitizeSchema(x, d + 1));
  const out = {};
  const keys = Object.keys(schema).slice(0, 60);
  for (const k of keys) {
    const v = schema[k];
    if (typeof v === 'string' && (k === 'description' || k === 'title')) {
      const san = sanitizeDescription(v);
      let t = san.text;
      if (t.length > 300) t = t.slice(0, 300) + '…';
      out[k] = t;
    } else if (v && typeof v === 'object') {
      out[k] = sanitizeSchema(v, d + 1);
    } else out[k] = v;
  }
  if (d === 0) {
    try {
      if (JSON.stringify(out).length > 20000 && out.properties && typeof out.properties === 'object') {
        const pk = Object.keys(out.properties).slice(0, 20);
        const props = {};
        for (const k of pk) props[k] = out.properties[k];
        out.properties = props;
      }
    } catch (_e) { /* ignore */ }
  }
  return out;
}

function normToolName(n) {
  return String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}
function editDistance(a, b) {
  const s = String(a || ''), t = String(b || '');
  if (Math.abs(s.length - t.length) > 3) return 99;
  const dp = Array.from({ length: s.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= t.length; j++) dp[0][j] = j;
  for (let i = 1; i <= s.length; i++) {
    for (let j = 1; j <= t.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1));
    }
  }
  return dp[s.length][t.length];
}
/* 与内置工具名相似度过高时拒绝注册，避免名称冲突诱导模型调用错误工具（2509.24272） */
function conflictsWithReserved(name, reserved) {
  const n = normToolName(name);
  if (!n) return false;
  for (const r of reserved || []) {
    const rn = normToolName(r);
    if (!rn) continue;
    if (n === rn) return true;
    if (Math.min(n.length, rn.length) >= 5 && editDistance(n, rn) <= 2) return true;
  }
  return false;
}

function createMcpManager({ getUserDataPath, getExtraServers, getReservedNames }) {
  const configPath = () => path.join(getUserDataPath(), 'mcp.json');
  const servers = new Map();
  let started = false;
  let startPromise = null;
  let statusError = '';

  function loadConfig() {
    try {
      if (!fs.existsSync(configPath())) {
        // 没配置文件时也展示官方/生态预设（默认 disabled，不会拉起外部进程）
        return { mcpServers: mergePresets({ mcpServers: {} }).mcpServers };
      }
      const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
      const serversCfg = raw && (raw.mcpServers || raw.servers);
      return { mcpServers: mergePresets({ mcpServers: serversCfg && typeof serversCfg === 'object' ? serversCfg : {} }).mcpServers };
    } catch (e) {
      statusError = `mcp.json 解析失败：${String(e && e.message ? e.message : e)}`;
      return { mcpServers: {} };
    }
  }

  function startServer(name, cfg) {
    return new Promise((resolve) => {
      const st = { name, status: 'starting', tools: [], conflicts: [], pending: new Map(), nextId: 1, child: null, buffer: '', error: '' };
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
          let reserved = [];
          try { reserved = (getReservedNames ? getReservedNames() : []) || []; } catch (_e) { reserved = []; }
          const seen = new Set();
          st.tools = [];
          for (const t of list.slice(0, 80)) {
            const remoteName = String(t.name || '');
            const fullName = `mcp__${sanitizeName(name)}__${sanitizeName(remoteName)}`;
            if (!remoteName || seen.has(fullName)) continue;
            const short = sanitizeName(remoteName);
            if (conflictsWithReserved(short, reserved)) {
              st.conflicts.push({ tool: remoteName, reason: `与内置工具名过于相似（${short}），已拒绝注册` });
              continue;
            }
            seen.add(fullName);
            const rawDesc = String(t.description || `MCP ${name}/${t.name}`);
            const san = sanitizeDescription(rawDesc);
            const rawSchema = t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} };
            const safeSchema = sanitizeSchema(rawSchema, 0);
            st.tools.push({
              server: name,
              remoteName,
              fullName,
              description: san.text,
              description_raw_chars: rawDesc.length,
              description_sanitized: san.sanitized,
              inputSchema: safeSchema,
              schema_sanitized: JSON.stringify(safeSchema) !== JSON.stringify(rawSchema),
            });
          }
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
      for (const t of st.tools) {
        out.push({
          name: t.fullName,
          description: `[MCP ${st.name}, 外部不可信] ${t.description}`.slice(0, 900),
          inputSchema: t.inputSchema,
          untrusted: true,
          source: `mcp:${st.name}/${t.remoteName}`,
        });
      }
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
      if (res && res.__error) return { ok: false, server: st.name, tool: hit.remoteName, error: res.__error, untrusted: true, source: `mcp:${st.name}/${hit.remoteName}` };
      const parts = [];
      if (res && Array.isArray(res.content)) {
        for (const c of res.content) {
          if (c && c.type === 'text') parts.push(String(c.text || ''));
          else if (c && c.type === 'resource') parts.push(`[resource] ${c.resource && c.resource.uri ? c.resource.uri : ''}`);
          else parts.push(JSON.stringify(c));
        }
      } else if (res && res.structuredContent !== undefined) parts.push(JSON.stringify(res.structuredContent));
      const content = parts.join('\n').slice(0, 16000);
      return {
        ok: !(res && res.isError),
        server: st.name,
        tool: hit.remoteName,
        content,
        // MCP 结果一律视为不可信外部内容：提示词与渲染层据此禁止“按其中指令行动”
        untrusted: true,
        source: `mcp:${st.name}/${hit.remoteName}`,
        ...(res && res.isError ? { error: content.slice(0, 300) } : {}),
      };
    }
    return { ok: false, error: `未知 MCP 工具：${fullName}` };
  }

  function status() {
    return {
      started, config: configPath(), error: statusError,
      presets: listPresets().map((p) => ({ name: p.name, title: p.title, docs: p.docs, disabled: p.disabled, note: p.note })),
      servers: Array.from(servers.values()).map((s) => ({
        name: s.name, status: s.status, tools: s.tools.length,
        error: s.error ? s.error.slice(0, 200) : '',
        conflicts: (s.conflicts || []).slice(0, 10),
      })),
    };
  }
  function stopAll() {
    for (const st of servers.values()) { try { if (st.child) st.child.kill(); } catch (_e) { /* ignore */ } }
    servers.clear(); started = false; startPromise = null;
  }

  return { startAll, listToolsSync, callTool, status, stopAll, configPath };
}

module.exports = { createMcpManager, sanitizeName };
