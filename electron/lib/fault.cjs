/* ARM Cortex-M 硬件异常（HardFault / MemManage / BusFault / UsageFault）寄存器解码。
 * 寄存器地址（Cortex-M3/M4/M7/M33 通用）：
 *   CFSR 0xE000ED28, HFSR 0xE000ED2C, DFSR 0xE000ED30, MMFAR 0xE000ED34,
 *   BFAR 0xE000ED38, SHCSR 0xE000ED24。仅做离线确定性解码，不访问硬件。 */

const CFSR_BITS = [
  [0, 'IACCVIOL', '指令访问违例（取指被 MPU/非法地址拦截）'],
  [1, 'DACCVIOL', '数据访问违例（访问被 MPU 拒绝）'],
  [3, 'MUNSTKERR', '异常返回时出栈失败'],
  [4, 'MSTKERR', '异常进入时压栈失败（常见于 MSP 栈溢出或未初始化）'],
  [5, 'MLSPERR', '浮点上下文惰性保存失败（MemManage）'],
  [7, 'MMARVALID', 'MMFAR 中的地址有效'],
  [8, 'IBUSERR', '指令总线错误（取指总线错误，常因跳转到无效地址）'],
  [9, 'PRECISERR', '精确数据总线错误（BFAR 指向出错地址）'],
  [10, 'IMPRECISERR', '非精确数据总线错误（野指针/越界/栈溢出/DMA 错误常见）'],
  [11, 'UNSTKERR', '异常返回时出栈总线错误'],
  [12, 'STKERR', '异常进入时压栈总线错误（常见于栈溢出）'],
  [13, 'LSPERR', '浮点上下文惰性保存总线错误'],
  [15, 'BFARVALID', 'BFAR 中的地址有效'],
  [16, 'UNDEFINSTR', '未定义指令（函数指针跑飞、栈被破坏）'],
  [17, 'INVSTATE', '无效状态（EPSR.T=0，常见于函数指针最低位为 0 或栈损坏）'],
  [18, 'INVPC', '无效 PC 加载（EXC_RETURN 或栈被破坏）'],
  [19, 'NOCP', '协处理器不存在（常见于未开 FPU 的 CPACR 却执行浮点指令）'],
  [24, 'UNALIGNED', '非对齐访问（CCR.UNALIGN_TRP 使能时触发）'],
  [25, 'DIVBYZERO', '除零（CCR.DIV_0_TRP 使能时触发）'],
];

const HFSR_BITS = [
  [1, 'VECTTBL', '向量表读取出错（向量表地址/内容异常）'],
  [30, 'FORCED', '由可配置故障升级为 HardFault（必须查看 CFSR）'],
  [31, 'DEBUGEVT', '调试事件触发'],
];

const DFSR_BITS = [
  [0, 'HALTED', '调试器 Halt'],
  [1, 'BKPT', '断点'],
  [2, 'DWTTRAP', '数据观察点'],
  [3, 'VCATCH', '向量捕获'],
  [4, 'EXTERNAL', '外部调试请求'],
];

const SHCSR_BITS = [
  [16, 'MEMFAULTENA', 'MemManage 故障已使能'],
  [17, 'BUSFAULTENA', 'BusFault 故障已使能'],
  [18, 'USGFAULTENA', 'UsageFault 故障已使能'],
];

function bitSet(v, bit) {
  const n = Number(v);
  if (!Number.isFinite(n)) return false;
  return ((n >>> 0) & (Math.pow(2, bit) >>> 0)) !== 0;
}
function getBit(v, bit) { return Math.floor(((Number(v) >>> 0) % Math.pow(2, bit + 1)) / Math.pow(2, bit)) === 1; }

function flagList(value, table) {
  const set = [];
  for (const [bit, name, desc] of table) {
    if (bit === 31 ? getBit(value, 31) : bitSet(value, bit)) set.push({ bit, name, desc });
  }
  return set;
}

function hex32(n) { return '0x' + (Number(n) >>> 0).toString(16).toUpperCase().padStart(8, '0'); }

/** 解析日志文本中的故障寄存器（如 "CFSR=0x00008200" / "SCB->CFSR = 0x8200" / "pc=0x08001234"） */
function extractFaultRegisters(text) {
  const src = String(text || '');
  const regs = {};
  const keys = ['cfsr', 'hfsr', 'dfsr', 'mmfar', 'bfar', 'shcsr', 'xpsr', 'psp', 'msp', 'pc', 'lr', 'sp', 'r0', 'r1', 'r2', 'r3', 'r12'];
  const keyRe = new RegExp(`(?:SCB\\s*->\\s*|SCB->|\\b)(${keys.join('|')})\\b\\s*(?:=|:|\\->)?\\s*(0x[0-9a-fA-F]+|\\d+)`, 'gi');
  let m;
  while ((m = keyRe.exec(src))) {
    const k = m[1].toLowerCase();
    if (regs[k] === undefined) {
      const raw = m[2];
      const val = /^0x/i.test(raw) ? parseInt(raw, 16) : parseInt(raw, 10);
      if (Number.isFinite(val)) regs[k] = val;
    }
  }
  // 兼容粘贴的十六进制裸值行：如 "CFSR  00008200"
  const bareRe = /\b(CFSR|HFSR|DFSR|MMFAR|BFAR|SHCSR)\b[ \t]+([0-9a-fA-F]{8})\b/gi;
  while ((m = bareRe.exec(src))) {
    const k = m[1].toLowerCase();
    if (regs[k] === undefined) regs[k] = parseInt(m[2], 16);
  }
  return regs;
}

function decodeFault(registers) {
  const r = registers || {};
  const num = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? undefined : (Number(v) >>> 0));
  const cfsr = num(r.cfsr), hfsr = num(r.hfsr), dfsr = num(r.dfsr), shcsr = num(r.shcsr);
  const mmfar = num(r.mmfar), bfar = num(r.bfar);
  const out = {
    raw: {},
    flags: { cfsr: [], hfsr: [], dfsr: [], shcsr: [] },
    likely_causes: [],
    checklist: [],
  };
  for (const [k, v] of Object.entries(r)) {
    if (v !== undefined && v !== null && Number.isFinite(Number(v))) out.raw[k] = hex32(Number(v) >>> 0);
  }
  if (cfsr !== undefined) out.flags.cfsr = flagList(cfsr, CFSR_BITS).map((f) => ({ name: f.name, bit: f.bit, desc: f.desc }));
  if (hfsr !== undefined) out.flags.hfsr = flagList(hfsr, HFSR_BITS).map((f) => ({ name: f.name, bit: f.bit, desc: f.desc }));
  if (dfsr !== undefined) out.flags.dfsr = flagList(dfsr, DFSR_BITS).map((f) => ({ name: f.name, bit: f.bit, desc: f.desc }));
  if (shcsr !== undefined) out.flags.shcsr = flagList(shcsr, SHCSR_BITS).map((f) => ({ name: f.name, bit: f.bit, desc: f.desc }));

  const has = (name) => out.flags.cfsr.some((f) => f.name === name);
  const add = (cause, evidence, steps) => out.likely_causes.push({ cause, evidence, next_steps: steps });
  const addrHint = (key, val) => (val !== undefined ? `${key}=${hex32(val)}（在该地址附近查外设/内存越界）` : `${key} 无效（对应 VALID 位未置位）`);

  if (cfsr !== undefined) {
    if (has('PRECISERR')) {
      add('非法/越界内存访问（精确总线错误）', `${addrHint('BFAR', bfar)}${has('BFARVALID') ? '' : '；BFARVALID 未置位说明 BFAR 不可信'}`,
        ['用 symbol_lookup + addr2line 把 PC/LR 映射到源码行', '核对 BFAR 指向的指针/数组下标/外设地址是否越界或未初始化', '检查缓冲区大小与 DMA 长度配置']);
    }
    if (has('IMPRECISERR')) {
      add('非精确总线错误（常见于野指针、栈/缓冲区溢出、DMA 或写缓冲延迟报告）', 'CFSR.IMPRECISERR=1（BFAR 通常不可信）',
        ['提高优化/关闭写缓冲或临时禁用 D-Cache 复现', '检查栈高水位与大型局部数组', '检查所有指针初始化与数组越界、DMA 缓冲区地址/长度']);
    }
    if (has('IBUSERR') || has('IACCVIOL')) {
      add('取指错误（跳转到无效地址或擦除区）', has('IBUSERR') ? 'CFSR.IBUSERR=1' : 'CFSR.IACCVIOL=1',
        ['把 PC/LR 映射到源码或确认是否为非法函数指针', '检查向量表、函数指针表与中断回调是否被破坏', '确认代码链接地址与启动映射一致']);
    }
    if (has('UNDEFINSTR') || has('INVSTATE') || has('INVPC')) {
      add('非法指令/无效状态或 PC（多为函数指针跑飞、Thumb 位丢失、栈被破坏）',
        [has('UNDEFINSTR') ? 'UNDEFINSTR=1' : '', has('INVSTATE') ? 'INVSTATE=1' : '', has('INVPC') ? 'INVPC=1' : ''].filter(Boolean).join(' ') || 'UsageFault',
        ['检查所有函数指针是否为合法地址（Cortex-M 函数地址最低位应为 1）', '检查栈溢出/数组越界是否踩坏返回地址', '检查跳转表/回调表是否在合法 Flash 范围内']);
    }
    if (has('NOCP')) {
      add('执行了浮点/协处理器指令但未使能（FPU 未开或芯片无 FPU）',
        'CFSR.NOCP=1', ['确认启动代码已开 CPACR 的 CP10/CP11（__FPU_PRESENT/__FPU_USED）', '确认编译选项（-mfpu/-mfloat-abi）与芯片实际 FPU 匹配', '或改用软浮点/避免浮点']);
    }
    if (has('UNALIGNED')) {
      add('非对齐内存访问', 'CFSR.UNALIGNED=1', ['检查结构体指针强转（uint32_t* 访问奇地址）', 'DMA/通信缓冲区按 4 字节对齐，必要时 __attribute__((aligned(4)))']);
    }
    if (has('DIVBYZERO')) {
      add('整数除以 0', 'CFSR.DIVBYZERO=1', ['定位除法/取模语句并加零值保护', '检查除数来自传感器/配置时是否为 0']);
    }
    if (has('MSTKERR') || has('STKERR') || has('MUNSTKERR') || has('UNSTKERR') || has('MLSPERR') || has('LSPERR')) {
      add('栈溢出或栈指针损坏（入栈/出栈失败）', out.flags.cfsr.filter((f) => /STKERR|LSPERR/.test(f.name)).map((f) => f.name).join(' '),
        ['核对启动文件栈大小与 _estack 初值是否落在 RAM 内', '检查大局部数组/深递归/中断嵌套', '用 map/栈高水位评估最坏栈深，必要时增大栈或改静态分配']);
    }
    if (has('DACCVIOL') || has('MMARVALID')) {
      add('MPU/内存保护违例', has('MMARVALID') ? `MMFAR=${mmfar !== undefined ? hex32(mmfar) : '未提供'}` : 'DACCVIOL=1',
        ['用 symbol_lookup 解析 MMFAR/PC 所在区域', '核对 MPU 区域配置（若启用）与栈/堆边界']);
    }
  }
  if (hfsr !== undefined) {
    if (getBit(hfsr, 1)) {
      add('向量表读取失败（VECTTBL）', 'HFSR.VECTTBL=1', ['核对 SCB->VTOR 与链接脚本向量表地址', '确认向量表前 16 项已正确填充且位于有效 Flash']);
    }
    if (getBit(hfsr, 30) && cfsr === undefined) {
      add('HardFault 由可配置故障升级（缺少 CFSR 数据）', 'HFSR.FORCED=1',
        ['在 HardFault 处理函数中读取并打印 SCB->CFSR / HFSR / MMFAR / BFAR', '确认 SHCSR 已使能 MEMFAULTENA/BUSFAULTENA/USGFAULTENA 或直接分析 CFSR']);
    }
  }
  if (!out.likely_causes.length) {
    if (!cfsr && !hfsr && !dfsr) {
      out.likely_causes.push({
        cause: '未提供故障状态寄存器（CFSR/HFSR）',
        evidence: '输入里没有可解码的寄存器值',
        next_steps: ['在 HardFault_Handler 里打印 SCB->CFSR、HFSR、MMFAR、BFAR、堆叠帧 PC/LR', '把日志文本或寄存器值传给 diagnose_fault 重新解码'],
      });
    } else {
      out.likely_causes.push({
        cause: '故障状态位全为 0（可能是调试器暂停/仅看门狗复位/输入寄存器有误）',
        evidence: `CFSR=${cfsr !== undefined ? hex32(cfsr) : '未提供'} HFSR=${hfsr !== undefined ? hex32(hfsr) : '未提供'}`,
        next_steps: ['确认复位原因（RCC->CSR / RESC 寄存器）', '确认抓取的 CFSR 是在故障现场读取而非复位后'],
      });
    }
  }
  const cfg = out.likely_causes.slice(0, 3);
  for (const c of cfg) for (const s of c.next_steps) if (!out.checklist.includes(s)) out.checklist.push(s);
  if (shcsr !== undefined) {
    const disabled = [];
    if (!getBit(shcsr, 16)) disabled.push('MEMFAULTENA');
    if (!getBit(shcsr, 17)) disabled.push('BUSFAULTENA');
    if (!getBit(shcsr, 18)) disabled.push('USGFAULTENA');
    if (disabled.length) out.note = `SHCSR 中 ${disabled.join('/')} 未使能：对应故障会升级为 HardFault，建议使能以细分原因。`;
  }
  if ((mmfar !== undefined && mmfar) || (bfar !== undefined && bfar)) {
    out.fault_addresses = {};
    if (mmfar !== undefined && mmfar) out.fault_addresses.mmfar = hex32(mmfar);
    if (bfar !== undefined && bfar) out.fault_addresses.bfar = hex32(bfar);
  }
  return out;
}

module.exports = { CFSR_BITS, HFSR_BITS, DFSR_BITS, SHCSR_BITS, decodeFault, extractFaultRegisters, hex32 };
