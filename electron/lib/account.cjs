/* 本地账号系统：普通用户默认使用 GitHub Device Flow（设备验证码，内置公开 Client ID，无需 Client Secret），
 * 也支持高级用户自建 OAuth App 网页授权（本机回环回调，无需自建后端）与 Personal Access Token 兜底。
 * 账号与 token 仅保存在本机 userData/account.json；renderer 只能拿到脱敏后的资料。
 * 网页授权：点击登录 → 浏览器打开 GitHub 授权页（Continue / Authorize）→ GitHub 重定向到
 *   http://127.0.0.1:53682/callback → 主进程用授权码换 token 并自动登录。
 * 需要一次性配置自己创建的 GitHub OAuth App 的 Client ID + Client Secret（存在本机，Secret 用 safeStorage 加密）。 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

/* KittyBro 公开 GitHub OAuth App 的 Client ID（Client ID 不是密钥，可随开源代码公开）。
 * 需在该 OAuth App 设置中开启 “Enable Device Flow”；也可用环境变量 KITTYBRO_GITHUB_CLIENT_ID 覆盖。 */
const DEFAULT_PUBLIC_CLIENT_ID = 'Ov23liFWyOQbZWaZHost';

function b64url(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''); }
function errText(e) {
  const m = e && e.message ? e.message : String(e || '');
  const c = e && e.cause ? (e.cause.code || e.cause.message || '') : '';
  return m + (c ? ` (${c})` : '');
}

function createAccountManager({ getUserDataPath, encrypt, decrypt, fetchImpl, defaultCloneDir }) {
  const filePath = () => path.join(getUserDataPath(), 'account.json');
  const doFetch = fetchImpl || globalThis.fetch.bind(globalThis);
  const flows = new Map();
  const WEB_PORT = 53682;

  function readStore() {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch (_e) { return {}; }
  }
  function writeStore(s) {
    try { fs.mkdirSync(path.dirname(filePath()), { recursive: true }); fs.writeFileSync(filePath(), JSON.stringify(s, null, 2), 'utf8'); } catch (_e) { /* ignore */ }
  }
  function enc(s) { try { return encrypt ? encrypt(String(s || '')) : String(s || ''); } catch (_e) { return String(s || ''); } }
  function dec(s) { try { return decrypt ? decrypt(String(s || '')) : String(s || ''); } catch (_e) { return ''; } }
  function envClientId() { return String(process.env.KITTYBRO_GITHUB_CLIENT_ID || '').trim(); }
  function envClientSecret() { return String(process.env.KITTYBRO_GITHUB_CLIENT_SECRET || '').trim(); }
  function clientIdOf(s) { return String(s.clientId || envClientId() || DEFAULT_PUBLIC_CLIENT_ID || '').trim(); }
  function clientSecretOf(s) { return String((s.clientSecretEnc ? dec(s.clientSecretEnc) : '') || envClientSecret() || '').trim(); }

  function safeView() {
    const s = readStore();
    const g = s.github || null;
    return {
      connected: !!(g && g.login),
      authMethod: g && g.authMethod || '',
      login: g && g.login || '',
      name: g && g.name || '',
      avatarUrl: g && g.avatarUrl || '',
      email: g && g.email || '',
      htmlUrl: g && g.htmlUrl || '',
      githubId: g && g.githubId || null,
      connectedAt: g && g.connectedAt || null,
      hasClientId: !!(clientIdOf(s)),
      clientId: clientIdOf(s), // 公开 Client ID，可在界面编辑
      hasClientSecret: !!(clientSecretOf(s)),
      oauthReady: !!(clientIdOf(s) && clientSecretOf(s)),
      envClientId: !!envClientId(),
      builtInClientId: !s.clientId && !envClientId() && !!DEFAULT_PUBLIC_CLIENT_ID,
      lastLogin: s.lastLogin && s.lastLogin.login ? { login: s.lastLogin.login, name: s.lastLogin.name || '', avatarUrl: s.lastLogin.avatarUrl || '' } : null,
    };
  }

  function setOAuthConfig(clientId, clientSecret) {
    const cid = String(clientId || '').trim();
    const sec = String(clientSecret || '').trim();
    if (cid && !/^[A-Za-z0-9_.-]{8,80}$/.test(cid)) return { ok: false, error: 'Client ID 格式看起来不对（通常是 Ov23li... 或 20 位左右的字母数字）' };
    if (sec && !/^[A-Za-z0-9_.-]{8,120}$/.test(sec)) return { ok: false, error: 'Client Secret 格式看起来不对（GitHub 生成的 40 位字母数字）' };
    const s = readStore();
    s.clientId = cid;
    if (sec) s.clientSecretEnc = enc(sec);
    else if (!s.clientSecretEnc) return { ok: false, error: '请填写 Client Secret（在 OAuth App 设置页点 Generate a new client secret 生成）' };
    writeStore(s);
    return { ok: true, account: safeView() };
  }

  function setClientId(clientId) {
    const cid = String(clientId || '').trim();
    if (cid && !/^[A-Za-z0-9_.-]{8,80}$/.test(cid)) return { ok: false, error: 'Client ID 格式看起来不对（通常是 20 位左右的字母数字）' };
    const s = readStore();
    s.clientId = cid;
    writeStore(s);
    return { ok: true, account: safeView() };
  }

  async function githubJson(url, token, opts) {
    const r = await doFetch(url, {
      method: (opts && opts.method) || 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'KittyBro/0.2',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(opts && opts.headers ? opts.headers : {}),
      },
      ...(opts && opts.body ? { body: opts.body } : {}),
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_e) { data = null; }
    return { ok: r.ok, status: r.status, data, text };
  }

  async function saveGithubAccount(token, extra) {
    const u = await githubJson('https://api.github.com/user', token);
    if (!u.ok || !u.data || !u.data.login) {
      return { ok: false, error: u.status === 401 ? 'GitHub 凭据无效或已过期（401）' : `读取 GitHub 用户失败（HTTP ${u.status}）` };
    }
    let email = u.data.email || '';
    if (!email) {
      try {
        const em = await githubJson('https://api.github.com/user/emails', token);
        if (em.ok && Array.isArray(em.data)) {
          const primary = em.data.find((x) => x && x.primary && x.verified) || em.data.find((x) => x && x.verified) || em.data[0];
          if (primary && primary.email) email = primary.email;
        }
      } catch (_e) { /* ignore */ }
    }
    const s = readStore();
    s.github = {
      githubId: u.data.id || null,
      login: u.data.login,
      name: u.data.name || u.data.login,
      avatarUrl: u.data.avatar_url || '',
      email,
      htmlUrl: u.data.html_url || ('https://github.com/' + encodeURIComponent(u.data.login)),
      connectedAt: Date.now(),
      authMethod: (extra && extra.authMethod) || 'device',
      scopes: (extra && extra.scope) || '',
      tokenEnc: enc(token),
    };
    writeStore(s);
    return { ok: true, account: safeView() };
  }

  async function startDeviceFlow() {
    const s = readStore();
    const clientId = clientIdOf(s);
    if (!clientId) return { ok: false, error: '尚未配置 GitHub OAuth App Client ID。请先创建 OAuth App 并启用 Device Flow，或改用 Personal Access Token 登录。' };
    try {
      const body = new URLSearchParams({ client_id: clientId, scope: 'read:user user:email repo' });
      const r = await doFetch('https://github.com/login/device/code', {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'KittyBro/0.2' }, body: body.toString(),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok || !data || !data.device_code) {
        const code = data && (data.error || data.error_description);
        if (code === 'device_flow_disabled') {
          return { ok: false, error: '当前 GitHub OAuth App 未启用 Device Flow：请在 GitHub → Settings → Developer settings → OAuth Apps 中为应用勾选 Enable Device Flow；或改用 Personal Access Token 登录。' };
        }
        return { ok: false, error: `GitHub Device Flow 初始化失败：${code || ('HTTP ' + r.status)}` };
      }
      const flowId = 'fl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const interval = Math.max(5, Number(data.interval) || 5);
      const expiresIn = Math.max(60, Number(data.expires_in) || 900);
      flows.set(flowId, { deviceCode: data.device_code, clientId, interval, expiresAt: Date.now() + expiresIn * 1000, slowDown: 0 });
      return { ok: true, flowId, user_code: data.user_code, verification_uri: data.verification_uri || 'https://github.com/login/device', expires_in: expiresIn, interval };
    } catch (e) { return { ok: false, error: '无法连接 GitHub：' + errText(e) }; }
  }

  async function pollDeviceFlow(flowId) {
    const f = flows.get(String(flowId || ''));
    if (!f) return { ok: false, status: 'expired', error: '登录会话不存在或已过期，请重新开始' };
    if (Date.now() > f.expiresAt) { flows.delete(flowId); return { ok: false, status: 'expired', error: '授权码已过期，请重新开始 GitHub 登录' }; }
    try {
      const body = new URLSearchParams({ client_id: f.clientId, device_code: f.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
      const r = await doFetch('https://github.com/login/oauth/access_token', {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'KittyBro/0.2' }, body: body.toString(),
      });
      const data = await r.json().catch(() => null);
      if (!data) return { ok: false, status: 'pending', error: 'GitHub 返回为空' };
      if (data.access_token) {
        flows.delete(flowId);
        const saved = await saveGithubAccount(data.access_token, { authMethod: 'device', scope: data.scope || '' });
        if (!saved.ok) return { ok: false, status: 'error', error: saved.error };
        return { ok: true, status: 'authorized', account: saved.account };
      }
      const err = data.error || '';
      if (err === 'authorization_pending') return { ok: false, status: 'pending', interval: f.interval + f.slowDown };
      if (err === 'slow_down') { f.slowDown = Math.min(15, f.slowDown + 5); return { ok: false, status: 'pending', interval: f.interval + f.slowDown, slow_down: true }; }
      if (err === 'expired_token') { flows.delete(flowId); return { ok: false, status: 'expired', error: '授权码已过期，请重新开始' }; }
      if (err === 'access_denied') { flows.delete(flowId); return { ok: false, status: 'denied', error: '用户取消了 GitHub 授权' }; }
      return { ok: false, status: 'error', error: data.error_description || err || 'GitHub 授权失败' };
    } catch (e) { return { ok: false, status: 'pending', error: '网络错误：' + errText(e) }; }
  }

  function cancelDeviceFlow(flowId) { flows.delete(String(flowId || '')); return { ok: true }; }

  /* ---------------- GitHub 网页授权（Authorization Code + PKCE + 本机回环回调） ---------------- */
  function cleanupFlow(f) {
    if (!f) return;
    if (f.server) { try { f.server.close(); } catch (_e) { /* ignore */ } f.server = null; }
    if (f.timer) { clearTimeout(f.timer); f.timer = null; }
  }
  function callbackPage(title, desc, ok) {
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${title} · KittyBro</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f5f7;font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;color:#1d1d1f}
.card{width:min(420px,90vw);background:#fff;border:1px solid rgba(0,0,0,.07);border-radius:18px;padding:32px 28px;text-align:center;box-shadow:0 12px 40px rgba(0,0,0,.08)}
.badge{width:52px;height:52px;border-radius:50%;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;font-size:26px;color:#fff;background:${ok ? '#34c759' : '#ff3b30'}}
h1{font-size:18px;margin:0 0 8px}p{font-size:13px;line-height:1.7;color:#6e6e73;margin:0}.hint{margin-top:16px;font-size:11px;color:#a1a1a6}</style></head>
<body><div class="card"><div class="badge">${ok ? '✓' : '!'}</div><h1>${title}</h1><p>${desc}</p><div class="hint">现在可以关闭此页面，返回 KittyBro 桌面应用</div></div></body></html>`;
  }
  async function startWebFlow() {
    const s = readStore();
    const clientId = clientIdOf(s);
    const clientSecret = clientSecretOf(s);
    if (!clientId || !clientSecret) {
      return { ok: false, error: '尚未配置 GitHub OAuth App 的 Client ID 与 Client Secret。点「去创建 OAuth App」创建一次，把两者的值填进来即可。' };
    }
    // 关闭未完成的旧网页授权，释放本机回调端口
    for (const [oldId, f] of flows) { if (f && f.kind === 'web') { cleanupFlow(f); flows.delete(oldId); } }
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const redirectUri = `http://127.0.0.1:${WEB_PORT}/callback`;
    const u = new URL('https://github.com/login/oauth/authorize');
    u.searchParams.set('client_id', clientId);
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('scope', 'read:user user:email repo');
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('allow_signup', 'true');
    const flowId = 'wf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const flow = { kind: 'web', state, verifier, clientId, clientSecret, redirectUri, result: null, server: null, timer: null, busy: false };
    flows.set(flowId, flow);
    const respond = (res, status, title, desc, ok) => {
      try { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(callbackPage(title, desc, ok)); } catch (_e) { /* ignore */ }
    };
    await new Promise((resolve) => {
      const server = http.createServer(async (req, res) => {
        let url = null;
        try { url = new URL(req.url, 'http://127.0.0.1'); } catch (_e) { res.writeHead(400); res.end(); return; }
        if (url.pathname !== '/callback') { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Not Found'); return; }
        const q = url.searchParams;
        if (q.get('error')) {
          const msg = q.get('error_description') || q.get('error');
          flow.result = { ok: false, status: 'denied', error: 'GitHub 授权未完成：' + msg };
          respond(res, 200, 'GitHub 授权未完成', '你取消了授权，可以关闭此页面返回 KittyBro。', false);
          return;
        }
        if (q.get('state') !== flow.state) {
          respond(res, 400, '登录校验失败', 'state 不匹配，请返回 KittyBro 重新登录。', false);
          return;
        }
        const code = q.get('code');
        if (!code) { respond(res, 400, '登录失败', 'GitHub 未返回授权码，请返回 KittyBro 重试。', false); return; }
        if (flow.busy) { res.writeHead(409); res.end(); return; }
        flow.busy = true;
        try {
          const body = new URLSearchParams({
            client_id: flow.clientId, client_secret: flow.clientSecret, code,
            redirect_uri: flow.redirectUri, code_verifier: flow.verifier,
          });
          const r = await doFetch('https://github.com/login/oauth/access_token', {
            method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'KittyBro/0.2' }, body: body.toString(),
          });
          const data = await r.json().catch(() => null);
          if (data && data.access_token) {
            const saved = await saveGithubAccount(data.access_token, { authMethod: 'oauth', scope: data.scope || '' });
            if (saved.ok) {
              flow.result = { ok: true, status: 'authorized', account: saved.account };
              respond(res, 200, 'GitHub 登录成功', `已登录为 @${saved.account.login}，可以关闭此页面返回 KittyBro。`, true);
            } else {
              flow.result = { ok: false, status: 'error', error: saved.error };
              respond(res, 200, '读取 GitHub 资料失败', String(saved.error || '请返回 KittyBro 重试。'), false);
            }
          } else {
            const msg = (data && (data.error_description || data.error)) || `HTTP ${r.status}`;
            flow.result = { ok: false, status: 'error', error: '换取 GitHub Token 失败：' + msg };
            respond(res, 200, 'GitHub 登录失败', msg + '。请返回 KittyBro 查看提示。', false);
          }
        } catch (e) {
          const msg = '网络错误：' + errText(e);
          flow.result = { ok: false, status: 'error', error: msg };
          respond(res, 200, 'GitHub 登录失败', msg + '。请检查系统代理 / VPN 后返回 KittyBro 重新登录。', false);
        } finally { flow.busy = false; }
      });
      flow.server = server;
      server.on('error', (e) => {
        const msg = (e && e.code === 'EADDRINUSE')
          ? `本地回调端口 ${WEB_PORT} 被占用，请关闭占用该端口的程序后重试`
          : ('本地回调服务启动失败：' + String(e && e.message ? e.message : e));
        flow.result = { ok: false, status: 'error', error: msg };
        resolve();
      });
      server.listen(WEB_PORT, '127.0.0.1', () => resolve());
    });
    if (flow.result) { cleanupFlow(flow); flows.delete(flowId); return flow.result; }
    flow.timer = setTimeout(() => {
      if (!flow.result) flow.result = { ok: false, status: 'expired', error: '授权等待超时（10 分钟），请重新登录' };
      cleanupFlow(flow);
    }, 10 * 60 * 1000);
    return { ok: true, flowId, authUrl: u.toString(), redirectUri };
  }
  function pollWebFlow(flowId) {
    const id = String(flowId || '');
    const f = flows.get(id);
    if (!f || f.kind !== 'web') return { ok: false, status: 'expired', error: '登录会话不存在或已过期，请重新开始' };
    if (f.result) { const r = f.result; cleanupFlow(f); flows.delete(id); return r; }
    return { ok: false, status: 'pending' };
  }
  function cancelWebFlow(flowId) {
    const id = String(flowId || '');
    const f = flows.get(id);
    if (f && f.kind === 'web') { cleanupFlow(f); flows.delete(id); }
    return { ok: true };
  }

  async function loginWithPat(token) {
    const t = String(token || '').trim();
    if (!t) return { ok: false, error: '请填写 GitHub Personal Access Token' };
    if (!/^(ghp_|github_pat_|gho_|ghu_|ghs_|[A-Za-z0-9_]{20,})/.test(t)) return { ok: false, error: 'Token 格式看起来不正确（经典 Token 通常以 ghp_ 开头）' };
    const saved = await saveGithubAccount(t, { authMethod: 'pat' });
    return saved;
  }

  async function refreshAccount() {
    const s = readStore();
    const g = s.github;
    if (!g || !g.login) return { ok: true, account: safeView() };
    const token = dec(g.tokenEnc || '');
    if (!token) return { ok: false, error: '本地未保存有效 Token，请重新登录' };
    return await saveGithubAccount(token, { authMethod: g.authMethod || 'pat', scope: g.scopes || '' });
  }

  function logout() {
    const s = readStore();
    if (s.github && s.github.login) s.lastLogin = { login: s.github.login, name: s.github.name || s.github.login, avatarUrl: s.github.avatarUrl || '' };
    delete s.github;
    writeStore(s);
    return { ok: true, account: safeView() };
  }

  function getToken() {
    const s = readStore();
    const g = s.github;
    return g && g.tokenEnc ? dec(g.tokenEnc) : '';
  }

  /* ---------------- 账号专属配置（按 GitHub 账号隔离保存） ---------------- */
  function prefsDefaults(s) {
    const g = (s && s.github) || {};
    return {
      gitName: g.name || g.login || '',
      gitEmail: g.email || '',
      cloneDir: defaultCloneDir || path.join(getUserDataPath(), 'KittyBroProjects'),
      defaultPrivate: true,
    };
  }
  function getGithubPrefs() {
    const s = readStore();
    const login = (s.github && s.github.login) || '';
    const saved = (s.prefsByAccount && login && s.prefsByAccount[login]) || {};
    return { ...prefsDefaults(s), ...saved };
  }
  function setGithubPrefs(patch) {
    const s = readStore();
    const login = s.github && s.github.login;
    if (!login) return { ok: false, error: '请先登录 GitHub 账号' };
    const next = { ...getGithubPrefs() };
    const p = patch || {};
    if (p.gitName !== undefined) next.gitName = String(p.gitName || '').trim().slice(0, 80);
    if (p.gitEmail !== undefined) {
      const em = String(p.gitEmail || '').trim();
      if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return { ok: false, error: 'Git 提交邮箱格式不正确' };
      next.gitEmail = em;
    }
    if (p.cloneDir !== undefined) {
      const dir = String(p.cloneDir || '').trim();
      if (dir && !path.isAbsolute(dir)) return { ok: false, error: '克隆目录必须是绝对路径' };
      if (dir) next.cloneDir = dir;
    }
    if (p.defaultPrivate !== undefined) next.defaultPrivate = !!p.defaultPrivate;
    s.prefsByAccount = (s.prefsByAccount && typeof s.prefsByAccount === 'object') ? s.prefsByAccount : {};
    s.prefsByAccount[login] = next;
    writeStore(s);
    return { ok: true, prefs: next };
  }

  return { safeView, setClientId, setOAuthConfig, startWebFlow, pollWebFlow, cancelWebFlow, startDeviceFlow, pollDeviceFlow, cancelDeviceFlow, loginWithPat, refreshAccount, logout, getToken, getGithubPrefs, setGithubPrefs, filePath };
}

module.exports = { createAccountManager };
