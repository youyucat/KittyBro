/* 嵌入式配置审查：FreeRTOSConfig.h / sdkconfig / prj.conf / 链接脚本 heap&stack / platformio.ini。
 * 纯静态、确定性规则：抽取关键配置并检查常见默认坑（堆占 RAM、栈溢出检测、assert、任务栈大小等）。 */
const path = require('path');
const { walk, readText } = require('./project.cjs');
const { resolveDefine, parseSizeBytes } = require('./numexpr.cjs');

const SKIP = new Set(['node_modules', '.git', '.svn', '.hg', '.idea', '.vs', 'dist', 'out', 'obj', 'build', 'Debug', 'Release', 'third_party', '__pycache__', '.venv', 'venv', 'managed_components']);
const CONFIG_NAME_RE = /^(freertosconfig.*\.h|sdkconfig(\.defaults.*)?|prj\.conf|platformio\.ini|.*\.conf|.*\.ld)$/i;

function stripComments(text) {
  return String(text || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').replace(/\\\r?\n/g, ' ');
}
function parseDefines(text) {
  const clean = stripComments(text);
  const defs = {};
  const re = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)[ \t]+(.+?)[ \t]*$/gm;
  let m;
  while ((m = re.exec(clean))) if (defs[m[1]] === undefined) defs[m[1]] = m[2].trim();
  return defs;
}
function parseKv(text) {
  const kv = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '').trim();
    const m = line.match(/^(CONFIG_[A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (/^".*"$/.test(v)) v = v.slice(1, -1);
    kv[m[1]] = v;
  }
  return kv;
}
function toNum(v) {
  if (v === undefined || v === null) return NaN;
  const s = String(v).trim().replace(/^"|"$/g, '');
  if (/^-?0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
  if (/^-?\d+$/.test(s)) return Number(s);
  const n = parseSizeBytes(s);
  return Number.isFinite(n) ? n : NaN;
}

function auditProjectConfigs(projectDir, project, opts) {
  const baseDir = (opts && opts.path) ? path.resolve(projectDir, opts.path) : path.resolve(projectDir);
  const p = project || {};
  const allFiles = walk(baseDir, { maxDepth: 6, skipDirs: SKIP, fileTest: (name) => CONFIG_NAME_RE.test(name) });
  const filesByKind = { freertos: [], sdkconfig: [], zephyr: [], linker: [], platformio: [] };
  for (const f of allFiles) {
    const name = path.basename(f).toLowerCase();
    if (/^freertosconfig.*\.h$/.test(name)) filesByKind.freertos.push(f);
    else if (/^sdkconfig/.test(name)) filesByKind.sdkconfig.push(f);
    else if (name === 'prj.conf' || name.endsWith('.conf')) {
      const txt = readText(f, 20000);
      if (name === 'prj.conf' || /CONFIG_[A-Za-z0-9_]+\s*=/.test(txt)) filesByKind.zephyr.push(f);
    } else if (/\.ld$/i.test(name)) filesByKind.linker.push(f);
    else if (name === 'platformio.ini') filesByKind.platformio.push(f);
  }
  for (const k of Object.keys(filesByKind)) {
    filesByKind[k].sort((a, b) => a.length - b.length || a.localeCompare(b));
    filesByKind[k] = filesByKind[k].slice(0, k === 'linker' ? 4 : 3);
  }
  const findings = [];
  const add = (severity, area, key, value, issue, suggestion) => {
    findings.push({ severity, area, key, value: value === undefined ? null : value, issue, suggestion });
  };
  const filesRead = [];
  const settings = {};

  // 供 hook 检查：按需扫描工程源码
  let hookScan = null;
  const findHook = (name) => {
    const patterns = {
      vApplicationStackOverflowHook: /vApplicationStackOverflowHook\s*\(/,
      vApplicationMallocFailedHook: /vApplicationMallocFailedHook\s*\(/,
    };
    if (!patterns[name]) return '';
    if (!hookScan) {
      hookScan = new Map();
      const cFiles = walk(path.resolve(projectDir), { maxDepth: 6, skipDirs: SKIP, fileTest: (n) => /\.(c|cc|cpp)$/i.test(n) }).slice(0, 800);
      let scanned = 0;
      for (const f of cFiles) {
        if (scanned++ > 600) break;
        if (hookScan.has('vApplicationStackOverflowHook') && hookScan.has('vApplicationMallocFailedHook')) break;
        const t = readText(f, 300000);
        if (!t) continue;
        const rel = path.relative(projectDir, f).replace(/\\/g, '/');
        for (const [hook, re] of Object.entries(patterns)) {
          if (!hookScan.has(hook) && re.test(t)) hookScan.set(hook, rel);
        }
      }
    }
    return hookScan.get(name) || '';
  };

  /* ---------- FreeRTOSConfig.h ---------- */
  if (filesByKind.freertos.length) {
    const f = filesByKind.freertos[0];
    const text = readText(f, 60000);
    filesRead.push({ path: path.relative(projectDir, f).replace(/\\/g, '/'), kind: 'freertos' });
    const defs = parseDefines(text);
    const val = (k) => (defs[k] !== undefined ? resolveDefine(k, defs) : NaN);
    const pick = ['configTOTAL_HEAP_SIZE', 'configMINIMAL_STACK_SIZE', 'configMAX_PRIORITIES', 'configTICK_RATE_HZ',
      'configCPU_CLOCK_HZ', 'configCHECK_FOR_STACK_OVERFLOW', 'configUSE_MALLOC_FAILED_HOOK', 'configUSE_PREEMPTION',
      'configMAX_SYSCALL_INTERRUPT_PRIORITY', 'configPRIO_BITS', 'configSUPPORT_DYNAMIC_ALLOCATION', 'configSUPPORT_STATIC_ALLOCATION', 'configUSE_TIMERS'];
    const fr = {};
    for (const k of pick) {
      const v = val(k);
      fr[k] = { defined: defs[k] !== undefined, value: Number.isFinite(v) ? v : undefined, raw: defs[k] };
    }
    settings.freertos = { file: path.relative(projectDir, f).replace(/\\/g, '/'), ...fr };
    const ramBytes = p.ramKb ? p.ramKb * 1024 : null;
    const heap = fr.configTOTAL_HEAP_SIZE.value;
    if (Number.isFinite(heap) && ramBytes) {
      const pct = Math.round((heap / ramBytes) * 1000) / 10;
      if (heap > ramBytes) add('high', 'freertos', 'configTOTAL_HEAP_SIZE', heap, `堆 ${Math.round(heap / 1024)}KB 超过 RAM 容量 ${p.ramKb}KB`, '缩小堆或改用静态分配；核对链接脚本剩余 RAM 与栈。');
      else if (pct >= 50) add('medium', 'freertos', 'configTOTAL_HEAP_SIZE', heap, `堆占 RAM ${pct}%（${Math.round(heap / 1024)}KB / ${p.ramKb}KB）`, '为栈与其他缓冲留余量，结合运行时堆高水位调整。');
    }
    const so = fr.configCHECK_FOR_STACK_OVERFLOW;
    if (!so.defined || !so.value) {
      add('medium', 'freertos', 'configCHECK_FOR_STACK_OVERFLOW', so.value, '未启用栈溢出检测', '设为 2 并实现 vApplicationStackOverflowHook（打印任务名/复位）；对栈溢出导致的随机 HardFault 很有帮助。');
    } else {
      const hook = findHook('vApplicationStackOverflowHook');
      if (!hook) add('high', 'freertos', 'vApplicationStackOverflowHook', so.value, '已启用栈溢出检测但工程中未找到 vApplicationStackOverflowHook 实现', '实现该 hook（常见于 main.c/FreeRTOS hooks 文件），否则溢出后难以定位任务。');
    }
    if (!/^[ \t]*#[ \t]*define[ \t]+configASSERT\b/m.test(stripComments(text))) {
      add('medium', 'freertos', 'configASSERT', undefined, '未定义 configASSERT', '定义 configASSERT 为断言处理（记录文件/行号后停机或复位），可提前暴露非法配置与优先级问题。');
    }
    const mh = fr.configUSE_MALLOC_FAILED_HOOK;
    if (mh.defined && mh.value) {
      if (!findHook('vApplicationMallocFailedHook')) add('high', 'freertos', 'vApplicationMallocFailedHook', mh.value, '已启用分配失败钩子但未找到实现', '实现 vApplicationMallocFailedHook 以便堆耗尽时定位。');
    } else {
      add('low', 'freertos', 'configUSE_MALLOC_FAILED_HOOK', mh.value, '未启用内存分配失败钩子', '建议设为 1 并实现 vApplicationMallocFailedHook。');
    }
    const minStack = fr.configMINIMAL_STACK_SIZE.value;
    if (Number.isFinite(minStack) && minStack < 96) add('low', 'freertos', 'configMINIMAL_STACK_SIZE', minStack, `最小任务栈 ${minStack}（字）偏小`, '常见最小值 128 字（512B）；回调/日志/浮点任务应更大并用高水位实测。');
    const tick = fr.configTICK_RATE_HZ.value;
    if (Number.isFinite(tick) && (tick < 100 || tick > 1000)) add('low', 'freertos', 'configTICK_RATE_HZ', tick, `tick 频率 ${tick}Hz 可能不合适`, '控制环常用 1000Hz，低功耗常用 100Hz；注意 1ms 调度粒度与延迟抖动。');
    if (fr.configUSE_PREEMPTION.defined && fr.configUSE_PREEMPTION.value === 0) {
      add('info', 'freertos', 'configUSE_PREEMPTION', 0, '当前为协作式调度', '确认任务都会主动让出；实时控制通常使用抢占式（1）。');
    }
  }

  /* ---------- sdkconfig (ESP-IDF) ---------- */
  if (filesByKind.sdkconfig.length) {
    const f = filesByKind.sdkconfig[0];
    const text = readText(f, 200000);
    filesRead.push({ path: path.relative(projectDir, f).replace(/\\/g, '/'), kind: 'esp-idf sdkconfig' });
    const kv = parseKv(text);
    const pick = ['CONFIG_FREERTOS_HZ', 'CONFIG_ESP_MAIN_TASK_STACK_SIZE', 'CONFIG_ESPTOOLPY_FLASHSIZE',
      'CONFIG_COMPILER_OPTIMIZATION', 'CONFIG_PARTITION_TABLE_CUSTOM', 'CONFIG_ESP_SYSTEM_PANIC', 'CONFIG_FREERTOS_UNICORE'];
    const s = {};
    for (const k of pick) s[k] = kv[k] !== undefined ? kv[k] : undefined;
    const soKeys = Object.keys(kv).filter((k) => k.startsWith('CONFIG_FREERTOS_CHECK_STACKOVERFLOW'));
    for (const k of soKeys) s[k] = kv[k];
    settings.esp_idf = { file: path.relative(projectDir, f).replace(/\\/g, '/'), ...s };
    const hz = toNum(kv.CONFIG_FREERTOS_HZ);
    if (Number.isFinite(hz) && (hz < 100 || hz > 1000)) add('low', 'esp-idf', 'CONFIG_FREERTOS_HZ', hz, `FreeRTOS tick ${hz}Hz 可能不合适`, '常用 1000Hz；关注功耗与节拍中断开销。');
    const mainStack = toNum(kv.CONFIG_ESP_MAIN_TASK_STACK_SIZE);
    if (Number.isFinite(mainStack) && mainStack < 3072) add('medium', 'esp-idf', 'CONFIG_ESP_MAIN_TASK_STACK_SIZE', mainStack, `主任务栈 ${mainStack} 字节偏小`, 'ESP-IDF 主任务默认 3584；WiFi/日志/JSON 常需 4096+，用 uxTaskGetStackHighWaterMark 实测。');
    if (soKeys.some((k) => /_NONE$/.test(k) && kv[k] === 'y')) add('medium', 'esp-idf', 'CONFIG_FREERTOS_CHECK_STACKOVERFLOW', 'NONE', '栈溢出检测被关闭', '启用 CONFIG_FREERTOS_CHECK_STACKOVERFLOW_CANARY（或更强选项）。');
    else if (!soKeys.length) add('low', 'esp-idf', 'CONFIG_FREERTOS_CHECK_STACKOVERFLOW', undefined, '未显式配置栈溢出检测', '确认 sdkconfig 中已启用 canary/边界检测。');
    if (kv.CONFIG_COMPILER_OPTIMIZATION === '-Og' || kv.CONFIG_COMPILER_OPTIMIZATION === undefined) {
      add('info', 'esp-idf', 'CONFIG_COMPILER_OPTIMIZATION', kv.CONFIG_COMPILER_OPTIMIZATION, '当前优化等级为调试友好（-Og/默认）', '发布固件可评估 -Os 减体积或 -O2 提性能，并对比 analyze_memory 结果。');
    }
  }

  /* ---------- Zephyr prj.conf / *.conf ---------- */
  if (filesByKind.zephyr.length) {
    const f = filesByKind.zephyr[0];
    const text = readText(f, 60000);
    filesRead.push({ path: path.relative(projectDir, f).replace(/\\/g, '/'), kind: 'zephyr conf' });
    const kv = parseKv(text);
    const pick = ['CONFIG_MAIN_STACK_SIZE', 'CONFIG_SYSTEM_WORKQUEUE_STACK_SIZE', 'CONFIG_ASSERT', 'CONFIG_HW_STACK_PROTECTION',
      'CONFIG_STACK_SENTINEL', 'CONFIG_THREAD_NAME', 'CONFIG_LOG', 'CONFIG_LOG_MODE_MINIMAL', 'CONFIG_REBOOT'];
    const z = {};
    for (const k of pick) z[k] = kv[k] !== undefined ? kv[k] : undefined;
    settings.zephyr = { file: path.relative(projectDir, f).replace(/\\/g, '/'), ...z };
    const ms = toNum(kv.CONFIG_MAIN_STACK_SIZE);
    if (Number.isFinite(ms) && ms < 1024) add('medium', 'zephyr', 'CONFIG_MAIN_STACK_SIZE', ms, `主线程栈 ${ms} 字节偏小`, '默认常见 1024+；打印/浮点/shell 需更大，结合栈哨兵实测。');
    const ws = toNum(kv.CONFIG_SYSTEM_WORKQUEUE_STACK_SIZE);
    if (Number.isFinite(ws) && ws < 1024) add('medium', 'zephyr', 'CONFIG_SYSTEM_WORKQUEUE_STACK_SIZE', ws, `系统工作队列栈 ${ws} 字节偏小`, '中断下半部/延时工作在此执行，建议 ≥1024 并实测。');
    if (kv.CONFIG_ASSERT !== 'y') add('medium', 'zephyr', 'CONFIG_ASSERT', kv.CONFIG_ASSERT, '未开启 CONFIG_ASSERT', '开发阶段开启 ASSERT；发布按需保留关键检查。');
    if (kv.CONFIG_HW_STACK_PROTECTION !== 'y' && kv.CONFIG_STACK_SENTINEL !== 'y') {
      add('low', 'zephyr', 'CONFIG_HW_STACK_PROTECTION', undefined, '未开启栈保护/哨兵', '至少开启 CONFIG_STACK_SENTINEL（或硬件栈保护）以便尽早发现栈溢出。');
    }
  }

  /* ---------- 链接脚本 heap/stack ---------- */
  if (filesByKind.linker.length) {
    const linkerInfo = [];
    for (const f of filesByKind.linker) {
      const text = readText(f, 200000);
      const stackM = text.match(/_Min_Stack_Size\s*=\s*([^;]+);/);
      const heapM = text.match(/_Min_Heap_Size\s*=\s*([^;]+);/);
      if (!stackM && !heapM) continue;
      const info = {
        file: path.relative(projectDir, f).replace(/\\/g, '/'),
        min_stack_bytes: stackM ? parseSizeBytes(stackM[1]) : undefined,
        min_heap_bytes: heapM ? parseSizeBytes(heapM[1]) : undefined,
      };
      for (const k of Object.keys(info)) if (typeof info[k] === 'number' && !Number.isFinite(info[k])) info[k] = undefined;
      linkerInfo.push(info);
      filesRead.push({ path: info.file, kind: 'linker' });
      if (Number.isFinite(info.min_stack_bytes) && info.min_stack_bytes < 1024) {
        add('medium', 'linker', '_Min_Stack_Size', info.min_stack_bytes, `链接脚本最小栈仅 ${info.min_stack_bytes} 字节`, '中断嵌套 + 局部大数组容易超过；建议 ≥1KB 起步并结合故障/栈高水位核对。');
      }
      if (Number.isFinite(info.min_stack_bytes) && p.ramKb && info.min_stack_bytes > p.ramKb * 1024 * 0.5) {
        add('medium', 'linker', '_Min_Stack_Size', info.min_stack_bytes, `最小栈 ${info.min_stack_bytes} 字节超过 RAM 一半（${p.ramKb}KB）`, '核对 RAM 是否够用；`analyze_memory` 看静态占用与余量。');
      }
    }
    if (linkerInfo.length) settings.linker = linkerInfo;
  }

  /* ---------- platformio.ini ---------- */
  if (filesByKind.platformio.length) {
    const f = filesByKind.platformio[0];
    const text = readText(f, 100000);
    filesRead.push({ path: path.relative(projectDir, f).replace(/\\/g, '/'), kind: 'platformio' });
    const envs = [];
    let cur = null;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.replace(/[#;].*$/, '').trim();
      if (!line) continue;
      const sec = line.match(/^\[env:([^\]]+)\]$/);
      if (sec) { cur = { name: sec[1] }; envs.push(cur); continue; }
      if (/^\[/.test(line)) { cur = null; continue; }
      if (!cur) continue;
      const kv = line.match(/^([A-Za-z_][\w-]*)\s*=\s*(.*)$/);
      if (kv && ['board', 'platform', 'framework', 'upload_protocol', 'debug_tool', 'monitor_speed', 'monitor_filters', 'build_flags', 'lib_deps'].includes(kv[1])) cur[kv[1]] = kv[2].trim();
    }
    settings.platformio = { file: path.relative(projectDir, f).replace(/\\/g, '/'), envs: envs.slice(0, 12) };
    for (const e of envs) {
      if (e.framework === 'arduino') add('info', 'platformio', `env:${e.name}.framework`, 'arduino', '使用 Arduino 框架', '注意 C++ 异常/RTTI 与动态分配开销；对实时性敏感处可用 ESP-IDF/Zephyr 或裸机。');
      if (!e.monitor_speed) add('low', 'platformio', `env:${e.name}.monitor_speed`, undefined, '未配置 monitor_speed', '设置与固件一致的波特率（常见 115200），避免串口日志乱码。');
    }
  }

  if (!filesRead.length) {
    add('info', 'general', 'configs', undefined, '未发现常见 RTOS/链接脚本/PlatformIO 配置文件', '如工程使用 FreeRTOS/Zephyr/ESP-IDF/裸机链接脚本，请确认格式或把配置放在工程目录内。');
  }
  const order = { high: 0, medium: 1, low: 2, info: 3 };
  findings.sort((a, b) => (order[a.severity] - order[b.severity]) || a.area.localeCompare(b.area));
  const summary = { high: 0, medium: 0, low: 0, info: 0 };
  for (const x of findings) summary[x.severity] = (summary[x.severity] || 0) + 1;
  return {
    files_read: filesRead,
    settings,
    findings: findings.slice(0, 40),
    summary,
    note: '静态配置审查基于常见默认坑与典型值，阈值可按工程实际调整；未涉及的配置项保持原样即可。',
  };
}

module.exports = { auditProjectConfigs, parseDefines, parseKv };
