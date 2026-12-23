/* Git / GitHub 适配：结构化状态、diff、提交、克隆与运行时上下文。
 * 使用 spawnSync/spawn 参数数组调用 git，不经过 shell，避免命令注入。 */
const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

let authorResolver = null;
function setAuthorResolver(fn) { authorResolver = typeof fn === 'function' ? fn : null; }

function runGit(cwd, args, opts) {
  try {
    const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      timeout: (opts && opts.timeout) || 8000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    if (r.error) return { ok: false, status: -1, stdout: '', stderr: String(r.error.message || r.error), error: String(r.error.message || r.error) };
    return {
      ok: r.status === 0,
      status: r.status,
      stdout: String(r.stdout || '').replace(/\s+$/, ''),
      stderr: String(r.stderr || '').replace(/\s+$/, ''),
    };
  } catch (e) {
    return { ok: false, status: -1, stdout: '', stderr: String(e && e.message ? e.message : e), error: String(e && e.message ? e.message : e) };
  }
}

function isGitRepo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return false;
  const r = runGit(cwd, ['rev-parse', '--is-inside-work-tree'], { timeout: 2500 });
  return r.ok && r.stdout.trim() === 'true';
}

function parseGithubUrl(url) {
  const s = String(url || '').trim().replace(/\.git$/i, '');
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\/)?$/i.exec(s);
  if (!m) return null;
  return { owner: m[1], repo: m[2], slug: `${m[1]}/${m[2]}`, url: `https://github.com/${m[1]}/${m[2]}` };
}

let ghCache = null;
function hasGhCli() {
  if (ghCache !== null) return ghCache;
  try {
    const r = spawnSync(process.platform === 'win32' ? 'gh.exe' : 'gh', ['--version'], { encoding: 'utf8', timeout: 1500, windowsHide: true });
    ghCache = r.status === 0;
  } catch (_e) { ghCache = false; }
  return ghCache;
}

function parseStatusOutput(text) {
  const lines = String(text || '').split(/\r?\n/);
  let branch = '', upstream = '', ahead = 0, behind = 0, detached = false;
  const staged = [], modified = [], untracked = [], conflicted = [];
  const CONFLICT = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('## ')) {
      const rest = line.slice(3).trim();
      if (/^HEAD \(no branch\)/.test(rest)) { detached = true; branch = 'HEAD'; continue; }
      let head = rest.replace(/^No commits yet on /, '');
      const bm = /\[(.+)\]$/.exec(head);
      let brackets = '';
      if (bm) { brackets = bm[1]; head = head.slice(0, bm.index).trim(); }
      const parts = head.split('...');
      branch = (parts[0] || '').trim();
      upstream = (parts[1] || '').trim();
      const am = /ahead (\d+)/.exec(brackets); if (am) ahead = Number(am[1]) || 0;
      const bm2 = /behind (\d+)/.exec(brackets); if (bm2) behind = Number(bm2[1]) || 0;
      continue;
    }
    const xy = line.slice(0, 2);
    let file = line.slice(3).trim();
    // 重命名/复制: "old -> new"
    if (file.includes(' -> ')) file = file.split(' -> ').pop().trim();
    if (xy === '??') { untracked.push(file); continue; }
    if (CONFLICT.has(xy)) { conflicted.push(file); continue; }
    const x = xy[0], y = xy[1];
    if (x && x !== ' ') staged.push(file);
    if (y && y !== ' ') modified.push(file);
  }
  return { branch, upstream, ahead, behind, detached, staged, modified, untracked, conflicted };
}

function getRemotes(cwd) {
  const r = runGit(cwd, ['remote', '-v'], { timeout: 3000 });
  if (!r.ok) return [];
  const map = new Map();
  for (const line of r.stdout.split(/\r?\n/)) {
    const m = /^(\S+)\s+(.+?)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!m) continue;
    const name = m[1];
    if (!map.has(name)) map.set(name, { name, url: m[2], github: parseGithubUrl(m[2]) });
  }
  return Array.from(map.values());
}

function getStatus(cwd) {
  if (!isGitRepo(cwd)) {
    return { repo: false, cwd, error: '当前目录不是 Git 仓库（没有 .git）', hint: '可让用户在界面「导入工程」目录，或用「克隆 Git 仓库」导入 GitHub/Git 项目；需要新建仓库可让用户确认后执行 git init。' };
  }
  const rootR = runGit(cwd, ['rev-parse', '--show-toplevel'], { timeout: 3000 });
  const root = path.resolve(rootR.ok ? rootR.stdout.trim() : cwd);
  const stR = runGit(cwd, ['status', '--porcelain=v1', '-b', '-uall'], { timeout: 6000 });
  if (!stR.ok) {
    return { repo: true, root, error: stR.stderr || stR.error || 'git status 失败' };
  }
  const parsed = parseStatusOutput(stR.stdout);
  const logR = runGit(root, ['log', '-8', '--pretty=format:%h%x1f%an%x1f%ar%x1f%s'], { timeout: 4000 });
  const recentCommits = logR.ok
    ? logR.stdout.split(/\r?\n/).filter(Boolean).map((l) => {
      const p = l.split('\x1f');
      return { hash: p[0] || '', author: p[1] || '', date: p[2] || '', subject: p[3] || '' };
    })
    : [];
  const remotes = getRemotes(root);
  const github = (remotes.find((r) => /origin/i.test(r.name) && r.github) || remotes.find((r) => r.github) || {}).github || null;
  const tagR = runGit(root, ['describe', '--tags', '--abbrev=0'], { timeout: 2500 });
  const stashR = runGit(root, ['stash', 'list'], { timeout: 2500 });
  const stashCount = stashR.ok && stashR.stdout ? stashR.stdout.split(/\r?\n/).filter(Boolean).length : 0;
  const gitDirR = runGit(root, ['rev-parse', '--absolute-git-dir'], { timeout: 2500 });
  const gitDir = gitDirR.ok ? gitDirR.stdout.trim() : path.join(root, '.git');
  let state = '';
  try {
    if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))) state = 'merge';
    else if (fs.existsSync(path.join(gitDir, 'rebase-merge')) || fs.existsSync(path.join(gitDir, 'rebase-apply'))) state = 'rebase';
    else if (fs.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) state = 'cherry-pick';
    else if (fs.existsSync(path.join(gitDir, 'REVERT_HEAD'))) state = 'revert';
    else if (fs.existsSync(path.join(gitDir, 'BISECT_LOG'))) state = 'bisect';
  } catch (_e) { /* ignore */ }
  const conflictCount = parsed.conflicted.length;
  const staged = parsed.staged.slice(0, 60);
  const modified = parsed.modified.slice(0, 60);
  const untracked = parsed.untracked.slice(0, 60);
  return {
    repo: true,
    root,
    branch: parsed.branch,
    detached: parsed.detached,
    upstream: parsed.upstream || '',
    ahead: parsed.ahead,
    behind: parsed.behind,
    state: state || undefined,
    staged,
    modified,
    untracked,
    conflicted: parsed.conflicted.slice(0, 60),
    dirty_total: parsed.staged.length + parsed.modified.length + parsed.untracked.length + conflictCount,
    recent_commits: recentCommits,
    remotes,
    github: github || undefined,
    latest_tag: tagR.ok ? tagR.stdout.trim() : '',
    stash_count: stashCount,
    gh_cli: hasGhCli(),
    note: '只读状态快照；提交用 git_commit（高风险会弹审批），push/PR 需用户明确确认。',
  };
}

function getContextText(cwd) {
  try {
    if (!cwd || !fs.existsSync(path.join(cwd, '.git'))) return '';
    const st = getStatus(cwd);
    if (!st.repo || st.error) return '';
    const parts = [];
    parts.push(`分支 ${st.branch}${st.detached ? '（detached HEAD）' : ''}${st.upstream ? ` → ${st.upstream}` : ''}${(st.ahead || st.behind) ? `（${st.ahead ? '↑' + st.ahead : ''}${st.behind ? (st.ahead ? ' ' : '') + '↓' + st.behind : ''}）` : ''}`);
    if (st.dirty_total) {
      const chips = [];
      if (st.staged.length) chips.push(`暂存 ${st.staged.length}`);
      if (st.modified.length) chips.push(`修改 ${st.modified.length}`);
      if (st.untracked.length) chips.push(`未跟踪 ${st.untracked.length}`);
      if (st.conflicted.length) chips.push(`冲突 ${st.conflicted.length}`);
      parts.push(`未提交：${chips.join(' / ')}`);
    } else parts.push('工作区干净');
    if (st.state) parts.push(`进行中操作：${st.state}`);
    if (st.recent_commits && st.recent_commits[0]) parts.push(`最近提交：${st.recent_commits[0].hash} ${String(st.recent_commits[0].subject).slice(0, 70)}`);
    if (st.github) parts.push(`GitHub：${st.github.slug}${st.gh_cli ? '' : '（gh CLI 未安装）'}`);
    else if (st.remotes && st.remotes[0]) parts.push(`远程：${st.remotes[0].name} ${st.remotes[0].url}`);
    return `# 当前 Git 状态（自动）\n${parts.join(' · ')}\n提示：改代码前可用 git_status / git_diff 查看现状；提交用 git_commit（需用户目标明确/安全检查）；push、建 PR 需用户明确要求。`;
  } catch (_e) { return ''; }
}

function checkRef(ref) {
  const s = String(ref || '').trim();
  if (!s) return '';
  if (/^-/.test(s)) return '';
  if (!/^[A-Za-z0-9._/^~@{}-]+$/.test(s)) return '';
  return s;
}

function getDiff(cwd, opts) {
  if (!isGitRepo(cwd)) return { ok: false, repo: false, error: '当前目录不是 Git 仓库' };
  const a = opts || {};
  const target = String(a.target || 'working');
  let base;
  if (target === 'working') base = ['diff', '--no-color'];
  else if (target === 'staged') base = ['diff', '--cached', '--no-color'];
  else if (target === 'all') {
    const hasHead = runGit(cwd, ['rev-parse', '--verify', 'HEAD'], { timeout: 2500 }).ok;
    base = hasHead ? ['diff', 'HEAD', '--no-color'] : ['diff', '--no-color'];
  } else if (target === 'last') {
    const hasPrev = runGit(cwd, ['rev-parse', '--verify', 'HEAD~1'], { timeout: 2500 }).ok;
    if (!hasPrev) return { ok: false, repo: true, error: '当前仓库只有一个提交（或浅克隆），没有 HEAD~1 可对比', hint: '可用 git_status 查看最近提交，或 git_diff target=working/staged。' };
    base = ['diff', 'HEAD~1..HEAD', '--no-color'];
  } else {
    const ref = checkRef(target);
    if (!ref) return { ok: false, repo: true, error: 'target 参数不合法：可用 working / staged / all / last，或合法提交/分支引用（不能以 - 开头）' };
    base = ['diff', ref, '--no-color'];
  }
  let relPath = '';
  if (a.path) {
    const abs = path.resolve(cwd, String(a.path));
    const root = path.resolve(cwd);
    const norm = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
    if (norm(abs) !== norm(root) && !norm(abs).startsWith(norm(root) + path.sep)) {
      return { ok: false, repo: true, error: 'path 超出工程目录' };
    }
    relPath = path.relative(root, abs).replace(/\\/g, '/') || '.';
  }
  const withPath = (args) => (relPath ? [...args, '--', relPath] : args);
  const statR = runGit(cwd, withPath([...base, '--stat']), { timeout: 6000 });
  const patchR = runGit(cwd, withPath(base), { timeout: 8000 });
  if (!patchR.ok) return { ok: false, repo: true, error: patchR.stderr || patchR.error || 'git diff 失败' };
  const lines = patchR.stdout ? patchR.stdout.split(/\r?\n/) : [];
  const maxLines = Math.max(20, Math.min(1500, Number(a.max_lines) || 500));
  const truncated = lines.length > maxLines;
  const patch = lines.slice(0, maxLines).join('\n');
  const files = (statR.stdout || '').split(/\r?\n/).map((l) => l.split('|')[0].trim()).filter((x) => x && !/files? changed/i.test(x));
  return {
    ok: true,
    repo: true,
    target,
    ...(relPath ? { path: relPath } : {}),
    files,
    file_count: files.length,
    lines: lines.length,
    truncated,
    stat: statR.stdout || '',
    patch,
    note: truncated ? `diff 过长已截断为前 ${maxLines} 行（共 ${lines.length} 行）；可指定 path 或使用 git_diff target=last 查看范围。` : '完整 diff。',
  };
}

function getStagedCheck(cwd) {
  const r = runGit(cwd, ['diff', '--cached', '--quiet'], { timeout: 4000 });
  return r.status === 1; // 1 = 有暂存改动
}

function commit(cwd, opts) {
  if (!isGitRepo(cwd)) return { ok: false, repo: false, error: '当前目录不是 Git 仓库，无法提交' };
  const a = opts || {};
  const message = String(a.message || '').trim();
  if (!message) return { ok: false, error: '缺少提交信息 message（请写清改了什么、为什么）' };
  if (message.length > 3000) return { ok: false, error: '提交信息过长（最多 3000 字符）' };
  const rootR = runGit(cwd, ['rev-parse', '--show-toplevel'], { timeout: 2500 });
  const root = path.resolve(rootR.ok ? rootR.stdout.trim() : cwd);
  const files = Array.isArray(a.files) ? a.files.map((x) => String(x || '').trim()).filter(Boolean) : [];
  if (a.dry_run) {
    return {
      ok: true, dry_run: true, root, message,
      would_stage_all: !!a.all, files,
      status: getStatus(root),
      note: '仅预览，不会暂存或提交。确认后用同样参数不带 dry_run 再调用。',
    };
  }
  if (a.all) {
    const add = runGit(root, ['add', '-A'], { timeout: 8000 });
    if (!add.ok) return { ok: false, error: add.stderr || add.error || 'git add -A 失败' };
  } else if (files.length) {
    const norm = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
    const safeFiles = [];
    for (const f of files) {
      const abs = path.resolve(root, f);
      if (norm(abs) !== norm(root) && !norm(abs).startsWith(norm(root) + path.sep)) {
        return { ok: false, error: `files 路径超出仓库范围: ${f}` };
      }
      safeFiles.push(path.relative(root, abs).replace(/\\/g, '/'));
    }
    const add = runGit(root, ['add', '--', ...safeFiles], { timeout: 8000 });
    if (!add.ok) return { ok: false, error: add.stderr || add.error || 'git add 失败' };
  }
  if (!getStagedCheck(root)) {
    return { ok: false, error: '没有已暂存的新改动：请用 files 指定文件、all=true 暂存全部，或先修改代码。' };
  }
  let authorCfg = [];
  if (authorResolver) {
    try {
      const au = authorResolver();
      if (au && au.name) authorCfg.push('-c', `user.name=${au.name}`);
      if (au && au.email) authorCfg.push('-c', `user.email=${au.email}`);
    } catch (_e) { authorCfg = []; }
  }
  const cm = runGit(root, [...authorCfg, 'commit', '-m', message], { timeout: 12000 });
  if (!cm.ok) return { ok: false, error: cm.stderr || cm.stdout || cm.error || 'git commit 失败' };
  const hashR = runGit(root, ['rev-parse', '--short', 'HEAD'], { timeout: 2500 });
  const statR = runGit(root, ['show', '--stat', '--format=%s', '--no-color', 'HEAD'], { timeout: 4000 });
  return {
    ok: true,
    hash: hashR.ok ? hashR.stdout.trim() : '',
    branch: getStatus(root).branch,
    summary: cm.stdout.split(/\r?\n/).filter(Boolean).slice(0, 3).join(' | '),
    stat: statR.ok ? statR.stdout.slice(0, 1200) : '',
    note: '已创建本地提交；未 push 到远程。推送/PR 需用户明确要求并由审批确认。',
  };
}

function repoNameFromUrl(url) {
  let s = String(url || '').trim().replace(/[\\/]+$/, '');
  s = s.replace(/\.git$/i, '');
  const parts = s.split(/[\\/:]/).filter(Boolean);
  return (parts[parts.length - 1] || 'repo').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
}

function cloneRepo(opts) {
  const a = opts || {};
  const url = String(a.url || '').trim();
  const rootDir = path.resolve(a.rootDir || process.cwd());
  if (!url) return Promise.resolve({ ok: false, error: '缺少仓库 URL（如 https://github.com/user/repo.git）' });
  if (/^-/.test(url) || /\s/.test(url)) return Promise.resolve({ ok: false, error: '仓库 URL 不合法（不能以 - 开头或包含空白）' });
  if (!/^(https?:\/\/|ssh:\/\/|git@[^:]+:|file:\/\/)/i.test(url) && !path.isAbsolute(url)) {
    return Promise.resolve({ ok: false, error: '仅支持 https://、ssh://、git@host:owner/repo、file:// 或本地绝对路径的 Git 仓库' });
  }
  const rawName = String(a.name || '').trim() ? String(a.name).trim() : repoNameFromUrl(url);
  const folder = rawName.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+$/, '').slice(0, 80) || 'repo';
  const target = path.join(rootDir, folder);
  try {
    fs.mkdirSync(rootDir, { recursive: true });
    if (fs.existsSync(target)) {
      let entries = [];
      try { entries = fs.readdirSync(target); } catch (_e) { entries = ['?']; }
      const onlyGit = entries.length === 0 || (entries.length === 1 && entries[0] === '.git');
      const complete = onlyGit && runGit(target, ['rev-parse', '--verify', 'HEAD'], { timeout: 8000 }).ok;
      if (!onlyGit) {
        return Promise.resolve({ ok: false, error: `目标目录已存在且包含其他文件：${target}；请换一个名称或先处理已有目录。`, dir: target });
      }
      if (complete) {
        return Promise.resolve({ ok: false, error: `目标目录已存在且是完整的 Git 仓库：${target}；请换一个名称或先处理已有目录。`, dir: target });
      }
      // 上一次克隆中断留下的不完整 .git，清理后允许重试
      fs.rmSync(target, { recursive: true, force: true });
    }
  } catch (e) {
    return Promise.resolve({ ok: false, error: `无法创建克隆目录: ${String(e && e.message ? e.message : e)}` });
  }
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (r) => {
      if (settled) return; settled = true;
      if (!r.ok) { try { fs.rmSync(target, { recursive: true, force: true }); } catch (_e) { /* ignore */ } }
      resolve(r);
    };
    try {
      const child = spawn('git', ['-c', 'core.quotepath=false', '-c', 'core.longpaths=true', 'clone', '--progress', '--', url, target], {
        cwd: rootDir, windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' },
      });
      const timer = setTimeout(() => {
        try {
          if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
          else child.kill('SIGKILL');
        } catch (_e) { try { child.kill(); } catch (_e2) { /* ignore */ } }
        finish({ ok: false, error: 'git clone 超时（15 分钟）；未完成的目录已清理，请检查网络/仓库地址或权限后重试。', dir: target });
      }, 900000);
      child.stdout.on('data', (d) => { out += String(d); if (out.length > 4000) out = out.slice(-4000); });
      child.stderr.on('data', (d) => { out += String(d); if (out.length > 4000) out = out.slice(-4000); });
      child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, error: '无法启动 git：' + String(e && e.message ? e.message : e) }); });
      child.on('close', (code) => {
        clearTimeout(timer);
        const okRepo = code === 0 && runGit(target, ['rev-parse', '--verify', 'HEAD'], { timeout: 8000 }).ok;
        if (okRepo) {
          finish({ ok: true, dir: target, rootDir, repo: folder, url, output: out.slice(-800) });
        } else if (code === 0) {
          finish({ ok: false, dir: target, error: '克隆进程结束但仓库不完整（可能被中断）；未完成目录已清理，请重试。' });
        } else {
          finish({ ok: false, dir: target, error: `git clone 失败（退出码 ${code}）：${out.trim().slice(-600) || '请检查网络、仓库地址或凭据'}` });
        }
      });
    } catch (e) {
      finish({ ok: false, error: '无法启动 git：' + String(e && e.message ? e.message : e) });
    }
  });
}

function remoteUrlFor(cwd, name) {
  const r = runGit(cwd, ['remote', 'get-url', name || 'origin'], { timeout: 2500 });
  return r.ok ? r.stdout.trim() : '';
}

function normPath(p) {
  let s = path.resolve(String(p || ''));
  try { s = fs.realpathSync.native(s); } catch (_e) { /* ignore */ }
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

/* 本地分支列表 */
function listBranches(cwd) {
  if (!isGitRepo(cwd)) return [];
  const r = runGit(cwd, ['branch', '--format=%(refname:short)%1f%(HEAD)'], { timeout: 4000 });
  if (!r.ok) return [];
  const out = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const p = line.split('\x1f');
    const name = (p[0] || '').trim();
    if (!name) continue;
    out.push({ name, current: (p[1] || '').trim() === '*' });
  }
  out.sort((a, b) => (a.current === b.current ? a.name.localeCompare(b.name) : (a.current ? -1 : 1)));
  return out.slice(0, 200);
}

/* git worktree 列表（porcelain 解析） */
function listWorktrees(cwd) {
  if (!isGitRepo(cwd)) return [];
  const r = runGit(cwd, ['worktree', 'list', '--porcelain'], { timeout: 5000 });
  if (!r.ok) return [];
  const list = [];
  let cur = null;
  const push = () => {
    if (!cur || !cur.path) return;
    cur.branch = cur.branch || '';
    cur.detached = !cur.branch;
    cur.prunable = cur.prunable || '';
    delete cur._br;
    list.push(cur);
    cur = null;
  };
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim()) { push(); continue; }
    if (line.startsWith('worktree ')) { push(); cur = { path: line.slice(9).trim() }; }
    else if (cur) {
      if (line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) { cur._br = line.slice(7).trim(); cur.branch = cur._br.replace(/^refs\/heads\//, ''); }
      else if (line.startsWith('detached')) cur.detached = true;
      else if (line.startsWith('bare')) cur.bare = true;
      else if (line.startsWith('prunable')) cur.prunable = line.slice(9).trim();
    }
  }
  push();
  return list;
}

function getWorkspaceInfo(cwd) {
  const status = getStatus(cwd);
  if (!status.repo || status.error) return { repo: false, error: status.error || '当前目录不是 Git 仓库' };
  const branches = listBranches(cwd);
  const worktrees = listWorktrees(cwd);
  const root = path.resolve(status.root);
  const mainRoot = worktrees.length ? path.resolve(worktrees[0].path) : root;
  const isWorktree = normPath(root) !== normPath(mainRoot);
  return {
    repo: true,
    root,
    mainRoot,
    isWorktree,
    branch: status.branch,
    branches,
    worktrees: worktrees.map((w) => ({ path: w.path, branch: w.branch || '', head: w.head || '', detached: !!w.detached, bare: !!w.bare, main: normPath(w.path) === normPath(mainRoot) })),
    dirty_total: status.dirty_total,
    ahead: status.ahead,
    behind: status.behind,
    github: status.github || null,
    gh_cli: status.gh_cli,
  };
}

function validBranchName(branch) {
  const b = String(branch || '').trim();
  if (!b || b.length > 120 || /^-/.test(b) || /\s/.test(b)) return '';
  const r = runGit(process.cwd(), ['check-ref-format', '--branch', b], { timeout: 2000 });
  // 注意：check-ref-format 不需要在仓库里，未知 cwd 失败时退回保守正则
  if (r.ok) return b;
  if (r.status === 128 && !r.error) {
    return /^[A-Za-z0-9._/-]+$/.test(b) && !/\.\.|\.lock$|\/$/.test(b) ? b : '';
  }
  return /^[A-Za-z0-9._/-]+$/.test(b) && !/\.\.|\.lock$|\/$/.test(b) ? b : '';
}

function switchBranch(cwd, branch) {
  if (!isGitRepo(cwd)) return { ok: false, repo: false, error: '当前目录不是 Git 仓库' };
  const b = validBranchName(branch);
  if (!b) return { ok: false, error: '分支名不合法（不能以 - 开头，不能包含空白/非法字符）' };
  const exists = runGit(cwd, ['rev-parse', '--verify', `refs/heads/${b}`], { timeout: 2500 }).ok;
  if (!exists) return { ok: false, error: `本地分支不存在：${b}` };
  const r = runGit(cwd, ['switch', b], { timeout: 12000 });
  if (!r.ok) {
    return { ok: false, error: `切换分支失败：${r.stderr || r.stdout || r.error || '可能有未提交改动与目标分支冲突，请先处理工作区'}` };
  }
  return { ok: true, branch: b, output: (r.stdout || r.stderr || '').slice(0, 400), status: getStatus(cwd), workspace: getWorkspaceInfo(cwd) };
}

function createBranch(cwd, name) {
  if (!isGitRepo(cwd)) return { ok: false, repo: false, error: '当前目录不是 Git 仓库' };
  const b = validBranchName(name);
  if (!b) return { ok: false, error: '分支名不合法（建议使用 feat/xxx、fix/xxx，不能含空格或以 - 开头）' };
  const exists = runGit(cwd, ['rev-parse', '--verify', `refs/heads/${b}`], { timeout: 2500 }).ok;
  if (exists) return { ok: false, error: `分支已存在：${b}` };
  const r = runGit(cwd, ['switch', '-c', b], { timeout: 12000 });
  if (!r.ok) return { ok: false, error: `创建分支失败：${r.stderr || r.stdout || r.error || '未知错误'}` };
  return { ok: true, branch: b, output: (r.stdout || r.stderr || '').slice(0, 400), status: getStatus(cwd), workspace: getWorkspaceInfo(cwd) };
}

/** 为指定分支创建/复用 git worktree；返回 worktree 目录路径（不自动打开工程） */
function ensureWorktree(cwd, branch, rootDir) {
  if (!isGitRepo(cwd)) return { ok: false, repo: false, error: '当前目录不是 Git 仓库' };
  const b = validBranchName(branch || getStatus(cwd).branch);
  if (!b) return { ok: false, error: '分支名不合法' };
  const info = getWorkspaceInfo(cwd);
  const existing = info.worktrees.find((w) => w.branch === b && !w.bare);
  if (existing) return { ok: true, dir: existing.path, branch: b, existing: true };
  if (!rootDir) return { ok: false, error: '缺少 worktree 存放目录' };
  const repoName = (path.basename(info.mainRoot) || 'repo').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40);
  const branchSafe = b.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
  const target = path.join(rootDir, repoName, branchSafe);
  if (fs.existsSync(target)) {
    return { ok: false, error: `worktree 目录已存在但不是该分支：${target}` };
  }
  try { fs.mkdirSync(path.dirname(target), { recursive: true }); } catch (e) { return { ok: false, error: '无法创建 worktree 目录: ' + String(e && e.message ? e.message : e) }; }
  const r = runGit(info.mainRoot, ['worktree', 'add', target, b], { timeout: 30000 });
  if (!r.ok) return { ok: false, error: `创建 worktree 失败：${r.stderr || r.stdout || r.error || '该分支可能已在其他 worktree 中检出'}` };
  return { ok: true, dir: target, branch: b, existing: false, workspace: getWorkspaceInfo(target) };
}

module.exports = {
  runGit, isGitRepo, parseGithubUrl, hasGhCli, parseStatusOutput, getStatus, getContextText,
  getDiff, commit, cloneRepo, repoNameFromUrl, remoteUrlFor, setAuthorResolver,
  listBranches, listWorktrees, getWorkspaceInfo, switchBranch, createBranch, ensureWorktree, validBranchName,
};
