import React from 'react';
import type { BlockProps } from './blockProps';
import { slotStr } from './blockProps';
import { FaqAccordionRows } from '../FaqAccordion';
import { staticResponsiveSource } from '@/lib/media/staticVariants';

export function RichTextBlock({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  const align = p('alignment', 'left');
  /**
   * AN UNFILLED BLOCK DRAWS NOTHING.
   *
   * Every slot inside is already conditional, so an empty one still rendered
   * its `<section>` shell — `py-12` of blank page, with no way for a reader to
   * tell it apart from a layout fault. The homepage and the section landing
   * pages each carry this block unfilled, which is where the band of dead
   * space above the footer came from.
   *
   * `StatsBanner` and `FaqBlock` in this file already bail out this way; the
   * three blocks that did not were simply the ones nobody had left empty yet.
   */
  if (!p('title') && !p('body')) return null;
  return (
    <section className="w-full max-w-screen-xl mx-auto px-4 py-12">
      <div style={{ textAlign: align as 'left' | 'center' | 'right' }}>
        {p('title') && <h2 className="text-2xl font-bold text-[#0F1115] mb-4">{p('title')}</h2>}
        {p('body') && <div className="text-stone-700 leading-relaxed whitespace-pre-line">{p('body')}</div>}
      </div>
    </section>
  );
}

export function ImageTextBlock({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  /* SPEED-01 — operator-chosen image, so only the static ladder can apply. */
  const img = staticResponsiveSource(p('imageUrl'));
  const imgPos = p('imagePosition', 'left');
  /* Nothing authored, nothing drawn — see `RichTextBlock`. */
  if (!p('title') && !p('body') && !p('imageUrl') && !(p('ctaText') && p('ctaUrl'))) return null;
  return (
    <section className="w-full max-w-screen-xl mx-auto px-4 py-12">
      <div className={`flex flex-col md:flex-row gap-8 items-center ${imgPos === 'right' ? 'md:flex-row-reverse' : ''}`}>
        {p('imageUrl') && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <div className="w-full md:w-1/2 aspect-[16/9] rounded-lg overflow-hidden">
            {/*
              SPEED-01 — the wrapper already reserves a 16/9 box, so there is no
              shift to fix here; what was missing was deferral. This block sits
              well below the fold on every page that uses it, and an eager
              request competed with the hero for the first connections.
            */}
            <img
              src={p('imageUrl')}
              srcSet={img.srcSet}
              sizes={img.srcSet ? '(min-width: 768px) 50vw, 100vw' : undefined}
              alt={p('imageAlt', '')}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
          </div>
        )}
        <div className="flex-1">
          {p('title') && <h2 className="text-2xl font-bold text-[#0F1115] mb-3">{p('title')}</h2>}
          {p('body') && <p className="text-stone-700 leading-relaxed">{p('body')}</p>}
          {p('ctaText') && p('ctaUrl') && (
            <a href={p('ctaUrl')} className="inline-block mt-4 px-5 py-2 bg-[#0F1115] text-[#D4A757] rounded font-semibold text-sm">{p('ctaText')}</a>
          )}
        </div>
      </div>
    </section>
  );
}

export function StatsBanner({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  const stats = [1, 2, 3, 4].map((n) => ({ label: p(`stat${n}Label`), value: p(`stat${n}Value`) })).filter((s) => s.label && s.value);
  if (stats.length === 0) return null;
  return (
    <section className="w-full bg-[#0F1115] py-10">
      <div className="max-w-screen-xl mx-auto px-4">
        {p('title') && <h2 className="text-lg font-bold text-[#D4A757] text-center mb-6">{p('title')}</h2>}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-6 text-center">
          {stats.map((s) => (
            <div key={s.label}>
              <div className="text-3xl font-bold text-white">{s.value}</div>
              <div className="text-sm text-stone-400 mt-1">{s.label}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function CtaBanner({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  const bg = p('bgColor', 'dark');
  const bgClass = bg === 'gold' ? 'bg-[#D4A757]' : bg === 'light' ? 'bg-stone-100' : 'bg-[#0F1115]';
  const textClass = bg === 'light' ? 'text-[#0F1115]' : 'text-white';
  /*
    Nothing authored, nothing drawn — see `RichTextBlock`. This block was the
    loud one: `bgClass` paints the shell, so an empty banner landed as a solid
    dark bar across the page just above the footer.
  */
  if (!p('kicker') && !p('title') && !p('description') && !(p('ctaText') && p('ctaUrl'))) return null;
  return (
    <section className={`w-full ${bgClass} py-12`}>
      <div className="max-w-screen-xl mx-auto px-4 text-center">
        {p('kicker') && <div className={`text-xs uppercase tracking-wider mb-2 ${bg === 'light' ? 'text-stone-500' : 'text-[#D4A757]'}`}>{p('kicker')}</div>}
        {p('title') && <h2 className={`text-2xl font-bold mb-3 ${textClass}`}>{p('title')}</h2>}
        {p('description') && <p className={`mb-6 max-w-2xl mx-auto ${bg === 'light' ? 'text-stone-600' : 'text-stone-300'}`}>{p('description')}</p>}
        {p('ctaText') && p('ctaUrl') && (
          <a href={p('ctaUrl')} className={`inline-block px-6 py-2.5 rounded font-semibold text-sm ${bg === 'gold' ? 'bg-[#0F1115] text-[#D4A757]' : 'bg-[#D4A757] text-[#0F1115]'}`}>{p('ctaText')}</a>
        )}
      </div>
    </section>
  );
}

/**
 * The Visual Builder's FAQ region.
 *
 * It draws through `FaqAccordionRows`, the same accordion the article body and
 * the entity pages use, so a question set looks and behaves the same wherever
 * an editor places one. It previously had its own rotating-triangle `details`,
 * which is how the site came to have three accordions that agreed on nothing.
 *
 * The slot id names the accordion group, because the builder allows up to
 * three FAQ regions on one page and each has to keep its own open row.
 */
export function FaqBlock({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  const faqs = [1, 2, 3, 4, 5]
    .map((n) => ({ n, q: p(`q${n}`), a: p(`a${n}`) }))
    .filter((f) => f.q && f.a);
  if (faqs.length === 0) return null;
  return (
    <section className="w-full max-w-screen-xl mx-auto px-4 py-12">
      {p('title') && <h2 className="text-2xl font-bold text-[#0F1115] mb-6 text-center">{p('title')}</h2>}
      <div className="max-w-3xl mx-auto">
        <FaqAccordionRows
          group={`slot-${slot.id}`}
          /*
            Keyed by the SLOT NUMBER, not the question text. Keying by the text
            meant two regions that happened to ask the same question collided
            on one React key, and an editor who typed the same question twice
            lost the second one.
          */
          rows={faqs.map((f) => ({ key: `q${f.n}`, question: f.q, answer: f.a }))}
        />
      </div>
    </section>
  );
}

/**
 * RETIRED AND UNREACHABLE — owner decision D-11 (Stage 05).
 *
 * `newsletter-signup` was removed from `blockRegistry`, so `PageRenderer` skips
 * any legacy slot and this component is never mounted. It is retained, not
 * deleted, so the block can be revived cheaply once a subscription backend and
 * consent workflow are approved.
 *
 * DO NOT re-register this in `components/blocks/registry.tsx` until both exist.
 * As written it presents a `readOnly` input and a button with no handler: it
 * captures nothing, but it promises a subscription the site cannot deliver.
 */
export function NewsletterSignup({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  return (
    <section className="w-full bg-stone-50 py-12">
      <div className="max-w-screen-xl mx-auto px-4 text-center">
        {p('title') && <h2 className="text-2xl font-bold text-[#0F1115] mb-3">{p('title')}</h2>}
        {p('description') && <p className="text-stone-600 mb-6 max-w-xl mx-auto">{p('description')}</p>}
        <div className="flex justify-center gap-2 max-w-md mx-auto">
          <input type="email" placeholder={p('placeholderText', 'Enter your email')} className="flex-1 px-4 py-2.5 border border-stone-300 rounded text-sm" readOnly />
          <button className="px-5 py-2.5 bg-[#0F1115] text-[#D4A757] rounded font-semibold text-sm">{p('ctaText', 'Subscribe')}</button>
        </div>
      </div>
    </section>
  );
}
