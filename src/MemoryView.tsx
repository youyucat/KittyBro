import { useEffect, useState } from "react";
import { api } from "./api";
import Markdown from "./Markdown";

type Block = { id: number; scope: string; label: string; content: string; chars: number; charsLimit: number; version: number; updatedAt: number; updatedBy: string };
type Thread = { id: string; scope: string; projectKey: string; board: string; title: string; body: string; excerpt?: string; status: string; author: string; tags: string[]; sourceKind?: string | null; sourceRef?: string | null; acceptedReplyId?: number | null; acceptedFactId?: string | null; pinned?: boolean; essence?: boolean; originProject?: string | null; replyCount?: number; factCount?: number; createdAt: number; updatedAt: number };
type Reply = { id: number; author: string; body: string; evidenceRefs: unknown[]; createdAt: number };
type Fact = { id: string; scope: string; threadId?: string | null; board?: string | null; mcu?: string | null; conditions: unknown; subject: string; predicate: string; value: string; title: string; details: string; status: string; confidence: string; validFrom: number; validTo?: number | null; originProject?: string | null; supersededBy?: string | null; evidence?: Array<{ kind: string; ref: string; note?: string }>; evidenceCount?: number; createdAt: number; updatedAt: number; createdBy: string; verifiedBy?: string | null; verifiedAt?: number | null };
type Detail = { thread: Thread; replies: Reply[]; facts: Fact[] };
type BlockProposal = { id: number; scope: string; label: string; content: string; chars: number; charsLimit: number; baseVersion: number; currentVersion: number; currentContent: string; versionChanged: boolean; reason: string; evidenceRefs: unknown[]; proposedBy: string; status: string; createdAt: number };

const BOARDS: Record<string, string> = { general: "工程总吧", fault: "故障急诊室", board: "板级与芯片", toolchain: "构建与工具链", experience: "经验踩坑", decision: "决策 ADR" };
const STATUS: Record<string, string> = { open: "待讨论", discussing: "讨论中", draft: "AI/自动草稿", solved: "已解决", archived: "已归档" };
const BLOCK_LABELS: Record<string, string> = { user_profile: "用户长期偏好", project_core: "工程核心记忆" };
function blockLabel(label: string) { return BLOCK_LABELS[label] || (label.startsWith("role:") ? `岗位便签 ${label.slice(5)}` : label); }
function fmtTime(ts: number) { return ts ? new Date(ts).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""; }
function parseEvidence(text: string): Array<{ kind: string; ref: string }> {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const m = line.match(/^(file|task|commit|verdict|capture|url|note|post|doc):\s*(.+)$/i);
    return m ? { kind: m[1].toLowerCase(), ref: m[2] } : { kind: "ref", ref: line };
  });
}
type RoleOption = { id: string; title?: string; shortTitle?: string };

export default function MemoryView({ projectRoot, projectName }: { projectRoot: string; projectName: string }) {
  const [scope, setScope] = useState<"project" | "team">("project");
  const [board, setBoard] = useState("");
  const [query, setQuery] = useState("");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [newBoard, setNewBoard] = useState("fault");
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [newTags, setNewTags] = useState("");
  const [replyBody, setReplyBody] = useState("");
  const [replyEvidence, setReplyEvidence] = useState("");
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promoteTitle, setPromoteTitle] = useState("");
  const [promoteBody, setPromoteBody] = useState("");
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [rolePick, setRolePick] = useState("");
  const [proposals, setProposals] = useState<BlockProposal[]>([]);

  async function loadBlocks() {
    try {
      const r = await api.memoryCall("blocks", { root: projectRoot });
      const list = (r.blocks || []) as Block[];
      setBlocks(list);
      setDrafts(Object.fromEntries(list.map((b) => [b.label, b.content])));
    } catch (e) { setError(String(e)); }
  }
  async function loadThreads() {
    try {
      const r = await api.memoryCall("list_threads", { root: projectRoot, scope, board: board || undefined, query: query || undefined });
      setThreads((r.threads || []) as Thread[]);
    } catch (e) { setError(String(e)); }
  }
  async function loadProposals() {
    try {
      const r = await api.memoryCall("block_proposals", { root: projectRoot });
      setProposals((r.proposals || []) as BlockProposal[]);
    } catch (e) { setError(String(e)); }
  }
  async function openThread(id: string) {
    try {
      const r = await api.memoryCall("get_thread", { thread_id: id });
      setDetail({ thread: r.thread as Thread, replies: (r.replies || []) as Reply[], facts: (r.facts || []) as Fact[] });
      setError(""); setNotice("");
    } catch (e) { setError(String(e)); }
  }
  useEffect(() => { void loadBlocks(); void loadProposals(); }, [projectRoot]);
  useEffect(() => { api.listTeam().then((t) => setRoles((t.roles || []) as RoleOption[])).catch(() => undefined); }, [projectRoot]);
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api.memoryCall("list_threads", { root: projectRoot, scope, board: board || undefined, query: query || undefined }).then((r) => {
        if (!cancelled) setThreads((r.threads || []) as Thread[]);
      }).catch((e) => { if (!cancelled) setError(String(e)); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [projectRoot, scope, board, query]);

  async function mutate(action: string, args: Record<string, unknown>, okMessage: string): Promise<Record<string, any> | null> {
    setError(""); setNotice("");
    try {
      const r = await api.memoryCall(action, { root: projectRoot, ...args });
      setNotice(okMessage);
      return r;
    } catch (e) { setError(String(e)); return null; }
  }
  async function refreshCurrent(threadId?: string) { await loadThreads(); if (threadId) await openThread(threadId); }
  async function saveBlock(label: string) {
    const r = await mutate("set_block", { label, content: drafts[label] || "" }, "已保存工作记忆；当前会话快照保持不变，新会话生效。");
    if (r) { const list = (r.blocks || []) as Block[]; setBlocks(list); setDrafts(Object.fromEntries(list.map((b) => [b.label, b.content]))); await loadProposals(); }
  }
  async function acceptProposal(id: number) {
    const r = await mutate("accept_block_proposal", { proposal_id: id }, "已采纳 AI 提议，工作记忆 blocks 已更新；当前会话快照保持不变，新会话生效。");
    if (r) { const list = (r.blocks || []) as Block[]; setBlocks(list); setDrafts(Object.fromEntries(list.map((b) => [b.label, b.content]))); await loadProposals(); }
  }
  async function rejectProposal(id: number) {
    const r = await mutate("reject_block_proposal", { proposal_id: id }, "已拒绝该 AI 提议；blocks 未改变。");
    if (r) await loadProposals();
  }
  async function createThread() {
    if (!newTitle.trim()) { setError("请填写帖子标题"); return; }
    const r = await mutate("create_thread", { scope: "project", board: newBoard, title: newTitle, body: newBody, tags: newTags.split(/[,，]/).map((s) => s.trim()).filter(Boolean) }, "帖子已发布到本工程吧。");
    if (r) { setNewOpen(false); setNewTitle(""); setNewBody(""); setNewTags(""); setScope("project"); await loadThreads(); await openThread((r.thread as Thread).id); }
  }
  async function sendReply(id: string) {
    if (!replyBody.trim()) { setError("回复内容不能为空"); return; }
    const r = await mutate("reply", { thread_id: id, body: replyBody, evidence_refs: parseEvidence(replyEvidence) }, "回复已发布。");
    if (r) { setReplyBody(""); setReplyEvidence(""); await refreshCurrent(id); }
  }
  async function acceptReply(id: string, reply: Reply) {
    const r = await mutate("accept_reply", { thread_id: id, reply_id: reply.id }, "已结帖并生成 verified 事实，保留证据引用；后续可作为已验证记忆检索。");
    if (r) await refreshCurrent(id);
  }
  async function verifyFact(factId: string, threadId: string) {
    const r = await mutate("verify_fact", { fact_id: factId }, "事实已标记为 verified（high confidence）。");
    if (r) await refreshCurrent(threadId);
  }
  async function promote(threadId: string) {
    const r = await mutate("promote_thread", { thread_id: threadId, title: promoteTitle, body: promoteBody }, "已提升为团队公共技术吧帖子；来源工程已保留。");
    if (r) { setPromoteOpen(false); setScope("team"); setBoard(""); await loadThreads(); await openThread(String((r.thread as Thread).id)); }
  }
  async function addRoleBlock() {
    if (!rolePick) return;
    const label = `role:${rolePick}`;
    const r = await mutate("set_block", { label, content: "（填写该岗位的可复用工作便签；仅注入对应岗位会话）" }, "岗位便签已创建；只有对应岗位会话会注入它。");
    if (r) { setRolePick(""); const list = (r.blocks || []) as Block[]; setBlocks(list); setDrafts(Object.fromEntries(list.map((b) => [b.label, b.content]))); }
  }
  async function checkStale() {
    setError(""); setNotice("");
    try {
      const r = await api.memoryCall("stale_check", { root: projectRoot });
      const stale = (r.stale || []) as Array<{ title?: string; reason?: string }>;
      setNotice(`过期检查完成：检查 ${r.checked ?? 0} 条已验证事实，发现 ${stale.length} 条可能过期${stale.length ? "（已标记 stale 并退出默认检索：" + stale.slice(0, 3).map((x) => `${x.title || ""} — ${x.reason || ""}`).join("；") + "）" : ""}。`);
      if (current) await openThread(current.id); else await loadThreads();
    } catch (e) { setError(String(e)); }
  }

  const current = detail?.thread;
  return <div className="memory-view">
    <main className="memory-main">
      <header className="memory-head">
        <div><div className="section-kicker">PROJECT MEMORY · 工程吧</div><h1>{projectName} 工程吧</h1><p>项目记忆库：讨论沉淀为证据化事实。默认工程专属；只有人类审核后的内容进入公共技术吧。AI 与新会话只读取少量冻结工作记忆 + 按需检索。</p></div>
        <button className="primary-btn small" onClick={() => setNewOpen(true)}>+ 发帖</button>
      </header>
      <div className="memory-tabs">
        <div className="memory-scope"><button className={scope === "project" ? "active" : ""} onClick={() => { setScope("project"); setBoard(""); setDetail(null); }}>本工程吧</button><button className={scope === "team" ? "active" : ""} onClick={() => { setScope("team"); setBoard(""); setDetail(null); }}>公共技术吧</button></div>
        <div className="memory-boards"><button className={board === "" ? "active" : ""} onClick={() => setBoard("")}>全部</button>{Object.entries(BOARDS).map(([key, label]) => <button key={key} className={board === key ? "active" : ""} onClick={() => setBoard(key)}>{label}</button>)}</div>
      </div>
      <div className="memory-toolbar"><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索标题、正文、标签（SQLite FTS5 + 中文回退匹配）…" /><button className="ghost-btn small" title="核对 verified 事实的文件/commit 证据，变化则标 stale" onClick={() => void checkStale()}>检查过期证据</button><span className="memory-count">{threads.length} 帖</span></div>
      {notice && <div className="memory-notice">{notice}</div>}
      {error && <div className="inline-error">{error}</div>}

      {newOpen && <div className="memory-compose">
        <div className="memory-row"><select value={newBoard} onChange={(e) => setNewBoard(e.target.value)}>{Object.entries(BOARDS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="标题：例如 CAN 发送无波形" /></div>
        <textarea rows={5} value={newBody} onChange={(e) => setNewBody(e.target.value)} placeholder="正文（Markdown/纯文本）：症状、环境条件、尝试过什么、证据路径…" />
        <div className="memory-row"><input value={newTags} onChange={(e) => setNewTags(e.target.value)} placeholder="标签，逗号分隔，例如 CAN, STM32F407, RevB" /><button className="primary-btn small" onClick={() => void createThread()}>发布到本工程吧</button><button className="ghost-btn small" onClick={() => setNewOpen(false)}>取消</button></div>
      </div>}

      {current ? <div className="memory-thread-detail">
        <button className="memory-back" onClick={() => { setDetail(null); void loadThreads(); }}>← 返回帖子列表</button>
        <div className="memory-thread-op">
          <div className="memory-meta"><span className={`memory-status ${current.status}`}>{STATUS[current.status] || current.status}</span><span>{BOARDS[current.board] || current.board}</span><span>{current.scope === "team" ? "公共技术吧" : "本工程吧"}</span><span>{current.author}</span><span>{fmtTime(current.createdAt)}</span>{current.essence && <span className="memory-essence">精华</span>}</div>
          <h2>{current.title}</h2>
          <div className="memory-body"><Markdown text={current.body} projectRoot={projectRoot} /></div>
          <div className="memory-tags">{(current.tags || []).map((t) => <span key={t}>#{t}</span>)}{(current.sourceKind || current.sourceRef) && <span className="memory-source">来源 {current.sourceKind || "ref"}{current.sourceRef ? ` · ${current.sourceRef}` : ""}</span>}</div>
          {current.scope === "project" && <div className="memory-actions"><button className="ghost-btn small" onClick={() => { setPromoteTitle(`【通用】${current.title}`); setPromoteBody(current.body); setPromoteOpen(true); }}>提升为公共经验…</button><span className="memory-hint-inline">需人工去项目化：改标题/正文为通用条件与步骤。</span></div>}
          {promoteOpen && <div className="memory-compose promote"><div className="section-kicker">PROMOTE TO TEAM · 审核后跨工程复用</div><input value={promoteTitle} onChange={(e) => setPromoteTitle(e.target.value)} /><textarea rows={6} value={promoteBody} onChange={(e) => setPromoteBody(e.target.value)} /><div className="memory-row"><button className="primary-btn small" onClick={() => void promote(current.id)}>确认提升到公共技术吧</button><button className="ghost-btn small" onClick={() => setPromoteOpen(false)}>取消</button></div></div>}
        </div>
        {detail?.facts.length ? <div className="memory-facts"><div className="section-kicker">FACTS · 从帖子沉淀的结构化事实</div>{detail.facts.map((f) => <div className={`memory-fact ${f.status}`} key={f.id}><div className="memory-fact-head"><span className={`memory-status ${f.status}`}>{f.status}</span><b>{f.title}</b><span className="memory-fact-id">{f.id}</span></div><div className="memory-fact-value">{f.subject} · {f.predicate} = {f.value}</div><div className="memory-fact-meta">条件 {JSON.stringify(f.conditions || {})} · 置信度 {f.confidence}{f.validTo ? ` · 有效期至 ${fmtTime(f.validTo)}` : " · 当前有效"}{f.verifiedBy ? ` · verified by ${f.verifiedBy}` : ""}</div>{(f.evidence || []).length > 0 && <div className="memory-evidence">{(f.evidence || []).map((e, i) => <code key={i}>{e.kind}: {e.ref}</code>)}</div>}{f.status === "draft" && <div className="memory-actions"><button className="primary-btn small" onClick={() => void verifyFact(f.id, current.id)}>人工验证为 verified</button><span className="memory-hint-inline">要求至少一条证据；AI 不能自行验证。</span></div>}{f.status === "draft" && (f.evidence || []).length === 0 && <div className="memory-hint-inline warn">尚无证据引用：先回复补充 file/task/commit 等证据，再验证。</div>}</div>)}</div> : null}
        <div className="memory-replies"><div className="section-kicker">REPLIES · 讨论与证据</div>{detail?.replies.length === 0 && <div className="memory-empty">还没有回复。补充根因、修复步骤与证据；被采纳的回复会生成 verified 事实。</div>}{(detail?.replies || []).map((r) => <div className={`memory-reply ${current.acceptedReplyId === r.id ? "accepted" : ""}`} key={r.id}><div className="memory-meta"><b>{r.author}</b><span>{fmtTime(r.createdAt)}</span>{current.acceptedReplyId === r.id && <span className="memory-essence">已采纳答案</span>}</div><div className="memory-body"><Markdown text={r.body} projectRoot={projectRoot} /></div>{(r.evidenceRefs || []).length > 0 && <div className="memory-evidence">{r.evidenceRefs.map((e, i) => <code key={i}>{typeof e === "string" ? e : JSON.stringify(e)}</code>)}</div>}{!current.acceptedReplyId && <div className="memory-actions"><button className="ghost-btn small" onClick={() => void acceptReply(current.id, r)}>采纳为答案并生成已验证事实</button><span className="memory-hint-inline">采纳前该回复或帖子来源需带证据引用。</span></div>}</div>)}</div>
        <div className="memory-reply-box"><div className="section-kicker">REPLY · 补充证据或方案</div><textarea rows={3} value={replyBody} onChange={(e) => setReplyBody(e.target.value)} placeholder="回复内容；请写明条件、根因和验证方式…" /><textarea rows={2} value={replyEvidence} onChange={(e) => setReplyEvidence(e.target.value)} placeholder="证据引用，每行一条：file: Core/Src/main.c:120 / commit: abc123 / task: T-xxx / verdict: evidence-id" /><div className="memory-actions"><button className="primary-btn small" onClick={() => void sendReply(current.id)}>发布回复</button></div></div>
      </div> : <div className="memory-list">
        {threads.length === 0 && <div className="memory-empty">这里还没有帖子。发第一帖记录一个故障、环境坑或决策；验收通过的任务也会由 Core 生成草稿。</div>}
        {threads.map((t) => <button className="memory-thread-card" key={t.id} onClick={() => void openThread(t.id)}>
          <div className="memory-meta"><span className={`memory-status ${t.status}`}>{STATUS[t.status] || t.status}</span><span>{BOARDS[t.board] || t.board}</span>{t.pinned && <span className="memory-essence">置顶</span>}{t.essence && <span className="memory-essence">精华</span>}<span>{t.author}</span><span>{fmtTime(t.updatedAt)}</span></div>
          <h3>{t.title}</h3><p>{t.excerpt || t.body.slice(0, 180)}</p>
          <div className="memory-card-foot"><span>{(t.tags || []).map((x) => `#${x}`).join(" ")}</span><span>{t.replyCount ?? 0} 回复 · {t.factCount ?? 0} 事实</span></div>
        </button>)}
      </div>}
    </main>
    <aside className="memory-side">
      <div className="memory-side-head"><div className="section-kicker">WORKING MEMORY · 会话冻结快照</div><h2>工作记忆 Blocks</h2><p>小而有界，自动注入总管与岗位。保存即时落盘；当前会话不变，新会话生效。超限会明确报 memory_full，不静默截断。</p></div>
      {proposals.length > 0 && <div className="memory-proposals"><div className="section-kicker">AI PROPOSALS · 待你采纳</div>{proposals.map((p) => <div className="memory-proposal" key={p.id}><div className="memory-proposal-head"><b>{blockLabel(p.label)}</b><span>{p.chars}/{p.charsLimit} · {p.proposedBy}</span></div><p className="memory-proposal-reason">{p.reason}</p><pre className="memory-proposal-content">{p.content}</pre><div className="memory-proposal-refs">{(p.evidenceRefs || []).map((e, i) => <code key={i}>{typeof e === "string" ? e : JSON.stringify(e)}</code>)}</div>{p.versionChanged && <div className="memory-hint-inline warn">提议基于 v{p.baseVersion}，当前已是 v{p.currentVersion}；采纳会覆盖当前内容，请先核对。</div>}<div className="memory-actions"><button className="primary-btn small" onClick={() => void acceptProposal(p.id)}>采纳并更新</button><button className="ghost-btn small" onClick={() => void rejectProposal(p.id)}>拒绝</button></div></div>)}</div>}
      {blocks.map((b) => <div className="memory-block" key={b.label}><div className="memory-block-head"><b>{blockLabel(b.label)}</b><span>{b.chars}/{b.charsLimit} 字符 · v{b.version}</span></div><textarea rows={b.label === "user_profile" ? 6 : 8} value={drafts[b.label] ?? ""} onChange={(e) => setDrafts((prev) => ({ ...prev, [b.label]: e.target.value }))} placeholder={b.label === "user_profile" ? "你的长期偏好、沟通习惯…" : "本工程最高价值的已验证约束、环境事实…（细节放到工程吧，别塞满）"} /><div className="memory-block-foot"><span>{(drafts[b.label] || "").length}/{b.charsLimit}</span><button className="ghost-btn small" onClick={() => void saveBlock(b.label)}>保存 {blockLabel(b.label)}</button></div></div>)}
      {roles.some((r) => !blocks.some((b) => b.label === `role:${r.id}`)) && <div className="memory-role-add"><div className="section-kicker">ROLE NOTES · 岗位工作便签</div><div className="memory-row"><select value={rolePick} onChange={(e) => setRolePick(e.target.value)}><option value="">选择岗位…</option>{roles.filter((r) => !blocks.some((b) => b.label === `role:${r.id}`)).map((r) => <option key={r.id} value={r.id}>{r.shortTitle || r.title || r.id} · {r.id}</option>)}</select><button className="ghost-btn small" disabled={!rolePick} onClick={() => void addRoleBlock()}>添加岗位便签</button></div></div>}
      <div className="memory-legend"><div><b>分域规则</b></div><p>工作记忆：用户偏好 + 工程核心 + 岗位便签。AI 通过 <span className="mono">memory --action propose_block</span> 写 pending 提议（必须带 reason 与证据），你在上方采纳/拒绝；采纳后才更新 blocks。也可手动直接编辑。工程吧：工程事实默认只在本工程可见；经“提升为公共经验”并人工改写为通用正文后进入公共技术吧。AI 提议必须带证据且仅能写 draft；验证/采纳/提升只能由人完成。</p></div>
    </aside>
  </div>;
}
