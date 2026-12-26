#!/usr/bin/env node
/* KittyBro embedded static-analysis sidecar.
 * Restores pure Node analysis modules from the previous KittyBro beta without
 * exposing any legacy IPC, process-spawning or device-access code.
 * Protocol: node kittybro-embedded.cjs <command> --json '<json args>'
 */
const fs = require("fs");
const path = require("path");
const legacy = path.join(__dirname, "legacy");
const chips = require(path.join(legacy, "chips.cjs"));
const fault = require(path.join(legacy, "fault.cjs"));
const calc = require(path.join(legacy, "calc.cjs"));
const staticcheck = require(path.join(legacy, "staticcheck.cjs"));
const boardconfig = require(path.join(legacy, "boardconfig.cjs"));
const elf = require(path.join(legacy, "elf.cjs"));
const svd = require(path.join(legacy, "svd.cjs"));
const builddiag = require(path.join(legacy, "builddiag.cjs"));
const { spawn } = require("child_process");

const commands = ["status", "project-context", "build-diagnose", "parse-build-log", "legacy-tools-list", "legacy-tool-call", "chips-lookup", "fault-decode", "calc", "ioc-parse", "staticcheck", "elf-inspect", "svd-lookup"];
function fail(message) {
  const err = new Error(message);
  err.isUserError = true;
  throw err;
}
function resolveFile(file) {
  if (!file || typeof file !== "string") fail("需要文件路径参数");
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) fail(`文件不存在：${resolved}`);
  return resolved;
}
function walkSources(root, out) {
  const skip = new Set([".git", "node_modules", "third_party", "build", "build-host", "build_heavy_c", "dist", "target", ".kittybro-data"]);
  const exts = new Set([".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".inl"]);
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!skip.has(entry.name) && !entry.name.startsWith(".")) stack.push(path.join(dir, entry.name));
      } else if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase()) && !entry.name.endsWith(".min.js")) {
        out.push(path.join(dir, entry.name));
        if (out.length >= 4000) return;
      }
    }
  }
}
function findEmbeddedFiles(root, maxEntries) {
  const found = [];
  const skip = new Set([".git", "node_modules", "third_party", "dist", "target", ".kittybro-data", "apps", "components", "Drivers", "Middlewares", "framework"]);
  const stack = [{ dir: root, depth: 0 }];
  let seen = 0;
  while (stack.length && seen < maxEntries) {
    const { dir, depth } = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      seen++;
      if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".elf") || lower.endsWith(".axf")) found.push(path.join(dir, entry.name));
      } else if (entry.isDirectory() && depth < 3 && !skip.has(entry.name) && !entry.name.startsWith(".")) {
        stack.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
      }
    }
  }
  return found;
}
async function run(command, payload) {
  switch (command) {
    case "status":
      return {
        ok: true, engine: "kittybro-embedded-sidecar", version: "0.1.0", node: process.version,
        commands, chipFamilies: chips.CHIPS.length, chipEntries: chips.CHIPS.length,
        staticRules: staticcheck.DEFAULT_RULES.length, modules: ["chips", "svd", "elf", "fault", "calc", "staticcheck", "boardconfig"],
        note: "本地静态分析 sidecar；不加载前版 IPC、不启动烧录/探针/串口进程。",
      };
    case "project-context": {
      const root = path.resolve(String(payload.root || ""));
      if (!payload.root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail("project-context 需要存在的工程目录 root");
      const top = fs.readdirSync(root, { withFileTypes: true });
      let iocFile = top.find((e) => e.isFile() && e.name.toLowerCase().endsWith(".ioc"))?.name;
      if (!iocFile) {
        for (const e of top) {
          if (e.isDirectory() && !["build", "build-host", "build_heavy_c", "third_party", "node_modules", ".git"].includes(e.name)) {
            const sub = fs.readdirSync(path.join(root, e.name), { withFileTypes: true });
            const hit = sub.find((x) => x.isFile() && x.name.toLowerCase().endsWith(".ioc"));
            if (hit) { iocFile = path.join(e.name, hit.name); break; }
          }
        }
      }
      let ioc = null, chip = null;
      if (iocFile) {
        const parsed = boardconfig.parseIoc(fs.readFileSync(path.join(root, iocFile), "utf8"), iocFile);
        ioc = { file: iocFile, mcu: parsed.mcu || null, family: parsed.family || null, pinCount: parsed.pin_count || 0, ipCount: parsed.ip_count || 0 };
        if (parsed.mcu) {
          const entry = chips.lookup(parsed.mcu);
          if (entry) chip = chips.toPublic(entry, parsed.mcu);
        }
      }
      const files = [];
      walkSources(root, files);
      const staticResult = staticcheck.scanProject(files.map((absPath) => ({ absPath, relPath: path.relative(root, absPath).replace(/\\/g, "/") })), { max_findings: 12 });
      const elfs = [];
      for (const file of findEmbeddedFiles(root, 2500).slice(0, 3)) {
        try {
          const parsed = elf.readElf(file);
          if (parsed && !parsed.error && parsed.ok !== false) {
            elfs.push({ file: path.relative(root, file).replace(/\\/g, "/"), bits: parsed.bits, machine: elf.machineName(parsed.machine), entry: "0x" + (parsed.entry >>> 0).toString(16).toUpperCase(), sectionCount: (parsed.sections || []).filter((s) => s.name).length, symbolCount: (parsed.symbols || []).length });
          }
        } catch { /* ignore unreadable artifact */ }
      }
      let project = null;
      const rootCmake = fs.existsSync(path.join(root, "CMakeLists.txt")) ? fs.readFileSync(path.join(root, "CMakeLists.txt"), "utf8") : "";
      const rootIsIdf = ["sdkconfig", "sdkconfig.defaults"].some((f) => fs.existsSync(path.join(root, f))) || /IDF_PATH|idf\.cmake|project\.cmake/.test(rootCmake);
      const espWorkspace = [];
      if (!rootIsIdf) {
        for (const e of top) {
          if (!e.isDirectory() || e.name.startsWith(".") || ["build", "node_modules", "target", "managed_components", "components"].includes(e.name)) continue;
          const child = path.join(root, e.name);
          if (fs.existsSync(path.join(child, "CMakeLists.txt")) && (fs.existsSync(path.join(child, "sdkconfig")) || fs.existsSync(path.join(child, "sdkconfig.defaults")))) espWorkspace.push(e.name);
        }
        espWorkspace.sort();
      }
      if (espWorkspace.length > 0) {
        const targets = {};
        for (const name of espWorkspace) {
          const sdk = path.join(root, name, "sdkconfig");
          if (!fs.existsSync(sdk)) continue;
          const text = fs.readFileSync(sdk, "utf8");
          const hit = text.match(/^CONFIG_IDF_TARGET="([^"]+)"/m);
          if (hit) targets[hit[1]] = (targets[hit[1]] || 0) + 1;
        }
        const target = Object.keys(targets).sort((a, b) => targets[b] - targets[a])[0] || "";
        const pretty = target.replace(/^esp/i, "ESP").replace(/^ESP32([a-z0-9].*)$/i, "ESP32-$1").toUpperCase();
        project = { kind: "esp-idf-workspace", kindLabel: "ESP-IDF 工作区（多工程）", mcu: target ? pretty : null, board: null, framework: "ESP-IDF", buildCommand: "idf.py -C <子工程> build", flashCommand: "", workspace: { root, subprojects: espWorkspace, target: target || null, note: "检测到多个独立 ESP-IDF 工程；请选择子工程（.vscode/settings.json 中 idf.espIdfPathWin 可作为环境线索）。" } };
      } else {
        try {
          const detected = require(path.join(legacy, "project.cjs")).detectProject(root);
          project = { kind: detected.kind || "unknown", kindLabel: detected.kindLabel || detected.kind || "未知工程", mcu: detected.mcu || null, board: detected.board || null, framework: detected.framework || null, buildCommand: detected.buildCommand || "", flashCommand: detected.flashCommand || "", serial: detected.serial || null };
        } catch (error) { project = { error: String(error && error.message ? error.message : error) }; }
      }
      return { ok: true, root, project, ioc, chip, elfs, staticcheck: { scannedFiles: staticResult.scanned_files, totalFindings: staticResult.total_findings, topFindings: staticResult.findings.slice(0, 6).map((f) => ({ severity: f.severity, rule: f.rule, file: f.file, line: f.line, message: f.message })), countsByRule: staticResult.counts_by_rule, note: staticResult.note } };
    }
    case "build-diagnose": {
      const root = path.resolve(String(payload.root || ""));
      if (!payload.root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail("build-diagnose 需要存在的工程目录 root");
      const registry = require(path.join(legacy, "registry.cjs"));
      let command = String(payload.command || "").trim();
      if (!command) {
        const plan = await registry.callTool(root, "build_plan", {});
        command = String(plan?.plan?.command || "").trim();
        if (!command) fail("无法从工程配置推断构建命令；请传 command（例如 gcc -c src/main.c）");
      }
      const timeoutMs = Math.min(300000, Math.max(5000, Number(payload.timeoutMs) || 120000));
      const started = Date.now();
      const runResult = await new Promise((resolve) => {
        let out = [], err = [], outBytes = 0, errBytes = 0;
        let timedOut = false, spawnError = null, settled = false;
        let child;
        try {
          child = spawn(command, { cwd: root, shell: true, windowsHide: true, env: process.env });
        } catch (error) { resolve({ code: null, signal: null, timedOut: false, spawnError: error, stdout: "", stderr: "" }); return; }
        const cap = 3 * 1024 * 1024;
        const timer = setTimeout(() => {
          timedOut = true;
          try {
            if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
            else child.kill("SIGKILL");
          } catch { /* process may already be gone */ }
        }, timeoutMs);
        const finish = (code, signal) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ code, signal, timedOut, spawnError, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }); };
        child.stdout?.on("data", (chunk) => { if (outBytes < cap) { const part = outBytes + chunk.length > cap ? chunk.subarray(0, cap - outBytes) : chunk; out.push(part); outBytes += part.length; } });
        child.stderr?.on("data", (chunk) => { if (errBytes < cap) { const part = errBytes + chunk.length > cap ? chunk.subarray(0, cap - errBytes) : chunk; err.push(part); errBytes += part.length; } });
        child.on("error", (error) => { spawnError = error; if (!child.pid) finish(null, null); });
        child.on("close", (code, signal) => finish(code, signal));
      });
      const lines = `${runResult.stdout}\n${runResult.stderr}`.split(/\r?\n/);
      const parsed = builddiag.parseBuildLog(lines);
      const hints = {
        "missing-header": "核对头文件路径（include dirs）、宏守卫与依赖是否安装；构建计划里的编译参数可作为线索。",
        "undefined-symbol": "查找定义是否存在、库是否链接、C/C++ ABI/链接规格是否一致、弱符号/裁剪配置是否正确。",
        "multiple-definition": "把定义移入单一编译单元，头文件只保留声明，或检查重复加入的源文件。",
        "linker-overflow": "优先检查链接脚本内存区域、最大栈/堆、优化等级与是否误入大对象；下一步用 linker_audit / analyze_memory。",
        "env": "先修复工具链 PATH、环境变量、CMake 包或 Python 依赖；用 toolchain_doctor 查看本机可用工具链。",
        "syntax": "按首个错误的文件:行号修复语法/括号/分号问题，再重跑构建。",
        "type": "检查类型、声明、原型与包含关系；优先修第一个类型错误。",
        "other": "查看 error 的文件/行号与 outputTail；必要时先只编译单个翻译单元。",
      };
      const maxErrors = Math.min(20, Math.max(1, Number(payload.maxErrors) || 8));
      const maxWarnings = Math.min(10, Math.max(0, Number(payload.maxWarnings) || 3));
      const errors = parsed.errors.slice(0, maxErrors).map((e) => ({ severity: e.severity, category: e.category, message: e.message, ...(e.file ? { file: e.file } : {}), ...(e.line !== undefined ? { line: e.line } : {}), ...(e.column !== undefined ? { column: e.column } : {}), ...(e.code ? { code: e.code } : {}), hint: hints[e.category] || hints.other }));
      const warnings = parsed.warnings.slice(0, maxWarnings).map((w) => ({ message: w.message, ...(w.file ? { file: w.file } : {}), ...(w.line !== undefined ? { line: w.line } : {}), ...(w.code ? { code: w.code } : {}) }));
      const buildPassed = runResult.code === 0 && !runResult.timedOut && !runResult.spawnError;
      const summary = {
        errorCount: parsed.error_count, warningCount: parsed.warning_count, categories: parsed.categories,
        envIssues: parsed.envIssues.slice(0, 5),
        undefinedSymbols: [...new Set(parsed.undefinedSymbols || [])].slice(0, 10),
        multipleDefinitions: [...new Set(parsed.multipleDefinitions || [])].slice(0, 10),
        regionOverflows: (parsed.regionOverflows || []).slice(0, 10),
      };
      let next = "";
      if (!buildPassed) {
        if (runResult.spawnError) next = `启动构建失败：${runResult.spawnError.message || runResult.spawnError}`;
        else if (runResult.timedOut) next = `构建超时 ${timeoutMs}ms 已被终止；可提高 timeoutMs（上限 300000）或先单独构建受影响目标。`;
        else if (summary.regionOverflows.length) next = "内存区域溢出：核对链接脚本与 map，用 linker_audit / analyze_memory 深度定位。";
        else if (summary.undefinedSymbols.length) next = "存在未定义符号：核对实现、源文件加入构建、链接库、C/C++ 链接规格与 weak/裁剪配置。";
        else if (summary.envIssues.length) next = "存在环境类错误：先用 toolchain_doctor / build_plan 修工具链、PATH 或依赖。";
        else if (errors.length) next = "先修复 errors[0] 指向的第一个编译问题再重跑 build-diagnose；不要同时改无关代码。";
        else next = "退出码非 0 但未匹配到已知编译器格式；查看 outputTail 并用更窄的单文件编译命令重试。";
      }
      let clusters = [];
      let firstCause = null;
      try {
        const grouped = builddiag.clusterDiagnostics(parsed, []);
        clusters = (grouped.groups || []).slice(0, 4).map((g) => ({ kind: g.kind, key: g.key, count: g.count, ...(g.bytes ? { bytes: g.bytes } : {}), ...(g.advice ? { advice: g.advice } : {}) }));
        firstCause = grouped.first_cause ? { kind: grouped.first_cause.kind, key: grouped.first_cause.key, count: grouped.first_cause.count, ...(grouped.first_cause.advice ? { advice: grouped.first_cause.advice } : {}) } : null;
      } catch { /* clustering is best-effort */ }
      return {
        ok: true, buildPassed, exitCode: runResult.code, signal: runResult.signal || null, timedOut: runResult.timedOut,
        ...(runResult.spawnError ? { spawnError: String(runResult.spawnError.message || runResult.spawnError) } : {}),
        durationMs: Date.now() - started, command, summary, errors,
        ...(firstCause ? { firstCause } : {}),
        ...(clusters.length ? { clusters } : {}),
        ...(warnings.length ? { warnings } : {}),
        ...(parsed.notes?.length ? { notesCount: parsed.notes.length } : {}),
        outputTail: lines.map((x) => x.trimEnd()).filter(Boolean).slice(-10).map((x) => x.slice(0, 300)),
        ...(next ? { next } : {}),
      };
    }
    case "parse-build-log": {
      const text = String(payload.text || "");
      const parsed = builddiag.parseBuildLog(text.split(/\r?\n/));
      const maxErrors = Math.min(20, Math.max(1, Number(payload.maxErrors) || 6));
      const errors = parsed.errors.slice(0, maxErrors).map((e) => ({ category: e.category, message: e.message, ...(e.file ? { file: e.file } : {}), ...(e.line !== undefined ? { line: e.line } : {}), ...(e.code ? { code: e.code } : {}) }));
      return {
        ok: true,
        summary: { errorCount: parsed.error_count, warningCount: parsed.warning_count, categories: parsed.categories, envIssues: parsed.envIssues.slice(0, 5), undefinedSymbols: [...new Set(parsed.undefinedSymbols || [])].slice(0, 10), multipleDefinitions: [...new Set(parsed.multipleDefinitions || [])].slice(0, 10), regionOverflows: (parsed.regionOverflows || []).slice(0, 10) },
        errors,
        next: !errors.length ? "未从现有输出中识别出结构化编译器错误；请查看原始输出末尾。" : errors[0].category === "env" ? "先修复工具链/PATH/依赖环境，再重跑构建。" : errors[0].category === "linker-overflow" ? "优先检查链接脚本、内存区域与栈/堆大小。" : "按 errors[0] 的文件与行号先修复第一个问题。",
      };
    }
    case "legacy-tools-list": {
      const root = path.resolve(String(payload.root || ""));
      if (!payload.root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail("legacy-tools-list 需要存在的工程目录 root");
      const registry = require(path.join(legacy, "registry.cjs"));
      const all = registry.listTools(root);
      const full = payload.full === true;
      const tools = full ? all : all.map((t) => {
        const props = Object.keys(t.inputSchema?.properties || {});
        const desc = String(t.description || "").replace(/\s+/g, " ").trim();
        return { name: t.name, risk: t.risk, available: t.available, ...(t.unavailableReason ? { unavailableReason: t.unavailableReason } : {}), summary: desc.slice(0, 150) + (desc.length > 150 ? "…" : ""), args: props, required: Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : [] };
      });
      return { ok: true, root, count: tools.length, tools, ...(full ? {} : { note: "默认精简模式（summary+args+required）；需要完整 inputSchema 请传 full:true。先看 summary，只选择与当前问题直接相关的工具调用。" }) };
    }
    case "legacy-tool-call": {
      const root = path.resolve(String(payload.root || ""));
      if (!payload.root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail("legacy-tool-call 需要存在的工程目录 root");
      const name = String(payload.name || "").trim();
      if (!name) fail("legacy-tool-call 需要工具 name");
      const registry = require(path.join(legacy, "registry.cjs"));
      const result = await registry.callTool(root, name, payload.args || {});
      return { ok: true, tool: name, result };
    }
    case "chips-lookup": {
      const mcu = String(payload.mcu || "").trim();
      if (!mcu) fail("chips-lookup 需要 mcu");
      const entry = chips.lookup(mcu);
      if (!entry) return { ok: true, found: false, query: mcu, supportedFamilies: chips.supportedFamilies() };
      return { ok: true, found: true, query: mcu, chip: chips.toPublic(entry, mcu) };
    }
    case "fault-decode": {
      const registers = payload.registers && typeof payload.registers === "object" ? payload.registers : payload;
      return { ok: true, result: fault.decodeFault(registers) };
    }
    case "calc":
      return { ok: true, result: calc.peripheralCalc(payload) };
    case "ioc-parse": {
      const file = resolveFile(payload.file);
      const parsed = boardconfig.parseIoc(fs.readFileSync(file, "utf8"), file);
      return { ok: true, ioc: parsed };
    }
    case "staticcheck": {
      const root = path.resolve(String(payload.root || ""));
      if (!payload.root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail("staticcheck 需要存在的工程目录 root");
      const files = [];
      walkSources(root, files);
      const result = staticcheck.scanProject(files.map((absPath) => ({ absPath, relPath: path.relative(root, absPath).replace(/\\/g, "/") })), { max_findings: payload.maxFindings || 40 });
      return { ok: true, root, files_considered: files.length, ...result };
    }
    case "elf-inspect": {
      const file = resolveFile(payload.file);
      const parsed = elf.readElf(file);
      if (parsed.ok === false || parsed.error) return { ok: false, error: parsed.error || "ELF 解析失败", file };
      const sections = (parsed.sections || []).filter((s) => s.name).map((s) => ({ name: s.name, type: s.type, addr: "0x" + (s.addr >>> 0).toString(16).toUpperCase(), size: s.size }));
      const top = elf.topSymbols(parsed, Math.min(Math.max(Number(payload.limit) || 20, 1), 200));
      return { ok: true, file, bits: parsed.bits, machine: elf.machineName(parsed.machine), entry: "0x" + (parsed.entry >>> 0).toString(16).toUpperCase(), sectionCount: sections.length, sections, symbolCount: (parsed.symbols || []).length, topSymbols: top };
    }
    case "svd-lookup": {
      const file = resolveFile(payload.file);
      const parsed = svd.loadSvd(file);
      if (parsed && parsed.ok === false) return { ok: false, error: parsed.error || "SVD 解析失败" };
      const result = svd.lookupInSvd(parsed, { peripheral: payload.peripheral, register: payload.register, query: payload.query });
      return { ok: true, file, result };
    }
    default:
      fail(`未知嵌入式命令：${command}；支持：${commands.join(" | ")}`);
  }
}
async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0] || "status";
  if (command === "interactive") { void interactive(); return; }
  let payload = {};
  const jsonIndex = argv.indexOf("--json");
  try {
    if (argv.includes("--stdin")) payload = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
    else if (jsonIndex >= 0) payload = JSON.parse(argv[jsonIndex + 1] || "{}");
    const result = await run(command, payload || {});
    process.stdout.write(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error && error.message ? error.message : error) }));
    process.exitCode = 1;
  }
}

function loadSerialPort() {
  try { return require(path.join(__dirname, "vendor", "node_modules", "serialport")).SerialPort; }
  catch (error) { fail(`串口后端不可用（serialport 加载失败）：${error.message}`); }
}

async function interactive() {
  const readline = require("readline");
  let port = null;
  let cfg = null;
  let receivedBytes = 0;
  const chunks = [];
  let lastError = null;
  let capture = null;
  let lastCapture = null;
  let lastMetaAt = 0;
  let lastMetaBytes = 0;
  let startedAt = null;
  function writeMeta(status, force) {
    if (!capture) return;
    const now = Date.now();
    if (!force && now - lastMetaAt < 1000 && receivedBytes - lastMetaBytes < 4096) return;
    lastMetaAt = now; lastMetaBytes = receivedBytes;
    const meta = { engine: "kittybro-embedded-sidecar", kind: "serial", status: status || (port ? "capturing" : "closed"), port: cfg ? cfg.path : null, baudRate: cfg ? cfg.baudRate : null, dataBits: cfg ? cfg.dataBits : null, stopBits: cfg ? cfg.stopBits : null, parity: cfg ? cfg.parity : null, startedAt, updatedAt: now, endedAt: status === "closed" ? now : null, bytes: receivedBytes, captureDir: capture.dir, logPath: capture.logPath, ndjsonPath: capture.ndjsonPath };
    try { fs.writeFileSync(capture.metaPath, JSON.stringify(meta, null, 2)); } catch { /* capture metadata is best-effort */ }
  }
  async function startCapture(captureDir, pathName, baudRate) {
    if (!captureDir) return null;
    const dir = path.resolve(String(captureDir));
    fs.mkdirSync(dir, { recursive: true });
    const logPath = path.join(dir, "serial.log");
    const ndjsonPath = path.join(dir, "serial.ndjson");
    const metaPath = path.join(dir, "meta.json");
    capture = { dir, logPath, ndjsonPath, metaPath, logStream: fs.createWriteStream(logPath, { flags: "a", encoding: "utf8" }), ndjsonStream: fs.createWriteStream(ndjsonPath, { flags: "a", encoding: "utf8" }) };
    startedAt = Date.now(); lastMetaAt = 0; lastMetaBytes = 0;
    writeMeta("capturing", true);
    lastCapture = { dir, logPath, ndjsonPath, bytes: receivedBytes };
    return { dir, logPath, ndjsonPath };
  }
  async function endCapture() {
    if (!capture) return;
    writeMeta("closed", true);
    const current = capture; capture = null;
    await Promise.all([
      new Promise((resolve) => current.logStream.end(resolve)),
      new Promise((resolve) => current.ndjsonStream.end(resolve)),
    ]);
    lastCapture = { dir: current.dir, logPath: current.logPath, ndjsonPath: current.ndjsonPath, bytes: receivedBytes };
  }
  function captureState() {
    if (capture) return { captureDir: capture.dir, logPath: capture.logPath, ndjsonPath: capture.ndjsonPath, active: true };
    return lastCapture ? { captureDir: lastCapture.dir, logPath: lastCapture.logPath, ndjsonPath: lastCapture.ndjsonPath, active: false } : {};
  }
  async function closePort() {
    if (!port) return;
    await new Promise((resolve) => { try { port.close(() => resolve()); } catch { resolve(); } });
    await endCapture();
    port = null; cfg = null;
  }
  async function handle(command, args) {
    switch (command) {
      case "serial-list": {
        const SerialPort = loadSerialPort();
        const ports = await SerialPort.list();
        return { ok: true, ports: ports.map((p) => ({ path: p.path, manufacturer: p.manufacturer || null, friendlyName: p.friendlyName || p.manufacturer || null, pnpId: p.pnpId || null })) };
      }
      case "serial-open": {
        if (port) await closePort();
        const SerialPort = loadSerialPort();
        const pathName = String(args.path || "").trim();
        if (!pathName) fail("serial-open 需要串口路径 path");
        const baudRate = Number(args.baudRate) > 0 ? Number(args.baudRate) : 115200;
        const dataBits = [5, 6, 7, 8].includes(Number(args.dataBits)) ? Number(args.dataBits) : 8;
        const stopBits = [1, 1.5, 2].includes(Number(args.stopBits)) ? Number(args.stopBits) : 1;
        const parity = ["none", "even", "odd", "mark", "space"].includes(args.parity) ? args.parity : "none";
        const p = new SerialPort({ path: pathName, baudRate, dataBits, stopBits, parity, autoOpen: false });
        await new Promise((resolve, reject) => p.open((err) => err ? reject(err) : resolve()));
        chunks.length = 0; receivedBytes = 0; lastError = null;
        const captureInfo = await startCapture(args.captureDir, pathName, baudRate);
        p.on("data", (buf) => {
          receivedBytes += buf.length;
          const text = buf.toString("utf8").replace(/\r/g, "");
          chunks.push({ t: Date.now(), text });
          if (chunks.length > 500) chunks.splice(0, chunks.length - 500);
          if (capture) {
            try {
              capture.logStream.write(text);
              capture.ndjsonStream.write(JSON.stringify({ ts: Date.now(), bytes: buf.length, text }) + "\n");
              writeMeta("capturing", false);
            } catch { /* disk capture failures must not break serial debugging */ }
          }
        });
        p.on("error", (err) => { lastError = String(err.message || err); });
        p.on("close", () => { lastError = "串口已关闭"; });
        port = p; cfg = { path: pathName, baudRate, dataBits, stopBits, parity };
        return { ok: true, state: { open: true, ...cfg, receivedBytes, chunks, lastError, ...(captureInfo ? { captureDir: captureInfo.dir, logPath: captureInfo.logPath, ndjsonPath: captureInfo.ndjsonPath, captureActive: true } : {}) } };
      }
      case "serial-state": {
        writeMeta(port ? "capturing" : "closed", false);
        return { ok: true, state: { open: !!port, ...(cfg || {}), receivedBytes, chunks: chunks.slice(-200), lastError, ...captureState() } };
      }
      case "serial-write": {
        if (!port) fail("串口未打开");
        let payload;
        if (typeof args.hex === "string") {
          const clean = args.hex.replace(/\s+/g, "");
          if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) fail("HEX 数据格式应成对且为十六进制");
          payload = Buffer.from(clean, "hex");
        } else { payload = Buffer.from(String(args.text ?? ""), "utf8"); }
        if (!payload.length) fail("发送内容为空");
        await new Promise((resolve, reject) => port.write(payload, (err) => err ? reject(err) : resolve()));
        await new Promise((resolve) => port.drain(() => resolve()));
        return { ok: true, sentBytes: payload.length };
      }
      case "serial-close": {
        await closePort(); chunks.length = 0;
        const saved = captureState();
        receivedBytes = 0;
        return { ok: true, state: { open: false, path: null, receivedBytes: 0, chunks: [], lastError: null, ...saved } };
      }
      default:
        return run(command, args || {});
    }
  }
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let response;
    try {
      const request = JSON.parse(line);
      response = await handle(request.command, request.args || {});
    } catch (error) { response = { ok: false, error: String(error && error.message ? error.message : error) }; }
    process.stdout.write(JSON.stringify(response) + "\n");
  }
  await closePort();
}

if (require.main === module) main().catch((error) => { process.stdout.write(JSON.stringify({ ok: false, error: String(error && error.message ? error.message : error) })); process.exitCode = 1; });
