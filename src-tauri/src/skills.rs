use std::path::{Path, PathBuf};

pub const TEAM_SKILLS: &[(&str, &str)] = &[
    ("kittybro-task-clarify", include_str!("../../skills/kittybro-task-clarify/SKILL.md")),
    ("kittybro-delegation-contract", include_str!("../../skills/kittybro-delegation-contract/SKILL.md")),
    ("kittybro-evidence-verify", include_str!("../../skills/kittybro-evidence-verify/SKILL.md")),
    ("kittybro-completion-report", include_str!("../../skills/kittybro-completion-report/SKILL.md")),
];

/// Install bundled skills into `<data_dir>/skills/team-kittybro/`.
/// Skills follow the Agent Skills layout: one directory per skill with SKILL.md
/// frontmatter (`name` + `description`) and progressive-disclosure body.
pub fn install(data_dir: &Path) -> Result<PathBuf, String> {
    let root = data_dir.join("skills").join("team-kittybro");
    for (name, body) in TEAM_SKILLS {
        let dir = root.join(name);
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建 skill 目录失败：{e}"))?;
        let path = dir.join("SKILL.md");
        let needs_write = std::fs::read_to_string(&path).map(|old| old != *body).unwrap_or(true);
        if needs_write {
            std::fs::write(&path, body).map_err(|e| format!("写入 skill 失败：{e}"))?;
        }
    }
    Ok(root)
}

pub fn manager_brief(data_dir: &Path) -> String {
    let root = crate::clean_path(&data_dir.join("skills").join("team-kittybro"));
    format!(
        "【KittyBro 团队协作技能】技能目录：{root}\n开始前请用文件/终端工具读取：{root}\\kittybro-task-clarify\\SKILL.md、{root}\\kittybro-delegation-contract\\SKILL.md、{root}\\kittybro-evidence-verify\\SKILL.md、{root}\\kittybro-completion-report\\SKILL.md（按需读取，不要等读完才行动）。\n最小协议：①先复述目标/范围/验收，区分已知/假设/未知；只在阻塞性歧义时向用户问 1–3 个高价值问题（每个说明原因与默认选项）。②只叫必要岗位，派工写清目标/上下文/岗位权限/输入/输出格式/验收/禁止事项/升级条件；多步骤高风险用 propose，等用户批准，不绕过。③成员提问/阻塞优先处理；收到回传核验证据，不把人说的完成当独立验证。④汇总按结论/调度/证据/核验状态/待决事项，不虚报执行或验证。"
    )
}

pub fn worker_brief(data_dir: &Path) -> String {
    let root = crate::clean_path(&data_dir.join("skills").join("team-kittybro"));
    format!(
        "【KittyBro 团队协作技能】技能目录：{root}\n请按需读取：{root}\\kittybro-task-clarify\\SKILL.md、{root}\\kittybro-evidence-verify\\SKILL.md、{root}\\kittybro-completion-report\\SKILL.md。\n最小协议：①收到派工先在内部复述目标/交付物/验收/边界与默认假设；遇到阻塞性歧义、冲突或缺输入，用 `kittybro-agent progress ... --kind question --text \"复述…需要澄清…\"` 向任务群聊提问，Core 会投递给总管；非阻塞假设写入自己的专属会话并继续。②只做本岗位任务，不越权改别人范围，不把猜测当事实；技术声称必须核对实际文件/命令输出/日志，区分已核对/实验观察/推断/未验证假设，不做未执行的构建/测试/烧录却声称结果。③工作记录用 `reply --session <自己的专属会话>`；关键进度/阻塞/结果用 `progress --session <任务群聊>`；最后用 `done --outcome` 报告，summary 包含结果/已完成/证据与产物/检查/未完成风险/下一步，未完成如实写。"
    )
}
