import React, { useMemo, useState } from 'react';
import type { UserQuestionAnswer, UserQuestionRequest } from '../lib/types';
import { IconQuestion, IconCheck } from './Icons';

export default function QuestionCard({ request, onSubmit, onSkip }: {
  request: UserQuestionRequest;
  onSubmit: (answers: UserQuestionAnswer[]) => void;
  onSkip: () => void;
}) {
  const qs = request.questions || [];
  const [sel, setSel] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});

  const answeredCount = useMemo(
    () => qs.filter((_, i) => ((sel[i] && sel[i].length) || (custom[i] || '').trim())).length,
    [qs, sel, custom],
  );

  const toggle = (qi: number, label: string) => {
    const q = qs[qi];
    setSel((prev) => {
      const cur = prev[qi] || [];
      if (q.multiSelect) {
        return { ...prev, [qi]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] };
      }
      return { ...prev, [qi]: cur.includes(label) ? [] : [label] };
    });
  };

  const submit = () => {
    onSubmit(qs.map((_, i) => ({
      selected: sel[i] || [],
      custom: (custom[i] || '').trim() || undefined,
    })));
  };

  return (
    <div className="shrink-0 px-6">
      <div className="mx-auto max-w-[820px] mb-2 rounded-[16px] border border-accent/25 bg-gradient-to-br from-[#f5f9ff] to-[#edf4ff] px-4 py-3 event-enter shadow-[0_6px_24px_rgba(0,113,227,0.10)]">
        <div className="flex items-start gap-3">
          <span className="w-8 h-8 rounded-[10px] bg-accent/10 text-accent flex items-center justify-center shrink-0 mt-[1px]">
            <IconQuestion size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-[12.5px] font-semibold text-ink">AI 需要你的选择</span>
              <span className="chip bg-accent/10 text-accent">需求确认</span>
              {qs.length > 1 && (
                <span className="ml-auto text-[10px] text-subink/60 mono-num">已回答 {answeredCount}/{qs.length}</span>
              )}
            </div>

            <div className="space-y-3 max-h-[46vh] overflow-y-auto scroll-area pr-0.5">
              {qs.map((q, qi) => {
                const cur = sel[qi] || [];
                return (
                  <div key={qi} className="rounded-[12px] bg-white/70 border border-accent/15 px-3 py-2.5">
                    <div className="flex items-center gap-1.5 mb-1">
                      {q.header && <span className="text-[9.5px] px-1.5 py-[1px] rounded bg-accent/10 text-accent font-medium shrink-0">{q.header}</span>}
                      <span className="text-[12px] font-medium text-ink leading-relaxed">{q.question}</span>
                      {q.multiSelect && <span className="text-[9.5px] text-subink/55 shrink-0">可多选</span>}
                    </div>
                    <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {(q.options || []).map((o) => {
                        const on = cur.includes(o.label);
                        return (
                          <button
                            key={o.label}
                            type="button"
                            onClick={() => toggle(qi, o.label)}
                            className={`text-left rounded-[10px] border px-2.5 py-2 transition-colors ${on ? 'border-accent/45 bg-accent/[0.08] shadow-[0_0_0_2px_rgba(0,113,227,0.06)]' : 'border-black/[0.08] bg-white hover:bg-black/[0.025] hover:border-black/[0.15]'}`}
                          >
                            <div className="flex items-center gap-1.5">
                              <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${on ? 'border-accent bg-accent text-white' : 'border-black/20 bg-white'}`}>
                                {on && <IconCheck size={8} />}
                              </span>
                              <span className={`text-[11.5px] font-medium leading-snug ${on ? 'text-accent' : 'text-ink'}`}>{o.label}</span>
                            </div>
                            {o.description && <div className="mt-1 pl-5 text-[10.5px] leading-relaxed text-subink/75">{o.description}</div>}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      className="field mt-2 !py-1.5 !text-[11px]"
                      value={custom[qi] || ''}
                      onChange={(e) => setCustom((prev) => ({ ...prev, [qi]: e.target.value }))}
                      placeholder="其他 / 补充说明（可选）"
                    />
                  </div>
                );
              })}
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[10px] text-subink/60">选择会直接作为工具结果回传给 AI；不选也可以让它按默认方案继续。</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button className="btn-ghost !py-1.5 !px-3 !text-[11px]" onClick={onSkip} title="不回答，让 AI 按最合理的默认方案继续">跳过，让 AI 自行决定</button>
                <button
                  className="inline-flex items-center gap-1 rounded-lg bg-accent text-white px-3 py-1.5 text-[11.5px] font-medium hover:bg-[#0077ed] transition-colors shadow-[0_2px_8px_rgba(0,113,227,0.25)] disabled:opacity-40 disabled:pointer-events-none"
                  disabled={answeredCount === 0}
                  onClick={submit}
                >
                  <IconCheck size={11} />提交回答
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
