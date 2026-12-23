/* Git / GitHub 专用工具：结构化状态、diff、提交、克隆仓库。
 * 比直接 run_command git 更省 token，并且不会把大量原始输出灌进上下文。 */
const gitLib = require('./git.cjs');

function createGitTools(deps) {
  const { getProject, cloneAndOpenProject } = deps || {};

  function requireProject() {
    const p = getProject ? getProject() : null;
    if (!p) throw new Error('尚未打开工程：请先在界面导入本地工程或克隆 Git 仓库。');
    return p;
  }

  return [
    {
      name: 'git_status',
      description: '查看当前工程的 Git 状态（结构化）：分支/上游 ahead/behind、暂存/修改/未跟踪/冲突文件、最近提交、远程与 GitHub 仓库识别、tag、stash、merge/rebase 状态、gh CLI 是否可用。何时用：修改代码前确认工作区是否干净、用户问分支/提交/改了什么、准备提交或排查 Git 状态时。前提：工程是 Git 仓库（无 .git 时该工具会自动隐藏）。只读。',
      inputSchema: { type: 'object', properties: {} },
      risk: 'low',
      handler: async () => {
        const p = requireProject();
        return gitLib.getStatus(p.dir);
      },
    },
    {
      name: 'git_diff',
      description: '读取结构化 Git diff（stat 文件列表 + 截断后的补丁），避免把超长原始 diff 灌满上下文。target：working=未暂存改动（默认）、staged=已暂存、all=相对 HEAD 的工作区全部改动、last=最近一次提交 HEAD~1..HEAD，也可传合法提交/分支引用。可指定 path 只看某文件，max_lines 默认 500。何时用：审查改动、确认自己改了什么、排查回归、写提交说明前；只读。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'working（默认）/ staged / all / last / 合法提交或分支引用' },
          path: { type: 'string', description: '可选：只看某个相对路径的 diff' },
          max_lines: { type: 'number', description: '补丁最多返回行数 20~1500，默认 500' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        return gitLib.getDiff(p.dir, a || {});
      },
    },
    {
      name: 'git_commit',
      description: '把改动提交到本地 Git 仓库（高风险，安全模式会弹审批）：可指定 files 只暂存并提交这些文件，或 all=true 暂存全部改动；不传则只提交已暂存内容。不会 push，也不会创建 PR。何时用：用户明确要求提交/保存版本/记录已验证改动时；提交前先用 git_status/git_diff 确认只包含预期改动，提交信息说明改了什么与验证结果。不要自动提交用户未要求的改动。',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string', description: '提交信息（建议首行简短摘要，可附验证结果）' },
          files: { type: 'array', items: { type: 'string' }, description: '可选：只暂存/提交这些相对仓库根目录的文件' },
          all: { type: 'boolean', description: 'true 时执行 git add -A 暂存全部改动（谨慎）' },
          dry_run: { type: 'boolean', description: 'true 只预览将要提交的状态，不实际暂存/提交' },
        },
        required: ['message'],
      },
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        return gitLib.commit(p.dir, a || {});
      },
    },
    {
      name: 'git_clone',
      description: '克隆一个 Git/GitHub 仓库到本机工作区并导入为当前工程（支持 https://、ssh://、git@host:owner/repo、file:// 或本地绝对路径）。克隆完成后会自动识别嵌入式工程类型/工具链并打开。何时用：用户给出 Git 仓库地址要求拉取/分析/修改项目时；默认克隆到 文档/KittyBroProjects/<仓库名>，可用 name 指定目录名。高风险（下载并写入磁盘）需审批。',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Git 仓库地址，如 https://github.com/user/repo.git' },
          name: { type: 'string', description: '可选：本地目录名（默认取仓库名）' },
        },
        required: ['url'],
      },
      risk: 'medium',
      handler: async (a) => {
        if (typeof cloneAndOpenProject !== 'function') throw new Error('当前运行环境不支持克隆仓库（缺少 cloneAndOpenProject）');
        return await cloneAndOpenProject({ url: a && a.url, name: a && a.name });
      },
    },
  ];
}

module.exports = { createGitTools };
