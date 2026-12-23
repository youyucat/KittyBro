// KittyBro 原生引擎（Rust）：并行文本搜索 + C/C++ 工程结构索引（repo map）。
// 通过 JSON 标准输出与 Electron 主进程通信，用于加速 Agent 的代码检索与工程理解。
use rayon::prelude::*;
use regex::RegexBuilder;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

const SKIP_DIRS: &[&str] = &[
    "node_modules", ".git", ".svn", ".hg", ".idea", ".vs", "dist", "out", "obj",
    "build", "build-host", "third_party", "__pycache__", ".venv", "venv", "target",
    "debug", "release", ".cache", ".vscode", "cmakefiles",
    ".workbuddy", ".embedagent", ".agents", ".claude", ".trae", ".cursor",
    ".screenshots", ".assets", ".codex_tmp_csv_analysis",
];

const BINARY_EXTS: &[&str] = &[
    "bin", "hex", "elf", "o", "a", "dll", "so", "exe", "axf", "out", "map", "png", "jpg",
    "jpeg", "gif", "ico", "pdf", "zip", "gz", "7z", "woff", "woff2", "ttf", "jar",
    "class", "pyc", "wasm", "uf2", "img", "mp3", "mp4", "wav",
];

fn opt_val(args: &[String], name: &str) -> Option<String> {
    for i in 0..args.len() {
        if args[i] == name {
            return args.get(i + 1).cloned();
        }
    }
    None
}

fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn opt_usize(args: &[String], name: &str, default: usize, lo: usize, hi: usize) -> usize {
    opt_val(args, name)
        .and_then(|v| v.parse::<usize>().ok())
        .map(|v| v.clamp(lo, hi))
        .unwrap_or(default)
}

fn skip_dir(name: &str) -> bool {
    let low = name.to_lowercase();
    SKIP_DIRS.iter().any(|s| low == *s)
}

fn collect_files(root: &Path, exts: Option<&HashSet<String>>, max_files: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let walker = WalkDir::new(root).follow_links(false).into_iter().filter_entry(|e| {
        if e.depth() == 0 {
            return true;
        }
        if e.file_type().is_dir() {
            return !skip_dir(&e.file_name().to_string_lossy());
        }
        true
    });
    for ent in walker.filter_map(|e| e.ok()) {
        if !ent.file_type().is_file() {
            continue;
        }
        let p = ent.path();
        if let Some(set) = exts {
            let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            if !set.contains(&ext) {
                continue;
            }
        }
        out.push(p.to_path_buf());
        if out.len() >= max_files {
            break;
        }
    }
    out
}

fn rel_of(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .unwrap_or(p)
        .to_string_lossy()
        .replace('\\', "/")
}

fn glob_to_regex(glob: &str) -> String {
    let mut s = String::from("^");
    for ch in glob.chars() {
        match ch {
            '*' => s.push_str(".*"),
            '?' => s.push('.'),
            '.' | '+' | '(' | ')' | '[' | ']' | '{' | '}' | '^' | '$' | '|' | '\\' => {
                s.push('\\');
                s.push(ch);
            }
            c => s.push(c),
        }
    }
    s.push('$');
    s
}

fn truncate_chars(s: &str, max: usize) -> String {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= max {
            break;
        }
        out.push(ch);
    }
    out
}

/* ------------------------------ search ------------------------------ */
fn cmd_search(args: &[String]) -> Result<Value, String> {
    let root = PathBuf::from(opt_val(args, "--root").ok_or("missing --root")?);
    let query = opt_val(args, "--query").ok_or("missing --query")?;
    if query.is_empty() {
        return Err("empty --query".into());
    }
    if !root.is_dir() {
        return Err(format!("root is not a directory: {}", root.display()));
    }
    let regex_mode = has_flag(args, "--regex");
    let case_sensitive = has_flag(args, "--case-sensitive");
    let include_raw = opt_val(args, "--include").unwrap_or_default();
    let includes: Vec<String> = include_raw
        .split(',')
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let include_res: Vec<regex::Regex> = includes
        .iter()
        .filter_map(|g| regex::Regex::new(&glob_to_regex(g)).ok())
        .collect();
    let max_results = opt_usize(args, "--max", 30, 1, 1000);
    let max_files = opt_usize(args, "--max-files", 2500, 10, 20000);

    let pattern = if regex_mode { query.clone() } else { regex::escape(&query) };
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| format!("invalid regex: {}", e))?;

    let files = collect_files(&root, None, max_files);
    let results: Vec<(String, Vec<(usize, String)>)> = files
        .par_iter()
        .filter_map(|p| {
            let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            if BINARY_EXTS.contains(&ext.as_str()) {
                return None;
            }
            let meta = fs::metadata(p).ok()?;
            if !meta.is_file() || meta.len() > 600 * 1024 {
                return None;
            }
            let bytes = fs::read(p).ok()?;
            if bytes.iter().take(4096).any(|b| *b == 0) {
                return None;
            }
            let rel = rel_of(&root, p);
            let rel_low = rel.to_lowercase();
            let file_name = p.file_name().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
            if !include_res.is_empty()
                && !include_res.iter().any(|r| r.is_match(&rel_low) || r.is_match(&file_name))
            {
                return None;
            }
            let text = String::from_utf8_lossy(&bytes);
            let mut hits: Vec<(usize, String)> = Vec::new();
            for (idx, line) in text.split('\n').enumerate() {
                let l = line.trim_end_matches('\r');
                if re.is_match(l) {
                    hits.push((idx + 1, truncate_chars(l.trim(), 200)));
                    if hits.len() >= max_results {
                        break;
                    }
                }
            }
            if hits.is_empty() {
                None
            } else {
                Some((rel, hits))
            }
        })
        .collect();

    let scanned_total = files.len();
    let mut sorted = results;
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    let mut matches: Vec<Value> = Vec::new();
    let mut total_hit = false;
    for (rel, hits) in sorted {
        for (line, text) in hits {
            if matches.len() >= max_results {
                total_hit = true;
                break;
            }
            matches.push(json!({"file": rel, "line": line, "text": text}));
        }
        if total_hit {
            break;
        }
    }
    Ok(json!({
        "engine": "rust",
        "query": query,
        "mode": if regex_mode { "regex" } else if case_sensitive { "text-case" } else { "text" },
        "include": if includes.is_empty() { Value::Null } else { json!(includes) },
        "scanned_files": scanned_total,
        "matches": matches,
        "truncated": total_hit || matches.len() >= max_results,
    }))
}

/* ------------------------------ code-map ------------------------------ */
fn cmd_code_map(args: &[String]) -> Result<Value, String> {
    let root = PathBuf::from(opt_val(args, "--root").ok_or("missing --root")?);
    if !root.is_dir() {
        return Err(format!("root is not a directory: {}", root.display()));
    }
    let max_files = opt_usize(args, "--max-files", 400, 10, 3000);
    let max_functions = opt_usize(args, "--max-functions", 220, 10, 800);
    let focus_raw = opt_val(args, "--focus").unwrap_or_default();
    let focus: Vec<String> = focus_raw
        .split(',')
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.len() >= 2)
        .collect();

    let mut exts: HashSet<String> = HashSet::new();
    for e in ["c", "h", "cpp", "hpp", "cc", "cxx", "ino", "s", "asm"] {
        exts.insert(e.to_string());
    }
    let files = collect_files(&root, Some(&exts), max_files);

    let datas: Vec<(String, String, usize)> = files
        .par_iter()
        .filter_map(|p| {
            let bytes = fs::read(p).ok()?;
            if bytes.iter().take(4096).any(|b| *b == 0) {
                return None;
            }
            let text = String::from_utf8_lossy(&bytes).to_string();
            let lines = text.matches('\n').count() + 1;
            let rel = rel_of(&root, p);
            Some((rel, text, lines))
        })
        .collect();

    // 标识符词频（用于类似 repo map 的引用热度排序）
    let word_re = RegexBuilder::new(r"[A-Za-z_][A-Za-z0-9_]{3,}")
        .build()
        .map_err(|e| e.to_string())?;
    let mut freq: HashMap<String, u32> = HashMap::new();
    for (_, text, _) in &datas {
        for m in word_re.find_iter(text) {
            if let Some(c) = freq.get_mut(m.as_str()) {
                *c += 1;
            } else {
                freq.insert(m.as_str().to_string(), 1);
            }
        }
    }

    // C 函数定义（行首类型 + 名称(...) + 同行/下一行 {）
    let fn_re = RegexBuilder::new(
        r"(?m)^[ \t]*(?:[A-Za-z_][A-Za-z0-9_]*[ \t\*]+)+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\([^;{}]*\)[ \t]*(?:\r?\n[ \t]*)?\{",
    )
    .build()
    .map_err(|e| e.to_string())?;
    let periph_re = RegexBuilder::new(
        r"\b((?:USART|UART|LPUART|SPI|I2S|I2C|ADC|DAC|TIM|CAN|FDCAN|DMA|GPIO|EXTI|FSMC|FMC|ETH|USB|RTC|IWDG|WWDG|SDIO|SDMMC|DCMI|QSPI|SAI|OPAMP|COMP|PWM)\d*)\b",
    )
    .build()
    .map_err(|e| e.to_string())?;

    let blacklist: HashSet<&str> = [
        "if", "for", "while", "switch", "return", "sizeof", "do", "else", "case", "typedef",
        "struct", "union", "enum", "goto", "defined",
    ]
    .iter()
    .copied()
    .collect();

    struct FuncItem {
        name: String,
        file: String,
        line: usize,
        kind: &'static str,
        refs: u32,
        score: f64,
        signature: String,
    }

    let mut all_funcs: Vec<FuncItem> = Vec::new();
    let mut handlers_count = 0usize;
    let mut periph_counts: HashMap<String, u32> = HashMap::new();
    let mut file_entries: Vec<Value> = Vec::new();
    let total_loc: usize = datas.iter().map(|(_, _, l)| *l).sum();

    for (rel, text, lines) in &datas {
        for m in periph_re.find_iter(text) {
            let key = m.as_str().to_string();
            *periph_counts.entry(key).or_insert(0) += 1;
        }
        let mut fn_count = 0usize;
        let bytes = text.as_bytes();
        for cap in fn_re.captures_iter(text) {
            let name = match cap.get(1) {
                Some(m) => m.as_str().to_string(),
                None => continue,
            };
            if blacklist.contains(name.as_str()) {
                continue;
            }
            let m0 = cap.get(0).unwrap();
            let line = bytes[..m0.start()].iter().filter(|b| **b == b'\n').count() + 1;
            let sig_line = text[bytes[..m0.start()].iter().rposition(|b| *b == b'\n').map(|i| i + 1).unwrap_or(0)..]
                .lines()
                .next()
                .unwrap_or("")
                .trim();
            let is_handler = name.ends_with("_IRQHandler")
                || name.ends_with("_Handler")
                || (name.starts_with("HAL_") && name.ends_with("Callback"))
                || name.ends_with("_Callback");
            if is_handler {
                handlers_count += 1;
            }
            let refs = freq.get(&name).copied().unwrap_or(1).saturating_sub(1);
            let low = name.to_lowercase();
            let mut score = refs as f64 * 2.0;
            if is_handler {
                score += 6.0;
            }
            if !sig_line.starts_with("static") {
                score += 0.5;
            }
            if focus.iter().any(|f| low.contains(f.as_str())) {
                score += 50.0;
            }
            // 测试代码降权：repo map 更聚焦生产固件代码
            let rel_low = rel.to_lowercase();
            if rel_low.contains("test") || rel_low.contains("mock") || rel_low.contains("example") {
                score *= 0.25;
            }
            all_funcs.push(FuncItem {
                name,
                file: rel.clone(),
                line,
                kind: if is_handler { "handler" } else { "func" },
                refs,
                score,
                signature: truncate_chars(sig_line, 120),
            });
            fn_count += 1;
        }
        let lang = {
            let e = Path::new(rel).extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
            match e.as_str() {
                "h" | "hpp" => "header",
                "s" | "asm" => "asm",
                _ => "c",
            }
        };
        if file_entries.len() < 200 {
            file_entries.push(json!({"path": rel, "lang": lang, "loc": lines, "funcs": fn_count}));
        }
    }

    let total_funcs = all_funcs.len();
    all_funcs.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.refs.cmp(&a.refs))
            .then_with(|| a.name.cmp(&b.name))
    });
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut funcs_out: Vec<Value> = Vec::new();
    let mut handlers_out: Vec<Value> = Vec::new();
    for f in &all_funcs {
        if f.kind == "handler" && handlers_out.len() < 30 && seen.len() < max_functions * 2 {
            handlers_out.push(json!({"name": f.name, "file": f.file, "line": f.line}));
        }
        let key = (f.file.clone(), f.name.clone());
        if !seen.insert(key) {
            continue;
        }
        if funcs_out.len() >= max_functions {
            continue;
        }
        funcs_out.push(json!({
            "name": f.name, "file": f.file, "line": f.line, "kind": f.kind,
            "refs": f.refs, "score": (f.score * 10.0).round() / 10.0,
            "signature": f.signature,
        }));
    }
    let mut periphs: Vec<(String, u32)> = periph_counts.into_iter().collect();
    periphs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let periphs_out: Vec<Value> = periphs
        .into_iter()
        .take(14)
        .map(|(name, count)| json!({"name": name, "count": count}))
        .collect();

    Ok(json!({
        "engine": "rust",
        "stats": {
            "source_files": datas.len(),
            "total_lines": total_loc,
            "function_count": total_funcs,
            "handler_count": handlers_count,
        },
        "files": file_entries,
        "functions": funcs_out,
        "handlers": handlers_out,
        "peripherals": periphs_out,
    }))
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("usage: ea-engine <search|code-map|version> [options]");
        std::process::exit(2);
    }
    let res = match args[0].as_str() {
        "search" => cmd_search(&args[1..]),
        "code-map" => cmd_code_map(&args[1..]),
        "version" => Ok(json!({"engine": "rust", "name": "ea-engine", "version": env!("CARGO_PKG_VERSION")})),
        other => Err(format!("unknown command: {}", other)),
    };
    match res {
        Ok(v) => match serde_json::to_string(&v) {
            Ok(s) => println!("{}", s),
            Err(e) => {
                eprintln!("json error: {}", e);
                std::process::exit(1);
            }
        },
        Err(e) => {
            eprintln!("{}", e);
            std::process::exit(1);
        }
    }
}
