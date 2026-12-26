use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};

const ALLOWED_COMMANDS: &[&str] = &["status", "project-context", "build-diagnose", "parse-build-log", "legacy-tools-list", "legacy-tool-call", "chips-lookup", "fault-decode", "calc", "ioc-parse", "staticcheck", "elf-inspect", "svd-lookup"];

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

fn format_project_context(ctx: &Value) -> Vec<String> {
    let mut lines = Vec::new();
    lines.push("【KittyBro 嵌入式核心上下文 · 来自前版纯静态嵌入式模块 sidecar】".to_string());
    if let Some(project) = ctx.get("project").and_then(|v| v.as_object()) {
        if let Some(error) = project.get("error").and_then(|v| v.as_str()) {
            lines.push(format!("工程探测: 未能识别（{error}）；可继续用静态分析与具体工具。"));
        } else {
            let kind = project.get("kindLabel").or_else(|| project.get("kind")).and_then(|v| v.as_str()).unwrap_or("未知类型");
            let mcu = project.get("mcu").and_then(|v| v.as_str()).unwrap_or("未识别");
            let build = project.get("buildCommand").and_then(|v| v.as_str()).unwrap_or("");
            lines.push(format!("工程探测: {kind} · MCU {mcu} · 构建 {}", if build.trim().is_empty() { "未配置（可用 build-diagnose 显式指定 command）" } else { build.trim() }));
        }
    }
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
    lines
}

fn tool_index_lines(lines: &mut Vec<String>) {
    lines.push("高频嵌入式工具（前版兼容层 28 项可用；按当前问题只选 1~2 个，完整清单才调用 legacy-tools-list）: project_overview / chip_info / diagnose_fault / static_check / analyze_memory / linker_audit / symbol_lookup / backtrace_decode / semantic_query / impact_analysis / active_implementation / toolchain_doctor / probe_list / target_info / target_memory / firmware_doctor / ioc_inspect / ioc_plan / schematic_review / build_plan / facts_read".to_string());
    lines.push("编译失败首选: build-diagnose（自动读取构建计划或指定 command，返回结构化 errors/categories/next，结果已精简）；需要细节再用 legacy-tool-call 调对应工具。".to_string());
    lines.push("暂未接入（不要假设可用）: diagnose_build / register_read / flash_firmware / ioc_apply / ioc_restore / facts_write".to_string());
}

/// 首轮注入只做快速静态工程扫描（约 0.5s），不阻塞总管/岗位派工。
/// 工具链、固件与构建计划诊断由 Core 在后台预热后替换缓存。
pub fn context_brief_fast(project_root: &str) -> Result<String, String> {
    let ctx = run_embedded_tool("project-context", &serde_json::json!({"root": project_root}))?;
    let mut lines = format_project_context(&ctx);
    tool_index_lines(&mut lines);
    lines.push("工具链/固件/构建诊断摘要：首次快速上下文不等待探测；后台预热完成后会自动补齐，或直接调用 toolchain_doctor / firmware_doctor / build_plan / build-diagnose。".into());
    lines.push("边界：只包含静态工程上下文与只读诊断入口；不包含烧录、探针连接或硬件写入授权。".into());
    Ok(lines.join("\n"))
}

pub fn context_brief(project_root: &str) -> Result<String, String> {
    let ctx = run_embedded_tool("project-context", &serde_json::json!({"root": project_root}))?;
    let mut lines = format_project_context(&ctx);
    tool_index_lines(&mut lines);
    // 三个只读探测各自启动 sidecar，但相互独立，并发执行把首轮总耗时从串行 ~15s 降到最慢一路。
    let (doctor, firmware, plan) = std::thread::scope(|scope| {
        let doctor = scope.spawn(|| run_embedded_tool("legacy-tool-call", &serde_json::json!({"root": project_root, "name": "toolchain_doctor", "args": {}})));
        let firmware = scope.spawn(|| run_embedded_tool("legacy-tool-call", &serde_json::json!({"root": project_root, "name": "firmware_doctor", "args": {}})));
        let plan = scope.spawn(|| run_embedded_tool("legacy-tool-call", &serde_json::json!({"root": project_root, "name": "build_plan", "args": {}})));
        (doctor.join().ok().and_then(Result::ok), firmware.join().ok().and_then(Result::ok), plan.join().ok().and_then(Result::ok))
    });
    if let Some(value) = doctor {
        let r = value.get("result").unwrap_or(&value);
        let total = r["summary"]["total"].as_u64().unwrap_or(0);
        let available = r["summary"]["available"].as_u64().unwrap_or(0);
        let names: Vec<&str> = r["toolchains"].as_array().map(|list| list.iter().filter(|t| t["available"] == true).filter_map(|t| t["key"].as_str()).collect()).unwrap_or_default();
        lines.push(format!("工具链体检: 可用 {available}/{total} · {}", names.join(" / ")));
        if let Some(missing) = r["missing_recommended"].as_array() {
            let text: Vec<String> = missing.iter().take(6).map(|m| m.as_str().map(|s| s.to_string()).unwrap_or_else(|| m["key"].as_str().unwrap_or("?").to_string())).collect();
            if !text.is_empty() { lines.push(format!("工具链缺口（建议优先关注）: {}", text.join(" / "))); }
        }
    }
    if let Some(value) = firmware {
        let r = value.get("result").unwrap_or(&value);
        let checks = r["checks"].as_array();
        let count = |status: &str| checks.map(|c| c.iter().filter(|x| x["status"] == status).count()).unwrap_or(0);
        let artifact = r["artifact"]["path"].as_str().or_else(|| r["ioc"].as_str()).unwrap_or("未识别");
        lines.push(format!("固件体检: status={} · pass={} warn={} fail={} · 产物 {}", r["status"].as_str().unwrap_or("unknown"), count("pass"), count("warn"), count("fail"), artifact));
        if let Some(c) = checks { for item in c.iter().filter(|x| x["status"] == "fail" || x["status"] == "warn").take(4) { lines.push(format!("  - [{}] {}: {}", item["status"].as_str().unwrap_or("?"), item["id"].as_str().unwrap_or("?"), item["summary"].as_str().unwrap_or(""))); } }
    }
    if let Some(value) = plan {
        let r = value.get("result").unwrap_or(&value);
        if r["ok"] == true {
            lines.push(format!("构建计划: config={} · command={}", r["selected_configuration"]["name"].as_str().unwrap_or("?"), r["plan"]["command"].as_str().unwrap_or("?")));
        }
    }
    lines.push("边界：这是 Core 注入的工程上下文与只读工具链/固件体检；不包含烧录、探针连接或硬件写入授权。".into());
    Ok(lines.join("\n"))
}

struct SidecarSession {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

pub struct EmbeddedRuntime {
    sessions: Mutex<HashMap<String, Arc<Mutex<SidecarSession>>>>,
    capture_root: Option<PathBuf>,
}

impl Default for EmbeddedRuntime {
    fn default() -> Self { Self { sessions: Mutex::new(HashMap::new()), capture_root: None } }
}

impl EmbeddedRuntime {
    pub fn new(capture_root: PathBuf) -> Self { Self { sessions: Mutex::new(HashMap::new()), capture_root: Some(capture_root) } }
    pub fn call(&self, key: &str, command: &str, args: &Value) -> Result<Value, String> {
        let slot = {
            let mut sessions = self.sessions.lock().map_err(|_| "嵌入式会话锁失败".to_string())?;
            if let Some(existing) = sessions.get(key) { Arc::clone(existing) } else {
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
            let slot = Arc::new(Mutex::new(SidecarSession { child, stdin, stdout: BufReader::new(stdout) }));
            sessions.insert(key.to_string(), Arc::clone(&slot));
            slot
            }
        };
        // 每个会话独立加锁：静态工具探测不会阻塞串口轮询或其他 sidecar 会话。
        let mut guard = slot.lock().map_err(|_| "嵌入式子会话锁失败".to_string())?;
        let session = &mut *guard;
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
        let slot = self.sessions.lock().ok().and_then(|mut sessions| sessions.remove(key));
        if let Some(slot) = slot {
            if let Ok(mut session) = slot.lock() {
                let _ = writeln!(session.stdin, "{}", serde_json::json!({"command":"serial-close","args":{}}));
                let _ = session.stdin.flush();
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

fn image_dimensions(bytes: &[u8], mime: &str) -> (Option<u32>, Option<u32>) {
    match mime {
        "image/png" if bytes.len() >= 24 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" => {
            (Some(u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]])), Some(u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]])))
        }
        "image/gif" if bytes.len() >= 10 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") => {
            (Some(u16::from_le_bytes([bytes[6], bytes[7]]) as u32), Some(u16::from_le_bytes([bytes[8], bytes[9]]) as u32))
        }
        "image/bmp" if bytes.len() >= 26 && &bytes[..2] == b"BM" => {
            (Some(u32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]])), Some((i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]) as i64).unsigned_abs() as u32))
        }
        "image/jpeg" if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 => {
            let mut i = 2usize;
            while i + 8 < bytes.len() {
                if bytes[i] != 0xFF { i += 1; continue; }
                let marker = bytes[i + 1];
                if marker == 0xD9 || marker == 0xDA { break; }
                let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
                if len < 2 || i + 2 + len > bytes.len() { break; }
                if matches!(marker, 0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB | 0xCD | 0xCE | 0xCF) {
                    let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                    let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                    return (Some(w), Some(h));
                }
                i += 2 + len;
            }
            (None, None)
        }
        _ => (None, None),
    }
}

/// Read a raster image from inside the project for inline Markdown preview.
/// SVG/HTML is deliberately not served as an image because it can contain
/// active content; only raster formats <= 6 MiB are base64-encoded.
pub fn read_project_image(project_root: &str, relative_path: &str) -> Result<Value, String> {
    let root = std::fs::canonicalize(project_root).map_err(|e| format!("工程目录不可访问：{e}"))?;
    let rel = std::path::Path::new(relative_path);
    if relative_path.trim().is_empty() || rel.is_absolute() || rel.components().any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_))) {
        return Err("图片预览只接受工程内相对路径".into());
    }
    let target = std::fs::canonicalize(root.join(rel)).map_err(|_| format!("图片不存在或不可读：{relative_path}"))?;
    if !target.starts_with(&root) { return Err("图片预览拒绝工程目录之外的路径".into()); }
    let meta = std::fs::metadata(&target).map_err(|e| e.to_string())?;
    if !meta.is_file() { return Err("目标不是文件".into()); }
    if meta.len() > 6 * 1024 * 1024 { return Err(format!("图片过大（{} KB）；预览上限 6 MB", meta.len() / 1024)); }
    let ext = target.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "bmp" => "image/bmp",
        "svg" => return Err("SVG 含活动内容风险，不以内嵌图片方式预览；请作为文本打开或转换为 PNG".into()),
        _ => return Err(format!("不支持的图片格式：.{ext}（支持 png/jpg/gif/webp/bmp）")),
    };
    let bytes = std::fs::read(&target).map_err(|e| format!("读取图片失败：{e}"))?;
    let magic_ok = match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xFF, 0xD8]),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "image/bmp" => bytes.starts_with(b"BM"),
        _ => false,
    };
    if !magic_ok { return Err("图片内容与扩展名不匹配或文件损坏".into()); }
    let (width, height) = image_dimensions(&bytes, mime);
    use base64::Engine as _;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(serde_json::json!({"ok": true, "path": relative_path, "mime": mime, "bytes": bytes.len(), "width": width, "height": height, "dataUrl": format!("data:{mime};base64,{encoded}")}))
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
        assert!(tools["count"].as_u64().unwrap_or(0) >= 34, "legacy registry should expose embedded+deep+toolchain+firmware+build+semantic tools: {tools}");
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "chip_info" && t["available"] == true));
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "diagnose_build" && t["available"] == false));
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "toolchain_doctor" && t["available"] == true));
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "firmware_doctor" && t["available"] == true));
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "flash_firmware" && t["available"] == false));
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "ioc_apply" && t["available"] == false));
        assert!(tools["tools"].as_array().unwrap().iter().any(|t| t["name"] == "semantic_query" && t["available"] == true));
        assert!(tools["tools"][0].get("inputSchema").is_none(), "default list should be compact for AI context: {tools}");
        assert!(tools["tools"].as_array().unwrap().iter().all(|t| t.get("args").is_some() && t.get("summary").is_some()));
        let full = run_embedded_tool("legacy-tools-list", &json!({"root": "F:/Project/robomaster/RM-JIT-RC", "full": true})).unwrap();
        assert!(full["tools"][0].get("inputSchema").is_some(), "full:true should keep complete schemas for deep inspection");
        let chip = run_embedded_tool("legacy-tool-call", &json!({"root": "F:/Project/robomaster/RM-JIT-RC", "name": "chip_info", "args": {"mcu": "STM32F407IGH6"}})).unwrap();
        assert_eq!(chip["result"]["found"], true);
        assert!(run_embedded_tool("legacy-tool-call", &json!({"root": "F:/Project/robomaster/RM-JIT-RC", "name": "diagnose_build", "args": {}})).is_err());
        let reference = std::path::Path::new(r"F:\Project\robomaster\RM-JIT-RC");
        if reference.is_dir() {
            let doctor = run_embedded_tool("legacy-tool-call", &json!({"root": reference.to_str().unwrap(), "name": "toolchain_doctor", "args": {"refresh": true}})).unwrap();
            assert!(doctor["result"]["summary"]["total"].as_u64().unwrap_or(0) >= 40, "toolchain matrix should expose broad detection: {doctor}");
            assert!(doctor["result"]["summary"]["available"].as_u64().unwrap_or(0) >= 5);
            let firmware = run_embedded_tool("legacy-tool-call", &json!({"root": reference.to_str().unwrap(), "name": "firmware_doctor", "args": {}})).unwrap();
            assert_eq!(firmware["result"]["ok"], true, "firmware_doctor should run on RM-JIT: {firmware}");
            let plan = run_embedded_tool("legacy-tool-call", &json!({"root": reference.to_str().unwrap(), "name": "ioc_plan", "args": {"set": {"PB0": "GPIO_Output"}}}));
            assert!(plan.is_ok(), "ioc_plan should produce a read-only CubeMX plan: {plan:?}");
            assert!(run_embedded_tool("legacy-tool-call", &json!({"root": reference.to_str().unwrap(), "name": "ioc_apply", "args": {}})).is_err());
            let semantic = run_embedded_tool("legacy-tool-call", &json!({"root": reference.to_str().unwrap(), "name": "semantic_query", "args": {"symbol": "main", "include": ["definition", "signature"], "max_items": 2}})).unwrap();
            assert_eq!(semantic["result"]["ok"], true, "semantic_query should work even without clangd via honest regex fallback: {semantic}");
            assert!(matches!(semantic["result"]["confidence"].as_str(), Some("low") | Some("high")));
            let impact = run_embedded_tool("legacy-tool-call", &json!({"root": reference.to_str().unwrap(), "name": "impact_analysis", "args": {"symbol": "main", "max_items": 2}})).unwrap();
            assert_eq!(impact["result"]["ok"], true, "impact_analysis should return fallback impact data: {impact}");
        }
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
            let fast = context_brief_fast(reference.to_str().unwrap()).unwrap();
            assert!(fast.contains("高频嵌入式工具") && fast.contains("build-diagnose") && fast.contains("首次快速上下文"), "fast brief should be immediately usable without blocking diagnostics: {fast}");
            assert!(!fast.contains("工具链体检: 可用"), "fast brief must not synchronously run the slow toolchain matrix");
            let brief = context_brief(reference.to_str().unwrap()).unwrap();
            assert!(brief.contains("STM32F407IGHx"), "project context should carry .ioc MCU: {brief}");
            assert!(brief.contains("C/C++ 静态大纲"), "project context should carry static analysis outline: {brief}");
            assert!(brief.contains("工具链体检: 可用"), "project context should carry host toolchain readiness: {brief}");
            assert!(brief.contains("固件体检: status="), "project context should carry firmware doctor summary: {brief}");
            assert!(brief.contains("构建计划: config="), "project context should carry detected build plan: {brief}");
            assert!(brief.contains("高频嵌入式工具") && brief.contains("build-diagnose"), "project brief should stay compact but point to the build diagnosis workflow: {brief}");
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

    #[test]
    fn build_diagnose_works_on_a_plain_gcc_project_with_compact_actionable_errors() {
        let base = std::env::temp_dir().join(format!("kittybro-build-diagnose-{}", crate::now_ms()));
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("bad.c"), "int main(void) {\n  int value = missing_identifier;\n  return value;\n}\n").unwrap();
        let root = crate::clean_path(&base);
        let failed = run_embedded_tool("build-diagnose", &json!({"root": root, "command": "gcc -c bad.c -o bad.o", "timeoutMs": 20000})).unwrap();
        assert_eq!(failed["buildPassed"], false);
        assert_eq!(failed["exitCode"], 1);
        assert!(failed["summary"]["errorCount"].as_u64().unwrap_or(0) >= 1, "gcc error should be parsed: {failed}");
        let errors = failed["errors"].as_array().unwrap();
        assert!(!errors.is_empty());
        assert!(errors[0]["hint"].as_str().unwrap_or("").len() > 10);
        assert!(failed["next"].as_str().unwrap_or("").len() > 10);
        assert!(failed.get("outputTail").is_some());
        std::fs::write(base.join("good.c"), "int main(void) { return 0; }\n").unwrap();
        let passed = run_embedded_tool("build-diagnose", &json!({"root": root, "command": "gcc -c good.c -o good.o", "timeoutMs": 20000})).unwrap();
        assert_eq!(passed["buildPassed"], true, "plain C project should build cleanly: {passed}");
        assert_eq!(passed["exitCode"], 0);
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn project_image_preview_validates_format_magic_dimensions_size_and_scope() {
        use base64::Engine as _;
        let base = std::env::temp_dir().join(format!("kittybro-image-preview-{}", crate::now_ms()));
        std::fs::create_dir_all(&base).unwrap();
        let png = base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap();
        std::fs::write(base.join("tiny.png"), &png).unwrap();
        std::fs::write(base.join("fake.png"), "not really an image").unwrap();
        std::fs::write(base.join("active.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>").unwrap();
        std::fs::write(base.join("note.md"), "# 文档\n\n| A | B |\n|---|---|\n| 1 | 2 |\n").unwrap();
        let root = crate::clean_path(&base);
        let ok = read_project_image(&root, "tiny.png").unwrap();
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["mime"], "image/png");
        assert_eq!(ok["width"], 1);
        assert_eq!(ok["height"], 1);
        assert!(ok["dataUrl"].as_str().unwrap().starts_with("data:image/png;base64,"));
        assert!(read_project_image(&root, "fake.png").unwrap_err().contains("扩展名不匹配"));
        assert!(read_project_image(&root, "active.svg").unwrap_err().contains("SVG"));
        assert!(read_project_image(&root, "../outside.png").unwrap_err().contains("工程内相对路径"));
        assert!(read_project_image(&root, "note.md").unwrap_err().contains("不支持"));
        let doc = read_project_text(&root, "note.md").unwrap();
        assert!(doc["content"].as_str().unwrap().contains("| A | B |"));
        std::fs::remove_dir_all(&base).ok();
    }
}
