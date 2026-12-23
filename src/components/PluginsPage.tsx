import React, { useEffect, useMemo, useState } from 'react';
import type { EmbedCtx, PluginInfo, SkillInfo } from '../lib/types';
import {
  IconRefresh, IconPlus, IconChevronDown, IconChevronRight, IconFolder, IconHammer, IconSearch,
  IconUsb, IconBook, IconChip, IconAlert, IconActivity, IconPlugin, IconCheck, IconBox, IconFile, IconScope,
} from './Icons';

import { SKILL_SUMMARIES as BUILTIN_DESC, SKILL_CATS, CAT_STYLE, skillCategory } from '../lib/skillMeta';

const CAPABILITIES = [
  { icon: <IconFolder size={15} />, title: '工程理解与文件', desc: '识别 Keil / IAR / STM32CubeIDE / CMake / PlatformIO / ESP-IDF / Zephyr / Makefile 工程与 MCU；project_overview 一次拿全关键文件、工具链版本、Git、调试/烧录线索与产物；code_map（Rust 原生 repo map）提取函数/ISR/外设并按引用热度排序；schematic_analyze 快速分析 KiCad XML/Eagle .sch/KiCad 6 原理图/Protel 网表，精准识别 MCU 引脚分配与外设连接并校验固件；search_text 由 Rust 并行引擎加速（大工程更快），支持正则与通配符过滤' },
  { icon: <IconHammer size={15} />, title: '构建诊断与内存账', desc: 'diagnose_build 把编译/链接错误分类并附源码上下文与候选位置；analyze_memory 给出 Flash/RAM 占用、Top 符号、浮点/printf 开销与上次对比增量；symbol_lookup 查符号/地址并反汇编' },
  { icon: <IconChip size={15} />, title: '芯片资料与寄存器', desc: 'chip_info 覆盖 111 个主流 MCU 系列：ST 全系（STM32 F0/F1/F2/F3/F4/F7/G0/G4/H5/H7/L0/L1/L4/L5/U0/U5/WB/WL/C0 + STM8）、ESP 全系（ESP8266/ESP32/S2/S3/C2/C3/C5/C6/H2/P4）、GD32 全系（F1/F2/F3/F4/E1/E2/H7/L2 + RISC-V VF103）、TI（MSP430/MSPM0/MSP432/TM4C/C2000/CC26xx）、8051 全系（AT89C51/S52、STC89/12/15/8、CH55x、N76E003/MS51、C8051F）、NXP/Microchip/Nordic/Renesas/WCH/Artery/Infineon/AVR 等，含文档与调试/烧录线索；register_lookup 解析 SVD、CMSIS 头与 ESP-IDF 寄存器宏' },
  { icon: <IconAlert size={15} />, title: '故障分析与深度审计', desc: 'verify_all 全链路评分卡（构建/内存/静态/配置/链接/向量表/栈帧）；diagnose_fault 解码 CFSR/HFSR；backtrace_decode 解码回溯/栈转储；vector_table/linker_audit/stack_usage/struct_layout/board_config 覆盖启动、链接脚本、栈帧、结构体布局与 CubeMX/DTS；register_lookup 支持位域直接算寄存器值；peripheral_calc 计算 UART BRR/CAN 位定时/定时器 PSC·ARR；target_memory 只读读取目标内存；内置 GDB / pyOCD / OpenOCD / J-Link / 串口调试脚本库（debug_script_list / debug_script_get，可保存到工程 .embedagent/scripts）（工具总数 58）' },
  { icon: <IconFile size={15} />, title: '代码修改与终端', desc: 'edit_file 精确替换（统一 diff + 自动备份 + 可恢复）；write_file 新建/整写；run_command 运行工具链/脚本/git（高风险需批准，危险命令拦截）' },
  { icon: <IconChip size={15} />, title: '主流工具链与探针', desc: 'toolchain_doctor 检测 43 项工具链/开源工具（arm/riscv/xtensa/avr/msp430 GCC、SDCC、Keil、IAR、CMake/Ninja/Make、PlatformIO、ESP-IDF、Zephyr、Arduino CLI、OpenOCD/pyOCD/probe-rs/J-Link/st-flash/stm32flash/dfu-util/bossac/avrdude/picotool/nrfjprog/stcgal/wchisp（STC/CH55x 8051 ISP）、QEMU/Renode 仿真、sigrok、ccache 等）并生成构建/烧录/调试/仿真方案；probe_list/target_info 只读检查探针与目标；flash_firmware 双确认烧录（工具总数 58）' },
  { icon: <IconScope size={15} />, title: '在线调试：探针 / 内存 / RTT / 示波器', desc: 'target_connect 建立持久 OpenOCD TCL-RPC 探针会话：target_registers 读内核寄存器、target_control 暂停/恢复/复位、target_memory_write 写入内存/外设寄存器（confirm:"WRITE"+回读校验）、watch_variables 采样变量序列与统计；rtt_start / rtt_read / rtt_write / rtt_stop 免串口读写 SEGGER RTT（兼容 OpenOCD 内置与软件轮询）。界面内置示波器（目标变量 / 串口数值 / 演示信号实时波形与 CSV）、内存 HEX 浏览/写入、内核寄存器、实时变量观测与 RTT 读写可视化' },
  { icon: <IconUsb size={15} />, title: '串口观测', desc: '枚举与打开串口、读取最近日志、等待指定行；界面支持时间戳 / HEX 收发 / 过滤 / 暂停 / 发送历史 / 行尾选择 / 字节统计；串口写入在安全模式下需要你确认' },
  { icon: <IconBook size={15} />, title: '协议与技能', desc: '读取工程 AGENTS.md 与契约、按需加载技能、把通用协议模板写入工程（不覆盖已有文件）' },
];

const PLANNED = [
  { icon: <IconBox size={15} />, title: 'SWO / 逻辑分析仪', desc: 'SWO 跟踪与 sigrok 逻辑分析仪协议解码（UART / SPI / I2C）' },
];

function Toggle({ checked, onChange, disabled, title }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={title}
      disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}
      className={`relative w-[36px] h-[20px] rounded-full shrink-0 transition-colors ${checked ? 'bg-accent' : 'bg-black/[0.16]'} ${disabled ? 'opacity-45 pointer-events-none' : ''}`}
    >
      <span className={`absolute left-[2px] top-[2px] w-4 h-4 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)] transition-transform duration-200 ${checked ? 'translate-x-[16px]' : 'translate-x-0'}`} />
    </button>
  );
}

function skillIcon(name: string) {
  if (name.includes('bringup')) return <IconUsb size={16} />;
  if (name.includes('build')) return <IconHammer size={16} />;
  if (name.includes('serial') || name.includes('rtos')) return <IconActivity size={16} />;
  if (name.includes('fault')) return <IconAlert size={16} />;
  if (name.includes('memory')) return <IconBox size={16} />;
  if (name.includes('register')) return <IconChip size={16} />;
  if (name.includes('dma')) return <IconChip size={16} />;
  if (name.includes('toolchain') || name.includes('oss')) return <IconHammer size={16} />;
  if (name.includes('can')) return <IconActivity size={16} />;
  if (name.includes('security')) return <IconAlert size={16} />;
  if (name.includes('pack')) return <IconChip size={16} />;
  if (name.includes('tuning') || name.includes('control')) return <IconSlidersLocal />;
  return <IconBook size={16} />;
}
function IconSlidersLocal() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
      <circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="18" r="2" />
    </svg>
  );
}

export default function PluginsPage({ ctx }: { ctx: EmbedCtx }) {
  const { project } = ctx;
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyName, setBusyName] = useState('');
  const [expanded, setExpanded] = useState<string>('');
  const [preview, setPreview] = useState<{ name: string; content: string; loading?: boolean; error?: string } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [busyAdd, setBusyAdd] = useState(false);
  const [skillQuery, setSkillQuery] = useState('');
  const [skillCat, setSkillCat] = useState('all');
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [pluginDir, setPluginDir] = useState('');
  const [pluginBusy, setPluginBusy] = useState('');

  const loadPlugins = async () => {
    try {
      const r = await window.api.pluginsList();
      if (r && r.ok) { setPlugins(r.plugins || []); setPluginDir(r.dir || ''); }
    } catch (_e) { /* ignore */ }
  };
  const installPlugin = async () => {
    setPluginBusy('install');
    try {
      const r = await window.api.pluginsInstallFolder();
      if (r && r.canceled) return;
      if (!r || !r.ok) { ctx.toast((r && r.error) || '安装插件失败'); return; }
      if (r.plugins) setPlugins(r.plugins);
      ctx.toast(r.note || '插件已安装');
      await load();
    } finally { setPluginBusy(''); }
  };
  const togglePlugin = async (p: PluginInfo) => {
    setPluginBusy(p.id);
    try {
      const r = await window.api.pluginsToggle(p.id, !p.enabled);
      if (r && r.ok && r.plugins) { setPlugins(r.plugins); ctx.toast(p.enabled ? `已停用插件：${p.name}` : `已启用插件：${p.name}`); await load(); }
      else ctx.toast((r && r.error) || '切换失败');
    } finally { setPluginBusy(''); }
  };
  const removePlugin = async (p: PluginInfo) => {
    setPluginBusy(p.id);
    try {
      const r = await window.api.pluginsRemove(p.id);
      if (r && r.ok && r.plugins) { setPlugins(r.plugins); ctx.toast(`已删除插件：${p.name}`); await load(); }
      else ctx.toast((r && r.error) || '删除失败');
    } finally { setPluginBusy(''); }
  };
  const applyPluginWallpaper = async (p: PluginInfo, asset: { path: string; name: string }) => {
    const r = await window.api.pluginsApplyWallpaper(asset.path, `${p.name} · ${asset.name}`);
    if (r && r.ok && r.wallpaper) {
      window.dispatchEvent(new CustomEvent('ea:wallpaper-updated', { detail: r.wallpaper }));
      ctx.toast('已应用插件壁纸（可在侧栏「壁纸」中微调/关闭）');
    } else ctx.toast((r && r.error) || '应用壁纸失败');
  };

  const load = async () => {
    setLoading(true);
    try {
      const r = await window.api.skillsList();
      setSkills(r.skills || []);
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(); void loadPlugins(); }, [project?.dir]);
  useEffect(() => {
    const off = window.api.onSkillsChanged((p) => { if (p && Array.isArray(p.skills)) setSkills(p.skills); });
    return () => { try { off(); } catch (_e) { /* ignore */ } };
  }, []);

  const builtin = useMemo(() => skills.filter((s) => s.hasBuiltin), [skills]);
  const projectOnly = useMemo(() => skills.filter((s) => s.hasProject && !s.hasBuiltin), [skills]);
  const overrideCount = useMemo(() => skills.filter((s) => s.hasBuiltin && s.hasProject).length, [skills]);
  const enabledCount = useMemo(() => skills.filter((s) => !s.disabled).length, [skills]);
  const q = skillQuery.trim().toLowerCase();
  const filteredBuiltin = useMemo(() => builtin.filter((s) => {
    if (skillCat !== 'all' && skillCategory(s.name) !== skillCat) return false;
    if (!q) return true;
    const desc = (BUILTIN_DESC[s.name] || s.description || '').toLowerCase();
    return s.name.toLowerCase().includes(q) || desc.includes(q);
  }), [builtin, skillCat, q]);

  const toggleSkill = async (s: SkillInfo, enabled: boolean) => {
    setBusyName(s.name);
    try {
      const r = await window.api.skillsToggle(s.name, enabled);
      if (r.ok && r.skills) {
        setSkills(r.skills);
        ctx.toast(enabled ? `已启用技能：${s.name}` : `已停用技能：${s.name}`);
      } else {
        ctx.toast(r.error || '切换失败');
      }
    } finally { setBusyName(''); }
  };

  const openPreview = async (name: string) => {
    if (expanded === name) { setExpanded(''); setPreview(null); return; }
    setExpanded(name);
    setPreview({ name, content: '', loading: true });
    const r = await window.api.skillRead(name);
    if (r.ok) setPreview({ name, content: r.content || '' });
    else setPreview({ name, content: '', error: r.error || '读取失败' });
  };

  const addFromProject = async () => {
    setAddOpen(false);
    if (!project) { ctx.toast('先打开一个工程'); return; }
    setBusyAdd(true);
    try {
      await ctx.initProtocol(false);
      await load();
    } finally { setBusyAdd(false); }
  };
  const addOpenProject = async () => {
    setAddOpen(false);
    await ctx.openProject();
    await load();
  };

  return (
    <div className="flex-1 min-w-0 min-h-0 bg-white border-t border-black/[0.055] rounded-tl-[20px] rounded-tr-[20px] flex flex-col shadow-[0_-1px_0_rgba(0,0,0,0.02)]">
      <div className="flex-1 min-h-0 overflow-y-auto scroll-area">
        <div className="mx-auto max-w-[960px] w-full px-8 py-7">
          {/* 标题栏 */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-[12px] bg-[#f5f7fa] border border-black/[0.055] text-ink/75 flex items-center justify-center shrink-0">
                <IconPlugin size={18} />
              </span>
              <div>
                <h1 className="text-[21px] font-semibold tracking-[-0.025em] leading-tight">插件与技能</h1>
                <p className="mt-0.5 text-[12px] text-subink">启用、停用和查看嵌入式技能，以及内置工具能力</p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 relative">
              <button className="btn-soft !py-1.5 !px-3 !text-[12px]" onClick={() => void load()} title="刷新技能列表">
                <IconRefresh size={13} />刷新
              </button>
              <button className="btn-primary !py-1.5 !px-3 !text-[12px]" onClick={() => setAddOpen((v) => !v)}>
                <IconPlus size={13} />添加技能<IconChevronDown size={12} />
              </button>
              {addOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setAddOpen(false)} />
                  <div className="absolute right-0 top-full mt-1.5 z-40 w-[248px] rounded-[14px] bg-white border border-black/[0.08] shadow-float p-1.5 event-enter">
                    <button disabled={!project || busyAdd} onClick={() => void addFromProject()}
                      className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left disabled:opacity-40 disabled:pointer-events-none">
                      <IconBook size={14} className="mt-[2px] text-subink" />
                      <span>
                        <span className="block text-[12px] font-medium">{busyAdd ? '写入中…' : '生成通用技能模板到工程'}</span>
                        <span className="block text-[10px] text-subink mt-0.5 leading-snug">写入 skills/ 与 AGENTS.md，默认不覆盖已有文件</span>
                      </span>
                    </button>
                    <button onClick={() => void addOpenProject()}
                      className="w-full flex items-start gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left">
                      <IconFolder size={14} className="mt-[2px] text-subink" />
                      <span>
                        <span className="block text-[12px] font-medium">打开其他工程…</span>
                        <span className="block text-[10px] text-subink mt-0.5 leading-snug">工程自带的 skills/*/SKILL.md 会自动出现在这里</span>
                      </span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* 概览统计 */}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {[
              ['内置技能', `${builtin.length} 个`, 'bg-accent/[0.07] text-accent'],
              ['工程技能', `${projectOnly.length} 个`, 'bg-black/[0.045] text-subink'],
              ['已启用', `${enabledCount} / ${skills.length}`, 'bg-[#34c759]/10 text-[#1d8f3f]'],
              ['内置工具', '58 个', 'bg-[#af52de]/10 text-[#8944ab]'],
              ['芯片系列', '111 个', 'bg-[#ff9f0a]/[0.12] text-[#b06a00]'],
            ].map(([k, v, cls]) => (
              <span key={k as string} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10.5px] font-medium ${cls as string}`}>
                <span className="opacity-70">{k}</span><span className="font-semibold mono-num">{v}</span>
              </span>
            ))}
          </div>

          {/* 万物皆插件：插件系统 + DSH 兼容层 */}
          <section className="mt-6 rounded-[16px] border border-black/[0.065] bg-[#fbfbfd] p-3.5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-7 h-7 rounded-[8px] bg-black text-white flex items-center justify-center shrink-0"><IconPlugin size={14} /></span>
                <div className="min-w-0">
                  <h2 className="text-[13px] font-semibold">插件（万物皆插件）</h2>
                  <p className="text-[10px] text-subink/70 leading-snug">原生插件可贡献：技能 / 斜杠命令 / MCP 工具 / Hooks / 壁纸。<b>不保证兼容所有 DSH 插件</b>：DSH 插件（Cordis 运行时）无法原样执行，仅识别 DSH 清单并提取壁纸/皮肤类静态资源。</p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button className="btn-ghost !py-1.5 !px-2 !text-[10.5px]" onClick={() => void window.api.pluginsOpenDir()} title={pluginDir}>打开插件目录</button>
                <button className="btn-primary !py-1.5 !px-2.5 !text-[11px]" onClick={() => void installPlugin()} disabled={pluginBusy === 'install'}><IconPlus size={11} />{pluginBusy === 'install' ? '安装中…' : '安装 KittyBro 插件 / 识别 DSH 插件'}</button>
              </div>
            </div>
            {plugins.length === 0 ? (
              <div className="mt-2.5 text-[10.5px] text-subink/65 leading-relaxed rounded-[10px] bg-white/70 border border-dashed border-black/[0.08] px-3 py-2.5">
                暂无插件。点击「安装插件 / 导入 DSH 插件」选择本地文件夹：<span className="font-mono">kittybro-plugin.json</span> 为 KittyBro 原生插件；含 <span className="font-mono">dsh</span> 字段的 <span className="font-mono">package.json</span> 会按 DSH 兼容层识别。注意：DSH 插件依赖 @deepseek-ai/cordis 与 DSH Web UI Slots，无法原样执行；壁纸/皮肤类的静态资源可被提取直接应用，技能/命令/MCP 建议用 KittyBro 原生插件封装（原生 Wallpaper Engine / MCP / Hooks 已内置等价能力）。
              </div>
            ) : (
              <div className="mt-2.5 space-y-1.5">
                {plugins.map((p) => (
                  <div key={p.id} className="rounded-[11px] bg-white border border-black/[0.06] px-3 py-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[12px] font-semibold">{p.name}</span>
                      <span className="text-[9.5px] text-subink/55 mono-num">v{p.version || '?'}</span>
                      <span className={`chip !text-[9px] !py-[1px] ${p.surface === 'dsh' ? 'bg-[#ff9f0a]/12 text-[#9a5b00]' : 'bg-accent/10 text-accent'}`}>{p.surface === 'dsh' ? (p.dshCompat === 'partial-wallpaper' ? 'DSH 部分兼容（壁纸资源）' : 'DSH 需运行时') : 'KittyBro 原生'}</span>
                      <span className={`chip !text-[9px] !py-[1px] ${p.enabled ? 'bg-[#34c759]/10 text-[#1d8f3f]' : 'bg-black/[0.05] text-subink'}`}>{p.enabled ? '已启用' : '已停用'}</span>
                      <div className="ml-auto flex items-center gap-1">
                        <button className="btn-ghost !py-1 !px-2 !text-[10px]" onClick={() => void togglePlugin(p)} disabled={pluginBusy === p.id}>{p.enabled ? '停用' : '启用'}</button>
                        <button className="btn-danger !py-1 !px-2 !text-[10px]" onClick={() => void removePlugin(p)} disabled={pluginBusy === p.id}>删除</button>
                      </div>
                    </div>
                    {p.description && <div className="mt-1 text-[10.5px] text-subink/75 leading-snug">{p.description}</div>}
                    {p.note && <div className="mt-1 text-[9.5px] text-subink/60 leading-snug">{p.note}</div>}
                    <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[9.5px] text-subink/60">
                      {p.contributions.skills && <span className="chip !text-[9px] !py-[1px] bg-[#af52de]/10 text-[#8944ab]">技能</span>}
                      {p.contributions.commands && <span className="chip !text-[9px] !py-[1px] bg-[#30b0c7]/10 text-[#137a8a]">命令</span>}
                      {Object.keys(p.contributions.mcpServers || {}).length > 0 && <span className="chip !text-[9px] !py-[1px] bg-accent/10 text-accent">MCP ×{Object.keys(p.contributions.mcpServers).length}</span>}
                      {(p.contributions.hooks || []).length > 0 && <span className="chip !text-[9px] !py-[1px] bg-[#ff9f0a]/12 text-[#9a5b00]">Hooks ×{p.contributions.hooks.length}</span>}
                      {p.contributions.wallpaper && <span className="chip !text-[9px] !py-[1px] bg-[#34c759]/10 text-[#1d8f3f]">壁纸</span>}
                    </div>
                    {p.assets && p.assets.length > 0 && (
                      <div className="mt-2 flex items-center gap-1.5 overflow-x-auto scroll-area pb-1">
                        {p.assets.slice(0, 12).map((a) => (
                          <button key={a.path} title={`应用壁纸：${a.name}`} onClick={() => void applyPluginWallpaper(p, a)} className="relative w-[92px] h-[56px] rounded-[8px] overflow-hidden border border-black/[0.08] hover:border-accent/50 shrink-0 bg-black/5 group">
                            {a.kind === 'video' ? <video src={a.url} muted loop playsInline className="w-full h-full object-cover" /> : <img src={a.url} alt="" className="w-full h-full object-cover" />}
                            <span className="absolute bottom-0 inset-x-0 bg-black/55 text-white text-[8px] px-1 py-[1px] truncate group-hover:bg-accent/85">{a.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 内置嵌入式技能 */}
          <section className="mt-7">
            <div className="flex items-center justify-between gap-3 mb-2">
              <div className="flex items-center gap-2">
                <h2 className="section-title">内置嵌入式技能</h2>
                <span className="chip bg-black/[0.04] text-subink">{builtin.length}</span>
              </div>
              <span className="text-[10.5px] text-subink/60">
                {project && overrideCount > 0 ? `其中 ${overrideCount} 个被工程同名技能覆盖` : '随应用内置，可停用'}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <div className="flex flex-wrap items-center gap-1">
                {SKILL_CATS.map((c) => {
                  const count = c.key === 'all' ? builtin.length : builtin.filter((s) => skillCategory(s.name) === c.key).length;
                  const active = skillCat === c.key;
                  return (
                    <button key={c.key} onClick={() => setSkillCat(c.key)}
                      className={`px-2.5 py-1 rounded-full text-[10.5px] font-medium transition-colors border ${
                        active ? 'bg-ink text-white border-ink shadow-pill' : 'bg-white text-subink border-black/[0.07] hover:bg-black/[0.035]'
                      }`}>
                      {c.label}<span className="ml-1 opacity-60 mono-num">{count}</span>
                    </button>
                  );
                })}
              </div>
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subink/45"><IconSearch size={12} /></span>
                <input value={skillQuery} onChange={(e) => setSkillQuery(e.target.value)}
                  placeholder="搜索技能名或能力…"
                  className="h-7 w-[190px] rounded-full border border-black/[0.07] bg-white pl-7 pr-2.5 text-[11px] outline-none focus:border-accent/40 focus:ring-2 focus:ring-accent/[0.08] placeholder:text-subink/45" />
              </div>
            </div>
            {loading ? (
              <div className="py-6 text-[12px] text-subink flex items-center gap-2"><span className="spinner" />加载中…</div>
            ) : filteredBuiltin.length === 0 ? (
              <div className="mt-2 rounded-[12px] border border-dashed border-black/[0.1] px-4 py-5 text-[11.5px] text-subink text-center">
                没有匹配「{skillQuery || SKILL_CATS.find((c) => c.key === skillCat)?.label}」的技能
              </div>
            ) : (
              <div className="mt-1 grid grid-cols-1 md:grid-cols-2 gap-2">
                {filteredBuiltin.map((s) => {
                  const disabled = !!s.disabled;
                  const open = expanded === s.name;
                  return (
                    <div key={s.name} className={`ui-card !rounded-[13px] overflow-hidden transition-shadow hover:shadow-card ${open ? 'md:col-span-2 border-accent/25' : ''}`}>
                      <div className="flex items-center gap-2.5 px-3 py-2.5">
                        <button type="button" onClick={() => void openPreview(s.name)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 text-left">
                          <span className={`w-8 h-8 rounded-[9px] border border-black/[0.055] flex items-center justify-center shrink-0 ${disabled ? 'bg-black/[0.025] text-subink/45' : 'bg-[#f5f7fa] text-ink/75'}`}>
                            {skillIcon(s.name)}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5 flex-wrap">
                              <span className={`text-[12.5px] font-medium ${disabled ? 'text-subink' : 'text-ink'}`}>{s.name}</span>
                              <span className={`text-[9px] px-1.5 py-[1px] rounded-full font-medium ${CAT_STYLE[skillCategory(s.name)]}`}>{SKILL_CATS.find((c) => c.key === skillCategory(s.name))?.label}</span>
                              {s.overridesBuiltin && (
                                <span className="text-[9px] px-1.5 py-[1px] rounded-full bg-[#34c759]/[0.12] text-[#1d8f3f] font-medium">工程同名覆盖</span>
                              )}
                              {disabled && (
                                <span className="text-[9px] px-1.5 py-[1px] rounded-full bg-black/[0.06] text-subink font-medium">已停用</span>
                              )}
                              <IconChevronRight size={10} className={`text-subink/40 transition-transform ${open ? 'rotate-90' : ''}`} />
                            </span>
                            <span className="block text-[10.5px] text-subink mt-0.5 leading-relaxed line-clamp-2">
                              {BUILTIN_DESC[s.name] || s.description}
                            </span>
                          </span>
                        </button>
                        <Toggle checked={!disabled} disabled={busyName === s.name} onChange={(v) => void toggleSkill(s, v)}
                          title={disabled ? '启用该技能' : '停用该技能（Agent 将不再加载它）'} />
                      </div>
                      {open && (
                        <div className="px-3 pb-3">
                          {preview && preview.name === s.name && (
                            preview.loading ? (
                              <div className="text-[11px] text-subink flex items-center gap-1.5 py-2 pl-1"><span className="spinner" />读取技能内容…</div>
                            ) : preview.error ? (
                              <div className="text-[11px] text-bad py-1">{preview.error}</div>
                            ) : (
                              <pre className="max-h-[240px] overflow-auto scroll-area rounded-[10px] bg-[#fafafa] border border-black/[0.05] p-3 text-[10.5px] leading-[1.7] whitespace-pre-wrap font-mono text-ink/80 select-text">{preview.content}</pre>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 当前工程技能 */}
          <section className="mt-7">
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-[12px] font-semibold text-subink/85">当前工程技能</h2>
              <span className="text-[10.5px] text-subink/60">{project ? project.name : '未打开工程'}</span>
            </div>
            {projectOnly.length === 0 ? (
              <div className="mt-1 rounded-[12px] border border-dashed border-black/[0.1] px-4 py-4 text-[11.5px] text-subink leading-relaxed">
                {project
                  ? (overrideCount > 0
                    ? `当前工程的同名 SKILL.md 已覆盖 ${overrideCount} 个内置技能（见上方标记）；自定义的新技能会显示在这里。`
                    : '当前工程暂无自带技能。可点击右上角「添加技能」把通用嵌入式技能模板写入工程，或在工程的 skills/<名字>/SKILL.md 里自定义。')
                  : '打开工程后，这里会列出该工程自带的 skills/*/SKILL.md。'}
              </div>
            ) : (
              <div className="mt-1">
                {projectOnly.map((s) => {
                  const disabled = !!s.disabled;
                  const open = expanded === s.name;
                  return (
                    <div key={s.name} className="border-b border-black/[0.045] last:border-0">
                      <div className="flex items-center gap-3 py-3 rounded-[10px] px-2 -mx-2 hover:bg-black/[0.022] transition-colors">
                        <button type="button" onClick={() => void openPreview(s.name)}
                          className="flex items-center gap-3 min-w-0 flex-1 text-left">
                          <span className={`w-9 h-9 rounded-[10px] border border-black/[0.055] flex items-center justify-center shrink-0 ${disabled ? 'bg-black/[0.025] text-subink/45' : 'bg-[#f5f7fa] text-ink/75'}`}>
                            <IconBook size={16} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2 flex-wrap">
                              <span className={`text-[13px] font-medium ${disabled ? 'text-subink' : 'text-ink'}`}>{s.name}</span>
                              <span className="text-[9.5px] px-1.5 py-[1px] rounded bg-[#34c759]/[0.12] text-[#1d8f3f] font-medium">工程</span>
                              {disabled && <span className="text-[9.5px] px-1.5 py-[1px] rounded bg-black/[0.06] text-subink font-medium">已停用</span>}
                              <IconChevronRight size={11} className={`text-subink/40 transition-transform ${open ? 'rotate-90' : ''}`} />
                            </span>
                            <span className="block text-[11px] text-subink mt-0.5 leading-relaxed line-clamp-2">{s.description || '工程自带技能'}</span>
                          </span>
                        </button>
                        <Toggle checked={!disabled} disabled={busyName === s.name} onChange={(v) => void toggleSkill(s, v)}
                          title={disabled ? '启用该技能' : '停用该技能（Agent 将不再加载它）'} />
                      </div>
                      {open && (
                        <div className="pb-3 pl-[48px] pr-1 -mt-1">
                          {preview && preview.name === s.name && (
                            preview.loading ? (
                              <div className="text-[11px] text-subink flex items-center gap-1.5 py-2"><span className="spinner" />读取技能内容…</div>
                            ) : preview.error ? (
                              <div className="text-[11px] text-bad py-1">{preview.error}</div>
                            ) : (
                              <pre className="max-h-[240px] overflow-auto scroll-area rounded-[10px] bg-black/[0.03] border border-black/[0.045] p-3 text-[10.5px] leading-relaxed whitespace-pre-wrap font-mono text-ink/80 select-text">{preview.content}</pre>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 内置能力 */}
          <section className="mt-8">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <h2 className="section-title">内置能力（随应用提供）</h2>
                <span className="chip bg-black/[0.04] text-subink">{CAPABILITIES.length}</span>
              </div>
              <span className="text-[10.5px] text-subink/60">工具层 · 不占用模型上下文</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {CAPABILITIES.map((c) => (
                <div key={c.title} className="ui-card !rounded-[14px] p-3.5 hover:shadow-card transition-shadow">
                  <div className="flex items-center gap-2.5">
                    <span className="w-8 h-8 rounded-[9px] border border-black/[0.055] bg-[#f5f7fa] text-ink/75 flex items-center justify-center shrink-0">{c.icon}</span>
                    <span className="text-[12.5px] font-medium flex-1 min-w-0 truncate">{c.title}</span>
                    <span className="inline-flex items-center gap-1 text-[9.5px] text-[#1d8f3f] bg-[#34c759]/10 px-2 py-[2px] rounded-full shrink-0">
                      <IconCheck size={10} />已启用
                    </span>
                  </div>
                  <div className="text-[10.5px] text-subink mt-2 leading-relaxed">{c.desc}</div>
                </div>
              ))}
            </div>
          </section>

          {/* 即将支持 */}
          <section className="mt-8 mb-4">
            <div className="flex items-center justify-between mb-2">
              <h2 className="section-title">即将支持</h2>
              <span className="text-[10.5px] text-subink/60">规划中的嵌入式能力</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {PLANNED.map((c) => (
                <div key={c.title} className="ui-card-soft p-3.5 flex items-start gap-2.5">
                  <span className="w-8 h-8 rounded-[9px] border border-black/[0.05] bg-white text-subink/55 flex items-center justify-center shrink-0">{c.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[12.5px] font-medium text-subink">{c.title}</span>
                      <span className="text-[9px] px-1.5 py-[1px] rounded-full bg-black/[0.055] text-subink font-medium">规划中</span>
                    </div>
                    <div className="text-[10.5px] text-subink/75 mt-1 leading-relaxed">{c.desc}</div>
                  </div>
                  <Toggle checked={false} onChange={() => {}} disabled title="后续版本开放" />
                </div>
              ))}
            </div>
          </section>

          <div className="mt-5 text-[10.5px] text-subink/55 leading-relaxed">
            提示：停用技能后，内置 Agent 的 `list_skills / read_skill` 与系统提示词都不再包含它；重新打开开关即可恢复。工程自带的 AGENTS.md 与 ai/contract.md 仍会被读取。
          </div>
        </div>
      </div>
    </div>
  );
}
