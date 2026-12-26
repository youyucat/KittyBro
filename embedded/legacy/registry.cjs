/* Compatibility registry for legacy KittyBro static tools.
 * Loads previous tool factories with a real legacy project store and explicit
 * "not available" stubs for hardware/build adapters that have not been ported.
 */
const os = require("os");
const path = require("path");
const fs = require("fs");
const { createProjectStore } = require("./project.cjs");
const { createEmbeddedTools } = require("./tools-embedded.cjs");
const { createDeepTools } = require("./tools-deep.cjs");
const { createToolchainTools } = require("./tools-toolchain.cjs");
const { createFirmwareTools } = require("./tools-firmware.cjs");
const { createBuildTools } = require("./tools-build.cjs");
const { createSemanticTools } = require("./tools-semantic.cjs");
const { SerialPort } = require(path.join(__dirname, "..", "vendor", "node_modules", "serialport"));

const HARDWARE_UNAVAILABLE = {
  diagnose_build: "旧版构建运行器尚未接入；请使用对话内 /build 面板或在 Tauri Core 配置受管构建器",
  register_read: "探针/寄存器在线读取后端尚未接入（仅静态工具可用）",
  flash_firmware: "旧版构建/烧录运行器尚未接入 Tauri Core；请使用对话内 /flash 面板确认烧录命令",
  ioc_apply: "写入型 CubeMX 事务尚未接入受管 worktree 与备份链；当前仅开放只读 ioc_inspect / ioc_plan",
  ioc_restore: "写入型 CubeMX 回滚尚未接入受管 worktree；当前仅开放只读 ioc_inspect / ioc_plan",
  facts_write: "写入型构建事实缓存尚未接入受管 worktree；请使用只读 build_plan / facts_read",
};

const builderStub = {
  isRunning: () => false,
  waitDone: async () => {},
  start: () => ({ started: false, error: "旧版构建运行器尚未接入 Tauri Core；请使用对话内 /build 面板" }),
  state: () => ({ lastResult: null, log: [] }),
};
const serialStub = {
  recent: () => [],
  isOpen: () => false,
  list: async () => {
    try { return await SerialPort.list(); } catch { return []; }
  },
};
const probeStub = null;
const lightStore = { refreshArtifacts: () => [], updateCurrent: () => null, getCurrent: () => null };

function createDefs(deps) {
  return [
    ...createEmbeddedTools(deps),
    ...createDeepTools(deps),
    ...createToolchainTools(deps),
    ...createFirmwareTools(deps),
    ...createBuildTools(deps),
    ...createSemanticTools(deps),
  ];
}

const registryCache = new Map();
const REGISTRY_CACHE_TTL_MS = 60 * 1000;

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
  return { store, defs: createDefs(deps) };
}

function getRegistry(root) {
  const resolved = path.resolve(root);
  const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  const now = Date.now();
  const hit = registryCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < REGISTRY_CACHE_TTL_MS) return hit.registry;
  const registry = createRegistry(root);
  registryCache.set(key, { at: now, registry });
  return registry;
}

function listTools(root) {
  // 工具目录只依赖静态工厂元数据，不需要打开工程或探测工具链。
  const defs = createDefs({ getProject: () => null, projectStore: lightStore, builder: builderStub, serial: serialStub, skills: { list: () => [] }, getUserDataPath: () => path.join(os.tmpdir(), "kittybro-legacy-project-store"), probe: probeStub });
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
  const { defs } = getRegistry(root);
  const def = defs.find((d) => d.name === name);
  if (!def) throw new Error(`前版静态工具不存在：${name}`);
  if (HARDWARE_UNAVAILABLE[name]) throw new Error(HARDWARE_UNAVAILABLE[name]);
  const cacheFile = path.join(os.tmpdir(), "kittybro-legacy-project-store", "toolchain-doctor-cache.json");
  const forceRefresh = !!(args && args.refresh === true);
  if (name === "toolchain_doctor" && !forceRefresh) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      const age = Date.now() - Number(cached.cachedAt || 0);
      if (cached.root === root && age >= 0 && age < 10 * 60 * 1000) return { ...cached.result, _cache: { hit: true, ageMs: age, ttlMs: 10 * 60 * 1000 } };
    } catch { /* no cache yet */ }
  }
  const result = await def.handler(args || {});
  if (name === "toolchain_doctor") {
    try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify({ cachedAt: Date.now(), root, result })); } catch { /* cache is best-effort */ }
  }
  return result === undefined ? { ok: true } : result;
}

module.exports = { listTools, callTool, HARDWARE_UNAVAILABLE };
