/* 主流工具链集成：toolchain_doctor / probe_list / target_info / flash_firmware。
 * 对标顶级嵌入式 Agent：内置工具链矩阵（编译器/构建系统/SDK/调试探针/串口下载），生成构建/烧录/调试命令，
 * 只读连接目标查询；烧录为高风险操作（需 confirm="FLASH" + 界面批准），默认仍由人执行。 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { sha256File, findUv4, findKeilFor, hasKeilC51 } = require('./project.cjs');
const chips = require('./chips.cjs');
const elfLib = require('./elf.cjs');
const { guessOpenOcdTargetScript } = require('./probe.cjs');

function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(Math.round(n), lo), hi);
}
function q(s) { const t = String(s || ''); return /\s/.test(t) ? `"${t}"` : t; }
function relOf(base, abs) { return path.relative(base, abs).replace(/\\/g, '/'); }

/** 解析 OpenOCD mdw/mdh/mdb 输出（如 "0x20000000: 0000002a 00000000"） */
function parseOcdMemOutput(text, width) {
  const bytesPer = (Number(width) || 32) / 8;
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const line of lines) {
    const m = line.match(/^(0x[0-9a-fA-F]+):\s*(.+)$/);
    if (!m) continue;
    const tokens = m[2].split(/\s+/).filter((x) => /^[0-9a-fA-F]+$/.test(x));
    const values = tokens.map((t) => parseInt(t, 16) >>> 0);
    if (!values.length) continue;
    const row = { address: '0x' + m[1].slice(2).toUpperCase().padStart(8, '0') };
    if (bytesPer === 4) row.values_u32 = values;
    else if (bytesPer === 2) row.values_u16 = values;
    else row.values_u8 = values;
    out.push(row);
  }
  const flat = out.flatMap((r) => r.values_u32 || r.values_u16 || r.values_u8 || []);
  return { rows: out, values: flat };
}

/* ------------------------------ 工具链矩阵定义 ------------------------------ */
const TOOL_DEFS = [
  { key: 'armGcc', name: 'Arm GNU Toolchain (arm-none-eabi-gcc)', category: '交叉编译器', candidates: ['arm-none-eabi-gcc'], versionArgs: ['--version'], role: 'ARM Cortex-M 编译/链接/objcopy（STM32/GD32/nRF/LPC/RP2040/MSPM0 等）', installHint: '安装 Arm GNU Toolchain 并把 bin 目录加入 PATH（或设置 KEIL/IAR 工程命令）', related: ['arm-none-eabi-size', 'arm-none-eabi-objdump', 'arm-none-eabi-gdb', 'arm-none-eabi-addr2line'] },
  { key: 'riscvGcc', name: 'RISC-V GCC', category: '交叉编译器', candidates: ['riscv32-esp-elf-gcc', 'riscv64-unknown-elf-gcc', 'riscv32-unknown-elf-gcc', 'riscv-none-embed-gcc', 'riscv-none-elf-gcc'], versionArgs: ['--version'], role: 'ESP32-C3/C6/H2、CH32V、通用 RISC-V 目标', installHint: '安装 ESP-IDF 工具链（riscv32-esp-elf）、MounRiver（riscv-none-embed-gcc）或发行版 riscv64-unknown-elf-gcc' },
  { key: 'armClang', name: 'Arm Compiler 6 (armclang)', category: '交叉编译器', candidates: ['armclang', 'armclang.exe'], versionArgs: ['--version'], role: 'Keil MDK AC6 / Arm Compiler 6', installHint: '随 Keil MDK 安装 Arm Compiler 6（AC6）' },
  { key: 'avrGcc', name: 'AVR GCC', category: '交叉编译器', candidates: ['avr-gcc'], versionArgs: ['--version'], role: 'AVR / Arduino Uno/Nano（ATmega/ATtiny）', installHint: '安装 avr-gcc（Arduino IDE 自带，或 apt/brew install avr-gcc）' },
  { key: 'msp430Gcc', name: 'MSP430 GCC', category: '交叉编译器', candidates: ['msp430-elf-gcc'], versionArgs: ['--version'], role: 'TI MSP430 16 位 MCU', installHint: '安装 TI MSP430 GCC 工具链或使用 CCS/UniFlash' },
  { key: 'sdcc', name: 'SDCC', category: '交叉编译器', candidates: ['sdcc'], versionArgs: ['--version'], role: '8051 / STC8 / STC12 等 8 位 MCU', installHint: '安装 SDCC（sdcc.sourceforge.net）' },
  { key: 'rust', name: 'Rust 嵌入式 (cargo/rustc)', category: '交叉编译器', candidates: ['cargo'], versionArgs: ['--version'], role: '嵌入式 Rust（cortex-m-rt / embedded-hal / probe-rs runner）', installHint: '安装 Rust 并 rustup target add thumbv7em-none-eabihf 等目标' },
  { key: 'xtensaGcc', name: 'Xtensa GCC', category: '交叉编译器', candidates: ['xtensa-esp32-elf-gcc', 'xtensa-esp-elf-gcc'], versionArgs: ['--version'], role: 'ESP32 / ESP32-S2 / ESP32-S3', installHint: '安装 ESP-IDF 工具链（xtensa-esp-elf）' },
  { key: 'clang', name: 'Clang / clangd / clang-tidy', category: '分析工具', candidates: ['clang', 'clangd', 'clang-tidy'], versionArgs: ['--version'], role: '静态分析、代码补全（配合 compile_commands.json）', installHint: '安装 LLVM/Clang；导出 compile_commands.json 可获得更准确的跳转/引用' },
  { key: 'keil', name: 'Keil UV4 (MDK / C51)', category: '构建系统', special: 'keil', role: 'Keil MDK / C51 工程命令行构建（UV4.exe -r ... -t ...）', installHint: '安装 Keil MDK 或 Keil C51，或在「工程」页手动填写 UV4.exe 命令' },
  { key: 'iar', name: 'IAR EWARM (IarBuild)', category: '构建系统', special: 'iar', role: 'IAR 工程命令行构建（IarBuild.exe xxx.ewp -build Debug）', installHint: '安装 IAR Embedded Workbench 并在「工程」页填写 IarBuild.exe 命令' },
  { key: 'cmake', name: 'CMake', category: '构建系统', candidates: ['cmake'], versionArgs: ['--version'], role: '生成构建系统（配合 Ninja/Make/VS）', installHint: '安装 CMake 并加入 PATH' },
  { key: 'ninja', name: 'Ninja', category: '构建系统', candidates: ['ninja'], versionArgs: ['--version'], role: 'CMake 推荐生成器，构建更快', installHint: '安装 Ninja 并加入 PATH' },
  { key: 'make', name: 'Make', category: '构建系统', candidates: ['make', 'mingw32-make'], versionArgs: ['--version'], role: 'Makefile / STM32CubeIDE Debug/makefile 构建', installHint: '安装 make（Windows 可用 MSYS2/MinGW make 或 ninja 替代）' },
  { key: 'platformio', name: 'PlatformIO Core', category: 'SDK/框架', candidates: ['pio', 'platformio'], versionArgs: ['--version'], role: 'pio run / upload / monitor；多框架多板卡', installHint: 'pip install platformio' },
  { key: 'espIdf', name: 'ESP-IDF (idf.py)', category: 'SDK/框架', candidates: ['idf.py'], versionArgs: ['--version'], role: 'ESP32 系列构建/烧录/监视', installHint: '安装 ESP-IDF 并在项目终端执行 export.bat/export.sh 后再运行 idf.py' },
  { key: 'zephyr', name: 'Zephyr (west)', category: 'SDK/框架', candidates: ['west'], versionArgs: ['--version'], role: 'west build / flash / debug；Zephyr RTOS', installHint: '安装 Zephyr SDK 与 west，设置 ZEPHYR_BASE' },
  { key: 'openocd', name: 'OpenOCD', category: '调试探针/烧录', candidates: ['openocd'], versionArgs: ['--version'], role: 'ST-Link/J-Link/CMSIS-DAP 调试与烧录（SWD/JTAG）', installHint: '安装 OpenOCD 0.11+ 并把 bin 加入 PATH' },
  { key: 'pyocd', name: 'pyOCD', category: '调试探针/烧录', candidates: ['pyocd'], versionArgs: ['--version'], role: 'CMSIS-DAP/ST-Link 烧录与 GDB Server', installHint: 'pip install pyocd 并安装对应 CMSIS-Pack' },
  { key: 'probeRs', name: 'probe-rs', category: '调试探针/烧录', candidates: ['probe-rs'], versionArgs: ['--version'], role: '现代 Rust 调试/烧录工具（多探针多芯片）', installHint: 'cargo install probe-rs-tools 或从 GitHub Releases 下载' },
  { key: 'jlink', name: 'SEGGER J-Link', category: '调试探针/烧录', candidates: ['JLink.exe', 'JLinkExe'], versionArgs: null, role: 'J-Link 烧录/调试（JLink.exe / Commander）', installHint: '安装 SEGGER J-Link Software and Documentation Pack' },
  { key: 'stm32Programmer', name: 'STM32CubeProgrammer CLI', category: '调试探针/烧录', special: 'stm32prog', versionArgs: ['--version'], role: 'ST 官方烧录（ST-Link/UART/USB DFU）', installHint: '安装 STM32CubeProgrammer（含 STM32_Programmer_CLI）' },
  { key: 'esptool', name: 'esptool', category: '调试探针/烧录', candidates: ['esptool.py', 'esptool'], versionArgs: ['version'], role: 'ESP32/ESP8266 串口下载与 flash 读写', installHint: 'pip install esptool（或随 ESP-IDF 安装）' },
  { key: 'picotool', name: 'picotool', category: '调试探针/烧录', candidates: ['picotool'], versionArgs: ['version'], role: 'RP2040/RP2350 BOOTSEL 烧录与固件信息', installHint: '从 raspberrypi/pico-sdk-tools 下载 picotool' },
  { key: 'nrfjprog', name: 'nrfjprog', category: '调试探针/烧录', candidates: ['nrfjprog'], versionArgs: ['--version'], role: 'Nordic nRF 系列烧录/擦除', installHint: '安装 nRF Command Line Tools' },
  { key: 'gdb', name: 'GDB', category: '分析工具', candidates: ['arm-none-eabi-gdb', 'gdb-multiarch'], versionArgs: ['--version'], role: '配合 OpenOCD/pyOCD/probe-rs 源码级调试', installHint: '随 Arm GNU Toolchain 提供 arm-none-eabi-gdb' },
  { key: 'cppcheck', name: 'Cppcheck', category: '分析工具', candidates: ['cppcheck'], versionArgs: ['--version'], role: 'C/C++ 缺陷与未定义行为静态分析', installHint: '安装 cppcheck 并加入 PATH（可用 run_command 调用）' },
  { key: 'sigrok', name: 'sigrok-cli', category: '分析工具', candidates: ['sigrok-cli'], versionArgs: ['--version'], role: '逻辑分析仪采集与协议解码（UART/SPI/I2C）', installHint: '安装 sigrok-cli 与对应设备驱动' },
  { key: 'git', name: 'Git', category: '辅助工具', candidates: ['git'], versionArgs: ['--version'], role: '版本管理与改动对比', installHint: '安装 Git' },
  { key: 'python', name: 'Python', category: '辅助工具', candidates: ['python', 'python3', 'py'], versionArgs: ['--version'], role: '脚本/工具链依赖（PlatformIO/ESP-IDF/esptool）', installHint: '安装 Python 3.9+' },
  { key: 'ccache', name: 'ccache', category: '辅助工具', candidates: ['ccache'], versionArgs: ['--version'], role: '编译缓存加速（重复构建明显提速）', installHint: '安装 ccache 并设置 CC="ccache arm-none-eabi-gcc"' },
  { key: 'stFlash', name: 'stlink-tools (st-flash/st-info)', category: '调试探针/烧录', candidates: ['st-flash', 'st-info'], versionArgs: ['--version'], role: 'ST-Link 开源烧录/芯片信息（st-info --probe）', installHint: '安装 stlink-tools（stlink-org/stlink）并加入 PATH' },
  { key: 'stm32flash', name: 'stm32flash', category: '调试探针/烧录', candidates: ['stm32flash'], versionArgs: ['-h'], role: 'STM32 串口 Bootloader（AN3155）烧录，无需 SWD', installHint: '安装 stm32flash（stm32flash.sourceforge.net / apt）' },
  { key: 'dfuUtil', name: 'dfu-util', category: '调试探针/烧录', candidates: ['dfu-util'], versionArgs: ['--version'], role: 'USB DFU 模式烧录（STM32 DFU/部分 Bootloader）', installHint: '安装 dfu-util（dfu-util.sourceforge.net）' },
  { key: 'bossac', name: 'bossac (BOSSA)', category: '调试探针/烧录', candidates: ['bossac'], versionArgs: ['--version'], role: 'SAMD/SAM 系列 BOSSA 烧录（USB CDC BOOTLOADER）', installHint: '安装 BOSSA / Arduino SAMD core 自带 bossac' },
  { key: 'avrdude', name: 'avrdude', category: '调试探针/烧录', candidates: ['avrdude'], versionArgs: null, role: 'AVR 下载器烧录（USBasp/ArduinoISP/STK500）', installHint: '安装 avrdude（Arduino IDE 自带）' },
  { key: 'nrfutil', name: 'nrfutil', category: '调试探针/烧录', candidates: ['nrfutil'], versionArgs: ['--version'], role: 'Nordic DFU 固件打包/串口升级工具', installHint: 'pip install nrfutil（或在 nRF Connect SDK 中使用 nrfutil）' },
  { key: 'stcgal', name: 'stcgal (STC ISP)', category: '调试探针/烧录', candidates: ['stcgal'], versionArgs: ['--version'], role: 'STC 8051（STC89/12/15/8）串口 ISP 下载（开源，STC-ISP 替代）', installHint: 'pip install stcgal' },
  { key: 'wchisp', name: 'wchisp (WCH CH55x ISP)', category: '调试探针/烧录', candidates: ['wchisp'], versionArgs: ['--version'], role: 'WCH CH55x（CH552/CH554 等）USB ISP 烧录（开源）', installHint: 'cargo install wchisp 或从 GitHub Releases 下载' },
  { key: 'lm4flash', name: 'lm4flash', category: '调试探针/烧录', candidates: ['lm4flash'], versionArgs: null, role: 'TI Tiva C / TM4C 系列 ICDI 烧录', installHint: '从 TI lm4tools 源码编译安装 lm4flash' },
  { key: 'arduinoCli', name: 'arduino-cli', category: 'SDK/框架', candidates: ['arduino-cli'], versionArgs: ['version'], role: 'Arduino 工程编译/上传（.ino 项目、AVR/SAMD/RP2040 core）', installHint: '安装 arduino-cli 并安装对应 core（如 arduino:avr）' },
  { key: 'qemu', name: 'QEMU (qemu-system-arm/riscv32)', category: '仿真/模拟', candidates: ['qemu-system-arm', 'qemu-system-riscv32', 'qemu-system-xtensa'], versionArgs: ['--version'], role: '指令级仿真运行 ELF（无硬件/CI 早期验证、GDB :1234）', installHint: '安装 QEMU（如 qemu-system-arm）并加入 PATH' },
  { key: 'renode', name: 'Renode', category: '仿真/模拟', candidates: ['renode', 'Renode.exe'], versionArgs: ['--version'], role: '全系统仿真（Cortex-M/RISC-V 外设模型、GDB、自动化测试）', installHint: '安装 Renode（renode.io）并把可执行文件加入 PATH' },
];

/* ------------------------------ 探测与版本缓存 ------------------------------ */
const versionCache = new Map();
function probeVersion(bin, args, timeoutMs) {
  if (!bin || !args || !args.length) return '';
  const key = `${bin}|${args.join(' ')}`;
  const hit = versionCache.get(key);
  if (hit && Date.now() - hit.at < 120000) return hit.text;
  let text = '';
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: timeoutMs || 3000, windowsHide: true });
    const lines = String(r.stdout || r.stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    text = (lines[0] || '').slice(0, 100);
  } catch (_e) { text = ''; }
  versionCache.set(key, { at: Date.now(), text });
  return text;
}
function findSpecial(kind, project) {
  const exists = (p) => { try { return !!(p && fs.existsSync(p)); } catch (_e) { return false; } };
  if (kind === 'keil') {
    const cands = [];
    if (project && project.toolchains && project.toolchains.keil) cands.push(project.toolchains.keil);
    const preferred = findKeilFor(!!(project && /C51/i.test(project.kindLabel || '')));
    if (preferred && preferred.uv4) cands.push(preferred.uv4);
    const found = findUv4();
    if (found) cands.push(found);
    const w = elfLib.which('UV4.exe');
    if (w) cands.push(w);
    if (process.env.LOCALAPPDATA) cands.push(path.join(process.env.LOCALAPPDATA, 'Keil_v5', 'UV4', 'UV4.exe'));
    cands.push('C:/Keil_v5/UV4/UV4.exe');
    return cands.find(exists) || '';
  }
  if (kind === 'iar') {
    const cands = [];
    for (const c of ['IarBuild.exe', 'iarbuild.exe', 'iarbuild']) { const w = elfLib.which(c); if (w) cands.push(w); }
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
    for (const root of roots) {
      for (const ver of ['9.4', '9.3', '9.2', '9.1', '9.0', '8.5', '8.4']) {
        for (const sub of ['common', 'arm']) cands.push(path.join(root, 'IAR Systems', `Embedded Workbench ${ver}`, sub, 'bin', 'IarBuild.exe'));
      }
    }
    return cands.find(exists) || '';
  }
  if (kind === 'stm32prog') {
    const cands = [];
    for (const c of ['STM32_Programmer_CLI.exe', 'STM32_Programmer_CLI']) { const w = elfLib.which(c); if (w) cands.push(w); }
    for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
      cands.push(path.join(root, 'STMicroelectronics', 'STM32Cube', 'STM32CubeProgrammer', 'bin', 'STM32_Programmer_CLI.exe'));
      cands.push(path.join(root, 'STMicroelectronics', 'STM32Cube', 'STM32CubeProgrammer', 'bin', 'STM32_Programmer_CLI'));
    }
    return cands.find(exists) || '';
  }
  return '';
}

function detectToolchainMatrix(project, opts) {
  const refresh = !!(opts && opts.refresh);
  const entries = [];
  for (const def of TOOL_DEFS) {
    let bin = '';
    if (def.special) bin = findSpecial(def.special, project);
    if (!bin) {
      for (const c of def.candidates || []) {
        const w = elfLib.which(c);
        if (w) { bin = w; break; }
      }
    }
    if (refresh && bin) {
      for (const k of Array.from(versionCache.keys())) if (k.startsWith(bin + '|')) versionCache.delete(k);
    }
    const version = bin && !(opts && opts.fast) ? probeVersion(bin, def.versionArgs, 3000) : '';
    entries.push({
      key: def.key, name: def.name, category: def.category, role: def.role,
      available: !!bin, path: bin || '', version,
      install_hint: bin ? undefined : def.installHint,
    });
  }
  const map = {};
  for (const e of entries) map[e.key] = e;
  const byCategory = {};
  for (const e of entries) {
    const c = byCategory[e.category] || { available: 0, total: 0 };
    c.total++;
    if (e.available) c.available++;
    byCategory[e.category] = c;
  }
  return {
    entries, map, byCategory,
    summary: { total: entries.length, available: entries.filter((x) => x.available).length, missing: entries.filter((x) => !x.available).length },
  };
}

/* ------------------------------ 异步探测（不阻塞主进程 / 并行探测版本） ------------------------------ */
const whichAsyncCache = new Map();
function whichAsync(cmd) {
  if (!cmd) return Promise.resolve('');
  if (whichAsyncCache.has(cmd)) return Promise.resolve(whichAsyncCache.get(cmd));
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const hit = String(out || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
      whichAsyncCache.set(cmd, hit);
      resolve(hit);
    };
    try {
      const c = spawn(process.platform === 'win32' ? 'where' : 'which', [cmd], { windowsHide: true });
      c.stdout.on('data', (d) => { out += d; });
      c.on('error', finish);
      c.on('close', finish);
      const t = setTimeout(() => { try { c.kill(); } catch (_e) { /* ignore */ } finish(); }, 2500);
      c.on('close', () => clearTimeout(t));
    } catch (_e) { finish(); }
  });
}

function probeVersionAsync(bin, args, timeoutMs) {
  if (!bin || !args || !args.length) return Promise.resolve('');
  const key = `${bin}|${args.join(' ')}`;
  const hit = versionCache.get(key);
  if (hit && Date.now() - hit.at < 120000) return Promise.resolve(hit.text);
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const lines = String(buf || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const text = (lines[0] || '').slice(0, 100);
      versionCache.set(key, { at: Date.now(), text });
      resolve(text);
    };
    try {
      const c = spawn(bin, args, { windowsHide: true });
      c.stdout.on('data', (d) => { buf += d; });
      c.stderr.on('data', (d) => { buf += d; });
      c.on('error', finish);
      c.on('close', finish);
      const t = setTimeout(() => { try { c.kill(); } catch (_e) { /* ignore */ } finish(); }, timeoutMs || 3000);
      c.on('close', () => clearTimeout(t));
    } catch (_e) { finish(); }
  });
}

/** 异步版工具链矩阵：并行探测二进制与版本，避免长时间同步阻塞 Electron 主进程（界面不卡顿） */
async function detectToolchainMatrixAsync(project, opts) {
  const refresh = !!(opts && opts.refresh);
  const fast = !!(opts && opts.fast);
  // 1) 并行找可执行文件
  const base = await Promise.all(TOOL_DEFS.map(async (def) => {
    let bin = '';
    if (def.special) bin = findSpecial(def.special, project);
    if (!bin) {
      for (const c of def.candidates || []) {
        const w = await whichAsync(c);
        if (w) { bin = w; break; }
      }
    }
    if (refresh && bin) {
      for (const k of Array.from(versionCache.keys())) if (k.startsWith(bin + '|')) versionCache.delete(k);
    }
    return { def, bin };
  }));
  // 2) 限并发探测版本
  const entries = new Array(base.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(8, base.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= base.length) return;
      const { def, bin } = base[i];
      const version = bin && !fast ? await probeVersionAsync(bin, def.versionArgs, 3000) : '';
      entries[i] = {
        key: def.key, name: def.name, category: def.category, role: def.role,
        available: !!bin, path: bin || '', version,
        install_hint: bin ? undefined : def.installHint,
      };
    }
  });
  await Promise.all(workers);
  const map = {};
  for (const e of entries) map[e.key] = e;
  const byCategory = {};
  for (const e of entries) {
    const c = byCategory[e.category] || { available: 0, total: 0 };
    c.total++;
    if (e.available) c.available++;
    byCategory[e.category] = c;
  }
  return {
    entries, map, byCategory,
    summary: { total: entries.length, available: entries.filter((x) => x.available).length, missing: entries.filter((x) => !x.available).length },
  };
}

/* ------------------------------ 构建/烧录/调试方案 ------------------------------ */
function buildPlan(project, matrix, artifacts) {
  const map = matrix.map;
  const p = project;
  const chip = chips.lookup(p.mcu);
  const dh = chips.debugHints(chip, {});
  const target = dh && dh.openocd_target ? dh.openocd_target : '';
  const ocdCfg = fs.existsSync(path.join(p.dir, 'openocd.cfg')) ? 'openocd.cfg' : '';
  const arts = artifacts || [];
  const elfArt = arts.find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out');
  const binArt = arts.find((x) => x.ext === 'bin');
  const hexArt = arts.find((x) => x.ext === 'hex' || x.ext === 'ihex');
  const uf2Art = arts.find((x) => x.ext === 'uf2');
  const fwElf = elfArt ? relOf(p.dir, elfArt.absPath) : '<firmware>.elf';
  const fwBin = binArt ? relOf(p.dir, binArt.absPath) : '<firmware>.bin';
  const fwHex = hexArt ? relOf(p.dir, hexArt.absPath) : '<firmware>.hex';
  const fwUf2 = uf2Art ? relOf(p.dir, uf2Art.absPath) : '<firmware>.uf2';

  const build = { tool: '', command: p.buildCommand || '', available: false, note: '' };
  const setBuild = (tool, command, available, note) => Object.assign(build, { tool, command: command || '', available: !!available, note: note || '' });
  const binPath = (key) => (map[key] && map[key].available ? map[key].path : '');

  if (p.kind === 'keil') {
    const isC51 = /C51/i.test(p.kindLabel || '');
    const toolName = isC51 ? 'Keil C51' : 'Keil MDK';
    let cmd = p.buildCommand;
    const uv = (p.markers || []).find((m) => /\.uvproj(?:x)?$/i.test(m));
    const targetName = (p.markers || []).map((m) => String(m).match(/Target:(.+)$/)).filter(Boolean)[0];
    if (!cmd && binPath('keil') && uv) {
      cmd = `${q(binPath('keil'))} -r ${q(uv)}${targetName ? ' -t ' + q(targetName[1]) : ''} -o build.log`;
    }
    let note = cmd ? '沿用工程已配置/识别的 UV4 命令；Target 名请按工程确认' : '需要 Keil UV4.exe：安装后重试或用「工程」页填写构建命令';
    if (isC51 && binPath('keil') && !hasKeilC51(binPath('keil'))) {
      note = '已找到 UV4.exe，但未检测到 C51 编译器组件（Keil C51 可能未安装完整）';
    }
    setBuild(toolName, cmd, !!binPath('keil') || !!cmd, note);
  } else if (p.kind === 'iar') {
    const ewp = (p.markers || []).find((m) => /\.ewp$/i.test(m)) || '';
    if (binPath('iar') && ewp) setBuild('IAR EWARM', `${q(binPath('iar'))} ${q(ewp)} -build Debug`, true, '配置名默认 Debug，可按需改 Release');
    else setBuild('IAR EWARM', p.buildCommand || '', false, '需要 IarBuild.exe 与 .ewp 工程；或在「工程」页填写构建命令');
  } else if (p.kind === 'stm32cubeide') {
    if (binPath('make')) setBuild('Make (STM32CubeIDE)', `${q(binPath('make'))} -C Debug -j`, true, '使用 Debug/makefile；如需 Release 改目录');
    else setBuild('Make (STM32CubeIDE)', p.buildCommand || '', false, '未找到 make：安装 make（MSYS2/MinGW）或使用 ninja/IDE 生成 makefile');
  } else if (p.kind === 'platformio') {
    if (binPath('platformio')) setBuild('PlatformIO', `${q(binPath('platformio'))} run`, true, '环境多时可用 pio run -e <env>；烧录用 pio run -t upload');
    else setBuild('PlatformIO', p.buildCommand || '', false, '未找到 pio：pip install platformio');
  } else if (p.kind === 'arduino') {
    if (binPath('arduinoCli')) setBuild('Arduino CLI', `${q(binPath('arduinoCli'))} compile --fqbn <FQBN> .`, true, '把 <FQBN> 换成板卡 FQBN（如 arduino:avr:uno）；上传：arduino-cli upload -p <PORT> --fqbn <FQBN> .');
    else setBuild('Arduino CLI', p.buildCommand || '', false, '未找到 arduino-cli：安装后安装对应 core（如 arduino:avr）');
  } else if (p.kind === 'esp-idf') {
    if (binPath('espIdf')) setBuild('ESP-IDF', `${q(binPath('espIdf'))} build`, true, '需在已 export 的 ESP-IDF 环境终端中运行（IDF_PATH 与工具链 PATH）');
    else setBuild('ESP-IDF', p.buildCommand || '', false, '未找到 idf.py：安装 ESP-IDF 并执行 export.bat/export.sh');
  } else if (p.kind === 'zephyr') {
    if (binPath('zephyr')) setBuild('Zephyr west', `${q(binPath('zephyr'))} build`, true, '未指定 board 时沿用工程 west 配置；也可 west build -b <board>');
    else setBuild('Zephyr west', p.buildCommand || '', false, '未找到 west：安装 Zephyr SDK 并设置 ZEPHYR_BASE');
  } else if (p.kind === 'cmake') {
    if (p.buildCommand) setBuild('CMake', p.buildCommand, !!binPath('cmake') || !!p.buildCommand, '沿用工程既有构建命令');
    else if (binPath('cmake')) {
      const gen = binPath('ninja') ? ' -G Ninja' : '';
      setBuild('CMake', `${q(binPath('cmake'))} -S . -B build${gen} && ${q(binPath('cmake'))} --build build --parallel`, true, '如工程需要 toolchain file，请追加 -DCMAKE_TOOLCHAIN_FILE=...');
    } else setBuild('CMake', '', false, '未找到 cmake：安装 CMake（推荐搭配 Ninja）');
  } else if (p.kind === 'make') {
    const mk = binPath('make');
    if (mk) setBuild('Make', `${q(mk)} -j`, true, '并行构建；如需目标可追加 target');
    else setBuild('Make', p.buildCommand || '', false, '未找到 make：安装 make 或使用 ninja');
  } else if (p.buildCommand) {
    setBuild('自定义', p.buildCommand, true, '沿用工程配置的构建命令');
  } else {
    setBuild('未识别', '', false, '未识别构建系统：用 toolchain_doctor 查看可用工具，或在「工程」页填写构建命令');
  }
  build.command = build.command || '';

  const flash = [];
  if (p.flashCommand) flash.push({ tool: 'project.flashCommand', command: p.flashCommand, requires_human: true, note: '工程已配置的烧录命令' });
  const ocdBin = binPath('openocd');
  if (ocdBin) {
    const cfgArgs = ocdCfg ? `-f ${q(ocdCfg)}` : (target ? `-f interface/stlink.cfg -f ${target}` : '');
    if (cfgArgs) {
      flash.push({ tool: 'OpenOCD', command: `${q(ocdBin)} ${cfgArgs} -c "program {${fwElf}} verify reset exit"`, requires_human: true, note: 'interface 可换 interface/cmsis-dap.cfg 或 interface/jlink.cfg；烧录前确认探针与供电' });
    }
  }
  if (p.kind === 'platformio' && binPath('platformio')) {
    flash.push({ tool: 'PlatformIO', command: `${q(binPath('platformio'))} run -t upload`, requires_human: true, note: '按 platformio.ini 的 upload_protocol 自动选烧录器' });
  }
  if (p.kind === 'esp-idf' && binPath('espIdf')) {
    flash.push({ tool: 'ESP-IDF', command: `${q(binPath('espIdf'))} -p <PORT> flash`, requires_human: true, note: '把 <PORT> 换成实际串口（如 COM5）' });
  }
  if (dh && dh.esptool_chip && binPath('esptool')) {
    flash.push({ tool: 'esptool', command: `${q(binPath('esptool'))} --chip ${dh.esptool_chip} -p <PORT> -b 460800 write_flash 0x10000 ${fwBin}`, requires_human: true, note: '写偏移 0x10000 需按分区表调整' });
  }
  if (binPath('pyocd') && chip) {
    flash.push({ tool: 'pyOCD', command: `${q(binPath('pyocd'))} flash -t ${String(chip.family || '').toLowerCase()} ${fwElf}`, requires_human: true, note: 'target 名可用 pyocd list --targets 核对（通常带封装后缀）' });
  }
  if (binPath('probeRs')) {
    flash.push({ tool: 'probe-rs', command: `${q(binPath('probeRs'))} download --chip ${p.mcu || (chip && chip.family) || '<chip>'} ${fwElf}`, requires_human: true, note: 'chip 名用 probe-rs chip list 核对' });
  }
  const fam = chip ? String(chip.family || '') : '';
  if (binPath('stFlash') && /^(STM32|GD32)/i.test(fam)) {
    flash.push({ tool: 'st-flash', command: `${q(binPath('stFlash'))} --reset write ${fwBin} 0x08000000`, requires_human: true, note: '假定 Flash 起点 0x08000000 且固件为 .bin；先用 st-info --probe 确认探针与容量' });
  }
  if (binPath('stm32flash') && /^STM32/i.test(fam)) {
    flash.push({ tool: 'stm32flash', command: `${q(binPath('stm32flash'))} -w ${fwBin} -v -g 0x0 <PORT>`, requires_human: true, note: '串口系统 Bootloader（BOOT0=1/BOOT 引脚进入）；替换 <PORT>' });
  }
  if (binPath('dfuUtil')) {
    flash.push({ tool: 'dfu-util', command: `${q(binPath('dfuUtil'))} -a 0 -s 0x08000000:leave -D ${fwBin}`, requires_human: true, note: '需芯片进入 USB DFU 模式（BOOT0/DFU 引脚）；地址按实际分区' });
  }
  if (binPath('bossac') && /^(SAMD|SAME)/i.test(fam)) {
    flash.push({ tool: 'bossac', command: `${q(binPath('bossac'))} -e -w -v -R ${fwBin}`, requires_human: true, note: 'SAMD/SAM 需进入 BOOTLOADER 模式（如双击复位）' });
  }
  if (binPath('avrdude')) {
    flash.push({ tool: 'avrdude', command: `${q(binPath('avrdude'))} -p <mcu> -c <programmer> -P <PORT> -U flash:w:${fwHex}:i`, requires_human: true, note: '替换 <mcu>/<programmer>/<PORT>，如 -p m328p -c arduino -P COM5' });
  }
  if (binPath('lm4flash') && /^TM4C/i.test(fam)) {
    flash.push({ tool: 'lm4flash', command: `${q(binPath('lm4flash'))} ${fwBin}`, requires_human: true, note: 'TM4C/Tiva C ICDI 接口烧录' });
  }
  if (binPath('picotool') && /^RP2/i.test(fam)) {
    flash.push({ tool: 'picotool', command: `${q(binPath('picotool'))} load -x ${fwUf2}`, requires_human: true, note: 'RP2040/RP2350 需 BOOTSEL 进入 USB 大容量模式；也可 load fw.elf' });
  }
  if (binPath('nrfjprog') && /^nRF/i.test(fam)) {
    flash.push({ tool: 'nrfjprog', command: `${q(binPath('nrfjprog'))} --program ${fwHex} --chiperase --verify --reset`, requires_human: true, note: 'nRF 使用 .hex；nRF53/54 多核需指定 --coprocessor 等参数' });
  }
  if (binPath('arduinoCli')) {
    flash.push({ tool: 'arduino-cli', command: `${q(binPath('arduinoCli'))} upload -p <PORT> --fqbn <FQBN> .`, requires_human: true, note: '替换 <PORT> 与板卡 <FQBN>' });
  }
  if (binPath('stcgal') && /^STC/i.test(fam)) {
    flash.push({ tool: 'stcgal', command: `${q(binPath('stcgal'))} -p <PORT> -P <protocol> ${fwHex}`, requires_human: true, note: 'STC 串口 ISP：先发起下载再给目标冷启动（断电重上电握手）；-P 协议按型号选（如 stc89/stc12/stc15/stc8）；hex 由 SDCC/Keil C51 生成' });
  }
  if (binPath('wchisp') && /^CH55/i.test(fam)) {
    flash.push({ tool: 'wchisp', command: `${q(binPath('wchisp'))} flash ${fwHex}`, requires_human: true, note: 'CH55x USB ISP：按手册进入下载模式（上电时序/引脚）后执行；也支持 WCHISPTool' });
  }

  const debug = [];
  if (ocdBin) {
    const cfgArgs = ocdCfg ? `-f ${q(ocdCfg)}` : (target ? `-f interface/stlink.cfg -f ${target}` : '');
    if (cfgArgs) {
      debug.push({ tool: 'OpenOCD + GDB', command: `${q(ocdBin)} ${cfgArgs}`, note: `另开终端运行 ${binPath('gdb') || 'arm-none-eabi-gdb'} ${fwElf} -ex "target extended-remote :3333"` });
    }
  }
  if (binPath('pyocd') && chip) debug.push({ tool: 'pyOCD GDB Server', command: `${q(binPath('pyocd'))} gdbserver -t ${String(chip.family || '').toLowerCase()}`, note: 'GDB 连接 localhost:3333' });
  if (binPath('probeRs')) debug.push({ tool: 'probe-rs GDB', command: `${q(binPath('probeRs'))} gdb --chip ${p.mcu || (chip && chip.family) || '<chip>'}`, note: 'chip 名按 probe-rs chip list 核对' });
  if (binPath('qemu') && chip && /Cortex-M/i.test(String(chip.core || ''))) {
    debug.push({ tool: 'QEMU', command: `${q(binPath('qemu'))} -M <machine> -kernel ${fwElf} -nographic -s -S`, note: '指令级仿真：<machine> 选支持型号（如 mps2-an385 / lm3s6965evb / netduinoplus2）；外设模型有限；GDB :1234' });
  }
  if (binPath('renode')) {
    debug.push({ tool: 'Renode', command: `${q(binPath('renode'))} --console`, note: `加载平台脚本后可 sysbus LoadELF @${fwElf}；支持外设模型、GDB 与自动化测试` });
  }

  // 针对工程类型/芯片的推荐补齐项
  const recommend = [];
  const pushMissing = (key) => { if (map[key] && !map[key].available) recommend.push({ key, name: map[key].name, why: map[key].role, install_hint: map[key].install_hint }); };
  const kindMap = { keil: ['keil'], iar: ['iar'], 'stm32cubeide': ['make', 'armGcc'], platformio: ['platformio'], 'esp-idf': ['espIdf', 'esptool'], zephyr: ['zephyr'], cmake: ['cmake', 'ninja', 'armGcc'], make: ['make', 'armGcc'], arduino: ['arduinoCli'] };
  for (const k of (kindMap[p.kind] || [])) pushMissing(k);
  if (chip && /^(STM32|GD32|AT32|LPC|NRF|MSPM0|SAMD|SAME|RA4M1|K64|XMC|TM4C)/i.test(chip.family || '')) { pushMissing('armGcc'); pushMissing('openocd'); }
  if (chip && /^ESP32/i.test(chip.family || '')) { pushMissing('esptool'); }
  if (chip && /RISC-V/i.test(String(chip.core || ''))) { pushMissing('riscvGcc'); }
  if (chip && /Xtensa/i.test(String(chip.core || ''))) { pushMissing('xtensaGcc'); }
  if (chip && /^AVR|ATmega/i.test(String(chip.family || '') + String(chip.core || ''))) { pushMissing('avrGcc'); pushMissing('avrdude'); }
  if (chip && /^MSP430/i.test(chip.family || '')) pushMissing('msp430Gcc');
  if (chip && /^nRF/i.test(chip.family || '')) pushMissing('nrfjprog');
  if (chip && /^RP2/i.test(chip.family || '')) pushMissing('picotool');
  if (chip && /^SAMD/i.test(chip.family || '')) pushMissing('bossac');
  if (chip && /^(STC|AT89|CH55|N76E|MS51|C8051F)/i.test(chip.family || '')) pushMissing('sdcc');
  if (chip && /^STC/i.test(chip.family || '')) pushMissing('stcgal');
  if (chip && /^CH55/i.test(chip.family || '')) pushMissing('wchisp');
  const seen = new Set();
  const missing_recommended = recommend.filter((x) => { if (seen.has(x.key)) return false; seen.add(x.key); return true; });

  return { build, flash, debug, missing_recommended, target_hint: target || null, chip: chip ? { family: chip.family, vendor: chip.vendor, core: chip.core } : null };
}

/* ------------------------------ 构建页：编译 / 烧录工具自选（默认自动识别） ------------------------------ */
function locateProjectFile(project, re) {
  try {
    const hit = (project.markers || []).map(String).find((m) => re.test(m));
    if (hit) return hit;
  } catch (_e) { /* ignore */ }
  try {
    const names = fs.readdirSync(project.dir);
    return names.find((n) => re.test(n)) || '';
  } catch (_e) { return ''; }
}

/** 枚举可选的编译工具与烧录工具（LINK）：每个选项给出可直接执行的命令、可用性与说明 */
function toolchainOptions(project, artifacts, matrixOpt) {
  // 优先使用调用方传入的异步探测结果；否则用轻量快速探测
  const matrix = matrixOpt || detectToolchainMatrix(project, { fast: true });
  const map = matrix.map;
  const plan = buildPlan(project, matrix, artifacts || []);
  const binOf = (k) => (map[k] && map[k].available ? map[k].path : '');
  const arts = artifacts || [];
  const art = (exts) => arts.find((a) => exts.includes(a.ext));
  const elfArt = art(['elf', 'axf']);
  const binArt = art(['bin']);
  const hexArt = art(['hex', 'ihex']);
  const uf2Art = art(['uf2']);
  const relArt = (a) => (a ? relOf(project.dir, a.absPath || path.join(project.dir, a.path || '')) : '');
  const fwElf = relArt(elfArt) || '<firmware>.elf';
  const fwBin = relArt(binArt) || '<firmware>.bin';
  const fwHex = relArt(hexArt) || '<firmware>.hex';
  const fwUf2 = relArt(uf2Art) || '<firmware>.uf2';
  const fwProg = relArt(elfArt) || relArt(hexArt) || fwElf;

  const chip = chips.lookup(project.mcu);
  const dh = chips.debugHints(chip, {});
  const fam = chip ? String(chip.family || '') : '';
  const mcuName = project.mcu || (chip && chip.family) || '';
  const projCfg = !!(project.dir && fs.existsSync(path.join(project.dir, 'openocd.cfg')));
  const targetScript = (dh && dh.openocd_target ? String(dh.openocd_target) : '') || guessOpenOcdTargetScript(mcuName);

  /* ---------- 编译工具 ---------- */
  const build = [];
  const seenBuild = new Set();
  const addBuild = (o) => { if (!o || !o.key || seenBuild.has(o.key)) return; seenBuild.add(o.key); build.push(o); };
  const buildCmdRaw = (plan.build && plan.build.command) || '';
  const buildAutoOk = !!buildCmdRaw && !/<[^>]+>/.test(buildCmdRaw) && !!(plan.build && plan.build.available);
  const buildAuto = {
    key: 'auto', label: '自动识别', auto: true,
    available: buildAutoOk,
    command: buildAutoOk ? buildCmdRaw : '',
    note: buildAutoOk
      ? `已识别：${plan.build.tool}`
      : (plan.build && plan.build.tool
        ? `未识别到可直接执行的构建命令：已找到 ${plan.build.tool}，但${plan.build.note || '缺少必要参数或工具未安装'}`
        : `未识别到：${(plan.build && plan.build.note) || '没有匹配当前工程的构建方式'}`),
    tool: buildAutoOk ? plan.build.tool : '',
  };
  build.push(buildAuto);

  {
    const cmake = binOf('cmake');
    let cmd = '';
    if (project.buildCommand && /cmake/i.test(project.buildCommand) && /(preset|--build|-S\b)/i.test(project.buildCommand)) cmd = project.buildCommand;
    else if (cmake) {
      const ninja = binOf('ninja');
      cmd = `${q(cmake)} -S . -B build${ninja ? ' -G Ninja' : ''} && ${q(cmake)} --build build --parallel`;
    }
    addBuild({ key: 'cmake', label: 'CMake', available: !!cmake, command: cmd, note: cmake ? 'CMake 配置 + 构建；工程已有 cmake preset 命令时沿用当前配置' : '未检测到 cmake：安装 CMake 并加入 PATH' });
  }
  {
    const make = binOf('make');
    addBuild({ key: 'make', label: 'Make（GCC）', available: !!make, command: make ? `${q(make)} -j` : '', note: make ? '在工程根目录执行 make -j；STM32CubeIDE 工程可用 make -C Debug -j' : '未检测到 make：安装 MinGW/MSYS2 make 或改用 Ninja' });
  }
  {
    const ninja = binOf('ninja');
    addBuild({ key: 'ninja', label: 'Ninja', available: !!ninja, command: ninja ? `${q(ninja)}` : '', note: ninja ? '直接执行 ninja（需要已有 build.ninja；可加 -C build）' : '未检测到 ninja' });
  }
  {
    const uv4 = binOf('keil');
    const uv = locateProjectFile(project, /\.uvproj(?:x)?$/i);
    const uvIsC51 = /C51/i.test(project.kindLabel || '') || /\.uvproj$/i.test(uv || '');
    const uvTarget = (project.markers || []).map((m) => String(m).match(/Target:(.+)$/)).filter(Boolean)[0];
    const baseCmd = uv4 && uv ? `${q(uv4)} -r ${q(uv)}${uvTarget ? ' -t ' + q(uvTarget[1]) : ''} -o build.log` : '';
    addBuild({
      key: 'keil',
      label: uvIsC51 ? 'Keil C51（UV4）' : 'Keil MDK（UV4）',
      available: !!(uv4 && uv && (!uvIsC51 || hasKeilC51(uv4))),
      command: baseCmd,
      note: !uv4 ? '未检测到 Keil UV4.exe' : (!uv ? '工程内未找到 .uvproj / .uvprojx' : (uvIsC51 && !hasKeilC51(uv4) ? '找到 UV4.exe，但未检测到 C51 编译器组件（C51/BIN/C51.exe）' : 'UV4 命令行构建；C51 工程输出 HEX 到 Objects/ 或配置目录')),
    });
  }
  {
    const iar = binOf('iar');
    const ewp = locateProjectFile(project, /\.ewp$/i);
    addBuild({ key: 'iar', label: 'IAR EWARM（IarBuild）', available: !!(iar && ewp), command: iar && ewp ? `${q(iar)} ${q(ewp)} -build Debug` : '', note: !iar ? '未检测到 IarBuild.exe' : (!ewp ? '工程内未找到 .ewp' : '默认配置 Debug，可按需改 Release') });
  }
  {
    const pio = binOf('platformio');
    addBuild({ key: 'platformio', label: 'PlatformIO', available: !!pio, command: pio ? `${q(pio)} run` : '', note: pio ? '如需指定环境：pio run -e <env>' : '未检测到 pio（pip install platformio）' });
  }
  {
    const idf = binOf('espIdf');
    addBuild({ key: 'espIdf', label: 'ESP-IDF（idf.py）', available: !!idf, command: idf ? `${q(idf)} build` : '', note: idf ? '需在已 export 的 ESP-IDF 终端环境中运行' : '未检测到 idf.py' });
  }
  {
    const west = binOf('zephyr');
    addBuild({ key: 'zephyr', label: 'Zephyr（west）', available: !!west, command: west ? `${q(west)} build` : '', note: west ? 'Zephyr west 构建' : '未检测到 west' });
  }
  {
    const ard = binOf('arduinoCli');
    addBuild({ key: 'arduinoCli', label: 'Arduino CLI', available: !!ard, command: ard ? `${q(ard)} compile --fqbn <FQBN> .` : '', note: ard ? '把 <FQBN> 换成板卡 FQBN，如 arduino:avr:uno' : '未检测到 arduino-cli' });
  }
  {
    const cargo = binOf('rust');
    const hasCargo = !!(project.dir && fs.existsSync(path.join(project.dir, 'Cargo.toml')));
    if (cargo && hasCargo) addBuild({ key: 'rust', label: 'Cargo（Rust 嵌入式）', available: true, command: `${q(cargo)} build --release`, note: 'Cargo.toml 工程' });
  }
  addBuild({ key: 'custom', label: '自定义命令', available: true, command: project.buildCommand || '', note: '手工输入任意构建命令（在下方命令框编辑后保存）', custom: true });

  /* ---------- 烧录工具（LINK） ---------- */
  const flash = [];
  const addFlash = (o) => { if (o && o.key && !flash.some((x) => x.key === o.key)) flash.push(o); };
  const ocdPath = binOf('openocd');
  const ocdQ = ocdPath || 'openocd';
  const ocdAvailable = !!ocdPath;
  const ocdCfgText = (ifaceFile) => {
    if (projCfg) return '-f openocd.cfg';
    const tgt = targetScript || 'target/<target>.cfg';
    return `-f ${ifaceFile} -f ${tgt}`;
  };
  const ocdNote = () => {
    const parts = [];
    if (projCfg) parts.push('使用工程根目录 openocd.cfg');
    else if (targetScript) parts.push(`自动匹配目标脚本 ${targetScript}`);
    else parts.push('未自动匹配到 target 脚本：把 <target> 换成实际脚本（如 target/stm32f4x.cfg），或在工程根目录放 openocd.cfg');
    parts.push('命令在工程目录执行，烧录前确认探针与供电');
    return parts.join('；');
  };
  const ocdCmd = (cfg) => `${q(ocdQ)} ${cfg} -c "program {${fwProg}} verify reset exit"`;
  addFlash({ key: 'openocd-stlink', label: 'OpenOCD · ST-Link', available: ocdAvailable, command: ocdCmd(ocdCfgText('interface/stlink.cfg')), note: ocdNote() });
  addFlash({ key: 'openocd-jlink', label: 'OpenOCD · J-Link', available: ocdAvailable, command: ocdCmd(ocdCfgText('interface/jlink.cfg')), note: ocdNote() });
  addFlash({ key: 'openocd-cmsis-dap', label: 'OpenOCD · CMSIS-DAP / DAPLink', available: ocdAvailable, command: ocdCmd(ocdCfgText('interface/cmsis-dap.cfg')), note: ocdNote() });
  if (/^(MSPM0|MSP432|TM4C|CC26|C2000)/i.test(fam)) {
    addFlash({ key: 'openocd-ti', label: 'OpenOCD · XDS110 / TI ICDI', available: ocdAvailable, command: ocdCmd(ocdCfgText('interface/xds110.cfg')), note: ocdNote() + '（TI 芯片常用 XDS110 或板载 ICDI；必要时把 interface 换成 ti-icdi.cfg）' });
  }
  {
    const pyocd = binOf('pyocd');
    addFlash({ key: 'pyocd', label: 'pyOCD', available: !!pyocd, command: pyocd ? `${q(pyocd)} flash -t ${(fam || '<target>').toLowerCase()} ${fwProg}` : '', note: pyocd ? 'target 名可用 pyocd list --targets 核对（通常带封装后缀）' : '未检测到 pyocd（pip install pyocd）' });
  }
  {
    const prs = binOf('probeRs');
    addFlash({ key: 'probe-rs', label: 'probe-rs', available: !!prs, command: prs ? `${q(prs)} download --chip ${mcuName || '<chip>'} ${fwProg}` : '', note: prs ? 'chip 名可用 probe-rs chip list 核对' : '未检测到 probe-rs（cargo install probe-rs-tools）' });
  }
  {
    const stprog = binOf('stm32Programmer');
    addFlash({ key: 'stm32cubeprog', label: 'STM32CubeProgrammer CLI', available: !!stprog, command: stprog ? `${q(stprog)} -c port=SWD -w ${fwProg} -v -rst` : '', note: stprog ? 'ST 官方烧录（ST-Link / UART / USB DFU）' : '未检测到 STM32_Programmer_CLI' });
  }
  {
    const jlink = binOf('jlink');
    addFlash({ key: 'jlink', label: 'SEGGER J-Link Commander', available: !!jlink, command: jlink ? `${q(jlink)} -device ${mcuName || '<device>'} -if SWD -speed 4000 -autoconnect 1 -CommanderScript flash.jlink` : '', note: jlink ? '需在工程根目录准备 flash.jlink（loadfile / r / g / exit），或改用 J-Flash / OpenOCD · J-Link' : '未检测到 JLink.exe（安装 SEGGER J-Link Software）' });
  }
  if (/^(STM32|GD32)/i.test(fam) && binOf('stFlash')) addFlash({ key: 'st-flash', label: 'st-flash（stlink-tools）', available: true, command: `${q(binOf('stFlash'))} --reset write ${fwBin} 0x08000000`, note: '假定 Flash 起点 0x08000000 且固件为 .bin；可先用 st-info --probe 确认探针' });
  if (/^STM32/i.test(fam) && binOf('stm32flash')) addFlash({ key: 'stm32flash', label: 'stm32flash（串口 ISP）', available: true, command: `${q(binOf('stm32flash'))} -w ${fwHex} -v -g 0x0 <PORT>`, note: '需 BOOT0/BOOT 引脚进入串口 Bootloader，并替换 <PORT>' });
  if (binOf('dfuUtil')) addFlash({ key: 'dfu-util', label: 'dfu-util（USB DFU）', available: true, command: `${q(binOf('dfuUtil'))} -a 0 -s 0x08000000:leave -D ${fwBin}`, note: '需芯片进入 USB DFU 模式（BOOT0/DFU 引脚）；地址按实际分区' });
  if (binOf('esptool') || (dh && dh.esptool_chip)) {
    const esptool = binOf('esptool');
    addFlash({ key: 'esptool', label: 'esptool（ESP 串口下载）', available: !!esptool, command: esptool ? `${q(esptool)} --chip ${(dh && dh.esptool_chip) || '<chip>'} -p <PORT> -b 460800 write_flash 0x10000 ${fwBin}` : '', note: esptool ? '替换 <PORT>；烧录偏移 0x10000 需按分区表调整' : '未检测到 esptool（pip install esptool）' });
  }
  if (/^RP2/i.test(fam) && binOf('picotool')) addFlash({ key: 'picotool', label: 'picotool（RP2040/RP2350）', available: true, command: `${q(binOf('picotool'))} load -x ${fwUf2}`, note: '需 BOOTSEL 进入 USB 大容量模式；也可 load 固件 elf' });
  if (/^nRF/i.test(fam) && binOf('nrfjprog')) addFlash({ key: 'nrfjprog', label: 'nrfjprog（Nordic）', available: true, command: `${q(binOf('nrfjprog'))} --program ${fwHex} --chiperase --verify --reset`, note: 'nRF 使用 HEX；nRF53/54 多核需追加 --coprocessor 等参数' });
  if (/^SAMD/i.test(fam) && binOf('bossac')) addFlash({ key: 'bossac', label: 'bossac（SAMD/SAM）', available: true, command: `${q(binOf('bossac'))} -e -w -v -R ${fwBin}`, note: 'SAMD/SAM 需进入 BOOTLOADER 模式（如双击复位）' });
  if (binOf('avrdude')) addFlash({ key: 'avrdude', label: 'avrdude（AVR 下载器）', available: true, command: `${q(binOf('avrdude'))} -p <mcu> -c <programmer> -P <PORT> -U flash:w:${fwHex}:i`, note: '替换 <mcu>/<programmer>/<PORT>，如 -p m328p -c arduino -P COM5' });
  if (/^STC/i.test(fam) && binOf('stcgal')) addFlash({ key: 'stcgal', label: 'stcgal（STC 8051 串口 ISP）', available: true, command: `${q(binOf('stcgal'))} -p <PORT> ${fwHex}`, note: 'STC 串口 ISP：执行后需给目标冷启动握手；替换 <PORT>' });
  if (/^CH55/i.test(fam) && binOf('wchisp')) addFlash({ key: 'wchisp', label: 'wchisp（CH55x USB ISP）', available: true, command: `${q(binOf('wchisp'))} flash ${fwHex}`, note: 'CH55x USB ISP，需按手册进入下载模式后执行' });
  if (binOf('arduinoCli')) addFlash({ key: 'arduino-cli', label: 'arduino-cli upload', available: true, command: `${q(binOf('arduinoCli'))} upload -p <PORT> --fqbn <FQBN> .`, note: '替换 <PORT> 与板卡 <FQBN>' });
  addFlash({ key: 'custom', label: '自定义烧录命令', available: true, command: project.flashCommand || '', note: '手工输入任意烧录命令（在命令框编辑后保存）', custom: true });

  /* 自动识别：只采纳参数完整、可真正执行的方案；识别不到就如实说明原因（不拿占位符命令冒充自动识别） */
  let autoCmd = '';
  let autoTool = '';
  let autoReason = '';
  const BAD_PLACEHOLDER = /<target>|<device>|<chip>|<mcu>|<programmer>/i;
  if (project.flashCommand) { autoCmd = project.flashCommand; autoTool = '当前工程自定义烧录命令'; }
  if (!autoCmd && plan.flash && plan.flash.length) {
    const gen = plan.flash.find((f) => f.command && f.tool !== 'project.flashCommand' && !BAD_PLACEHOLDER.test(f.command));
    if (gen) { autoCmd = gen.command; autoTool = gen.tool; }
  }
  if (!autoCmd && (targetScript || projCfg)) {
    const isTi = /^(MSPM0|MSP432|TM4C|CC26|C2000)/i.test(fam);
    const ocd = flash.find((f) => f.key === (isTi ? 'openocd-ti' : 'openocd-stlink'));
    if (ocd && ocd.available && ocd.command && !BAD_PLACEHOLDER.test(ocd.command)) {
      autoCmd = ocd.command;
      autoTool = `${ocd.label}${targetScript ? `（${targetScript}）` : projCfg ? '（openocd.cfg）' : ''}`;
    }
  }
  if (!autoCmd) {
    const complete = flash.find((f) => f.available && f.command && !f.custom && !BAD_PLACEHOLDER.test(f.command));
    if (complete) { autoCmd = complete.command; autoTool = complete.label; }
  }
  if (!autoCmd) {
    const installed = flash.filter((f) => f.available && f.command && !f.custom);
    if (installed.length && ocdAvailable && !targetScript && !projCfg) {
      autoReason = `已检测到 OpenOCD，但未识别到 ${mcuName || '当前芯片'} 对应的 target 脚本（内置芯片映射和本机 OpenOCD 脚本里都没有）；请选择具体烧录工具并手动填写 target 脚本，或在工程根目录放置 openocd.cfg`;
    } else if (installed.length) {
      autoReason = `已检测到 ${installed.map((x) => x.label).join('、')}，但缺少完整芯片/探针参数，无法自动确定烧录命令；请手动选择工具并补全参数`;
    } else {
      autoReason = '未检测到已安装的烧录工具（OpenOCD / pyOCD / probe-rs / J-Link / STM32CubeProgrammer 等）；可安装后重新识别';
    }
  }
  const flashAuto = {
    key: 'auto', label: '自动识别', auto: true,
    available: !!autoCmd, command: autoCmd || '',
    note: autoTool
      ? `已识别：${autoTool}${/<firmware>/.test(autoCmd) ? '；尚未构建产物，构建后自动带入固件路径' : ''}`
      : `未识别到：${autoReason}`,
    tool: autoTool,
  };
  flash.unshift(flashAuto);

  return {
    ok: true,
    build,
    flash,
    detected: {
      build: { key: 'auto', tool: buildAuto.tool, command: buildAuto.command },
      flash: { key: 'auto', tool: autoTool, command: autoCmd },
    },
    project: { name: project.name, mcu: project.mcu || '', kindLabel: project.kindLabel || '', dir: project.dir || '' },
    summary: matrix.summary,
  };
}

/* ------------------------------ 工具定义 ------------------------------ */
function createToolchainTools(deps) {
  const { getProject, projectStore, builder, serial } = deps;

  function requireProject() {
    const p = getProject();
    if (!p) throw new Error('还没有打开工程：请让用户在界面左侧点击「打开工程」选择嵌入式项目目录，然后重试。');
    return p;
  }
  function resolveInside(baseDir, rel) {
    const raw = String(rel || '').trim();
    if (!raw) throw new Error('缺少文件路径');
    const abs = path.resolve(baseDir, raw);
    const base = path.resolve(baseDir);
    const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    if (norm(abs) !== norm(base) && !norm(abs).startsWith(norm(base) + path.sep)) {
      throw new Error(`路径超出当前工程目录：${raw}`);
    }
    return abs;
  }
  function artifactsOf(p) {
    try { return projectStore.refreshArtifacts(p.dir) || []; } catch (_e) { return []; }
  }
  function latestArtifact(p, exts) {
    const list = artifactsOf(p).filter((a) => exts.includes(a.ext));
    return list[0] || null;
  }
  function ocdSelection(p, a) {
    // 返回 {argsPrefix, source} 用于 openocd 配置
    const projCfg = path.join(p.dir, 'openocd.cfg');
    if (a && a.openocd_cfg) {
      const abs = resolveInside(p.dir, a.openocd_cfg);
      if (!fs.existsSync(abs)) throw new Error('openocd_cfg 不存在: ' + a.openocd_cfg);
      return { argsPrefix: ['-f', relOf(p.dir, abs)], source: 'openocd_cfg' };
    }
    if (fs.existsSync(projCfg)) return { argsPrefix: ['-f', 'openocd.cfg'], source: 'project-openocd.cfg' };
    const chip = chips.lookup(p.mcu);
    const dh = chips.debugHints(chip, {});
    const iface = String((a && a.interface) || 'stlink').replace(/[^A-Za-z0-9_-]/g, '');
    const target = String((a && a.target) || (dh && dh.openocd_target) || '').trim();
    if (!target) {
      return { error: '未指定 openocd target 脚本，且工程 MCU 无内置映射', hint: '传 target: "target/stm32f4x.cfg"（按芯片族），或传 interface/target/openocd_cfg。' };
    }
    const t = /\.cfg$/i.test(target) ? (/[\\/]/.test(target) ? target : `target/${target}`) : `target/${target}.cfg`;
    return { argsPrefix: ['-f', `interface/${iface}.cfg`, '-f', t], source: `interface/${iface}.cfg + ${t}` };
  }

  const defs = [
    /* ------------------------------ 工具链体检 ------------------------------ */
    {
      name: 'toolchain_doctor',
      description: '检测本机 43 项主流嵌入式工具链与开源工具（arm-none-eabi/riscv/xtensa/avr/msp430/armclang GCC、SDCC、Rust、Keil UV4、IAR、CMake/Ninja/Make、PlatformIO、ESP-IDF、Zephyr、Arduino CLI、OpenOCD/pyOCD/probe-rs/J-Link/STM32CubeProgrammer/esptool/picotool/nrfjprog/st-flash/stm32flash/dfu-util/bossac/avrdude/lm4flash/stcgal/wchisp、QEMU/Renode 仿真、GDB/cppcheck/sigrok/ccache 等）的路径与版本；按当前工程类型/MCU 生成构建、烧录、调试/仿真命令方案与缺失项安装提示；apply=true 时把推荐构建命令写入工程配置（不覆盖已有命令）。',
      inputSchema: {
        type: 'object',
        properties: {
          apply: { type: 'boolean', description: '若工程未配置构建命令，把推荐命令写入工程配置，默认 false' },
          refresh: { type: 'boolean', description: '忽略版本缓存重新探测，默认 false' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const matrix = await detectToolchainMatrixAsync(p, { refresh: !!(a && a.refresh) });
        const plan = buildPlan(p, matrix, artifactsOf(p));
        let applied = null;
        if (a && a.apply) {
          if (p.buildCommand) applied = { ok: false, reason: '工程已有构建命令，未覆盖', current: p.buildCommand };
          else if (!plan.build.command || /[<>]/.test(plan.build.command)) applied = { ok: false, reason: '推荐命令不存在或含占位符，未写入', suggested: plan.build.command || null };
          else {
            try {
              projectStore.updateCurrent({ buildCommand: plan.build.command });
              applied = { ok: true, buildCommand: plan.build.command };
              if (typeof deps.onProjectChanged === 'function') {
                try { deps.onProjectChanged(projectStore.getCurrent()); } catch (_e) { /* ignore */ }
              }
            } catch (e) { applied = { ok: false, reason: String(e && e.message ? e.message : e) }; }
          }
        }
        return {
          summary: matrix.summary,
          by_category: matrix.byCategory,
          toolchains: matrix.entries.map((e) => ({ key: e.key, name: e.name, category: e.category, available: e.available, path: e.path || undefined, version: e.version || undefined, install_hint: e.install_hint })),
          build_plan: plan.build,
          flash_plan: plan.flash,
          debug_plan: plan.debug,
          missing_recommended: plan.missing_recommended,
          target_hint: plan.target_hint,
          applied,
          note: '烧录/擦除由人执行或显式要求后用 flash_firmware（高风险需批准）；命令中的 <PORT>/<elf> 需按实际替换。',
        };
      },
    },

    /* ------------------------------ 探针列表 ------------------------------ */
    {
      name: 'probe_list',
      description: '列出本机调试探针与串口：调用 pyocd/probe-rs 列表（若安装）、Windows PnP 识别 ST-Link/J-Link/DAPLink/RP2040 等 USB 设备，以及枚举串口（含厂商/描述）。只读，不连接目标。',
      inputSchema: { type: 'object', properties: {} },
      risk: 'low',
      handler: async () => {
        const probes = [];
        const notes = [];
        const pyocd = elfLib.which('pyocd');
        if (pyocd) {
          const r = elfLib.runSync(pyocd, ['list'], 8000);
          const lines = (r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          for (const l of lines) {
            if (/^#|^--|^$/.test(l)) continue;
            if (/\bST-?LINK|DAPLink|J-?Link|CMSIS|probe|0x[0-9a-f]+:/i.test(l) || /^\d+\s/.test(l)) probes.push({ source: 'pyocd', detail: l.slice(0, 200) });
          }
        }
        const prs = elfLib.which('probe-rs');
        if (prs) {
          const r = elfLib.runSync(prs, ['list'], 8000);
          for (const l of (r.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
            if (/^\[?\d+\]?:?/.test(l) || /VID|PID|ST-?LINK|J-?Link|DAPLink/i.test(l)) probes.push({ source: 'probe-rs', detail: l.slice(0, 200) });
          }
        }
        if (process.platform === 'win32') {
          const ps = "Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -match 'VID_0483|VID_1366|VID_0D28|VID_2E8A' } | Select-Object Status,Class,FriendlyName,InstanceId | ConvertTo-Json -Compress";
          const r = elfLib.runSync('powershell.exe', ['-NoProfile', '-Command', ps], 7000);
          if (r.ok && r.stdout.trim()) {
            try {
              const parsed = JSON.parse(r.stdout.trim());
              const arr = Array.isArray(parsed) ? parsed : [parsed];
              for (const d of arr) {
                if (!d) continue;
                if (/^Error$/i.test(String(d.Status || ''))) continue;
                probes.push({ source: 'usb-pnp', name: d.FriendlyName || '', instance: d.InstanceId || '', status: d.Status || '' });
              }
            } catch (_e) { notes.push('解析 PnP 设备列表失败'); }
          }
        }
        let ports = [];
        try {
          const r = await serial.list();
          if (Array.isArray(r)) ports = r.map((x) => ({ path: x.path, manufacturer: x.manufacturer || '', friendlyName: x.friendlyName || '', vendorId: x.vendorId || '', productId: x.productId || '' }));
          else if (r && r.error) notes.push('串口枚举: ' + r.error);
        } catch (e) { notes.push('串口枚举失败: ' + String(e && e.message ? e.message : e)); }
        return {
          probes,
          serial_ports: ports,
          available_cli: { pyocd: !!pyocd, probe_rs: !!prs, openocd: !!elfLib.which('openocd') },
          ...(notes.length ? { notes } : {}),
          hint: probes.length || ports.length
            ? '有探针/串口可用：可用 target_info 只读连接目标；烧录前确认接线、供电与目标电压。'
            : '未检测到探针或串口：检查 USB 连接与驱动（ST-Link/J-Link/DAPLink/CH340/CP210x）。',
        };
      },
    },

    /* ------------------------------ 只读目标连接 ------------------------------ */
    {
      name: 'target_info',
      description: '通过 OpenOCD 只读连接目标并返回目标信息（init/targets），验证探针、接线、供电与 target 脚本是否正确（不烧录、不改写）。支持 interface=stlink/cmsis-dap/jlink、target 脚本、工程内 openocd.cfg。',
      inputSchema: {
        type: 'object',
        properties: {
          interface: { type: 'string', description: 'OpenOCD interface 名，如 stlink / cmsis-dap / jlink / stlink-dap，默认 stlink' },
          target: { type: 'string', description: 'OpenOCD target 脚本，如 target/stm32f4x.cfg 或 stm32f4x.cfg；省略按工程 MCU 自动映射' },
          openocd_cfg: { type: 'string', description: '工程内 openocd 配置相对路径（优先于 interface/target）' },
          speed: { type: 'number', description: 'SWD/JTAG 速率 kHz，默认 1000' },
          timeout_ms: { type: 'number', description: '超时毫秒 3000~20000，默认 8000' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const ocd = elfLib.which('openocd');
        if (!ocd) return { ok: false, error: '未找到 openocd（安装后加入 PATH，或在「工程」页配置调试工具）', hint: 'toolchain_doctor 可查看本机工具链状态与安装提示。' };
        const sel = ocdSelection(p, a || {});
        if (sel.error) return { ok: false, error: sel.error, hint: sel.hint };
        const speed = clampInt(a && a.speed, 100, 20000, 1000);
        const timeoutMs = clampInt(a && a.timeout_ms, 3000, 20000, 8000);
        const args = [...sel.argsPrefix, '-c', `adapter speed ${speed}; init; targets; shutdown`];
        const command = `${q(ocd)} ${args.map((x) => (/[;\s"]/.test(x) ? `"${x}"` : x)).join(' ')}`;
        const r = spawnSync(ocd, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 });
        const out = `${r.stdout || ''}\n${r.stderr || ''}`;
        const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const timedOut = !!(r.error && (r.error.code === 'ETIMEDOUT' || /timed? ?out/i.test(String(r.error.message || ''))));
        const ok = r.status === 0 && !timedOut;
        const targets = lines.filter((l) => /^Info :\s+.*(Cortex|target|Tap|adapter|clock|speed)/i.test(l) || /^\s*\d+\s+\S+/.test(l)).slice(0, 12);
        const errors = lines.filter((l) => /^Error:|^Warn :|unable to|failed|no device/i.test(l)).slice(0, 6);
        return {
          ok,
          command,
          config_source: sel.source,
          exitCode: r.status,
          timed_out: timedOut,
          targets,
          ...(errors.length ? { errors } : {}),
          output_tail: lines.slice(-10),
          ...(ok ? { note: '只读连接成功；仅执行了 init/targets，未烧录未改写芯片。' }
            : { hint: '连接失败常见原因：探针未插/驱动未装、目标未供电、SWDIO/SWCLK/GND/VTref 接线、interface/target 选错、芯片被读保护。可先 probe_list 看探针，再核对 target 脚本。' }),
        };
      },
    },

    /* ------------------------------ 烧录（高风险，双确认） ------------------------------ */
    {
      name: 'flash_firmware',
      description: '把固件烧录到真实芯片（高风险写操作）：必须显式传 confirm="FLASH" 且安全模式下需界面批准。支持 method=project（工程 flashCommand）/openocd/esptool/idf/pyocd/probe-rs/pio/stcgal（STC 8051 串口 ISP，target 作为协议名）/wchisp（CH55x USB ISP）；烧录前记录产物 SHA-256，执行后返回退出码与日志摘要。默认仍由人执行，只有用户明确要求才使用。',
      inputSchema: {
        type: 'object',
        properties: {
          confirm: { type: 'string', description: '必须为 "FLASH" 表示已确认烧录（会改写芯片 Flash）' },
          method: { type: 'string', enum: ['project', 'openocd', 'esptool', 'idf', 'pyocd', 'probe-rs', 'pio', 'stcgal', 'wchisp'], description: '烧录方式；省略按工程配置与已装工具自动选择' },
          file: { type: 'string', description: '工程内固件文件相对路径；省略取最新 ELF/BIN 产物' },
          port: { type: 'string', description: '串口（esptool/idf 必需），如 COM5' },
          interface: { type: 'string', description: 'OpenOCD interface 名，默认 stlink' },
          target: { type: 'string', description: 'OpenOCD target 脚本（或 pyOCD target 名）' },
          chip: { type: 'string', description: 'esptool/probe-rs 的 chip 名（省略按 MCU 推断）' },
          address: { type: 'string', description: 'BIN 烧录起始地址（esptool），默认 0x10000' },
          env: { type: 'string', description: 'PlatformIO env 名（pio 方式，可选）' },
        },
        required: ['confirm'],
      },
      risk: 'high',
      handler: async (a) => {
        const p = requireProject();
        if (!a || a.confirm !== 'FLASH') {
          return { ok: false, error: '烧录会改写真实芯片 Flash：必须显式传 confirm:"FLASH"，并在安全模式下于界面批准。', required: { confirm: 'FLASH' }, hint: '默认由人执行烧录；用户明确要求时才调用本工具。' };
        }
        const matrix = detectToolchainMatrix(p, {});
        const map = matrix.map;
        const chip = chips.lookup(p.mcu);
        const dh = chips.debugHints(chip, {});
        const famName = chip ? String(chip.family || '') : '';
        let method = String(a.method || '').trim().toLowerCase();
        if (!method) {
          if (p.flashCommand) method = 'project';
          else if (/^STC/i.test(famName)) { if (map.stcgal.available) method = 'stcgal'; }
          else if (/^CH55/i.test(famName)) { if (map.wchisp.available) method = 'wchisp'; }
          else if (p.kind === 'platformio' && map.platformio.available) method = 'pio';
          else if (p.kind === 'esp-idf' && map.espIdf.available) method = 'idf';
          else if (dh && dh.esptool_chip && map.esptool.available) method = 'esptool';
          else if (map.openocd.available) method = 'openocd';
          else if (map.pyocd.available) method = 'pyocd';
          else if (map.probeRs.available) method = 'probe-rs';
        }
        if (!method) {
          return { ok: false, error: '无法自动选择烧录方式：请显式传 method（project/openocd/esptool/idf/pyocd/probe-rs/pio/stcgal/wchisp）并确认对应工具已安装。', available: ['project', 'openocd', 'esptool', 'idf', 'pyocd', 'probe-rs', 'pio', 'stcgal', 'wchisp'] };
        }
        const relArt = (exts) => {
          if (a.file) {
            const abs = resolveInside(p.dir, a.file);
            if (!fs.existsSync(abs)) throw new Error('固件文件不存在: ' + a.file);
            return { rel: relOf(p.dir, abs), abs };
          }
          const art = latestArtifact(p, exts);
          if (!art) return null;
          return { rel: relOf(p.dir, art.absPath), abs: art.absPath };
        };
        let command = '';
        if (method === 'project') {
          if (!p.flashCommand) return { ok: false, error: '工程未配置烧录命令（请在「工程」页填写 flashCommand，或指定其它 method）。' };
          command = p.flashCommand;
        } else if (method === 'openocd') {
          if (!map.openocd.available) return { ok: false, error: '未找到 openocd，无法用 OpenOCD 烧录。' };
          const sel = ocdSelection(p, a);
          if (sel.error) return { ok: false, error: sel.error, hint: sel.hint };
          const f = relArt(['elf', 'axf', 'hex', 'bin']);
          if (!f) return { ok: false, error: '工程内没有 ELF/HEX/BIN 产物，请先构建。' };
          command = `${q(map.openocd.path)} ${sel.argsPrefix.map((x) => q(x)).join(' ')} -c "program {${f.rel}} verify reset exit"`;
        } else if (method === 'esptool') {
          if (!map.esptool.available) return { ok: false, error: '未找到 esptool.py/esptool。' };
          const port = String((a && a.port) || (p.serial && p.serial.port) || '').trim();
          if (!port) return { ok: false, error: 'esptool 需要串口 port（如 COM5），请传入 port 或在「工程/设备」填写默认串口。' };
          const f = relArt(['bin']);
          if (!f) return { ok: false, error: '工程内没有 BIN 产物，请先构建或通过 file 指定。' };
          const chipName = (a && a.chip) || (dh && dh.esptool_chip) || (chip && chip.family ? chip.family.toLowerCase().replace('-', '') : '');
          if (!chipName) return { ok: false, error: '无法推断 esptool chip 名，请传 chip。' };
          const addr = (a && a.address) || '0x10000';
          command = `${q(map.esptool.path)} --chip ${chipName} -p ${port} -b 460800 write_flash ${addr} ${q(f.rel)}`;
        } else if (method === 'idf') {
          if (!map.espIdf.available) return { ok: false, error: '未找到 idf.py（需在 ESP-IDF 环境内）。' };
          const port = String((a && a.port) || (p.serial && p.serial.port) || '').trim();
          if (!port) return { ok: false, error: 'idf.py flash 需要串口 port（如 COM5）。' };
          command = `${q(map.espIdf.path)} -p ${port} flash`;
        } else if (method === 'pyocd') {
          if (!map.pyocd.available) return { ok: false, error: '未找到 pyocd。' };
          const f = relArt(['elf', 'axf', 'hex', 'bin']);
          if (!f) return { ok: false, error: '工程内没有固件产物，请先构建。' };
          const target = (a && a.target) || (chip && chip.family ? String(chip.family).toLowerCase() : '');
          if (!target) return { ok: false, error: '无法推断 pyOCD target，请传 target。' };
          command = `${q(map.pyocd.path)} flash -t ${target} ${q(f.rel)}`;
        } else if (method === 'probe-rs') {
          if (!map.probeRs.available) return { ok: false, error: '未找到 probe-rs。' };
          const f = relArt(['elf', 'axf', 'hex', 'bin']);
          if (!f) return { ok: false, error: '工程内没有固件产物，请先构建。' };
          const chipName = (a && a.chip) || p.mcu || (chip && chip.family) || '';
          if (!chipName) return { ok: false, error: '无法推断 probe-rs chip 名，请传 chip。' };
          command = `${q(map.probeRs.path)} download --chip ${chipName} ${q(f.rel)}`;
        } else if (method === 'pio') {
          if (!map.platformio.available) return { ok: false, error: '未找到 pio。' };
          command = `${q(map.platformio.path)} run${a.env ? ' -e ' + a.env : ''} -t upload`;
        } else if (method === 'stcgal') {
          if (!map.stcgal.available) return { ok: false, error: '未找到 stcgal（pip install stcgal）。' };
          const port = String((a && a.port) || (p.serial && p.serial.port) || '').trim();
          if (!port) return { ok: false, error: 'stcgal 需要串口 port（如 COM5），请传入 port 或在「工程/设备」填写默认串口。', hint: 'STC 串口 ISP 需冷启动握手：命令启动后给目标断电再上电。' };
          const f = relArt(['hex', 'ihx']);
          if (!f) return { ok: false, error: '工程内没有 HEX/IHX 产物（SDCC packihx 或 Keil C51 生成 .hex），请先构建或通过 file 指定。' };
          const proto = (a && a.target) || '';
          command = `${q(map.stcgal.path)} -p ${port}${proto ? ` -P ${proto}` : ''} ${q(f.rel)}`;
        } else if (method === 'wchisp') {
          if (!map.wchisp.available) return { ok: false, error: '未找到 wchisp（cargo install wchisp 或下载 Releases）。' };
          const f = relArt(['bin', 'hex']);
          if (!f) return { ok: false, error: '工程内没有 BIN/HEX 产物，请先构建或通过 file 指定。', hint: 'CH55x 需按手册进入 USB 下载模式后再烧录（wchisp/WCHISPTool）。' };
          command = `${q(map.wchisp.path)} flash ${q(f.rel)}`;
        } else {
          return { ok: false, error: `未知 method: ${method}`, available: ['project', 'openocd', 'esptool', 'idf', 'pyocd', 'probe-rs', 'pio', 'stcgal', 'wchisp'] };
        }
        if (builder.isRunning()) return { ok: false, error: '已有构建/烧录任务正在运行，请等待完成或先停止。' };
        const mainArt = a.file ? relArt(['elf', 'axf', 'hex', 'bin']) : latestArtifact(p, ['elf', 'axf', 'hex', 'bin']);
        let sha = '';
        if (mainArt && mainArt.abs && fs.existsSync(mainArt.abs)) { try { sha = sha256File(mainArt.abs); } catch (_e) { sha = ''; } }
        const start = builder.start(p, { command, kind: 'flash' });
        if (!start.started) return { ok: false, error: start.error || '烧录启动失败', command };
        const r = await builder.waitDone();
        return {
          ok: !!r.ok, method, command,
          exitCode: r.exitCode, duration_ms: r.durationMs,
          errors: r.errors, warnings: r.warnings, errorLines: r.errorLines || [],
          tail: (r.tail || []).slice(-30),
          artifact: mainArt ? { path: relOf(p.dir, mainArt.absPath || mainArt.abs), sha256: sha || undefined } : undefined,
          note: '烧录命令已执行；请人工确认设备实际运行与版本日志（烧录成功 ≠ 功能通过）。',
        };
      },
    },

    /* ------------------------------ 只读读取目标内存 ------------------------------ */
    {
      name: 'target_memory',
      description: '通过 OpenOCD 只读读取目标内存/外设寄存器（mdw/mdh/mdb）：支持 ELF 符号名（自动解析地址，可加 offset）或显式十六进制 address；count/width 可调。用于不启动 GDB 时核对运行期变量、状态结构体与外设寄存器当前值（只读，不写内存，不 halt 后恢复）。',
      inputSchema: {
        type: 'object',
        properties: {
          symbol: { type: 'string', description: 'ELF 符号名（如 g_counter / uwTick），自动查地址' },
          address: { type: 'string', description: '显式地址（如 0x20000000 或 0x40010000）；与 symbol 二选一' },
          offset: { type: 'number', description: '在符号/地址基础上加偏移（字节），默认 0' },
          count: { type: 'number', description: '读取个数 1~32，默认 4' },
          width: { type: 'number', enum: [8, 16, 32], description: '读取宽度（位），默认 32' },
          interface: { type: 'string', description: 'OpenOCD interface 名，默认 stlink' },
          target: { type: 'string', description: 'OpenOCD target 脚本，省略按工程 MCU 自动映射' },
          openocd_cfg: { type: 'string', description: '工程内 openocd 配置相对路径' },
          speed: { type: 'number', description: 'SWD/JTAG 速率 kHz，默认 1000' },
          timeout_ms: { type: 'number', description: '超时毫秒 3000~20000，默认 8000' },
        },
      },
      risk: 'low',
      handler: async (a) => {
        const p = requireProject();
        const ocd = elfLib.which('openocd');
        if (!ocd) return { ok: false, error: '未找到 openocd（安装后加入 PATH）', hint: 'toolchain_doctor 可查看本机工具链状态。' };
        const width = [8, 16, 32].includes(Number(a && a.width)) ? Number(a.width) : 32;
        const count = clampInt(a && a.count, 1, 32, 4);
        const offset = Number.isFinite(Number(a && a.offset)) ? Math.round(Number(a.offset)) : 0;
        let addr = NaN;
        let symbolInfo = null;
        if (a && a.symbol) {
          const art = artifactsOf(p).find((x) => x.ext === 'elf' || x.ext === 'axf' || x.ext === 'out');
          if (!art) return { ok: false, error: '读取符号需要 ELF 产物：请先构建。' };
          try {
            const elf = elfLib.readElf(art.absPath);
            const name = String(a.symbol);
            const sym = elf.symbols.find((s) => s.name === name) || elf.symbols.find((s) => s.name.toLowerCase() === name.toLowerCase());
            if (!sym) return { ok: false, error: `ELF 中没有符号 ${name}`, hint: '用 symbol_lookup { query } 查找准确符号名（注意 static 变量/优化后可能改名或消失）。' };
            addr = ((sym.addr & ~1) >>> 0) + offset;
            symbolInfo = { name: sym.name, base: '0x' + ((sym.addr & ~1) >>> 0).toString(16).toUpperCase(), size: sym.size, type: elfLib.symTypeName(sym.type) };
          } catch (e) { return { ok: false, error: 'ELF 解析失败: ' + String(e && e.message ? e.message : e) }; }
        } else if (a && a.address !== undefined && a.address !== null && String(a.address).trim() !== '') {
          const raw = String(a.address).trim();
          addr = (/^0x[0-9a-f]+$/i.test(raw) ? parseInt(raw, 16) : (/^\d+$/.test(raw) ? Number(raw) : NaN));
          if (!Number.isFinite(addr)) return { ok: false, error: 'address 格式不正确（示例：0x20000000）' };
          addr = (addr + offset) >>> 0;
        } else {
          return { ok: false, error: '需要提供 symbol 或 address 之一' };
        }
        const sel = ocdSelection(p, a || {});
        if (sel.error) return { ok: false, error: sel.error, hint: sel.hint };
        const speed = clampInt(a && a.speed, 100, 20000, 1000);
        const timeoutMs = clampInt(a && a.timeout_ms, 3000, 20000, 8000);
        const cmdWord = width === 8 ? 'mdb' : width === 16 ? 'mdh' : 'mdw';
        const addrHex = '0x' + (addr >>> 0).toString(16).toUpperCase();
        const args = [...sel.argsPrefix, '-c', `adapter speed ${speed}; init; ${cmdWord} ${addrHex} ${count}; shutdown`];
        const command = `${q(ocd)} ${args.map((x) => (/[;\s"]/.test(x) ? `"${x}"` : x)).join(' ')}`;
        const r = spawnSync(ocd, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 });
        const outText = `${r.stdout || ''}\n${r.stderr || ''}`;
        const lines = outText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const timedOut = !!(r.error && (r.error.code === 'ETIMEDOUT' || /timed? ?out/i.test(String(r.error.message || ''))));
        const ok = r.status === 0 && !timedOut;
        const parsed = parseOcdMemOutput(outText, width);
        const errors = lines.filter((l) => /^Error:|^Warn :|unable to|failed|no device/i.test(l)).slice(0, 5);
        if (!ok) {
          return {
            ok: false, command, address: addrHex, ...(symbolInfo ? { symbol: symbolInfo } : {}),
            errors, output_tail: lines.slice(-8),
            hint: '读取失败：确认探针/目标供电/接线与 interface/target 配置（可先 target_info 验证连接）；某些芯片运行中读内存需先 halt 或需 DAP 访问。',
          };
        }
        const values = parsed.values.map((v) => ({ hex: '0x' + (v >>> 0).toString(16).toUpperCase().padStart(width / 4, '0'), dec: v >>> 0 }));
        return {
          ok: true, command,
          target: { symbol: symbolInfo ? symbolInfo.name : undefined, base: symbolInfo ? symbolInfo.base : undefined },
          address: addrHex, width, count,
          values: width === 32 ? values : parsed.rows,
          ...(width !== 32 ? { flat_values: values } : {}),
          ...(errors.length ? { warnings: errors } : {}),
          note: '只读读取（mdw/mdh/mdb），未写入目标；目标运行中读取可能因时钟/低功耗/总线状态失败。',
        };
      },
    },
  ];
  return defs;
}

module.exports = { createToolchainTools, detectToolchainMatrix, detectToolchainMatrixAsync, buildPlan, parseOcdMemOutput, toolchainOptions };
