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

const commands = ["status", "project-context", "legacy-tools-list", "legacy-tool-call", "chips-lookup", "fault-decode", "calc", "ioc-parse", "staticcheck", "elf-inspect", "svd-lookup"];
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
      return { ok: true, root, ioc, chip, elfs, staticcheck: { scannedFiles: staticResult.scanned_files, totalFindings: staticResult.total_findings, topFindings: staticResult.findings.slice(0, 6).map((f) => ({ severity: f.severity, rule: f.rule, file: f.file, line: f.line, message: f.message })), countsByRule: staticResult.counts_by_rule, note: staticResult.note } };
    }
    case "legacy-tools-list": {
      const root = path.resolve(String(payload.root || ""));
      if (!payload.root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) fail("legacy-tools-list 需要存在的工程目录 root");
      const registry = require(path.join(legacy, "registry.cjs"));
      const tools = registry.listTools(root);
      return { ok: true, root, count: tools.length, tools };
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
