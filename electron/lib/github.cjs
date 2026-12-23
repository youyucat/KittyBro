/* GitHub 账号级仓库管理：列出/新建仓库、克隆、当前工程远程识别、推送/拉取、发布当前工程。
 * Token 仅保存在主进程；HTTPS 认证通过临时 git -c http.extraheader 传入，不写入 remote URL / git config。 */
const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const API = 'https://api.github.com';

function authBasic(token) { return 'basic ' + Buffer.from('x-access-token:' + String(token || '')).toString('base64'); }
function gitAuthArgs(token) { return token ? ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: ${authBasic(token)}`, '-c', 'credential.helper='] : []; }

function runGit(cwd, args, opts) {
  const o = opts || {};
  try {
    const full = ['-c', 'core.quotepath=false', ...(o.auth ? gitAuthArgs(o.auth) : []), ...args];
    const r = spawnSync('git', full, {
      cwd, encoding: 'utf8', timeout: o.timeout || 12000, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' },
    });
    if (r.error) return { ok: false, status: -1, stdout: '', stderr: String(r.error.message || r.error), error: String(r.error.message || r.error) };
    return { ok: r.status === 0, status: r.status, stdout: String(r.stdout || '').replace(/\s+$/, ''), stderr: String(r.stderr || '').replace(/\s+$/, '') };
  } catch (e) {
    return { ok: false, status: -1, stdout: '', stderr: String(e && e.message ? e.message : e), error: String(e && e.message ? e.message : e) };
  }
}

const PHASE_LABEL = {
  'Enumerating objects': '统计对象',
  'Counting objects': '统计对象',
  'Compressing objects': '压缩对象',
  'Receiving objects': '接收对象',
  'Resolving deltas': '解析差异',
};

/* 结束 git 进程树（Windows 下直接 child.kill() 可能留下 git-remote-https / index-pack 子进程） */
function killChildTree(child) {
  if (!child) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
    } else {
      child.kill('SIGKILL');
    }
  } catch (_e) { try { child.kill(); } catch (_e2) { /* ignore */ } }
}

/* 判断目录是否是完整可用的 Git 仓库（克隆中断会留下 HEAD 指向 .invalid 的空 .git） */
function isCompleteRepo(dir) {
  try {
    if (!fs.existsSync(path.join(dir, '.git'))) return false;
    return runGit(dir, ['rev-parse', '--verify', 'HEAD'], { timeout: 8000 }).ok;
  } catch (_e) { return false; }
}

function parseGithubRemote(url) {
  const s = String(url || '').trim().replace(/\.git$/i, '');
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\/)?$/i.exec(s);
  if (!m) return null;
  return { owner: m[1], name: m[2], fullName: `${m[1]}/${m[2]}`, htmlUrl: `https://github.com/${m[1]}/${m[2]}` };
}

function mapRepo(d) {
  return {
    id: d.id,
    name: d.name,
    fullName: d.full_name || ((d.owner && d.owner.login) ? `${d.owner.login}/${d.name}` : d.name),
    private: !!d.private,
    description: d.description || '',
    htmlUrl: d.html_url || '',
    cloneUrl: d.clone_url || '',
    sshUrl: d.ssh_url || '',
    defaultBranch: d.default_branch || 'main',
    language: d.language || '',
    stars: Number(d.stargazers_count) || 0,
    forks: Number(d.forks_count) || 0,
    updatedAt: d.updated_at || '',
    pushedAt: d.pushed_at || '',
    fork: !!d.fork,
    archived: !!d.archived,
    owner: (d.owner && d.owner.login) || (d.full_name ? String(d.full_name).split('/')[0] : ''),
  };
}

function createGithubManager({ fetchImpl } = {}) {
  const doFetch = fetchImpl || globalThis.fetch.bind(globalThis);

  async function api(token, method, pathname, body) {
    if (!token) return { ok: false, status: 401, data: null, error: '未登录 GitHub（缺少 Token）' };
    try {
      const r = await doFetch(API + pathname, {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: 'Bearer ' + token,
          'user-agent': 'KittyBro/0.2',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (_e) { data = null; }
      const errMsg = r.ok ? '' : ((data && data.message) || `HTTP ${r.status}`);
      return { ok: r.ok, status: r.status, data, error: errMsg };
    } catch (e) {
      return { ok: false, status: 0, data: null, error: '无法连接 GitHub：' + String(e && e.message ? e.message : e) };
    }
  }

  async function listRepos(token, opts) {
    const a = opts || {};
    const page = Math.max(1, Number(a.page) || 1);
    const r = await api(token, 'GET', `/user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=100&page=${page}`);
    if (!r.ok) return { ok: false, error: r.error, repos: [] };
    let repos = (Array.isArray(r.data) ? r.data : []).map(mapRepo);
    const q = String(a.query || '').trim().toLowerCase();
    if (q) repos = repos.filter((x) => x.fullName.toLowerCase().includes(q) || (x.description || '').toLowerCase().includes(q) || (x.language || '').toLowerCase().includes(q));
    return { ok: true, repos, page, hasMore: (Array.isArray(r.data) ? r.data.length : 0) >= 100 };
  }

  async function createRepo(token, opts) {
    const a = opts || {};
    const name = String(a.name || '').trim();
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) return { ok: false, error: '仓库名只能包含字母、数字、点、下划线和连字符（1~100 位）' };
    const body = { name, description: String(a.description || '').slice(0, 350), private: !!a.private, auto_init: a.autoInit !== false };
    const r = await api(token, 'POST', '/user/repos', body);
    if (!r.ok) return { ok: false, error: r.status === 422 ? `创建仓库失败：${r.error}（可能同名仓库已存在）` : `创建仓库失败：${r.error}` };
    return { ok: true, repo: mapRepo(r.data || {}) };
  }

  function cloneRepo(opts) {
    const a = opts || {};
    const token = String(a.token || '');
    const url = String(a.url || '').trim();
    const rootDir = path.resolve(String(a.rootDir || ''));
    if (!url) return Promise.resolve({ ok: false, error: '缺少仓库地址' });
    if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/i.test(url)) return Promise.resolve({ ok: false, error: '仅支持 https://github.com/owner/repo 形式的仓库地址' });
    if (!rootDir) return Promise.resolve({ ok: false, error: '缺少克隆目录' });
    const folder = (String(a.name || '').trim() || url.replace(/\.git$/i, '').split('/').pop() || 'repo').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    const target = path.join(rootDir, folder);
    try {
      fs.mkdirSync(rootDir, { recursive: true });
      if (fs.existsSync(target)) {
        let entries = [];
        try { entries = fs.readdirSync(target); } catch (_e) { entries = ['?']; }
        const onlyGit = entries.length === 0 || (entries.length === 1 && entries[0] === '.git');
        if (!onlyGit) {
          return Promise.resolve({ ok: false, error: `目标目录已存在且包含其他文件，请更换仓库名或手动清理：${target}`, dir: target });
        }
        if (isCompleteRepo(target)) {
          return Promise.resolve({ ok: false, error: `目标目录已存在且是完整的 Git 仓库：${target}`, dir: target });
        }
        // 清理上一次克隆被中断/失败留下的不完整 .git，保证可以重试
        fs.rmSync(target, { recursive: true, force: true });
      }
    } catch (e) { return Promise.resolve({ ok: false, error: '无法创建克隆目录：' + String(e && e.message ? e.message : e) }); }
    return new Promise((resolve) => {
      let out = ''; let settled = false;
      let lastPhase = ''; let lastPct = -1;
      const finish = (r) => {
        if (settled) return; settled = true;
        if (!r.ok) { try { fs.rmSync(target, { recursive: true, force: true }); } catch (_e) { /* ignore */ } }
        resolve(r);
      };
      try {
        const child = spawn('git', [...gitAuthArgs(token), '-c', 'core.quotepath=false', '-c', 'core.longpaths=true', 'clone', '--progress', '--', url, target], {
          cwd: rootDir, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' },
        });
        const timer = setTimeout(() => {
          killChildTree(child);
          finish({ ok: false, error: '克隆超时（15 分钟）；未完成的目录已清理，请检查网络后重试。', dir: target });
        }, 900000);
        const onChunk = (d) => {
          const s = String(d);
          out += s; if (out.length > 4000) out = out.slice(-4000);
          if (typeof a.onProgress !== 'function') return;
          try {
            const text = s.replace(/\r/g, '\n');
            const re = /(Enumerating objects|Counting objects|Compressing objects|Receiving objects|Resolving deltas)\s*:\s*(\d+)%/g;
            let mm; let last = null;
            while ((mm = re.exec(text))) last = mm;
            if (last) {
              const percent = Math.max(0, Math.min(100, Number(last[2]) || 0));
              const phase = PHASE_LABEL[last[1]] || last[1];
              if (phase !== lastPhase || percent !== lastPct) {
                lastPhase = phase; lastPct = percent;
                a.onProgress({ phase, percent });
              }
            } else if (/remote:/i.test(text)) {
              const line = text.split('\n').map((x) => x.trim()).filter((x) => /remote:/i.test(x)).pop() || '';
              const phase = line.replace(/^remote:\s*/i, '').replace(/,?\s*done\.?$/i, '').trim();
              if (phase && phase !== lastPhase) {
                lastPhase = phase;
                a.onProgress({ phase, percent: lastPct < 0 ? 0 : lastPct });
              }
            }
          } catch (_e) { /* ignore */ }
        };
        child.stdout.on('data', onChunk);
        child.stderr.on('data', onChunk);
        child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, error: '无法启动 git：' + String(e && e.message ? e.message : e) }); });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0 && isCompleteRepo(target)) finish({ ok: true, dir: target, name: folder, url, output: out.slice(-600) });
          else if (code === 0) finish({ ok: false, dir: target, error: '克隆进程结束但仓库不完整（可能被中断）；未完成目录已清理，请重试' });
          else finish({ ok: false, dir: target, error: `git clone 失败（退出码 ${code}）：${out.trim().slice(-500) || '请检查网络或仓库权限'}` });
        });
      } catch (e) { finish({ ok: false, error: '无法启动 git：' + String(e && e.message ? e.message : e) }); }
    });
  }

  async function projectRemote(token, dir) {
    if (!dir || !fs.existsSync(dir)) return { ok: false, repo: false, error: '尚未打开工程' };
    if (!runGit(dir, ['rev-parse', '--is-inside-work-tree']).ok) return { ok: true, repo: false, notGit: true };
    const branchR = runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = branchR.ok ? branchR.stdout.trim() : '';
    const urlR = runGit(dir, ['remote', 'get-url', 'origin']);
    if (!urlR.ok || !urlR.stdout) return { ok: true, repo: true, hasOrigin: false, branch };
    const remoteUrl = urlR.stdout.trim();
    const gh = parseGithubRemote(remoteUrl);
    if (!gh) return { ok: true, repo: true, hasOrigin: true, isGithub: false, branch, remoteUrl };
    const stR = runGit(dir, ['status', '--porcelain']);
    const dirty = stR.ok ? stR.stdout.split(/\r?\n/).filter(Boolean).length : 0;
    let ahead = 0; let behind = 0; let compareRef = '';
    if (branch && branch !== 'HEAD') {
      if (runGit(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]).ok) compareRef = `origin/${branch}`;
      else {
        const upR = runGit(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
        const upstream = upR.ok ? upR.stdout.trim() : '';
        if (upstream && upstream !== 'HEAD' && runGit(dir, ['rev-parse', '--verify', '--quiet', upstream]).ok) compareRef = upstream;
        else {
          const rh = runGit(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
          if (rh.ok && rh.stdout.trim()) compareRef = rh.stdout.trim();
        }
      }
      if (compareRef) {
        const ab = runGit(dir, ['rev-list', '--left-right', '--count', `HEAD...${compareRef}`]);
        if (ab.ok) { const m = ab.stdout.trim().split(/\s+/).map(Number); if (m.length === 2 && m.every(Number.isFinite)) { ahead = m[0]; behind = m[1]; } }
      }
    }
    let meta = null;
    if (token) {
      const mr = await api(token, 'GET', `/repos/${gh.owner}/${gh.name}`);
      if (mr.ok && mr.data) meta = mr.data;
    }
    const hasUpstream = runGit(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).ok;
    return {
      ok: true, repo: true, hasOrigin: true, isGithub: true,
      owner: gh.owner, name: gh.name, fullName: gh.fullName, htmlUrl: (meta && meta.html_url) || gh.htmlUrl,
      private: meta ? !!meta.private : null, description: meta ? (meta.description || '') : '',
      defaultBranch: meta ? (meta.default_branch || '') : '', stars: meta ? (meta.stargazers_count || 0) : 0,
      branch, remoteUrl, dirty, ahead, behind, hasUpstream, compareRef, metaOk: !!meta,
    };
  }

  async function push(token, dir, opts) {
    const a = opts || {};
    if (!dir || !fs.existsSync(dir)) return { ok: false, error: '尚未打开工程' };
    const hasUpstream = runGit(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).ok;
    const args = hasUpstream ? ['push'] : ['push', '-u', 'origin', 'HEAD'];
    if (a.branch && hasUpstream) args.push(a.branch);
    const r = runGit(dir, args, { auth: token, timeout: 180000 });
    if (!r.ok) return { ok: false, error: (r.stderr || r.stdout || r.error || 'git push 失败').slice(-700) };
    return { ok: true, output: (r.stderr || r.stdout || '').slice(-500) };
  }

  async function pull(token, dir) {
    if (!dir || !fs.existsSync(dir)) return { ok: false, error: '尚未打开工程' };
    if (!runGit(dir, ['rev-parse', '--is-inside-work-tree']).ok) return { ok: false, error: '当前工程不是 Git 仓库，请先在工程目录 git init 或重新克隆' };
    const branchR = runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = branchR.ok ? branchR.stdout.trim() : '';
    if (!branch || branch === 'HEAD') return { ok: false, error: '当前处于游离 HEAD 状态，请先切换到分支后再拉取' };
    // 先 fetch（带账号 Token），再按本地分支选择对应的远程跟踪引用做快进合并
    const f = runGit(dir, ['fetch', '--prune', 'origin'], { auth: token, timeout: 180000 });
    if (!f.ok) return { ok: false, error: (f.stderr || f.stdout || f.error || 'git fetch 失败').slice(-700) };
    const refExists = (ref) => runGit(dir, ['rev-parse', '--verify', '--quiet', ref]).ok;
    let targetRef = '';
    if (refExists(`refs/remotes/origin/${branch}`)) targetRef = `origin/${branch}`;
    else {
      const upR = runGit(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
      const upstream = upR.ok ? upR.stdout.trim() : '';
      if (upstream && upstream !== 'HEAD' && refExists(`refs/remotes/${upstream}`)) targetRef = upstream;
      else {
        const rh = runGit(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
        const def = rh.ok ? rh.stdout.trim() : '';
        if (def && refExists(`refs/remotes/${def}`)) targetRef = def;
      }
    }
    if (!targetRef) {
      return { ok: false, error: `远程仓库没有分支 ${branch}，也没有可用的上游分支；请先推送该分支（git push -u origin ${branch}）或切换到其他分支` };
    }
    const r = runGit(dir, ['merge', '--ff-only', targetRef], { timeout: 120000 });
    if (!r.ok) {
      const msg = (r.stderr || r.stdout || r.error || '').trim();
      if (/Not possible to fast-forward|diverged|would be overwritten|refusing to merge/i.test(msg)) {
        return { ok: false, error: `本地分支 ${branch} 与 ${targetRef} 已分叉或存在未提交改动，无法快进合并；请先提交/暂存改动并手动合并后再拉取。` };
      }
      return { ok: false, error: `无法从 ${targetRef} 快进合并：${msg.slice(-500)}` };
    }
    return { ok: true, output: `已从 ${targetRef} 拉取并快进到最新（分支 ${branch}）`, targetRef, branch };
  }

  async function publishProject(token, login, dir, opts) {
    const a = opts || {};
    if (!dir || !fs.existsSync(dir)) return { ok: false, error: '尚未打开工程' };
    if (!login) return { ok: false, error: '请先登录 GitHub' };
    if (!runGit(dir, ['rev-parse', '--is-inside-work-tree']).ok) return { ok: false, error: '当前工程还不是 Git 仓库：请先在工程目录执行 git init 并完成首次提交' };
    if (runGit(dir, ['remote', 'get-url', 'origin']).ok) return { ok: false, error: '当前工程已存在 origin 远程仓库；请在 Git 栏或终端管理' };
    if (!runGit(dir, ['rev-parse', '--verify', 'HEAD']).ok) return { ok: false, error: '当前仓库还没有任何提交：请先提交一次本地代码，再发布到 GitHub' };
    const name = String(a.name || '').trim() || path.basename(dir).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80);
    const created = await createRepo(token, { name, description: a.description || '', private: a.private !== undefined ? !!a.private : true, autoInit: false });
    if (!created.ok) return created;
    const repo = created.repo;
    const add = runGit(dir, ['remote', 'add', 'origin', repo.cloneUrl || `https://github.com/${login}/${repo.name}.git`]);
    if (!add.ok) return { ok: false, error: '创建成功但添加远程 origin 失败：' + (add.stderr || add.error || '') };
    const pushed = runGit(dir, ['push', '-u', 'origin', 'HEAD'], { auth: token, timeout: 180000 });
    if (!pushed.ok) {
      runGit(dir, ['remote', 'remove', 'origin']);
      return { ok: false, error: '仓库已创建，但推送失败（已回滚本地 origin）：' + (pushed.stderr || pushed.stdout || pushed.error || '').slice(-600), repo };
    }
    const branchR = runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return { ok: true, repo, htmlUrl: repo.htmlUrl, branch: branchR.ok ? branchR.stdout.trim() : '', output: (pushed.stderr || pushed.stdout || '').slice(-500) };
  }

  return { listRepos, createRepo, cloneRepo, projectRemote, push, pull, publishProject, parseGithubRemote };
}

module.exports = { createGithubManager, parseGithubRemote };
