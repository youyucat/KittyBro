/* 嵌入式外设参数计算（确定性）：UART 波特率分频/误差、CAN/CAN FD 位定时与采样点、定时器 PSC/ARR。
 * 只做数学计算与最优搜索，不绑定具体芯片寄存器；最终寄存器位域以 register_lookup / 手册为准。 */

function round(n, d) {
  const p = Math.pow(10, d === undefined ? 2 : d);
  return Math.round(Number(n) * p) / p;
}
function posNum(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : NaN; }

function calcUart(a) {
  const clock = posNum(a.clock_hz);
  const baud = posNum(a.baud);
  const os = Number(a.oversampling) === 8 ? 8 : 16;
  if (!Number.isFinite(clock) || !Number.isFinite(baud)) throw new Error('uart 需要 clock_hz 与 baud（正数）');
  const brrRaw = clock / baud;
  let brr = Math.round(brrRaw);
  if (brr < 1) throw new Error('时钟过低：BRR 计算结果 < 1');
  let usartdiv = brr / os;
  let mantissa = Math.floor(usartdiv);
  let fraction = Math.round((usartdiv - mantissa) * os);
  if (fraction >= os) { mantissa += 1; fraction = 0; brr = mantissa * os; }
  const actual = clock / brr;
  const errorPct = ((actual - baud) / baud) * 100;
  return {
    kind: 'uart',
    clock_hz: clock, target_baud: baud, oversampling: os,
    usartdiv: round(usartdiv, 4), mantissa, fraction,
    brr: '0x' + brr.toString(16).toUpperCase(), brr_dec: brr,
    actual_baud: round(actual, 2), error_pct: round(errorPct, 4),
    ok: Math.abs(errorPct) <= 2,
    note: '按 STM32 USART OVER8=0 公式：BRR=round(fCK/baud)，USARTDIV=BRR/16（OVER8=1 时按 /8 与手册移位规则）；其他芯片/ESP32 的 clk_div 公式请按手册核对。',
  };
}

function calcCan(a) {
  const clock = posNum(a.clock_hz);
  const bitrate = posNum(a.bitrate);
  const targetSp = Number.isFinite(Number(a.sample_point)) ? Math.min(0.95, Math.max(0.5, Number(a.sample_point))) : 0.875;
  const maxTq = Number.isFinite(Number(a.max_tq)) ? Number(a.max_tq) : 25;
  if (!Number.isFinite(clock) || !Number.isFinite(bitrate)) throw new Error('can 需要 clock_hz 与 bitrate（正数）');
  let best = null;
  for (let brp = 1; brp <= 1024; brp++) {
    const tqExact = clock / (brp * bitrate);
    if (!Number.isFinite(tqExact) || tqExact < 4 || tqExact > maxTq) continue;
    const tq = Math.round(tqExact);
    if (tq < 4 || tq > maxTq) continue;
    const actual = clock / (brp * tq);
    const err = Math.abs(actual - bitrate) / bitrate;
    let bs2 = Math.max(1, Math.round(tq * (1 - targetSp)));
    let bs1 = tq - 1 - bs2;
    if (bs1 < 1) { bs2 = Math.max(1, tq - 2); bs1 = tq - 1 - bs2; }
    if (bs1 < 1 || bs2 < 1) continue;
    const sp = (1 + bs1) / tq;
    const score = err * 1e6 + Math.abs(sp - targetSp) * 1000 + brp * 0.01;
    if (!best || score < best.score) best = { score, brp, tq, bs1, bs2, actual, err, sp };
  }
  if (!best) throw new Error(`在 BRP 1..1024、TQ 4..${maxTq} 内找不到合适位定时：检查 clock_hz/bitrate 比例或放宽 max_tq`);
  const errorPct = best.err * 100;
  return {
    kind: 'can',
    clock_hz: clock, target_bitrate: bitrate, target_sample_point: targetSp,
    prescaler: best.brp, tseg1: best.bs1, tseg2: best.bs2, tq_total: best.tq,
    sjw_recommended: Math.min(4, best.bs2),
    actual_bitrate: Math.round(best.actual), error_pct: round(errorPct, 4),
    sample_point: round(best.sp, 4),
    ok: errorPct < 0.5 && Math.abs(best.sp - targetSp) <= 0.05,
    note: '按经典 CAN 位时间（1 同步段 + TSEG1/BS1 + TSEG2/BS2）；采样点=(1+BS1)/TQ。CAN FD 数据段需使用更高时钟/更多 TQ 并配置 TDC，请用 max_tq 放宽范围后按手册核对。',
  };
}

function calcTimer(a) {
  const clock = posNum(a.clock_hz);
  const target = posNum(a.target_hz) || (posNum(a.period_us) ? 1e6 / posNum(a.period_us) : NaN);
  const maxArr = Number.isFinite(Number(a.max_arr)) && Number(a.max_arr) > 0 ? Math.floor(Number(a.max_arr)) : 65535;
  if (!Number.isFinite(clock) || !Number.isFinite(target)) throw new Error('timer 需要 clock_hz 与 target_hz 或 period_us（正数）');
  let best = null;
  for (let psc = 0; psc <= 65535; psc++) {
    const arrRaw = clock / (target * (psc + 1)) - 1;
    if (!Number.isFinite(arrRaw)) break;
    if (arrRaw > maxArr) continue;
    if (arrRaw < 0) break;
    const arr = Math.round(arrRaw);
    if (arr < 0 || arr > maxArr) continue;
    const actual = clock / ((psc + 1) * (arr + 1));
    const err = Math.abs(actual - target) / target;
    const score = err * 1e6 + psc * 0.001;
    if (!best || score < best.score) best = { score, psc, arr, actual, err };
    if (err === 0 && psc < 16) break; // 已到高分辨率精确解
  }
  if (!best) throw new Error(`在 PSC 0..65535、ARR<=${maxArr} 内找不到合适组合：检查 clock_hz/目标频率`);
  return {
    kind: 'timer',
    clock_hz: clock, target_hz: round(target, 4),
    prescaler: best.psc, arr: best.arr, arr_max: maxArr,
    actual_hz: round(best.actual, 4), period_us: round(1e6 / best.actual, 3),
    error_pct: round(best.err * 100, 5),
    ok: best.err < 1e-4,
    note: '更新频率 = f_clock / ((PSC+1)*(ARR+1))；假设 16 位 ARR（32 位定时器请传 max_arr=4294967295）。PWM 占空比另算 CCR=(ARR+1)*duty。',
  };
}

function peripheralCalc(args) {
  const kind = String((args && args.kind) || '').toLowerCase();
  if (kind === 'uart') return calcUart(args || {});
  if (kind === 'can') return calcCan(args || {});
  if (kind === 'timer') return calcTimer(args || {});
  throw new Error('kind 必须是 uart / can / timer');
}

module.exports = { peripheralCalc, calcUart, calcCan, calcTimer };
