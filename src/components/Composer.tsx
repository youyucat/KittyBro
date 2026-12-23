import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EmbedCtx, ModelProfileView, PermissionLevel, RemoteModel } from '../lib/types';
import { takePendingPrompt } from '../lib/ask';
import {
  IconPlus, IconChevronDown, IconShield, IconFolder, IconChip, IconCheck, IconGear,
  IconSend, IconStop, IconRefresh, IconBook, IconExternal, IconTrash, IconGit,
} from './Icons';

interface ModelFormState {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: string;
}

const PERMS: { key: PermissionLevel; label: string; desc: string; danger?: boolean }[] = [
  { key: 'readonly', label: '只读模式', desc: '只能查看工程与状态；构建、协议写入、串口等操作会被直接阻止' },
  { key: 'safe', label: '安全模式', desc: '高风险操作（例如串口发送数据）会弹出确认卡片，由你决定是否执行' },
  { key: 'full', label: '允许完全访问', desc: '所有工具自动执行，不再逐次确认；仅建议在受控设备上使用', danger: true },
];

const MODEL_PRESETS: { key: string; label: string; baseUrl: string; model: string; apiKey?: string }[] = [
  { key: 'opencode-go', label: 'OpenCode Go', baseUrl: 'https://opencode.ai/zen/go/v1', model: 'deepseek-v4.1-flash' },
  { key: 'magpie', label: 'Magpie 网关', baseUrl: 'http://127.0.0.1:3425/v1', model: 'workbuddy/DeepSeek-V4.1-Flash', apiKey: 'magpie' },
  { key: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { key: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { key: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { key: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
  { key: 'moonshot', label: 'Kimi / Moonshot', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { key: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { key: 'dashscope', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { key: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  { key: 'together', label: 'Together', baseUrl: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  { key: 'xai', label: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', model: 'grok-2-latest' },
  { key: 'ollama', label: 'Ollama 本地', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' },
  { key: 'lmstudio', label: 'LM Studio 本地', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model' },
];
const PRESET_LABELS = MODEL_PRESETS.map((p) => p.label);

function formatContext(n?: number | null) {
  if (!n) return '';
  if (n >= 1000000) return `${+(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

const EFFORT_LEVELS = [
  { key: 'low', label: '快速', desc: '更快更省', color: '#34c759' },
  { key: 'medium', label: '均衡', desc: '默认', color: '#0a84ff' },
  { key: 'high', label: '深度', desc: '多步推理', color: '#a855f7' },
  { key: 'xhigh', label: '极致', desc: '最强思考', color: '#f43f5e' },
] as const;
const CONTEXT_OPTIONS = [
  { value: 0, label: '自动' }, { value: 32000, label: '32K' }, { value: 64000, label: '64K' },
  { value: 128000, label: '128K' }, { value: 200000, label: '200K' }, { value: 1000000, label: '1M' },
];

function draftKey(id: string) { return `ea.draft.${id}`; }

export default function Composer({ ctx, centered = false }: { ctx: EmbedCtx; centered?: boolean }) {
  const { agentCfg, project, running } = ctx;
  const [text, setText] = useState('');
  const [menu, setMenu] = useState<'model' | 'project' | 'permission' | 'plus' | 'branch' | null>(null);
  const [gitInfo, setGitInfo] = useState<any | null>(null);
  const menuPos = centered ? 'top-full mt-2' : 'bottom-full mb-2';
  useEffect(() => {
    let cancelled = false;
    if (!project?.dir) { setGitInfo(null); return; }
    window.api.gitWorkspaceInfo().then((r) => { if (!cancelled) setGitInfo(r || null); }).catch(() => { if (!cancelled) setGitInfo(null); });
    return () => { cancelled = true; };
  }, [project?.dir, menu]);
  const [modelForm, setModelForm] = useState<ModelFormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [remoteModels, setRemoteModels] = useState<RemoteModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testState, setTestState] = useState<{ key: string; ok: boolean; ms?: number; reply?: string; error?: string } | null>(null);
  const [modelsError, setModelsError] = useState('');
  const [modelsEndpoint, setModelsEndpoint] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [files, setFiles] = useState<string[]>([]);
  const [suggest, setSuggest] = useState<{ kind: 'slash' | 'mention'; query: string; index: number } | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  /* 外部请求打开模型列表 */
  useEffect(() => {
    if (ctx.modelMenuSeq > 0) {
      setModelForm(null);
      setMenu('model');
    }
  }, [ctx.modelMenuSeq]);

  /* 工程文件列表（@ 引用） */
  useEffect(() => {
    let cancelled = false;
    if (!project?.dir) { setFiles([]); return; }
    void window.api.projectFiles().then((r) => { if (!cancelled) setFiles(r.ok ? r.files : []); }).catch(() => { if (!cancelled) setFiles([]); });
    return () => { cancelled = true; };
  }, [project?.dir]);

  /* 草稿：按会话持久化，切换会话时恢复 */
  useEffect(() => {
    const id = ctx.activeId;
    let d = '';
    try { d = id ? localStorage.getItem(draftKey(id)) || '' : ''; } catch (_e) { /* ignore */ }
    setText(d);
    setSuggest(null);
    setMenu(null);
    setModelForm(null);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (el) { el.style.height = 'auto'; el.style.height = Math.max(62, Math.min(el.scrollHeight, 220)) + 'px'; }
    });
  }, [ctx.activeId]);

  /* 焦点：切换会话/回到对话页时聚焦输入框；响应全局 Ctrl+/ 或命令面板的聚焦请求 */
  useEffect(() => {
    if (ctx.view !== 'agent') return;
    const t = setTimeout(() => taRef.current?.focus(), 80);
    return () => clearTimeout(t);
  }, [ctx.activeId, ctx.view]);
  useEffect(() => {
    const focus = () => taRef.current?.focus();
    window.addEventListener('ea:focus-composer', focus);
    return () => window.removeEventListener('ea:focus-composer', focus);
  }, []);

  /* 输入框高度自适应 */
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.max(62, Math.min(el.scrollHeight, 220)) + 'px';
  }, [text]);

  /* 选区引用（波形 / 代码）→ 填入输入框：支持从其它页面暂存后切回，也支持当前已挂载时即时插入 */
  useEffect(() => {
    const insertIncoming = (incoming: string, replace = false) => {
      const t = String(incoming || '');
      if (!t.trim()) return;
      setText((prev) => {
        const next = replace || !prev.trim() ? t : prev.replace(/\s+$/, '') + '\n\n' + t;
        try {
          const id = ctx.activeId;
          if (id) localStorage.setItem(draftKey(id), next);
        } catch (_e) { /* ignore */ }
        return next;
      });
      setSuggest(null);
      setMenu(null);
      setModelForm(null);
      requestAnimationFrame(() => {
        const el = taRef.current;
        if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); el.scrollTop = el.scrollHeight; }
      });
    };
    const pending = takePendingPrompt();
    if (pending) insertIncoming(pending);
    const onInsert = (e: Event) => {
      const d = (e as CustomEvent<{ text?: string; replace?: boolean }>).detail;
      if (d && typeof d.text === 'string') insertIncoming(d.text, !!d.replace);
    };
    window.addEventListener('ea:insert-prompt', onInsert);
    return () => window.removeEventListener('ea:insert-prompt', onInsert);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.activeId, ctx.view]);

  /* Esc 关闭当前菜单 */
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setMenu(null); setModelForm(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu]);

  const models: ModelProfileView[] = (agentCfg && agentCfg.models) || [];
  const activeModel = models.find((m) => m.active) || models[0] || null;
  const curPerm = PERMS.find((p) => p.key === ((agentCfg && agentCfg.permission) || 'safe')) || PERMS[1];
  const [effortDrag, setEffortDrag] = useState<number | null>(null);
  useEffect(() => { setEffortDrag(null); }, [activeModel?.id]);
  const savedEffortIdx = Math.max(0, EFFORT_LEVELS.findIndex((l) => l.key === (activeModel?.reasoningEffort || 'medium')));
  const effortIdx = effortDrag !== null ? Math.max(0, Math.min(3, effortDrag)) : savedEffortIdx;
  const commitEffort = (idx: number) => {
    setEffortDrag(null);
    if (!activeModel) return;
    const lvl = EFFORT_LEVELS[Math.max(0, Math.min(3, idx))].key;
    if ((activeModel.reasoningEffort || 'medium') === lvl) return;
    void ctx.saveAgentConfig({ modelPatch: { id: activeModel.id, reasoningEffort: lvl } });
  };
  const currentCtxLen = Number(activeModel?.contextLength || 0);

  const updateText = (val: string) => {
    setText(val);
    try {
      const id = ctx.activeId;
      if (!id) return;
      if (val) localStorage.setItem(draftKey(id), val);
      else localStorage.removeItem(draftKey(id));
    } catch (_e) { /* ignore */ }
  };
  const closeMenus = () => { setMenu(null); setModelForm(null); setConfirmDeleteId(null); };

  const [customCommands, setCustomCommands] = useState<Array<{ key: string; title: string; description: string; body: string }>>([]);
  useEffect(() => {
    let cancelled = false;
    if (!ctx.project?.dir) { setCustomCommands([]); return; }
    window.api.commandsList().then((r) => { if (!cancelled && r && r.ok) setCustomCommands(r.commands || []); }).catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [ctx.project?.dir]);

  const slashCommands = useMemo(() => [
    { key: 'new', title: '新建会话', desc: '新建空白会话并回到对话', run: () => { void ctx.newSession(); } },
    { key: 'clear', title: '清空当前会话', desc: '清除当前会话的消息与工具记录', run: () => { void ctx.clearSession(); } },
    { key: 'compact', title: '压缩上下文为摘要', desc: '把当前会话要点写入跨轮记忆，释放上下文', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.compactSession(); } },
    { key: 'clone', title: '克隆 Git / GitHub 仓库', desc: '输入仓库地址克隆并导入为当前工程', run: () => { ctx.openCloneDialog(); } },
    { key: 'verify', title: '全链路体检', desc: '发送 verify_all 请求，输出评分卡与优先处理项', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请对当前工程执行全链路验证（verify_all），汇总评分卡与优先处理项，并给出下一步建议。'); } },
    /* 固件引擎（dsh-firmware 移植层）斜杠命令：和 dsh 的 /stm32-* 一一对应，但走 KittyBro 的工具与审批 */
    { key: 'stm32-doctor', title: '固件体检 /stm32-doctor', desc: '工具链 / 残留调试进程 / gdb 端口 / .elf 与 .ioc 告警逐项检查', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请对当前工程做固件体检：调用 firmware_doctor（如需更细的工具链缺件与安装方式，再补 stm32_env_probe 或 stm32_doctor），把 pass/warn/fail 与下一步动作说清。'); } },
    { key: 'stm32-env', title: '工具链体检 /stm32-env', desc: '编译/烧录/调试/生成四项能力缺什么、装在哪、怎么装', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请检查当前机器的 STM32 工具链（gcc/cmake/ninja/openocd/gdb/CubeMX）是否齐备：调用 stm32_doctor，按编译/烧录/调试/生成四项逐项说明缺件、安装位置与安装命令。'); } },
    { key: 'stm32-gen', title: '无头重新生成 /stm32-gen', desc: '按 .ioc 调 STM32CubeMX 重新生成代码（USER CODE 按标签搬回）', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请按当前工程的 .ioc 做一次无头重新生成：先 stm32_ioc_inspect 确认 Serial Wire 与配置无告警，再调用 stm32_generate（skipIfUnchanged 默认即可），最后报告产物位置与被保留的 USER CODE 块。'); } },
    { key: 'stm32-build', title: '编译 /stm32-build', desc: 'CMake + Ninja 编译，返回错误行、警告数与 Flash/RAM 占用', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请编译当前工程：调用 firmware_build（STM32/ESP32 会自动分派；需要全清时 clean=true，缓存对不上时 reconfigure=true），报告错误行、警告数、FLASH/RAM 占用与产物路径。'); } },
    { key: 'stm32-flash', title: '只烧录 /stm32-flash', desc: 'program + verify + reset，烧完立刻释放探针（不进调试会话）', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请只烧录不调试：调用 firmware_flash（烧前确认 Serial Wire 未被关闭；烧完报告是否 Programming Finished / Verified OK）。不要建立调试会话。'); } },
    { key: 'stm32-debug', title: '烧录并调试 /stm32-debug', desc: '停在 main 抓现场；之后可用 firmware_debug_eval 连续读变量/寄存器', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请烧录并进入调试：调用 firmware_debug_run 停在 main 抓一次现场（寄存器/调用栈/局部变量）；如需连续调试再开 firmware_debug_session，结束时用 firmware_debug_stop 释放探针。'); } },
    { key: 'stm32-stop', title: '释放探针 /stm32-stop', desc: '关闭调试会话与 RTT，把探针还回去', run: () => { if (running) { ctx.toast('Agent 运行中，请先停止或等待完成'); return; } void ctx.sendMessage('请释放探针：调用 firmware_debug_stop（如果 RTT 在跑也一起停 stm32_rtt stop），并确认没有残留 openocd/gdb 进程。'); } },
    { key: 'project', title: '打开工程页', desc: '查看/修改工程识别与构建、烧录命令', run: () => ctx.setView('project') },
    { key: 'build', title: '打开构建页', desc: '编译 / 烧录与终端日志', run: () => ctx.setView('build') },
    { key: 'device', title: '打开串口页', desc: '串口观测与收发', run: () => ctx.setView('device') },
    { key: 'scope', title: '打开调试 · 示波器', desc: '实时波形：目标变量 / 串口数值 / 演示信号', run: () => ctx.setView('scope') },
    { key: 'memory', title: '打开调试 · 内存', desc: '内存 HEX 读写 / 内核寄存器 / 实时变量', run: () => ctx.setView('memory') },
    { key: 'rtt', title: '打开调试 · RTT', desc: 'SEGGER RTT 日志读取与输入', run: () => ctx.setView('rtt') },
    { key: 'scripts', title: '打开调试 · 脚本库', desc: 'GDB / pyOCD / OpenOCD / J-Link / 串口调试脚本', run: () => ctx.setView('scripts') },
    { key: 'skills', title: '打开技能页', desc: 'AGENTS.md / 契约 / 技能内容', run: () => ctx.setView('skills') },
    { key: 'plugins', title: '打开插件与技能', desc: '查看全部内置技能与工具能力', run: () => ctx.setView('plugins') },
    { key: 'model', title: '切换模型 / API 设置', desc: '选择模型或编辑 API Key', run: () => ctx.openModelMenu() },
    ...customCommands.map((c) => ({
      key: c.key,
      title: `自定义：/${c.key}`,
      desc: c.description || '工程自定义斜杠命令（可带参数，支持 $ARGUMENTS）',
      run: () => {
        updateText(`/${c.key} `);
        requestAnimationFrame(() => {
          const el = taRef.current;
          if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
        });
      },
    })),
  ], [ctx, running, customCommands]);

  const mentionItems = useMemo(() => {
    if (!suggest || suggest.kind !== 'mention') return [] as string[];
    const q = suggest.query.toLowerCase();
    return files.filter((f) => f.toLowerCase().includes(q)).slice(0, 8);
  }, [suggest, files]);

  const slashItems = useMemo(() => {
    if (!suggest || suggest.kind !== 'slash') return [] as typeof slashCommands;
    const q = suggest.query.toLowerCase();
    return slashCommands.filter((c) => c.key.includes(q) || c.title.toLowerCase().includes(q));
  }, [suggest, slashCommands]);

  const suggestItems = suggest ? (suggest.kind === 'slash' ? slashItems : mentionItems) : [];
  const activeIndex = suggest ? Math.max(0, Math.min(suggest.index, Math.max(0, suggestItems.length - 1))) : 0;

  const detectSuggest = (val: string, caret: number) => {
    const before = val.slice(0, caret);
    const slashM = before.match(/^\/([^\s]*)$/);
    if (slashM) {
      const q = slashM[1].toLowerCase();
      if (slashCommands.some((c) => c.key.includes(q) || c.title.toLowerCase().includes(q))) {
        setSuggest((prev) => ({ kind: 'slash', query: q, index: prev && prev.kind === 'slash' ? prev.index : 0 }));
      } else setSuggest(null);
      return;
    }
    const atM = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (atM) {
      const q = atM[1].toLowerCase();
      setSuggest((prev) => ({ kind: 'mention', query: q, index: prev && prev.kind === 'mention' ? prev.index : 0 }));
      return;
    }
    setSuggest(null);
  };

  const pickSlash = (cmd: typeof slashCommands[number]) => {
    updateText('');
    setSuggest(null);
    closeMenus();
    cmd.run();
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const pickMention = (file: string) => {
    const el = taRef.current;
    const caret = el ? el.selectionStart : text.length;
    const before = text.slice(0, caret);
    const after = text.slice(caret);
    const m = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!m) { setSuggest(null); return; }
    const start = before.length - m[1].length - 1;
    const next = `${before.slice(0, start)}@${file} ${after}`;
    updateText(next);
    setSuggest(null);
    requestAnimationFrame(() => {
      const pos = start + file.length + 2;
      if (el) { el.focus(); el.setSelectionRange(pos, pos); }
    });
  };

  const send = () => {
    let t = text.trim();
    if (!t || running) return;
    // 自定义斜杠命令：/name args → 展开命令模板（$ARGUMENTS 替换为 args）
    const m = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(t);
    if (m) {
      const hit = customCommands.find((c) => c.key === m[1].toLowerCase());
      if (hit) t = hit.body.replace(/\$ARGUMENTS/g, m[2] || '');
    }
    updateText('');
    setText('');
    setSuggest(null);
    closeMenus();
    void ctx.sendMessage(t);
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const recallLastUser = () => {
    const msgs = ctx.session?.messages || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') return msgs[i].text;
    }
    return '';
  };

  const chooseModel = async (id: string, label: string) => {
    closeMenus();
    await ctx.saveAgentConfig({ activeModelId: id }, `已切换模型：${label}`);
  };

  const resetRemoteModels = () => {
    setRemoteModels([]);
    setModelsError('');
    setModelsEndpoint('');
    setModelQuery('');
  };

  /* 网络错误友好化：本机网关（Magpie / Ollama / LM Studio）未启动时给出明确提示 */
  const friendlyNetError = (raw: string, baseUrl: string) => {
    const msg = String(raw || '');
    if (/fetch failed|ECONNREFUSED|Failed to fetch|NetworkError|socket hang up/i.test(msg)) {
      if (/127\.0\.0\.1:342[56]|localhost:342[56]/i.test(baseUrl)) {
        return '无法连接本地 Magpie 网关：请先安装并启动 Magpie（默认监听 127.0.0.1:3425），再获取模型列表';
      }
      if (/127\.0\.0\.1|localhost/i.test(baseUrl)) {
        return `无法连接本机服务（${baseUrl.replace(/^https?:\/\//, '')}）：请确认服务已启动且端口正确`;
      }
    }
    return msg;
  };

  const openAddModel = () => {
    resetRemoteModels();
    setConfirmDeleteId(null);
    setTestState(null);
    setModelForm({
      id: '', label: '', baseUrl: MODEL_PRESETS[0].baseUrl, model: MODEL_PRESETS[0].model, apiKey: '',
      temperature: String(agentCfg ? agentCfg.temperature : 0.2),
    });
  };

  const openEditModel = (m: ModelProfileView) => {
    resetRemoteModels();
    setConfirmDeleteId(null);
    setTestState(null);
    setModelForm({
      id: m.id, label: m.label, baseUrl: m.baseUrl, model: m.model, apiKey: '',
      temperature: String(agentCfg ? agentCfg.temperature : 0.2),
    });
  };

  const applyPreset = (p: typeof MODEL_PRESETS[number]) => {
    setModelForm((f) => {
      if (!f) return f;
      const keepLabel = f.label.trim() && !PRESET_LABELS.includes(f.label.trim());
      return {
        ...f, baseUrl: p.baseUrl, model: p.model, label: keepLabel ? f.label : p.label,
        ...(p.apiKey !== undefined ? { apiKey: p.apiKey } : {}),
      };
    });
    resetRemoteModels();
  };

  const fetchModels = async () => {
    if (!modelForm) return;
    const baseUrl = modelForm.baseUrl.trim();
    if (!baseUrl) { ctx.toast('请先填写 Base URL'); return; }
    setModelsLoading(true);
    setModelsError('');
    setRemoteModels([]);
    setModelsEndpoint('');
    try {
      const r = await window.api.modelsFetch({
        baseUrl,
        apiKey: modelForm.apiKey.trim() || undefined,
        modelId: modelForm.id || undefined,
      });
      if (r.ok && r.models) {
        setRemoteModels(r.models);
        setModelsEndpoint(r.endpoint || '');
        if (!r.models.length) setModelsError('接口返回了空模型列表');
      } else {
        setModelsError(friendlyNetError(r.error || '获取模型列表失败', baseUrl));
      }
    } catch (e: any) {
      setModelsError(friendlyNetError(String(e && e.message ? e.message : e), baseUrl));
    } finally {
      setModelsLoading(false);
    }
  };

  const pickRemoteModel = (m: RemoteModel) => {
    setModelForm((f) => {
      if (!f) return f;
      const label = f.label.trim();
      const autoLabel = !label || PRESET_LABELS.includes(label) || label === f.model;
      return { ...f, model: m.id, label: autoLabel ? (m.name || m.id) : f.label };
    });
  };

  const filteredRemoteModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return remoteModels;
    return remoteModels.filter((m) => m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q));
  }, [remoteModels, modelQuery]);

  const saveModel = async () => {
    if (!modelForm) return;
    if (!modelForm.baseUrl.trim() || !modelForm.model.trim()) { ctx.toast('请填写 Base URL 和模型名'); return; }
    setSaving(true);
    try {
      const patch: Record<string, any> = {
        modelProfile: {
          id: modelForm.id || undefined,
          label: modelForm.label.trim() || modelForm.model.trim(),
          baseUrl: modelForm.baseUrl.trim(),
          model: modelForm.model.trim(),
          apiKey: modelForm.apiKey.trim() || undefined,
        },
        temperature: Number(modelForm.temperature),
      };
      await ctx.saveAgentConfig(patch, modelForm.id ? '模型 API 设置已保存' : '已添加并启用模型');
      setModelForm(null);
      setMenu(null);
    } finally { setSaving(false); }
  };

  const deleteModel = async () => {
    if (!modelForm || !modelForm.id) return;
    setSaving(true);
    try {
      await ctx.saveAgentConfig({ deleteModelId: modelForm.id }, models.length <= 1 ? '已删除模型（当前没有模型，请添加新模型）' : '已删除模型');
      setModelForm(null);
      setConfirmDeleteId(null);
      setMenu(null);
    } finally { setSaving(false); }
  };

  const deleteModelById = async (id: string) => {
    setSaving(true);
    try {
      await ctx.saveAgentConfig({ deleteModelId: id }, models.length <= 1 ? '已删除模型（当前没有模型，请添加新模型）' : '已删除模型');
      setConfirmDeleteId(null);
      if (modelForm && modelForm.id === id) setModelForm(null);
    } finally { setSaving(false); }
  };

  const testKey = modelForm
    ? `${modelForm.baseUrl.trim()}|${modelForm.model.trim()}|${modelForm.apiKey.trim().length}|${modelForm.id || ''}`
    : '';
  const testConnection = async () => {
    if (!modelForm) return;
    if (!modelForm.baseUrl.trim() || !modelForm.model.trim()) { ctx.toast('请先填写 Base URL 和模型名称'); return; }
    setTesting(true);
    const key = testKey;
    try {
      const r = await window.api.modelsTest({
        baseUrl: modelForm.baseUrl.trim(),
        model: modelForm.model.trim(),
        apiKey: modelForm.apiKey.trim() || undefined,
        modelId: modelForm.id || undefined,
      });
      setTestState({ key, ...r, ...(r.error ? { error: friendlyNetError(r.error, modelForm.baseUrl.trim()) } : {}) });
    } catch (e) {
      setTestState({ key, ok: false, error: friendlyNetError(e instanceof Error ? e.message : String(e), modelForm.baseUrl.trim()) });
    } finally { setTesting(false); }
  };

  const choosePermission = async (p: typeof PERMS[number]) => {
    closeMenus();
    await ctx.saveAgentConfig({ permission: p.key }, `权限已切换：${p.label}`);
  };

  const editingExisting = modelForm && modelForm.id ? models.find((m) => m.id === modelForm.id) : null;

  return (
    <div className={centered ? 'relative w-full composer-shell' : 'relative shrink-0 px-6 pt-2 pb-4 bg-white composer-shell'}>
      {!centered && <div className="pointer-events-none absolute -top-5 inset-x-0 h-5 bg-gradient-to-t from-white to-transparent" />}
      <div className={centered ? 'relative w-full max-w-[780px] mx-auto' : 'mx-auto max-w-[820px] relative'}>
        {menu && <div className="fixed inset-0 z-40" onClick={closeMenus} />}

        {/* 输入框 */}
        <div className={`relative rounded-[22px] border border-black/[0.09] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04),0_10px_28px_rgba(0,0,0,0.055)] focus-within:border-black/[0.14] focus-within:shadow-[0_1px_2px_rgba(0,0,0,0.05),0_12px_32px_rgba(0,0,0,0.075)] transition-all px-4 pb-2.5 ${centered ? 'pt-2.5' : 'pt-3.5'}`}>
          {/* 输入框左上：工程选择 + Git 识别（仅新建任务时可选择工程） */}
          {centered && (
          <div className="relative z-[60] flex items-center justify-between gap-2 mb-1.5">
            <div className="relative min-w-0">
              <button
                type="button"
                onClick={() => setMenu(menu === 'project' ? null : 'project')}
                className={`inline-flex items-center gap-1.5 h-8 pl-2 pr-2.5 rounded-[10px] border text-[11.5px] font-medium transition-colors max-w-[340px] ${
                  menu === 'project' ? 'border-black/[0.12] bg-black/[0.055] text-ink' : 'border-black/[0.07] bg-black/[0.025] text-ink/85 hover:bg-black/[0.05] hover:text-ink'
                }`}
                title={project ? project.dir : '选择工程'}
              >
                <IconFolder size={13} className="shrink-0 text-subink" />
                <span className="truncate">{project ? project.name : '选择工程'}</span>
                {project && project.mcu && <span className="hidden sm:inline text-[9.5px] text-subink/60 truncate max-w-[84px]">{project.mcu}</span>}
                <IconChevronDown size={11} className="shrink-0 opacity-60" />
              </button>
              {menu === 'project' && (
                <div className={`absolute left-0 ${menuPos} z-[70] w-[320px] rounded-[14px] bg-white border border-black/[0.08] shadow-float p-1.5 event-enter`}>
                  <div className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-[0.08em] text-subink/60">当前工程</div>
                  {project ? (
                    <div className="rounded-[10px] px-2.5 py-2 bg-accent/[0.05]">
                      <div className="flex items-center gap-2">
                        <IconFolder size={13} className="text-accent shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium truncate">{project.name}</div>
                          <div className="text-[9.5px] text-subink truncate font-mono">{project.dir}</div>
                        </div>
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                        {!gitInfo ? (
                          <span className="chip !text-[9px] bg-black/[0.05] text-subink">检测 Git…</span>
                        ) : gitInfo.repo ? (
                          <span className="chip !text-[9px] bg-[#34c759]/10 text-[#1d8f3f]"><IconGit size={9} />Git 仓库{gitInfo.branch ? ` · ${gitInfo.branch}` : ''}</span>
                        ) : (
                          <span className="chip !text-[9px] bg-black/[0.05] text-subink">非 Git 仓库</span>
                        )}
                        {project.mcu && <span className="chip !text-[9px] bg-black/[0.05] text-subink">{project.mcu}</span>}
                        <button onClick={() => { closeMenus(); ctx.setView('project'); }}
                          className="ml-auto inline-flex items-center gap-1 text-[10px] font-medium text-accent hover:underline"><IconGear size={10} />编辑工程</button>
                      </div>
                    </div>
                  ) : (
                    <div className="px-2.5 py-2 text-[11px] text-subink">尚未选择工程。可从下方导入或克隆一个工程。</div>
                  )}
                  {ctx.recent.filter((r) => !project || r.dir !== project.dir).length > 0 && (
                    <>
                      <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold tracking-[0.08em] text-subink/60">最近工程</div>
                      <div className="max-h-[190px] overflow-y-auto scroll-area">
                        {ctx.recent.filter((r) => !project || r.dir !== project.dir).slice(0, 6).map((r) => (
                          <button key={r.dir} onClick={() => { closeMenus(); void ctx.openRecent(r.dir); }}
                            className="w-full flex items-center gap-2 rounded-[10px] px-2.5 py-1.5 hover:bg-black/[0.04] text-left">
                            <IconFolder size={13} className="text-subink/70 shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="text-[11.5px] font-medium truncate">{r.name}</div>
                              <div className="text-[9.5px] text-subink truncate font-mono">{r.dir}</div>
                            </div>
                            <span className="text-[9.5px] text-subink shrink-0">{r.mcu || r.kindLabel}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <div className="mt-1 pt-1 border-t border-black/[0.05]">
                    <button onClick={() => { closeMenus(); void ctx.openProject(); }}
                      className="w-full flex items-center gap-2.5 rounded-[10px] hover:bg-black/[0.045] px-2.5 py-1.5 text-left">
                      <IconFolder size={13} className="text-ink/70" /><span className="text-[11.5px]">导入其他工程…</span>
                    </button>
                    <button onClick={() => { closeMenus(); ctx.openCloneDialog(); }}
                      className="w-full flex items-center gap-2.5 rounded-[10px] hover:bg-black/[0.045] px-2.5 py-1.5 text-left">
                      <IconGit size={13} className="text-ink/70" /><span className="text-[11.5px]">克隆 Git / GitHub 仓库…</span>
                    </button>
                    {project && (
                      <>
                        <button onClick={() => { closeMenus(); void ctx.redetectProject(); }}
                          className="w-full flex items-center gap-2.5 rounded-[10px] hover:bg-black/[0.045] px-2.5 py-1.5 text-left">
                          <IconRefresh size={13} className="text-ink/70" /><span className="text-[11.5px]">重新识别当前工程</span>
                        </button>
                        <button onClick={() => { closeMenus(); ctx.setView('project'); }}
                          className="w-full flex items-center gap-2.5 rounded-[10px] hover:bg-black/[0.045] px-2.5 py-1.5 text-left">
                          <IconGear size={13} className="text-ink/70" /><span className="text-[11.5px]">打开工程页 / 编辑工程</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {project && ctx.gitUi?.repo && (
                <div className={`relative inline-flex items-center gap-0.5 h-8 rounded-[10px] border px-0.5 text-[11px] text-ink/80 transition-colors ${
                  menu === 'branch' ? 'border-black/[0.12] bg-black/[0.055]' : 'border-black/[0.07] bg-black/[0.025]'
                }`}>
                  <button
                    type="button"
                    onClick={() => setMenu(menu === 'branch' ? null : 'branch')}
                    className="inline-flex items-center gap-1 px-1.5 h-7 rounded-[8px] hover:bg-black/[0.05] transition-colors"
                    title={`当前分支 ${ctx.gitUi.branch || ''}（点击切换）`}
                  >
                    <IconGit size={11} className="text-subink/70" />
                    <span className="max-w-[110px] truncate font-medium">{ctx.gitUi.branch || 'HEAD'}</span>
                    <IconChevronDown size={10} className="opacity-55" />
                  </button>
                  <button
                    type="button"
                    onClick={() => ctx.openNewBranchDialog?.()}
                    className="w-6 h-7 rounded-[8px] hover:bg-black/[0.05] flex items-center justify-center text-subink hover:text-ink transition-colors"
                    title="新建分支"
                  ><IconPlus size={12} /></button>
                  <label
                    className="inline-flex items-center gap-1 px-1.5 h-7 rounded-[8px] hover:bg-black/[0.05] cursor-pointer text-subink hover:text-ink transition-colors"
                    title={ctx.gitUi.isWorktree ? '当前在独立 worktree 中；取消勾选回到主工作区' : '勾选后为当前分支创建/打开独立 git worktree'}
                  >
                    <input type="checkbox" checked={!!ctx.gitUi.isWorktree} onChange={(e) => { void ctx.toggleWorktree?.(e.target.checked); }} className="accent-accent w-3 h-3" />
                    <span>worktree</span>
                  </label>
                  {ctx.gitUi.isWorktree && <span className="text-[9px] px-1.5 py-[1px] rounded-full bg-accent/10 text-accent font-medium">独立工作区</span>}
                  {menu === 'branch' && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={closeMenus} />
                      <div className={`absolute right-0 ${menuPos} z-[70] w-[240px] max-h-[300px] overflow-y-auto scroll-area rounded-[12px] bg-white border border-black/[0.08] shadow-float p-1.5 text-[11px] text-ink`}>
                        <div className="px-2 py-1 text-[9.5px] text-subink/55">本地分支（点击切换）</div>
                        {(ctx.gitUi.branches || []).map((b: any) => (
                          <button
                            key={b.name}
                            type="button"
                            onClick={() => { closeMenus(); void ctx.switchGitBranch?.(b.name); }}
                            className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-[8px] text-left transition-colors ${b.current ? 'bg-accent/[0.07] text-accent' : 'hover:bg-black/[0.04]'}`}
                          >
                            <IconGit size={10} className="shrink-0 opacity-60" />
                            <span className="truncate flex-1">{b.name}</span>
                            {b.current && <IconCheck size={10} className="shrink-0" />}
                          </button>
                        ))}
                        {(ctx.gitUi.worktrees || []).length > 1 && (
                          <>
                            <div className="px-2 pt-2 pb-1 mt-1 text-[9.5px] text-subink/55 border-t border-black/[0.05]">Worktrees</div>
                            {(ctx.gitUi.worktrees || []).map((w: any) => (
                              <div key={w.path} className="px-2 py-1 text-[10px] text-subink flex items-center gap-1.5">
                                <span className="font-medium text-ink/75 shrink-0">{w.branch || '(detached)'}</span>
                                {w.main && <span className="text-[9px] px-1 rounded bg-black/[0.05]">主</span>}
                                <span className="truncate font-mono opacity-70" title={w.path}>{w.path}</span>
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
              {project && gitInfo && !gitInfo.repo && (
                <span className="inline-flex items-center h-8 px-2.5 rounded-[10px] border border-black/[0.07] bg-black/[0.025] text-[9.5px] text-subink/60 shrink-0">非 Git 仓库</span>
              )}
            </div>
          </div>
          )}

          {/* / 命令与 @ 文件 引用面板 */}
          {suggest && (
            <div className={`absolute left-0 ${centered ? 'top-full mt-2' : 'bottom-[calc(100%+10px)]'} w-[460px] max-w-[calc(100vw-48px)] z-50 rounded-[16px] bg-white border border-black/[0.08] shadow-float p-1.5 event-enter`}>
              <div className="px-2.5 pt-1 pb-1.5 flex items-center justify-between">
                <span className="text-[10px] font-semibold tracking-[0.08em] text-subink/60 uppercase">
                  {suggest.kind === 'slash' ? '命令' : '引用工程文件'}
                </span>
                <span className="text-[9.5px] text-subink/55">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
              </div>
              <div className="max-h-[248px] overflow-y-auto scroll-area">
                {suggest.kind === 'slash' ? slashItems.map((c, i) => (
                  <button key={c.key} type="button" onMouseDown={(e) => { e.preventDefault(); pickSlash(c); }} onMouseEnter={() => setSuggest((s) => (s ? { ...s, index: i } : s))}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] text-left transition-colors ${i === activeIndex ? 'bg-accent/[0.07]' : 'hover:bg-black/[0.04]'}`}>
                    <span className="w-6 h-6 rounded-[7px] bg-accent/10 text-accent flex items-center justify-center text-[11px] font-semibold mono-num shrink-0">/</span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="text-[12px] font-medium">{c.title}</span>
                        <span className="text-[10px] text-subink/60 font-mono">/{c.key}</span>
                      </span>
                      <span className="block text-[10px] text-subink truncate mt-0.5">{c.desc}</span>
                    </span>
                  </button>
                )) : (mentionItems.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[11px] text-subink/65">没有匹配「{suggest.query}」的工程文件</div>
                ) : mentionItems.map((f, i) => (
                  <button key={f} type="button" onMouseDown={(e) => { e.preventDefault(); pickMention(f); }} onMouseEnter={() => setSuggest((s) => (s ? { ...s, index: i } : s))}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-[10px] text-left transition-colors ${i === activeIndex ? 'bg-accent/[0.07]' : 'hover:bg-black/[0.04]'}`}>
                    <span className="w-6 h-6 rounded-[7px] bg-black/[0.045] text-subink flex items-center justify-center shrink-0"><IconBook size={12} /></span>
                    <span className="min-w-0 flex-1 text-[11.5px] font-mono truncate">{f}</span>
                  </button>
                )))}
              </div>
            </div>
          )}

          <textarea
            ref={taRef}
            rows={1}
            className={`w-full resize-none bg-transparent px-0.5 text-[13.5px] leading-relaxed outline-none placeholder:text-subink/45 max-h-[220px] overflow-y-auto scroll-area ${centered ? 'min-h-[78px]' : 'min-h-[62px]'}`}
            placeholder="发消息或创建任务… 输入 / 调出命令，@ 引用工程文件"
            value={text}
            onChange={(e) => {
              const val = e.target.value;
              updateText(val);
              detectSuggest(val, e.target.selectionStart || val.length);
            }}
            onKeyDown={(e) => {
              // 中文输入法组合期间不触发发送/菜单选择
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (suggest) {
                const items = suggestItems;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (items.length) setSuggest((s) => (s ? { ...s, index: (activeIndex + 1) % items.length } : s));
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (items.length) setSuggest((s) => (s ? { ...s, index: (activeIndex - 1 + items.length) % items.length } : s));
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  if (items.length) {
                    if (suggest.kind === 'slash') pickSlash(items[activeIndex] as typeof slashCommands[number]);
                    else pickMention(items[activeIndex] as string);
                  }
                  return;
                }
                if (e.key === 'Escape') { e.preventDefault(); setSuggest(null); return; }
              }
              if (e.key === 'Escape') { if (menu) { e.preventDefault(); closeMenus(); } return; }
              if (e.key === 'ArrowUp' && !text && e.currentTarget.selectionStart === 0 && !running) {
                const last = recallLastUser();
                if (last) {
                  e.preventDefault();
                  updateText(last);
                  requestAnimationFrame(() => { const el = taRef.current; if (el) el.setSelectionRange(last.length, last.length); });
                }
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!running) send();
              }
            }}
          />

          <div className="flex items-center justify-between gap-2 mt-1">
            {/* 左：更多 + 权限设置（在输入框内） */}
            <div className="flex items-center gap-0.5 min-w-0">
            <div className="relative z-50">
              <button
                type="button"
                onClick={() => setMenu(menu === 'plus' ? null : 'plus')}
                title="更多操作"
                className={`h-8 px-2.5 rounded-full flex items-center gap-1.5 text-[11.5px] font-medium transition-colors ${menu === 'plus' ? 'bg-black/[0.08] text-ink' : 'text-subink hover:bg-black/[0.05] hover:text-ink'}`}
              >
                <IconPlus size={14} />
                <span className="hidden sm:inline">更多</span>
              </button>
              {menu === 'plus' && (
                <div className={`absolute left-0 ${menuPos} w-[260px] rounded-[14px] bg-white border border-black/[0.08] shadow-float p-1.5 event-enter`}>
                  <button onClick={() => { closeMenus(); void ctx.openProject(); }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left">
                    <IconFolder size={14} className="text-subink" /><span className="text-[12px]">导入工程…</span>
                  </button>
                  <button onClick={() => { closeMenus(); window.dispatchEvent(new CustomEvent('ea:open-palette')); }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left">
                    <span className="w-[14px] text-center text-subink text-[12px]">⌘</span>
                    <span className="text-[12px] flex-1">命令面板</span>
                    <span className="kbd">Ctrl K</span>
                  </button>
                  <button onClick={() => { closeMenus(); window.dispatchEvent(new CustomEvent('ea:open-shortcuts')); }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left">
                    <span className="w-[14px] text-center text-subink text-[12px]">?</span>
                    <span className="text-[12px] flex-1">键盘快捷键</span>
                    <span className="kbd">?</span>
                  </button>
                  <div className="divider-soft my-1" />
                  <button disabled={!project} onClick={() => { closeMenus(); void ctx.redetectProject(); }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left disabled:opacity-40 disabled:pointer-events-none">
                    <IconRefresh size={14} className="text-subink" /><span className="text-[12px]">重新识别当前工程</span>
                  </button>
                  <button disabled={!project} onClick={() => { closeMenus(); void ctx.initProtocol(false); }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left disabled:opacity-40 disabled:pointer-events-none">
                    <IconBook size={14} className="text-subink" /><span className="text-[12px]">生成通用协议模板到工程</span>
                  </button>
                  <button onClick={() => { closeMenus(); ctx.setView('skills'); }}
                    className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] hover:bg-black/[0.045] text-left">
                    <IconExternal size={14} className="text-subink" /><span className="text-[12px]">查看可用技能</span>
                  </button>
                </div>
              )}
            </div>

            {/* 权限等级（DSH 风格，移到输入框左下） */}
            <div className="relative z-50">
              <button
                type="button"
                onClick={() => setMenu(menu === 'permission' ? null : 'permission')}
                className={`inline-flex items-center gap-1.5 h-8 px-2 rounded-lg text-[11.5px] font-medium transition-colors ${
                  curPerm.danger
                    ? 'text-[#d92c22] hover:bg-[#ff3b30]/[0.08]'
                    : 'text-subink hover:bg-black/[0.05] hover:text-ink'
                }`}
                title="权限等级"
              >
                <IconShield size={12} className="shrink-0" />
                <span className="max-w-[110px] truncate">{curPerm.label}</span>
                <IconChevronDown size={11} className="shrink-0 opacity-65" />
              </button>
              {menu === 'permission' && (
                <div className={`absolute left-0 ${menuPos} w-[300px] rounded-[14px] bg-white border border-black/[0.08] shadow-float p-1.5 event-enter`}>
                  <div className="px-2.5 pt-1.5 pb-1 text-[10px] font-semibold tracking-[0.08em] text-subink/60">权限等级</div>
                  {PERMS.map((p) => {
                    const active = p.key === curPerm.key;
                    return (
                      <button key={p.key} onClick={() => void choosePermission(p)}
                        className={`w-full flex items-start gap-2 rounded-[10px] px-2.5 py-2 text-left hover:bg-black/[0.04] ${active ? 'bg-black/[0.035]' : ''}`}>
                        <IconShield size={14} className={`mt-[2px] shrink-0 ${p.danger ? 'text-[#ff3b30]' : active ? 'text-accent' : 'text-subink/70'}`} />
                        <span className="min-w-0 flex-1">
                          <span className={`block text-[12px] font-medium ${p.danger ? 'text-[#ff3b30]' : 'text-ink'}`}>{p.label}</span>
                          <span className="block text-[10px] text-subink leading-snug mt-0.5">{p.desc}</span>
                        </span>
                        {active && <IconCheck size={12} className="text-accent mt-[3px] shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            </div>

            {/* 右：模型选择 + 发送 */}
            <div className="flex items-center gap-1.5">
              <div className="relative z-50">
                <button
                  type="button"
                  onClick={() => { setModelForm(null); setConfirmDeleteId(null); setMenu(menu === 'model' ? null : 'model'); }}
                  className={`inline-flex items-center gap-1.5 h-8 px-2 rounded-lg text-[11.5px] font-medium transition-colors ${menu === 'model' ? 'bg-black/[0.07] text-ink' : 'text-ink/85 hover:bg-black/[0.05]'}`}
                  title="选择模型 / 模型 API 设置"
                >
                  <span className={`w-4 h-4 rounded-[5px] flex items-center justify-center text-white shrink-0 ${agentCfg && agentCfg.ready ? 'bg-[#1d1d1f]' : 'bg-[#b0b0b5]'}`}>
                    <IconChip size={10} />
                  </span>
                  <span className="max-w-[160px] truncate">{activeModel ? activeModel.label : '选择模型'}</span>
                  <IconChevronDown size={12} className="text-subink" />
                </button>

                {menu === 'model' && (
                  modelForm ? (
                    <div className={`absolute right-0 ${menuPos} w-[340px] rounded-[16px] bg-white border border-black/[0.08] shadow-float p-3 event-enter`}>
                      <div className="flex items-center justify-between mb-2">
                        <div className="text-[12px] font-semibold">{modelForm.id ? '模型 API 设置' : '添加模型'}</div>
                        {models.length > 0 && (
                          <button onClick={() => setModelForm(null)} className="btn-ghost !px-1.5 !py-0.5 !text-[10px]">返回列表</button>
                        )}
                      </div>
                      <div className="max-h-[92px] overflow-y-auto scroll-area mb-2 pr-0.5">
                        <div className="flex flex-wrap gap-1">
                          {MODEL_PRESETS.map((p) => (
                            <button key={p.key}
                              onClick={() => applyPreset(p)}
                              title={`${p.label} · ${p.baseUrl}`}
                              className={`px-2 py-1 rounded-md text-[10.5px] font-medium transition-colors ${modelForm.baseUrl === p.baseUrl ? 'bg-accent/10 text-accent' : 'bg-black/[0.045] text-subink hover:bg-black/[0.08] hover:text-ink'}`}>
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <label className="field-label">显示名称</label>
                      <input className="field mb-2" value={modelForm.label} onChange={(e) => setModelForm({ ...modelForm, label: e.target.value })} placeholder="例如 DeepSeek / 本地 Qwen" />
                      <label className="field-label">Base URL</label>
                      <input className="field mb-2 font-mono !text-[11px]" value={modelForm.baseUrl} onChange={(e) => { setModelForm({ ...modelForm, baseUrl: e.target.value }); if (remoteModels.length || modelsError) resetRemoteModels(); }} placeholder="https://opencode.ai/zen/go/v1" />
                      <div className="mb-2">
                        <div className="flex items-center justify-between mb-1">
                          <label className="field-label !mb-0">模型名称</label>
                          <button type="button" disabled={modelsLoading} onClick={() => void fetchModels()}
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-accent hover:underline disabled:opacity-50 disabled:no-underline">
                            {modelsLoading ? '获取中…' : '获取模型列表'}
                          </button>
                        </div>
                        <input className="field font-mono !text-[11px]" value={modelForm.model} onChange={(e) => setModelForm({ ...modelForm, model: e.target.value })} placeholder="deepseek-chat" />
                        {modelsError && (
                          <div className="mt-1 text-[10px] text-bad leading-relaxed break-all">{modelsError}</div>
                        )}
                        {remoteModels.length > 0 && (
                          <div className="mt-1.5 rounded-[10px] border border-black/[0.07] bg-black/[0.02] overflow-hidden">
                            <div className="px-2 py-1.5 flex items-center gap-1.5 border-b border-black/[0.05]">
                              <span className="text-[10px] text-subink/70 truncate flex-1" title={modelsEndpoint}>
                                共 {remoteModels.length} 个模型{modelsEndpoint ? ` · ${modelsEndpoint.replace(/^https?:\/\//, '')}` : ''}
                              </span>
                              {remoteModels.length > 8 && (
                                <input
                                  className="w-[92px] bg-white border border-black/[0.08] rounded-md px-1.5 py-0.5 text-[10px] outline-none focus:border-accent/40"
                                  value={modelQuery}
                                  onChange={(e) => setModelQuery(e.target.value)}
                                  placeholder="筛选…"
                                />
                              )}
                            </div>
                            <div className="max-h-[188px] overflow-y-auto scroll-area p-1">
                              {filteredRemoteModels.length === 0 ? (
                                <div className="px-2 py-3 text-center text-[10.5px] text-subink/65">没有匹配「{modelQuery}」的模型</div>
                              ) : filteredRemoteModels.map((m) => {
                                const selected = modelForm.model === m.id;
                                return (
                                  <button key={m.id} type="button" onClick={() => pickRemoteModel(m)}
                                    className={`w-full text-left px-2 py-1.5 rounded-[8px] transition-colors ${selected ? 'bg-accent/[0.08]' : 'hover:bg-black/[0.045]'}`}>
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-[11.5px] font-medium truncate">{m.name || m.id}</span>
                                      {selected && <IconCheck size={10} className="text-accent shrink-0" />}
                                      <span className="ml-auto text-[9px] text-subink/55 font-mono shrink-0">{m.id}</span>
                                    </div>
                                    <div className="flex items-center gap-1.5 mt-0.5 text-[9.5px] text-subink/65">
                                      {m.context ? <span>{formatContext(m.context)} 上下文</span> : null}
                                      {m.tools === false ? <span className="text-[#b25000]">不支持工具调用</span> : null}
                                      {m.reasoning ? <span>推理</span> : null}
                                      {m.priceIn !== undefined && m.priceOut !== undefined ? <span>{`$${m.priceIn}/${m.priceOut} per 1M`}</span> : null}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                      <label className="field-label">
                        API Key
                        {editingExisting && editingExisting.apiKeySet && (
                          <span className="text-[#1d8f3f]">（已保存 {editingExisting.apiKeyHint}，留空不修改）</span>
                        )}
                      </label>
                      <input className="field mb-2 font-mono !text-[11px]" type="password" value={modelForm.apiKey}
                        onChange={(e) => setModelForm({ ...modelForm, apiKey: e.target.value })}
                        placeholder={editingExisting && editingExisting.apiKeySet ? '••••••••（留空不修改）' : 'sk-...（本地接口可不填）'} autoComplete="off" />
                      <div className="mb-2.5">
                        <label className="field-label">温度（0~2）</label>
                        <input className="field" value={modelForm.temperature} onChange={(e) => setModelForm({ ...modelForm, temperature: e.target.value })} />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button className="btn-primary flex-1" disabled={saving} onClick={() => void saveModel()}>
                          {saving ? '保存中…' : (modelForm.id ? '保存并启用' : '添加并启用')}
                        </button>
                        {modelForm.id && (
                          <button className="btn-danger" disabled={saving} onClick={() => void deleteModel()}>删除</button>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center gap-2 min-w-0">
                        <button
                          className="btn-soft !py-1 !px-2.5 !text-[10.5px] shrink-0"
                          disabled={testing || saving || !modelForm.baseUrl.trim() || !modelForm.model.trim()}
                          onClick={() => void testConnection()}
                          title="向该接口发送一条最小请求，验证 Base URL / 模型名 / API Key 是否可用"
                        >{testing ? '测试中…' : '测试连接'}</button>
                        {testState && testState.key === testKey && (
                          <span
                            className={`text-[10px] truncate ${testState.ok ? 'text-[#1d8f3f]' : 'text-bad'}`}
                            title={testState.ok ? `连接成功 · ${testState.ms}ms${testState.reply ? ' · 回复：' + testState.reply : ''}` : testState.error}
                          >
                            {testState.ok ? `连接成功 · ${testState.ms}ms${testState.reply ? ` · ${testState.reply}` : ''}` : `失败：${testState.error}`}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 text-[9.5px] text-subink/65 leading-relaxed">
                        API Key 只保存在本机主进程配置文件，不会回传到界面或日志。
                      </div>
                      {/opencode\.ai/i.test(modelForm.baseUrl) && (
                        <div className="mt-1 text-[9.5px] text-subink/65 leading-relaxed">
                          OpenCode Go 使用 OpenAI 兼容接口；点「获取模型列表」可拉取官方模型目录（免 Key 可浏览），对话需填写 <span className="font-mono">opencode.ai</span> 订阅后获取的 API Key。
                        </div>
                      )}
                      {/127\.0\.0\.1:342[56]/.test(modelForm.baseUrl) && (
                        <div className="mt-1 text-[9.5px] text-subink/65 leading-relaxed">
                          <b>Magpie 本地网关</b>：先启动本机 Magpie（<span className="font-mono">127.0.0.1:3425</span>）并登录添加 WorkBuddy / Qoder / Trae / 豆包等来源，再点「获取模型列表」选择 <span className="font-mono">provider/model</span>；API Key 固定填 <span className="font-mono">magpie</span>。这样调用扣的是对应来源账号的免费积分，本工具不保存这些平台的账号密码。
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className={`absolute right-0 ${menuPos} w-[300px] rounded-[16px] bg-white border border-black/[0.08] shadow-float p-1.5 event-enter`}>
                      <div className="px-2.5 pt-1.5 pb-1 flex items-center justify-between">
                        <span className="text-[10px] font-semibold tracking-[0.08em] text-subink/60">选择模型（{models.length}）</span>
                        <span className="text-[9.5px] text-subink/45">点模型切换 · 齿轮编辑 · 垃圾桶删除</span>
                      </div>
                      {/* 快捷设置：思考强度特效拖拽条 + 上下文长度 */}
                      <div className="mx-1 mb-1.5 rounded-[12px] border border-black/[0.06] bg-[#fafafa] px-3 pt-2.5 pb-2.5">
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-[10px] font-semibold text-subink/70">思考强度</span>
                          <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold transition-colors" style={{ color: EFFORT_LEVELS[effortIdx].color }}>
                            <span className="effort-dot" style={{ background: EFFORT_LEVELS[effortIdx].color, boxShadow: `0 0 8px ${EFFORT_LEVELS[effortIdx].color}` }} />
                            {EFFORT_LEVELS[effortIdx].label} · {EFFORT_LEVELS[effortIdx].desc}
                          </span>
                        </div>
                        <div
                          className={`effort-wrap lvl-${EFFORT_LEVELS[effortIdx].key} ${effortDrag !== null ? 'dragging' : ''}`}
                          style={{ '--effort-pct': `${(effortIdx / 3) * 100}%`, '--effort-color': EFFORT_LEVELS[effortIdx].color } as React.CSSProperties}
                        >
                          <div className="effort-glow" aria-hidden />
                          <div className="effort-track">
                            <div className="effort-fill" />
                            <div className="effort-flow" aria-hidden />
                            <div className="effort-shimmer" />
                          </div>
                          <div className="effort-sparks" aria-hidden><i>✦</i><i>✧</i><i>✦</i></div>
                          <input
                            type="range" min={0} max={3} step={1} value={effortIdx} disabled={!activeModel}
                            onChange={(e) => setEffortDrag(Number(e.target.value))}
                            onMouseUp={(e) => commitEffort(Number((e.target as HTMLInputElement).value))}
                            onTouchEnd={(e) => commitEffort(Number((e.target as HTMLInputElement).value))}
                            onKeyUp={(e) => commitEffort(Number((e.target as HTMLInputElement).value))}
                            className="effort-range" aria-label="思考强度"
                          />
                        </div>
                        <div className="flex justify-between mt-1 px-[1px]">
                          {EFFORT_LEVELS.map((l, i) => (
                            <button key={l.key} type="button" disabled={!activeModel}
                              onClick={() => { setEffortDrag(i); commitEffort(i); }}
                              className={`text-[9px] transition-all ${i === effortIdx ? 'font-semibold scale-105' : 'text-subink/50 hover:text-ink'}`}
                              style={i === effortIdx ? { color: l.color } : undefined}
                            >{l.label}</button>
                          ))}
                        </div>
                        <div className="mt-2.5 pt-2 border-t border-black/[0.055]">
                          <div className="flex items-center justify-between mb-1.5">
                            <span className="text-[10px] font-semibold text-subink/70">上下文长度</span>
                            <span className="text-[9.5px] text-subink/55">{currentCtxLen > 0 ? formatContext(currentCtxLen) : '自动估算'}</span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {CONTEXT_OPTIONS.map((o) => (
                              <button key={o.value} type="button" disabled={!activeModel}
                                onClick={() => { if (activeModel) void ctx.saveAgentConfig({ modelPatch: { id: activeModel.id, contextLength: o.value } }); }}
                                className={`px-1.5 h-[22px] rounded-md text-[9.5px] font-medium transition-colors ${currentCtxLen === o.value ? 'bg-accent text-white shadow-[0_2px_6px_rgba(0,113,227,0.28)]' : 'bg-white border border-black/[0.06] text-subink hover:text-ink hover:border-black/[0.12]'}`}
                              >{o.label}</button>
                            ))}
                            {currentCtxLen > 0 && !CONTEXT_OPTIONS.some((o) => o.value === currentCtxLen) && (
                              <span className="px-1.5 h-[22px] rounded-md text-[9.5px] font-medium bg-accent/10 text-accent inline-flex items-center">{formatContext(currentCtxLen)}</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="max-h-[240px] overflow-y-auto scroll-area">
                        {models.map((m) => (
                          <div key={m.id} className={`group flex items-center gap-1 rounded-[10px] px-2 py-1.5 hover:bg-black/[0.04] ${m.active ? 'bg-accent/[0.05]' : ''}`}>
                            <button className="flex items-center gap-2 min-w-0 flex-1 text-left py-0.5" onClick={() => void chooseModel(m.id, m.label)} title="点击切换到此模型">
                              <span className={`w-6 h-6 rounded-[7px] flex items-center justify-center shrink-0 ${m.active ? 'bg-accent/10 text-accent' : 'bg-black/[0.05] text-subink'}`}>
                                <IconChip size={13} />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5">
                                  <span className="text-[12px] font-medium truncate">{m.label}</span>
                                  {m.active && <IconCheck size={11} className="text-accent shrink-0" />}
                                </span>
                                <span className="block text-[10px] text-subink truncate font-mono">
                                  {m.model}{m.apiKeySet ? '' : (m.baseUrl.includes('127.0.0.1') || m.baseUrl.includes('localhost') ? '' : ' · 未填 Key')}
                                </span>
                              </span>
                            </button>
                            {confirmDeleteId === m.id ? (
                              <>
                                <button
                                  disabled={saving}
                                  onClick={() => void deleteModelById(m.id)}
                                  className="px-1.5 h-6 rounded-md text-[10px] font-medium bg-[#ff3b30]/10 text-[#d93025] hover:bg-[#ff3b30]/15 shrink-0"
                                >确认删除</button>
                                <button
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-1.5 h-6 rounded-md text-[10px] text-subink hover:bg-black/[0.06] shrink-0"
                                >取消</button>
                              </>
                            ) : (
                              <>
                                <button title="编辑模型 / API 设置" onClick={() => openEditModel(m)}
                                  className="w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-ink hover:bg-black/[0.06] shrink-0">
                                  <IconGear size={12} />
                                </button>
                                <button title="删除模型" onClick={() => setConfirmDeleteId(m.id)}
                                  className="w-6 h-6 rounded-md flex items-center justify-center text-subink/55 hover:text-bad hover:bg-[#ff3b30]/[0.07] shrink-0">
                                  <IconTrash size={12} />
                                </button>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                      <div className="mt-1 pt-1 border-t border-black/[0.05]">
                        <button onClick={openAddModel}
                          className="w-full flex items-center gap-2.5 rounded-[10px] bg-black/[0.045] hover:bg-black/[0.075] px-2.5 py-2 text-left transition-colors">
                          <IconGear size={14} className="text-ink/75" />
                          <span className="text-[12px] font-medium">添加模型</span>
                          <span className="ml-auto text-[10px] text-subink/60">API 设置</span>
                        </button>
                      </div>
                    </div>
                  )
                )}
              </div>

              {running ? (
                <button
                  onClick={() => void ctx.stopAgent()}
                  className="w-9 h-9 rounded-full bg-ink text-white flex items-center justify-center hover:bg-black active:scale-95 transition-all shadow-pill"
                  title="停止生成（Esc 可在命令面板执行停止）"
                >
                  <IconStop size={12} />
                </button>
              ) : (
                <button
                  onClick={send}
                  disabled={!text.trim()}
                  className={`w-9 h-9 rounded-full flex items-center justify-center transition-all active:scale-95 ${
                    text.trim() ? 'bg-accent text-white shadow-[0_3px_10px_rgba(0,113,227,0.28)] hover:bg-[#0077ed]' : 'bg-black/[0.1] text-white/90'
                  } disabled:pointer-events-none`}
                  title="发送（Enter）"
                >
                  <IconSend size={15} />
                </button>
              )}
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
