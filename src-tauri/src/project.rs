use crate::models::{ImportedContract, ImportedTask, ProfileInfo, ProjectSnapshot};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

fn clean_display(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

fn command_output(mut cmd: Command) -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn string_field(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(ToOwned::to_owned)
}

fn strings_field(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn read_json(path: &Path) -> Option<Value> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn scan_project(input: &Path) -> Result<ProjectSnapshot, String> {
    let started = Instant::now();
    let root = fs::canonicalize(input).map_err(|e| format!("工程目录不可访问：{e}"))?;
    if !root.is_dir() {
        return Err("工程路径不是目录".into());
    }
    let root_text = clean_display(&root);
    let name = root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("项目")
        .to_string();

    let branch = command_output({
        let mut c = Command::new("git");
        c.args(["-C", &root_text, "rev-parse", "--abbrev-ref", "HEAD"]);
        c
    });
    let head = command_output({
        let mut c = Command::new("git");
        c.args(["-C", &root_text, "rev-parse", "--short", "HEAD"]);
        c
    });

    let mut capabilities = Vec::<String>::new();
    let mut add_cap = |cap: &str| {
        if !capabilities.iter().any(|c| c == cap) {
            capabilities.push(cap.to_string());
        }
    };
    if branch.is_some() {
        add_cap("git");
    }
    if root.join("AGENTS.md").is_file() || root.join("CLAUDE.md").is_file() {
        add_cap("agents-contract");
    }
    if root.join(".agents/policy.yaml").is_file() {
        add_cap("project-policy");
    }
    if root.join(".agents/state/tasks").is_dir() {
        add_cap("agent-task-cards");
    }
    if root.join(".agents/skills").is_dir() {
        add_cap("agent-skills");
    }
    if root.join(".embedded_ai").is_dir() {
        add_cap("embedded-ai-governance");
    }
    if root.join("CMakePresets.json").is_file() {
        add_cap("cmake-presets");
    }
    if root.join("CMakeLists.txt").is_file() {
        add_cap("cmake");
    }
    if root.join("platformio.ini").is_file() {
        add_cap("platformio");
    }
    if root.join("build.ps1").is_file() {
        add_cap("profile-build-script");
    }
    if root.join("package.json").is_file() {
        add_cap("node-project");
    }
    if root.join(".pio").is_dir() {
        add_cap("platformio-state");
    }
    if root.join("src-tauri").is_dir() && root.join("package.json").is_file() {
        add_cap("tauri-desktop");
    }
    let root_entries = fs::read_dir(&root)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .collect::<Vec<_>>();
    let has_ioc = root_entries
        .iter()
        .any(|e| e.file_name().to_string_lossy().ends_with(".ioc"));
    let has_keil = root.join("MDK-ARM").is_dir()
        || root_entries
            .iter()
            .any(|e| e.file_name().to_string_lossy().ends_with(".uvprojx"));
    if has_ioc {
        add_cap("cubemx");
    }
    if has_keil {
        add_cap("keil-mdk");
    }
    if root.join("tests").is_dir() {
        add_cap("tests");
    }
    if root.join(".github/workflows").is_dir() {
        add_cap("github-actions");
    }
    if root.join("firmware").is_dir() || root.join("固件").is_dir() {
        add_cap("firmware-artifacts");
    }

    let kind = if capabilities.iter().any(|c| c == "embedded-ai-governance") {
        "Embedded AI 治理工程"
    } else if capabilities.iter().any(|c| c == "platformio") {
        "Arduino / PlatformIO"
    } else if capabilities.iter().any(|c| c == "profile-build-script") {
        "多 Profile 嵌入式工程"
    } else if capabilities.iter().any(|c| c == "cmake") {
        "CMake 嵌入式工程"
    } else if capabilities.iter().any(|c| c == "keil-mdk" || c == "cubemx") {
        "Keil / CubeMX 工程"
    } else if capabilities.iter().any(|c| c == "node-project") {
        "Node / 桌面工程"
    } else {
        "工程工作区"
    };

    let mut docs = Vec::new();
    for rel in [
        "README.md",
        "AGENTS.md",
        "CLAUDE.md",
        "CMakePresets.json",
        "platformio.ini",
        ".Doc/README.md",
        ".agents/skills/README.md",
        ".agents/state/README.md",
        ".agents/policy.yaml",
    ] {
        if root.join(rel).is_file() {
            docs.push(rel.to_string());
        }
    }

    let mut profiles = Vec::<ProfileInfo>::new();
    if let Some(presets) = read_json(&root.join("CMakePresets.json")) {
        for item in presets
            .get("configurePresets")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(name) = string_field(item, "name") {
                if !profiles.iter().any(|p| p.name == name) {
                    profiles.push(ProfileInfo {
                        name,
                        source: "CMakePresets.json".into(),
                    });
                }
            }
        }
    }
    if let Ok(text) = fs::read_to_string(root.join("build.ps1")) {
        if let Some(start) = text.find("ValidateSet('") {
            let rest = &text[start + "ValidateSet('".len()..];
            if let Some(end) = rest.find("')") {
                for name in rest[..end]
                    .split(',')
                    .map(|s| s.trim().trim_matches('\'').trim_matches('"'))
                    .filter(|s| !s.is_empty())
                {
                    if !profiles.iter().any(|p| p.name == name) {
                        profiles.push(ProfileInfo {
                            name: name.to_string(),
                            source: "build.ps1".into(),
                        });
                    }
                }
            }
        }
    }
    let profile = branch
        .as_ref()
        .filter(|b| profiles.iter().any(|p| &p.name == *b))
        .cloned()
        .or_else(|| profiles.first().map(|p| p.name.clone()))
        .unwrap_or_else(|| "default".into());

    let mut imported_tasks = Vec::<ImportedTask>::new();
    let tasks_root = root.join(".agents/state/tasks");
    if tasks_root.is_dir() {
        if let Ok(scopes) = fs::read_dir(&tasks_root) {
            for scope_entry in scopes.filter_map(Result::ok).take(32) {
                if !scope_entry.path().is_dir() {
                    continue;
                }
                let scope = scope_entry.file_name().to_string_lossy().to_string();
                let files = fs::read_dir(scope_entry.path()).ok().into_iter().flatten();
                for entry in files.filter_map(Result::ok).take(80) {
                    let path = entry.path();
                    if path.extension().and_then(|s| s.to_str()) != Some("json") {
                        continue;
                    }
                    let Some(v) = read_json(&path) else {
                        continue;
                    };
                    let Some(id) = string_field(&v, "id") else {
                        continue;
                    };
                    imported_tasks.push(ImportedTask {
                        id,
                        scope: scope.clone(),
                        title: string_field(&v, "title").unwrap_or_default(),
                        status: string_field(&v, "status").unwrap_or_else(|| "unknown".into()),
                        owner: string_field(&v, "owner"),
                        branch: string_field(&v, "branch"),
                        next: string_field(&v, "next"),
                        goal: string_field(&v, "goal"),
                        verification: strings_field(&v, "verification"),
                        source_format: "agents-state-v1".into(),
                    });
                }
            }
        }
    }
    imported_tasks.sort_by(|a, b| b.id.cmp(&a.id));
    imported_tasks.truncate(160);

    let mut imported_contracts = Vec::<ImportedContract>::new();
    let contracts_dir = root.join(".embedded_ai/contracts");
    if contracts_dir.is_dir() {
        for entry in fs::read_dir(&contracts_dir)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .take(80)
        {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(v) = read_json(&path) else {
                continue;
            };
            let id = string_field(&v, "batch_id").unwrap_or_else(|| {
                path.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("contract")
                    .to_string()
            });
            let goal = string_field(&v, "batch_goal")
                .or_else(|| string_field(&v, "goal"))
                .unwrap_or_default();
            let acceptance = v
                .get("acceptance_target")
                .and_then(|a| {
                    string_field(a, "type").or_else(|| string_field(a, "oracle_name"))
                });
            imported_contracts.push(ImportedContract {
                id,
                goal,
                risk: string_field(&v, "risk_level").unwrap_or_else(|| "unknown".into()),
                allowed_files: v
                    .get("allowed_files")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0),
                acceptance,
                source_format: "embedded-ai-contract".into(),
            });
        }
    }

    let skill_count = fs::read_dir(root.join(".agents/skills"))
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|e| e.path().join("SKILL.md").is_file())
        .count();

    let mut warnings = Vec::new();
    if branch.is_none() {
        warnings.push("未检测到 Git 仓库；来源与改动基线需要人工核对".into());
    }
    if !root.join("README.md").is_file() {
        warnings.push("根目录缺少 README；工程卡只依据实际配置与源码线索推断".into());
    }
    let mut combined = String::new();
    for name in ["README.md", "AGENTS.md"] {
        if let Ok(text) = fs::read_to_string(root.join(name)) {
            combined.push_str(&text.chars().take(160_000).collect::<String>());
        }
    }
    if combined.contains("不得烧录") || combined.contains("未标定不得烧录") {
        warnings.push("项目文档包含烧录限制；执行任何硬件动作前必须核对原文与当前 profile".into());
    }

    Ok(ProjectSnapshot {
        name,
        root: root_text,
        kind: kind.into(),
        branch,
        head,
        profile,
        capabilities,
        profiles,
        imported_tasks,
        imported_contracts,
        docs,
        skill_count,
        warnings,
        scanned_at: crate::now_ms(),
        scan_ms: started.elapsed().as_millis() as u64,
    })
}

pub fn canonical_root(input: &str) -> Result<PathBuf, String> {
    fs::canonicalize(input).map_err(|e| format!("工程目录不可访问：{e}"))
}
