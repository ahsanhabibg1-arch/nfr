'use client';

import React, { useId, useState, useTransition } from 'react';
import { InfoPageBodyEditor } from './editor/InfoPageBodyEditor';
import { saveInfoPageDraftAction } from '../../app/admin/info-page-actions';
import { createFaqAction } from '../../app/admin/landing-seo-actions';
import { DraftInfoPageFaqFields, type DraftInfoPageFaq } from './InfoPageFaqEditor';

const inp = 'w-full p-2 bg-stone-50 border border-stone-200 rounded-xs text-sm';
const lbl = 'block text-[10px] font-mono uppercase text-stone-500 mb-1';
const btn = 'px-3 py-1.5 text-xs font-semibold rounded-xs disabled:opacity-50';

export interface InfoPageCreateFormProps {
  /** Called with the new page's slug once the draft has been written. */
  onCreated: (slug: string) => void;
  onCancel: () => void;
  /** Slugs that already exist, so a clash is caught before the round trip. */
  takenSlugs?: string[];
}

/**
 * Create a new Info & Legal page.
 *
 * EXTRACTED, NOT COPIED. This is the form the Info & Legal screen has always
 * had; it now lives in one place because the navigation editor needs it too —
 * an editor adding a menu item for a page that does not exist yet should not
 * have to leave, create it, come back and start the link again. Two copies of
 * a form that writes the same record would drift, and the one that drifted
 * would be the one nobody was looking at.
 *
 * It creates a DRAFT, which is what `saveInfoPageDraft` does: publishing stays
 * on the Info & Legal screen with the rest of the review workflow. So a link
 * can be prepared before the page is live, which is the normal order of work.
 */
export const InfoPageCreateForm: React.FC<InfoPageCreateFormProps> = ({ onCreated, onCancel, takenSlugs = [] }) => {
  const fid = useId();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    slug: '', title: '', body: '', seoTitle: '', metaDescription: '', allowSearchIndexing: true,
  });
  const [faqs, setFaqs] = useState<DraftInfoPageFaq[]>([]);

  const slugTaken = form.slug !== '' && takenSlugs.includes(form.slug);
  const faqsValid = faqs.every((faq) => faq.question.trim().length >= 3 && faq.answer.trim().length >= 3);
  const canSave = Boolean(form.slug && form.title && form.body) && !slugTaken && faqsValid;

  const create = () => {
    setError(null);
    startTransition(async () => {
      const r = await saveInfoPageDraftAction({
        slug: form.slug,
        title: form.title,
        body: form.body,
        seoTitle: form.seoTitle || null,
        metaDescription: form.metaDescription || null,
        heroMediaId: null,
        noindex: !form.allowSearchIndexing,
      });
      if (!r.ok) {
        setError(r.error || 'Could not create the page.');
        return;
      }
      for (const faq of faqs) {
        const faqResult = await createFaqAction('INFO_PAGE', r.id, faq);
        if (!faqResult.ok) {
          // The page already exists at this point. Close the form so retrying
          // cannot create a confusing slug conflict; its editor can finish any
          // FAQ that failed to save.
          onCreated(form.slug);
          return;
        }
      }
      onCreated(form.slug);
    });
  };

  return (
    <div className="space-y-4">
      {error && <p className="p-2 bg-rose-50 border border-rose-200 text-rose-800 rounded-xs text-[11px]">{error}</p>}

      <div>
        <label htmlFor={`${fid}-slug`} className={lbl}>Slug (URL path)</label>
        <input
          id={`${fid}-slug`}
          value={form.slug}
          // Typed straight into the URL, so it is constrained at the keystroke
          // rather than rejected on save.
          onChange={(e) => setForm({ ...form, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })}
          placeholder="e.g. faq"
          className={inp}
        />
        <p className="mt-1 text-[10px] text-stone-500">
          The page will be served at <span className="font-mono">/{form.slug || 'slug'}/</span>
        </p>
        {slugTaken && (
          <p className="mt-1 text-[11px] text-amber-700">
            A page already uses <span className="font-mono">/{form.slug}/</span> — pick it from the list instead of creating it again.
          </p>
        )}
      </div>

      <div>
        <label htmlFor={`${fid}-title`} className={lbl}>Title</label>
        <input id={`${fid}-title`} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={inp} />
      </div>

      <div>
        <span className={lbl}>Body</span>
        <InfoPageBodyEditor
          documentKey={`create-${fid}`}
          value={form.body}
          onChange={(html) => setForm((f) => ({ ...f, body: html }))}
        />
      </div>

      <div>
        <label htmlFor={`${fid}-seotitle`} className={lbl}>SEO Title (optional override)</label>
        <input id={`${fid}-seotitle`} value={form.seoTitle} onChange={(e) => setForm({ ...form, seoTitle: e.target.value })} className={inp} />
      </div>

      <div>
        <label htmlFor={`${fid}-desc`} className={lbl}>Meta Description</label>
        <textarea id={`${fid}-desc`} rows={2} value={form.metaDescription} onChange={(e) => setForm({ ...form, metaDescription: e.target.value })} className={inp} />
      </div>

      <DraftInfoPageFaqFields faqs={faqs} onChange={setFaqs} />

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 mr-auto text-xs text-stone-700">
          <input type="checkbox" checked={form.allowSearchIndexing} onChange={(e) => setForm({ ...form, allowSearchIndexing: e.target.checked })} />
          Allow Search Engine Indexing
        </label>
        <button onClick={create} disabled={isPending || !canSave} className={`${btn} bg-[#0F1115] text-[#D4A757]`}>
          {isPending ? 'Creating…' : 'Create Draft'}
        </button>
        <button onClick={onCancel} className={`${btn} border border-stone-300 text-stone-700`}>Cancel</button>
      </div>

      <p className="text-[10px] text-stone-500">
        Created as a DRAFT. The page is not public until it is published from Info &amp; Legal Pages.
        Checked: eligible published pages may be indexed. Unchecked: published pages use <code>noindex, follow</code>.
      </p>
    </div>
  );
};

export default InfoPageCreateForm;
