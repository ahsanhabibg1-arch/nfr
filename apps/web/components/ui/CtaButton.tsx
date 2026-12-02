import React from 'react';
import Link from 'next/link';
import {
  type Cta,
  type CtaAlignment,
  type CtaIcon,
  isExternalHref,
  isSafeCtaHref,
} from '../../lib/content/ctaSchema';
import { relString } from '../../lib/monetization/rel';

/**
 * GB-02.03 — the ONE call-to-action button.
 *
 * A SERVER COMPONENT, with no `'use client'` and no event handlers: a CTA is a
 * link, and a link needs no JavaScript. That is what keeps these buttons
 * crawlable, middle-clickable and keyboard-operable for free, and it is the
 * same correction SPEED-02 (BUG-01) made to the article cards when they were
 * `<article role="link" onClick>`.
 *
 * INTERNAL vs EXTERNAL is decided from the href, not from a flag an editor
 * could set wrongly:
 *   - internal (`/path`, `#fragment`) renders `next/link`, so navigation stays
 *     client-side and prefetched like every other internal link on the site;
 *   - external (`https:`, `mailto:`) renders a plain `<a>`, because `next/link`
 *     has nothing to prefetch and routing an off-site URL through the router is
 *     meaningless.
 *
 * THEMING is inherited, not re-specified. Every colour below is a utility that
 * `app/globals.css` already re-maps under `[data-nfr-theme='dark']` (TH-01's
 * compatibility layer), so these buttons are correct in both themes for the
 * same reason the existing CTA banner is: they do not special-case the theme.
 */

/* ── Icons ──────────────────────────────────────────────────────── */

/**
 * The closed icon catalogue, as inline SVG paths.
 *
 * Inline rather than an icon font or a sprite: one fewer network request, no
 * flash of missing glyph, and — the reason it is a closed record rather than a
 * lookup by name — nothing an editor types can reach the DOM as markup.
 */
const ICON_PATHS: Record<CtaIcon, string> = {
  play: 'M8 5v14l11-7z',
  ticket: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V7z',
  external: 'M14 3h7v7m0-7L10 14M5 5h5M5 5v14h14v-5',
  calendar: 'M7 3v4M17 3v4M3 9h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  info: 'M12 16v-5M12 8h.01M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};

const CtaIconGlyph: React.FC<{ icon: CtaIcon }> = ({ icon }) => (
  <svg
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 24 24"
    className="h-[1em] w-[1em] shrink-0"
    fill={icon === 'play' ? 'currentColor' : 'none'}
    stroke={icon === 'play' ? 'none' : 'currentColor'}
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d={ICON_PATHS[icon]} />
  </svg>
);

/* ── Styling ────────────────────────────────────────────────────── */

/**
 * Brand tokens, matching the existing CTA banner and section headings exactly
 * (`#D4A757` gold on `#0F1115` charcoal, `#8B5E3C` for secondary text). Taken
 * from the surfaces this replaces so a page's buttons do not change appearance
 * when they start rendering through here.
 */
const STYLE_CLASSES = {
  primary: 'bg-[#D4A757] text-[#0F1115] border border-transparent hover:bg-[#c49a4a]',
  secondary: 'bg-[#0F1115] text-[#D4A757] border border-transparent hover:bg-[#1a1d23]',
  outline: 'bg-transparent text-[#8B5E3C] border border-[#8B5E3C] hover:bg-[#8B5E3C] hover:text-white',
} as const;

const SIZE_CLASSES = {
  sm: 'text-xs px-3 py-1.5 gap-1.5',
  md: 'text-sm px-5 py-2.5 gap-2',
  lg: 'text-base px-6 py-3 gap-2',
} as const;

const ALIGN_CLASSES: Record<CtaAlignment, string> = {
  left: 'justify-start',
  center: 'justify-center',
  right: 'justify-end',
};

/**
 * The focus ring is NOT optional and is not left to a global stylesheet.
 *
 * `focus:outline-none` without a replacement is the classic way a button
 * becomes unusable by keyboard while looking fine to the author who removed it,
 * so the visible `focus-visible` ring is part of the base class here — the same
 * ring the article cards use.
 */
const BASE =
  'inline-flex items-center justify-center rounded-sm font-sans font-semibold tracking-wide ' +
  'transition-colors cursor-pointer no-underline ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5E3C] focus-visible:ring-offset-2';

/* ── The button ─────────────────────────────────────────────────── */

export interface CtaButtonProps {
  cta: Cta;
  /** Stretches the button across its row. Set by the group, not per button. */
  fullWidth?: boolean;
}

export const CtaButton: React.FC<CtaButtonProps> = ({ cta, fullWidth = false }) => {
  /**
   * Validated AGAIN at render time, not only at save time.
   *
   * Storage is not the only way data arrives in a database — the same reasoning
   * `articleBlockSchema` gives for re-checking `href` in the renderer. An
   * unsafe destination renders NOTHING rather than an inert anchor, because a
   * dead button in a promotional block is a clearer signal to an editor than a
   * link that silently goes nowhere.
   */
  if (!isSafeCtaHref(cta.href)) return null;

  const href = cta.href.trim();
  const external = isExternalHref(href);
  const className = [
    BASE,
    STYLE_CLASSES[cta.style ?? 'primary'],
    SIZE_CLASSES[cta.size ?? 'md'],
    fullWidth ? 'w-full' : '',
  ].filter(Boolean).join(' ');

  const content = (
    <>
      {cta.icon && <CtaIconGlyph icon={cta.icon} />}
      <span>{cta.label}</span>
    </>
  );

  /**
   * `rel` composition, and the two rules that govern it (owner decision D01):
   *
   *   1. a paid-link attribute is applied ONLY when an administrator chose one.
   *      An ordinary editorial link to a broadcaster keeps its link equity;
   *      blanket `nofollow` on every outbound link is a policy this publisher
   *      has not adopted and GB-02 does not impose.
   *   2. `noopener noreferrer` is added whenever the link opens a new tab,
   *      regardless of the paid-link choice, because `target="_blank"` without
   *      it hands the opened page a reference back to this one.
   *
   * `relString` from `lib/monetization/rel.ts` is reused for the paid cases —
   * it already encodes the Batch 08 policy and already appends the safety pair.
   */
  const paid = cta.rel && cta.rel !== 'normal'
    ? relString(
      cta.rel === 'sponsored' ? 'SPONSORED'
        : cta.rel === 'nofollow' ? 'NOFOLLOW'
          : cta.rel === 'ugc' ? 'UGC'
            : 'SPONSORED_NOFOLLOW',
    )
    : null;
  const rel = paid ?? (cta.newTab ? 'noopener noreferrer' : undefined);

  const shared = {
    className,
    ...(cta.ariaLabel ? { 'aria-label': cta.ariaLabel } : {}),
    ...(cta.newTab ? { target: '_blank' as const } : {}),
    ...(rel ? { rel } : {}),
  };

  // An external destination has nothing for the router to prefetch.
  if (external) return <a href={href} {...shared}>{content}</a>;
  return <Link href={href} {...shared}>{content}</Link>;
};

/* ── The group ──────────────────────────────────────────────────── */

export interface CtaGroupProps {
  buttons: readonly Cta[];
  align?: CtaAlignment;
  fullWidth?: boolean;
  className?: string;
}

/**
 * A row of buttons that WRAPS rather than overflowing.
 *
 * `flex-wrap` is the whole of the mobile story for the default case: four
 * buttons that sit in a row at 1440px stack into two and two at 390px without a
 * media query. `fullWidth` switches to a real column, because a full-width
 * button in a wrapping row would be a column of one anyway.
 */
export const CtaGroup: React.FC<CtaGroupProps> = ({ buttons, align = 'left', fullWidth = false, className = '' }) => {
  const usable = buttons.filter((b) => isSafeCtaHref(b.href));
  if (usable.length === 0) return null;

  return (
    <div
      data-cta-group=""
      className={[
        'flex gap-3',
        fullWidth ? 'flex-col' : `flex-wrap items-center ${ALIGN_CLASSES[align]}`,
        className,
      ].filter(Boolean).join(' ')}
    >
      {usable.map((cta, i) => (
        <CtaButton key={`${cta.href}-${i}`} cta={cta} fullWidth={fullWidth} />
      ))}
    </div>
  );
};
