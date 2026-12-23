import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ElfSymbolBrief, EmbedCtx, SampleValueType } from '../lib/types';
import { fmtValue } from '../lib/wave';
import { StatPill } from './DebugCommon';
import {
  IconChevronRight, IconMemory, IconPause, IconPlay, IconPlus, IconRefresh, IconSearch, IconTrash,
} from './Icons';

interface WatchItem {
  id: string;
  name: string;
  addr: number;
  type: SampleValueType;
}

const WATCH_KEY = 'ea.mem.watch';
const TYPES: SampleValueType[] = ['u8', 'i8', 'u16', 'i16', 'u32', 'i32', 'f32'];

function uid() { return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
function hex(n: number, pad = 8) { return '0x' + ((Number(n) >>> 0).toString(16).toUpperCase().padStart(pad, '0')); }
function widthOf(type: SampleValueType): 8 | 16 | 32 {
  if (type === 'u8' || type === 'i8') return 8;
  if (type === 'u16' || type === 'i16') return 16;
  return 32;
}
function parseAddrText(t: string): number {
  const s = String(t || '').trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16) >>> 0;
  if (/^\d+$/.test(s)) return Number(s) >>> 0;
  return NaN;
}
function parseWriteNumber(input: string, width: 8 | 16 | 32): { ok: boolean; value?: number; error?: string } {
  const s = String(input || '').trim();
  if (!s) return { ok: false, error: '请输入写入值' };
  let n: number;
  if (/^-?0x[0-9a-f]+$/i.test(s)) {
    const neg = s.startsWith('-');
    n = parseInt(s.replace(/^-/, ''), 16);
    if (neg) n = -n;
  } else if (/^-?\d+$/.test(s)) n = Number(s);
  else return { ok: false, error: '写入值格式错误：支持十进制或 0x 十六进制整数' };
  if (!Number.isFinite(n)) return { ok: false, error: '写入值超出范围' };
  try {
    const u = Number(BigInt.asUintN(width, BigInt(Math.trunc(n))));
    return { ok: true, value: u };
  } catch (_e) { return { ok: false, error: '写入值无法转换为整数' }; }
}
function loadWatch(): WatchItem[] {
  try {
    const raw = localStorage.getItem(WATCH_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && typeof x.name === 'string' && Number.isFinite(Number(x.addr))).map((x) => ({
      id: String(x.id || uid()), name: String(x.name), addr: Number(x.addr) >>> 0,
      type: TYPES.includes(x.type) ? x.type : 'u32',
    }));
  } catch (_e) { return []; }
}

export default function MemoryPage({ ctx }: { ctx: EmbedCtx }) {
  const { project, probe } = ctx;
  const ready = !!probe.ready;

  /* 地址与内存 dump */
  const [addrInput, setAddrInput] = useState('0x20000000');
  const [baseAddr, setBaseAddr] = useState<number>(0x20000000);
  const [rows, setRows] = useState(16);
  const [bytes, setBytes] = useState<number[]>([]);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [symbols, setSymbols] = useState<ElfSymbolBrief[]>([]);

  /* 写入 */
  const [wAddr, setWAddr] = useState('0x20000000');
  const [wWidth, setWWidth] = useState<8 | 16 | 32>(32);
  const [wVal, setWVal] = useState('');
  const [wConfirm, setWConfirm] = useState<{ addr: number; width: 8 | 16 | 32; value: number; label: string } | null>(null);
  const [wBusy, setWBusy] = useState(false);

  /* 内核寄存器 */
  const [regs, setRegs] = useState<{ name: string; value: number; hex: string }[]>([]);
  const [regBusy, setRegBusy] = useState(false);
  const [regErr, setRegErr] = useState('');

  /* 实时变量观测 */
  const [watch, setWatch] = useState<WatchItem[]>(loadWatch);
  const [watchRunning, setWatchRunning] = useState(false);
  const [watchValues, setWatchValues] = useState<Record<string, number>>({});
  const [watchErr, setWatchErr] = useState('');
  const [addText, setAddText] = useState('');
  const [addType, setAddType] = useState<SampleValueType>('u32');
  const [rowWrite, setRowWrite] = useState<{ id: string; input: string; busy?: boolean } | null>(null);
  const watchRef = useRef<WatchItem[]>([]);
  useEffect(() => { watchRef.current = watch; }, [watch]);
  useEffect(() => { try { localStorage.setItem(WATCH_KEY, JSON.stringify(watch)); } catch (_e) { /* ignore */ } }, [watch]);

  const symMap = useMemo(() => {
    const m = new Map<string, ElfSymbolBrief>();
    for (const s of symbols) m.set(s.name, s);
    return m;
  }, [symbols]);

  useEffect(() => {
    let cancelled = false;
    if (!project?.dir) { setSymbols([]); return; }
    void window.api.debugSymbols('').then((r) => { if (!cancelled && r && r.ok) setSymbols(r.symbols || []); }).catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [project?.dir, project?.updatedAt]);

  const resolveInput = useCallback((text: string): { addr: number; symbol?: ElfSymbolBrief } | null => {
    const t = String(text || '').trim();
    if (!t) return null;
    const direct = parseAddrText(t);
    if (Number.isFinite(direct)) return { addr: direct };
    const s = symMap.get(t) || symbols.find((x) => x.name.toLowerCase() === t.toLowerCase());
    if (s) return { addr: s.addr, symbol: s };
    return null;
  }, [symbols, symMap]);

  const readPage = useCallback(async (addr: number, silent = false) => {
    if (!silent) setReading(true);
    try {
      const r = await window.api.debugReadMem({ address: '0x' + (addr >>> 0).toString(16), width: 8, count: rows * 16 });
      if (r.ok && Array.isArray(r.values)) {
        setBytes(r.values);
        setReadError('');
      } else if (!silent) {
        setReadError(r.error || '读取失败');
        setBytes([]);
      }
    } catch (e) {
      if (!silent) setReadError(String(e));
    } finally {
      if (!silent) setReading(false);
    }
  }, [rows]);

  /* 探针就绪 / 地址 / 行数变化时读取 */
  useEffect(() => {
    if (!ready) return;
    void readPage(baseAddr);
  }, [ready, baseAddr, rows, readPage]);

  /* 自动刷新 */
  useEffect(() => {
    if (!ready || !autoRefresh) return;
    const t = setInterval(() => { void readPage(baseAddr, true); }, 800);
    return () => clearInterval(t);
  }, [ready, autoRefresh, baseAddr, readPage]);

  /* 实时变量轮询 */
  useEffect(() => {
    if (!ready || !watchRunning) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (cancelled) return;
      const items = watchRef.current;
      if (items.length) {
        try {
          const r = await window.api.debugSample(items.map((w) => ({ key: w.id, address: w.addr, type: w.type })));
          if (r.ok) {
            setWatchErr('');
            setWatchValues((prev) => ({ ...prev, ...r.values }));
          } else setWatchErr(r.error || '读取失败');
        } catch (e) { setWatchErr(String(e)); }
      }
      if (!cancelled) timer = setTimeout(() => { void tick(); }, 500);
    };
    void tick();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [ready, watchRunning]);

  const jumpTo = (text: string) => {
    const r = resolveInput(text);
    if (!r) { ctx.toast('无法解析地址或符号：请输入 0x 地址或 ELF 变量名'); return; }
    const a = r.addr >>> 0;
    setAddrInput(hex(a));
    setBaseAddr(a);
    setWAddr(hex(a));
    if (!ready) ctx.toast('探针未连接：先在上方连接目标');
  };

  const reloadRegs = async () => {
    if (!ready) { ctx.toast('探针未连接'); return; }
    setRegBusy(true); setRegErr('');
    try {
      const r = await window.api.debugRegisters();
      if (r.ok) setRegs(r.registers || []);
      else setRegErr(r.error || '读取寄存器失败');
    } catch (e) { setRegErr(String(e)); }
    finally { setRegBusy(false); }
  };

  const askWrite = () => {
    if (!ready) { ctx.toast('探针未连接：先连接目标'); return; }
    const addr = parseAddrText(wAddr);
    if (!Number.isFinite(addr)) { ctx.toast('写入地址格式错误（示例：0x20000000）'); return; }
    const parsed = parseWriteNumber(wVal, wWidth);
    if (!parsed.ok) { ctx.toast(parsed.error || '写入值错误'); return; }
    setWConfirm({ addr: addr >>> 0, width: wWidth, value: parsed.value!, label: `向 ${hex(addr)} 写入 ${wWidth} 位值 ${hex(parsed.value!, wWidth / 4)}（十进制 ${parsed.value}）` });
  };
  const doWrite = async () => {
    if (!wConfirm) return;
    setWBusy(true);
    try {
      const r = await window.api.debugWriteMem({ address: '0x' + wConfirm.addr.toString(16), width: wConfirm.width, values: [wConfirm.value] });
      if (!r.ok) { ctx.toast(r.error || '写入失败'); return; }
      const back = (r.readback && r.readback[0]) ?? 0;
      ctx.toast(`写入成功，回读 ${hex(back, wConfirm.width / 4)}${r.verified ? '（一致）' : '（不一致，请检查地址/权限）'}`);
      setWConfirm(null);
      if (wConfirm.addr >= baseAddr && wConfirm.addr < baseAddr + rows * 16) void readPage(baseAddr, true);
    } finally { setWBusy(false); }
  };

  const addWatch = () => {
    const r = resolveInput(addText);
    if (!r) { ctx.toast('请输入 ELF 变量名或 0x 地址'); return; }
    const name = r.symbol ? r.symbol.name : hex(r.addr);
    if (watch.some((w) => w.addr === r.addr && w.type === addType && w.name === name)) { ctx.toast('该变量已在观测列表中'); return; }
    if (watch.length >= 16) { ctx.toast('观测变量最多 16 个'); return; }
    setWatch((prev) => [...prev, { id: uid(), name, addr: r.addr, type: addType }]);
    setAddText('');
    if (!watchRunning && ready) setWatchRunning(true);
  };

  const handoffToScope = (w: WatchItem) => {
    try { localStorage.setItem('ea.scope.pending', JSON.stringify({ symbol: w.name, address: hex(w.addr), type: w.type })); } catch (_e) { /* ignore */ }
    ctx.setView('scope');
    ctx.toast(`已在示波器添加通道：${w.name}`);
  };

  const rowWriteSubmit = async (w: WatchItem) => {
    if (!rowWrite) return;
    const width = widthOf(w.type);
    const parsed = parseWriteNumber(rowWrite.input, width);
    if (!parsed.ok) { ctx.toast(parsed.error || '写入值错误'); return; }
    setRowWrite({ ...rowWrite, busy: true });
    const r = await window.api.debugWriteMem({ address: '0x' + w.addr.toString(16), width, values: [parsed.value!] });
    if (!r.ok) { ctx.toast(r.error || '写入失败'); setRowWrite({ ...rowWrite, busy: false }); return; }
    const back = (r.readback && r.readback[0]) ?? 0;
    setWatchValues((prev) => ({ ...prev, [w.id]: r.verified ? parsed.value! : back }));
    ctx.toast(`已写入 ${w.name} = ${hex(back, width / 4)}${r.verified ? '（回读一致）' : '（回读不一致）'}`);
    setRowWrite(null);
  };

  const pageBytes = rows * 16;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto scroll-area flex flex-col gap-3 pb-1">
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_368px] gap-3 items-start">
        {/* 左：内存视图 + 写入 */}
        <div className="flex flex-col gap-3 min-w-0">
          <div className="ui-card p-3.5">
            <div className="flex flex-wrap items-center gap-2 mb-2.5">
              <span className="w-8 h-8 rounded-[9px] bg-[#f5f7fa] border border-black/[0.055] flex items-center justify-center text-ink/75 shrink-0"><IconMemory size={15} /></span>
              <h3 className="text-[13px] font-semibold mr-1">内存访问</h3>
              <StatPill label="当前" value={hex(baseAddr)} tone="blue" />
              <div className="ml-auto flex items-center gap-1.5">
                <label className="flex items-center gap-1.5 text-[10.5px] text-subink cursor-pointer">
                  <input type="checkbox" className="accent-[#0071e3]" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />自动刷新
                </label>
                <button className="btn-soft !py-1 !px-2 !text-[10.5px]" disabled={!ready || reading} onClick={() => void readPage(baseAddr)} title="重新读取当前页">
                  {reading ? <span className="spinner" /> : <IconRefresh size={11} />}读取
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                className="field !w-[210px] !py-1 !px-2 font-mono !text-[11px]"
                list="ea-mem-symbols"
                value={addrInput}
                onChange={(e) => setAddrInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); jumpTo(addrInput); } }}
                placeholder="0x20000000 或 ELF 变量名"
              />
              <datalist id="ea-mem-symbols">
                {symbols.map((s) => <option key={s.name} value={s.name}>{hex(s.addr)} · {s.size}B</option>)}
              </datalist>
              <button className="btn-primary !py-1.5 !px-2.5 !text-[11px]" onClick={() => jumpTo(addrInput)}><IconSearch size={11} />查看</button>
              <button className="btn-soft !py-1 !px-2 !text-[10.5px]" disabled={!ready} onClick={() => { const a = (baseAddr - pageBytes) >>> 0; setBaseAddr(a); setAddrInput(hex(a)); }} title="上一页">上一页</button>
              <button className="btn-soft !py-1 !px-2 !text-[10.5px]" disabled={!ready} onClick={() => { const a = (baseAddr + pageBytes) >>> 0; setBaseAddr(a); setAddrInput(hex(a)); }} title="下一页">下一页</button>
              <label className="flex items-center gap-1.5 text-[10.5px] text-subink ml-1">
                每页
                <select className="field !w-auto !py-1 !px-2 !text-[10.5px] font-mono" value={rows} onChange={(e) => setRows(Number(e.target.value))}>
                  {[8, 16, 32].map((n) => <option key={n} value={n}>{n} 行</option>)}
                </select>
              </label>
            </div>

            {!ready && (
              <div className="mt-3 rounded-[10px] border border-dashed border-black/[0.1] bg-[#fbfbfd] px-3 py-6 text-center">
                <div className="text-[12px] font-medium text-ink/80">连接探针后显示目标内存</div>
                <div className="mt-1 text-[10.5px] text-subink/70 leading-relaxed">在上方选择 interface / target 后点「连接目标」；连接成功后可按地址或 ELF 变量名查看内存、写入数值、读取寄存器。</div>
              </div>
            )}

            {ready && readError && (
              <div className="mt-3 rounded-[10px] bg-[#ff3b30]/[0.055] border border-[#ff3b30]/15 px-2.5 py-2 text-[10.5px] text-bad leading-relaxed">
                读取失败：{readError}
                <div className="text-[10px] text-bad/80 mt-0.5">确认地址属于可访问的 Flash/RAM/外设区域，且目标供电与 SWD 连接正常；运行中读某些区域可能需要先「暂停」内核。</div>
              </div>
            )}

            {ready && !readError && (
              <div className="mt-3 rounded-[12px] border border-black/[0.055] bg-[#fbfbfd] overflow-hidden">
                <div className="overflow-x-auto scroll-area">
                  <div className="min-w-[640px] font-mono text-[10.5px] leading-[1.75]">
                    <div className="flex items-center gap-3 px-3 py-1.5 text-[9.5px] text-subink/55 border-b border-black/[0.05] bg-white/60 select-none">
                      <span className="w-[86px] shrink-0">ADDRESS</span>
                      <span className="flex-1">HEX BYTES (16)</span>
                      <span className="w-[130px] shrink-0">ASCII</span>
                    </div>
                    {Array.from({ length: rows }).map((_, r) => {
                      const rowAddr = (baseAddr + r * 16) >>> 0;
                      const slice = bytes.slice(r * 16, r * 16 + 16);
                      const ascii = slice.map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '·')).join('');
                      return (
                        <div key={r} className="flex items-center gap-3 px-3 hover:bg-accent/[0.035]">
                          <span className="w-[86px] shrink-0 text-accent/90 select-text">{hex(rowAddr)}</span>
                          <span className="flex-1 flex gap-x-[7px] text-ink/90 select-text">
                            {Array.from({ length: 16 }).map((__, i) => (
                              <span key={i} className={`w-[17px] text-center rounded-[3px] ${slice[i] === undefined ? 'text-subink/25' : slice[i] === 0 ? 'text-subink/45' : ''}`}>
                                {slice[i] === undefined ? '--' : slice[i].toString(16).toUpperCase().padStart(2, '0')}
                              </span>
                            ))}
                          </span>
                          <span className="w-[130px] shrink-0 text-subink/80 select-text whitespace-pre">{ascii || ' '}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 写入 */}
          <div className="ui-card p-3.5">
            <div className="flex items-center justify-between mb-2">
              <h3 className="section-title">写入内存 / 外设寄存器</h3>
              <span className="text-[9.5px] text-subink/55">写入后会回读校验；可能改变芯片运行状态</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                className="field !w-[180px] !py-1 !px-2 font-mono !text-[11px]"
                list="ea-mem-symbols"
                value={wAddr}
                onChange={(e) => setWAddr(e.target.value)}
                placeholder="地址或变量名"
                title="写入地址（0x 十六进制或 ELF 变量名）"
              />
              <select className="field !w-auto !py-1 !px-2 !text-[10.5px] font-mono" value={wWidth} onChange={(e) => setWWidth(Number(e.target.value) as 8 | 16 | 32)} title="写入宽度">
                <option value={8}>8 位</option>
                <option value={16}>16 位</option>
                <option value={32}>32 位</option>
              </select>
              <input
                className="field !w-[150px] !py-1 !px-2 font-mono !text-[11px]"
                value={wVal}
                onChange={(e) => setWVal(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); askWrite(); } }}
                placeholder="值：0x1F 或 123 / -1"
              />
              <button className="btn-soft !py-1.5 !px-3 !text-[11px]" disabled={!ready || wBusy} onClick={askWrite}>写入…</button>
            </div>
            {wConfirm && (
              <div className="mt-2 rounded-[10px] border border-[#ff9f0a]/30 bg-[#ff9f0a]/[0.06] px-3 py-2 flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-[#8a5200] font-medium">确认写入：{wConfirm.label}</span>
                <div className="ml-auto flex items-center gap-1.5">
                  <button className="btn-soft !py-1 !px-2.5 !text-[10.5px]" disabled={wBusy} onClick={() => setWConfirm(null)}>取消</button>
                  <button className="inline-flex items-center gap-1 rounded-lg bg-[#b06a00] text-white px-2.5 py-1 text-[10.5px] font-medium hover:bg-[#965a00] transition-colors disabled:opacity-40" disabled={wBusy} onClick={() => void doWrite()}>
                    {wBusy ? '写入中…' : '确认写入'}
                  </button>
                </div>
              </div>
            )}
            <div className="mt-2 text-[9.5px] text-subink/55 leading-relaxed">提示：写 Flash / 只读寄存器会失败或回读不一致；写外设寄存器前请核对参考手册位域（可先用 register_lookup 查寄存器定义）。</div>
          </div>
        </div>

        {/* 右：实时变量 + 寄存器 */}
        <div className="flex flex-col gap-3 min-w-0">
          <div className="ui-card p-3.5">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <h3 className="section-title">实时变量观测</h3>
                <span className={`chip ${watchRunning && ready ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-black/[0.045] text-subink'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${watchRunning && ready ? 'bg-[#34c759] pulse-dot' : 'bg-subink/40'}`} />
                  {watchRunning && ready ? '采样中' : '已暂停'}
                </span>
              </div>
              <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" disabled={!ready} onClick={() => setWatchRunning((v) => !v)}>
                {watchRunning ? <><IconPause size={10} />暂停</> : <><IconPlay size={10} />开始</>}
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <input
                className="field !flex-1 !min-w-0 !py-1 !px-2 font-mono !text-[10.5px]"
                list="ea-mem-symbols"
                value={addText}
                onChange={(e) => setAddText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addWatch(); } }}
                placeholder={project ? '搜索 ELF 变量名，如 g_counter / uwTick' : '先导入工程（需 ELF）或填 0x 地址'}
              />
              <select className="field !w-auto !py-1 !px-1.5 !text-[10.5px] font-mono shrink-0" value={addType} onChange={(e) => setAddType(e.target.value as SampleValueType)}>
                {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <button className="btn-soft !py-1 !px-2 !text-[10.5px] shrink-0" onClick={addWatch} title="添加到观测列表"><IconPlus size={11} />添加</button>
            </div>

            {watchErr && <div className="mt-2 text-[10px] text-bad">{watchErr}</div>}
            {!ready && watch.length > 0 && <div className="mt-2 text-[10px] text-[#b06a00]">探针未连接：连接目标后自动开始采样。</div>}

            <div className="mt-2.5 flex flex-col gap-1.5">
              {watch.length === 0 ? (
                <div className="rounded-[10px] border border-dashed border-black/[0.1] px-3 py-4 text-center text-[10.5px] text-subink/65 leading-relaxed">
                  观测列表为空：添加 ELF 变量或地址后，每 0.5 秒读取一次当前值；支持在线写入和送到「示波器」画波形。
                </div>
              ) : watch.map((w) => {
                const v = watchValues[w.id];
                const width = widthOf(w.type);
                const isWriting = rowWrite && rowWrite.id === w.id;
                return (
                  <div key={w.id} className="ui-card-soft px-2.5 py-1.5">
                    <div className="flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-mono truncate" title={`${w.name} @ ${hex(w.addr)}`}>{w.name}</div>
                        <div className="text-[9px] text-subink/55 font-mono">{hex(w.addr)} · {w.type}</div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[12px] font-semibold mono-num leading-tight">{v === undefined ? '—' : fmtValue(v)}</div>
                        {v !== undefined && w.type !== 'f32' && <div className="text-[9px] text-subink/60 font-mono leading-tight">{hex(v >>> 0, width / 4)}</div>}
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button className="w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-accent hover:bg-accent/10 transition-colors" title="在示波器中查看波形" onClick={() => handoffToScope(w)}>
                          <IconChevronRight size={12} />
                        </button>
                        <button className="w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-accent hover:bg-accent/10 transition-colors" title="写入该变量" onClick={() => setRowWrite({ id: w.id, input: '' })}>
                          <IconMemory size={12} />
                        </button>
                        <button className="w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-bad hover:bg-[#ff3b30]/[0.07] transition-colors" title="移除观测" onClick={() => setWatch((prev) => prev.filter((x) => x.id !== w.id))}>
                          <IconTrash size={12} />
                        </button>
                      </div>
                    </div>
                    {isWriting && rowWrite && (
                      <div className="mt-2 flex items-center gap-1.5">
                        <input
                          autoFocus
                          className="field !flex-1 !min-w-0 !py-1 !px-2 font-mono !text-[10.5px]"
                          placeholder={`新值（${width} 位，如 0x10 或 100）`}
                          value={rowWrite.input}
                          onChange={(e) => setRowWrite({ ...rowWrite, input: e.target.value })}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void rowWriteSubmit(w); } if (e.key === 'Escape') setRowWrite(null); }}
                        />
                        <button className="inline-flex items-center justify-center rounded-lg bg-[#b06a00] text-white px-2.5 py-1 text-[10.5px] font-medium hover:bg-[#965a00] disabled:opacity-40 shrink-0" disabled={!ready || rowWrite.busy} onClick={() => void rowWriteSubmit(w)}>
                          {rowWrite.busy ? '写入中…' : '确认写入'}
                        </button>
                        <button className="btn-ghost !py-1 !px-1.5 !text-[10.5px] shrink-0" onClick={() => setRowWrite(null)}>取消</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="ui-card p-3.5">
            <div className="flex items-center justify-between mb-2">
              <h3 className="section-title">内核寄存器</h3>
              <button className="btn-ghost !py-1 !px-2 !text-[10.5px]" disabled={!ready || regBusy} onClick={() => void reloadRegs()}>
                {regBusy ? <span className="spinner" /> : <IconRefresh size={10} />}读取寄存器
              </button>
            </div>
            {regErr && <div className="text-[10px] text-bad mb-2">{regErr}</div>}
            {regs.length === 0 ? (
              <div className="rounded-[10px] border border-dashed border-black/[0.1] px-3 py-4 text-center text-[10.5px] text-subink/65 leading-relaxed">
                点击「读取寄存器」获取 R0~R15、xPSR、MSP / PSP 等；定位 HardFault 时可先暂停内核再读取。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                {regs.map((r) => {
                  const hot = ['pc', 'sp', 'lr', 'xpsr'].includes(r.name.toLowerCase());
                  return (
                    <div key={r.name} className={`flex items-center justify-between gap-2 rounded-[7px] px-2 py-[3px] text-[10px] font-mono ${hot ? 'bg-accent/[0.06]' : 'bg-black/[0.025]'}`}>
                      <span className={`${hot ? 'text-accent font-semibold' : 'text-subink'}`}>{r.name}</span>
                      <span className="text-ink/90 select-text">{r.hex}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
