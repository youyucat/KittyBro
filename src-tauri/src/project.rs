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

fn detect_firmware_version(root: &Path) -> Option<(String, String, String)> {
    for rel in [
        "App/Inc/app_config.h",
        "Core/Inc/app_config.h",
        "Inc/app_config.h",
        "app_config.h",
        "src/app_config.h",
    ] {
        let Ok(text) = fs::read_to_string(root.join(rel)) else { continue; };
        for line in text.lines() {
            let t = line.trim();
            let Some(rest) = t.strip_prefix("#define") else { continue; };
            let mut parts = rest.trim().splitn(2, char::is_whitespace);
            let Some(name) = parts.next() else { continue; };
            let Some(value) = parts.next().map(str::trim) else { continue; };
            let is_version_macro = name.ends_with("VERSION_STR")
                || matches!(name, "FW_VERSION" | "APP_VERSION" | "FIRMWARE_VERSION");
            if !is_version_macro {
                continue;
            }
            let mut v = value.trim_matches('"').trim().to_string();
            if let Some(idx) = v.find("//") {
                v = v[..idx].trim().to_string();
            }
            if !v.is_empty() && !v.contains(char::is_whitespace) {
                return Some((v, rel.to_string(), name.to_string()));
            }
        }
    }
    None
}

fn detect_changelog_version(root: &Path) -> Option<String> {
    for rel in ["CHANGELOG.md", "CHANGELOG", "changelog.md"] {
        let Ok(text) = fs::read_to_string(root.join(rel)) else { continue; };
        for line in text.lines() {
            let t = line.trim();
            if !t.starts_with('#') {
                continue;
            }
            let heading = t.trim_start_matches('#').trim();
            let Some(tok) = heading.split_whitespace().next() else { continue; };
            let clean = tok.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '_');
            let looks_version = clean.starts_with('V')
                || clean.starts_with('v')
                || clean.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false);
            if looks_version && clean.chars().any(|c| c.is_ascii_digit()) {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn git_worktree_summary(root_text: &str) -> Option<(usize, usize, usize)> {
    let mut c = Command::new("git");
    c.args(["-C", root_text, "status", "--porcelain"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    let out = c.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut total = 0usize;
    let mut modified = 0usize;
    let mut untracked = 0usize;
    for line in text.lines() {
        if line.trim().is_empty() {
            continue;
        }
        total += 1;
        if line.starts_with("??") {
            untracked += 1;
        } else {
            modified += 1;
        }
    }
    Some((total, modified, untracked))
}

fn extract_safety_hint(root: &Path) -> Option<(String, String)> {
    let keywords = ["必须先问用户", "不得烧录", "未标定不得烧录", "只允许测", "禁止烧录"];
    for rel in ["HANDOFF.md", "README.md", "AGENTS.md", "ARCHITECTURE.md", "TESTING.md"] {
        let Ok(text) = fs::read_to_string(root.join(rel)) else { continue; };
        for line in text.lines() {
            if !keywords.iter().any(|k| line.contains(k)) {
                continue;
            }
            let cleaned = line
                .trim()
                .trim_start_matches('>')
                .trim()
                .replace("**", "")
                .replace('`', "");
            for clause in cleaned.split(|c: char| matches!(c, '；' | ';' | '。')) {
                if keywords.iter().any(|k| clause.contains(k)) {
                    let hint = clause.trim().trim_start_matches("用户要求：").trim();
                    if !hint.is_empty() {
                        return Some((hint.chars().take(120).collect(), rel.to_string()));
                    }
                }
            }
        }
    }
    None
}

fn collect_entry_links(root: &Path) -> Vec<String> {
    let candidates = [
        ("App/Inc/app_config.h", "版本/现场参数"),
        ("Core/Inc/app_config.h", "固件配置"),
        ("tools/pc_host/README.md", "上位机说明"),
        ("tools/pc_host/src/lib/params.ts", "上位机参数默认值"),
        ("tools/tune/tune_rc16.py", "调参脚本"),
        ("HANDOFF.md", "实板交接"),
        ("ARCHITECTURE.md", "架构契约"),
    ];
    let mut out = Vec::new();
    for (rel, label) in candidates {
        if root.join(rel).is_file() {
            out.push(format!("{rel}（{label}）"));
            if out.len() >= 6 {
                break;
            }
        }
    }
    out
}

/// Bounded breadth-first walk used for build markers and firmware artifacts.
/// Never follows symlinks and skips heavy dependency/VCS directories.
fn walk_project(root: &Path, max_depth: usize) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut frontier = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = frontier.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue; };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(ft) = entry.file_type() else { continue; };
            if ft.is_symlink() { continue; }
            if ft.is_dir() {
                if depth >= max_depth { continue; }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || name == "build" || name.starts_with("build_") || matches!(name.as_str(), "node_modules" | "target" | "third_party" | "vendor" | "out" | "Debug" | "Release" | "cmake-build-debug" | "cmake-build-release") { continue; }
                frontier.push((path, depth + 1));
            } else if ft.is_file() {
                files.push(path);
            }
        }
    }
    files
}

fn contains_firmware_artifact(dir: &Path, depth: usize) -> bool {
    let Ok(entries) = fs::read_dir(dir) else { return false; };
    let mut dirs = Vec::new();
    for e in entries.flatten().take(600) {
        let p = e.path();
        if p.is_file() {
            if matches!(p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase().as_str(), "elf" | "hex" | "bin" | "uf2" | "axf") { return true; }
        } else if depth > 0 && p.is_dir() { dirs.push(p); }
    }
    depth > 0 && dirs.iter().any(|d| contains_firmware_artifact(d, depth - 1))
}

pub fn scan_project(input: &Path) -> Result<ProjectSnapshot, String> {
    let started = Instant::now();
    let canonical = fs::canonicalize(input).map_err(|e| format!("工程目录不可访问：{e}"))?;
    if !canonical.is_dir() {
        return Err("工程路径不是目录".into());
    }
    // Many downloaded/extracted projects have a single wrapper directory
    // (archive/project/project/...). Transparently open the real source layer
    // so profiles and file commands run from the correct directory.
    let mut root = canonical;
    let mut wrapper_from: Option<String> = None;
    if let Ok(entries) = fs::read_dir(&root) {
        let mut top_files = 0usize;
        let mut top_dirs: Vec<PathBuf> = Vec::new();
        for e in entries.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with('.') { continue; }
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) { top_dirs.push(e.path()); } else { top_files += 1; }
        }
        if top_files == 0 && top_dirs.len() == 1 && !walk_project(&top_dirs[0], 3).is_empty() {
            wrapper_from = top_dirs[0].file_name().and_then(|s| s.to_str()).map(|s| s.to_string());
            root = fs::canonicalize(&top_dirs[0]).unwrap_or(top_dirs[0].clone());
        }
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
    let shallow_files = walk_project(&root, 3);
    let lower_names: Vec<String> = shallow_files.iter().filter_map(|p| p.file_name().and_then(|s| s.to_str()).map(|s| s.to_lowercase())).collect();
    let root_readme_lower: String = ["README.md", "README.rst", "README.txt", "ARCHITECTURE.md"].iter()
        .filter_map(|rel| fs::read_to_string(root.join(rel)).ok()).collect::<Vec<_>>().join("\n").chars().take(30000).collect::<String>().to_lowercase();
    let has_gd32 = lower_names.iter().any(|n| n.contains("gd32")) || root_readme_lower.contains("gd32") || root_readme_lower.contains("gigadevice");
    let has_stm32 = lower_names.iter().any(|n| n.starts_with("stm32") || n.contains("stm32")) || root_readme_lower.contains("stm32");
    if has_gd32 {
        add_cap("gigadevice"); add_cap("gd32");
        if root_readme_lower.contains("gd32f407") || lower_names.iter().any(|n| n.contains("gd32f407") || n.contains("gd32f4")) { add_cap("gd32f407"); }
    } else if has_stm32 {
        add_cap("stm32");
        if root_readme_lower.contains("stm32f407") || lower_names.iter().any(|n| n.contains("stm32f407")) { add_cap("stm32f407"); }
    }
    if shallow_files.iter().any(|p| p.extension().and_then(|s| s.to_str()).map(|e| e.eq_ignore_ascii_case("py")).unwrap_or(false) && p.strip_prefix(&root).map(|r| r.to_string_lossy().to_lowercase().contains("tools")).unwrap_or(false)) {
        add_cap("python-tools");
    }
    let has_ext = |ext: &str| shallow_files.iter().any(|p| p.extension().and_then(|s| s.to_str()).map(|e| e.eq_ignore_ascii_case(ext)).unwrap_or(false));
    let has_ioc = has_ext("ioc");
    if has_ioc { add_cap("cubemx"); }
    let has_keil = root.join("MDK-ARM").is_dir() || has_ext("uvprojx") || has_ext("uvproj");
    if has_keil { add_cap("keil-mdk"); }
    if has_ext("ewp") || has_ext("eww") { add_cap("iar"); }
    let cmake_text = fs::read_to_string(root.join("CMakeLists.txt")).unwrap_or_default();
    let root_cmake_lower = cmake_text.to_lowercase();
    let platformio_text = fs::read_to_string(root.join("platformio.ini")).unwrap_or_default();
    let root_is_esp_project = root.join("sdkconfig").is_file() || root.join("sdkconfig.defaults").is_file() || root_cmake_lower.contains("idf.cmake") || root_cmake_lower.contains("idf_path") || (root.join("main").join("CMakeLists.txt").is_file() && root_cmake_lower.contains("project.cmake"));
    let mut esp_workspace_projects: Vec<String> = Vec::new();
    let mut esp_workspace_target: Option<String> = None;
    if !root_is_esp_project {
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else { continue; };
                if !ft.is_dir() { continue; }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || matches!(name.as_str(), "build" | "node_modules" | "target" | "managed_components" | "components") { continue; }
                let child = entry.path();
                if child.join("CMakeLists.txt").is_file() && (child.join("sdkconfig").is_file() || child.join("sdkconfig.defaults").is_file() || child.join("main").join("CMakeLists.txt").is_file()) {
                    if esp_workspace_target.is_none() {
                        if let Ok(sdk) = fs::read_to_string(child.join("sdkconfig")) {
                            if let Some(target) = sdk.lines().find_map(|l| l.trim().strip_prefix("CONFIG_IDF_TARGET=\"")?.strip_suffix('"')) {
                                if !target.trim().is_empty() { esp_workspace_target = Some(target.trim().to_string()); }
                            }
                        }
                    }
                    esp_workspace_projects.push(name);
                }
            }
        }
        esp_workspace_projects.sort();
    }
    let is_esp_idf = root_is_esp_project || !esp_workspace_projects.is_empty();
    if is_esp_idf { add_cap("esp-idf"); add_cap("esp32"); }
    if let Some(target) = esp_workspace_target.as_deref() { add_cap(&format!("target-{}", target.to_lowercase())); }
    if !esp_workspace_projects.is_empty() { add_cap("embedded-workspace"); add_cap("esp-idf-workspace"); }
    let is_zephyr = root.join("prj.conf").is_file() || root.join("west.yml").is_file() || root_cmake_lower.contains("find_package(zephyr");
    if is_zephyr { add_cap("zephyr"); }
    let is_pico = root_cmake_lower.contains("pico_sdk_import") || root_cmake_lower.contains("pico_sdk_init") || root.join("pico_sdk_import.cmake").is_file() || root.join("pico_sdk_init.cmake").is_file();
    if is_pico { add_cap("pico-sdk"); add_cap("rp2040"); }
    let is_arduino = has_ext("ino") || platformio_text.to_lowercase().contains("framework = arduino") || platformio_text.to_lowercase().contains("framework=arduino");
    if is_arduino { add_cap("arduino"); }
    if ["Makefile", "makefile", "GNUmakefile"].iter().any(|n| root.join(n).is_file()) { add_cap("make"); }
    if root.join("Cargo.toml").is_file() && root.join("src-tauri").is_dir() == false {
        add_cap("rust-project");
        if root.join("memory.x").is_file() || root.join(".cargo/config.toml").is_file() { add_cap("rust-embedded"); }
    }
    if root.join(".cproject").is_file() && (root.join("Core").is_dir() || root.join("Drivers").is_dir()) { add_cap("stm32cubeide"); }
    let artifact_dirs = ["build", "build_heavy_c", "build_verify_a", "Debug", "Release", "out", "firmware", "固件", "releases", "release"];
    let has_firmware_artifacts = artifact_dirs.iter().any(|d| contains_firmware_artifact(&root.join(d), 2));
    if has_firmware_artifacts { add_cap("firmware-artifacts"); }
    if root.join("tests").is_dir() {
        add_cap("tests");
    }
    if root.join(".github/workflows").is_dir() {
        add_cap("github-actions");
    }
    let cap = |name: &str| capabilities.iter().any(|c| c == name);
    let is_empty_project = shallow_files.is_empty() && !root.join("release").is_dir() && !root.join("releases").is_dir();
    let kind = if is_empty_project {
        "空工程目录（未发现源码）"
    } else if cap("embedded-ai-governance") {
        "Embedded AI 治理工程"
    } else if cap("esp-idf-workspace") {
        "ESP-IDF 工作区（多工程）"
    } else if cap("esp-idf") {
        "ESP-IDF 工程"
    } else if cap("zephyr") {
        "Zephyr 工程"
    } else if cap("pico-sdk") {
        "Raspberry Pi Pico SDK 工程"
    } else if cap("platformio") {
        if cap("arduino") { "Arduino / PlatformIO 工程" } else { "PlatformIO 工程" }
    } else if cap("arduino") {
        "Arduino 工程"
    } else if cap("gd32") {
        "GD32 嵌入式工程"
    } else if cap("stm32") {
        "STM32 嵌入式工程"
    } else if cap("iar") {
        "IAR 工程"
    } else if cap("keil-mdk") {
        "Keil MDK 工程"
    } else if cap("rust-embedded") {
        "Rust 嵌入式工程"
    } else if cap("profile-build-script") {
        "多 Profile 嵌入式工程"
    } else if cap("cmake") {
        "CMake 工程"
    } else if cap("make") {
        "Make 工程"
    } else if cap("stm32cubeide") || cap("cubemx") {
        "STM32Cube / CubeIDE 工程"
    } else if cap("node-project") {
        "Node / 桌面工程"
    } else {
        "工程工作区"
    };

    let mut docs = Vec::new();
    for rel in [
        "README.md",
        "ARCHITECTURE.md",
        "HANDOFF.md",
        "TESTING.md",
        "CHANGELOG.md",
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
    for rel in ["README.rst", "README.txt", "sdkconfig.defaults", "sdkconfig", "prj.conf", "west.yml", "CMakeLists.txt", "Makefile", "platformio.ini"] {
        if root.join(rel).is_file() && !docs.iter().any(|d| d == rel) {
            docs.push(rel.to_string());
        }
    }
    if let Ok(entries) = fs::read_dir(root.join("docs")) {
        let mut names: Vec<String> = entries.flatten().filter_map(|e| {
            let p = e.path();
            if p.is_file() && matches!(p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase().as_str(), "md" | "txt" | "rst") {
                Some(format!("docs/{}", e.file_name().to_string_lossy()))
            } else { None }
        }).collect();
        names.sort();
        for n in names.into_iter().take(4) { if !docs.contains(&n) { docs.push(n); } }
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
    for line in platformio_text.lines() {
        let t = line.trim();
        if t.starts_with("[env:") && t.ends_with(']') {
            let name = t[5..t.len() - 1].trim();
            if !name.is_empty() && !profiles.iter().any(|p| p.name == name) {
                profiles.push(ProfileInfo { name: name.to_string(), source: "platformio.ini".into() });
            }
        }
    }
    for name in &esp_workspace_projects {
        if !profiles.iter().any(|p| p.name == *name) {
            profiles.push(ProfileInfo { name: name.clone(), source: "esp-idf-workspace".into() });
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
    if !esp_workspace_projects.is_empty() {
        warnings.push(format!("检测到 ESP-IDF 多工程工作区：{} 个子工程。请在 Profile 中选择子工程，构建命令为 idf.py -C <子工程> build；先在 PowerShell 中完成 ESP-IDF export.ps1 环境初始化。", esp_workspace_projects.len()));
    }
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
    if is_empty_project {
        warnings.insert(0, "目录为空：0 个源码/配置文件，无法生成项目专属能力。请确认打开的是实际工程根目录（压缩包解压后常见多套一层同名目录）。".into());
    }

    let firmware_version = detect_firmware_version(&root);
    let changelog_version = detect_changelog_version(&root);
    let git_state = branch.as_ref().and_then(|_| git_worktree_summary(&root_text));
    let safety_hint = extract_safety_hint(&root);
    let entry_links = collect_entry_links(&root);

    let mut highlights: Vec<String> = Vec::new();
    if let Some(wrapped) = &wrapper_from {
        highlights.push(format!("目录整理：外层包装目录 {wrapped} 已自动展开；实际工程根目录为 {}", root_text));
    }
    if cap("gd32f407") {
        highlights.push("芯片/生态：GD32F407（GigaDevice，ARM Cortex-M4 系列）".into());
    } else if cap("stm32f407") {
        highlights.push("芯片/生态：STM32F407（STMicroelectronics，ARM Cortex-M4）".into());
    } else if let Some(target) = capabilities.iter().find(|c| c.starts_with("target-")) {
        highlights.push(format!("芯片/生态：{}（来自 sdkconfig）", target.trim_start_matches("target-").to_uppercase()));
    } else if cap("gd32") {
        highlights.push("芯片/生态：GigaDevice GD32 系列（根据源码/文档线索）".into());
    } else if cap("stm32") {
        highlights.push("芯片/生态：STMicroelectronics STM32 系列（根据源码/文档线索）".into());
    }
    let mut status_bits: Vec<String> = Vec::new();
    if let Some((ver, rel, macro_name)) = &firmware_version {
        let mut bit = format!("固件版本 {ver}（{rel} {macro_name}）");
        if let Some(cl) = &changelog_version {
            if cl != ver {
                bit.push_str(&format!("；CHANGELOG 最新 {cl}"));
            }
        }
        status_bits.push(bit);
    }
    if let Some((total, modified, untracked)) = git_state {
        if total > 0 {
            status_bits.push(format!("工作树 {total} 项未提交改动（{modified} 修改/其他 · {untracked} 未跟踪），分析以当前工作树为准"));
        } else {
            status_bits.push("工作树干净".into());
        }
    }
    if !status_bits.is_empty() {
        highlights.push(format!("源码状态：{}", status_bits.join("；")));
    }
    if let Some((hint, rel)) = &safety_hint {
        highlights.push(format!("实机安全约定：{hint}（见 {rel}）"));
    }
    let mut build_bits: Vec<String> = Vec::new();
    if cap("keil-mdk") { build_bits.push("Keil MDK-ARM".into()); }
    if cap("iar") { build_bits.push("IAR Embedded Workbench".into()); }
    if cap("cmake-presets") { build_bits.push("CMake Presets".into()); } else if cap("cmake") { build_bits.push("CMake".into()); }
    if cap("platformio") { build_bits.push("PlatformIO".into()); }
    if cap("esp-idf-workspace") { build_bits.push("ESP-IDF 多工程工作区".into()); } else if cap("esp-idf") { build_bits.push("ESP-IDF".into()); }
    if cap("zephyr") { build_bits.push("Zephyr / West".into()); }
    if cap("pico-sdk") { build_bits.push("Pico SDK".into()); }
    if cap("make") { build_bits.push("Make".into()); }
    if cap("rust-embedded") || cap("rust-project") { build_bits.push("Cargo".into()); }
    if !build_bits.is_empty() {
        let mut line = format!("构建线索：{}", build_bits.join(" · "));
        if !profiles.is_empty() { line.push_str(&format!("；Profiles {} 个（{}）", profiles.len(), profiles.iter().take(4).map(|p| p.name.as_str()).collect::<Vec<_>>().join(" / "))); }
        highlights.push(line);
    }
    let mut module_bits: Vec<&str> = Vec::new();
    let module_map: &[(&str, &str)] = &[
        ("mpu6050", "IMU/MPU6050"), ("imu", "IMU"), ("oled", "OLED 显示"), ("ssd1306", "OLED 显示"),
        ("line_sensor", "灰度/巡线传感"), ("line_follow", "巡线控制"), ("can", "CAN 总线"), ("uart", "串口"), ("usart", "串口"),
        ("i2c", "I²C"), ("iic", "I²C"), ("spi", "SPI"), ("dma", "DMA"), ("eeprom", "EEPROM"), ("flash", "Flash/存储"),
        ("usb", "USB"), ("freertos", "FreeRTOS"), ("rtthread", "RT-Thread"), ("encoder", "编码器"), ("motor", "电机控制"), ("pid", "PID 控制"),
    ];
    for (needle, label) in module_map {
        if !module_bits.contains(label) && lower_names.iter().any(|n| n.contains(needle)) { module_bits.push(label); }
    }
    if !module_bits.is_empty() { highlights.push(format!("模块/外设线索：{}", module_bits.iter().take(10).copied().collect::<Vec<_>>().join(" · "))); }
    let c_count = shallow_files.iter().filter(|p| p.extension().and_then(|s| s.to_str()).map(|e| e.eq_ignore_ascii_case("c")).unwrap_or(false)).count();
    let h_count = shallow_files.iter().filter(|p| p.extension().and_then(|s| s.to_str()).map(|e| e.eq_ignore_ascii_case("h")).unwrap_or(false)).count();
    if c_count > 0 || h_count > 0 { highlights.push(format!("源码规模（浅层扫描）：C {c_count} 个 · H {h_count} 个")); }
    if !entry_links.is_empty() {
        highlights.push(format!("关键入口：{}", entry_links.join(" · ")));
    }
    if let Some(title_line) = fs::read_to_string(root.join("README.md")).ok().and_then(|t| t.lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string)) {
        let mut line = format!("README 首行：{}", title_line.chars().take(110).collect::<String>());
        if let Some((ver, _, _)) = &firmware_version {
            if !title_line.contains(ver.as_str()) && title_line.to_uppercase().contains('V') {
                line.push_str(&format!("（README 标题未同步当前固件版本 {ver}）"));
            }
        }
        highlights.push(line);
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
        highlights,
        skill_count,
        warnings,
        scanned_at: crate::now_ms(),
        scan_ms: started.elapsed().as_millis() as u64,
    })
}

pub fn canonical_root(input: &str) -> Result<PathBuf, String> {
    fs::canonicalize(input).map_err(|e| format!("工程目录不可访问：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kittybro-project-detect-{tag}-{}", crate::now_ms()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        if let Some(parent) = p.parent() { fs::create_dir_all(parent).unwrap(); }
        fs::write(p, text).unwrap();
    }

    #[test]
    fn detects_platformio_arduino_esp_idf_zephyr_keil_iar_and_generic_projects_without_vendor_hardcoding() {
        let base = fixture("frameworks");
        let pio = base.join("pio"); fs::create_dir_all(&pio).unwrap();
        write(&pio, "platformio.ini", "[env:esp32dev]\nplatform = espressif32\nframework = arduino\nboard = esp32dev\n\n[env:native]\nplatform = native\n");
        let s = scan_project(&pio).unwrap();
        assert!(s.capabilities.iter().any(|c| c == "platformio") && s.capabilities.iter().any(|c| c == "arduino"));
        assert!(s.kind.contains("PlatformIO"), "kind={}", s.kind);
        assert_eq!(s.profiles.len(), 2);
        assert!(s.profiles.iter().any(|p| p.name == "esp32dev" && p.source == "platformio.ini"));
        assert!(s.docs.iter().any(|d| d == "platformio.ini"));

        let idf = base.join("idf"); fs::create_dir_all(&idf).unwrap();
        write(&idf, "CMakeLists.txt", "cmake_minimum_required(VERSION 3.16)\ninclude($ENV{IDF_PATH}/tools/cmake/project.cmake)\nproject(blink)\n");
        write(&idf, "sdkconfig.defaults", "CONFIG_IDF_TARGET=\"esp32c3\"\n");
        write(&idf, "main/CMakeLists.txt", "idf_component_register(SRCS \"main.c\")\n");
        let s = scan_project(&idf).unwrap();
        assert!(s.capabilities.iter().any(|c| c == "esp-idf") && s.capabilities.iter().any(|c| c == "esp32"), "caps={:?}", s.capabilities);
        assert_eq!(s.kind, "ESP-IDF 工程");
        assert!(s.docs.iter().any(|d| d == "sdkconfig.defaults"));

        let zephyr = base.join("zephyr"); fs::create_dir_all(&zephyr).unwrap();
        write(&zephyr, "CMakeLists.txt", "cmake_minimum_required(VERSION 3.20)\nfind_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})\nproject(blinky)\n");
        write(&zephyr, "prj.conf", "CONFIG_GPIO=y\n");
        let s = scan_project(&zephyr).unwrap();
        assert!(s.capabilities.iter().any(|c| c == "zephyr"), "caps={:?}", s.capabilities);
        assert_eq!(s.kind, "Zephyr 工程");

        let keil = base.join("keil"); fs::create_dir_all(&keil).unwrap();
        write(&keil, "MDK-ARM/demo.uvprojx", "<Project/>");
        write(&keil, "README.md", "Keil demo");
        let s = scan_project(&keil).unwrap();
        assert!(s.capabilities.iter().any(|c| c == "keil-mdk"));
        assert_eq!(s.kind, "Keil MDK 工程");
        assert!(s.warnings.iter().any(|w| w.contains("未检测到 Git")));

        let iar = base.join("iar"); fs::create_dir_all(&iar).unwrap();
        write(&iar, "project/demo.ewp", "<project/>");
        let s = scan_project(&iar).unwrap();
        assert!(s.capabilities.iter().any(|c| c == "iar"));
        assert_eq!(s.kind, "IAR 工程");

        let make = base.join("make"); fs::create_dir_all(&make).unwrap();
        write(&make, "Makefile", "all:\n\tarm-none-eabi-gcc -c main.c\n");
        write(&make, "main.c", "int main(void){return 0;}\n");
        let s = scan_project(&make).unwrap();
        assert!(s.capabilities.iter().any(|c| c == "make"));
        assert_eq!(s.kind, "Make 工程");
        fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn scans_downloaded_upstream_samples_from_multiple_ecosystems() {
        let samples = Path::new(r"E:\Data\kittybro-samples");
        let cases: Vec<(&str, &str, Vec<&str>)> = vec![
            (r"zephyr-example-application\example-application-main", "Zephyr 工程", vec!["zephyr"]),
            (r"esp-idf-blink", "ESP-IDF 工程", vec!["esp-idf", "esp32"]),
            (r"pico-blink", "Raspberry Pi Pico SDK 工程", vec!["pico-sdk", "rp2040"]),
            (r"platformio-examples\platformio-examples-develop\wiring-blink", "PlatformIO", vec!["platformio", "arduino"]),
        ];
        let mut checked = 0;
        for (rel, expected_kind, expected_caps) in cases {
            let dir = samples.join(rel);
            if !dir.is_dir() { continue; }
            let s = scan_project(&dir).map_err(|e| format!("scan upstream sample {rel}: {e}")).unwrap();
            assert!(s.kind.contains(expected_kind), "sample {rel} kind={} expected~={expected_kind}", s.kind);
            for cap in expected_caps { assert!(s.capabilities.iter().any(|c| c == cap), "sample {rel} missing cap {cap}: {:?}", s.capabilities); }
            assert!(s.docs.iter().any(|d| d == "README.md" || d == "README.rst" || d == "README.txt"), "sample {rel} should list a README in docs: {:?}", s.docs);
            if rel.contains("wiring-blink") {
                let names: Vec<&str> = s.profiles.iter().map(|p| p.name.as_str()).collect();
                assert!(names.contains(&"uno") && names.contains(&"featheresp32") && names.contains(&"teensy31"), "PlatformIO envs should become profiles: {names:?}");
            }
            checked += 1;
        }
        if samples.is_dir() { assert!(checked >= 3, "expected at least 3 downloaded upstream samples, checked={checked}"); }
    }

    #[test]
    fn detects_esp_idf_multi_project_workspace_and_user_project() {
        let base = fixture("esp-workspace");
        for name in ["01_led", "04_uart"] {
            let d = base.join(name);
            fs::create_dir_all(d.join("main")).unwrap();
            write(&d, "CMakeLists.txt", "cmake_minimum_required(VERSION 3.16)\ninclude($ENV{IDF_PATH}/tools/cmake/project.cmake)\nproject(demo)\n");
            write(&d, "sdkconfig", "CONFIG_IDF_TARGET=\"esp32s3\"\n");
            write(&d, "main/CMakeLists.txt", "idf_component_register(SRCS \"main.c\" INCLUDE_DIRS \"\")\n");
        }
        let s = scan_project(&base).unwrap();
        assert_eq!(s.kind, "ESP-IDF 工作区（多工程）");
        assert!(s.capabilities.iter().any(|c| c == "esp-idf-workspace") && s.capabilities.iter().any(|c| c == "embedded-workspace") && s.capabilities.iter().any(|c| c == "target-esp32s3"), "caps={:?}", s.capabilities);
        let names: Vec<&str> = s.profiles.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["01_led", "04_uart"]);
        assert!(s.profiles.iter().all(|p| p.source == "esp-idf-workspace"));
        assert!(s.warnings.iter().any(|w| w.contains("ESP-IDF 多工程工作区")));
        fs::remove_dir_all(&base).ok();

        let user_project = Path::new(r"F:\qianrushi\xiangmu\ESP-IDF(v5.3.x)");
        if user_project.is_dir() {
            let real = scan_project(user_project).unwrap();
            assert_eq!(real.kind, "ESP-IDF 工作区（多工程）");
            assert!(real.capabilities.iter().any(|c| c == "esp-idf-workspace"));
            assert!(real.capabilities.iter().any(|c| c == "target-esp32s3"), "real ESP-IDF workspace should surface its sdkconfig target: {:?}", real.capabilities);
            let names: Vec<&str> = real.profiles.iter().map(|p| p.name.as_str()).collect();
            for expected in ["00_basic", "01_led", "04_uart", "25_1_camera"] {
                assert!(names.contains(&expected), "real ESP-IDF workspace should list {expected} as a profile, got {names:?}");
            }
            assert!(real.profiles.len() >= 30, "expected many ESP-IDF subprojects, got {}", real.profiles.len());
        }
    }

    #[test]
    fn customizes_embedded_project_card_with_version_safety_docs_and_entries() {
        let root = fixture("embedded-card");
        write(&root, "README.md", "# Demo Board V1.0.0\n");
        write(&root, "CHANGELOG.md", "# 版本变更记录\n\n## V2.1.0-rc30 — 2026-12-21（演示）\n");
        write(&root, "HANDOFF.md", "# 交接\n\n> 用户要求：**只允许测 `T,2`，要测 `T,1` 必须先问用户**；改固件前告知用户。\n");
        write(&root, "ARCHITECTURE.md", "# 架构\n");
        write(&root, "App/Inc/app_config.h", "/* version */\n#define FW_VERSION_STR        \"2.1.0-rc30\"\n");
        write(&root, "App/Src/app.c", "int main(void){return 0;}\n");
        write(&root, "tools/pc_host/README.md", "# Host\n");
        write(&root, "tools/pc_host/src/lib/params.ts", "export const params = {};\n");
        write(&root, "tools/tune/tune_rc16.py", "print('tune')\n");
        write(&root, "MDK-ARM/demo.uvprojx", "<Project/>");
        let s = scan_project(&root).unwrap();
        let status = s.highlights.iter().find(|h| h.starts_with("源码状态")).expect("version status highlight missing");
        assert!(status.contains("2.1.0-rc30") && status.contains("FW_VERSION_STR"), "status={status}");
        assert!(s.highlights.iter().any(|h| h.starts_with("实机安全约定") && h.contains("必须先问用户")), "safety hint missing: {:?}", s.highlights);
        assert!(s.highlights.iter().any(|h| h.starts_with("关键入口") && h.contains("App/Inc/app_config.h") && h.contains("tools/tune/tune_rc16.py")), "entry links missing: {:?}", s.highlights);
        assert!(s.highlights.iter().any(|h| h.starts_with("README 首行") && h.contains("未同步当前固件版本")), "stale readme title should be disclosed: {:?}", s.highlights);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn unwraps_single_wrapper_reports_empty_and_customizes_real_gd32_project_card() {
        let base = fixture("wrapper-empty-gd32");
        let inner = base.join("wrap").join("real_project"); fs::create_dir_all(inner.join("src")).unwrap();
        write(&inner, "README.md", "# Wrapped Demo\n");
        write(&inner, "src/main.c", "int main(void){return 0;}\n");
        write(&inner, "CMakeLists.txt", "cmake_minimum_required(VERSION 3.16)\nproject(wrapped)\n");
        let s = scan_project(&base.join("wrap")).unwrap();
        assert_eq!(s.name, "real_project");
        assert!(s.root.ends_with("real_project"), "wrapper should resolve to actual source root: {}", s.root);
        assert!(s.highlights.iter().any(|h| h.contains("包装目录")), "wrapped root should be disclosed: {:?}", s.highlights);
        assert!(s.capabilities.iter().any(|c| c == "cmake"));

        let empty = base.join("empty_wrapper"); fs::create_dir_all(empty.join("empty_inner")).unwrap();
        let e = scan_project(&empty).unwrap();
        assert_eq!(e.kind, "空工程目录（未发现源码）");
        assert!(e.warnings.iter().any(|w| w.contains("目录为空")), "empty directory warning missing: {:?}", e.warnings);
        assert!(e.highlights.is_empty());

        let gd32 = Path::new(r"F:\Project\26H\gd32f407_ball_balance");
        if gd32.is_dir() {
            let g = scan_project(gd32).unwrap();
            assert_eq!(g.kind, "GD32 嵌入式工程", "caps={:?}", g.capabilities);
            for cap in ["gd32", "gd32f407", "keil-mdk", "git", "firmware-artifacts"] {
                assert!(g.capabilities.iter().any(|c| c == cap), "real GD32 card should detect {cap}: {:?}", g.capabilities);
            }
            assert!(g.highlights.iter().any(|h| h.contains("GD32F407")), "GD32 highlight missing: {:?}", g.highlights);
            assert!(g.highlights.iter().any(|h| h.contains("Keil MDK-ARM")), "build highlight missing: {:?}", g.highlights);
            assert!(g.highlights.iter().any(|h| h.contains("模块/外设线索")), "module clues missing: {:?}", g.highlights);
            assert!(g.highlights.iter().any(|h| h.starts_with("源码状态") && h.contains("固件版本")), "firmware version highlight missing: {:?}", g.highlights);
            assert!(g.highlights.iter().any(|h| h.starts_with("实机安全约定")), "safety highlight missing: {:?}", g.highlights);
            assert!(g.highlights.iter().any(|h| h.starts_with("关键入口")), "entry links missing: {:?}", g.highlights);
            assert!(g.docs.iter().any(|d| d == "ARCHITECTURE.md") && g.docs.iter().any(|d| d == "HANDOFF.md"), "project docs missing: {:?}", g.docs);
        }
        let empty_desktop = Path::new(r"C:\Users\Administrator\Desktop\gd32f407_ball_balance");
        if empty_desktop.is_dir() && walk_project(empty_desktop, 3).is_empty() {
            let ed = scan_project(empty_desktop).unwrap();
            assert_eq!(ed.kind, "空工程目录（未发现源码）");
            assert!(ed.warnings.iter().any(|w| w.contains("目录为空")));
        }
        fs::remove_dir_all(&base).ok();
    }
}
