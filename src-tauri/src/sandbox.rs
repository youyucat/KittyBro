use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::{Component, Path, PathBuf};

const MAX_READ_BYTES: usize = 256 * 1024;
const MAX_WRITE_BYTES: usize = 1024 * 1024;
const MAX_LIST_ENTRIES: usize = 2000;

fn safe_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative);
    if relative.trim().is_empty() || rel.is_absolute() {
        return Err("受管工作区只接受工作区内的相对路径；拒绝绝对路径和空路径".into());
    }
    if rel.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(format!("受管工作区拒绝越界路径：{relative}（不允许 ..、盘符、根路径或前缀）"));
    }
    for component in rel.components() {
        if let Component::Normal(name) = component {
            let text = name.to_string_lossy();
            let lower = text.to_ascii_lowercase();
            if lower == ".git" {
                return Err(format!("受管工作区拒绝访问 .git 元数据：{relative}"));
            }
            if text.ends_with('.') || text.ends_with(' ') || text.contains(':') {
                return Err(format!("受管工作区拒绝可疑路径组件（Windows 别名/流写法）：{relative}"));
            }
            let stem = lower.split('.').next().unwrap_or("");
            let reserved = matches!(stem, "con" | "prn" | "aux" | "nul") || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
            if reserved {
                return Err(format!("受管工作区拒绝 Windows 保留设备名：{relative}"));
            }
        }
    }
    let joined = root.join(rel);
    let mut existing = joined.as_path();
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        let name = existing.file_name().ok_or_else(|| format!("非法路径：{relative}"))?;
        missing.push(name.to_os_string());
        existing = existing.parent().ok_or_else(|| format!("非法路径：{relative}"))?;
    }
    let canonical_existing = std::fs::canonicalize(existing).map_err(|e| format!("解析路径失败：{e}"))?;
    if !canonical_existing.starts_with(root) {
        return Err(format!("受管工作区拒绝越界路径：{relative}（真实位置不在 worktree 内）"));
    }
    let mut out = canonical_existing;
    for part in missing.into_iter().rev() {
        out.push(part);
    }
    Ok(out)
}

fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(|v| v.as_str())
}

fn tool_list_files(root: &Path, args: &Value) -> Result<String, String> {
    let rel = arg_str(args, "path").unwrap_or(".");
    let target = if rel == "." || rel.is_empty() { root.to_path_buf() } else { safe_path(root, rel)? };
    if !target.is_dir() { return Err(format!("不是目录：{rel}")); }
    let mut rows = Vec::new();
    for entry in std::fs::read_dir(&target).map_err(|e| format!("列目录失败：{e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" { continue; }
        let meta = entry.metadata().ok();
        let dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        rows.push((dir, name, meta.map(|m| m.len()).unwrap_or(0)));
        if rows.len() >= MAX_LIST_ENTRIES { break; }
    }
    rows.sort_by(|a, b| a.1.cmp(&b.1));
    Ok(rows.into_iter().map(|(dir, name, len)| if dir { format!("{name}/") } else { format!("{name}  ({len} bytes)") }).collect::<Vec<_>>().join("\n"))
}

fn tool_read_file(root: &Path, args: &Value) -> Result<String, String> {
    let rel = arg_str(args, "path").ok_or("read_file 需要 path")?;
    let target = safe_path(root, rel)?;
    let meta = std::fs::metadata(&target).map_err(|e| format!("读取文件失败：{e}"))?;
    if meta.is_dir() { return Err(format!("目标是目录：{rel}")); }
    let bytes = std::fs::read(&target).map_err(|e| format!("读取文件失败：{e}"))?;
    let (slice, truncated) = if bytes.len() > MAX_READ_BYTES { (&bytes[..MAX_READ_BYTES], true) } else { (&bytes[..], false) };
    let mut text = String::from_utf8_lossy(slice).to_string();
    if truncated { text.push_str(&format!("\n… [读取已截断：文件 {} bytes，仅返回前 {} bytes] …", bytes.len(), MAX_READ_BYTES)); }
    Ok(text)
}

fn tool_write_file(root: &Path, args: &Value) -> Result<String, String> {
    let rel = arg_str(args, "path").ok_or("write_file 需要 path")?;
    let content = arg_str(args, "content").ok_or("write_file 需要 content")?;
    if content.len() > MAX_WRITE_BYTES { return Err(format!("写入内容超过受管上限 {MAX_WRITE_BYTES} bytes")); }
    let target = safe_path(root, rel)?;
    if target.is_dir() { return Err(format!("目标是目录，不能写入：{rel}")); }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{e}"))?;
        let canonical_parent = std::fs::canonicalize(parent).map_err(|e| format!("校验父目录失败：{e}"))?;
        if !canonical_parent.starts_with(root) { return Err(format!("受管工作区拒绝越界写入：{rel}")); }
    }
    std::fs::write(&target, content.as_bytes()).map_err(|e| format!("写入失败：{e}"))?;
    Ok(format!("已写入受管工作区相对路径 {rel}（{} bytes）", content.len()))
}

fn tool_replace_text(root: &Path, args: &Value) -> Result<String, String> {
    let rel = arg_str(args, "path").ok_or("replace_text 需要 path")?;
    let old_text = arg_str(args, "oldText").ok_or("replace_text 需要 oldText")?;
    let new_text = arg_str(args, "newText").ok_or("replace_text 需要 newText")?;
    if old_text.is_empty() { return Err("oldText 不能为空".into()); }
    let target = safe_path(root, rel)?;
    let text = std::fs::read_to_string(&target).map_err(|e| format!("读取文件失败：{e}"))?;
    let count = text.matches(old_text).count();
    if count == 0 { return Err("未找到 oldText，未修改文件".into()); }
    let replace_all = args.get("replaceAll").and_then(|v| v.as_bool()).unwrap_or(false);
    if count > 1 && !replace_all { return Err(format!("oldText 出现 {count} 次；请提供更精确上下文或设置 replaceAll=true")); }
    let updated = if replace_all { text.replace(old_text, new_text) } else { text.replacen(old_text, new_text, 1) };
    if updated.len() > MAX_WRITE_BYTES { return Err(format!("修改后内容超过上限 {MAX_WRITE_BYTES} bytes")); }
    std::fs::write(&target, updated).map_err(|e| format!("写入失败：{e}"))?;
    Ok(format!("已替换 {rel} 中 {} 处文本", if replace_all { count } else { 1 }))
}

fn tools_schema() -> Value {
    json!([
        {"name":"list_files","description":"列出隔离 worktree 内的文件。只接受工作区内相对路径。","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"相对目录，默认 ."}}}},
        {"name":"read_file","description":"读取隔离 worktree 内的文本文件（最多前 256KB）。","inputSchema":{"type":"object","required":["path"],"properties":{"path":{"type":"string"}}}},
        {"name":"write_file","description":"在隔离 worktree 内创建或覆盖文本文件（最大 1MB），路径越界会被沙箱拒绝。","inputSchema":{"type":"object","required":["path","content"],"properties":{"path":{"type":"string"},"content":{"type":"string"}}}},
        {"name":"replace_text","description":"在隔离 worktree 内已有文本文件中替换一段文字；多处匹配需设置 replaceAll 或提供更精确上下文。","inputSchema":{"type":"object","required":["path","oldText","newText"],"properties":{"path":{"type":"string"},"oldText":{"type":"string"},"newText":{"type":"string"},"replaceAll":{"type":"boolean"}}}}
    ])
}

fn tool_call(root: &Path, name: &str, args: &Value) -> Result<String, String> {
    match name {
        "list_files" => tool_list_files(root, args),
        "read_file" => tool_read_file(root, args),
        "write_file" => tool_write_file(root, args),
        "replace_text" => tool_replace_text(root, args),
        _ => Err(format!("受管工作区没有工具：{name}")),
    }
}

fn handle_message(root: &Path, message: &Value) -> Option<Value> {
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(|v| v.as_str()).unwrap_or("");
    if id.is_none() { return None; }
    let id = id.unwrap();
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": message.pointer("/params/protocolVersion").and_then(|v| v.as_str()).unwrap_or("2024-11-05"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "kittybro-workspace", "version": "0.1.0"}
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools": tools_schema()})),
        "tools/call" => {
            let name = message.pointer("/params/name").and_then(|v| v.as_str()).unwrap_or("");
            let args = message.pointer("/params/arguments").cloned().unwrap_or_else(|| json!({}));
            match tool_call(root, name, &args) {
                Ok(text) => Ok(json!({"content":[{"type":"text","text":text}],"isError":false})),
                Err(error) => Ok(json!({"content":[{"type":"text","text":format!("沙箱拒绝或工具失败：{error}")}],"isError":true})),
            }
        }
        other => Err(format!("未知 MCP 方法：{other}")),
    };
    Some(match result {
        Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
        Err(error) => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":error}}),
    })
}

pub fn mcp_workspace(args: &[String]) -> Result<(), String> {
    let mut root_arg: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--root" && i + 1 < args.len() { root_arg = Some(args[i + 1].clone()); i += 2; } else { i += 1; }
    }
    let root_input = root_arg.ok_or("mcp-workspace 需要 --root DIR")?;
    let root = std::fs::canonicalize(&root_input).map_err(|e| format!("受管工作区根目录无效：{e}"))?;
    if !root.is_dir() { return Err("受管工作区根必须是目录".into()); }
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.trim().is_empty() { continue; }
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue; };
        if let Some(response) = handle_message(&root, &message) {
            serde_json::to_writer(&mut stdout, &response).map_err(|e| e.to_string())?;
            stdout.write_all(b"\n").map_err(|e| e.to_string())?;
            stdout.flush().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("kittybro-sandbox-{name}-{}", crate::now_ms()));
        let root = base.join("worktree");
        std::fs::create_dir_all(root.join("src")).unwrap();
        (base, root)
    }

    #[test]
    fn managed_workspace_tools_allow_only_paths_inside_worktree() {
        let (base, root) = fixture("jail");
        let root = std::fs::canonicalize(&root).unwrap();
        let outside = base.join("outside.txt");
        std::fs::write(&outside, "do not touch").unwrap();
        let read_escape = tool_call(&root, "read_file", &json!({"path":"../outside.txt"})).unwrap_err();
        assert!(read_escape.contains("越界"), "{read_escape}");
        let abs = outside.to_string_lossy().to_string();
        assert!(tool_call(&root, "read_file", &json!({"path": abs})).is_err());
        let write_escape = tool_call(&root, "write_file", &json!({"path":"../escaped.txt","content":"pwned"})).unwrap_err();
        assert!(write_escape.contains("越界"), "{write_escape}");
        assert!(!base.join("escaped.txt").exists());
        let nested_escape = tool_call(&root, "write_file", &json!({"path":"src/../../escaped2.txt","content":"pwned"})).unwrap_err();
        assert!(nested_escape.contains("越界"), "{nested_escape}");
        for blocked in [".git/config", ".GIT/hooks/pre-commit", "src/.git/HEAD", "CON", "aux.txt", "COM1.log", "trailing.", "trailing ", "file.txt:stream"] {
            let error = tool_call(&root, "write_file", &json!({"path": blocked, "content":"blocked"})).unwrap_err();
            assert!(error.contains("拒绝"), "path {blocked} should be rejected by sandbox: {error}");
        }
        assert!(tool_call(&root, "list_files", &json!({"path":".git"})).is_err());
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "do not touch");
        let write = tool_call(&root, "write_file", &json!({"path":"src/inside.txt","content":"hello work"})).unwrap();
        assert!(write.contains("src/inside.txt"), "{write}");
        assert_eq!(tool_call(&root, "read_file", &json!({"path":"src/inside.txt"})).unwrap(), "hello work");
        let replaced = tool_call(&root, "replace_text", &json!({"path":"src/inside.txt","oldText":"work","newText":"sandbox"})).unwrap();
        assert!(replaced.contains("1 处"), "{replaced}");
        assert_eq!(std::fs::read_to_string(root.join("src/inside.txt")).unwrap(), "hello sandbox");
        let listed = tool_call(&root, "list_files", &json!({"path":"src"})).unwrap();
        assert!(listed.contains("inside.txt"), "{listed}");
        let missing = tool_call(&root, "read_file", &json!({"path":"../../../outside.txt"})).unwrap_err();
        assert!(missing.contains("越界"), "{missing}");
    }

    #[test]
    fn mcp_protocol_exposes_only_workspace_tools_and_reports_errors() {
        let (base, root) = fixture("mcp");
        let root = std::fs::canonicalize(&root).unwrap();
        let init = handle_message(&root, &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}})).unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "kittybro-workspace");
        let list = handle_message(&root, &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).unwrap();
        let names: Vec<_> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["list_files", "read_file", "write_file", "replace_text"]);
        assert!(!names.iter().any(|n| n.contains("bash") || n.contains("shell")));
        let escaped = handle_message(&root, &json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"write_file","arguments":{"path":"../escape.txt","content":"x"}}})).unwrap();
        assert_eq!(escaped["result"]["isError"], true);
        assert!(escaped["result"]["content"][0]["text"].as_str().unwrap().contains("越界"));
        assert!(!base.join("escape.txt").exists());
        assert!(handle_message(&root, &json!({"jsonrpc":"2.0","method":"notifications/initialized"})).is_none());
    }
}
