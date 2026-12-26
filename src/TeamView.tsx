import { useState } from "react";
import { api } from "./api";
import type { RoleTemplate, TeamMember, TeamView as TeamData } from "./types";

const EMOJIS = ["🐱", "🧑‍💻", "🛠️", "🧪", "🐞", "📐", "📋", "🧭", "🤖", "🦊", "🐺", "🛰️"];
const ACCENTS = ["#59e3ba", "#7aa7ff", "#d5b3ff", "#f2c879", "#f4a4a4", "#8fe0e8", "#bdccdc"];

export function MemberAvatar({ member, size = 32 }: { member?: TeamMember | null; size?: number }) {
  const style = { width: size, height: size, background: `${member?.accent || "#59e3ba"}22`, borderColor: `${member?.accent || "#59e3ba"}55` };
  if (member?.avatarDataUrl) return <span className="member-avatar image" style={style}><img src={member.avatarDataUrl} alt="" /></span>;
  return <span className="member-avatar" style={style}>{member?.avatarEmoji || (member?.displayName || "A").slice(0, 1).toUpperCase()}</span>;
}

function MemberIdentityModal({ member, onClose, onSaved }: { member: TeamMember; onClose: () => void; onSaved: () => Promise<void> | void }) {
  const [name, setName] = useState(member.displayName);
  const [emoji, setEmoji] = useState(member.avatarEmoji || "🤖");
  const [accent, setAccent] = useState(member.accent || "#59e3ba");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(member.avatarDataUrl || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pickImage(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError("请选择图片文件"); return; }
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(file);
    }).catch((e) => { setError(String(e)); return ""; });
    if (!data) return;
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("图片解析失败")); i.src = data;
    }).catch((e) => { setError(String(e)); return null; });
    if (!img) return;
    const canvas = document.createElement("canvas"); canvas.width = 128; canvas.height = 128;
    const ctx = canvas.getContext("2d"); if (!ctx) return;
    const side = Math.min(img.width, img.height);
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 128, 128);
    const url = canvas.toDataURL("image/jpeg", 0.84);
    if (url.length > 200_000) { setError("压缩后的头像仍过大，请选择更小的图片"); return; }
    setAvatarUrl(url); setError("");
  }
  async function save() {
    setBusy(true); setError("");
    try {
      await api.updateMemberIdentity({ memberId: member.id, displayName: name, avatarEmoji: avatarUrl ? null : emoji, avatarDataUrl: avatarUrl, accent });
      await onSaved(); onClose();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="modal team-modal">
      <div className="modal-head"><div><div className="section-kicker">MEMBER IDENTITY</div><h2>编辑成员形象</h2></div><button className="icon-btn" onClick={onClose}>×</button></div>
      <div className="identity-preview"><MemberAvatar member={{ ...member, displayName: name, avatarEmoji: avatarUrl ? null : emoji, avatarDataUrl: avatarUrl, accent }} size={64} /><div><b>{name || "未命名成员"}</b><small>{member.tool} · {member.roleTitle || "团队成员"}</small></div></div>
      <label>显示名<input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="团队内唯一的显示名" /></label>
      <div className="form-label">Emoji 头像或图片</div>
      <div className="emoji-row">{EMOJIS.map((e) => <button type="button" key={e} className={`emoji-btn ${!avatarUrl && emoji === e ? "active" : ""}`} onClick={() => { setEmoji(e); setAvatarUrl(null); }}>{e}</button>)}</div>
      <div className="identity-row"><div><div className="form-label">强调色</div><div className="color-row">{ACCENTS.map((c) => <button type="button" key={c} className={`color-dot ${accent === c ? "active" : ""}`} style={{ background: c }} onClick={() => setAccent(c)} aria-label={c} />)}</div></div><label className="upload-btn">上传头像图片<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => void pickImage(e.target.files?.[0])} /></label></div>
      {avatarUrl && <button type="button" className="ghost-btn small" onClick={() => setAvatarUrl(null)}>移除图片，改用 Emoji</button>}
      <div className="modal-note">显示名/头像仅用于识别；岗位、权限和工具来源由系统独立记录。即使 Agent 获得外观自改权限，也不能修改这些字段。</div>
      {error && <div className="inline-error">{error}</div>}
      <div className="modal-actions"><button className="ghost-btn" onClick={onClose}>取消</button><button className="primary-btn" disabled={busy || !name.trim()} onClick={() => void save()}>{busy ? "保存中…" : "保存形象"}</button></div>
    </div>
  </div>;
}

function RoleAgentModal({ role, occupant, team, onClose, onSaved, onInvite }: { role: RoleTemplate; occupant?: TeamMember; team: TeamData; onClose: () => void; onSaved: () => Promise<void> | void; onInvite: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const candidates = team.members.filter((m) => !m.agentId.startsWith("builtin:") && m.id !== occupant?.id);
  async function choose(memberId: string) {
    setBusy(memberId); setError("");
    try { await api.replaceRoleAgent(role.id, memberId); await onSaved(); onClose(); }
    catch (e) { setError(String(e)); } finally { setBusy(null); }
  }
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="modal role-modal">
      <div className="modal-head"><div><div className="section-kicker">ROLE → APPLICANT · OWNER CONTROLLED</div><h2>应聘「{role.shortTitle}」</h2></div><button className="icon-btn" onClick={onClose}>×</button></div>
      <p className="role-help">岗位职责保持不变，只更换担任这个岗位的成员。每个 Agent 同时只担任一个岗位；你可以让待命 Agent 应聘，也可以把其他岗位的员工调到这里——原岗位会自动释放。当前总管需先由另一位 Agent 接任后才能调离。内置模板占位成员不会跨岗位复用。</p>
      {occupant && <div className="role-current"><span>当前担任</span><div><MemberAvatar member={occupant} size={36} /><b>{occupant.displayName}</b><em>{occupant.tool}</em></div></div>}
      <div className="role-options">{candidates.length === 0 && <div className="team-empty">暂无可用 Agent。请先招聘一个新 Agent，或把其他岗位的成员调到这个岗位。</div>}{candidates.map((m) => {
        const currentRole = m.roleId ? team.roles.find((r) => r.id === m.roleId) : null;
        const currentTitle = currentRole?.shortTitle || m.roleTitle || m.roleId || "";
        const isTransfer = !!m.roleId && m.roleId !== role.id;
        const blockedManager = m.roleId === "chief_of_staff" && role.id !== "chief_of_staff";
        return <button type="button" key={m.id} disabled={busy !== null || blockedManager} className="role-option candidate" onClick={() => choose(m.id)} title={blockedManager ? "当前总管需先由另一位 Agent 接任，才能调离总管岗位" : undefined}>
          <div className="candidate-row"><MemberAvatar member={m} size={34} /><div><b>{m.displayName}</b><small>{m.tool} · {m.connectionMode === "remote-copy" ? "外部自管，总管可自动派工" : m.agentId === "demo" ? "内置演示 Worker（只读）" : m.agentId === "claude-managed-write" ? "受管写入：仅 MCP 文件工具，强制限定在 worktree" : "本机只读适配器"}{isTransfer ? ` · 当前岗位：${currentTitle}` : " · 当前待命"}</small></div><span className="pill green">{busy === m.id ? "调岗中…" : blockedManager ? "总管需先接任" : isTransfer ? `从 ${currentTitle} 调岗` : "选为此岗位 Agent"}</span></div>
        </button>; })}</div>
      {error && <div className="inline-error">{error}</div>}
      <div className="modal-actions"><button className="ghost-btn" onClick={onInvite}>＋ 招聘新的已有 Agent</button><button className="ghost-btn" onClick={onClose}>取消</button></div>
    </div>
  </div>;
}

function FireAgentModal({ member, onClose, onFired }: { member: TeamMember; onClose: () => void; onFired: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function confirm() {
    setBusy(true); setError("");
    try { await api.removeMember(member.id); await onFired(); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
    <div className="modal team-modal fire-modal">
      <div className="modal-head"><div><div className="section-kicker">OFFBOARD · REVOKE ACCESS</div><h2>开除「{member.displayName}」？</h2></div><button className="icon-btn" disabled={busy} onClick={onClose}>×</button></div>
      <div className="fire-target"><MemberAvatar member={member} size={42} /><div><b>{member.displayName}</b><small>{member.tool} · {member.agentId}</small></div></div>
      <p className="role-help">开除后会撤销该 Agent 的招聘凭证、归档收件箱并移出团队；它担任的岗位会空缺，未完成任务不再路由给它。工程文件和历史日志不会被删除。此操作不可撤销。</p>
      {error && <div className="inline-error">{error}</div>}
      <div className="modal-actions"><button className="ghost-btn" disabled={busy} onClick={onClose}>取消</button><button className="primary-btn danger" disabled={busy} onClick={() => void confirm()}>{busy ? "正在办理离职…" : "确认开除"}</button></div>
    </div>
  </div>;
}

function NewRoleModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> | void }) {
  const [title, setTitle] = useState("");
  const [shortTitle, setShortTitle] = useState("");
  const [mission, setMission] = useState("");
  const [capabilities, setCapabilities] = useState("");
  const [outOfScope, setOutOfScope] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const split = (s: string) => s.split(/[\n,，]+/).map((v) => v.trim()).filter(Boolean);
  async function submit() {
    setBusy(true); setError("");
    try {
      await api.createRole({ title, shortTitle: shortTitle || title.slice(0, 12), mission, capabilities: split(capabilities), outOfScope: split(outOfScope) });
      await onSaved(); onClose();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="modal team-modal">
      <div className="modal-head"><div><div className="section-kicker">NEW POSITION · CUSTOM ROLE</div><h2>添加自定义岗位</h2></div><button className="icon-btn" onClick={onClose}>×</button></div>
      <p className="role-help">和内置岗位一样：有明确使命、能力标签和不负责/禁止事项。新岗位会先带一位内置模板占位成员，你可以在团队里让已招聘的真实 Agent 应聘该岗位。</p>
      <div className="form-grid"><label>岗位名称<input value={title} maxLength={40} onChange={(e) => setTitle(e.target.value)} placeholder="例如：低功耗 / 电源调优工程师" /></label><label>岗位简称<input value={shortTitle} maxLength={20} onChange={(e) => setShortTitle(e.target.value)} placeholder="例如：功耗调优" /></label></div>
      <label>岗位使命<textarea value={mission} maxLength={240} rows={2} onChange={(e) => setMission(e.target.value)} placeholder="这个岗位负责什么、对什么结果负责" /></label>
      <label>能力标签<span className="field-hint">每行或用逗号分隔，例如 power.measure、report.submit</span><textarea value={capabilities} rows={3} onChange={(e) => setCapabilities(e.target.value)} placeholder="project.read&#10;power.measure&#10;report.submit" /></label>
      <label>不负责 / 禁止事项<span className="field-hint">每行或用逗号分隔；用于岗位边界和后续能力约束</span><textarea value={outOfScope} rows={2} onChange={(e) => setOutOfScope(e.target.value)} placeholder="不得自行烧录&#10;不得放宽验收" /></label>
      {error && <div className="inline-error">{error}</div>}
      <div className="modal-actions"><button className="ghost-btn" onClick={onClose}>取消</button><button className="primary-btn" disabled={busy || !title.trim() || !mission.trim() || !split(capabilities).length} onClick={() => void submit()}>{busy ? "创建中…" : "创建岗位"}</button></div>
    </div>
  </div>;
}

export default function TeamView({ team, onRefresh, onInvite, onOpenManagerChat, onBack, hasProject, refreshAgents }: {
  team: TeamData; onRefresh: () => Promise<void> | void; onInvite: () => void;
  onOpenManagerChat: (member: TeamMember) => void; onBack: () => void; hasProject: boolean; refreshAgents: () => Promise<void> | void;
}) {
  const [editing, setEditing] = useState<TeamMember | null>(null);
  const [swappingRole, setSwappingRole] = useState<RoleTemplate | null>(null);
  const [addingRole, setAddingRole] = useState(false);
  const [firing, setFiring] = useState<TeamMember | null>(null);
  const [error, setError] = useState("");
  const occupantFor = (roleId: string) => team.members.find((m) => m.roleId === roleId);
  const manager = team.members.find((m) => m.id === team.managerMemberId) || null;
  const managerIsTemplate = !!manager?.agentId.startsWith("builtin:");
  const bench = team.members.filter((m) => m.connectionMode === "remote-copy" && !m.roleId && m.id !== team.managerMemberId);
  async function toggleSelf(member: TeamMember) {
    setError("");
    try { await api.setMemberSelfEdit(member.id, !member.selfEditIdentity); await onRefresh(); }
    catch (e) { setError(String(e)); }
  }
  return <main className="team-view">
    <div className="view-head"><div><div className="section-kicker">TEAM ROSTER · ONE POSITION ONE AGENT</div><h1>招聘与应聘</h1><p>每个岗位默认有一位内置成员，显示的就是完整班组。你决定哪个 Agent 担任哪个岗位、成员的名字与形象；新增岗位和内置岗位一样有使命、能力与边界。任务里叫哪些岗位，由总管决定。需要调岗时，打开目标岗位的“应聘”，选择其他岗位的员工即可，原岗位会自动释放。</p></div><div className="view-actions"><button className="primary-btn" onClick={() => setAddingRole(true)}>＋ 添加新岗位</button><button className="ghost-btn" onClick={onInvite}>招聘 Agent</button><button className="ghost-btn" onClick={onBack}>返回公司大厅</button></div></div>
    {manager ? <div className="manager-strip"><div className="manager-left"><MemberAvatar member={manager} size={46} /><div><div className="section-kicker">CHIEF OF STAFF · {manager.displayName}</div><b>{manager.roleTitle || "总管"}</b><small>{managerIsTemplate ? "当前是内置模板占位成员 · 请先让已招聘的真实 Agent 应聘总管岗位后才能开展总管协作" : `${manager.tool} · 你任命的总管，负责按需求调遣岗位`}</small></div></div><div className="manager-actions">{managerIsTemplate ? <span className="manager-warning">在下方总管卡片点击“应聘”</span> : <><span>在任务里与总管对接，总管选择参与岗位</span><button className="primary-btn" disabled={!hasProject} onClick={() => onOpenManagerChat(manager)}>与总管对话 →</button></>}</div></div> : <div className="manager-strip empty"><div className="manager-left"><div className="manager-empty-icon">?</div><div><b>总管岗位暂时空缺</b><small>每个内置岗位应有默认成员；请检查总管卡片。</small></div></div></div>}
    {error && <div className="inline-error">{error}</div>}
    {bench.length > 0 && <div className="talent-pool"><div className="talent-pool-head"><div><div className="section-kicker">TALENT POOL · 已招聘待命</div><b>谁可以来应聘？</b></div><span className="pill green">{bench.length} 位待命</span></div><div className="talent-list">{bench.map((m) => <div className="talent-row" key={m.id}><MemberAvatar member={m} size={34} /><div className="talent-copy"><b>{m.displayName}</b><small>{m.tool} · {m.agentId.replace("remote:", "")}</small></div><span className="member-state ready"><i />待命</span><button className="ghost-btn small danger" onClick={() => setFiring(m)}>开除</button></div>)}</div></div>}
    <div className="team-grid">{team.roles.map((role) => {
      const occupant = occupantFor(role.id);
      const isTemplate = !!occupant?.agentId.startsWith("builtin:");
      const isManager = role.id === "chief_of_staff";
      return <article className={`team-card role-card ${isManager ? "is-manager" : ""}`} key={role.id} data-role={role.id}>
        <div className="role-card-head"><div><div className="section-kicker">{role.custom ? "CUSTOM POSITION" : "BUILT-IN POSITION"}</div><h3>{role.shortTitle}</h3><small>{role.title}</small></div>{role.custom && <span className="pill amber">自定义</span>}{isManager && <span className="pill green">总管 · 唯一</span>}</div>
        <p className="role-mission">{role.mission}</p>
        <div className="role-caps">{role.capabilities.slice(0, 6).map((c) => <span key={c}>{c}</span>)}</div>
        <div className="role-divider" />
        <div className="occupant-row">{occupant ? <><MemberAvatar member={occupant} size={44} /><div className="occupant-info"><b>{occupant.displayName}</b><div className="team-chips"><span className={`tool-chip ${occupant.connectionMode === "remote-copy" ? "remote" : ""}`}>{occupant.tool}</span><span>{isTemplate ? "默认内置模板 · 等待真实 Agent 应聘" : occupant.connectionMode === "remote-copy" ? "外部自管 · 可自动派工" : "只读适配器"}</span></div></div><span className={`member-state ${occupant.status}`}><i />{isTemplate ? "占位" : "就绪"}</span></> : <span className="role-vacant">暂无成员 · 请应聘</span>}</div>
        {occupant && <div className="role-card-actions"><button className="ghost-btn small" onClick={() => setSwappingRole(role)}>应聘</button>{occupant.connectionMode === "remote-copy" && <button className="ghost-btn small danger" title="撤销招聘凭证并移出团队" onClick={() => setFiring(occupant)}>开除</button>}<button className="ghost-btn small" onClick={() => setEditing(occupant)}>编辑形象</button>{occupant.connectionMode === "remote-copy" && <label className="self-edit-toggle"><input type="checkbox" checked={occupant.selfEditIdentity} onChange={() => void toggleSelf(occupant)} /><span>允许自改外观</span></label>}{isManager && !isTemplate && <button className="primary-btn small" disabled={!hasProject} onClick={() => onOpenManagerChat(occupant)}>与总管对话 →</button>}</div>}
        {occupant?.connectionMode === "remote-copy" && occupant.selfEditIdentity && <div className="self-edit-hint">该 Agent 可用 <span className="mono">kittybro-agent identity</span> 提议新名字/头像；不能改岗位或权限。</div>}
      </article>;
    })}</div>
    {team.roles.length === 0 && <div className="team-empty">没有岗位，请点“添加新岗位”。</div>}
    <div className="contract-note"><IconShield /><div><b>岗位与调度边界（当前阶段）</b><p>每个岗位同一时间只有一位担任成员；默认内置模板成员只用于展示与占位，不会冒充真实模型。外部复制桥 Agent 仍由用户自己的进程运行，KittyBro 只做文件邮箱与行为契约；Claude「受管写入」适配器由 KittyBro 启动，关闭全部内置工具，仅开放 MCP 文件工具并由沙箱把路径限定在任务隔离 worktree。总管通过 <span className="mono">assign --write</span> 可把写任务派给受管写入成员；独立验证与大范围派工边界仍由 Core 校验。</p></div></div>
    {editing && <MemberIdentityModal member={editing} onClose={() => setEditing(null)} onSaved={async () => { await onRefresh(); await refreshAgents(); }} />}
    {swappingRole && <RoleAgentModal role={swappingRole} occupant={occupantFor(swappingRole.id)} team={team} onClose={() => setSwappingRole(null)} onSaved={async () => { await onRefresh(); await refreshAgents(); }} onInvite={onInvite} />}
    {addingRole && <NewRoleModal onClose={() => setAddingRole(false)} onSaved={async () => { await onRefresh(); }} />}
    {firing && <FireAgentModal member={firing} onClose={() => setFiring(null)} onFired={async () => { setFiring(null); await onRefresh(); await refreshAgents(); }} />}
  </main>;
}

function IconShield() {
  return <span className="team-shield">◈</span>;
}
