use crate::models::VerificationEvidence;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub struct Adapter {
    pub id: &'static str,
    pub title: &'static str,
    pub program: &'static str,
    pub args: &'static [&'static str],
    pub timeout_secs: u64,
}

pub fn adapters() -> &'static [Adapter] {
    &[
        Adapter {
            id: "rm-electrical-basic",
            title: "RM 电气基础验证（兵种守卫 + 文档链接）",
            program: "python",
            args: &[".agents/skills/rm-electrical-dev/scripts/verify.py"],
            timeout_secs: 120,
        },
        Adapter {
            id: "rm-profile-host",
            title: "RM Profile 主机测试",
            program: "powershell",
            args: &["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "tests/run_profile_tests.ps1"],
            timeout_secs: 300,
        },
        Adapter {
            id: "rm-fwk-tests",
            title: "RM 框架主机测试（兵种守卫 + 文档链接 + run_fwk_tests）",
            program: "python",
            args: &[".agents/skills/rm-electrical-dev/scripts/verify.py", "--tests"],
            timeout_secs: 300,
        },
        Adapter {
            id: "rm-heavy-host",
            title: "RM Heavy 主机测试（run_heavy_tests.ps1）",
            program: "powershell",
            args: &["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "tests/run_heavy_tests.ps1"],
            timeout_secs: 300,
        },
        Adapter {
            id: "embedded-static",
            title: "嵌入式静态核心验证（C/C++ 确定性规则，前版 KittyBro 引擎）",
            program: "node",
            args: &[],
            timeout_secs: 120,
        },
    ]
}

fn truncate_output(mut text: String, limit: usize) -> (String, bool) {
    if text.len() <= limit { return (text, false); }
    let mut cut = limit;
    while cut > 0 && !text.is_char_boundary(cut) { cut -= 1; }
    text.truncate(cut);
    text.push_str("\n… [输出已截断；完整原始长度见证据 manifest 的 truncated 标记] …\n");
    (text, true)
}

#[allow(clippy::too_many_arguments)]
pub fn run(
    adapter_id: &str,
    task_id: &str,
    session_id: &str,
    member_id: &str,
    cwd: &Path,
    commit_sha: &str,
    base_sha: &str,
    data_dir: &Path,
    evidence_id: &str,
) -> Result<VerificationEvidence, String> {
    let adapter = adapters().iter().find(|a| a.id == adapter_id).ok_or_else(|| format!("未知的验证适配器：{adapter_id}；允许：embedded-static | rm-electrical-basic | rm-profile-host | rm-fwk-tests | rm-heavy-host"))?;
    if !cwd.is_dir() {
        return Err(format!("冻结工作区不存在：{}", crate::clean_path(cwd)));
    }
    let started_at = crate::now_ms();
    let started = Instant::now();
    let (command_label, mut command) = if adapter.id == "embedded-static" {
        let script = crate::embedded::sidecar_path()?;
        let payload = serde_json::json!({"root": crate::clean_path(cwd), "maxFindings": 40}).to_string();
        let mut c = Command::new(crate::embedded::node_program());
        c.arg(&script).arg("staticcheck").arg("--json").arg(&payload);
        (format!("node {} staticcheck --json {}", crate::clean_path(&script), payload), c)
    } else {
        let mut c = Command::new(adapter.program);
        c.args(adapter.args);
        (format!("{} {}", adapter.program, adapter.args.join(" ")), c)
    };
    let mut child = command
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动验证命令 {} 失败：{e}", adapter.program))?;
    let mut stdout_pipe = child.stdout.take().ok_or("无法读取验证 stdout")?;
    let mut stderr_pipe = child.stderr.take().ok_or("无法读取验证 stderr")?;
    let stdout_thread = std::thread::spawn(move || { let mut buf = Vec::new(); let _ = stdout_pipe.read_to_end(&mut buf); buf });
    let stderr_thread = std::thread::spawn(move || { let mut buf = Vec::new(); let _ = stderr_pipe.read_to_end(&mut buf); buf });
    let timeout = Duration::from_secs(adapter.timeout_secs);
    let mut exit_code = None;
    let mut timed_out = false;
    loop {
        match child.try_wait().map_err(|e| format!("等待验证命令失败：{e}"))? {
            Some(status) => { exit_code = status.code(); break; }
            None => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
    let mut stdout_raw = String::from_utf8_lossy(&stdout_thread.join().unwrap_or_default()).to_string();
    let stderr_raw = String::from_utf8_lossy(&stderr_thread.join().unwrap_or_default()).to_string();
    let duration_ms = started.elapsed().as_millis() as u64;
    let mut policy_fail = false;
    if adapter.id == "embedded-static" && !timed_out {
        match serde_json::from_str::<serde_json::Value>(stdout_raw.trim()) {
            Ok(value) => {
                let findings = value.get("findings").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                let high = findings.iter().filter(|f| f.get("severity").and_then(|v| v.as_str()) == Some("high")).count();
                let medium = findings.iter().filter(|f| f.get("severity").and_then(|v| v.as_str()) == Some("medium")).count();
                stdout_raw.push_str(&format!("\n[embedded-static] scanned_files={} findings={} high={} medium={} policy={}", value.get("scanned_files").and_then(|v| v.as_u64()).unwrap_or(0), value.get("total_findings").and_then(|v| v.as_u64()).unwrap_or(0), high, medium, if high > 0 { "fail(high findings)" } else { "pass(no high findings; heuristic findings require review)" }));
                if high > 0 { policy_fail = true; }
            }
            Err(_) => { policy_fail = true; stdout_raw.push_str("\n[embedded-static] sidecar 输出不是合法 JSON，按 fail 处理"); }
        }
    }
    let (stdout, stdout_truncated) = truncate_output(stdout_raw, 200_000);
    let (stderr, stderr_truncated) = truncate_output(stderr_raw, 100_000);
    let verdict = if timed_out { "timeout" } else if policy_fail || exit_code != Some(0) { "fail" } else { "pass" };
    let evidence_dir = data_dir.join("evidence").join(task_id);
    std::fs::create_dir_all(&evidence_dir).map_err(|e| format!("创建证据目录失败：{e}"))?;
    let evidence_path = crate::clean_path(&evidence_dir.join(format!("{evidence_id}.json")));
    let evidence = VerificationEvidence {
        id: evidence_id.to_string(),
        task_id: task_id.to_string(),
        session_id: session_id.to_string(),
        member_id: member_id.to_string(),
        adapter_id: adapter.id.to_string(),
        adapter_title: adapter.title.to_string(),
        command: command_label,
        cwd: crate::clean_path(cwd),
        commit_sha: commit_sha.to_string(),
        base_sha: base_sha.to_string(),
        exit_code,
        timed_out,
        duration_ms,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
        verdict: verdict.to_string(),
        evidence_path,
        created_at: started_at,
    };
    let json = serde_json::to_vec_pretty(&evidence).map_err(|e| e.to_string())?;
    std::fs::write(&evidence.evidence_path, json).map_err(|e| format!("保存验证证据失败：{e}"))?;
    Ok(evidence)
}
