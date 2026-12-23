/* 最小 clangd LSP 客户端（P0-1）：只实现语义查询需要的请求。
 * - stdio + Content-Length 帧
 * - initialize / initialized / workspace/symbol / definition / references / hover / documentSymbol / callHierarchy
 * - 全部请求带超时；进程不可用时抛错，由上层降级并标注 confidence。 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');

let clangdPathCache = null;

function findClangd() {
  if (clangdPathCache !== null) return clangdPathCache;
  const env = process.env.CLANGD_PATH || process.env.KITTYBRO_CLANGD_PATH || '';
  const candidates = [];
  if (env) candidates.push(env);
  candidates.push('clangd');
  for (const cand of candidates) {
    try {
      const r = spawnSync(cand, ['--version'], { encoding: 'utf8', timeout: 4000, windowsHide: true });
      if (r.status === 0) {
        const m = String(r.stdout || r.stderr || '').match(/clangd version\s+([^\s]+)/i);
        clangdPathCache = { path: cand, version: m ? m[1] : String(r.stdout || '').split('\n')[0].slice(0, 80) };
        return clangdPathCache;
      }
    } catch (_e) { /* try next */ }
  }
  clangdPathCache = false;
  return clangdPathCache;
}

function uriOf(p) {
  try { return pathToFileURL(p).href; } catch (_e) { return ''; }
}
function pathOf(uri) {
  try { return fileURLToPath(String(uri)); } catch (_e) { return ''; }
}
function langId(file) {
  const ext = path.extname(file).toLowerCase();
  if (['.c'].includes(ext)) return 'c';
  if (['.cc', '.cpp', '.cxx', '.c++', '.hpp', '.hh'].includes(ext)) return 'cpp';
  if (['.h'].includes(ext)) return 'c';
  if (['.s', '.asm'].includes(ext)) return 'asm';
  return 'c';
}

function createClangdClient({ rootDir, compileDbDir, timeoutMs }) {
  const st = {
    proc: null, buf: Buffer.alloc(0), nextId: 1, pending: new Map(),
    opened: new Map(), initialized: false, error: '', stderr: '',
  };
  const defaultTimeout = Math.min(Math.max(Number(timeoutMs) || 20000, 2000), 120000);
  const found = findClangd();
  if (!found) throw new Error('未找到 clangd：请安装 LLVM/clangd 或设置 CLANGD_PATH');

  function send(msg) {
    if (!st.proc) throw new Error('clangd 未启动');
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    st.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    st.proc.stdin.write(body);
  }
  function notify(method, params) {
    try { send({ jsonrpc: '2.0', method, params: params || {} }); } catch (_e) { /* ignore */ }
  }
  function request(method, params, ms) {
    return new Promise((resolve, reject) => {
      const id = st.nextId++;
      const timer = setTimeout(() => {
        st.pending.delete(id);
        reject(new Error(`clangd ${method} 超时（${ms || defaultTimeout}ms）`));
      }, ms || defaultTimeout);
      st.pending.set(id, { resolve, reject, timer });
      try { send({ jsonrpc: '2.0', id, method, params: params || {} }); }
      catch (e) { clearTimeout(timer); st.pending.delete(id); reject(e); }
    });
  }
  function onMessage(msg) {
    if (msg && msg.id !== undefined && st.pending.has(msg.id)) {
      const p = st.pending.get(msg.id);
      st.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
      return;
    }
    if (msg && msg.method === 'textDocument/publishDiagnostics') {
      const uri = msg.params && msg.params.uri;
      if (uri) st.diagnostics.set(uri, (msg.params.diagnostics || []).length);
    }
  }
  st.diagnostics = new Map();

  function feed(chunk) {
    st.buf = Buffer.concat([st.buf, chunk]);
    while (true) {
      const sep = st.buf.indexOf('\r\n\r\n');
      if (sep < 0) break;
      const header = st.buf.slice(0, sep).toString('utf8');
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) { st.buf = st.buf.slice(sep + 4); continue; }
      const len = Number(m[1]);
      if (st.buf.length < sep + 4 + len) break;
      const body = st.buf.slice(sep + 4, sep + 4 + len).toString('utf8');
      st.buf = st.buf.slice(sep + 4 + len);
      try { onMessage(JSON.parse(body)); } catch (_e) { /* ignore malformed */ }
    }
  }

  async function start() {
    const args = ['--background-index', `--compile-commands-dir=${compileDbDir || rootDir}`, '--log=error', '--pch-storage=memory'];
    st.proc = spawn(found.path, args, { cwd: rootDir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    st.proc.stdout.on('data', feed);
    st.proc.stderr.on('data', (d) => { st.stderr = (st.stderr + String(d)).slice(-2000); });
    st.proc.on('error', (e) => { st.error = String(e && e.message ? e.message : e); });
    st.proc.on('close', (code) => {
      st.error = st.error || `clangd 退出（code=${code}）`;
      for (const [, p] of st.pending) { clearTimeout(p.timer); p.reject(new Error(st.error)); }
      st.pending.clear();
      st.proc = null;
    });
    const init = await request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'KittyBro', version: '0.1.0-beta.1' },
      rootUri: uriOf(rootDir),
      workspaceFolders: [{ uri: uriOf(rootDir), name: path.basename(rootDir) }],
      capabilities: {
        workspace: { symbol: {} },
        textDocument: {
          definition: {}, references: {}, hover: { contentFormat: ['plaintext', 'markdown'] },
          documentSymbol: {}, callHierarchy: {},
        },
        callHierarchy: {},
        window: { workDoneProgress: false },
      },
      initializationOptions: { clangdFileStatus: false },
    }, 30000);
    notify('initialized', {});
    st.initialized = true;
    return init;
  }

  async function openFile(absPath) {
    const p = path.resolve(absPath);
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (st.opened.has(key)) return;
    let text = '';
    try { text = fs.readFileSync(p, 'utf8'); } catch (_e) { throw new Error('读取文件失败：' + p); }
    st.opened.set(key, true);
    notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(p), languageId: langId(p), version: 1, text },
    });
  }

  async function workspaceSymbol(query) {
    const res = await request('workspace/symbol', { query: String(query || '') }, 30000);
    return Array.isArray(res) ? res : [];
  }
  async function definition(uri, position) {
    return await request('textDocument/definition', { textDocument: { uri }, position });
  }
  async function references(uri, position, includeDeclaration) {
    return await request('textDocument/references', {
      textDocument: { uri }, position, context: { includeDeclaration: includeDeclaration !== false },
    });
  }
  async function hover(uri, position) {
    return await request('textDocument/hover', { textDocument: { uri }, position });
  }
  async function documentSymbol(uri) {
    return await request('textDocument/documentSymbol', { textDocument: { uri } });
  }
  async function prepareCallHierarchy(uri, position) {
    return await request('textDocument/prepareCallHierarchy', { textDocument: { uri }, position });
  }
  async function incomingCalls(item) {
    return await request('callHierarchy/incomingCalls', { item });
  }
  async function outgoingCalls(item) {
    return await request('callHierarchy/outgoingCalls', { item });
  }

  function stop() {
    for (const [, p] of st.pending) { clearTimeout(p.timer); p.reject(new Error('clangd 已停止')); }
    st.pending.clear();
    try { if (st.proc) st.proc.kill(); } catch (_e) { /* ignore */ }
    st.proc = null;
    st.initialized = false;
  }

  return {
    start, stop, openFile,
    workspaceSymbol, definition, references, hover, documentSymbol,
    prepareCallHierarchy, incomingCalls, outgoingCalls,
    info: () => ({ path: found.path, version: found.version, error: st.error, stderr: st.stderr.slice(-400) }),
  };
}

module.exports = { createClangdClient, findClangd, uriOf, pathOf };
