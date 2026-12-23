import React, { useEffect, useRef, useState } from 'react';
import type { AccountView } from '../lib/types';
import { IconGit, IconCheck, IconExternal, IconRefresh } from './Icons';

export default function AccountModal({ open, account, onChange, onClose, toast, onOpenGithub }: {
  open: boolean;
  account: AccountView | null;
  onChange: (a: AccountView | null) => void;
  onClose: () => void;
  toast: (m: string) => void;
  onOpenGithub?: () => void;
}) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [flow, setFlow] = useState<{ flowId: string; authUrl: string } | null>(null);
  const [devFlow, setDevFlow] = useState<{ flowId: string; user_code: string; verification_uri: string; expiresAt: number; interval: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [status, setStatus] = useState('');
  const [showSetup, setShowSetup] = useState(false);
  const [showOther, setShowOther] = useState(false);
  const [pat, setPat] = useState('');
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef(open);
  const webFlowRef = useRef('');
  useEffect(() => { openRef.current = open; }, [open]);

  useEffect(() => {
    if (!open) { stopPoll(); return; }
    setErr(''); setStatus(''); setFlow(null); setDevFlow(null); setPat(''); setClientSecret('');
    setShowSetup(false); setShowOther(false); webFlowRef.current = '';
    window.api.accountGet().then((r) => {
      if (r && r.ok && r.account) { onChange(r.account); setClientId(r.account.clientId || ''); }
    }).catch(() => {});
  }, [open]);
  useEffect(() => { setClientId(account?.clientId || ''); }, [account?.clientId]);

  const stopPoll = () => { if (pollRef.current) { clearTimeout(pollRef.current); pollRef.current = null; } };
  useEffect(() => () => {
    stopPoll();
    if (webFlowRef.current) { void window.api.accountWebCancel(webFlowRef.current); webFlowRef.current = ''; }
  }, []);

  const cancelWeb = async () => {
    const fid = webFlowRef.current;
    stopPoll();
    if (fid) { webFlowRef.current = ''; await window.api.accountWebCancel(fid); }
    setFlow(null); setStatus('');
  };
  const startWebPoll = (flowId: string) => {
    stopPoll();
    const tick = async () => {
      const r = await window.api.accountWebPoll(flowId);
      if (!openRef.current) return;
      if (r && r.ok && r.account) {
        stopPoll(); webFlowRef.current = ''; setFlow(null); setStatus('');
        onChange(r.account); toast(`已登录 GitHub：@${r.account.login}`);
        return;
      }
      const st = r && r.status;
      if (st === 'pending') { pollRef.current = setTimeout(tick, 1000); return; }
      stopPoll(); webFlowRef.current = ''; setFlow(null); setStatus('');
      setErr((r && r.error) || 'GitHub 授权失败或已过期');
    };
    pollRef.current = setTimeout(tick, 1000);
  };
  const startWeb = async () => {
    setErr(''); setStatus(''); setBusy(true);
    try {
      const r = await window.api.accountWebStart();
      if (!r || !r.ok) { setErr((r && r.error) || '无法启动 GitHub 登录'); return false; }
      webFlowRef.current = r.flowId || '';
      setFlow({ flowId: r.flowId || '', authUrl: r.authUrl || '' });
      setStatus('已在浏览器中打开 GitHub 授权页：点击 Continue / Authorize 授权，完成后会自动登录。');
      startWebPoll(r.flowId || '');
      return true;
    } finally { setBusy(false); }
  };
  const saveAndLogin = async () => {
    setErr('');
    if (!clientId.trim() || !clientSecret.trim()) { setErr('请填写 Client ID 和 Client Secret（两者都在 GitHub OAuth App 设置页里）'); setShowSetup(true); return; }
    setBusy(true);
    try {
      const s = await window.api.accountSetOAuth(clientId.trim(), clientSecret.trim());
      if (!s || !s.ok) { setErr((s && s.error) || '保存 OAuth 配置失败'); return; }
      if (s.account) onChange(s.account);
      setClientSecret('');
    } finally { setBusy(false); }
    await startWeb();
  };
  // 普通用户默认使用 Device Flow（设备验证码，内置公开 Client ID，无需配置 OAuth App / Secret）
  const onPrimary = async () => {
    await startDevice();
  };

  // 设备码登录（兜底方式）
  const startDevicePoll = (flowId: string, intervalMs: number) => {
    stopPoll();
    const tick = async () => {
      const r = await window.api.accountGithubPoll(flowId);
      if (!openRef.current) return;
      if (r && r.ok && r.account) {
        stopPoll(); setDevFlow(null); setStatus('');
        onChange(r.account); toast(`已登录 GitHub：@${r.account.login}`);
        return;
      }
      const st = r && r.status;
      if (st === 'pending') { pollRef.current = setTimeout(tick, Math.max(5, Number(r && r.interval) || intervalMs / 1000) * 1000); return; }
      stopPoll(); setDevFlow(null); setStatus('');
      setErr((r && r.error) || 'GitHub 授权失败或已过期');
    };
    pollRef.current = setTimeout(tick, Math.max(5, intervalMs));
  };
  const startDevice = async () => {
    setErr(''); setStatus(''); setBusy(true);
    try {
      if (clientId.trim() && clientId.trim() !== (account?.clientId || '')) {
        const s = await window.api.accountSetClientId(clientId.trim());
        if (!s || !s.ok) { setErr((s && s.error) || 'Client ID 保存失败'); return; }
        if (s.account) onChange(s.account);
      }
      const r = await window.api.accountGithubStart();
      if (!r || !r.ok) { setErr((r && r.error) || '无法启动 GitHub Device Flow'); return; }
      const f = { flowId: r.flowId!, user_code: r.user_code!, verification_uri: r.verification_uri || 'https://github.com/login/device', expiresAt: Date.now() + (r.expires_in || 900) * 1000, interval: Math.max(5, Number(r.interval) || 5) };
      setDevFlow(f);
      setStatus('已打开 GitHub 设备授权页；输入下面的验证码并确认授权。');
      await window.api.accountOpenExternal(f.verification_uri);
      startDevicePoll(f.flowId, f.interval * 1000);
    } finally { setBusy(false); }
  };
  const cancelDevice = async () => {
    if (devFlow) await window.api.accountGithubCancel(devFlow.flowId);
    stopPoll(); setDevFlow(null); setStatus('');
  };
  const loginPat = async () => {
    setErr(''); setBusy(true);
    try {
      const r = await window.api.accountLoginPat(pat.trim());
      if (!r || !r.ok) { setErr((r && r.error) || 'Token 登录失败'); return; }
      if (r.account) onChange(r.account);
      setPat(''); toast(`已登录 GitHub：@${r.account?.login || ''}`);
    } finally { setBusy(false); }
  };
  const logout = async () => {
    const r = await window.api.accountLogout();
    if (r && r.account) onChange(r.account);
    toast('已退出 GitHub 账号');
  };
  const refresh = async () => {
    setBusy(true);
    try {
      const r = await window.api.accountRefresh();
      if (!r || !r.ok) { setErr((r && r.error) || '刷新失败'); return; }
      if (r.account) onChange(r.account); toast('已刷新 GitHub 资料');
    } finally { setBusy(false); }
  };

  if (!open) return null;
  const authMethodText = account?.authMethod === 'pat' ? 'Personal Access Token' : account?.authMethod === 'oauth' ? 'GitHub 网页授权' : 'GitHub Device Flow';
  const waiting = !!(flow || devFlow);
  return (
    <div className="fixed inset-0 z-[70] bg-black/25 backdrop-blur-[2px] flex items-center justify-center" onClick={() => { if (!waiting) onClose(); }}>
      <div className="w-[540px] max-w-[94vw] max-h-[86vh] overflow-y-auto scroll-area rounded-[18px] bg-white border border-black/[0.08] shadow-float p-5 event-enter" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <span className="w-10 h-10 rounded-[12px] bg-black text-white flex items-center justify-center shrink-0"><IconGit size={18} /></span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold">KittyBro 账号</h3>
            <p className="mt-0.5 text-[11.5px] text-subink leading-relaxed">使用 GitHub 账号登录本机，不需要自建账号服务器。账号与 Token 只保存在本机，界面只显示脱敏资料。</p>
          </div>
        </div>

        {account?.connected ? (
          <div className="mt-4">
            <div className="rounded-[14px] border border-black/[0.07] bg-[#fafafa] p-3.5 flex items-center gap-3">
              {account.avatarUrl ? <img src={account.avatarUrl} alt="" className="w-12 h-12 rounded-full border border-black/10 object-cover shrink-0" /> : <span className="w-12 h-12 rounded-full bg-black text-white flex items-center justify-center text-[16px] font-semibold shrink-0">{(account.login || 'G').slice(0, 1).toUpperCase()}</span>}
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-semibold truncate">{account.name || account.login}</div>
                <div className="text-[11px] text-subink font-mono truncate">@{account.login}{account.authMethod ? ` · ${authMethodText}` : ''}</div>
                {account.email && <div className="text-[10.5px] text-subink/70 truncate">{account.email}</div>}
              </div>
              <span className="chip bg-[#34c759]/10 text-[#1d8f3f] shrink-0"><IconCheck size={9} />已登录</span>
            </div>
            <div className="mt-3 flex items-center gap-2 flex-wrap">
              <button className="btn-soft !py-1.5 !px-3 !text-[11.5px]" onClick={() => void refresh()} disabled={busy}><IconRefresh size={11} />刷新资料</button>
              <button className="btn-ghost !py-1.5 !px-3 !text-[11.5px]" onClick={() => void window.api.accountOpenExternal(account.htmlUrl || `https://github.com/${account.login}`)}><IconExternal size={11} />打开 GitHub 主页</button>
              <button className="btn-danger !py-1.5 !px-3 !text-[11.5px] ml-auto" onClick={() => void logout()} disabled={busy}>退出登录</button>
            </div>
            <div className="mt-2 text-[10px] text-subink/60">当前相关功能：GitHub 克隆、Git 提交记录归属与后续云端同步都可沿用此账号；本地不保存密码。</div>
            {onOpenGithub && (
              <button className="btn-primary w-full mt-3 !py-2 !text-[12px]" onClick={onOpenGithub}>
                <IconGit size={13} />打开 GitHub 中心（仓库管理 / 账号专属配置）
              </button>
            )}
          </div>
        ) : (
          <div className="mt-4">
            {/* 主登录按钮：Device Flow（设备验证码，一键打开 GitHub 授权页） */}
            <button
              className="w-full h-12 rounded-[12px] bg-[#1d1d1f] hover:bg-black text-white flex items-center justify-center gap-2 text-[14px] font-semibold transition-colors shadow-[0_4px_14px_rgba(0,0,0,0.18)] disabled:opacity-60"
              disabled={busy || waiting}
              onClick={() => void onPrimary()}
            >
              <IconGit size={17} /> {devFlow ? '等待 GitHub 授权…' : flow ? '等待浏览器授权…' : '使用 GitHub 登录'}
            </button>
            <div className="mt-2 flex items-center justify-center gap-1.5 text-[10.5px] text-subink/70 text-center">
              <span className="w-3.5 h-3.5 rounded-[4px] bg-accent/10 text-accent inline-flex items-center justify-center text-[9px] font-bold shrink-0">i</span>
              {account?.lastLogin
                ? <>你上次使用 GitHub 登录（<span className="font-medium">@{account.lastLogin.login}</span>）</>
                : '点击后打开 GitHub 设备授权页并生成 8 位验证码，输入确认即可登录，无需配置 OAuth App 或 Secret'}
            </div>

            {/* 等待网页授权 */}
            {flow && (
              <div className="mt-3 rounded-[14px] border border-accent/25 bg-accent/[0.04] p-3.5 text-center">
                <div className="flex items-center justify-center gap-2 text-[12px] text-accent font-medium"><span className="spinner" />正在等待浏览器中完成 GitHub 授权…</div>
                <div className="mt-1.5 text-[10.5px] text-subink leading-relaxed">浏览器里应显示 GitHub 授权页面（Continue / Authorize）。授权完成后这里会自动登录，无需输入验证码。</div>
                <div className="mt-2 flex items-center justify-center gap-2 flex-wrap">
                  <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]" onClick={() => void window.api.accountOpenExternal(flow.authUrl)}><IconExternal size={10} />重新打开 GitHub 授权页</button>
                  <button className="btn-ghost !py-1 !px-2.5 !text-[10.5px]" onClick={() => void cancelWeb()}>取消登录</button>
                </div>
              </div>
            )}

            {!flow && !devFlow && (
              <div className="mt-2.5 rounded-[10px] border border-black/[0.06] bg-black/[0.025] px-2.5 py-1.5 text-[10px] text-subink/75 leading-relaxed text-center">
                Device Flow 使用 GitHub 官方设备授权：账号与 Token 只保存在本机；登录后可管理远程仓库、克隆/推送/拉取，并作为 Git 提交署名来源。
              </div>
            )}

            {!flow && !devFlow && (
              <button className="mt-3 w-full text-center text-[10.5px] text-subink/60 hover:text-ink" onClick={() => setShowSetup((v) => !v)}>
                {showSetup ? '收起高级登录设置' : '高级：自建 OAuth App / Personal Access Token'}
              </button>
            )}

            {showSetup && !flow && !devFlow && (
              <div className="mt-2 space-y-3">
                <div className="rounded-[14px] border border-black/[0.07] bg-[#fafafa] p-3.5">
                  <div className="text-[12px] font-semibold flex items-center justify-between gap-2">
                    <span>高级：自建 OAuth App 网页登录（可选）</span>
                    <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void window.api.accountOpenExternal('https://github.com/settings/developers')}><IconExternal size={10} />去创建 OAuth App</button>
                  </div>
                  <ol className="mt-2 text-[10.5px] text-subink/85 leading-relaxed list-decimal pl-4 space-y-1">
                    <li>点右上角「去创建 OAuth App」→ <b>New OAuth App</b>，Application name 随便填（如 KittyBro），Homepage URL 随便填。</li>
                    <li><b>Authorization callback URL 必须填：</b><span className="font-mono text-ink/85 select-text">http://127.0.0.1:53682/callback</span>，然后 Register application。</li>
                    <li>复制 <b>Client ID</b>，点 <b>Generate a new client secret</b> 生成并复制 <b>Client Secret</b>，填到下面保存。</li>
                  </ol>
                  <div className="mt-2.5 space-y-1.5">
                    <input className="field font-mono !text-[11px]" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Client ID（如 Ov23li...）" autoComplete="off" />
                    <input className="field font-mono !text-[11px]" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder={account?.hasClientSecret ? 'Client Secret 已保存（留空保持不变；重新填写则覆盖）' : 'Client Secret（GitHub 生成的 40 位字符）'} autoComplete="off" />
                  </div>
                  <div className="mt-2 flex items-center gap-2 flex-wrap">
                    <button className="btn-primary !py-1.5 !px-3 !text-[11.5px]" onClick={() => void saveAndLogin()} disabled={busy || !clientId.trim() || (!clientSecret.trim() && !account?.hasClientSecret)}>
                      <IconGit size={11} />保存并打开 GitHub 授权页
                    </button>
                    <span className="text-[9.5px] text-subink/60">凭据只保存在本机，Client Secret 用系统安全存储加密，不会上传任何服务器。</span>
                  </div>
                </div>

                <div className="rounded-[14px] border border-black/[0.07] bg-[#fafafa] p-3.5">
                  <button className="text-[12px] font-semibold w-full text-left flex items-center justify-between" onClick={() => setShowOther((v) => !v)}>
                    <span>Personal Access Token（备选登录方式）</span>
                    <span className="text-subink/60 text-[10px]">{showOther ? '收起' : '展开'}</span>
                  </button>
                  {showOther && (
                    <div className="mt-2 space-y-2.5">
                      <div>
                        <div className="text-[10.5px] text-subink/75 leading-relaxed">Personal Access Token：在 GitHub → Settings → Developer settings → Personal access tokens 创建（read:user；私有仓库勾选 repo）。</div>
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <input className="field font-mono !text-[11px]" type="password" value={pat} onChange={(e) => setPat(e.target.value)} placeholder="ghp_... 或 github_pat_..." autoComplete="off" />
                          <button className="btn-primary !py-1.5 !px-3 !text-[11px] shrink-0" onClick={() => void loginPat()} disabled={busy || !pat.trim()}>{busy ? '验证中…' : '验证并登录'}</button>
                        </div>
                      </div>
                      <div className="pt-2 border-t border-black/[0.06]">
                        <div className="text-[10.5px] text-subink/75 leading-relaxed">也可以指定自定义 Client ID 使用 Device Flow（需在该 OAuth App 勾选 Enable Device Flow）；留空则使用 KittyBro 内置公开 Client ID。</div>
                        <button className="btn-soft !py-1.5 !px-2.5 !text-[11px] mt-1.5" onClick={() => void startDevice()} disabled={busy || !clientId.trim()}>使用自定义 Client ID 进行 Device Flow 登录</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {devFlow && (
              <div className="mt-3 rounded-[14px] border border-accent/25 bg-accent/[0.04] p-3.5 text-center">
                <div className="text-[11px] text-subink">在 GitHub 授权页输入此验证码：</div>
                <div className="mt-1.5 flex items-center justify-center gap-2 flex-wrap">
                  <span className="text-[24px] font-semibold tracking-[0.14em] font-mono text-accent select-text">{devFlow.user_code}</span>
                  <button className="btn-soft !py-1 !px-2 !text-[10.5px]" onClick={() => { void navigator.clipboard.writeText(devFlow.user_code); toast('验证码已复制'); }}>复制</button>
                  <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" onClick={() => void window.api.accountOpenExternal(devFlow.verification_uri)}><IconExternal size={10} />打开授权页</button>
                </div>
                <button className="btn-ghost !py-1 !px-2 !text-[10.5px] mt-1" onClick={() => void cancelDevice()}>取消登录</button>
              </div>
            )}
            {status && <div className="mt-2 text-[11px] text-accent text-center leading-relaxed">{status}</div>}
            {err && <div className="mt-2 text-[11px] text-bad leading-relaxed break-all">{err}</div>}
          </div>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <button className="btn-soft !px-3.5 !py-1.5" onClick={() => { if (waiting) return; stopPoll(); onClose(); }} disabled={waiting}>关闭</button>
        </div>
      </div>
    </div>
  );
}
