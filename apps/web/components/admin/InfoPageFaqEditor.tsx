'use client';

import React, { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  createFaqAction,
  deleteFaqAction,
  reorderFaqsAction,
  setFaqEnabledAction,
} from '../../app/admin/landing-seo-actions';

const input = 'w-full p-2 bg-stone-50 border border-stone-200 rounded-xs text-sm';
const button = 'px-3 py-1.5 text-xs font-semibold rounded-xs disabled:opacity-50';

export interface InfoPageFaqRow {
  id: string;
  question: string;
  answer: string;
  enabled: boolean;
}

export interface DraftInfoPageFaq {
  question: string;
  answer: string;
}

/** FAQ fields used before an InfoPage exists and therefore has an entity id. */
export function DraftInfoPageFaqFields({
  faqs,
  onChange,
}: {
  faqs: DraftInfoPageFaq[];
  onChange: (faqs: DraftInfoPageFaq[]) => void;
}) {
  const update = (index: number, patch: Partial<DraftInfoPageFaq>) => {
    onChange(faqs.map((faq, i) => (i === index ? { ...faq, ...patch } : faq)));
  };

  return (
    <fieldset className="space-y-3 border-t border-stone-200 pt-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <legend className="text-sm font-bold text-stone-900">FAQs</legend>
          <p className="text-[10px] text-stone-500">Shown below the page content and included in FAQ structured data.</p>
        </div>
        <button
          type="button"
          onClick={() => onChange([...faqs, { question: '', answer: '' }])}
          className={`${button} border border-stone-300 text-stone-700`}
        >
          + Add FAQ
        </button>
      </div>

      {faqs.length === 0 && <p className="text-xs text-stone-400">No FAQs added.</p>}
      {faqs.map((faq, index) => (
        <div key={index} className="p-3 border border-stone-200 rounded-xs space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono uppercase text-stone-500">FAQ {index + 1}</span>
            <button type="button" onClick={() => onChange(faqs.filter((_, i) => i !== index))} className="text-[11px] text-rose-600 hover:underline">
              Remove
            </button>
          </div>
          <input
            aria-label={`FAQ ${index + 1} question`}
            className={input}
            placeholder="Question"
            value={faq.question}
            onChange={(event) => update(index, { question: event.target.value })}
          />
          <textarea
            aria-label={`FAQ ${index + 1} answer`}
            rows={3}
            className={input}
            placeholder="Answer (plain text)"
            value={faq.answer}
            onChange={(event) => update(index, { answer: event.target.value })}
          />
        </div>
      ))}
    </fieldset>
  );
}

/** CRUD controls for FAQs belonging to an existing InfoPage. */
export function InfoPageFaqEditor({ entityId, faqs }: { entityId: string; faqs: InfoPageFaqRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState<string | null>(null);

  const done = (result: { ok: boolean; error?: string }, reset = false) => {
    if (!result.ok) {
      setError(result.error || 'Could not update the FAQs.');
      return;
    }
    setError(null);
    if (reset) {
      setQuestion('');
      setAnswer('');
    }
    router.refresh();
  };

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= faqs.length) return;
    const ids = faqs.map((faq) => faq.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    startTransition(async () => done(await reorderFaqsAction('INFO_PAGE', entityId, ids)));
  };

  return (
    <section className="space-y-3 border-t border-stone-200 pt-4" aria-labelledby="info-page-faq-heading">
      <div>
        <h4 id="info-page-faq-heading" className="text-sm font-bold text-stone-900">FAQs ({faqs.length})</h4>
        <p className="text-[10px] text-stone-500">Enabled FAQs appear below the public page content and in its FAQ structured data.</p>
      </div>
      {error && <p role="alert" className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-xs text-[11px]">{error}</p>}
      {faqs.length === 0 && <p className="text-xs text-stone-400">No FAQs yet.</p>}
      <ul className="divide-y divide-stone-200">
        {faqs.map((faq, index) => (
          <li key={faq.id} className="py-2.5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-stone-900">
                {faq.question} {!faq.enabled && <span className="text-[10px] font-mono text-amber-700">(disabled)</span>}
              </p>
              <p className="text-xs text-stone-600 whitespace-pre-line">{faq.answer}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono">
              <button type="button" onClick={() => move(index, -1)} disabled={pending || index === 0} className="text-stone-500 disabled:opacity-30" aria-label={`Move ${faq.question} up`}>↑</button>
              <button type="button" onClick={() => move(index, 1)} disabled={pending || index === faqs.length - 1} className="text-stone-500 disabled:opacity-30" aria-label={`Move ${faq.question} down`}>↓</button>
              <button type="button" onClick={() => startTransition(async () => done(await setFaqEnabledAction(faq.id, !faq.enabled)))} disabled={pending} className="text-stone-500 underline">
                {faq.enabled ? 'disable' : 'enable'}
              </button>
              <button type="button" onClick={() => startTransition(async () => done(await deleteFaqAction(faq.id)))} disabled={pending} className="text-rose-600 underline">delete</button>
            </div>
          </li>
        ))}
      </ul>
      <div className="space-y-2 pt-3 border-t border-stone-200">
        <input className={input} placeholder="New question" value={question} onChange={(event) => setQuestion(event.target.value)} />
        <textarea rows={3} className={input} placeholder="Answer (plain text)" value={answer} onChange={(event) => setAnswer(event.target.value)} />
        <button
          type="button"
          onClick={() => startTransition(async () => done(await createFaqAction('INFO_PAGE', entityId, { question, answer }), true))}
          disabled={pending || question.trim().length < 3 || answer.trim().length < 3}
          className={`${button} bg-[#0F1115] text-[#D4A757]`}
        >
          {pending ? 'Saving…' : 'Add FAQ'}
        </button>
      </div>
    </section>
  );
}

