/* 无头工具宿主（P2-3）：给 MCP server / CI 用，不启动 Electron UI。
 * 复用与桌面端相同的工具层、项目识别、构建/串口/探针/RTT，保证 CI 与人工操作跑的是同一套判定。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createProjectStore } = require('./project.cjs');
const { createBuilder } = require('./builder.cjs');
const { createSerial } = require('./serial.cjs');
const { createProbe } = require('./probe.cjs');
const { createRtt } = require('./rtt.cjs');
const { createSkills } = require('./skills.cjs');
const { createMemoryStore } = require('./memory.cjs');
const { createTools } = require('./tools.cjs');

function createHeadlessHost(opts = {}) {
  const projectDir = path.resolve(String(opts.projectDir || process.cwd()));
  if (!fs.existsSync(projectDir)) throw new Error(`工程目录不存在：${projectDir}`);
  const userDataDir = path.resolve(String(opts.userDataDir || path.join(os.homedir(), '.kittybro-mcp')));
  fs.mkdirSync(userDataDir, { recursive: true });
  const projectStore = createProjectStore(() => userDataDir);
  const opened = projectStore.open(projectDir);
  if (!opened) throw new Error(`无法识别/打开工程：${projectDir}`);

  const serial = createSerial({ getUserDataPath: () => userDataDir });
  const probe = createProbe({ getProject: () => projectStore.getCurrent(), projectStore, onStatus: () => {} });
  const rtt = createRtt({ getProject: () => projectStore.getCurrent(), probe });
  const builder = createBuilder({ onOutput: () => {}, onStatus: () => {} });
  const skills = createSkills({
    templatesDir: path.join(__dirname, 'templates'),
    getProjectDir: () => { try { const p = projectStore.getCurrent(); return p ? p.dir : ''; } catch (_e) { return ''; } },
    getDisabled: () => new Set(),
    getPluginSkillDirs: () => [],
  });
  const projectMemory = createMemoryStore({ getUserDataPath: () => userDataDir });
  const tools = createTools({
    getProject: () => projectStore.getCurrent(),
    projectStore,
    builder,
    serial,
    skills,
    probe,
    rtt,
    projectMemory,
    askUser: async () => ({ ok: false, error: 'MCP server 不支持交互提问' }),
    updatePlan: async () => ({ ok: true }),
    runSubagent: async () => ({ ok: false, error: 'MCP server 不支持子代理' }),
    cloneAndOpenProject: async () => ({ ok: false, error: 'MCP server 不支持克隆工程' }),
    mcp: null,
    getUserDataPath: () => userDataDir,
  });

  return {
    projectDir,
    userDataDir,
    projectStore,
    tools,
    serial,
    probe,
    rtt,
    async dispose() {
      try { tools.dispose(); } catch (_e) { /* ignore */ }
      try { await serial.close(); } catch (_e) { /* ignore */ }
      try { await probe.stop(); } catch (_e) { /* ignore */ }
    },
  };
}

module.exports = { createHeadlessHost };
