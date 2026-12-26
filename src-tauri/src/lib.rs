mod commands;
mod core;
mod auto_runner;
mod embedded;
mod memory;
mod models;
mod project;
pub mod sandbox;
mod skills;
mod supervisor;
mod verify;
mod worktree;
use std::sync::Arc;
pub mod gateway;

use commands::AppState;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{Emitter, Manager};

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn clean_path(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(drag) = event {
                match drag {
                    tauri::DragDropEvent::Enter { .. } | tauri::DragDropEvent::Over { .. } => { let _ = window.emit("kittybro://project-drag", true); }
                    tauri::DragDropEvent::Leave => { let _ = window.emit("kittybro://project-drag", false); }
                    tauri::DragDropEvent::Drop { paths, .. } => {
                        let _ = window.emit("kittybro://project-drag", false);
                        let list: Vec<String> = paths.iter().map(|p| p.to_string_lossy().to_string()).collect();
                        let _ = window.emit("kittybro://project-drop", list);
                    }
                    _ => {}
                }
            }
        })
        .setup(|app| {
            let data_dir = std::env::var("KITTYBRO_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| {
                    std::env::current_exe()
                        .ok()
                        .and_then(|p| p.parent().map(|d| d.join(".kittybro-data")))
                        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(".kittybro-data"))
                });
            let core = tauri::async_runtime::block_on(core::Core::new(data_dir))
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let builtin_profiles = supervisor::profiles();
            tauri::async_runtime::block_on(core.ensure_tool_members(&builtin_profiles));
            app.manage(AppState { core: core.clone(), embedded_runtime: Arc::new(crate::embedded::EmbeddedRuntime::new(core.data_dir.join("captures"))) });
            gateway::spawn_watcher(core.clone());
            auto_runner::spawn(core.clone());

            let mut receiver = core.subscribe();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                use tokio::time::MissedTickBehavior;
                let mut tick = tokio::time::interval(Duration::from_millis(28));
                tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
                let mut buffer = Vec::with_capacity(128);
                loop {
                    tokio::select! {
                        received = receiver.recv() => match received {
                            Ok(event) => {
                                buffer.push(event);
                                if buffer.len() >= 128 {
                                    let _ = handle.emit("kittybro://events", &buffer);
                                    buffer.clear();
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                                let notice = models::AgentEvent {
                                    seq: 0,
                                    session_id: "*".into(),
                                    ts_ms: now_ms(),
                                    kind: "stream.lagged".into(),
                                    role: Some("system".into()),
                                    text: Some(format!("UI 事件批次落后，已跳过 {skipped} 条；完整日志仍可从磁盘回放。")),
                                    data: None,
                                };
                                let _ = handle.emit("kittybro://events", vec![notice]);
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                        },
                        _ = tick.tick() => {
                            if !buffer.is_empty() {
                                let _ = handle.emit("kittybro://events", &buffer);
                                buffer.clear();
                            }
                        }
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::open_project,
            commands::list_recent_projects,
            commands::list_agents,
            commands::create_task,
            commands::list_tasks,
            commands::create_session,
            commands::list_sessions,
            commands::send_message,
            commands::cancel_session,
            commands::list_events,
            commands::create_pairing_invite,
            commands::pairing_invite_status,
            commands::remove_member,
            commands::list_team,
            commands::update_member_identity,
            commands::assign_member_role,
            commands::set_member_self_edit,
            commands::create_role,
            commands::replace_role_agent,
            commands::list_plans,
            commands::decide_plan,
            commands::prepare_worktree,
            commands::workspace_diff,
            commands::discard_worktree,
            commands::list_verdicts,
            commands::review_task,
            commands::publish_review_branch,
            commands::list_evidence,
            commands::cancel_plan,
            commands::export_evidence,
            commands::reassign_plan_step,
            commands::embedded_status,
            commands::embedded_tool,
            commands::embedded_project_context,
            commands::open_tool_panel,
            commands::panel_tool,
            commands::panel_close,
            commands::run_project_command,
            commands::read_project_text_file,
            commands::memory_call,
            commands::read_project_image,
            commands::pick_project_folder,
            commands::copy_to_clipboard,
        ])
        .run(tauri::generate_context!())
        .expect("failed to start KittyBro");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_data(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("kittybro-test-{tag}-{}", now_ms()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn scans_reference_project_without_blocking_ui() {
        let root = PathBuf::from(r"F:\Project\robomaster\RM-JIT-RC");
        if !root.is_dir() {
            return;
        }
        let snapshot = project::scan_project(&root).unwrap();
        assert_eq!(snapshot.name, "RM-JIT-RC");
        assert!(snapshot.capabilities.iter().any(|c| c == "agent-task-cards"));
        assert!(snapshot.capabilities.iter().any(|c| c == "project-policy"));
        assert!(snapshot.profiles.iter().any(|p| p.name == "heavy"));
        assert!(snapshot.skill_count >= 4);
        assert!(snapshot.warnings.iter().any(|w| w.contains("烧录限制")));
    }

    #[tokio::test]
    async fn persists_tasks_sessions_and_events() {
        let data = temp_data("persist");
        let core = core::Core::new(data.clone()).await.unwrap();
        let reference = PathBuf::from(r"F:\Project\robomaster\RM-JIT-RC");
        if !reference.is_dir() {
            return;
        }
        let snapshot = core.open_project(reference.to_str().unwrap()).await.unwrap();
        let task = core.create_task(&snapshot.root, "验证事件日志", "只读测试", None, None).await.unwrap();
        let session = core.create_session(&snapshot.root, Some(&task.id), Some("demo"), None).await.unwrap();
        supervisor::send_message(core.clone(), models::SendMessageInput {
            session_id: session.id.clone(),
            text: "检查工程状态".into(),
        }).await.unwrap();
        tokio::time::sleep(Duration::from_millis(2200)).await;
        let events = core.read_events(&session.id, None).await;
        assert!(events.iter().any(|e| e.kind == "agent.finished"), "worker should complete: {events:?}");
        let reopened = core::Core::new(data).await.unwrap();
        assert!(reopened.list_tasks(&snapshot.root).await.iter().any(|t| t.id == task.id));
        assert!(reopened.read_events(&session.id, None).await.len() >= 4);
    }

    #[tokio::test]
    async fn cancellation_reaches_running_demo_worker() {
        let data = temp_data("cancel");
        let core = core::Core::new(data).await.unwrap();
        let reference = PathBuf::from(r"F:\Project\robomaster\RM-JIT-RC");
        if !reference.is_dir() {
            return;
        }
        let snapshot = core.open_project(reference.to_str().unwrap()).await.unwrap();
        let session = core.create_session(&snapshot.root, None, Some("demo"), None).await.unwrap();
        supervisor::send_message(core.clone(), models::SendMessageInput {
            session_id: session.id.clone(),
            text: "取消测试".into(),
        }).await.unwrap();
        tokio::time::sleep(Duration::from_millis(110)).await;
        assert!(core.cancel_worker(&session.id).await);
        tokio::time::sleep(Duration::from_millis(450)).await;
        let events = core.read_events(&session.id, None).await;
        assert!(events.iter().any(|e| e.kind == "agent.cancelled"), "expected cancelled event: {events:?}");
        let after = core.get_session(&session.id).await.unwrap();
        assert_eq!(after.status, "cancelled");
    }

    #[tokio::test]
    async fn event_log_roundtrip_and_sequence_survive_restart() {
        let data = temp_data("throughput");
        let core = core::Core::new(data.clone()).await.unwrap();
        let started = std::time::Instant::now();
        let sid = "session-bench";
        let mut last_seq = 0;
        for i in 0..1500u64 {
            last_seq = core.emit_event(sid, "agent.message", Some("assistant"), Some(format!("event-{i}")), None).await.seq;
        }
        let elapsed = started.elapsed();
        eprintln!("event-log: 1500 events in {} ms ({:.0} events/s)", elapsed.as_millis(), 1500.0 / elapsed.as_secs_f64());
        let events = core.read_events(sid, None).await;
        assert_eq!(events.len(), 1500);
        assert!(events.windows(2).all(|w| w[0].seq < w[1].seq));
        drop(core);
        let reopened = core::Core::new(data).await.unwrap();
        let next = reopened.emit_event(sid, "agent.status", Some("system"), Some("after restart".into()), None).await;
        assert!(next.seq > last_seq, "sequence should continue after restart");
        assert_eq!(reopened.read_events(sid, None).await.len(), 1501);
        assert!(elapsed < Duration::from_secs(10), "append path should stay responsive in debug build");
    }

    #[tokio::test]
    async fn manager_dispatch_uses_appointed_role_and_rejects_unauthorized_callers() {
        let data = temp_data("manager");
        let core = core::Core::new(data.clone()).await.unwrap();
        let reference = PathBuf::from(r"F:\Project\robomaster\RM-JIT-RC");
        if !reference.is_dir() {
            return;
        }
        let snapshot = core.open_project(reference.to_str().unwrap()).await.unwrap();
        let now = now_ms();
        let worker = |id: &str, name: &str| gateway::RemoteWorker {
            worker_id: id.into(), name: name.into(), tool: "dsh".into(), model: None,
            token: "test".into(), capabilities: vec!["read_project".into()], created_at: now,
            last_seen_at: now, status: "connected".into(),
        };
        let manager = worker("worker-manager", "总管");
        let firmware = worker("worker-firmware", "固件工程师");
        core.sync_remote_members(&[manager.clone(), firmware.clone()]).await;
        let manager_member = format!("member-{}", manager.worker_id);
        let firmware_member = format!("member-{}", firmware.worker_id);
        core.assign_role(&manager_member, Some("chief_of_staff")).await.unwrap();
        core.assign_role(&firmware_member, Some("firmware_bsp")).await.unwrap();
        let team = core.team_view().await;
        assert!(team.roles.len() >= 8, "built-in roles should be present");
        for role in &team.roles {
            assert!(team.members.iter().any(|m| m.role_id.as_deref() == Some(role.id.as_str())), "every role should have a default occupant");
        }
        let theme = core.create_task(&snapshot.root, "固件启动初始化风险排查", "", None, None).await.unwrap();
        assert_eq!(theme.role, "待总管调度");
        assert_eq!(theme.status, "open");
        let manager_session = core.group_session_for_task(&theme.id).await.unwrap();
        assert_eq!(manager_session.kind.as_deref(), Some("group"));
        assert_eq!(manager_session.agent_id, format!("remote:{}", manager.worker_id));
        let (task, target_session) = core.manager_assign(&manager.worker_id, &manager_session.id, &serde_json::json!({
            "roleId": "firmware_bsp",
            "goal": "只读分析启动初始化风险",
            "title": "固件只读分析",
            "reason": "固件问题只派固件工程师"
        })).await.unwrap();
        assert_eq!(task.id, theme.id, "dispatch must stay under the existing topic instead of creating another task");
        assert_eq!(task.title, "固件启动初始化风险排查");
        assert_eq!(task.status, "in_progress");
        assert_eq!(target_session.task_id.as_deref(), Some(theme.id.as_str()));
        assert_eq!(target_session.kind.as_deref(), Some("specialist"));
        assert_eq!(target_session.role_id.as_deref(), Some("firmware_bsp"));
        assert_eq!(target_session.member_id.as_deref(), Some(firmware_member.as_str()));
        assert_eq!(target_session.budget_secs, None);
        assert_eq!(target_session.deadline_at, None);
        let pending = data.join("gateway").join("inbox").join(&firmware.worker_id).join("pending");
        let messages: Vec<_> = std::fs::read_dir(pending).unwrap().filter_map(Result::ok).collect();
        assert_eq!(messages.len(), 1, "dispatch should enqueue exactly one inbox message for the appointed member");
        let denied = core.manager_assign(&firmware.worker_id, &manager_session.id, &serde_json::json!({"roleId":"firmware_bsp","goal":"越权"})).await;
        assert!(denied.unwrap_err().contains("Chief of Staff"));
        let vacant = core.manager_assign(&manager.worker_id, &manager_session.id, &serde_json::json!({"roleId":"verification","goal":"测试"})).await;
        assert!(vacant.unwrap_err().contains("独立验证工程师"));
        for i in 0..4 {
            core.manager_assign(&manager.worker_id, &manager_session.id, &serde_json::json!({"roleId":"firmware_bsp","goal":format!("持续任务 {i}")})).await.unwrap();
        }
        assert_eq!(core.get_session(&target_session.id).await.unwrap().status, "running", "no wall-clock limit should close an unfinished session");
        core.expire_overdue_tasks().await;
        assert_eq!(core.get_session(&target_session.id).await.unwrap().status, "running");
        core.post_group_progress(&firmware.worker_id, &manager_session.id, "开始核对启动初始化顺序", "progress").await.unwrap();
        core.post_group_progress(&firmware.worker_id, &manager_session.id, "复述：我理解只读核对启动初始化；需要总管确认是否把中断优先级也列入本轮？", "question").await.unwrap();
        let group_events = core.read_events(&manager_session.id, None).await;
        assert!(group_events.iter().any(|e| e.kind == "group.progress" && e.text.as_deref().unwrap_or("").contains("开始核对启动初始化顺序")));
        assert!(group_events.iter().any(|e| e.kind == "group.progress" && e.text.as_deref().unwrap_or("").contains("[提问]")));
        let questions = core.list_questions(&theme.id).await;
        let question = questions.first().expect("employee question should create a tracked ticket");
        assert_eq!(question.status, "open");
        let escalated = core.escalate_question(&manager.worker_id, &manager_session.id, &serde_json::json!({"questionId": question.id, "text": "请用户决定本轮是否纳入中断优先级：A 纳入，B 仅列风险。"})).await.unwrap();
        assert_eq!(escalated.status, "escalated");
        let group_events = core.read_events(&manager_session.id, None).await;
        assert!(group_events.iter().any(|e| e.kind == "team.question" && e.text.as_deref().unwrap_or("").contains("待用户决定")));
        let answered = core.answer_question(&manager.worker_id, &manager_session.id, &serde_json::json!({"questionId": question.id, "text": "用户确认：本轮只读纳入中断优先级，保持不修改文件。"})).await.unwrap();
        assert_eq!(answered.status, "answered");
        let group_events = core.read_events(&manager_session.id, None).await;
        assert!(group_events.iter().any(|e| e.kind == "team.answer" && e.text.as_deref().unwrap_or("").contains("总管答复")));
        let specialist_events = core.read_events(&question.specialist_session_id, None).await;
        assert!(specialist_events.iter().any(|e| e.kind == "team.answer" && e.text.as_deref().unwrap_or("").contains("用户确认")));
        let firmware_pending = data.join("gateway").join("inbox").join(&firmware.worker_id).join("pending");
        let firmware_notes = std::fs::read_dir(&firmware_pending).unwrap().filter_map(Result::ok).map(|e| std::fs::read_to_string(e.path()).unwrap()).collect::<Vec<_>>().join("\n");
        assert!(firmware_notes.contains("总管答复"), "answer should be queued to the questioning specialist inbox: {firmware_notes}");
        assert!(core.answer_question(&manager.worker_id, &manager_session.id, &serde_json::json!({"questionId": question.id, "text": "重复答复"})).await.unwrap_err().contains("已经答复过"));
        core.update_session(&target_session.id, "completed").await.unwrap();
        assert!(core.notify_manager_task_done(&target_session.id, "succeeded", "固件只读完成").await.is_some());
        let group_events = core.read_events(&manager_session.id, None).await;
        assert!(group_events.iter().any(|e| e.kind == "group.progress" && e.text.as_deref().unwrap_or("").contains("完成汇报")));
        let manager_inbox = data.join("gateway").join("inbox").join(&manager.worker_id).join("pending");
        let manager_notes = std::fs::read_dir(&manager_inbox).unwrap().filter_map(Result::ok).map(|e| std::fs::read_to_string(e.path()).unwrap()).collect::<Vec<_>>().join("\n");
        assert!(manager_notes.contains("岗位回传"), "manager should receive specialist return: {manager_notes}");
        assert!(manager_notes.contains("员工提问"), "employee question should be routed to manager inbox: {manager_notes}");
        core.update_session(&manager_session.id, "completed").await.unwrap();
        assert!(core.notify_manager_task_done(&manager_session.id, "succeeded", "manager summary").await.is_none(), "manager's own done must not be treated as specialist progress");
        let _ = core.update_member_identity(&firmware_member, "小林", Some("🛠️"), None, "#59e3ba").await.unwrap();
        let _ = core.update_member_identity(&manager_member, "KittyBro", None, None, "#59e3ba").await.unwrap_err();
        let custom = core.create_custom_role("功耗调优工程师", "功耗调优", "负责功耗测量与优化建议", vec!["power.measure".into(), "report.submit".into()], vec!["不得自行烧录".into()]).await.unwrap();
        assert!(custom.custom);
        let after_roles = core.team_view().await;
        assert!(after_roles.roles.iter().any(|r| r.id == custom.id));
        assert!(after_roles.members.iter().any(|m| m.role_id.as_deref() == Some(custom.id.as_str()) && m.agent_id.starts_with("builtin:")));
        let assigned = core.replace_role_agent(&custom.id, "member-demo").await.unwrap();
        assert_eq!(assigned.role_id.as_deref(), Some(custom.id.as_str()));
        let moved = core.replace_role_agent("firmware_bsp", "member-demo").await.unwrap();
        assert_eq!(moved.role_id.as_deref(), Some("firmware_bsp"), "an assigned member should be transferable to another role");
        let after_move = core.team_view().await;
        assert!(after_move.members.iter().all(|m| m.role_id.as_deref() != Some(custom.id.as_str())), "moving the member should release the previous role");
        if let Some(manager_id) = after_move.manager_member_id.as_deref() {
            let manager_transfer = core.replace_role_agent(&custom.id, manager_id).await.unwrap_err();
            assert!(manager_transfer.contains("当前总管不能直接调离"), "manager must hand over before transfer: {manager_transfer}");
        }
        let reopened = core::Core::new(data).await.unwrap();
        assert!(reopened.team_view().await.roles.iter().any(|r| r.id == custom.id), "custom role should persist");
    }

    #[tokio::test]
    async fn manager_plan_requires_user_approval_and_dispatches_under_same_topic() {
        let data = temp_data("plan");
        let core = core::Core::new(data.clone()).await.unwrap();
        for skill in ["kittybro-task-clarify", "kittybro-delegation-contract", "kittybro-evidence-verify", "kittybro-completion-report"] {
            let text = std::fs::read_to_string(data.join("skills").join("team-kittybro").join(skill).join("SKILL.md")).expect("bundled skill should be installed on startup");
            assert!(text.starts_with("---"), "Agent Skills frontmatter required");
            assert!(text.contains(&format!("name: {skill}")));
            assert!(text.contains("description:"));
        }
        let manager_brief = skills::manager_brief(&data);
        let worker_brief = skills::worker_brief(&data);
        assert!(manager_brief.contains("propose") && manager_brief.contains("高价值问题"));
        assert!(worker_brief.contains("--kind question") && worker_brief.contains("未验证假设"));
        let reference = PathBuf::from(r"F:\Project\robomaster\RM-JIT-RC");
        if !reference.is_dir() {
            return;
        }
        let snapshot = core.open_project(reference.to_str().unwrap()).await.unwrap();
        let now = now_ms();
        let worker = |id: &str, name: &str| gateway::RemoteWorker {
            worker_id: id.into(), name: name.into(), tool: "dsh".into(), model: None,
            token: "test".into(), capabilities: vec!["read_project".into()], created_at: now,
            last_seen_at: now, status: "connected".into(),
        };
        let manager = worker("worker-plan-manager", "总管");
        let firmware = worker("worker-plan-firmware", "固件工程师");
        core.sync_remote_members(&[manager.clone(), firmware.clone()]).await;
        core.assign_role(&format!("member-{}", manager.worker_id), Some("chief_of_staff")).await.unwrap();
        core.assign_role(&format!("member-{}", firmware.worker_id), Some("firmware_bsp")).await.unwrap();
        let theme = core.create_task(&snapshot.root, "固件启动风险排查", "", None, None).await.unwrap();
        let group = core.group_session_for_task(&theme.id).await.unwrap();
        let proposal = serde_json::json!({
            "title": "固件启动只读核对方案",
            "summary": "只涉及固件初始化只读核对，只派固件工程师。",
            "steps": [{
                "roleId": "firmware_bsp",
                "title": "核对启动初始化风险",
                "goal": "只读核对启动初始化顺序与复位时序",
                "acceptance": "列出风险与证据路径",
                "reason": "属于固件/BSP 只读核对"
            }]
        });
        let rejected_plan = core.propose_plan(&manager.worker_id, &group.id, &proposal).await.unwrap();
        assert_eq!(rejected_plan.status, "pending_approval");
        assert_eq!(core.list_sessions(&snapshot.root).await.iter().filter(|s| s.kind.as_deref() == Some("specialist")).count(), 0, "proposal must not dispatch before approval");
        let rejected = core.decide_plan(&rejected_plan.id, false).await.unwrap();
        assert_eq!(rejected.status, "rejected");
        assert_eq!(core.list_sessions(&snapshot.root).await.iter().filter(|s| s.kind.as_deref() == Some("specialist")).count(), 0);
        let plan = core.propose_plan(&manager.worker_id, &group.id, &proposal).await.unwrap();
        let approved = core.decide_plan(&plan.id, true).await.unwrap();
        assert_eq!(approved.status, "running");
        assert_eq!(approved.step_statuses, vec!["dispatched"]);
        let sessions = core.list_sessions(&snapshot.root).await;
        let specialist = sessions.iter().find(|s| s.kind.as_deref() == Some("specialist")).expect("approved plan should create specialist session");
        assert_eq!(specialist.task_id.as_deref(), Some(theme.id.as_str()));
        assert_eq!(specialist.role_id.as_deref(), Some("firmware_bsp"));
        assert_eq!(core.list_tasks(&snapshot.root).await.len(), 1, "approved plan must reuse the task topic");
        let events = core.read_events(&group.id, None).await;
        assert!(events.iter().any(|e| e.kind == "team.plan"), "plan card should be emitted into group chat");
        assert!(events.iter().any(|e| e.kind == "team.plan.updated" && e.data.as_ref().and_then(|d| d.get("status")).and_then(|v| v.as_str()) == Some("running")));
        let manager_inbox = data.join("gateway").join("inbox").join(&manager.worker_id).join("pending");
        let notes = std::fs::read_dir(manager_inbox).unwrap().filter_map(Result::ok).map(|e| std::fs::read_to_string(e.path()).unwrap()).collect::<Vec<_>>().join("\n");
        assert!(notes.contains("用户已批准方案"), "manager should be notified after approval: {notes}");
        assert!(core.decide_plan(&plan.id, true).await.unwrap_err().contains("已经处理过"));
    }

    #[tokio::test]
    async fn plan_dependencies_dispatch_verification_only_after_firmware_completes() {
        let data = temp_data("plan-dag");
        let core = core::Core::new(data.clone()).await.unwrap();
        let reference = PathBuf::from(r"F:\Project\robomaster\RM-JIT-RC");
        if !reference.is_dir() {
            return;
        }
        let snapshot = core.open_project(reference.to_str().unwrap()).await.unwrap();
        let now = now_ms();
        let worker = |id: &str, name: &str| gateway::RemoteWorker {
            worker_id: id.into(), name: name.into(), tool: "dsh".into(), model: None,
            token: "test".into(), capabilities: vec!["read_project".into()], created_at: now,
            last_seen_at: now, status: "connected".into(),
        };
        let manager = worker("dag-manager", "总管");
        let firmware = worker("dag-firmware", "固件工程师");
        let verifier = worker("dag-verifier", "验证工程师");
        core.sync_remote_members(&[manager.clone(), firmware.clone(), verifier.clone()]).await;
        core.assign_role(&format!("member-{}", manager.worker_id), Some("chief_of_staff")).await.unwrap();
        core.assign_role(&format!("member-{}", firmware.worker_id), Some("firmware_bsp")).await.unwrap();
        core.assign_role(&format!("member-{}", verifier.worker_id), Some("verification")).await.unwrap();
        let theme = core.create_task(&snapshot.root, "固件启动风险排查", "", None, None).await.unwrap();
        let group = core.group_session_for_task(&theme.id).await.unwrap();
        let proposal = serde_json::json!({
            "title": "先固件核对，再独立验证",
            "summary": "验证步骤依赖固件核对结果，前置未完成时不偷跑。",
            "steps": [
                {"roleId":"firmware_bsp","title":"核对启动初始化风险","goal":"只读核对并给出证据路径","dependsOn":[]},
                {"roleId":"verification","title":"独立复核证据","goal":"根据固件核对结果独立检查证据与缺漏","dependsOn":[0]}
            ]
        });
        let plan = core.propose_plan(&manager.worker_id, &group.id, &proposal).await.unwrap();
        assert_eq!(plan.step_statuses, vec!["pending", "pending"]);
        let approved = core.decide_plan(&plan.id, true).await.unwrap();
        assert_eq!(approved.status, "running");
        assert_eq!(approved.step_statuses, vec!["dispatched", "pending"]);
        let sessions = core.list_sessions(&snapshot.root).await;
        let specialists: Vec<_> = sessions.iter().filter(|s| s.kind.as_deref() == Some("specialist")).collect();
        assert_eq!(specialists.len(), 1, "dependent verification step must wait for firmware completion");
        assert_eq!(specialists[0].role_id.as_deref(), Some("firmware_bsp"));
        let firmware_session = approved.step_session_ids[0].clone().unwrap();
        core.update_session(&firmware_session, "completed").await.unwrap();
        core.notify_manager_task_done(&firmware_session, "succeeded", "固件只读核对完成").await.unwrap();
        let after_firmware = core.list_plans(&theme.id).await.into_iter().find(|p| p.id == plan.id).unwrap();
        assert_eq!(after_firmware.status, "running");
        assert_eq!(after_firmware.step_statuses, vec!["completed", "dispatched"]);
        assert!(after_firmware.step_session_ids[1].is_some(), "verification session should be dispatched after dependency completes");
        let sessions = core.list_sessions(&snapshot.root).await;
        let specialists: Vec<_> = sessions.iter().filter(|s| s.kind.as_deref() == Some("specialist")).collect();
        assert_eq!(specialists.len(), 2);
        assert!(specialists.iter().any(|s| s.role_id.as_deref() == Some("verification") && s.task_id.as_deref() == Some(theme.id.as_str())));
        let verification_session = after_firmware.step_session_ids[1].clone().unwrap();
        core.update_session(&verification_session, "completed").await.unwrap();
        core.notify_manager_task_done(&verification_session, "succeeded", "独立复核完成").await.unwrap();
        let done = core.list_plans(&theme.id).await.into_iter().find(|p| p.id == plan.id).unwrap();
        assert_eq!(done.status, "completed");
        assert_eq!(done.step_statuses, vec!["completed", "completed"]);
        let cycle = serde_json::json!({"title":"循环","summary":"循环依赖应被拒绝","steps":[
            {"roleId":"firmware_bsp","title":"A","goal":"a","dependsOn":[1]},
            {"roleId":"verification","title":"B","goal":"b","dependsOn":[0]}
        ]});
        assert!(core.propose_plan(&manager.worker_id, &group.id, &cycle).await.unwrap_err().contains("循环依赖"));
        let second_plan = core.propose_plan(&manager.worker_id, &group.id, &serde_json::json!({
            "title":"取消方案测试","summary":"取消后不再派出依赖步骤","steps":[
                {"roleId":"firmware_bsp","title":"根步骤","goal":"只读核对","dependsOn":[]},
                {"roleId":"verification","title":"依赖验证","goal":"复核根步骤","dependsOn":[0]}
            ]
        })).await.unwrap();
        let second_run = core.decide_plan(&second_plan.id, true).await.unwrap();
        assert_eq!(second_run.step_statuses, vec!["dispatched", "pending"]);
        let before_cancel = core.list_sessions(&snapshot.root).await.iter().filter(|s| s.kind.as_deref() == Some("specialist")).count();
        let cancelled = core.cancel_plan(&second_plan.id, "用户停止后续步骤").await.unwrap();
        assert_eq!(cancelled.status, "cancelled");
        assert_eq!(cancelled.step_statuses, vec!["dispatched", "cancelled"]);
        let root_session = second_run.step_session_ids[0].clone().unwrap();
        core.update_session(&root_session, "completed").await.unwrap();
        core.notify_manager_task_done(&root_session, "succeeded", "根步骤完成").await.unwrap();
        let after_cancel = core.list_plans(&theme.id).await.into_iter().find(|p| p.id == second_plan.id).unwrap();
        assert_eq!(after_cancel.status, "cancelled");
        assert_eq!(after_cancel.step_session_ids[1], None, "cancelled plan must not dispatch new dependent steps");
        let after_count = core.list_sessions(&snapshot.root).await.iter().filter(|s| s.kind.as_deref() == Some("specialist")).count();
        assert_eq!(after_count, before_cancel, "no new specialist session should be created after cancellation");
        let editable = core.propose_plan(&manager.worker_id, &group.id, &serde_json::json!({
            "title":"动态改派测试","summary":"只允许改派尚未派出的步骤","steps":[
                {"roleId":"firmware_bsp","title":"根步骤","goal":"只读核对","dependsOn":[]},
                {"roleId":"verification","title":"待派验证","goal":"复核根步骤","dependsOn":[0]}
            ]
        })).await.unwrap();
        let reassigned_pending = core.reassign_plan_step(&editable.id, 1, "firmware_bsp").await.unwrap();
        assert_eq!(reassigned_pending.steps[1].role_id, "firmware_bsp");
        assert_eq!(reassigned_pending.status, "pending_approval");
        let editable_run = core.decide_plan(&editable.id, true).await.unwrap();
        assert_eq!(editable_run.step_statuses, vec!["dispatched", "pending"]);
        let reassigned_running = core.reassign_plan_step(&editable.id, 1, "verification").await.unwrap();
        assert_eq!(reassigned_running.steps[1].role_id, "verification");
        let active_error = core.reassign_plan_step(&editable.id, 0, "verification").await.unwrap_err();
        assert!(active_error.contains("pending"), "already dispatched step must not be reassigned: {active_error}");
    }

    #[test]
    fn worktree_isolation_collects_diff_without_touching_main_working_tree() {
        let base = temp_data("worktree");
        let repo = base.join("fixture-repo");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git").arg("-C").arg(&repo).args(args).output().expect("git should be available");
            assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "kittybro-test@example.invalid"]);
        git(&["config", "user.name", "KittyBro Test"]);
        std::fs::write(repo.join("README.md"), "base content\n").unwrap();
        git(&["add", "README.md"]);
        git(&["commit", "-q", "-m", "base"]);
        let head_before = std::process::Command::new("git").arg("-C").arg(&repo).args(["rev-parse", "HEAD"]).output().unwrap();
        let data = base.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let info = worktree::prepare(&data, repo.to_str().unwrap(), "task-fixture").unwrap();
        let wt = PathBuf::from(&info.path);
        assert!(wt.is_dir());
        assert!(!info.base_branch.is_empty());
        assert_eq!(std::fs::read_to_string(wt.join("README.md")).unwrap().trim(), "base content");
        std::fs::write(wt.join("README.md"), "base content\nworker change\n").unwrap();
        std::fs::write(wt.join("new-file.txt"), "untracked artifact\n").unwrap();
        let diff = worktree::collect_diff("task-fixture", &wt, &info.base_sha, &info.base_branch).unwrap();
        assert!(diff.files.iter().any(|f| f.path == "README.md" && f.status.contains('M')));
        assert!(diff.files.iter().any(|f| f.path == "new-file.txt" && f.status.contains("??")));
        assert!(diff.diff.contains("+worker change"), "tracked modification should appear in diff: {}", diff.diff);
        assert_eq!(std::fs::read_to_string(repo.join("README.md")).unwrap().trim(), "base content", "main working tree must stay untouched");
        assert!(!repo.join("new-file.txt").exists());
        let head_after = std::process::Command::new("git").arg("-C").arg(&repo).args(["rev-parse", "HEAD"]).output().unwrap();
        assert_eq!(head_before.stdout, head_after.stdout, "HEAD must not move");
        let frozen = worktree::freeze(&data, "task-fixture", &wt, &info.base_sha).unwrap();
        assert_ne!(frozen.commit_sha, info.base_sha, "freeze should commit worker changes on detached HEAD");
        assert!(frozen.changed_files.iter().any(|f| f == "README.md"));
        assert!(frozen.changed_files.iter().any(|f| f == "new-file.txt"), "freeze must include untracked worker files: {:?}", frozen.changed_files);
        assert!(PathBuf::from(&frozen.patch_path).is_file());
        assert!(!frozen.patch_sha.is_empty());
        assert!(std::fs::read_to_string(&frozen.patch_path).unwrap().contains("new-file.txt"));
        assert_eq!(std::fs::read_to_string(repo.join("README.md")).unwrap().trim(), "base content");
        worktree::discard(repo.to_str().unwrap(), &wt).unwrap();
        assert!(!wt.exists(), "discard should remove the worktree directory");
        let list = std::process::Command::new("git").arg("-C").arg(&repo).args(["worktree", "list", "--porcelain"]).output().unwrap();
        assert!(!String::from_utf8_lossy(&list.stdout).contains("task-fixture"));
    }

    #[tokio::test]
    async fn verifier_verdict_requires_current_evidence_and_human_accept_gate() {
        let base = temp_data("verdict");
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git").arg("-C").arg(&repo).args(args).output().unwrap();
            assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "kittybro-test@example.invalid"]);
        git(&["config", "user.name", "KittyBro Test"]);
        std::fs::write(repo.join("README.md"), "base\n").unwrap();
        git(&["add", "README.md"]);
        git(&["commit", "-q", "-m", "base"]);
        let data = base.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let core = core::Core::new(data.clone()).await.unwrap();
        let snapshot = core.open_project(repo.to_str().unwrap()).await.unwrap();
        let now = now_ms();
        let worker = |id: &str, name: &str| gateway::RemoteWorker {
            worker_id: id.into(), name: name.into(), tool: "dsh".into(), model: None, token: "test".into(),
            capabilities: vec!["read_project".into()], created_at: now, last_seen_at: now, status: "connected".into(),
        };
        let manager = worker("verdict-manager", "总管");
        let verifier = worker("verdict-verifier", "验证工程师");
        core.sync_remote_members(&[manager.clone(), verifier.clone()]).await;
        core.assign_role(&format!("member-{}", manager.worker_id), Some("chief_of_staff")).await.unwrap();
        core.assign_role(&format!("member-{}", verifier.worker_id), Some("verification")).await.unwrap();
        let task = core.create_task(&snapshot.root, "冻结验证测试", "", None, None).await.unwrap();
        let group = core.group_session_for_task(&task.id).await.unwrap();
        let mut prepared = core.ensure_task_worktree(&task.id).await.unwrap();
        std::fs::write(PathBuf::from(prepared.worktree_path.as_ref().unwrap()).join("worker-change.txt"), "change\n").unwrap();
        prepared = core.freeze_task_worktree(&task.id).await.unwrap();
        let frozen_commit = prepared.frozen_commit.clone().unwrap();
        assert!(PathBuf::from(prepared.frozen_patch.as_ref().unwrap()).is_file());
        let (_, verifier_session) = core.manager_assign(&manager.worker_id, &group.id, &serde_json::json!({"roleId":"verification","goal":"独立检查冻结产物"})).await.unwrap();
        assert!(core.publish_accepted_branch(&task.id, "kittybro/test-review").await.unwrap_err().contains("人审接受"));
        assert_eq!(core.review_task(&task.id, "accepted", "").await.unwrap_err(), "接受产物前需要独立验证工程师对当前冻结提交给出 PASS Verdict");
        let no_evidence = core.submit_verdict(&verifier.worker_id, &verifier_session.id, &serde_json::json!({"outcome":"pass","summary":"无证据"})).await;
        assert!(no_evidence.unwrap_err().contains("证据"));
        let ev_dir = data.join("evidence").join(&task.id);
        std::fs::create_dir_all(&ev_dir).unwrap();
        let evidence_path = crate::clean_path(&ev_dir.join("evidence-test.json"));
        let evidence = serde_json::json!({
            "id":"evidence-test","taskId":task.id,"sessionId":verifier_session.id,"memberId":format!("member-{}",verifier.worker_id),
            "adapterId":"rm-electrical-basic","adapterTitle":"fixture basic","command":"fixture","cwd":prepared.worktree_path,
            "commitSha":frozen_commit,"baseSha":prepared.base_sha,"exitCode":0,"timedOut":false,"durationMs":1,
            "stdout":"PASS","stderr":"","stdoutTruncated":false,"stderrTruncated":false,"verdict":"pass","evidencePath":evidence_path,"createdAt":now
        });
        std::fs::write(&evidence_path, serde_json::to_vec(&evidence).unwrap()).unwrap();
        let indexed = core.list_verification_evidence(&task.id).await;
        assert_eq!(indexed.len(), 1, "evidence index should discover saved evidence JSON");
        assert_eq!(indexed[0].id, "evidence-test");
        assert_eq!(indexed[0].verdict, "pass");
        assert_eq!(indexed[0].member_name.as_deref(), Some("验证工程师"));
        assert!(indexed[0].session_title.as_deref().unwrap_or("").contains("独立验证"));
        assert_eq!(indexed[0].commit_sha, frozen_commit);
        let verdict = core.submit_verdict(&verifier.worker_id, &verifier_session.id, &serde_json::json!({"outcome":"pass","summary":"基础检查通过，仅覆盖适配器范围","evidenceIds":["evidence-test"]})).await.unwrap();
        assert_eq!(verdict.outcome, "pass");
        assert_eq!(verdict.commit_sha, frozen_commit);
        let verdicts = core.list_verdicts(&task.id).await;
        assert_eq!(verdicts.len(), 1);
        let accepted = core.review_task(&task.id, "accepted", "证据在当前冻结提交上通过").await.unwrap();
        assert_eq!(accepted.review_status.as_deref(), Some("accepted"));
        assert_eq!(accepted.review_note.as_deref(), Some("证据在当前冻结提交上通过"));
        let memory_drafts = core.memory.dispatch("list_threads", &serde_json::json!({"root": accepted.project_root, "scope": "project", "status": "draft"})).unwrap();
        let draft_thread = memory_drafts["threads"].as_array().unwrap().iter().find(|t| t["sourceKind"] == "task_accept" && t["sourceRef"] == task.id).expect("accepted task should auto-create a draft forum thread");
        let draft_detail = core.memory.dispatch("get_thread", &serde_json::json!({"thread_id": draft_thread["id"]})).unwrap();
        let draft_fact = draft_detail["facts"].as_array().unwrap().first().expect("auto draft should contain a draft fact");
        assert_eq!(draft_fact["status"], "draft", "human acceptance must not auto-verify a reusable fact");
        let evidence_kinds: Vec<&str> = draft_fact["evidence"].as_array().unwrap().iter().filter_map(|e| e["kind"].as_str()).collect();
        assert!(evidence_kinds.contains(&"task") && evidence_kinds.contains(&"commit") && evidence_kinds.contains(&"verdict"), "auto draft should link task/commit/verdict evidence: {evidence_kinds:?}");
        let published = core.publish_accepted_branch(&task.id, "kittybro/test-review").await.unwrap();
        assert_eq!(published.review_branch.as_deref(), Some("kittybro/test-review"));
        let branch_out = std::process::Command::new("git").arg("-C").arg(&repo).args(["rev-parse", "refs/heads/kittybro/test-review"]).output().unwrap();
        assert!(branch_out.status.success());
        assert_eq!(String::from_utf8_lossy(&branch_out.stdout).trim(), accepted.frozen_commit.as_deref().unwrap());
        let head_branch = std::process::Command::new("git").arg("-C").arg(&repo).args(["rev-parse", "--abbrev-ref", "HEAD"]).output().unwrap();
        assert_ne!(String::from_utf8_lossy(&head_branch.stdout).trim(), "kittybro/test-review", "publishing a review branch must not switch the main working tree");
        assert_eq!(std::fs::read_to_string(repo.join("README.md")).unwrap().trim(), "base");
        assert!(core.publish_accepted_branch(&task.id, "main").await.unwrap_err().contains("kittybro/"));
        let exported = core.export_evidence_bundle(&task.id).await.unwrap();
        let bundle = PathBuf::from(&exported.path);
        assert!(bundle.join("manifest.json").is_file());
        assert!(bundle.join("verdicts.json").is_file());
        assert!(bundle.join("task.json").is_file());
        assert!(exported.files.iter().any(|f| f.starts_with("evidence-")));
        assert!(exported.files.iter().any(|f| f.starts_with("freeze-") && f.ends_with(".patch")));
        let manifest: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(bundle.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["frozenCommit"], accepted.frozen_commit.clone().unwrap());
        assert_eq!(manifest["reviewStatus"], "accepted");
    }

    #[tokio::test]
    async fn failed_verdict_rework_targets_original_writer_and_new_freeze_invalidates_old_verdict() {
        let base = temp_data("rework");
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git").arg("-C").arg(&repo).args(args).output().unwrap();
            assert!(out.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&out.stderr));
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "kittybro-test@example.invalid"]);
        git(&["config", "user.name", "KittyBro Test"]);
        std::fs::write(repo.join("README.md"), "base\n").unwrap();
        git(&["add", "README.md"]);
        git(&["commit", "-q", "-m", "base"]);
        let data = base.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let core = core::Core::new(data.clone()).await.unwrap();
        let snapshot = core.open_project(repo.to_str().unwrap()).await.unwrap();
        let now = now_ms();
        let worker = |id: &str, name: &str| gateway::RemoteWorker {
            worker_id: id.into(), name: name.into(), tool: "dsh".into(), model: None, token: "test".into(),
            capabilities: vec!["read_project".into()], created_at: now, last_seen_at: now, status: "connected".into(),
        };
        let manager = worker("rework-manager", "总管");
        let firmware = worker("rework-firmware", "固件实现者");
        let verifier = worker("rework-verifier", "验证工程师");
        core.sync_remote_members(&[manager.clone(), firmware.clone(), verifier.clone()]).await;
        core.assign_role(&format!("member-{}", manager.worker_id), Some("chief_of_staff")).await.unwrap();
        core.assign_role(&format!("member-{}", firmware.worker_id), Some("firmware_bsp")).await.unwrap();
        core.assign_role(&format!("member-{}", verifier.worker_id), Some("verification")).await.unwrap();
        let task = core.create_task(&snapshot.root, "返工闭环测试", "", None, None).await.unwrap();
        let group = core.group_session_for_task(&task.id).await.unwrap();
        let prepared = core.ensure_task_worktree(&task.id).await.unwrap();
        std::fs::write(PathBuf::from(prepared.worktree_path.as_ref().unwrap()).join("impl.txt"), "v1\n").unwrap();
        let first = core.freeze_task_worktree(&task.id).await.unwrap();
        let first_commit = first.frozen_commit.clone().unwrap();
        let (_, writer_session) = core.manager_assign(&manager.worker_id, &group.id, &serde_json::json!({"roleId":"firmware_bsp","goal":"实现边界说明","write":true})).await.unwrap();
        let (_, verifier_session) = core.manager_assign(&manager.worker_id, &group.id, &serde_json::json!({"roleId":"verification","goal":"独立检查实现","write":false})).await.unwrap();
        core.update_session(&writer_session.id, "completed").await.unwrap();
        let verdict = core.submit_verdict(&verifier.worker_id, &verifier_session.id, &serde_json::json!({"outcome":"fail","summary":"缺少边界说明","unresolved":["缺少边界说明"]})).await.unwrap();
        let rework_session = core.auto_rework_after_verdict(&verdict.id).await.unwrap().expect("fail verdict should auto-dispatch rework within budget");
        let updated = core.list_tasks(&snapshot.root).await.into_iter().find(|t| t.id == task.id).unwrap();
        assert_eq!(updated.rework_count, 1);
        assert_eq!(updated.last_rework_verdict_id.as_deref(), Some(verdict.id.as_str()));
        assert!(rework_session.write_enabled, "rework should be dispatched as a writable worktree task");
        assert!(rework_session.title.starts_with("自动返工"), "rework title: {}", rework_session.title);
        assert_eq!(rework_session.member_id, writer_session.member_id, "rework must target original implementer");
        assert_eq!(rework_session.workspace_path, writer_session.workspace_path);
        let active_error = core.review_task(&task.id, "accepted", "").await.unwrap_err();
        assert!(active_error.contains("返工"), "human acceptance must wait for active rework: {active_error}");
        let wt = PathBuf::from(prepared.worktree_path.as_ref().unwrap());
        std::fs::write(wt.join("impl.txt"), "v1\nv2 boundary explained\n").unwrap();
        let second = core.freeze_task_worktree(&task.id).await.unwrap();
        let second_commit = second.frozen_commit.clone().unwrap();
        assert_ne!(second_commit, first_commit);
        assert_eq!(second.review_status, None);
        assert!(second.rework_count == 1);
        assert!(!second.awaiting_reverify, "auto reverify should clear the pending flag");
        let auto_reverify_id = second.last_auto_reverify_session_id.clone().expect("rework freeze should auto-dispatch independent reverification");
        let auto_reverify = core.get_session(&auto_reverify_id).await.unwrap();
        assert_eq!(auto_reverify.role_id.as_deref(), Some("verification"));
        assert_eq!(auto_reverify.kind.as_deref(), Some("specialist"));
        assert!(!auto_reverify.write_enabled, "auto reverify must be a read-only verification session");
        assert!(auto_reverify.title.starts_with("重新验证"), "reverify title: {}", auto_reverify.title);
        core.update_session(&rework_session.id, "completed").await.unwrap();
        let second_fail = core.submit_verdict(&verifier.worker_id, &auto_reverify.id, &serde_json::json!({"outcome":"fail","summary":"边界说明仍不足","unresolved":["补充失败路径说明"]})).await.unwrap();
        let third_session = core.auto_rework_after_verdict(&second_fail.id).await.unwrap().expect("second fail should auto-dispatch within budget");
        let third_task = core.list_tasks(&snapshot.root).await.into_iter().find(|t| t.id == task.id).unwrap();
        assert_eq!(third_task.rework_count, 2);
        let exhausted_error = core.request_rework(&manager.worker_id, &group.id, &serde_json::json!({"verdictId": second_fail.id, "notes":"应被预算拦截"})).await.unwrap_err();
        assert!(exhausted_error.contains("返工预算上限"), "{exhausted_error}");
        let exhausted_task = core.list_tasks(&snapshot.root).await.into_iter().find(|t| t.id == task.id).unwrap();
        assert!(exhausted_task.retry_exhausted, "exhausting retry budget must surface a structured user escalation flag");
        let verdicts = core.list_verdicts(&task.id).await;
        assert_eq!(verdicts.len(), 2);
        assert!(verdicts.iter().any(|v| v.commit_sha == first_commit), "old verdict remains history bound to old commit");
        assert!(verdicts.iter().any(|v| v.commit_sha == second_commit), "second fail verdict binds the newly frozen commit");
        core.update_session(&writer_session.id, "completed").await.unwrap();
        core.update_session(&rework_session.id, "completed").await.unwrap();
        core.update_session(&third_session.id, "completed").await.unwrap();
        let no_pass_error = core.review_task(&task.id, "accepted", "").await.unwrap_err();
        assert!(no_pass_error.contains("PASS Verdict"), "new freeze must require a fresh pass verdict: {no_pass_error}");
    }
}
