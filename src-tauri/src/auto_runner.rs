//! Real headless auto-runner for externally recruited Agents.
//!
//! The file mailbox is pull-based. Conversational desktop Agents (DSH,
//! WorkBuddy, ZCode, ...) only execute while they have an active turn, so a
//! message sitting in `gateway/inbox/<worker>/pending` otherwise waits until
//! the user manually talks to the Agent again. This module keeps the durable
//! mailbox, but when a pending message exists it launches the installed CLI
//! of the same Agent product in headless mode and asks it to run `inbox`,
//! then `reply` / `done` through the normal gateway. Replies are therefore
//! produced by the real external Agent, never by this module.

use crate::core::Core;
use crate::gateway::{InboxMessage, RemoteWorker};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::process::Command;
use tokio::task::JoinHandle;

const RUN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MAX_ATTEMPTS_PER_SIGNATURE: u32 = 2;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DSH_HEADLESS_PATCH: &str = r#"- id: llm-pi-ai
  config:
    providers:
      opencode-go:
        apiKeyEnv: OPENCODE_GO_API_KEY
        models:
          - id: deepseek-v4.1-flash
            name: DeepSeek V4.1 Flash 1214
            contextWindow: 1000000
            maxTokens: 384000
            input:
              - text
              - image
- id: agent-default-model
  config:
    provider: opencode-go
    model: deepseek-v4.1-flash
"#;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RunnerKind {
    Dsh,
    WorkBuddy,
    ZCode,
}

impl RunnerKind {
    fn from_tool(tool: &str) -> Option<Self> {
        let t = tool.trim().to_ascii_lowercase();
        if t == "dsh" || t.contains("deepseek") || t.contains("harness") {
            Some(Self::Dsh)
        } else if t.contains("workbuddy") || t.contains("codebuddy") {
            Some(Self::WorkBuddy)
        } else if t.contains("zcode") {
            Some(Self::ZCode)
        } else {
            None
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Dsh => "DeepSeek Harness",
            Self::WorkBuddy => "WorkBuddy / CodeBuddy",
            Self::ZCode => "ZCode",
        }
    }

    fn log_slug(self) -> &'static str {
        match self {
            Self::Dsh => "dsh",
            Self::WorkBuddy => "workbuddy",
            Self::ZCode => "zcode",
        }
    }
}

pub fn capability_label(tool: &str) -> Option<&'static str> {
    RunnerKind::from_tool(tool).map(RunnerKind::label)
}

struct RunnerPlan {
    kind: RunnerKind,
    program: PathBuf,
    args: Vec<OsString>,
    envs: Vec<(String, OsString)>,
    env_removes: Vec<String>,
    cwd: PathBuf,
}

struct RunOutcome {
    exit_code: Option<i32>,
    elapsed_ms: u128,
    stdout_tail: String,
    stderr_tail: String,
    spawn_error: Option<String>,
    log_path: PathBuf,
}

struct ActiveRun {
    worker_id: String,
    worker_name: String,
    label: &'static str,
    pending_ids: Vec<String>,
    session_ids: Vec<String>,
    signature: String,
    handle: JoinHandle<RunOutcome>,
}

struct FailureState {
    signature: String,
    attempts: u32,
    next_retry_at: u64,
}

struct AutoRunner {
    data_dir: PathBuf,
    active: HashMap<String, ActiveRun>,
    failures: HashMap<String, FailureState>,
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn first_file(candidates: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|p| p.is_file())
}

fn find_on_path(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn home_dir() -> Option<PathBuf> {
    env_path("USERPROFILE").or_else(|| env_path("HOME"))
}

fn ps_quote(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\\\""))
}

fn write_if_changed(path: &Path, content: &str) -> Result<(), String> {
    if fs::read_to_string(path).ok().as_deref() == Some(content) {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建自动唤起目录失败：{e}"))?;
    }
    fs::write(path, content).map_err(|e| format!("写入自动唤起配置失败：{e}"))
}

/// Read one named plaintext reference from DSH's own `refs:` credentials map.
/// The value is handed only to the child process environment and is never
/// logged or returned in an error/event.
fn read_credential_ref(path: &Path, key: &str) -> Option<String> {
    let text = fs::read_to_string(path).ok()?;
    let mut in_refs = false;
    for line in text.lines() {
        let is_indented = line.chars().next().map(char::is_whitespace).unwrap_or(false);
        if !is_indented {
            in_refs = line.starts_with("refs:");
            continue;
        }
        if !in_refs {
            continue;
        }
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix(key).and_then(|v| v.strip_prefix(':')) else {
            continue;
        };
        let value = rest.trim().trim_matches('"').trim_matches('\'').trim();
        if !value.is_empty() {
            return Some(value.to_string());
        }
    }
    None
}

fn dsh_executable() -> Option<PathBuf> {
    let mut candidates = Vec::<PathBuf>::new();
    if let Some(path) = env_path("KITTYBRO_DSH_EXE") {
        candidates.push(path);
    }
    if let Some(path) = env_path("DSH_NODE_EXECUTABLE") {
        candidates.push(path);
    }
    if let Some(local) = env_path("LOCALAPPDATA") {
        candidates.push(local.join(r"Programs\DeepSeek Harness\DeepSeek Harness.exe"));
    }
    candidates.push(PathBuf::from(r"D:\DSH\DeepSeek Harness.exe"));
    if let Some(pf) = env_path("PROGRAMFILES") {
        candidates.push(pf.join(r"DeepSeek Harness\DeepSeek Harness.exe"));
    }
    first_file(candidates)
}

fn build_dsh_plan(
    worker: &RemoteWorker,
    data_dir: &Path,
    cwd: &Path,
    prompt: &str,
) -> Result<RunnerPlan, String> {
    let exe = dsh_executable().ok_or_else(|| "未找到 DeepSeek Harness 安装（可用 KITTYBRO_DSH_EXE 指定）".to_string())?;
    let exe_dir = exe.parent().ok_or_else(|| "DeepSeek Harness 路径没有父目录".to_string())?;
    let cli_js = exe_dir
        .join(r"resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js");
    // Electron's patched fs resolves paths inside app.asar even though the
    // ordinary Windows filesystem cannot stat a child of the archive. The
    // CLI launches through DeepSeek Harness.exe (ELECTRON_RUN_AS_NODE), so do
    // not reject this virtual path with Path::is_file().
    let dsh_home = env_path("DSH_HOME").or_else(|| home_dir().map(|h| h.join(".dsh"))).ok_or_else(|| "无法定位 DSH_HOME".to_string())?;
    let overlay = data_dir.join(r"gateway\runners\dsh-headless-opencode.yml");
    write_if_changed(&overlay, DSH_HEADLESS_PATCH)?;
    let api_key = std::env::var("OPENCODE_GO_API_KEY")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| read_credential_ref(&dsh_home.join(".credentials.yaml"), "OPENCODE_GO_API_KEY"))
        .ok_or_else(|| "DSH 缺少 OPENCODE_GO_API_KEY 凭据引用；请先在 DSH 桌面端配置可用模型".to_string())?;
    let args = vec![
        OsString::from("--expose-internals"),
        cli_js.into_os_string(),
        OsString::from("--profile"),
        OsString::from("headless"),
        OsString::from("--patch"),
        overlay.into_os_string(),
        OsString::from("--permission-mode"),
        OsString::from("danger-full-access"),
        OsString::from("--approval-policy"),
        OsString::from("never"),
        OsString::from(prompt),
    ];
    let _ = worker;
    Ok(RunnerPlan {
        kind: RunnerKind::Dsh,
        program: exe,
        args,
        envs: vec![("OPENCODE_GO_API_KEY".into(), OsString::from(api_key))],
        env_removes: Vec::new(),
        cwd: cwd.to_path_buf(),
    })
}

fn zcode_script() -> Option<PathBuf> {
    let mut candidates = Vec::<PathBuf>::new();
    if let Some(path) = env_path("KITTYBRO_ZCODE_CLI") {
        candidates.push(path);
    }
    candidates.push(PathBuf::from(r"D:\ZCode\resources\glm\zcode.cjs"));
    if let Some(local) = env_path("LOCALAPPDATA") {
        candidates.push(local.join(r"Programs\ZCode\resources\glm\zcode.cjs"));
    }
    if let Some(pf) = env_path("PROGRAMFILES") {
        candidates.push(pf.join(r"ZCode\resources\glm\zcode.cjs"));
    }
    first_file(candidates)
}

fn build_zcode_plan(_worker: &RemoteWorker, _data_dir: &Path, cwd: &Path, prompt: &str) -> Result<RunnerPlan, String> {
    let script = zcode_script().ok_or_else(|| "未找到 ZCode CLI（可用 KITTYBRO_ZCODE_CLI 指定 zcode.cjs）".to_string())?;
    let resources = script
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| "ZCode CLI 路径层级异常".to_string())?;
    let provider = resources.join(r"config\provider\zcode-builtin.json");
    if !provider.is_file() {
        return Err(format!("ZCode 缺少内置 provider 配置：{}", provider.display()));
    }
    let node = env_path("KITTYBRO_NODE_EXE")
        .or_else(|| find_on_path(&["node.exe", "node"]))
        .ok_or_else(|| "未找到 Node.js（可用 KITTYBRO_NODE_EXE 指定）".to_string())?;
    let args = vec![
        script.into_os_string(),
        OsString::from("-p"),
        OsString::from(prompt),
        OsString::from("--mode"),
        OsString::from("yolo"),
        OsString::from("--cwd"),
        cwd.as_os_str().to_os_string(),
        OsString::from("--no-color"),
    ];
    Ok(RunnerPlan {
        kind: RunnerKind::ZCode,
        program: node,
        args,
        envs: vec![
            ("ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE".into(), provider.as_os_str().to_os_string()),
            ("ZCODE_BUILTIN_PROVIDER_CONFIG_FILE".into(), provider.as_os_str().to_os_string()),
        ],
        env_removes: vec!["ELECTRON_RUN_AS_NODE".into()],
        cwd: cwd.to_path_buf(),
    })
}

fn workbuddy_bundle() -> Option<(PathBuf, PathBuf)> {
    let mut roots = Vec::<PathBuf>::new();
    if let Some(root) = env_path("KITTYBRO_WORKBUDDY_ROOT") {
        roots.push(root);
    }
    roots.push(PathBuf::from(r"D:\WorkBuddy"));
    if let Some(local) = env_path("LOCALAPPDATA") {
        roots.push(local.join(r"Programs\WorkBuddy"));
    }
    if let Some(pf) = env_path("PROGRAMFILES") {
        roots.push(pf.join(r"WorkBuddy"));
    }
    for root in roots {
        let mut dirs = Vec::<PathBuf>::new();
        let versions = root.join("versions");
        if let Ok(entries) = fs::read_dir(&versions) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    dirs.push(entry.path());
                }
            }
        }
        dirs.push(root.clone());
        dirs.sort();
        dirs.reverse();
        for dir in dirs {
            let exe = dir.join("WorkBuddy-app.exe");
            let script = dir.join(r"resources\app.asar.unpacked\cli\bin\codebuddy");
            if exe.is_file() && script.is_file() {
                return Some((exe, script));
            }
        }
    }
    None
}

fn build_workbuddy_plan(_worker: &RemoteWorker, _data_dir: &Path, cwd: &Path, prompt: &str) -> Result<RunnerPlan, String> {
    let (exe, script) = workbuddy_bundle().ok_or_else(|| "未找到 WorkBuddy 自带的 CodeBuddy CLI".to_string())?;
    let mut envs = vec![
        ("ELECTRON_RUN_AS_NODE".into(), OsString::from("1")),
        ("CODEBUDDY_FORCE_LITE_WB_BUNDLE".into(), OsString::from("1")),
    ];
    for name in ["KITTYBRO_WORKBUDDY_API_KEY", "KITTYBRO_WORKBUDDY_AUTH_TOKEN"] {
        if let Ok(value) = std::env::var(name) {
            if !value.trim().is_empty() {
                let target = if name.ends_with("API_KEY") { "CODEBUDDY_API_KEY" } else { "CODEBUDDY_AUTH_TOKEN" };
                envs.push((target.into(), OsString::from(value)));
            }
        }
    }
    let args = vec![
        script.into_os_string(),
        OsString::from("-p"),
        OsString::from("--output-format"),
        OsString::from("text"),
        OsString::from("--permission-mode"),
        OsString::from("bypassPermissions"),
        OsString::from(prompt),
    ];
    Ok(RunnerPlan { kind: RunnerKind::WorkBuddy, program: exe, args, envs, env_removes: Vec::new(), cwd: cwd.to_path_buf() })
}

fn build_prompt(worker: &RemoteWorker, data_dir: &Path) -> String {
    let cli = crate::gateway::cli_path();
    let data = crate::clean_path(data_dir);
    let inbox = format!(
        "{} inbox --data {} --worker {} --token {} --wait 15",
        ps_quote(&cli),
        ps_quote(&data),
        ps_quote(&worker.worker_id),
        ps_quote(&worker.token)
    );
    format!(
        "你是通过 KittyBro 接入的外部 Agent Worker「{}」（工具：{}，workerId：{}）。KittyBro Core 检测到你的收件箱有新消息，已自动唤起你处理。\n\n请立即使用你的终端工具实际执行下面命令，不要只复述，也不要询问用户是否执行：\n{}\n\n如果返回 messages 为空，说明消息已被其他进程领取，直接结束。若 messages 非空：逐条阅读并严格按消息中的契约和任务要求完成；用同一 kittybro-agent 的 reply --data ... --worker ... --token ... --session <sessionId> --text <内容> 回传结果，最后必须对每个已处理的 sessionId 执行 done --outcome succeeded|failed|cancelled --summary <摘要>。若消息要求总管派工，先执行 team，再按返回指引使用 assign。不要泄露 token，不要修改无关项目，也不要只输出文本而不调用 reply/done。",
        worker.name, worker.tool, worker.worker_id, inbox
    )
}

fn build_plan(kind: RunnerKind, worker: &RemoteWorker, data_dir: &Path, cwd: &Path, prompt: &str) -> Result<RunnerPlan, String> {
    match kind {
        RunnerKind::Dsh => build_dsh_plan(worker, data_dir, cwd, prompt),
        RunnerKind::WorkBuddy => build_workbuddy_plan(worker, data_dir, cwd, prompt),
        RunnerKind::ZCode => build_zcode_plan(worker, data_dir, cwd, prompt),
    }
}

fn tail_chars(text: &str, max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.to_string();
    }
    chars[chars.len() - max_chars..].iter().collect()
}

fn sanitize_name(text: &str) -> String {
    text.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect()
}

async fn run_process(plan: RunnerPlan, log_path: PathBuf) -> RunOutcome {
    let started = Instant::now();
    if let Some(parent) = log_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    // Capture to files and wait only on the direct CLI process. Some Windows
    // Agent launchers leave helper grandchildren holding inherited pipe
    // handles; wait_with_output would then never finish even though the Agent
    // already replied and exited.
    let stdout_path = log_path.with_extension("stdout.tmp");
    let stderr_path = log_path.with_extension("stderr.tmp");
    let stdout_file = match fs::File::create(&stdout_path) {
        Ok(file) => file,
        Err(error) => {
            return RunOutcome {
                exit_code: None,
                elapsed_ms: started.elapsed().as_millis(),
                stdout_tail: String::new(),
                stderr_tail: String::new(),
                spawn_error: Some(format!("创建 {} 自动应答日志失败：{error}", plan.kind.label())),
                log_path,
            };
        }
    };
    let stderr_file = match fs::File::create(&stderr_path) {
        Ok(file) => file,
        Err(error) => {
            let _ = fs::remove_file(&stdout_path);
            return RunOutcome {
                exit_code: None,
                elapsed_ms: started.elapsed().as_millis(),
                stdout_tail: String::new(),
                stderr_tail: String::new(),
                spawn_error: Some(format!("创建 {} 自动应答日志失败：{error}", plan.kind.label())),
                log_path,
            };
        }
    };
    let mut cmd = Command::new(&plan.program);
    cmd.args(&plan.args)
        .current_dir(&plan.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout_file))
        .stderr(Stdio::from(stderr_file))
        .kill_on_drop(true);
    for (key, value) in &plan.envs {
        cmd.env(key, value);
    }
    for key in &plan.env_removes {
        cmd.env_remove(key);
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            let _ = fs::remove_file(&stdout_path);
            let _ = fs::remove_file(&stderr_path);
            return RunOutcome {
                exit_code: None,
                elapsed_ms: started.elapsed().as_millis(),
                stdout_tail: String::new(),
                stderr_tail: String::new(),
                spawn_error: Some(format!("启动 {} 失败：{error}", plan.kind.label())),
                log_path,
            };
        }
    };
    let waited = tokio::time::timeout(RUN_TIMEOUT, child.wait()).await;
    let elapsed_ms = started.elapsed().as_millis();
    let (exit_code, success, spawn_error) = match waited {
        Ok(Ok(status)) => (status.code(), status.success(), None),
        Ok(Err(error)) => (None, false, Some(format!("等待 {} 进程失败：{error}", plan.kind.label()))),
        Err(_) => (None, false, Some(format!("{} 自动应答超时（{} 秒）", plan.kind.label(), RUN_TIMEOUT.as_secs()))),
    };
    let stdout = fs::read_to_string(&stdout_path).unwrap_or_default();
    let stderr = fs::read_to_string(&stderr_path).unwrap_or_default();
    let _ = fs::remove_file(&stdout_path);
    let _ = fs::remove_file(&stderr_path);
    let mut log = String::new();
    log.push_str(&format!("agent={}\nexit={:?}\nsuccess={}\nelapsed_ms={}\n", plan.kind.label(), exit_code, success, elapsed_ms));
    if let Some(error) = &spawn_error {
        log.push_str(&format!("runner_error={error}\n"));
    }
    log.push_str("\n--- stdout (tail) ---\n");
    log.push_str(&tail_chars(&stdout, 24000));
    log.push_str("\n--- stderr (tail) ---\n");
    log.push_str(&tail_chars(&stderr, 12000));
    let _ = fs::write(&log_path, log);
    RunOutcome {
        exit_code,
        elapsed_ms,
        stdout_tail: tail_chars(&stdout, 1200),
        stderr_tail: tail_chars(&stderr, 1600),
        spawn_error,
        log_path,
    }
}

fn compact_excerpt(text: &str, max_chars: usize) -> String {
    let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = compact.chars().take(max_chars).collect();
    if compact.chars().count() > max_chars { format!("{clipped}…") } else { clipped }
}

fn friendly_failure(out: &RunOutcome, label: &str) -> String {
    if let Some(error) = &out.spawn_error {
        return error.clone();
    }
    let haystack = format!("{}\n{}", out.stdout_tail, out.stderr_tail).to_ascii_lowercase();
    let detail = if !out.stderr_tail.trim().is_empty() { compact_excerpt(&out.stderr_tail, 360) } else { compact_excerpt(&out.stdout_tail, 360) };
    if haystack.contains("authentication required") || haystack.contains("401") || haystack.contains("sign in") || haystack.contains("login") {
        format!("{label} 无界面 CLI 的登录已失效或与桌面端会话分离（exit={:?}）。请在对应 CLI 重新登录，或配置可用的 API 凭据；原始诊断：{}", out.exit_code, detail)
    } else {
        format!("{label} 自动应答进程结束但未完成回复（exit={:?}，{}ms）：{}", out.exit_code, out.elapsed_ms, detail)
    }
}

fn read_workers(data_dir: &Path) -> Vec<RemoteWorker> {
    let mut workers = Vec::new();
    let Ok(entries) = fs::read_dir(data_dir.join("gateway").join("workers")) else { return workers; };
    for entry in entries.flatten() {
        if entry.path().extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(text) = fs::read_to_string(entry.path()) {
            if let Ok(worker) = serde_json::from_str::<RemoteWorker>(&text) {
                workers.push(worker);
            }
        }
    }
    workers
}

fn read_pending(inbox_dir: &Path) -> Vec<InboxMessage> {
    let mut messages = Vec::new();
    let Ok(entries) = fs::read_dir(inbox_dir.join("pending")) else { return messages; };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(text) = fs::read_to_string(path) {
            if let Ok(message) = serde_json::from_str::<InboxMessage>(&text) {
                messages.push(message);
            }
        }
    }
    messages.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    messages
}

fn unique_session_ids(messages: &[InboxMessage]) -> Vec<String> {
    let mut seen = HashSet::new();
    messages.iter().filter(|m| seen.insert(m.session_id.clone())).map(|m| m.session_id.clone()).collect()
}

impl AutoRunner {
    fn new(data_dir: PathBuf) -> Self {
        Self { data_dir, active: HashMap::new(), failures: HashMap::new() }
    }

    async fn reap_finished(&mut self, core: &Arc<Core>) {
        let finished: Vec<String> = self.active.iter().filter(|(_, run)| run.handle.is_finished()).map(|(id, _)| id.clone()).collect();
        for worker_id in finished {
            let Some(run) = self.active.remove(&worker_id) else { continue; };
            let outcome = match run.handle.await {
                Ok(outcome) => outcome,
                Err(error) => RunOutcome {
                    exit_code: None,
                    elapsed_ms: 0,
                    stdout_tail: String::new(),
                    stderr_tail: String::new(),
                    spawn_error: Some(format!("自动应答任务异常结束：{error}")),
                    log_path: self.data_dir.join(r"gateway\runners\logs\unknown.log"),
                },
            };
            let pending_dir = self.data_dir.join("gateway").join("inbox").join(&run.worker_id).join("pending");
            let still_pending: Vec<String> = run.pending_ids.iter().filter(|id| pending_dir.join(format!("{id}.json")).is_file()).cloned().collect();
            if !still_pending.is_empty() {
                let detail = friendly_failure(&outcome, run.label);
                let error = format!("{detail} 未领取消息 {} 条；消息仍保留在收件箱等待手动拉取或下次重试。日志：{}", still_pending.len(), outcome.log_path.display());
                self.record_failure(core, &run.worker_id, &run.worker_name, &run.session_ids, &run.signature, error).await;
                continue;
            }
            // The message was claimed. Give the mailbox watcher a short grace
            // period to consume the Agent's outbox done before deciding the
            // process ended without finishing.
            let mut unfinished = Vec::new();
            for _ in 0..6 {
                unfinished.clear();
                for sid in &run.session_ids {
                    if let Ok(session) = core.get_session(sid).await {
                        if session.status == "running" {
                            unfinished.push(sid.clone());
                        }
                    }
                }
                if unfinished.is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            if unfinished.is_empty() {
                self.failures.remove(&run.worker_id);
            } else {
                let detail = friendly_failure(&outcome, run.label);
                let error = format!("{detail} 消息已被领取，但进程退出后会话未收到 done；已解锁会话供重试。日志：{}", outcome.log_path.display());
                self.record_failure(core, &run.worker_id, &run.worker_name, &unfinished, &format!("{}:claimed-no-done", run.signature), error).await;
            }
        }
    }

    async fn record_failure(&mut self, core: &Arc<Core>, worker_id: &str, worker_name: &str, session_ids: &[String], signature: &str, error: String) {
        let now = crate::now_ms();
        let previous = self.failures.remove(worker_id);
        let (attempts, signature_changed) = match previous {
            Some(prev) if prev.signature == signature => (prev.attempts.saturating_add(1), false),
            _ => (1, true),
        };
        let retry_delay = 20_000u64.saturating_mul(u64::from(attempts.min(6)));
        self.failures.insert(
            worker_id.to_string(),
            FailureState { signature: signature.to_string(), attempts, next_retry_at: now + retry_delay },
        );
        for sid in session_ids {
            if let Ok(session) = core.get_session(sid).await {
                if session.status == "running" || signature_changed || attempts == 1 {
                    core.emit_event(
                        sid,
                        "agent.error",
                        Some("system"),
                        Some(format!("外部 Agent「{worker_name}」自动应答失败：{error}")),
                        Some(json!({"workerId": worker_id, "autoRunner": true, "attempt": attempts, "retryable": attempts < MAX_ATTEMPTS_PER_SIGNATURE})),
                    ).await;
                }
                if session.status == "running" {
                    let _ = core.update_session(sid, "ready").await;
                }
            }
        }
    }

    async fn poll(&mut self, core: &Arc<Core>) {
        self.reap_finished(core).await;
        if std::env::var("KITTYBRO_DISABLE_AUTO_RUNNER").ok().as_deref() == Some("1") {
            return;
        }
        let workers = read_workers(&self.data_dir);
        let workers: HashMap<String, RemoteWorker> = workers.into_iter().map(|w| (w.worker_id.clone(), w)).collect();
        let inbox_root = self.data_dir.join("gateway").join("inbox");
        let Ok(entries) = fs::read_dir(&inbox_root) else { return; };
        let now = crate::now_ms();
        for entry in entries.flatten() {
            if !entry.path().is_dir() {
                continue;
            }
            let worker_id = entry.file_name().to_string_lossy().to_string();
            if self.active.contains_key(&worker_id) {
                continue;
            }
            let Some(worker) = workers.get(&worker_id) else { continue; };
            if self.data_dir.join("gateway").join("control").join(&worker_id).join("cancel.json").exists() {
                continue;
            }
            let messages = read_pending(&entry.path());
            if messages.is_empty() {
                continue;
            }
            let signature = messages.iter().map(|m| m.id.clone()).collect::<Vec<_>>().join(",");
            if let Some(failure) = self.failures.get(&worker_id) {
                if failure.signature == signature && (failure.attempts >= MAX_ATTEMPTS_PER_SIGNATURE || now < failure.next_retry_at) {
                    continue;
                }
                if failure.signature != signature {
                    self.failures.remove(&worker_id);
                }
            }
            let session_ids = unique_session_ids(&messages);
            let label = match RunnerKind::from_tool(&worker.tool) {
                Some(kind) => kind.label(),
                None => {
                    let error = format!("工具“{}”尚未配置自动应答适配器；消息会保留在收件箱，请在对应 Agent 会话运行 inbox 拉取，或为本机配置受支持的无界面 CLI。", worker.tool);
                    self.record_failure(core, &worker_id, &worker.name, &session_ids, &signature, error).await;
                    continue;
                }
            };
            let cwd = {
                let mut dir = self.data_dir.clone();
                if let Some(sid) = session_ids.first() {
                    if let Ok(session) = core.get_session(sid).await {
                        let candidate = PathBuf::from(&session.project_root);
                        if candidate.is_dir() {
                            dir = candidate;
                        }
                    }
                }
                dir
            };
            let kind = RunnerKind::from_tool(&worker.tool).unwrap_or(RunnerKind::Dsh);
            let prompt = build_prompt(worker, &self.data_dir);
            let plan = match build_plan(kind, worker, &self.data_dir, &cwd, &prompt) {
                Ok(plan) => plan,
                Err(error) => {
                    self.record_failure(core, &worker_id, &worker.name, &session_ids, &signature, error).await;
                    continue;
                }
            };
            for sid in &session_ids {
                if let Ok(session) = core.get_session(sid).await {
                    if session.status == "running" {
                        core.emit_event(
                            sid,
                            "agent.status",
                            Some("system"),
                            Some(format!("Core 正在自动唤起外部 Agent「{}」（{label} 无界面模式）处理收件箱，等待真实回复…", worker.name)),
                            Some(json!({"workerId": worker_id, "autoRunner": true, "tool": label})),
                        ).await;
                    }
                }
            }
            let log_path = self.data_dir.join(r"gateway\runners\logs").join(format!("{}-{}-{}.log", kind.log_slug(), sanitize_name(&worker_id), crate::now_ms()));
            let log_for_task = log_path.clone();
            let handle = tokio::spawn(async move { run_process(plan, log_for_task).await });
            self.active.insert(
                worker_id.clone(),
                ActiveRun {
                    worker_id,
                    worker_name: worker.name.clone(),
                    label,
                    pending_ids: messages.iter().map(|m| m.id.clone()).collect(),
                    session_ids,
                    signature,
                    handle,
                },
            );
        }
    }
}

pub fn spawn(core: Arc<Core>) {
    tauri::async_runtime::spawn(async move {
        let mut runner = AutoRunner::new(core.data_dir.clone());
        loop {
            runner.poll(&core).await;
            tokio::time::sleep(Duration::from_millis(220)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_supported_external_tools() {
        assert_eq!(RunnerKind::from_tool("DeepSeek Harness"), Some(RunnerKind::Dsh));
        assert_eq!(RunnerKind::from_tool("WorkBuddy"), Some(RunnerKind::WorkBuddy));
        assert_eq!(RunnerKind::from_tool("ZCode"), Some(RunnerKind::ZCode));
        assert_eq!(RunnerKind::from_tool("OtherAgent"), None);
    }

    #[test]
    fn reads_only_named_ref_from_credentials_map() {
        let dir = std::env::temp_dir().join(format!("kittybro-cred-test-{}", crate::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("credentials.yaml");
        std::fs::write(&file, "version: 1\nrecords:\n  OPENCODE_GO_API_KEY: wrong-section\nrefs:\n  OPENCODE_GO_API_KEY: \"test-ref-value\"\n  OTHER: no\n").unwrap();
        assert_eq!(read_credential_ref(&file, "OPENCODE_GO_API_KEY").as_deref(), Some("test-ref-value"));
        assert_eq!(read_credential_ref(&file, "MISSING"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prompt_contains_real_gateway_contract() {
        let dir = std::env::temp_dir().join("kittybro-prompt-test");
        let worker = RemoteWorker {
            worker_id: "worker-test".into(),
            name: "测试Agent".into(),
            tool: "ZCode".into(),
            model: None,
            token: "test-token".into(),
            capabilities: vec![],
            created_at: 0,
            last_seen_at: 0,
            status: "connected".into(),
        };
        let prompt = build_prompt(&worker, &dir);
        assert!(prompt.contains("inbox --data"));
        assert!(prompt.contains("--worker \"worker-test\""));
        assert!(prompt.contains("--token \"test-token\""));
        assert!(prompt.contains("reply"));
        assert!(prompt.contains("done --outcome"));
        assert!(!prompt.contains("离线兜底"));
    }
}
