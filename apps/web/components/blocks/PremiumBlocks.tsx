import React from 'react';
import type { BlockProps } from './blockProps';
import { slotStr, slotAppearance, slotCardGap } from './blockProps';
import { FaqAccordionRows } from '../FaqAccordion';
import { staticResponsiveSource } from '@/lib/media/staticVariants';
import { sectionShell, cardGapClass } from '@/lib/cms/sectionAppearance';
import { numProp } from '@/lib/cms/slotProps';

/**
 * FIX-02 — the five Builder presentation blocks, now with the appearance and
 * layout controls their renderers always supported but never exposed.
 *
 * ONE STRUCTURAL CHANGE, AND IT IS WHAT MAKES A BACKGROUND POSSIBLE. Three of
 * these blocks were a single element doing two jobs:
 *
 *     <section className="w-full max-w-screen-xl mx-auto px-4 py-12">
 *
 * The max-width lives on the same element as `w-full`, so a background colour
 * applied there would have painted a 1280px stripe down the middle of the page
 * with bare page background either side — not a band. The element is now split
 * into the usual pair: the `<section>` carries the full-width surface and the
 * vertical rhythm, an inner `<div>` carries the measure and the gutters.
 *
 * With no appearance configured the result is pixel-identical: `max-w-[1280px]`
 * is the same 1280px `max-w-screen-xl` was, the gutters are the same `px-4`, and
 * `background: none` adds no colour and no bottom rule — which is exactly what
 * these blocks rendered before.
 */

/** The in-flow content blocks default to no surface of their own. */
const CONTENT_DEFAULTS = { background: 'none', padding: 'py-12' } as const;

export function RichTextBlock({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  const align = p('alignment', 'left');
  const shell = sectionShell(slotAppearance(slot), CONTENT_DEFAULTS);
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
    <section className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4`}>
        <div style={{ textAlign: align as 'left' | 'center' | 'right' }}>
          {p('title') && <h2 className="text-2xl font-bold text-[#0F1115] mb-4">{p('title')}</h2>}
          {p('body') && <div className="text-stone-700 leading-relaxed whitespace-pre-line">{p('body')}</div>}
        </div>
      </div>
    </section>
  );
}

/** FIX-02 — how much of the row the image takes. `half` is the existing split. */
const MEDIA_WIDTHS: Record<string, string> = {
  third: 'md:w-1/3',
  half: 'md:w-1/2',
  'two-thirds': 'md:w-2/3',
};

/** FIX-02 — the image box's aspect ratio. `16/9` is the existing one. */
const MEDIA_RATIOS: Record<string, string> = {
  '16/9': 'aspect-[16/9]',
  '4/3': 'aspect-[4/3]',
  '1/1': 'aspect-square',
};

export function ImageTextBlock({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  /* SPEED-01 — operator-chosen image, so only the static ladder can apply. */
  const img = staticResponsiveSource(p('imageUrl'));
  const imgPos = p('imagePosition', 'left');
  const shell = sectionShell(slotAppearance(slot), CONTENT_DEFAULTS);
  const mediaWidth = MEDIA_WIDTHS[p('mediaWidth', 'half')] ?? MEDIA_WIDTHS.half;
  const ratio = MEDIA_RATIOS[p('imageRatio', '16/9')] ?? MEDIA_RATIOS['16/9'];
  const alignItems = p('verticalAlign', 'center') === 'top' ? 'items-start' : 'items-center';
  /*
    `sizes` must describe the box the image actually occupies, or the browser
    downloads the wrong rung of the ladder SPEED-01 generated. It therefore
    follows `mediaWidth` rather than staying pinned at 50vw.
  */
  const sizes = p('mediaWidth', 'half') === 'third'
    ? '(min-width: 768px) 33vw, 100vw'
    : p('mediaWidth', 'half') === 'two-thirds'
      ? '(min-width: 768px) 67vw, 100vw'
      : '(min-width: 768px) 50vw, 100vw';
  /* Nothing authored, nothing drawn — see `RichTextBlock`. */
  if (!p('title') && !p('body') && !p('imageUrl') && !(p('ctaText') && p('ctaUrl'))) return null;
  return (
    <section className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4`}>
        <div className={`flex flex-col md:flex-row gap-8 ${alignItems} ${imgPos === 'right' ? 'md:flex-row-reverse' : ''}`}>
          {p('imageUrl') && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <div className={`w-full ${mediaWidth} ${ratio} rounded-lg overflow-hidden`}>
              {/*
                SPEED-01 — the wrapper already reserves the aspect box, so there
                is no shift to fix here; what was missing was deferral. This
                block sits well below the fold on every page that uses it, and
                an eager request competed with the hero for the first
                connections.
              */}
              <img
                src={p('imageUrl')}
                srcSet={img.srcSet}
                sizes={img.srcSet ? sizes : undefined}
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
      </div>
    </section>
  );
}

export function StatsBanner({ slot }: BlockProps) {
  const p = (k: string, f = '') => slotStr(slot, k, f);
  const stats = [1, 2, 3, 4].map((n) => ({ label: p(`stat${n}Label`), value: p(`stat${n}Value`) })).filter((s) => s.label && s.value);
  if (stats.length === 0) return null;
  /*
    FIX-02 — charcoal stays this banner's surface, written by the banner itself
    rather than taken from the shared `ink` entry.

    The difference matters: `ink` carries `border-b border-white/10`, which the
    homepage bands all have and this banner never did. Taking the shared surface
    unconditionally would therefore have drawn a new hairline under every
    existing stats banner. So the block keeps its own class while unconfigured,
    and hands over to the shared palette only once an editor chooses a
    background — at which point the matching bottom rule is wanted.
  */
  const appearance = slotAppearance(slot);
  const shell = sectionShell(appearance, { background: 'none', padding: 'py-10' });
  const ownBg = appearance.background ? '' : 'bg-[#0F1115]';
  const requested = numProp(slot.props, 'columns', 4, 2, 4);
  const grid = requested === 2 ? 'md:grid-cols-2' : requested === 3 ? 'md:grid-cols-3' : 'md:grid-cols-4';
  return (
    <section className={`w-full ${ownBg} ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4`}>
        {p('title') && <h2 className="text-lg font-bold text-[#D4A757] text-center mb-6">{p('title')}</h2>}
        <div className={`grid grid-cols-2 ${grid} ${cardGapClass(slotCardGap(slot))} text-center`}>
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
    FIX-02 — this block keeps its OWN `bgColor` property and gains no
    `background` one. Two background controls on one block, one of them with a
    gold option the shared palette does not have, is the kind of ambiguity that
    leaves an editor unable to say which setting is in force. Only the spacing
    and width parts of the shared appearance are read here.
  */
  const appearance = slotAppearance(slot);
  const shell = sectionShell({ spacing: appearance.spacing, width: appearance.width }, { background: 'none', padding: 'py-12' });
  const align = p('align', 'center') === 'left' ? 'text-left' : 'text-center';
  /*
    Nothing authored, nothing drawn — see `RichTextBlock`. This block was the
    loud one: `bgClass` paints the shell, so an empty banner landed as a solid
    dark bar across the page just above the footer.
  */
  if (!p('kicker') && !p('title') && !p('description') && !(p('ctaText') && p('ctaUrl'))) return null;
  return (
    <section className={`w-full ${bgClass} ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4 ${align}`}>
        {p('kicker') && <div className={`text-xs uppercase tracking-wider mb-2 ${bg === 'light' ? 'text-stone-500' : 'text-[#D4A757]'}`}>{p('kicker')}</div>}
        {p('title') && <h2 className={`text-2xl font-bold mb-3 ${textClass}`}>{p('title')}</h2>}
        {p('description') && <p className={`mb-6 max-w-2xl ${align === 'text-center' ? 'mx-auto' : ''} ${bg === 'light' ? 'text-stone-600' : 'text-stone-300'}`}>{p('description')}</p>}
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
  const shell = sectionShell(slotAppearance(slot), CONTENT_DEFAULTS);
  const titleAlign = p('titleAlign', 'center') === 'left' ? 'text-left' : 'text-center';
  /*
    FIX-02 — the rows' own measure. `max-w-3xl` is the existing one and stays
    the default; `full` lets the questions use whatever width the block's
    container was set to, which is the point of having a width control at all.
  */
  const rowsWidth = p('rowWidth', 'readable') === 'full' ? 'w-full' : 'max-w-3xl mx-auto';
  return (
    <section className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4`}>
        {p('title') && <h2 className={`text-2xl font-bold text-[#0F1115] mb-6 ${titleAlign}`}>{p('title')}</h2>}
        <div className={rowsWidth}>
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
