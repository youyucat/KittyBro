/* Compatibility registry for legacy KittyBro static tools.
 * Loads previous tool factories with a real legacy project store and explicit
 * "not available" stubs for hardware/build adapters that have not been ported.
 */
const os = require("os");
const path = require("path");
const { createProjectStore } = require("./project.cjs");
const { createEmbeddedTools } = require("./tools-embedded.cjs");
const { createDeepTools } = require("./tools-deep.cjs");

const HARDWARE_UNAVAILABLE = {
  diagnose_build: "旧版构建运行器尚未接入；请使用对话内 /build 面板或在 Tauri Core 配置受管构建器",
  register_read: "探针/寄存器在线读取后端尚未接入（仅静态工具可用）",
};

const builderStub = {
  isRunning: () => false,
  waitDone: async () => {},
  start: () => ({ started: false, error: "旧版构建运行器尚未接入 Tauri Core；请使用对话内 /build 面板" }),
  state: () => ({ lastResult: null, log: [] }),
};
const serialStub = { recent: () => [], list: async () => [], isOpen: () => false };
const probeStub = null;

function createRegistry(root) {
  const storeDir = path.join(os.tmpdir(), "kittybro-legacy-project-store");
  const store = createProjectStore(() => storeDir);
  store.open(root);
  const deps = {
    getProject: () => store.getCurrent(),
    projectStore: store,
    builder: builderStub,
    serial: serialStub,
    skills: { list: () => [] },
    getUserDataPath: () => storeDir,
    probe: probeStub,
  };
  const defs = [...createEmbeddedTools(deps), ...createDeepTools(deps)];
  return { store, defs };
}

function listTools(root) {
  const { defs } = createRegistry(root);
  return defs.map((d) => ({
    name: d.name,
    description: d.description || "",
    risk: d.risk || "read-only",
    inputSchema: d.inputSchema || { type: "object", properties: {} },
    source: "legacy-kittybro-beta.1",
    available: !HARDWARE_UNAVAILABLE[d.name],
    unavailableReason: HARDWARE_UNAVAILABLE[d.name] || null,
  }));
}

async function callTool(root, name, args) {
  const { defs } = createRegistry(root);
  const def = defs.find((d) => d.name === name);
  if (!def) throw new Error(`前版静态工具不存在：${name}`);
  if (HARDWARE_UNAVAILABLE[name]) throw new Error(HARDWARE_UNAVAILABLE[name]);
  const result = await def.handler(args || {});
  return result === undefined ? { ok: true } : result;
}

module.exports = { listTools, callTool, HARDWARE_UNAVAILABLE };
