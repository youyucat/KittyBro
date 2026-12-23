/* 选区引用 → 对话：把波形选区/代码选区的上下文送进 Composer 或直接发送。
 *  - queuePrompt：先暂存到模块槽并由 Composer 取走（切到对话页时 Composer 才挂载）；
 *  - window 事件 ea:insert-prompt 用于 Composer 已挂载时即时插入。 */
let pending: { text: string; seq: number } | null = null;

export function queuePrompt(text: string) {
  const t = String(text || '');
  if (!t.trim()) return;
  pending = { text: t, seq: (pending?.seq || 0) + 1 };
  try { window.dispatchEvent(new CustomEvent('ea:insert-prompt', { detail: { text: t } })); } catch (_e) { /* ignore */ }
}

export function takePendingPrompt(): string | null {
  if (!pending) return null;
  const t = pending.text;
  pending = null;
  return t;
}

export function clearPendingPrompt() { pending = null; }
