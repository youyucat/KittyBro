use crate::core::Core;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

const PAIRING_TTL_MS: u64 = 10 * 60 * 1000;
const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingFile {
    pub code: String,
    pub worker_name: String,
    pub tool_name: String,
    pub project_root: Option<String>,
    pub scope: String,
    pub created_at: u64,
    pub expires_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWorker {
    pub worker_id: String,
    pub name: String,
    pub tool: String,
    pub model: Option<String>,
    pub token: String,
    pub capabilities: Vec<String>,
    pub created_at: u64,
    pub last_seen_at: u64,
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxMessage {
    pub id: String,
    pub worker_id: String,
    pub session_id: String,
    pub text: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxEvent {
    pub id: String,
    pub worker_id: String,
    pub session_id: String,
    pub kind: String,
    pub text: Option<String>,
    pub outcome: Option<String>,
    #[serde(default)]
    pub data: Option<serde_json::Value>,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInvite {
    pub code: String,
    pub worker_name: String,
    pub tool_name: String,
    pub expires_at: u64,
    pub data_dir: String,
    pub cli_path: String,
    pub command: String,
    pub prompt: String,
    pub scope: String,
}

fn gateway_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("gateway")
}

fn ensure_dirs(data_dir: &Path) -> Result<(), String> {
    for name in ["pairing", "used", "workers", "outbox", "processed", "inbox", "control"] {
        fs::create_dir_all(gateway_dir(data_dir).join(name)).map_err(|e| format!("创建 gateway/{name} 失败：{e}"))?;
    }
    Ok(())
}

fn random_bytes(count: usize) -> Result<Vec<u8>, String> {
    let mut bytes = vec![0u8; count];
    getrandom::fill(&mut bytes).map_err(|e| format!("系统随机源失败：{e}"))?;
    Ok(bytes)
}

fn random_chars(count: usize) -> Result<String, String> {
    Ok(random_bytes(count)?
        .into_iter()
        .map(|b| ALPHABET[(b as usize) % ALPHABET.len()] as char)
        .collect())
}

fn random_hex(count: usize) -> Result<String, String> {
    Ok(random_bytes(count)?.iter().map(|b| format!("{b:02x}")).collect())
}

fn new_pairing_code() -> Result<String, String> {
    let head = random_chars(4)?;
    let tail = random_chars(4)?;
    Ok(format!("KX-{head}-{tail}"))
}

fn quote(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\\\""))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("目标文件没有父目录")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(
        ".{}.{}.tmp",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("file"),
        crate::now_ms()
    ));
    let mut file = fs::File::create(&tmp).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    write_atomic(path, &bytes)
}

pub fn cli_path() -> String {
    if let Ok(path) = std::env::var("KITTYBRO_AGENT_CLI") {
        return path;
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("kittybro-agent.exe")))
        .map(|p| crate::clean_path(&p))
        .unwrap_or_else(|| "kittybro-agent.exe".into())
}

pub async fn create_invite(
    core: &Arc<Core>,
    worker_name: Option<String>,
    tool_name: Option<String>,
    project_root: Option<String>,
) -> Result<PairingInvite, String> {
    ensure_dirs(&core.data_dir)?;
    let worker_name = worker_name.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "DSH Agent".into());
    let tool_name = tool_name.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "dsh".into());
    let code = new_pairing_code()?;
    let now = crate::now_ms();
    let expires_at = now + PAIRING_TTL_MS;
    let pairing = PairingFile {
        code: code.clone(),
        worker_name: worker_name.clone(),
        tool_name: tool_name.clone(),
        project_root,
        scope: "read_only_contract".into(),
        created_at: now,
        expires_at,
    };
    write_json(&gateway_dir(&core.data_dir).join("pairing").join(format!("{code}.json")), &pairing)?;
    let data_dir = crate::clean_path(&core.data_dir);
    let cli = cli_path();
    let command = format!(
        "{} connect --data {} --code {} --name {} --tool {}",
        quote(&cli), quote(&data_dir), quote(&code), quote(&worker_name), quote(&tool_name)
    );
    let prompt = format!(
        "你是 KittyBro Embedded ADE 的外部 Agent Worker。请在终端中执行下面这条接入命令（使用你的 Shell/终端工具实际执行，不要只复述）：\n\n{command}\n\n这条指令 10 分钟内有效、只能使用一次。成功后终端会返回 workerId、token 和下一步命令，请保留在当前对话中。KittyBro Core 会自动唤起已识别的 DSH / WorkBuddy / ZCode 无界面 CLI 处理新任务；你的会话也可以随时用返回的 inbox 命令读取，完成工作后用 reply 回传，并用 done 报告结果。收件箱消息会持久保留，不会在几秒内过期。当前是只读分析契约：不要修改项目、运行构建/烧录或操作硬件；如用户另行授权，以用户要求为准。连接失败时，请把终端错误原样反馈给用户。"
    );
    Ok(PairingInvite {
        code,
        worker_name,
        tool_name,
        expires_at,
        data_dir,
        cli_path: cli,
        command,
        prompt,
        scope: "read_only_contract".into(),
    })
}

/// Pollable status for a recruitment invite: pending -> connected (worker
/// saved) or expired. Never returns the worker token.
pub async fn pairing_status(data_dir: &Path, code: &str) -> Result<serde_json::Value, String> {
    let code = code.trim().to_uppercase();
    if code.is_empty() { return Err("缺少招聘码".into()); }
    let root = gateway_dir(data_dir);
    let active = root.join("pairing").join(format!("{code}.json"));
    let used = root.join("used").join(format!("{code}.json"));
    let active_now = active.is_file();
    let used_now = used.is_file();
    let path = if active_now { active.clone() } else if used_now { used.clone() } else { return Ok(json!({"ok": true, "code": code, "status": "expired", "message": "招聘指令已过期、已使用或已撤销"})); };
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let pairing: PairingFile = serde_json::from_str(&text).map_err(|e| format!("招聘记录损坏：{e}"))?;
    if active_now && crate::now_ms() > pairing.expires_at {
        return Ok(json!({"ok": true, "code": code, "status": "expired", "workerName": pairing.worker_name, "toolName": pairing.tool_name, "expiresAt": pairing.expires_at, "message": "招聘码已过期，请重新生成"}));
    }
    if !used_now {
        return Ok(json!({"ok": true, "code": code, "status": "pending", "workerName": pairing.worker_name, "toolName": pairing.tool_name, "expiresAt": pairing.expires_at, "message": "等候选 Agent 执行招聘指令"}));
    }
    let workers = all_workers(data_dir);
    let worker = workers.into_iter().filter(|w| w.created_at >= pairing.created_at && w.name == pairing.worker_name && (w.tool == pairing.tool_name || pairing.tool_name.is_empty())).max_by_key(|w| w.created_at);
    Ok(json!({
        "ok": true, "code": code, "status": "connected", "workerName": worker.as_ref().map(|w| w.name.clone()).unwrap_or(pairing.worker_name),
        "toolName": worker.as_ref().map(|w| w.tool.clone()).unwrap_or(pairing.tool_name), "workerId": worker.as_ref().map(|w| w.worker_id.clone()),
        "workerStatus": worker.as_ref().map(|w| w.status.clone()), "connectedAt": worker.as_ref().map(|w| w.created_at), "expiresAt": pairing.expires_at, "message": "已到岗"
    }))
}

/// Fire an externally recruited agent: revoke its worker token and archive its
/// inbox. Built-in templates/managed adapters are never touched here.
pub fn revoke_worker(data_dir: &Path, worker_id: &str) -> Result<(), String> {
    let root = gateway_dir(data_dir);
    let worker_file = root.join("workers").join(format!("{worker_id}.json"));
    if worker_file.is_file() { fs::remove_file(&worker_file).map_err(|e| format!("撤销 worker 凭证失败：{e}"))?; }
    let inbox = root.join("inbox").join(worker_id);
    if inbox.is_dir() {
        let fired = root.join("fired"); fs::create_dir_all(&fired).map_err(|e| e.to_string())?;
        let dest = fired.join(worker_id);
        if dest.exists() { let _ = fs::remove_dir_all(&dest); }
        let _ = fs::rename(&inbox, &dest);
    }
    let control = root.join("control").join(worker_id);
    if control.is_dir() { let fired_control = root.join("fired").join(format!("{worker_id}-control")); let _ = fs::rename(&control, fired_control); }
    Ok(())
}

fn all_workers(data_dir: &Path) -> Vec<RemoteWorker> {
    fs::read_dir(gateway_dir(data_dir).join("workers")).ok().into_iter().flatten().filter_map(Result::ok)
        .filter_map(|e| fs::read_to_string(e.path()).ok())
        .filter_map(|t| serde_json::from_str::<RemoteWorker>(&t).ok()).collect()
}

pub fn enqueue_message(core: &Core, worker_id: &str, session_id: &str, text: &str) -> Result<String, String> {
    ensure_dirs(&core.data_dir)?;
    let id = core.next_id("msg");
    let message = InboxMessage {
        id: id.clone(),
        worker_id: worker_id.to_string(),
        session_id: session_id.to_string(),
        text: text.to_string(),
        created_at: crate::now_ms(),
    };
    write_json(
        &gateway_dir(&core.data_dir).join("inbox").join(worker_id).join("pending").join(format!("{id}.json")),
        &message,
    )?;
    Ok(id)
}

pub fn request_cancel(core: &Core, worker_id: &str, session_id: &str) -> Result<(), String> {
    ensure_dirs(&core.data_dir)?;
    write_json(
        &gateway_dir(&core.data_dir).join("control").join(worker_id).join("cancel.json"),
        &json!({"requestedAt": crate::now_ms(), "sessionId": session_id}),
    )
}

pub fn spawn_watcher(core: Arc<Core>) {
    tauri::async_runtime::spawn(async move {
        let mut known = HashSet::<String>::new();
        let mut primed = false;
        loop {
            let root = gateway_dir(&core.data_dir);
            let mut workers = Vec::<RemoteWorker>::new();
            if let Ok(entries) = fs::read_dir(root.join("workers")) {
                for entry in entries.filter_map(Result::ok) {
                    let path = entry.path();
                    if path.extension().and_then(|s| s.to_str()) != Some("json") {
                        continue;
                    }
                    if let Ok(text) = fs::read_to_string(&path) {
                        if let Ok(worker) = serde_json::from_str::<RemoteWorker>(&text) {
                            workers.push(worker);
                        }
                    }
                }
            }
            for worker in &workers {
                if known.insert(worker.worker_id.clone()) && primed {
                    core.emit_event(
                        "*",
                        "gateway.worker.joined",
                        Some("system"),
                        Some(format!("外部 Agent 已接入：{}（{}）", worker.name, worker.tool)),
                        Some(json!({
                            "workerId": worker.worker_id,
                            "name": worker.name,
                            "tool": worker.tool,
                            "capabilities": worker.capabilities,
                        })),
                    )
                    .await;
                }
            }
            primed = true;
            core.sync_remote_members(&workers).await;
            core.set_remote_workers(workers).await;
            consume_outbox(&core, &root).await;
            tokio::time::sleep(Duration::from_millis(140)).await;
        }
    });
}

async fn consume_outbox(core: &Arc<Core>, root: &Path) {
    let Ok(entries) = fs::read_dir(root.join("outbox")) else {
        return;
    };
    let mut files = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
        .collect::<Vec<_>>();
    files.sort();
    for path in files {
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let Ok(event) = serde_json::from_str::<OutboxEvent>(&text) else {
            continue;
        };
        if event.kind == "manager.assign" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            match core.manager_assign(&event.worker_id, &event.session_id, &data).await {
                Ok((task, session)) => {
                    let target_role = task.role_id.as_deref().unwrap_or("岗位");
                    let text = format!("【KittyBro Core】派工已通过校验：{} → 会话 {}（任务 {}）。请等待成员回传。", target_role, session.id, task.id);
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
                Err(error) => {
                    let text = format!("派工被 Core 拒绝：{error}");
                    core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
            }
        } else if event.kind == "identity_update" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            let _ = core.apply_member_identity_by_worker(&event.worker_id, &data).await;
        } else if event.kind == "group.progress" {
            let kind = event.data.as_ref().and_then(|d| d.get("kind")).and_then(|v| v.as_str()).unwrap_or("progress");
            if let Err(error) = core.post_group_progress(&event.worker_id, &event.session_id, event.text.as_deref().unwrap_or(""), kind).await {
                let text = format!("[KittyBro] 进度无法写入任务群聊：{error}");
                core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
            }
        } else if event.kind == "manager.plan" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            match core.propose_plan(&event.worker_id, &event.session_id, &data).await {
                Ok(plan) => {
                    let text = format!("【KittyBro Core】方案《{}》已生成，共 {} 个步骤。等待用户在群聊方案卡上批准；批准前不会派出任何工作。", plan.title, plan.steps.len());
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
                Err(error) => {
                    let text = format!("方案被 Core 拒绝：{error}");
                    core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
            }
        } else if event.kind == "manager.answer" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            if let Err(error) = core.answer_question(&event.worker_id, &event.session_id, &data).await {
                let text = format!("答复未送达：{error}");
                core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
            }
        } else if event.kind == "manager.escalate" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            if let Err(error) = core.escalate_question(&event.worker_id, &event.session_id, &data).await {
                let text = format!("问题升级失败：{error}");
                core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
            }
        } else if event.kind == "verifier.run" {
            let adapter = event.data.as_ref().and_then(|d| d.get("adapterId")).and_then(|v| v.as_str()).unwrap_or("");
            if let Err(error) = core.run_verification(&event.worker_id, &event.session_id, adapter).await {
                let text = format!("验证未能执行：{error}");
                core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
            }
        } else if event.kind == "verifier.verdict" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            match core.submit_verdict(&event.worker_id, &event.session_id, &data).await {
                Ok(verdict) => {
                    if matches!(verdict.outcome.as_str(), "fail" | "inconclusive") {
                        match core.auto_rework_after_verdict(&verdict.id).await {
                            Ok(Some(session)) => {
                                let text = format!("独立验证 {} 为 {}；Core 已自动回派返工任务 {}", verdict.id, verdict.outcome, session.id);
                                let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                            }
                            Ok(None) => {}
                            Err(error) => {
                                if !error.contains("返工预算上限") && !error.contains("已有实现者写会话") {
                                    let text = format!("自动返工未能派发：{error}");
                                    core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                                }
                            }
                        }
                    }
                }
                Err(error) => {
                    let text = format!("Verdict 未被 Core 接受：{error}");
                    core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
            }
        } else if event.kind == "manager.rework" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            match core.request_rework(&event.worker_id, &event.session_id, &data).await {
                Ok((task, session, verdict)) => {
                    let text = format!("【KittyBro】已根据 {} 发起返工 #{}（{} → 新写任务会话 {}）。实现者重新完成并冻结后，旧 Verdict 不再匹配新冻结提交，必须重新运行独立验证。", verdict.id, task.rework_count, verdict.outcome, session.id);
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
                Err(error) => {
                    let text = format!("返工回派被 Core 拒绝：{error}");
                    core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
            }
        } else if event.kind == "manager.reassign" {
            let data = event.data.clone().unwrap_or(serde_json::Value::Null);
            match core.manager_reassign_step(&event.worker_id, &event.session_id, &data).await {
                Ok(plan) => {
                    let text = format!("【KittyBro】方案《{}》的步骤改派已生效（尚未派出的步骤）。", plan.title);
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
                Err(error) => {
                    let text = format!("方案步骤改派被 Core 拒绝：{error}");
                    core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                    let _ = enqueue_message(core, &event.worker_id, &event.session_id, &text);
                }
            }
        } else if event.kind == "ui.tool.panel" {
            let tool = event.data.as_ref().and_then(|d| d.get("tool")).and_then(|v| v.as_str()).unwrap_or("");
            let params = event.data.as_ref().and_then(|d| d.get("params")).cloned().unwrap_or_else(|| json!({}));
            if let Err(error) = core.post_tool_panel(&event.session_id, tool, &params).await {
                let text = format!("打开对话内工具面板失败：{error}");
                core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text), None).await;
            }
        } else
        if event.kind == "done" {
            if !core.is_dispatch_open(&event.session_id).await {
                core.emit_event(
                    &event.session_id,
                    "agent.error",
                    Some("system"),
                    Some("任务预算已到期或派工已关闭；迟到的 done 未改变任务状态。请总管核实部分结果后决定是否以新预算重试。".into()),
                    Some(json!({"workerId": event.worker_id, "outcome": event.outcome})),
                ).await;
            } else {
            if let Some(summary) = event.text.as_deref().filter(|s| !s.trim().is_empty()) {
                core.emit_event(&event.session_id, "agent.message", Some("assistant"), Some(summary.to_string()), None).await;
            }
            let outcome = event.outcome.as_deref().unwrap_or("succeeded");
            if outcome == "succeeded" {
                if let Ok(session) = core.get_session(&event.session_id).await {
                    if session.write_enabled {
                        if let Some(task_id) = session.task_id.as_deref() {
                            if let Err(error) = core.freeze_task_worktree(task_id).await {
                                let text = format!("写任务完成后冻结产物失败：{error}");
                                core.emit_event(&event.session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                                if let Some(task) = core.list_tasks(&session.project_root).await.into_iter().find(|t| t.id == task_id) {
                                    if let (Some(worker), Some(manager_session)) = (task.manager_worker_id.as_deref(), task.manager_session_id.as_deref()) {
                                        let _ = enqueue_message(core, worker, manager_session, &format!("【KittyBro】{}。独立验证暂时不能把该任务视为已冻结产物，请让实现者修正环境或由用户处理。", text));
                                    }
                                }
                            }
                        }
                    }
                }
            }
            let status = match outcome {
                "failed" => "failed",
                "cancelled" => "cancelled",
                _ => "completed",
            };
            core.update_session(&event.session_id, status).await.ok();
            let kind = match status {
                "failed" => "agent.failed",
                "cancelled" => "agent.cancelled",
                _ => "agent.finished",
            };
            core.emit_event(
                &event.session_id,
                kind,
                Some("system"),
                Some(format!("外部 Agent 会话状态：{status}")),
                Some(json!({"status": status, "workerId": event.worker_id, "outcome": outcome})),
            )
            .await;
            core.notify_manager_task_done(&event.session_id, outcome, event.text.as_deref().unwrap_or("")).await;
            }
        } else {
            let (kind, role) = match event.kind.as_str() {
                "status" => ("agent.status", "system"),
                "tool" => ("agent.tool", "assistant"),
                "question" => ("agent.question", "assistant"),
                "error" => ("agent.error", "system"),
                _ => ("agent.message", "assistant"),
            };
            core.emit_event(
                &event.session_id,
                kind,
                Some(role),
                event.text.clone(),
                Some(json!({"workerId": event.worker_id})),
            )
            .await;
        }
        let processed = root.join("processed");
        let _ = fs::create_dir_all(&processed);
        let target = processed.join(format!("{}.json", event.id));
        if fs::rename(&path, target).is_err() {
            let _ = fs::remove_file(&path);
        }
    }
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

fn require_arg(args: &[String], name: &str) -> Result<String, String> {
    arg(args, name).ok_or_else(|| format!("缺少参数 {name}；运行 kittybro-agent help 查看用法"))
}

pub fn cli_main() -> Result<(), String> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let Some(command) = args.first() else {
        print_help();
        return Ok(());
    };
    if command == "mcp-workspace" {
        return crate::sandbox::mcp_workspace(&args[1..]);
    }
    match command.as_str() {
        "help" | "--help" | "-h" => {
            print_help();
            Ok(())
        }
        "connect" => cli_connect(&args),
        "inbox" => cli_inbox(&args),
        "reply" => cli_reply(&args),
        "done" => cli_done(&args),
        "team" => cli_team(&args),
        "assign" => cli_assign(&args),
        "identity" => cli_identity(&args),
        "progress" => cli_progress(&args),
        "propose" => cli_propose(&args),
        "answer" => cli_answer(&args),
        "escalate" => cli_escalate(&args),
        "verify" => cli_verify(&args),
        "verdict" => cli_verdict(&args),
        "rework" => cli_rework(&args),
        "reassign" => cli_reassign(&args),
        "panel" => cli_panel(&args),
        "embedded-tool" => cli_embedded_tool(&args),
        "capture" => cli_capture(&args),
        "memory" => cli_memory(&args),
        other => Err(format!("未知命令 {other}；运行 kittybro-agent help 查看用法")),
    }
}

fn print_help() {
    println!("kittybro-agent — KittyBro 本机文件邮箱桥");
    println!("  connect --data DIR --code CODE [--name NAME] [--tool TOOL]");
    println!("  inbox   --data DIR --worker ID --token TOKEN [--wait SECONDS]");
    println!("  reply   --data DIR --worker ID --token TOKEN --session ID --text TEXT [--kind message|status|tool|question|error]");
    println!("  done    --data DIR --worker ID --token TOKEN --session ID [--outcome succeeded|failed|cancelled] [--summary TEXT]");
    println!("  team    --data DIR --worker ID --token TOKEN");
    println!("  assign  --data DIR --worker ID --token TOKEN --session MANAGER_SESSION [--task TASK_ID] --role ROLE_ID --goal TEXT [--title TEXT] [--reason TEXT] [--acceptance TEXT] [--write]");
    println!("  identity --data DIR --worker ID --token TOKEN [--name NAME] [--emoji EMOJI] [--accent #RRGGBB] [--avatar-file PATH]");
    println!("  progress --data DIR --worker ID --token TOKEN --session GROUP_SESSION_ID --text TEXT [--kind progress|blocker|question|result]");
    println!("  propose --data DIR --worker ID --token TOKEN --session GROUP_SESSION_ID --file plan.json");
    println!("  answer  --data DIR --worker MANAGER --token TOKEN --session GROUP_SESSION --question QUESTION_ID --text TEXT");
    println!("  escalate --data DIR --worker MANAGER --token TOKEN --session GROUP_SESSION --question QUESTION_ID --text TEXT");
    println!("  verify  --data DIR --worker VERIFIER --token TOKEN --session VERIFIER_SPECIALIST_SESSION --adapter rm-electrical-basic|rm-profile-host");
    println!("  verdict --data DIR --worker VERIFIER --token TOKEN --session VERIFIER_SPECIALIST_SESSION --outcome pass|fail|inconclusive --summary TEXT [--evidence EVIDENCE_ID,...] [--unresolved ITEM|ITEM]");
    println!("  rework  --data DIR --worker MANAGER --token TOKEN --session GROUP_SESSION --verdict VERDICT_ID --notes TEXT [--title TEXT]");
    println!("  reassign --data DIR --worker MANAGER --token TOKEN --session GROUP_SESSION --plan PLAN_ID --step INDEX_0_BASED --role ROLE_ID");
    println!("  panel   --data DIR --worker ID --token TOKEN --session SESSION --tool serial|rtt|build|flash|shell|info|file [--params JSON]");
    println!("  embedded-tool --data DIR --worker ID --token TOKEN --command build-diagnose|legacy-tools-list|legacy-tool-call|staticcheck|chips-lookup|fault-decode|calc|elf-inspect|... --project ROOT [--args JSON]");
    println!("  capture --data DIR [--panel PANEL_KEY] [--tail LINES]   (只读实时串口采集文件，无需调用串口或模型)");
    println!("  memory  --data DIR --action search|get|history|session_search|blocks|block_proposals|list_threads|get_thread|propose|propose_block --project ROOT [--query Q --fact-id F --session-id S --include-drafts --limit N --label L --content-file FILE --reason R --evidence kind::ref --args-file FILE|--args-stdin] [--worker ID --token TOKEN]");
}

fn load_worker(data_dir: &Path, worker_id: &str, token: &str) -> Result<RemoteWorker, String> {
    let path = gateway_dir(data_dir).join("workers").join(format!("{worker_id}.json"));
    let text = fs::read_to_string(&path).map_err(|_| "worker 不存在，请重新接入".to_string())?;
    let mut worker: RemoteWorker = serde_json::from_str(&text).map_err(|e| format!("worker 记录损坏：{e}"))?;
    if worker.token != token {
        return Err("worker token 不匹配".into());
    }
    worker.last_seen_at = crate::now_ms();
    Ok(worker)
}

fn save_worker(data_dir: &Path, worker: &RemoteWorker) -> Result<(), String> {
    write_json(&gateway_dir(data_dir).join("workers").join(format!("{}.json", worker.worker_id)), worker)
}

fn cli_connect(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let code = require_arg(args, "--code")?.to_uppercase();
    let explicit_name = arg(args, "--name");
    let explicit_tool = arg(args, "--tool");
    ensure_dirs(&data_dir)?;
    let pairing_path = gateway_dir(&data_dir).join("pairing").join(format!("{code}.json"));
    let text = fs::read_to_string(&pairing_path).map_err(|_| "接入码不存在、已使用或已撤销".to_string())?;
    let pairing: PairingFile = serde_json::from_str(&text).map_err(|e| format!("接入记录损坏：{e}"))?;
    if crate::now_ms() > pairing.expires_at {
        let _ = fs::remove_file(&pairing_path);
        return Err("接入码已过期，请在 KittyBro 重新生成".into());
    }
    let used = gateway_dir(&data_dir).join("used").join(format!("{code}.json"));
    fs::rename(&pairing_path, &used).map_err(|_| "接入码已经被另一个 Agent 使用".to_string())?;
    let worker_id = format!("worker-{:x}-{}", crate::now_ms(), random_chars(4)?);
    let token = random_hex(24)?;
    let now = crate::now_ms();
    let worker = RemoteWorker {
        worker_id: worker_id.clone(),
        name: explicit_name.unwrap_or_else(|| if pairing.worker_name.is_empty() { "External Agent".into() } else { pairing.worker_name.clone() }),
        tool: explicit_tool.unwrap_or_else(|| if pairing.tool_name.is_empty() { "external".into() } else { pairing.tool_name.clone() }),
        model: None,
        token: token.clone(),
        capabilities: vec!["read_project".into(), "chat".into(), "report".into()],
        created_at: now,
        last_seen_at: now,
        status: "connected".into(),
    };
    save_worker(&data_dir, &worker)?;
    let cli = crate::clean_path(&std::env::current_exe().map_err(|e| e.to_string())?);
    let data = crate::clean_path(&data_dir);
    let common = format!("--data {} --worker {} --token {}", quote(&data), quote(&worker_id), quote(&token));
    let output = json!({
        "ok": true,
        "workerId": worker_id,
        "token": token,
        "name": worker.name,
        "tool": worker.tool,
        "scope": pairing.scope,
        "nextSteps": {
            "inbox": format!("{} inbox {common} --wait 60", quote(&cli)),
            "reply": format!("{} reply {common} --session <sessionId> --text \"<你的回复>\"", quote(&cli)),
            "done": format!("{} done {common} --session <sessionId> --outcome succeeded --summary \"<结论>\"", quote(&cli))
            ,"team": format!("{} team {common}", quote(&cli))
            ,"identity": format!("{} identity {common} --name \"<显示名>\" --emoji \"<一个 emoji>\"", quote(&cli))
        },
        "guidance": "你是 KittyBro 的外部 Agent Worker。只有 inbox 返回 messages 时才有新任务；请执行只读分析，使用 reply 回传中间结论，最后用 done 报告结果。收件箱持久保留；Core 会自动唤起已识别的 DSH / WorkBuddy / ZCode 无界面 CLI，也可手动运行 inbox --wait 60 拉取，若被要求保持在线则循环等待直到收到取消请求。若用户在 KittyBro Team 中任命你为总管（Chief of Staff），可先运行 team 查看成员与岗位，再用 assign --session <总管会话> --role <岗位ID> --goal <目标> --reason <调度理由> 派工；只有 Core 校验通过的总管派工才会生效。当前为只读契约，不要修改工程、运行构建/烧录或操作硬件，除非用户另行明确授权。"
    });
    println!("{}", serde_json::to_string_pretty(&output).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_inbox(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let wait_secs = arg(args, "--wait").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0).min(60);
    let started = Instant::now();
    loop {
        let mut worker = load_worker(&data_dir, &worker_id, &token)?;
        let root = gateway_dir(&data_dir);
        let canceled = root.join("control").join(&worker_id).join("cancel.json").exists();
        if canceled {
            worker.status = "cancelled".into();
            save_worker(&data_dir, &worker)?;
            println!("{}", serde_json::to_string_pretty(&json!({"workerId": worker_id, "cancelled": true, "messages": []})).map_err(|e| e.to_string())?);
            return Ok(());
        }
        let pending_dir = root.join("inbox").join(&worker_id).join("pending");
        let delivered_dir = root.join("inbox").join(&worker_id).join("delivered");
        fs::create_dir_all(&delivered_dir).map_err(|e| e.to_string())?;
        let mut paths = fs::read_dir(&pending_dir)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
            .collect::<Vec<_>>();
        paths.sort();
        let mut messages = Vec::<InboxMessage>::new();
        for path in paths {
            if let Ok(text) = fs::read_to_string(&path) {
                if let Ok(message) = serde_json::from_str::<InboxMessage>(&text) {
                    if fs::rename(&path, delivered_dir.join(path.file_name().unwrap_or_default())).is_ok() {
                        messages.push(message);
                    }
                }
            }
        }
        if !messages.is_empty() {
            worker.status = "working".into();
            save_worker(&data_dir, &worker)?;
            println!("{}", serde_json::to_string_pretty(&json!({"workerId": worker_id, "cancelled": false, "messages": messages})).map_err(|e| e.to_string())?);
            return Ok(());
        }
        if started.elapsed().as_secs() >= wait_secs {
            worker.status = "idle".into();
            save_worker(&data_dir, &worker)?;
            println!("{}", serde_json::to_string_pretty(&json!({"workerId": worker_id, "cancelled": false, "messages": []})).map_err(|e| e.to_string())?);
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(400));
    }
}

fn write_outbox(data_dir: &Path, event: OutboxEvent) -> Result<String, String> {
    ensure_dirs(data_dir)?;
    let name = format!("{}-{}.json", crate::now_ms(), event.id);
    write_json(&gateway_dir(data_dir).join("outbox").join(name), &event)?;
    Ok(event.id)
}

fn cli_progress(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let group_session = require_arg(args, "--session")?;
    let text = require_arg(args, "--text")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let kind = arg(args, "--kind").unwrap_or_else(|| "progress".into());
    if !["progress", "blocker", "question", "result", "done"].contains(&kind.as_str()) {
        return Err("--kind 仅支持 progress|blocker|question|result".into());
    }
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: group_session,
        kind: "group.progress".into(),
        text: Some(text),
        outcome: None,
        data: Some(json!({"kind": kind})),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_task_group"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_propose(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let group_session = require_arg(args, "--session")?;
    let file = require_arg(args, "--file")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let raw = fs::read_to_string(&file).map_err(|e| format!("读取方案文件失败：{e}"))?;
    if raw.len() > 200_000 {
        return Err("方案文件过大（上限 200KB）".into());
    }
    let plan: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("方案 JSON 解析失败：{e}"))?;
    if !plan.is_object() {
        return Err("方案文件必须是 JSON 对象：title/summary/steps".into());
    }
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: group_session,
        kind: "manager.plan".into(),
        text: None,
        outcome: None,
        data: Some(plan),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation; approval required before dispatch"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn ensure_local_manager(data_dir: &Path, worker_id: &str) -> Result<(), String> {
    let members: serde_json::Value = fs::read_to_string(data_dir.join("team-members.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!([]));
    let is_manager = members.as_array().map(|arr| arr.iter().any(|m| m.get("agentId").and_then(|v| v.as_str()) == Some(&format!("remote:{worker_id}")) && m.get("roleId").and_then(|v| v.as_str()) == Some("chief_of_staff"))).unwrap_or(false);
    if is_manager { Ok(()) } else { Err("只有用户在 KittyBro Team 中任命的 Chief of Staff 总管可以执行这个操作；Core 还会再次校验".into()) }
}

fn cli_question_command(args: &[String], kind: &str) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let group_session = require_arg(args, "--session")?;
    let question_id = require_arg(args, "--question")?;
    let text = require_arg(args, "--text")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    ensure_local_manager(&data_dir, &worker_id)?;
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: group_session,
        kind: kind.to_string(),
        text: None,
        outcome: None,
        data: Some(json!({"questionId": question_id, "text": text})),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_answer(args: &[String]) -> Result<(), String> {
    cli_question_command(args, "manager.answer")
}

fn cli_escalate(args: &[String]) -> Result<(), String> {
    cli_question_command(args, "manager.escalate")
}

fn cli_verify(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let session = require_arg(args, "--session")?;
    let adapter = require_arg(args, "--adapter")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: session,
        kind: "verifier.run".into(),
        text: None,
        outcome: None,
        data: Some(json!({"adapterId": adapter})),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation", "adapters": ["embedded-static", "rm-electrical-basic", "rm-profile-host", "rm-fwk-tests", "rm-heavy-host"]})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_verdict(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let session = require_arg(args, "--session")?;
    let outcome = require_arg(args, "--outcome")?;
    let summary = require_arg(args, "--summary")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let evidence_ids: Vec<String> = arg(args, "--evidence").map(|s| s.split(',').map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).collect()).unwrap_or_default();
    let unresolved: Vec<String> = arg(args, "--unresolved").map(|s| s.split('|').map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).collect()).unwrap_or_default();
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: session,
        kind: "verifier.verdict".into(),
        text: None,
        outcome: None,
        data: Some(json!({"outcome": outcome, "summary": summary, "evidenceIds": evidence_ids, "unresolved": unresolved})),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_rework(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let group_session = require_arg(args, "--session")?;
    let verdict_id = require_arg(args, "--verdict")?;
    let notes = require_arg(args, "--notes")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    ensure_local_manager(&data_dir, &worker_id)?;
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: group_session,
        kind: "manager.rework".into(),
        text: None,
        outcome: None,
        data: Some(json!({"verdictId": verdict_id, "notes": notes, "title": arg(args, "--title")})),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_reassign(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let group_session = require_arg(args, "--session")?;
    let plan_id = require_arg(args, "--plan")?;
    let role_id = require_arg(args, "--role")?;
    let step_raw = require_arg(args, "--step")?;
    let step_index: usize = step_raw.parse().map_err(|_| "--step 必须是从 0 开始的整数".to_string())?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    ensure_local_manager(&data_dir, &worker_id)?;
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: group_session,
        kind: "manager.reassign".into(),
        text: None,
        outcome: None,
        data: Some(json!({"planId": plan_id, "stepIndex": step_index, "roleId": role_id})),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_panel(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let session = require_arg(args, "--session")?;
    let tool = require_arg(args, "--tool")?;
    let params: serde_json::Value = match arg(args, "--params") {
        Some(text) if !text.trim().is_empty() => serde_json::from_str(&text).map_err(|e| format!("--params 需要合法 JSON：{e}"))?,
        _ => json!({}),
    };
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: session,
        kind: "ui.tool.panel".into(),
        text: None,
        outcome: None,
        data: Some(json!({"tool": tool, "params": params})),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_embedded_tool(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let command = require_arg(args, "--command")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let mut payload: serde_json::Value = load_cli_args(args)?;
    if let Some(project) = arg(args, "--project") {
        if let Some(obj) = payload.as_object_mut() {
            obj.entry("root").or_insert(json!(project));
        } else {
            return Err("--args 必须是 JSON 对象".into());
        }
    }
    let result = crate::embedded::run_embedded_tool(&command, &payload)?;
    println!("{}", serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?);
    Ok(())
}

fn load_cli_args(args: &[String]) -> Result<serde_json::Value, String> {
    if let Some(file) = arg(args, "--args-file") {
        let text = std::fs::read_to_string(&file).map_err(|e| format!("读取 --args-file 失败：{e}"))?;
        return serde_json::from_str(&text).map_err(|e| format!("--args-file 需要合法 JSON：{e}"));
    }
    if args.iter().any(|a| a == "--args-stdin") {
        use std::io::Read;
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text).map_err(|e| format!("读取 --args-stdin 失败：{e}"))?;
        return serde_json::from_str(&text).map_err(|e| format!("--args-stdin 需要合法 JSON：{e}"));
    }
    match arg(args, "--args") {
        Some(text) if !text.trim().is_empty() => serde_json::from_str(&text).map_err(|e| format!("--args 需要合法 JSON（PowerShell 建议用 --args-file 或结构化参数）：{e}")),
        _ => Ok(json!({})),
    }
}

fn cli_memory(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let action = require_arg(args, "--action")?;
    let mut payload: serde_json::Value = load_cli_args(args)?;
    let Some(obj) = payload.as_object_mut() else { return Err("--args 必须是 JSON 对象".into()); };
    if let Some(v) = arg(args, "--query") { obj.insert("query".into(), json!(v)); }
    if let Some(v) = arg(args, "--fact-id") { obj.insert("fact_id".into(), json!(v)); }
    if let Some(v) = arg(args, "--thread-id") { obj.insert("thread_id".into(), json!(v)); }
    if let Some(v) = arg(args, "--session-id") { obj.insert("session_id".into(), json!(v)); }
    if let Some(v) = arg(args, "--scope") { obj.insert("scope".into(), json!(v)); }
    if let Some(v) = arg(args, "--temporal") { obj.insert("temporal".into(), json!(v)); }
    if let Some(v) = arg(args, "--board") { obj.insert("board".into(), json!(v)); }
    if let Some(v) = arg(args, "--title") { obj.insert("title".into(), json!(v)); }
    if let Some(v) = arg(args, "--claim") { obj.insert("claim".into(), json!(v)); }
    if let Some(v) = arg(args, "--label") { obj.insert("label".into(), json!(v)); }
    if let Some(v) = arg(args, "--reason") { obj.insert("reason".into(), json!(v)); }
    if let Some(v) = arg(args, "--content") { obj.insert("content".into(), json!(v)); }
    if let Some(v) = arg(args, "--content-file") {
        let text = std::fs::read_to_string(&v).map_err(|e| format!("读取 --content-file 失败：{e}"))?;
        obj.insert("content".into(), json!(text));
    }
    if let Some(v) = arg(args, "--limit").and_then(|s| s.parse::<i64>().ok()) { obj.insert("limit".into(), json!(v)); }
    if args.iter().any(|a| a == "--include-drafts") { obj.insert("include_drafts".into(), json!(true)); }
    let mut evidence = Vec::new();
    let mut i = 0;
    while i + 1 < args.len() {
        if args[i] == "--evidence" {
            let raw = args[i + 1].as_str();
            let (kind, reference) = raw.split_once("::").unwrap_or(("ref", raw));
            evidence.push(json!({"kind": kind.trim(), "ref": reference.trim()}));
            i += 2;
        } else { i += 1; }
    }
    if !evidence.is_empty() { obj.insert("evidence_refs".into(), json!(evidence)); }
    if let Some(project) = arg(args, "--project") { obj.entry("root").or_insert(json!(project)); }
    let read_actions = ["search", "memory_search", "get", "memory_get", "history", "memory_history", "list_facts", "blocks", "block_proposals", "list_threads", "get_thread", "session_search"];
    let write_actions = ["propose", "memory_propose", "propose_block", "memory_propose_block"];
    if write_actions.contains(&action.as_str()) {
        let worker_id = require_arg(args, "--worker")?;
        let token = require_arg(args, "--token")?;
        let _worker = load_worker(&data_dir, &worker_id, &token)?;
        obj.insert("actor".into(), json!(format!("agent:{worker_id}")));
        obj.insert("scope".into(), json!("project"));
    } else if read_actions.contains(&action.as_str()) {
        obj.entry("actor").or_insert(json!("agent:cli"));
    } else {
        return Err("kittybro-agent memory 只允许只读操作或 propose；回复/采纳/验证/提升为团队公共经验请在 KittyBro 工程吧中由人完成".into());
    }
    let store = crate::memory::MemoryStore::open(data_dir.join("memory.db"))?;
    let result = store.dispatch(&action, &payload)?;
    println!("{}", serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_capture(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let filter = arg(args, "--panel");
    let tail = arg(args, "--tail").and_then(|s| s.parse::<usize>().ok()).unwrap_or(80);
    let result = crate::embedded::read_captures(&data_dir, filter.as_deref(), tail)?;
    println!("{}", serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_team(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let worker = load_worker(&data_dir, &worker_id, &token)?;
    let members_path = data_dir.join("team-members.json");
    let members: serde_json::Value = fs::read_to_string(&members_path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!([]));
    let roles = fs::read_to_string(data_dir.join("team-roles.json")).ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .unwrap_or_else(|| serde_json::to_value(crate::core::role_templates()).unwrap_or(serde_json::json!([])));
    let members = members.as_array().cloned().unwrap_or_default().into_iter().filter_map(|member| {
        member.get("agentId")?.as_str()?;
        Some(json!({
                "id": member.get("id"),
                "displayName": member.get("displayName"),
                "tool": member.get("tool"),
                "connectionMode": member.get("connectionMode"),
                "managed": member.get("managed"),
                "roleId": member.get("roleId"),
                "roleTitle": member.get("roleTitle"),
                "status": member.get("status"),
            }))
    }).collect::<Vec<_>>();
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "callerWorkerId": worker.worker_id, "members": members, "roles": roles})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_assign(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let manager_session = require_arg(args, "--session")?;
    let role_id = require_arg(args, "--role")?;
    let goal = require_arg(args, "--goal")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let members: serde_json::Value = fs::read_to_string(data_dir.join("team-members.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!([]));
    let is_manager = members.as_array().map(|arr| arr.iter().any(|m| m.get("agentId").and_then(|v| v.as_str()) == Some(&format!("remote:{worker_id}")) && m.get("roleId").and_then(|v| v.as_str()) == Some("chief_of_staff"))).unwrap_or(false);
    if !is_manager {
        return Err("只有用户在 KittyBro Team 中任命的 Chief of Staff 总管可以调用 assign；Core 还会再次校验".into());
    }
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: manager_session,
        kind: "manager.assign".into(),
        text: None,
        outcome: None,
        data: Some(json!({
            "roleId": role_id,
            "taskId": arg(args, "--task"),
            "goal": goal,
            "title": arg(args, "--title"),
            "reason": arg(args, "--reason"),
            "acceptance": arg(args, "--acceptance"),
            "write": args.iter().any(|a| a == "--write"),
        })),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_identity(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let _worker = load_worker(&data_dir, &worker_id, &token)?;
    let members: serde_json::Value = fs::read_to_string(data_dir.join("team-members.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!([]));
    let allowed = members.as_array().map(|arr| arr.iter().any(|m| m.get("agentId").and_then(|v| v.as_str()) == Some(&format!("remote:{worker_id}")) && m.get("selfEditIdentity").and_then(|v| v.as_bool()) == Some(true))).unwrap_or(false);
    if !allowed {
        return Err("用户尚未允许该成员自改头像/显示名（Team 页面可开启）".into());
    }
    let mut data = serde_json::Map::new();
    if let Some(name) = arg(args, "--name") { data.insert("name".into(), json!(name)); }
    if let Some(emoji) = arg(args, "--emoji") { data.insert("emoji".into(), json!(emoji)); }
    if let Some(accent) = arg(args, "--accent") { data.insert("accent".into(), json!(accent)); }
    if let Some(path) = arg(args, "--avatar-file") {
        let bytes = fs::read(&path).map_err(|e| format!("读取头像文件失败：{e}"))?;
        if bytes.len() > 160_000 {
            return Err("头像文件超过 160KB；请压缩后再试".into());
        }
        let ext = Path::new(&path).extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        let mime = match ext.as_str() { "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "webp" => "image/webp", _ => return Err("头像仅支持 PNG/JPEG/WebP".into()) };
        use base64::Engine as _;
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        data.insert("avatarDataUrl".into(), json!(format!("data:{mime};base64,{encoded}")));
    }
    if data.is_empty() { return Err("至少提供 --name/--emoji/--accent/--avatar-file 之一".into()); }
    let event_id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id: String::new(),
        kind: "identity_update".into(),
        text: None,
        outcome: None,
        data: Some(serde_json::Value::Object(data)),
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": event_id, "status": "queued_for_core_validation"})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_reply(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let session_id = require_arg(args, "--session")?;
    let text = require_arg(args, "--text")?;
    let kind = arg(args, "--kind").unwrap_or_else(|| "message".into());
    if !matches!(kind.as_str(), "message" | "status" | "tool" | "question" | "error") {
        return Err("--kind 仅支持 message/status/tool/question/error".into());
    }
    let mut worker = load_worker(&data_dir, &worker_id, &token)?;
    worker.last_seen_at = crate::now_ms();
    worker.status = "working".into();
    save_worker(&data_dir, &worker)?;
    let id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id,
        session_id,
        kind,
        text: Some(text),
        outcome: None,
        data: None,
        created_at: crate::now_ms(),
    })?;
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": id})).map_err(|e| e.to_string())?);
    Ok(())
}

fn cli_done(args: &[String]) -> Result<(), String> {
    let data_dir = PathBuf::from(require_arg(args, "--data")?);
    let worker_id = require_arg(args, "--worker")?;
    let token = require_arg(args, "--token")?;
    let session_id = require_arg(args, "--session")?;
    let outcome = arg(args, "--outcome").unwrap_or_else(|| "succeeded".into());
    if !matches!(outcome.as_str(), "succeeded" | "failed" | "cancelled") {
        return Err("--outcome 仅支持 succeeded/failed/cancelled".into());
    }
    let summary = arg(args, "--summary");
    let mut worker = load_worker(&data_dir, &worker_id, &token)?;
    worker.last_seen_at = crate::now_ms();
    worker.status = "idle".into();
    save_worker(&data_dir, &worker)?;
    let id = write_outbox(&data_dir, OutboxEvent {
        id: format!("evt-{}-{}", crate::now_ms(), random_chars(4)?),
        worker_id: worker_id.clone(),
        session_id: session_id.clone(),
        kind: "done".into(),
        text: summary,
        outcome: Some(outcome),
        data: None,
        created_at: crate::now_ms(),
    })?;
    let cancel = gateway_dir(&data_dir).join("control").join(&worker_id).join("cancel.json");
    let _ = fs::remove_file(cancel);
    println!("{}", serde_json::to_string_pretty(&json!({"ok": true, "eventId": id, "sessionId": session_id})).map_err(|e| e.to_string())?);
    Ok(())
}
