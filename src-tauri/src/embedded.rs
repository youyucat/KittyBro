use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;

const ALLOWED_COMMANDS: &[&str] = &["status", "project-context", "legacy-tools-list", "legacy-tool-call", "chips-lookup", "fault-decode", "calc", "ioc-parse", "staticcheck", "elf-inspect", "svd-lookup"];

pub(crate) fn sidecar_path() -> Result<PathBuf, String> {
    if let Ok(path) = std::env::var("KITTYBRO_EMBEDDED_SIDECAR") {
        let path = PathBuf::from(path);
        if path.is_file() { return Ok(path); }
    }
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("embedded").join("kittybro-embedded.cjs"));
            if let Some(parent) = dir.parent() { candidates.push(parent.join("embedded").join("kittybro-embedded.cjs")); }
        }
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().map(|p| p.join("embedded").join("kittybro-embedded.cjs")).unwrap_or_default());
    if let Ok(cwd) = std::env::current_dir() { candidates.push(cwd.join("embedded").join("kittybro-embedded.cjs")); }
    candidates.into_iter().find(|p| p.is_file()).ok_or_else(|| "找不到嵌入式 sidecar：embedded/kittybro-embedded.cjs".into())
}

pub(crate) fn node_program() -> String {
    std::env::var("KITTYBRO_NODE").unwrap_or_else(|_| "node".into())
}

pub fn context_brief(project_root: &str) -> Result<String, String> {
    let ctx = run_embedded_tool("project-context", &serde_json::json!({"root": project_root}))?;
    let mut lines = Vec::new();
    lines.push("【KittyBro 嵌入式核心上下文 · 来自前版纯静态嵌入式模块 sidecar】".to_string());
    if let Some(ioc) = ctx.get("ioc").and_then(|v| v.as_object()) {
        lines.push(format!("CubeMX .ioc: {} · MCU {} · 系列 {} · 引脚 {} · IP {}", ioc.get("file").and_then(|v| v.as_str()).unwrap_or("?"), ioc.get("mcu").and_then(|v| v.as_str()).unwrap_or("未识别"), ioc.get("family").and_then(|v| v.as_str()).unwrap_or("?"), ioc.get("pinCount").and_then(|v| v.as_u64()).unwrap_or(0), ioc.get("ipCount").and_then(|v| v.as_u64()).unwrap_or(0)));
    } else { lines.push("CubeMX .ioc: 未发现".into()); }
    if let Some(chip) = ctx.get("chip").and_then(|v| v.as_object()) {
        lines.push(format!("芯片库: {} · {}", chip.get("family").and_then(|v| v.as_str()).unwrap_or("?"), chip.get("title").or_else(|| chip.get("name")).and_then(|v| v.as_str()).unwrap_or("已匹配芯片条目")));
    }
    if let Some(elfs) = ctx.get("elfs").and_then(|v| v.as_array()) {
        for e in elfs.iter().take(3) {
            lines.push(format!("ELF: {} · {} {}-bit · entry {} · sections {} · symbols {}", e.get("file").and_then(|v| v.as_str()).unwrap_or("?"), e.get("machine").and_then(|v| v.as_str()).unwrap_or("?"), e.get("bits").and_then(|v| v.as_u64()).unwrap_or(0), e.get("entry").and_then(|v| v.as_str()).unwrap_or("?"), e.get("sectionCount").and_then(|v| v.as_u64()).unwrap_or(0), e.get("symbolCount").and_then(|v| v.as_u64()).unwrap_or(0)));
        }
        if elfs.is_empty() { lines.push("ELF: 当前工程未发现预编译 ELF（验证构建产物前需先构建）".into()); }
    }
    if let Some(sc) = ctx.get("staticcheck").and_then(|v| v.as_object()) {
        let total = sc.get("totalFindings").and_then(|v| v.as_u64()).unwrap_or(0);
        let files = sc.get("scannedFiles").and_then(|v| v.as_u64()).unwrap_or(0);
        lines.push(format!("C/C++ 静态大纲: 扫描 {files} 个源/头文件，确定性启发式发现 {total} 条（可能含误报，请结合源码核对）"));
        if let Some(top) = sc.get("topFindings").and_then(|v| v.as_array()) {
            for f in top.iter().take(4) {
                lines.push(format!("  - [{}] {} {}:{} {}", f.get("severity").and_then(|v| v.as_str()).unwrap_or("?"), f.get("rule").and_then(|v| v.as_str()).unwrap_or("?"), f.get("file").and_then(|v| v.as_str()).unwrap_or("?"), f.get("line").and_then(|v| v.as_u64()).unwrap_or(0), f.get("message").and_then(|v| v.as_str()).unwrap_or("")));
            }
        }
    }
    if let Ok(list) = run_embedded_tool("legacy-tools-list", &serde_json::json!({"root": project_root})) {
        if let Some(tools) = list.get("tools").and_then(|v| v.as_array()) {
            let available: Vec<&str> = tools.iter().filter(|t| t.get("available").and_then(|v| v.as_bool()).unwrap_or(false)).filter_map(|t| t.get("name").and_then(|v| v.as_str())).collect();
            let unavailable: Vec<&str> = tools.iter().filter(|t| t.get("available").and_then(|v| v.as_bool()) == Some(false)).filter_map(|t| t.get("name").and_then(|v| v.as_str())).collect();
            lines.push(format!("前版静态工具兼容层（{} 项）：{}", available.len(), available.join(" / ")));
            if !unavailable.is_empty() { lines.push(format!("当前未接入后端的旧工具：{}（明确报错，不冒充可用）", unavailable.join(" / "))); }
        }
    }
    lines.push("边界：这是 Core 注入的工程静态上下文；不包含烧录、探针连接或硬件写入授权。".into());
    Ok(lines.join("\n"))
}

struct SidecarSession {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

pub struct EmbeddedRuntime {
    sessions: Mutex<HashMap<String, SidecarSession>>,
    capture_root: Option<PathBuf>,
}

impl Default for EmbeddedRuntime {
    fn default() -> Self { Self { sessions: Mutex::new(HashMap::new()), capture_root: None } }
}

impl EmbeddedRuntime {
    pub fn new(capture_root: PathBuf) -> Self { Self { sessions: Mutex::new(HashMap::new()), capture_root: Some(capture_root) } }
    pub fn call(&self, key: &str, command: &str, args: &Value) -> Result<Value, String> {
        let mut sessions = self.sessions.lock().map_err(|_| "嵌入式会话锁失败".to_string())?;
        if !sessions.contains_key(key) {
            let script = sidecar_path()?;
            let mut child = Command::new(node_program())
                .arg(&script)
                .arg("interactive")
                .current_dir(script.parent().unwrap_or_else(|| std::path::Path::new(".")))
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("启动嵌入式交互会话失败（需要 Node.js）：{e}"))?;
            let stdin = child.stdin.take().ok_or("无法打开嵌入式交互 stdin")?;
            let stdout = child.stdout.take().ok_or("无法打开嵌入式交互 stdout")?;
            sessions.insert(key.to_string(), SidecarSession { child, stdin, stdout: BufReader::new(stdout) });
        }
        let session = sessions.get_mut(key).ok_or("嵌入式交互会话不存在")?;
        let mut payload = args.clone();
        if command == "serial-open" && payload.get("captureDir").is_none() {
            if let Some(root) = &self.capture_root {
                let safe: String = key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
                if let Some(obj) = payload.as_object_mut() { obj.insert("captureDir".into(), serde_json::json!(crate::clean_path(&root.join(safe)))); }
            }
        }
        let request = serde_json::json!({"command": command, "args": payload}).to_string();
        writeln!(session.stdin, "{request}").map_err(|e| format!("嵌入式会话 stdin 写入失败：{e}"))?;
        session.stdin.flush().map_err(|e| format!("嵌入式会话 flush 失败：{e}"))?;
        let mut line = String::new();
        let read = session.stdout.read_line(&mut line).map_err(|e| format!("嵌入式会话读取失败：{e}"))?;
        if read == 0 { return Err("嵌入式交互会话已退出（Node sidecar 进程结束）".into()); }
        let parsed: Value = serde_json::from_str(line.trim()).map_err(|e| format!("嵌入式交互响应非法 JSON：{e}"))?;
        if parsed.get("ok").and_then(|v| v.as_bool()) == Some(false) {
            return Err(parsed.get("error").and_then(|v| v.as_str()).unwrap_or("嵌入式会话操作失败").to_string());
        }
        Ok(parsed)
    }

    pub fn close(&self, key: &str) {
        if let Ok(mut sessions) = self.sessions.lock() {
            if let Some(mut session) = sessions.remove(key) {
                let _ = writeln!(session.stdin, "{}", serde_json::json!({"command":"serial-close","args":{}}));
                let _ = session.stdin.flush();
                drop(session.stdin);
                let _ = session.child.kill();
                let _ = session.child.wait();
            }
        }
    }
}

pub fn read_captures(data_dir: &std::path::Path, panel_filter: Option<&str>, tail: usize) -> Result<Value, String> {
    let root = data_dir.join("captures");
    let mut captures = Vec::new();
    let Ok(entries) = std::fs::read_dir(&root) else { return Ok(serde_json::json!({"ok": true, "captures": captures, "captureRoot": crate::clean_path(&root)})); };
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) { continue; }
        let name = entry.file_name().to_string_lossy().to_string();
        if panel_filter.map(|f| !name.contains(f)).unwrap_or(false) { continue; }
        let dir = entry.path();
        let meta: Value = std::fs::read_to_string(dir.join("meta.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        let log_text = std::fs::read_to_string(dir.join("serial.log")).unwrap_or_default();
        let lines: Vec<&str> = log_text.lines().collect();
        let start = lines.len().saturating_sub(tail.clamp(1, 2000));
        captures.push(serde_json::json!({
            "name": name, "dir": crate::clean_path(&dir),
            "status": meta.get("status").cloned().unwrap_or(Value::Null),
            "port": meta.get("port").cloned().unwrap_or(Value::Null),
            "baudRate": meta.get("baudRate").cloned().unwrap_or(Value::Null),
            "bytes": meta.get("bytes").cloned().unwrap_or(Value::Null),
            "updatedAt": meta.get("updatedAt").cloned().unwrap_or(Value::Null),
            "logPath": crate::clean_path(&dir.join("serial.log")),
            "ndjsonPath": crate::clean_path(&dir.join("serial.ndjson")),
            "tail": lines[start..].join("\n")
        }));
    }
    captures.sort_by(|a, b| b.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0).cmp(&a.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0)));
    Ok(serde_json::json!({"ok": true, "captureRoot": crate::clean_path(&root), "captures": captures}))
}

pub fn run_project_command(project_root: &str, command: &str) -> Result<Value, String> {
    let root = std::path::Path::new(project_root);
    if !root.is_dir() { return Err("工程目录不存在".into()); }
    let command = command.trim();
    if command.is_empty() { return Err("命令为空".into()); }
    let started = std::time::Instant::now();
    let mut cmd = if cfg!(windows) { let mut c = Command::new("cmd"); c.args(["/C", command]); c } else { let mut c = Command::new("sh"); c.args(["-c", command]); c };
    let output = cmd.current_dir(root).output().map_err(|e| format!("启动工程命令失败：{e}"))?;
    let clip = |bytes: &[u8], limit: usize| { let mut s = String::from_utf8_lossy(bytes).to_string(); if s.len() > limit { let mut cut = limit; while cut > 0 && !s.is_char_boundary(cut) { cut -= 1; } s.truncate(cut); s.push_str("\n… [输出已截断]"); } s };
    Ok(serde_json::json!({
        "ok": true, "command": command, "cwd": crate::clean_path(root),
        "exitCode": output.status.code(), "durationMs": started.elapsed().as_millis() as u64,
        "stdout": clip(&output.stdout, 200_000), "stderr": clip(&output.stderr, 80_000)
    }))
}

pub fn read_project_text(project_root: &str, relative_path: &str) -> Result<Value, String> {
    let root = std::fs::canonicalize(project_root).map_err(|e| format!("工程目录不可访问：{e}"))?;
    let rel = std::path::Path::new(relative_path);
    if relative_path.trim().is_empty() || rel.is_absolute() || rel.components().any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
        return Err("文件预览只接受工程内相对路径".into());
    }
    let target = std::fs::canonicalize(root.join(rel)).map_err(|_| format!("文件不存在或不可读：{relative_path}"))?;
    if !target.starts_with(&root) { return Err("文件预览拒绝工程目录之外的路径".into()); }
    if !target.is_file() { return Err("目标不是文件".into()); }
    let bytes = std::fs::read(&target).map_err(|e| format!("读取文件失败：{e}"))?;
    const MAX: usize = 300_000;
    let truncated = bytes.len() > MAX;
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX)]).to_string();
    Ok(serde_json::json!({"ok": true, "path": relative_path, "bytes": bytes.len(), "truncated": truncated, "content": text}))
}

pub fn run_embedded_tool(command: &str, args: &Value) -> Result<Value, String> {
    if !ALLOWED_COMMANDS.contains(&command) {
        return Err(format!("未知嵌入式工具命令：{command}；允许：{}", ALLOWED_COMMANDS.join(" | ")));
    }
    let script = sidecar_path()?;
    let node = std::env::var("KITTYBRO_NODE").unwrap_or_else(|_| "node".into());
    let input = serde_json::to_vec(args).map_err(|e| e.to_string())?;
    let mut child = Command::new(&node)
        .arg(&script)
        .arg(command)
        .arg("--stdin")
        .current_dir(script.parent().unwrap_or_else(|| std::path::Path::new(".")))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动嵌入式 sidecar 失败（需要本机 PATH 中有 Node.js，或设置 KITTYBRO_NODE）：{e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(&input).map_err(|e| format!("写入嵌入式 sidecar 参数失败：{e}"))?;
    }
    let output = child.wait_with_output().map_err(|e| format!("等待嵌入式 sidecar 失败：{e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let parsed: Value = serde_json::from_str(stdout.trim()).map_err(|_| format!("嵌入式 sidecar 返回非法 JSON：{} {}", stdout.chars().take(500).collect::<String>(), stderr.chars().take(500).collect::<String>()))?;
    if parsed.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        return Err(parsed.get("error").and_then(|v| v.as_str()).unwrap_or("嵌入式工具返回失败").to_string());
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn embedded_sidecar_restores_static_embedded_tools() {
        let status = run_embedded_tool("status", &json!({})).unwrap();
        assert_eq!(status["ok"], true);
        assert!(status["chipFamilies"].as_u64().unwrap_or(0) >= 100);
        let chip = run_embedded_tool("chips-lookup", &json!({"mcu":"STM32F407VGT6"})).unwrap();
        assert_eq!(chip["found"], true);
        let calc = run_embedded_tool("calc", &json!({"kind":"uart","clock_hz":84000000,"baud":115200})).unwrap();
        assert_eq!(calc["result"]["ok"], true);
        let fault = run_embedded_tool("fault-decode", &json!({"cfsr":"0x00008200","hfsr":"0x40000000"})).unwrap();
        assert!(!fault["result"]["likely_causes"].as_array().unwrap().is_empty());
        assert!(run_embedded_tool("not-allowed", &json!({})).is_err());
        let tools = run_embedded_tool("legacy-tools-list", &json!({"root": "F:/Project/robomaster/RM-JIT-RC"})).unwrap();
        assert!(tools["count"].as_u64().unwrap_or(0) >= 17, "legacy static registry should expose embedded+deep tools: {tools}");
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "chip_info" && t["available"] == true));
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "diagnose_build" && t["available"] == false));
        let chip = run_embedded_tool("legacy-tool-call", &json!({"root": "F:/Project/robomaster/RM-JIT-RC", "name": "chip_info", "args": {"mcu": "STM32F407IGH6"}})).unwrap();
        assert_eq!(chip["result"]["found"], true);
        assert!(run_embedded_tool("legacy-tool-call", &json!({"root": "F:/Project/robomaster/RM-JIT-RC", "name": "diagnose_build", "args": {}})).is_err());
        let runtime = EmbeddedRuntime::default();
        let ports = runtime.call("unit-serial", "serial-list", &json!({})).unwrap();
        assert_eq!(ports["ok"], true);
        assert!(ports["ports"].is_array());
        runtime.close("unit-serial");
    }

    #[test]
    fn embedded_context_and_static_verification_adapter_are_core_integrated() {
        let reference = std::path::Path::new(r"F:\Project\robomaster\RM-JIT-RC");
        if reference.is_dir() {
            let brief = context_brief(reference.to_str().unwrap()).unwrap();
            assert!(brief.contains("STM32F407IGHx"), "project context should carry .ioc MCU: {brief}");
            assert!(brief.contains("C/C++ 静态大纲"), "project context should carry static analysis outline: {brief}");
        }
        let base = std::env::temp_dir().join(format!("kittybro-embedded-verify-{}", crate::now_ms()));
        let work = base.join("worktree");
        let data = base.join("data");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(work.join("bad.c"), "void TIM2_IRQHandler(void) {\n  printf(\"tick\\n\");\n  HAL_Delay(1);\n}\n").unwrap();
        let evidence = crate::verify::run("embedded-static", "task-embedded", "session-verifier", "member-verifier", &work, "deadbeef", "deadbeef", &data, "evidence-embedded").unwrap();
        assert_eq!(evidence.verdict, "fail", "high-severity ISR findings must fail the embedded-static adapter");
        assert_eq!(evidence.exit_code, Some(0), "sidecar process itself exits 0; verdict is policy-derived");
        assert!(evidence.stdout.contains("isr-print") && evidence.stdout.contains("isr-block"), "stdout should include raw sidecar findings: {}", evidence.stdout);
        assert!(evidence.command.contains("kittybro-embedded.cjs"));
        assert!(std::path::Path::new(&evidence.evidence_path).is_file());
        std::fs::write(work.join("bad.c"), "void good(void) {\n  int x = 1;\n  (void)x;\n}\n").unwrap();
        let clean = crate::verify::run("embedded-static", "task-embedded", "session-verifier", "member-verifier", &work, "deadbeef", "deadbeef", &data, "evidence-embedded-clean").unwrap();
        assert_eq!(clean.verdict, "pass", "clean C file should pass embedded-static: {}", clean.stdout);
    }

    #[test]
    fn passive_capture_reader_returns_live_log_tail_without_touching_serial_port() {
        let base = std::env::temp_dir().join(format!("kittybro-capture-reader-{}", crate::now_ms()));
        let dir = base.join("captures").join("panel_demo");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("meta.json"), r#"{"status":"capturing","port":"COM_TEST","baudRate":115200,"bytes":12,"updatedAt":1700000000000}"#).unwrap();
        std::fs::write(dir.join("serial.log"), "boot\nready\nvalue=42\n").unwrap();
        let result = read_captures(&base, None, 2).unwrap();
        assert_eq!(result["captures"].as_array().unwrap().len(), 1);
        assert_eq!(result["captures"][0]["tail"], "ready\nvalue=42");
        assert_eq!(result["captures"][0]["status"], "capturing");
        assert!(read_captures(&base, Some("no-such-panel"), 10).unwrap()["captures"].as_array().unwrap().is_empty());
        std::fs::remove_dir_all(&base).ok();
    }
}
