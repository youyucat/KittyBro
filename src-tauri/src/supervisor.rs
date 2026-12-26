use crate::core::Core;
use crate::gateway;
use crate::models::{AgentProfile, SendMessageInput};
use serde_json::json;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;

pub fn profiles() -> Vec<AgentProfile> {
    let claude = find_program(
        "claude",
        &[home_dir().map(|h| h.join(".local/bin/claude.exe"))],
    );
    let codex = find_program("codex", &[]);
    let dsh_desktop = find_program(
        "dsh",
        &[
            Some(PathBuf::from(r"D:\DSH\DeepSeek Harness.exe")),
            std::env::var("LOCALAPPDATA").ok().map(|p| {
                PathBuf::from(p).join(r"Programs\DeepSeek Harness\DeepSeek Harness.exe")
            }),
        ],
    );
    vec![
        AgentProfile {
            id: "demo".into(),
            name: "KittyProbe · 确定性 Worker".into(),
            kind: "builtin".into(),
            available: true,
            path: None,
            description: "内置只读演示 worker，用来验证任务、流式事件、持久日志和取消链路；不调用模型、不改工程。".into(),
            safety: "只读 · 本地".into(),
        },
        AgentProfile {
            id: "claude-readonly".into(),
            name: "Claude Code · 只读分析".into(),
            kind: "external-cli".into(),
            available: claude.is_some(),
            path: claude.as_ref().map(|p| p.to_string_lossy().to_string()),
            description: "使用本机 Claude Code print/stream-json。仅允许 Read/Glob/Grep，关闭持久会话；适合先验证真实外部 worker 事件链。".into(),
            safety: "只读工具白名单 · Plan".into(),
        },
        AgentProfile {
            id: "claude-managed-write".into(),
            name: "Claude Code · 受管写入".into(),
            kind: "external-cli".into(),
            available: claude.is_some(),
            path: claude.as_ref().map(|p| p.to_string_lossy().to_string()),
            description: "受管写入适配器：关闭全部内置工具（Bash/Edit/Write/Read/Glob/Grep/网络），只开启 KittyBro MCP 工作区文件工具；MCP 服务按真实路径强制限定在任务隔离 worktree 内，越界写入会被拒绝。".into(),
            safety: "受管 MCP 文件工具 · worktree 路径沙箱".into(),
        },
        AgentProfile {
            id: "dsh-acp".into(),
            name: "DeepSeek Harness".into(),
            kind: "external-acp".into(),
            available: false,
            path: dsh_desktop.as_ref().map(|p| p.to_string_lossy().to_string()),
            description: "已探测桌面安装，但首版尚未接入其 ACP/SDK worker 协议；不会假装已连接。".into(),
            safety: "适配器待实现".into(),
        },
        AgentProfile {
            id: "codex".into(),
            name: "Codex CLI".into(),
            kind: "external-cli".into(),
            available: codex.is_some(),
            path: codex.as_ref().map(|p| p.to_string_lossy().to_string()),
            description: "Codex app-server/结构化 CLI 适配器将在后续阶段加入。".into(),
            safety: "适配器待实现".into(),
        },
    ]
}

pub async fn profiles_for(core: &Arc<Core>) -> Vec<AgentProfile> {
    let mut profiles = profiles();
    for worker in core.remote_workers().await {
        profiles.push(AgentProfile {
            id: format!("remote:{}", worker.worker_id),
            name: format!("{} · {}", worker.name, worker.tool),
            kind: "remote-copy".into(),
            available: true,
            path: None,
            description: {
                let age = crate::now_ms().saturating_sub(worker.last_seen_at) / 1000;
                let seen = if age < 2 { "刚刚".to_string() } else { format!("{age} 秒前") };
                let auto = crate::auto_runner::capability_label(&worker.tool)
                    .map(|label| format!("Core 已识别该工具：有新任务时会自动唤起 {label} 无界面 CLI 拉取并真实回复。"))
                    .unwrap_or_else(|| "Core 尚未识别该工具的无界面 CLI，任务会持久保留在收件箱，等待其主动 inbox 拉取。".to_string());
                format!("通过复制指令接入的外部 Agent，最近活动：{seen}。{auto} 该成员由用户自己的 Agent 账号运行，KittyBro 不托管其权限。")
            },
            safety: "外部自管 · 只读约定".into(),
        });
    }
    profiles
}

fn home_dir() -> Option<PathBuf> {
    std::env::var("USERPROFILE").ok().map(PathBuf::from)
}

fn find_program(name: &str, fallbacks: &[Option<PathBuf>]) -> Option<PathBuf> {
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            for candidate in [dir.join(name), dir.join(format!("{name}.exe")), dir.join(format!("{name}.cmd"))] {
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    fallbacks.iter().flatten().find(|p| p.is_file()).cloned()
}

pub async fn send_message(core: Arc<Core>, input: SendMessageInput) -> Result<(), String> {
    let text = input.text.trim();
    if text.is_empty() {
        return Err("消息内容为空".into());
    }
    let session = core.get_session(&input.session_id).await?;
    if session.status == "running" {
        return Err("会话正在运行；先等待完成或取消".into());
    }
    if let Some(worker_id) = session.agent_id.strip_prefix("remote:") {
        if !core.remote_workers().await.iter().any(|w| w.worker_id == worker_id) {
            return Err("外部 Agent 已不在线，请重新接入".into());
        }
        core.emit_event(&session.id, "user.message", Some("user"), Some(text.to_string()), None).await;
        let embedded_brief = core.embedded_context_brief(&session.project_root).await.unwrap_or_default();
        let snapshot_key = format!("{}:{}", session.id, session.task_id.as_deref().unwrap_or("session"));
        let memory_brief = core.memory_brief_for_session(&snapshot_key, &session.project_root, session.role_id.as_deref()).await;
        let outbound = if session.kind.as_deref() == Some("group") {
            format!("{}\n\n{}\n\n{}\n\n【用户在任务群聊中的目标/回复】\n{text}", crate::skills::manager_brief(&core.data_dir), memory_brief, embedded_brief)
        } else {
            format!("【用户私聊 / 工作补充 · 继续遵守已安装的团队协作技能】\n\n{memory_brief}\n\n{embedded_brief}\n\n{text}")
        };
        gateway::enqueue_message(&core, worker_id, &session.id, &outbound)?;
        core.update_session(&session.id, "running").await?;
        core.emit_event(
            &session.id,
            "agent.status",
            Some("system"),
            Some("消息已持久化到外部 Agent 收件箱；Core 将自动唤起受支持的外部 Agent，未配置自动唤起的工具仍可手动运行 inbox 拉取。".into()),
            Some(json!({"workerId": worker_id, "autoWake": true})),
        )
        .await;
        return Ok(());
    }
    let available = profiles_for(&core).await;
    let profile = available
        .iter()
        .find(|p| p.id == session.agent_id)
        .ok_or_else(|| "未知 Agent 类型".to_string())?
        .clone();
    if !profile.available {
        return Err(format!("{} 当前不可用：{}", profile.name, profile.description));
    }

    core.emit_event(
        &session.id,
        "user.message",
        Some("user"),
        Some(text.to_string()),
        None,
    )
    .await;
    let (cancel_tx, cancel_rx) = watch::channel(false);
    core.register_worker(&session.id, cancel_tx).await;
    core.update_session(&session.id, "running").await?;

    let worker_core = core.clone();
    let session_id = session.id.clone();
    let agent_id = session.agent_id.clone();
    let project_root = session.project_root.clone();
    let managed_workspace = session.workspace_path.clone();
    let managed_write = session.write_enabled;
    let managed_task_id = session.task_id.clone();
    let prompt = text.to_string();
    let profile_path = profile.path.clone();
    tokio::spawn(async move {
        let result = if agent_id == "demo" {
            run_demo(&worker_core, &session_id, &project_root, &prompt, cancel_rx).await
        } else if agent_id == "claude-readonly" {
            match profile_path {
                Some(path) => run_claude(&worker_core, &session_id, &project_root, &prompt, &path, cancel_rx).await,
                None => Err("Claude Code 可执行文件不可用".into()),
            }
        } else if agent_id == "claude-managed-write" {
            if !managed_write {
                Err("受管写入适配器只接受已绑定隔离 worktree 的写任务；请由总管用 assign --write 派发".into())
            } else {
                match (profile_path, managed_workspace) {
                    (Some(path), Some(root)) => run_claude_managed(&worker_core, &session_id, &project_root, &root, &prompt, &path, cancel_rx).await,
                    (None, _) => Err("Claude Code 可执行文件不可用".into()),
                    (_, None) => Err("受管写入会话缺少隔离 worktree 路径，拒绝启动".into()),
                }
            }
        } else {
            Err("该 Agent 适配器尚未实现".into())
        };
        let final_status = match result {
            Ok(outcome) => outcome,
            Err(error) => {
                worker_core
                    .emit_event(&session_id, "agent.error", Some("system"), Some(error), None)
                    .await;
                "failed".to_string()
            }
        };
        worker_core.unregister_worker(&session_id).await;
        let _ = worker_core.update_session(&session_id, &final_status).await;
        if agent_id == "claude-managed-write" {
            let outcome = match final_status.as_str() { "completed" => "succeeded", "cancelled" => "cancelled", _ => "failed" };
            if final_status == "completed" {
                if let Some(task_id) = managed_task_id.as_deref() {
                    if let Err(error) = worker_core.freeze_task_worktree(task_id).await {
                        let text = format!("受管写入完成，但自动冻结失败：{error}");
                        worker_core.emit_event(&session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                        let _ = worker_core.notify_manager_task_done(&session_id, "failed", &text).await;
                        return;
                    }
                }
            }
            let _ = worker_core.notify_manager_task_done(&session_id, outcome, if final_status == "completed" { "受管写入适配器完成；改动已冻结。" } else { "受管写入适配器未成功完成。" }).await;
        }
        let kind = if final_status == "cancelled" { "agent.cancelled" } else if final_status == "completed" { "agent.finished" } else { "agent.failed" };
        worker_core
            .emit_event(
                &session_id,
                kind,
                Some("system"),
                Some(format!("会话状态：{final_status}")),
                Some(json!({"status": final_status, "agentId": agent_id})),
            )
            .await;
    });
    Ok(())
}

async fn cancelled(rx: &mut watch::Receiver<bool>) -> bool {
    loop {
        if *rx.borrow() {
            return true;
        }
        if rx.changed().await.is_err() {
            return true;
        }
    }
}

async fn wait_or_cancel(delay_ms: u64, rx: &mut watch::Receiver<bool>) -> bool {
    tokio::select! {
        _ = cancelled(rx) => true,
        _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => false,
    }
}

async fn run_demo(
    core: &Arc<Core>,
    session_id: &str,
    project_root: &str,
    prompt: &str,
    mut cancel: watch::Receiver<bool>,
) -> Result<String, String> {
    let project = crate::project::scan_project(std::path::Path::new(project_root))
        .map_err(|e| format!("无法读取工程卡：{e}"))?;
    let steps = [
        ("agent.status", "Worker 已启动 · 只读演示模式", 90),
        (
            "agent.message",
            "我先读取工程卡，不会修改文件，也不会触发构建、烧录或设备动作。",
            170,
        ),
        (
            "agent.message",
            &format!(
                "当前工程：{}（{}），分支 {}，活动 profile {}，识别到 {} 个技能目录和 {} 项导入任务。",
                project.name,
                project.kind,
                project.branch.as_deref().unwrap_or("无 Git"),
                project.profile,
                project.skill_count,
                project.imported_tasks.len()
            ),
            220,
        ),
        (
            "agent.message",
            &format!(
                "分析请求已记录，共 {} 个字符。这个内置 worker 只验证 ADE 的事件、取消与持久化链路；真实代码推理请切换到 Claude Code 只读适配器或后续 DSH/Codex worker。",
                prompt.chars().count()
            ),
            190,
        ),
    ];
    for (kind, text, delay) in steps {
        if wait_or_cancel(delay, &mut cancel).await {
            return Ok("cancelled".into());
        }
        let role = if kind == "agent.message" { Some("assistant") } else { Some("system") };
        core.emit_event(session_id, kind, role, Some(text.to_string()), None).await;
    }
    if wait_or_cancel(110, &mut cancel).await {
        return Ok("cancelled".into());
    }
    Ok("completed".into())
}

fn agent_binary() -> Result<String, String> {
    if let Ok(path) = std::env::var("KITTYBRO_AGENT_EXE") {
        if std::path::Path::new(&path).is_file() { return Ok(path); }
    }
    let current = std::env::current_exe().map_err(|e| format!("定位当前可执行文件失败：{e}"))?;
    if let Some(dir) = current.parent() {
        for name in ["kittybro-agent.exe", "kittybro-agent"] {
            let candidate = dir.join(name);
            if candidate.is_file() { return Ok(candidate.to_string_lossy().to_string()); }
        }
    }
    Ok("kittybro-agent".into())
}

fn finish_managed(core: Arc<Core>, session_id: String, task_id: Option<String>, final_status: String) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
    Box::pin(async move {
        let outcome = match final_status.as_str() { "completed" => "succeeded", "cancelled" => "cancelled", _ => "failed" };
        if final_status == "completed" {
            if let Some(task_id) = task_id.as_deref() {
                if let Err(error) = core.freeze_task_worktree(task_id).await {
                    let text = format!("受管写入完成，但自动冻结失败：{error}");
                    core.emit_event(&session_id, "agent.error", Some("system"), Some(text.clone()), None).await;
                    let _ = core.notify_manager_task_done(&session_id, "failed", &text).await;
                    return;
                }
            }
        }
        let summary = if final_status == "completed" { "受管写入适配器完成；改动已通过 KittyBro MCP 沙箱限定在任务 worktree，并自动冻结为新的提交。" } else { "受管写入适配器未成功完成；未将产物视为已验证。" };
        let _ = core.notify_manager_task_done(&session_id, outcome, summary).await;
    })
}

pub async fn launch_managed(core: Arc<Core>, session_id: String, prompt: String) -> Result<(), String> {
    let session = core.get_session(&session_id).await?;
    if session.agent_id != "claude-managed-write" {
        return Err("launch_managed 只用于 claude-managed-write 受管适配器".into());
    }
    if !session.write_enabled {
        return Err("受管写入会话未绑定可写隔离 worktree".into());
    }
    let workspace = session.workspace_path.clone().ok_or("受管写入会话缺少 worktree 路径")?;
    let available = profiles_for(&core).await;
    let profile = available.iter().find(|p| p.id == "claude-managed-write").cloned().ok_or("受管写入适配器不存在")?;
    if !profile.available { return Err(format!("{} 当前不可用：{}", profile.name, profile.description)); }
    let program = profile.path.ok_or("Claude Code 可执行文件不可用")?;
    let (cancel_tx, cancel_rx) = watch::channel(false);
    core.register_worker(&session_id, cancel_tx).await;
    core.update_session(&session_id, "running").await?;
    core.emit_event(&session_id, "agent.status", Some("system"), Some(format!("受管写入适配器启动：仅 KittyBro MCP 文件工具；隔离目录 {workspace}")), None).await;
    let worker_core = core.clone();
    let project_root = session.project_root.clone();
    let task_id = session.task_id.clone();
    tokio::spawn(async move {
        let result = run_claude_managed(&worker_core, &session_id, &project_root, &workspace, &prompt, &program, cancel_rx).await;
        let final_status = match result {
            Ok(outcome) => outcome,
            Err(error) => {
                worker_core.emit_event(&session_id, "agent.error", Some("system"), Some(error), None).await;
                "failed".to_string()
            }
        };
        worker_core.unregister_worker(&session_id).await;
        let _ = worker_core.update_session(&session_id, &final_status).await;
        let kind = if final_status == "cancelled" { "agent.cancelled" } else if final_status == "completed" { "agent.finished" } else { "agent.failed" };
        worker_core.emit_event(&session_id, kind, Some("system"), Some(format!("受管写入会话状态：{final_status}")), Some(json!({"status": final_status, "agentId": "claude-managed-write"}))).await;
        finish_managed(worker_core.clone(), session_id.clone(), task_id.clone(), final_status.clone()).await;
    });
    Ok(())
}

async fn run_claude_managed(
    core: &Arc<Core>,
    session_id: &str,
    project_root: &str,
    workspace_root: &str,
    prompt: &str,
    program: &str,
    mut cancel: watch::Receiver<bool>,
) -> Result<String, String> {
    let root = std::fs::canonicalize(workspace_root).map_err(|e| format!("受管 worktree 根目录无效：{e}"))?;
    if !root.is_dir() { return Err("受管 worktree 根必须是目录".into()); }
    let root_text = crate::clean_path(&root);
    let agent = agent_binary()?;
    let mcp_config = json!({
        "mcpServers": {
            "kittybro_ws": {
                "command": agent,
                "args": ["mcp-workspace", "--root", root_text.clone()]
            }
        }
    }).to_string();
    let allowed = "mcp__kittybro_ws__list_files,mcp__kittybro_ws__read_file,mcp__kittybro_ws__write_file,mcp__kittybro_ws__replace_text";
    let instruction = format!(
        "你在 KittyBro Embedded ADE 中是一个受管写入实现者。你唯一的文件访问方式是通过 kittybro_ws MCP 的 list_files/read_file/write_file/replace_text 工具；这些工具的真实路径被 Core 强制限制在隔离 worktree 内。内置 Bash、Edit、Write、Read、Glob、Grep、网络和子代理工具全部关闭，请不要尝试绕过沙箱。所有文件参数必须是相对 worktree 的路径；越界路径会被拒绝。保持改动最小、与任务直接相关；完成后简要列出修改的文件、发现的证据与残余风险。工程根：{project_root}；唯一可写 worktree：{root_text}\n\n任务：\n{prompt}"
    );
    let mut command = Command::new(program);
    command
        .current_dir(&root)
        .args([
            "-p", &instruction,
            "--output-format", "stream-json",
            "--verbose",
            "--permission-mode", "acceptEdits",
            "--tools", "",
            "--strict-mcp-config",
            "--mcp-config", &mcp_config,
            "--allowedTools", allowed,
            "--disallowedTools", "Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,NotebookEdit,Task,Agent",
            "--setting-sources", "user",
            "--max-turns", "10",
            "--no-session-persistence",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    { command.creation_flags(0x08000000); }
    let mut child = command.spawn().map_err(|e| format!("启动受管 Claude Code 失败：{e}"))?;
    let stdout = child.stdout.take().ok_or("无法获取受管 Claude stdout")?;
    let stderr = child.stderr.take().ok_or("无法获取受管 Claude stderr")?;
    let out_core = core.clone();
    let out_session = session_id.to_string();
    let reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.trim().is_empty() { handle_claude_line(&out_core, &out_session, &line).await; }
        }
    });
    let err_reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut tail = VecDeque::<String>::new();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.trim().is_empty() { continue; }
            if tail.len() >= 24 { tail.pop_front(); }
            tail.push_back(line);
        }
        tail
    });
    let mut was_cancelled = false;
    let status = tokio::select! {
        _ = cancelled(&mut cancel) => { was_cancelled = true; let _ = child.kill().await; let _ = child.wait().await; None }
        result = child.wait() => result.ok(),
    };
    let _ = reader.await;
    let stderr_tail = err_reader.await.unwrap_or_default();
    if was_cancelled { return Ok("cancelled".into()); }
    if let Some(status) = status {
        if status.success() { return Ok("completed".into()); }
        let tail = stderr_tail.into_iter().collect::<Vec<_>>().join("\n");
        return Err(format!("受管 Claude Code 退出码 {}：{}", status.code().unwrap_or(-1), tail.chars().take(6000).collect::<String>()));
    }
    Err("受管 Claude Code 未返回退出状态".into())
}

async fn run_claude(
    core: &Arc<Core>,
    session_id: &str,
    project_root: &str,
    prompt: &str,
    program: &str,
    mut cancel: watch::Receiver<bool>,
) -> Result<String, String> {
    let instruction = format!(
        "你在 KittyBro Embedded ADE 中执行只读工程分析。不要修改任何文件，不要运行会改变工程、设备或外部状态的命令。请先给出简明结论、证据文件/符号和下一步建议。\n\n用户请求：\n{prompt}"
    );
    let mut command = Command::new(program);
    command
        .current_dir(project_root)
        .args([
            "-p",
            &instruction,
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            "plan",
            "--allowedTools",
            "Read,Glob,Grep",
            "--disallowedTools",
            "Bash,Edit,Write,NotebookEdit,WebFetch,WebSearch",
            "--max-turns",
            "6",
            "--no-session-persistence",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|e| format!("启动 Claude Code 失败：{e}"))?;
    let stdout = child.stdout.take().ok_or("无法获取 Claude stdout")?;
    let stderr = child.stderr.take().ok_or("无法获取 Claude stderr")?;

    let out_core = core.clone();
    let out_session = session_id.to_string();
    let reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.trim().is_empty() {
                continue;
            }
            handle_claude_line(&out_core, &out_session, &line).await;
        }
    });
    let err_session = session_id.to_string();
    let err_reader = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut tail = VecDeque::<String>::new();
        while let Ok(Some(line)) = lines.next_line().await {
            if line.trim().is_empty() {
                continue;
            }
            if tail.len() >= 24 {
                tail.pop_front();
            }
            tail.push_back(line);
        }
        (err_session, tail)
    });

    let mut was_cancelled = false;
    let status = tokio::select! {
        _ = cancelled(&mut cancel) => {
            was_cancelled = true;
            let _ = child.kill().await;
            let _ = child.wait().await;
            None
        }
        result = child.wait() => result.ok(),
    };
    let _ = reader.await;
    let (_, stderr_tail) = err_reader.await.unwrap_or_default();
    if was_cancelled {
        return Ok("cancelled".into());
    }
    if let Some(status) = status {
        if status.success() {
            return Ok("completed".into());
        }
        let tail = stderr_tail.into_iter().collect::<Vec<_>>().join("\n");
        return Err(format!("Claude Code 退出码 {}：{}", status.code().unwrap_or(-1), tail.chars().take(6000).collect::<String>()));
    }
    Err("Claude Code 未返回退出状态".into())
}

async fn handle_claude_line(core: &Arc<Core>, session_id: &str, line: &str) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
        return;
    };
    let kind = value.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "system" => {
            if value.get("subtype").and_then(|v| v.as_str()) == Some("init") {
                let model = value.get("model").and_then(|v| v.as_str()).unwrap_or("default");
                core.emit_event(
                    session_id,
                    "agent.status",
                    Some("system"),
                    Some(format!("Claude Code 已初始化 · model={model}")),
                    None,
                )
                .await;
            }
        }
        "assistant" => {
            if let Some(items) = value
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            {
                for item in items {
                    match item.get("type").and_then(|v| v.as_str()) {
                        Some("text") => {
                            if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                                if !text.trim().is_empty() {
                                    core.emit_event(session_id, "agent.message", Some("assistant"), Some(text.to_string()), None).await;
                                }
                            }
                        }
                        Some("tool_use") => {
                            let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                            core.emit_event(
                                session_id,
                                "agent.tool",
                                Some("assistant"),
                                Some(format!("调用工具：{name}")),
                                item.get("input").cloned(),
                            )
                            .await;
                        }
                        _ => {}
                    }
                }
            }
        }
        "result" => {
            let is_error = value.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false);
            if let Some(text) = value.get("result").and_then(|v| v.as_str()) {
                if !text.is_empty() {
                    core.emit_event(
                        session_id,
                        if is_error { "agent.error" } else { "agent.message" },
                        Some("assistant"),
                        Some(text.to_string()),
                        None,
                    )
                    .await;
                }
            }
        }
        _ => {}
    }
}
