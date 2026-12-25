/* 嵌入式风险静态扫描（确定性规则）：
 *  - isr-block / isr-print / isr-alloc / isr-loop：中断处理函数里的高风险调用
 *  - unsafe-libc：不安全字符串/格式化函数
 *  - large-stack：函数内大局部数组（易导致栈溢出）
 * 先屏蔽注释与字符串再匹配，降低误报。 */

const RULES = {
  'isr-block': { severity: 'high', label: 'ISR 中阻塞延时' },
  'isr-print': { severity: 'high', label: 'ISR 中打印/阻塞发送' },
  'isr-alloc': { severity: 'high', label: 'ISR 中动态内存分配' },
  'isr-loop': { severity: 'medium', label: 'ISR 中死循环' },
  'isr-rtos-api': { severity: 'high', label: 'ISR 中调用非 FromISR API' },
  'isr-float': { severity: 'medium', label: 'ISR 中使用浮点' },
  'critical-block': { severity: 'high', label: '临界区内阻塞/耗时操作' },
  'unsafe-libc': { severity: 'medium', label: '不安全库函数' },
  'large-stack': { severity: 'medium', label: '函数内大局部数组' },
  'dynamic-alloc': { severity: 'low', label: '动态内存分配' },
};
const DEFAULT_RULES = ['isr-block', 'isr-print', 'isr-alloc', 'isr-loop', 'isr-rtos-api', 'isr-float', 'critical-block', 'unsafe-libc', 'large-stack'];

const ISR_DELAY_RE = /\b(HAL_Delay|vTaskDelay|xTaskDelay\w*|osDelay\w*|rt_thread_mdelay|delay_ms|delay_us|Delay_ms|Delay_us|mdelay|udelay|sleep_ms|sleep_us|DWT_Delay\w*)\s*\(/g;
const ISR_PRINT_RE = /\b(printf|sprintf|snprintf|vprintf|vsprintf|puts|HAL_UART_Transmit|ESP_LOG[IEWD]|log_i|log_w|log_e|serial_printf)\s*\(/g;
const ISR_ALLOC_RE = /\b(malloc|calloc|realloc|free|pvPortMalloc|vPortFree|osMalloc|osFree|kmalloc|kfree)\s*\(/g;
const ISR_LOOP_RE = /\bwhile\s*\(\s*(?:1|true)\s*\)|\bfor\s*\(\s*;\s*;\s*\)/g;
const RTOS_API_RE = /\b(xQueue(?:Send|SendToBack|SendToFront|Receive|Peek|Overwrite|Reset|SpacesAvailable|MessagesWaiting)(?:FromISR)?|xSemaphore(?:Take|Give|TakeRecursive|GiveRecursive|CreateBinary|CreateCounting|CreateMutex)(?:FromISR)?|xEventGroup(?:SetBits|ClearBits|WaitBits|Sync)(?:FromISR)?|xTaskNotify(?:Give|Wait|StateClear|StateSet|AndQuery)(?:FromISR)?|xTaskDelayUntil|vTaskDelay|vTaskDelayUntil|vTaskSuspend|vTaskResume|xTaskResume(?:FromISR)?|xTaskSuspend|xTaskCreate(?:Static)?|vTaskDelete|xTaskDelete|vTaskSuspendAll|vTaskResumeAll|xTimer(?:Create|Start|Stop|Reset|Delete)(?:FromISR)?|vTaskPrioritySet|xTaskPrioritySet)\s*\(/g;
const ISR_FLOAT_RE = /\b(float|double)\b|\b(sinf?|cosf?|sqrtf?|atan2f?|powf?|logf?|expf?|fabsf?)\s*\(/g;
const CRIT_ENTER_RE = /\b(taskENTER_CRITICAL|portENTER_CRITICAL|vPortEnterCritical|__disable_irq|local_irq_save|rt_enter_critical|irq_lock)\s*\(/g;
const CRIT_EXIT_RE = /\b(taskEXIT_CRITICAL|portEXIT_CRITICAL|vPortExitCritical|__enable_irq|local_irq_restore|rt_exit_critical|irq_unlock)\s*\(/g;
const UNSAFE_RE = /\b(strcpy|strcat|sprintf|vsprintf|gets|scanf|sscanf|vfscanf)\s*\(/g;
const ARRAY_RE = /\b(static\s+|const\s+)?(unsigned\s+char|unsigned\s+short|unsigned\s+int|uint8_t|uint16_t|uint32_t|uint64_t|int8_t|int16_t|int32_t|int64_t|int|char|short|long|float|double)\s+([A-Za-z_]\w*)\s*\[\s*(\d+)\s*\]/g;
const SIZES = {
  'unsigned char': 1, 'unsigned short': 2, 'unsigned int': 4, 'uint8_t': 1, 'uint16_t': 2, 'uint32_t': 4, 'uint64_t': 8,
  'int8_t': 1, 'int16_t': 2, 'int32_t': 4, 'int64_t': 8, 'int': 4, 'char': 1, 'short': 2, 'long': 4, 'float': 4, 'double': 8,
};

function maskCode(src) {
  const s = String(src || '');
  const out = new Array(s.length);
  let state = 0; // 0 normal, 1 line comment, 2 block comment, 3 string, 4 char
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const n = s[i + 1];
    if (state === 0) {
      if (c === '/' && n === '/') { state = 1; out[i] = ' '; i++; out[i] = ' '; continue; }
      if (c === '/' && n === '*') { state = 2; out[i] = ' '; i++; out[i] = ' '; continue; }
      if (c === '"') { state = 3; out[i] = '"'; continue; }
      if (c === "'") { state = 4; out[i] = "'"; continue; }
      out[i] = c;
    } else if (state === 1) {
      if (c === '\n') { state = 0; out[i] = '\n'; } else out[i] = ' ';
    } else if (state === 2) {
      if (c === '*' && n === '/') { out[i] = ' '; i++; out[i] = ' '; state = 0; }
      else out[i] = c === '\n' ? '\n' : ' ';
    } else if (state === 3) {
      if (c === '\\' && n !== undefined) { out[i] = ' '; i++; out[i] = ' '; }
      else if (c === '"') { state = 0; out[i] = '"'; }
      else out[i] = c === '\n' ? '\n' : ' ';
    } else if (state === 4) {
      if (c === '\\' && n !== undefined) { out[i] = ' '; i++; out[i] = ' '; }
      else if (c === "'") { state = 0; out[i] = "'"; }
      else out[i] = c === '\n' ? '\n' : ' ';
    }
  }
  return out.join('');
}

function buildLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}
function lineAt(starts, idx) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= idx) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}
function findBlockEnd(masked, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < masked.length; i++) {
    if (masked[i] === '{') depth++;
    else if (masked[i] === '}') { depth--; if (depth === 0) return i; }
  }
  return masked.length - 1;
}

function scanFile(relPath, rawText, rules) {
  const raw = String(rawText || '');
  const masked = maskCode(raw);
  const rawLines = raw.split(/\r?\n/);
  const starts = buildLineIndex(masked);
  const findings = [];
  const ruleSet = new Set(rules || DEFAULT_RULES);
  const add = (rule, idx, message, hint, extra) => {
    if (!ruleSet.has(rule)) return;
    const ln = lineAt(starts, idx);
    findings.push({
      file: relPath, line: ln, severity: RULES[rule].severity, rule,
      message, hint, code: String(rawLines[ln - 1] || '').trim().slice(0, 160),
      ...(extra || {}),
    });
  };
  const scanInRange = (re, start, end, rule, message, hint, extra) => {
    re.lastIndex = Math.max(0, start);
    let m;
    while ((m = re.exec(masked))) {
      if (m.index >= end) break;
      add(rule, m.index, typeof message === 'function' ? message(m) : message, hint, extra);
    }
  };

  // 1) 中断处理函数识别
  const isrHeads = [];
  const isrDefRe = /\bvoid\s+([A-Za-z_]\w*)\s*\(\s*(?:void)?\s*\)\s*\{/g;
  let im;
  while ((im = isrDefRe.exec(masked))) {
    const name = im[1];
    const braceIdx = im.index + im[0].length - 1;
    const attrWindow = masked.slice(Math.max(0, im.index - 80), im.index);
    const isrLike = /(_IRQHandler|_Handler|_isr|_ISR|_interrupt)$/.test(name)
      || /__attribute__\s*\(\(\s*(?:interrupt|signal|naked)\b/i.test(attrWindow)
      || /__irq\b|INTERRUPT_HANDLER/i.test(attrWindow);
    if (isrLike) isrHeads.push({ name, braceIdx, end: findBlockEnd(masked, braceIdx) });
  }
  const avrIsrRe = /\bISR\s*\(\s*([^)]+)\s*\)\s*\{/g;
  while ((im = avrIsrRe.exec(masked))) {
    const braceIdx = im.index + im[0].length - 1;
    isrHeads.push({ name: `ISR(${im[1].trim()})`, braceIdx, end: findBlockEnd(masked, braceIdx) });
  }
  for (const fn of isrHeads) {
    const extra = { function: fn.name };
    scanInRange(ISR_DELAY_RE, fn.braceIdx, fn.end, 'isr-block', `中断函数 ${fn.name} 内调用阻塞延时`, 'ISR 内禁止忙等/阻塞延时；改为置标志位交给主循环或定时器/任务处理。', extra);
    scanInRange(ISR_PRINT_RE, fn.braceIdx, fn.end, 'isr-print', `中断函数 ${fn.name} 内打印或阻塞发送`, 'ISR 内避免 printf/阻塞串口发送；用环形缓冲记录，主循环或 DMA 输出。', extra);
    scanInRange(ISR_ALLOC_RE, fn.braceIdx, fn.end + 1, 'isr-alloc', `中断函数 ${fn.name} 内动态内存操作`, 'ISR 内禁止 malloc/free；改用静态池或主循环处理。', extra);
    // Reset_Handler/Default_Handler 的 while(1) 是启动/默认兜底常态，不报死循环
    if (!/^(Reset_Handler|Default_Handler)$/i.test(fn.name)) {
      scanInRange(ISR_LOOP_RE, fn.braceIdx, fn.end, 'isr-loop', `中断函数 ${fn.name} 内存在死循环`, 'ISR 必须有出口；若为等待标志位，请改为状态机或超时退出。', extra);
    }
    // FreeRTOS 非 FromISR API（名字以 FromISR 结尾的跳过）
    if (ruleSet.has('isr-rtos-api')) {
      RTOS_API_RE.lastIndex = Math.max(0, fn.braceIdx);
      let rm;
      while ((rm = RTOS_API_RE.exec(masked))) {
        if (rm.index >= fn.end + 1) break;
        const api = (rm[1] || '').trim();
        if (!api || /FromISR$/.test(api)) continue;
        add('isr-rtos-api', rm.index, `中断函数 ${fn.name} 内调用非中断安全 API ${api}()`, `改用 ${api}FromISR() 并传入 pxHigherPriorityTaskWoken；ISR 内禁止阻塞/非 FromISR API。`, { ...extra, api });
      }
    }
    if (ruleSet.has('isr-float')) {
      scanInRange(ISR_FLOAT_RE, fn.braceIdx, fn.end, 'isr-float', `中断函数 ${fn.name} 内使用浮点运算/函数`, 'ISR 内浮点会带来惰性压栈与较长执行时间；改为定点或交给任务处理，并确认 FPU 已使能。', extra);
    }
  }

  // 2.5) 临界区/关中断区间内的阻塞与耗时操作
  if (ruleSet.has('critical-block')) {
    CRIT_ENTER_RE.lastIndex = 0;
    let cm;
    while ((cm = CRIT_ENTER_RE.exec(masked))) {
      const enterAt = cm.index;
      const enterName = cm[1];
      CRIT_EXIT_RE.lastIndex = enterAt + cm[0].length;
      const ex = CRIT_EXIT_RE.exec(masked);
      const endAt = ex ? ex.index : Math.min(masked.length, enterAt + 3000);
      const helpers = [
        [ISR_DELAY_RE, '阻塞延时'], [ISR_PRINT_RE, '打印/阻塞发送'], [ISR_ALLOC_RE, '动态内存操作'],
      ];
      for (const [re, label] of helpers) {
        re.lastIndex = enterAt + cm[0].length;
        let hm;
        while ((hm = re.exec(masked))) {
          if (hm.index >= endAt) break;
          add('critical-block', hm.index, `临界区（${enterName}）内调用 ${hm[1]}()（${label}）`, '临界区/关中断期间禁止阻塞延时、打印与动态内存；只保留极短的寄存器/队列操作。', { api: hm[1], critical_enter: enterName });
        }
      }
    }
  }

  // 2) 不安全库函数（全文件）
  scanInRange(UNSAFE_RE, 0, masked.length, 'unsafe-libc', (m) => `使用不安全函数 ${m[1]}()`, '改用有长度限制的 snprintf/strlcpy/strlcat，并确认目标缓冲区大小。');

  // 3) 函数内大局部数组（按花括号深度判断非文件作用域）
  if (ruleSet.has('large-stack')) {
    let depth = 0;
    const depthAt = new Float64Array(masked.length);
    for (let i = 0; i < masked.length; i++) {
      depthAt[i] = depth;
      if (masked[i] === '{') depth++;
      else if (masked[i] === '}') depth = Math.max(0, depth - 1);
    }
    ARRAY_RE.lastIndex = 0;
    let am;
    while ((am = ARRAY_RE.exec(masked))) {
      if (am[1]) continue; // static/const 不占栈
      const count = Number(am[4]);
      const elem = SIZES[am[2]] || 0;
      const bytes = elem * count;
      if (!(bytes >= 256)) continue;
      if ((depthAt[am.index] || 0) < 1) continue; // 文件作用域全局数组跳过
      // 排除全局初始化器以外的误判：检查前 120 字符是否位于函数参数/结构体定义内（简单排除 struct/union 成员）
      const before = masked.slice(Math.max(0, am.index - 160), am.index);
      if (/\b(typedef\s+)?(struct|union)\b[^;{]*\{[^}]*$/.test(before)) continue;
      add('large-stack', am.index, `函数内局部数组 ${am[3]}[${count}] 约 ${bytes} 字节`, 'MCU 栈通常只有几 KB；改为 static/全局缓冲或减小尺寸，并核对栈高水位。', { bytes });
    }
  }

  // 4) 可选：全工程动态内存分配（默认不启用，规则显式指定时生效）
  if (ruleSet.has('dynamic-alloc')) {
    scanInRange(ISR_ALLOC_RE, 0, masked.length, 'dynamic-alloc', (m) => `使用动态内存函数 ${m[1]}()`, '嵌入式项目需确认堆大小与失败路径；关键路径优先静态分配。');
  }

  return findings;
}

function scanProject(files, opts) {
  const rules = (opts && Array.isArray(opts.rules) && opts.rules.length ? opts.rules : DEFAULT_RULES).filter((r) => RULES[r]);
  const maxFindings = Math.min(Math.max(Number(opts && opts.max_findings) || 40, 1), 200);
  const all = [];
  let scannedFiles = 0;
  let scannedBytes = 0;
  for (const f of files) {
    let text;
    try { text = typeof f.text === 'string' ? f.text : require('fs').readFileSync(f.absPath, 'utf8'); } catch (_e) { continue; }
    if (text.length > 700 * 1024) continue;
    scannedFiles++;
    scannedBytes += text.length;
    const findings = scanFile(f.relPath, text, rules);
    for (const x of findings) all.push(x);
    if (all.length > maxFindings * 3) break;
  }
  const order = { high: 0, medium: 1, low: 2 };
  all.sort((a, b) => (order[a.severity] - order[b.severity]) || a.file.localeCompare(b.file) || a.line - b.line);
  const counts = {};
  for (const f of all) counts[f.rule] = (counts[f.rule] || 0) + 1;
  return {
    scanned_files: scannedFiles,
    scanned_bytes: scannedBytes,
    rules_applied: rules,
    findings: all.slice(0, maxFindings),
    total_findings: all.length,
    counts_by_rule: counts,
    truncated: all.length > maxFindings,
    note: '规则为确定性启发式（已屏蔽注释/字符串），仍可能有个别误报；结论请结合源码上下文判断。',
  };
}

module.exports = { scanFile, scanProject, maskCode, RULES, DEFAULT_RULES };
