import React, { useEffect, useMemo, useState } from 'react';
import type { AccountView, GithubPrefs, GithubProjectRemote, GithubRepo, ProjectProfile } from '../lib/types';
import { IconGit, IconRefresh, IconFolder, IconExternal, IconCheck, IconAlert, IconPlus, IconSearch, IconBox } from './Icons';

function sanitizeRepoName(name: string): string {
  return String(name || '').replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'embedded-project';
}
function fmtDate(s?: string): string {
  if (!s) return '';
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const now = Date.now();
  const diff = Math.max(0, now - t);
  if (diff < 3600000) return `${Math.max(1, Math.round(diff / 60000))} 分钟前`;
  if (diff < 86400000) return `${Math.round(diff / 3600000)} 小时前`;
  if (diff < 86400000 * 30) return `${Math.round(diff / 86400000)} 天前`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function GithubModal({ open, account, project, onChange, onClose, toast }: {
  open: boolean;
  account: AccountView | null;
  project: ProjectProfile | null;
  onChange: (a: AccountView | null) => void;
  onClose: () => void;
  toast: (m: string) => void;
}) {
  const [prefs, setPrefs] = useState<GithubPrefs | null>(null);
  const [defaultCloneDir, setDefaultCloneDir] = useState('');
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [repos, setRepos] = useState<GithubRepo[]>([]);
  const [repoQuery, setRepoQuery] = useState('');
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [repoErr, setRepoErr] = useState('');
  const [cloning, setCloning] = useState('');
  const [cloneProg, setCloneProg] = useState<{ fullName: string; phase: string; percent: number } | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPrivate, setNewPrivate] = useState(true);
  const [newInit, setNewInit] = useState(true);
  const [creating, setCreating] = useState(false);
  const [remote, setRemote] = useState<GithubProjectRemote | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [syncing, setSyncing] = useState<'' | 'push' | 'pull'>('');
  const [showPublish, setShowPublish] = useState(false);
  const [pubName, setPubName] = useState('');
  const [pubDesc, setPubDesc] = useState('');
  const [pubPrivate, setPubPrivate] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [busyLogout, setBusyLogout] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRepoQuery(''); setRepoErr(''); setShowCreate(false); setNewName(''); setNewDesc(''); setNewInit(true);
    setShowPublish(false); setSyncing(''); setRepoErr('');
    void loadPrefs();
    void loadRepos();
    void loadRemote();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    void loadRemote();
  }, [project?.dir]);

  useEffect(() => {
    if (!open) return;
    const off = window.api.githubOnCloneProgress?.((p) => {
      if (!p) return;
      setCloneProg({
        fullName: String(p.fullName || ''),
        phase: String(p.phase || '克隆中'),
        percent: Math.max(0, Math.min(100, Number(p.percent) || 0)),
      });
    });
    return () => { if (typeof off === 'function') off(); };
  }, [open]);

  if (!open) return null;

  async function loadPrefs() {
    try {
      const r = await window.api.githubPrefsGet();
      if (r && r.ok && r.prefs) { setPrefs(r.prefs); setDefaultCloneDir(r.defaultCloneDir || ''); setNewPrivate(r.prefs.defaultPrivate !== false); setPubPrivate(r.prefs.defaultPrivate !== false); }
    } catch (_e) { /* ignore */ }
  }
  async function savePrefs(patch?: Partial<GithubPrefs>) {
    const next = { ...(prefs as GithubPrefs), ...(patch || {}) };
    if (!next) return;
    setSavingPrefs(true);
    try {
      const r = await window.api.githubPrefsSet(next);
      if (r && r.ok && r.prefs) { setPrefs(r.prefs); toast('账号专属配置已保存'); }
      else toast((r && r.error) || '保存失败');
    } finally { setSavingPrefs(false); }
  }
  async function pickCloneDir() {
    const r = await window.api.githubPickCloneDir();
    if (r && r.ok && r.dir) { setPrefs((p) => (p ? { ...p, cloneDir: r.dir! } : p)); toast('已选择目录（记得点保存）'); }
  }
  async function loadRepos() {
    setLoadingRepos(true); setRepoErr('');
    try {
      const r = await window.api.githubListRepos();
      if (r && r.ok) setRepos(r.repos || []);
      else setRepoErr((r && r.error) || '读取仓库列表失败');
    } catch (e: any) { setRepoErr(String(e && e.message ? e.message : e)); }
    finally { setLoadingRepos(false); }
  }
  async function loadRemote() {
    setLoadingRemote(true);
    try {
      const r = await window.api.githubProjectRemote();
      setRemote(r || null);
      if (r && r.ok && r.repo && r.hasOrigin && !r.isGithub) { /* 非 GitHub 远程，仅展示 */ }
      if (r && r.ok && r.repo && !r.hasOrigin && project) setPubName((v) => v || sanitizeRepoName(project.name));
    } catch (_e) { setRemote(null); }
    finally { setLoadingRemote(false); }
  }
  async function createRepo() {
    if (!newName.trim()) { toast('请填写仓库名'); return; }
    setCreating(true);
    try {
      const r = await window.api.githubCreateRepo({ name: newName.trim(), description: newDesc.trim(), private: newPrivate, autoInit: newInit });
      if (r && r.ok && r.repo) {
        toast(`已创建仓库 ${r.repo.fullName}（${r.repo.private ? '私有' : '公开'}）`);
        setShowCreate(false); setNewName(''); setNewDesc('');
        await loadRepos();
      } else toast((r && r.error) || '创建仓库失败');
    } finally { setCreating(false); }
  }
  async function cloneRepo(repo: GithubRepo) {
    setCloning(repo.fullName);
    setCloneProg({ fullName: repo.fullName, phase: '准备克隆', percent: 0 });
    try {
      const r = await window.api.githubClone({ fullName: repo.fullName, name: repo.name });
      if (r && r.ok) {
        toast(`已克隆 ${repo.fullName} 到 ${r.dir || ''}${r.opened ? ' 并打开' : ''}`);
        onClose();
      } else toast((r && r.error) || '克隆失败');
    } finally { setCloning(''); setCloneProg(null); }
  }
  async function doPublish() {
    const name = (pubName.trim() || sanitizeRepoName(project?.name || 'embedded-project'));
    setPublishing(true);
    try {
      const r = await window.api.githubPublishProject({ name, description: pubDesc.trim(), private: pubPrivate });
      if (r && r.ok) {
        toast(`已发布到 GitHub：${r.repo?.fullName || name}${r.branch ? `（分支 ${r.branch}）` : ''}`);
        setShowPublish(false);
        await Promise.all([loadRemote(), loadRepos()]);
      } else toast((r && r.error) || '发布失败');
    } finally { setPublishing(false); }
  }
  async function doSync(mode: 'push' | 'pull') {
    setSyncing(mode);
    try {
      const r = mode === 'push' ? await window.api.githubPush(remote?.branch) : await window.api.githubPull();
      if (r && r.ok) { toast(mode === 'push' ? '已推送到 GitHub' : ((r as any).output || '已从 GitHub 拉取')); await loadRemote(); }
      else toast((r && r.error) || (mode === 'push' ? '推送失败' : '拉取失败'));
    } finally { setSyncing(''); }
  }
  async function logout() {
    setBusyLogout(true);
    try {
      const r = await window.api.accountLogout();
      if (r && r.account) onChange(r.account);
      toast('已退出 GitHub 账号'); onClose();
    } finally { setBusyLogout(false); }
  }

  const filteredRepos = useMemo(() => {
    const q = repoQuery.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((x) => x.fullName.toLowerCase().includes(q) || (x.description || '').toLowerCase().includes(q) || (x.language || '').toLowerCase().includes(q));
  }, [repos, repoQuery]);

  const connected = !!account?.connected;
  const remoteGithub = !!(remote && remote.ok && remote.repo && remote.hasOrigin && remote.isGithub);
  const remoteNotGit = !!(remote && remote.ok && remote.repo === false);
  const remoteNoOrigin = !!(remote && remote.ok && remote.repo && !remote.hasOrigin);
  const remoteOther = !!(remote && remote.ok && remote.repo && remote.hasOrigin && !remote.isGithub);

  return (
    <div className="fixed inset-0 z-[70] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => onClose()}>
      <div className="w-[860px] max-w-[95vw] max-h-[88vh] overflow-y-auto scroll-area rounded-[18px] bg-white border border-black/[0.08] shadow-float p-5 event-enter" onClick={(e) => e.stopPropagation()}>
        {/* 头部 */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 rounded-[12px] bg-black text-white flex items-center justify-center shrink-0"><IconGit size={18} /></span>
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold">GitHub 中心</h3>
              <p className="mt-0.5 text-[11px] text-subink leading-relaxed">登录后可直接管理远程仓库、克隆并打开工程、发布/同步当前项目，并按账号保存专属配置。</p>
            </div>
          </div>
          <button className="btn-soft !px-3 !py-1.5 shrink-0" onClick={onClose}>关闭</button>
        </div>

        {!connected ? (
          <div className="mt-5 rounded-[14px] border border-dashed border-black/[0.1] px-4 py-8 text-center text-[12px] text-subink">
            尚未登录 GitHub。请先关闭此窗口，在侧栏点击「登录 GitHub」完成登录。
          </div>
        ) : (
          <>
            {/* 账号卡 */}
            <div className="mt-4 rounded-[14px] border border-black/[0.07] bg-[#fafafa] p-3 flex items-center gap-3">
              {account!.avatarUrl ? <img src={account!.avatarUrl} alt="" className="w-10 h-10 rounded-full border border-black/10 object-cover shrink-0" /> : <span className="w-10 h-10 rounded-full bg-black text-white flex items-center justify-center text-[14px] font-semibold shrink-0">{(account!.login || 'G').slice(0, 1).toUpperCase()}</span>}
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold truncate flex items-center gap-2">{account!.name || account!.login}<span className="chip bg-[#34c759]/10 text-[#1d8f3f] !text-[9px]"><IconCheck size={8} />已登录</span></div>
                <div className="text-[10.5px] text-subink font-mono truncate">@{account!.login}{account!.email ? ` · ${account!.email}` : ''}</div>
              </div>
              <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void window.api.accountOpenExternal(account!.htmlUrl || `https://github.com/${account!.login}`)}><IconExternal size={10} />GitHub 主页</button>
              <button className="btn-ghost !py-1 !px-2 !text-[10.5px] text-bad hover:text-bad" onClick={() => void logout()} disabled={busyLogout}>退出登录</button>
            </div>

            {/* 我的仓库 */}
            <section className="mt-4 rounded-[14px] border border-black/[0.07] bg-[#fbfbfd] p-3.5">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-7 h-7 rounded-[8px] bg-accent/10 text-accent flex items-center justify-center shrink-0"><IconBox size={14} /></span>
                  <div>
                    <div className="text-[12.5px] font-semibold">我的远程仓库</div>
                    <div className="text-[10px] text-subink/65">显示你有权限的仓库（最近更新优先，最多 100 个）；克隆会自动使用当前账号 Token，不会把 Token 写入本地配置。</div>
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1.5 shrink-0">
                  <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void loadRepos()} disabled={loadingRepos}><IconRefresh size={11} />{loadingRepos ? '刷新中…' : '刷新'}</button>
                  <button className="btn-primary !py-1.5 !px-2.5 !text-[11px]" onClick={() => setShowCreate((v) => !v)}><IconPlus size={11} />新建仓库</button>
                </div>
              </div>

              {showCreate && (
                <div className="mt-2.5 rounded-[11px] border border-black/[0.07] bg-white p-3 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
                    <div>
                      <div className="field-label">仓库名 *</div>
                      <input className="field font-mono !text-[11px]" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="如 my-stm32-project" disabled={creating} />
                    </div>
                    <div>
                      <div className="field-label">描述（可选）</div>
                      <input className="field !text-[11px]" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="简短说明这个仓库" disabled={creating} />
                    </div>
                  </div>
                  <div className="flex items-center gap-4 flex-wrap text-[10.5px] text-subink">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" className="accent-accent" checked={newPrivate} onChange={(e) => setNewPrivate(e.target.checked)} disabled={creating} />私有仓库</label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" className="accent-accent" checked={newInit} onChange={(e) => setNewInit(e.target.checked)} disabled={creating} />初始化 README（推荐，便于直接克隆）</label>
                    <button className="btn-primary !py-1.5 !px-3 !text-[11px] ml-auto" onClick={() => void createRepo()} disabled={creating || !newName.trim()}>{creating ? '创建中…' : '创建仓库'}</button>
                  </div>
                </div>
              )}

              <div className="mt-2.5 flex items-center gap-1.5">
                <div className="relative flex-1 min-w-0">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subink/45"><IconSearch size={12} /></span>
                  <input value={repoQuery} onChange={(e) => setRepoQuery(e.target.value)} placeholder="筛选仓库名 / 描述 / 语言…"
                    className="h-7 w-full rounded-lg border border-black/[0.07] bg-white pl-7 pr-2.5 text-[11px] outline-none focus:border-accent/40 placeholder:text-subink/45" />
                </div>
                <span className="text-[10px] text-subink/55 shrink-0">{filteredRepos.length} / {repos.length}</span>
              </div>

              {repoErr && <div className="mt-2 text-[10.5px] text-bad">{repoErr}</div>}
              {cloning && cloneProg && cloneProg.fullName === cloning && (
                <div className="mt-2 rounded-[10px] border border-accent/15 bg-accent/[0.05] px-3 py-2 text-[10.5px] text-accent flex items-center gap-2">
                  <span className="spinner shrink-0" />
                  <span className="flex-1 min-w-0 truncate">正在克隆 {cloning} · {cloneProg.phase} {cloneProg.percent}%</span>
                  <span className="w-24 h-1.5 rounded-full bg-accent/15 overflow-hidden shrink-0"><span className="block h-full bg-accent transition-all" style={{ width: `${Math.max(4, cloneProg.percent)}%` }} /></span>
                </div>
              )}
              {loadingRepos && repos.length === 0 ? (
                <div className="py-5 text-[11px] text-subink flex items-center gap-1.5"><span className="spinner" />读取仓库列表…</div>
              ) : filteredRepos.length === 0 ? (
                <div className="mt-2 rounded-[10px] border border-dashed border-black/[0.1] px-3 py-4 text-[10.5px] text-subink text-center">
                  {repos.length === 0 ? '还没有仓库（或 Token 缺少 repo 权限）。可点右上角「新建仓库」。' : '没有匹配的仓库'}
                </div>
              ) : (
                <div className="mt-2 max-h-[230px] overflow-y-auto scroll-area divide-y divide-black/[0.045] rounded-[10px] bg-white border border-black/[0.055]">
                  {filteredRepos.map((repo) => (
                    <div key={repo.id} className="px-3 py-2 flex items-center gap-2.5">
                      <span className="w-7 h-7 rounded-[8px] bg-black/[0.04] text-subink flex items-center justify-center shrink-0"><IconGit size={13} /></span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11.5px] font-semibold truncate" title={repo.fullName}>{repo.fullName}</span>
                          <span className={`chip !text-[8.5px] !py-0 ${repo.private ? 'bg-[#ff9f0a]/12 text-[#9a5b00]' : 'bg-[#34c759]/10 text-[#1d8f3f]'}`}>{repo.private ? '私有' : '公开'}</span>
                          {repo.fork && <span className="chip !text-[8.5px] !py-0 bg-black/[0.05] text-subink">Fork</span>}
                          {repo.archived && <span className="chip !text-[8.5px] !py-0 bg-black/[0.05] text-subink">已归档</span>}
                        </div>
                        {repo.description && <div className="text-[10px] text-subink truncate" title={repo.description}>{repo.description}</div>}
                        <div className="mt-0.5 text-[9.5px] text-subink/55 flex items-center gap-2.5 flex-wrap">
                          {repo.language && <span>{repo.language}</span>}
                          {repo.stars > 0 && <span>★ {repo.stars}</span>}
                          {repo.updatedAt && <span>更新于 {fmtDate(repo.updatedAt)}</span>}
                          <span className="font-mono opacity-70">{repo.defaultBranch}</span>
                        </div>
                      </div>
                      <button className="btn-primary !py-1 !px-2.5 !text-[10.5px] shrink-0" onClick={() => void cloneRepo(repo)} disabled={!!cloning}>
                        {cloning === repo.fullName ? (cloneProg && cloneProg.fullName === repo.fullName ? `克隆中 ${cloneProg.percent}%` : '克隆中…') : '克隆并打开'}
                      </button>
                      <button className="btn-ghost !py-1 !px-2 !text-[10.5px] shrink-0" title="在浏览器打开" onClick={() => void window.api.accountOpenExternal(repo.htmlUrl)}><IconExternal size={10} /></button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 当前工程远程仓库 */}
            <section className="mt-3 rounded-[14px] border border-black/[0.07] bg-[#fbfbfd] p-3.5">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-[8px] bg-[#34c759]/12 text-[#1d8f3f] flex items-center justify-center shrink-0"><IconFolder size={14} /></span>
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold">当前工程 · GitHub 远程仓库</div>
                  <div className="text-[10px] text-subink/65 truncate">{project ? `${project.name} · ${project.dir}` : '尚未打开工程'}</div>
                </div>
                {project && <button className="btn-ghost !py-1 !px-2 !text-[10.5px] ml-auto shrink-0" onClick={() => void loadRemote()} disabled={loadingRemote}><IconRefresh size={11} />{loadingRemote ? '检测中…' : '刷新'}</button>}
              </div>

              {!project ? (
                <div className="mt-2 text-[10.5px] text-subink/70">打开工程后可在这里关联 / 发布 / 推送 / 拉取 GitHub 仓库。</div>
              ) : loadingRemote && !remote ? (
                <div className="mt-2 text-[11px] text-subink flex items-center gap-1.5"><span className="spinner" />检测远程仓库…</div>
              ) : remoteNotGit ? (
                <div className="mt-2 text-[10.5px] text-subink leading-relaxed">当前工程还不是 Git 仓库。可在工程目录执行 <span className="font-mono">git init</span> 并完成首次提交后再来发布到 GitHub。</div>
              ) : remoteNoOrigin ? (
                <div className="mt-2">
                  {!showPublish ? (
                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="text-[10.5px] text-subink flex-1 min-w-[200px] leading-relaxed">当前本地仓库尚未关联 GitHub 远程。可以把整个工程发布为一个新的 GitHub 仓库（自动创建仓库 + 添加 origin + 推送当前分支）。</div>
                      <button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => { setShowPublish(true); setPubName((v) => v || sanitizeRepoName(project.name)); setPubPrivate(prefs ? prefs.defaultPrivate : true); }}><IconGit size={11} />发布当前工程到 GitHub</button>
                    </div>
                  ) : (
                    <div className="mt-2 rounded-[11px] border border-black/[0.07] bg-white p-3 space-y-2">
                      <div className="text-[11.5px] font-semibold">发布当前工程到 GitHub</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <div className="field-label">新仓库名 *</div>
                          <input className="field font-mono !text-[11px]" value={pubName} onChange={(e) => setPubName(e.target.value)} placeholder="如 stm32-led" disabled={publishing} />
                        </div>
                        <div>
                          <div className="field-label">描述（可选）</div>
                          <input className="field !text-[11px]" value={pubDesc} onChange={(e) => setPubDesc(e.target.value)} placeholder="仓库描述" disabled={publishing} />
                        </div>
                      </div>
                      <div className="flex items-center gap-3 flex-wrap text-[10.5px] text-subink">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer"><input type="checkbox" className="accent-accent" checked={pubPrivate} onChange={(e) => setPubPrivate(e.target.checked)} disabled={publishing} />私有仓库</label>
                        <span className="text-[9.5px] text-subink/55">要求当前仓库至少有一次本地提交；失败会自动回滚 origin。</span>
                        <div className="ml-auto flex items-center gap-1.5">
                          <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => setShowPublish(false)} disabled={publishing}>取消</button>
                          <button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => void doPublish()} disabled={publishing || !pubName.trim()}>{publishing ? '发布中…' : '创建仓库并推送'}</button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : remoteGithub ? (
                <div className="mt-2.5 rounded-[11px] bg-white border border-black/[0.06] p-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[12.5px] font-semibold">{remote!.fullName}</span>
                    {remote!.private === true && <span className="chip !text-[9px] bg-[#ff9f0a]/12 text-[#9a5b00]">私有</span>}
                    {remote!.private === false && <span className="chip !text-[9px] bg-[#34c759]/10 text-[#1d8f3f]">公开</span>}
                    <span className="chip !text-[9px] bg-accent/10 text-accent font-mono">分支 {remote!.branch || 'HEAD'}</span>
                    {!!remote!.dirty && <span className="chip !text-[9px] bg-[#ff9f0a]/12 text-[#9a5b00]">{remote!.dirty} 个未提交改动</span>}
                    {remote!.ahead ? <span className="chip !text-[9px] bg-black/[0.05] text-subink">待推送 {remote!.ahead}</span> : null}
                    {remote!.behind ? <span className="chip !text-[9px] bg-black/[0.05] text-subink">待拉取 {remote!.behind}</span> : null}
                  </div>
                  {remote!.description && <div className="mt-1 text-[10.5px] text-subink">{remote!.description}</div>}
                  {remote!.metaOk === false && <div className="mt-1 text-[9.5px] text-[#9a5b00] flex items-center gap-1"><IconAlert size={10} />未能读取仓库详情（Token 可能缺少 repo 权限），推送/拉取仍可尝试。</div>}
                  <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                    <button className="btn-primary !py-1.5 !px-3 !text-[11px]" onClick={() => void doSync('push')} disabled={!!syncing}>{syncing === 'push' ? '推送中…' : '推送到 GitHub'}</button>
                    <button className="btn-soft !py-1.5 !px-3 !text-[11px]" onClick={() => void doSync('pull')} disabled={!!syncing}>{syncing === 'pull' ? '拉取中…' : '从 GitHub 拉取'}</button>
                    <button className="btn-ghost !py-1.5 !px-2.5 !text-[11px]" onClick={() => void window.api.accountOpenExternal(remote!.htmlUrl || '')}><IconExternal size={10} />在 GitHub 打开</button>
                    <span className="ml-auto text-[9.5px] text-subink/55">推送仅推送当前分支{remote!.hasUpstream ? '（已设置 upstream）' : '（首次推送会自动 -u origin）'}</span>
                  </div>
                </div>
              ) : remoteOther ? (
                <div className="mt-2 text-[10.5px] text-subink leading-relaxed break-all">当前 origin 不是 GitHub 地址：<span className="font-mono">{remote!.remoteUrl}</span>。可在终端调整 remote。</div>
              ) : null}
            </section>

            {/* 账号专属配置 */}
            <section className="mt-3 rounded-[14px] border border-black/[0.07] bg-[#fbfbfd] p-3.5">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-[8px] bg-[#af52de]/10 text-[#8944ab] flex items-center justify-center shrink-0"><IconGit size={14} /></span>
                <div>
                  <div className="text-[12.5px] font-semibold">账号专属配置 <span className="text-[10px] font-normal text-subink/60">仅对 @{account!.login} 生效</span></div>
                  <div className="text-[10px] text-subink/65">配置保存在本机账号数据中，按 GitHub 账号隔离；换账号自动切换。</div>
                </div>
              </div>
              {prefs && (
                <div className="mt-2.5 space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <div className="field-label">Git 提交署名（user.name）</div>
                      <input className="field !text-[11px]" value={prefs.gitName} onChange={(e) => setPrefs({ ...prefs, gitName: e.target.value })} placeholder="如 Kitty Coder" disabled={savingPrefs} />
                    </div>
                    <div>
                      <div className="field-label">Git 提交邮箱（user.email）</div>
                      <input className="field font-mono !text-[11px]" value={prefs.gitEmail} onChange={(e) => setPrefs({ ...prefs, gitEmail: e.target.value })} placeholder="you@example.com" disabled={savingPrefs} />
                    </div>
                  </div>
                  <div>
                    <div className="field-label">默认克隆目录</div>
                    <div className="flex items-center gap-1.5">
                      <input className="field font-mono !text-[11px]" value={prefs.cloneDir} onChange={(e) => setPrefs({ ...prefs, cloneDir: e.target.value })} placeholder={defaultCloneDir} disabled={savingPrefs} />
                      <button className="btn-soft !py-1.5 !px-2.5 !text-[11px] shrink-0" onClick={() => void pickCloneDir()} disabled={savingPrefs}><IconFolder size={11} />选择…</button>
                    </div>
                    <div className="mt-1 text-[9.5px] text-subink/55">「克隆并打开」会把仓库克隆到该目录；默认 {defaultCloneDir || '文档/KittyBroProjects'}。</div>
                  </div>
                  <div className="flex items-center gap-3 flex-wrap">
                    <label className="inline-flex items-center gap-1.5 text-[10.5px] text-subink cursor-pointer"><input type="checkbox" className="accent-accent" checked={prefs.defaultPrivate} onChange={(e) => setPrefs({ ...prefs, defaultPrivate: e.target.checked })} disabled={savingPrefs} />新建 / 发布仓库默认私有</label>
                    <span className="text-[9.5px] text-subink/55">提交署名会用于 KittyBro 发起的 git 提交。</span>
                    <button className="btn-primary !py-1.5 !px-3 !text-[11px] ml-auto" onClick={() => void savePrefs()} disabled={savingPrefs}>{savingPrefs ? '保存中…' : '保存账号配置'}</button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
        <div className="mt-4 flex items-center justify-end gap-2">
          <button className="btn-soft !px-3.5 !py-1.5" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
