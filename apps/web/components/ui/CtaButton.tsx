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
  clock: 'M12 7v5l3 2M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z',
  pin: 'M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  info: 'M12 16v-5M12 8h.01M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};

/**
 * Exported since MON-02: the Editorial Hero's information items may carry an
 * icon from the SAME closed catalogue. Exporting the one glyph renderer is what
 * keeps that true — a second copy beside the hero would be a second place for
 * the "nothing an editor types becomes markup" rule to be got wrong.
 */
export const CtaIconGlyph: React.FC<{ icon: CtaIcon }> = ({ icon }) => (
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
  /* MON-06 — the approved secondary action: transparent, gold rule, gold text. */
  'outline-gold': 'bg-transparent text-[#D5AA60] border border-[#D5AA60] hover:bg-[#D5AA60] hover:text-[#0F1115]',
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

/**
 * MON-04 — the closed motion vocabulary, as class names.
 *
 * The keyframes live in `app/globals.css` beside the rest of the theme layer,
 * so this adds no animation library and no JavaScript. Every entry is wrapped
 * in a `prefers-reduced-motion` guard there: a looping promotional animation
 * is precisely the kind a reader may need to switch off, and `lift` degrades
 * to a plain colour change rather than vanishing.
 */
const ANIMATION_CLASSES = {
  none: '',
  pulse: 'nfr-cta-pulse',
  shine: 'nfr-cta-shine',
  lift: 'nfr-cta-lift',
  glow: 'nfr-cta-glow',
} as const;

export type CtaButtonAnimation = keyof typeof ANIMATION_CLASSES;

export interface CtaButtonProps {
  cta: Cta;
  /** Stretches the button across its row. Set by the group, not per button. */
  fullWidth?: boolean;
  /**
   * MON-04 — an operator-chosen background and label colour.
   *
   * SIX HEX DIGITS OR NOTHING. These reach a `style` attribute, so the caller
   * validates them against `HEX_COLOR` and this component checks again before
   * writing them: a value that is not a bare hex colour is ignored entirely and
   * the style preset is used, rather than being passed through to CSS.
   *
   * Hover is expressed as `brightness`, not as a second colour, so an operator
   * picks one colour and still gets a hover state that works on a dark fill and
   * a light one alike.
   */
  bg?: string;
  fg?: string;
  animation?: CtaButtonAnimation;
}

/** The same gate `promoBannerSchema` applies, re-applied at the DOM boundary. */
const HEX_ONLY = /^#[0-9a-fA-F]{6}$/;
const safeHex = (v: string | undefined): string | null =>
  typeof v === 'string' && HEX_ONLY.test(v.trim()) ? v.trim() : null;

export const CtaButton: React.FC<CtaButtonProps> = ({
  cta, fullWidth = false, bg, fg, animation = 'none',
}) => {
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

  /**
   * A custom fill REPLACES the preset's colours and keeps everything else.
   *
   * The preset classes carry `bg-*`, `text-*`, a border and a `hover:bg-*`, so
   * applying both would leave the outcome to Tailwind's class order. When a
   * valid colour is given the preset is dropped and the colours are written as
   * CSS custom properties, which keeps the utility classes free of interpolated
   * text while still letting `hover:brightness-110` provide a hover state.
   */
  const customBg = safeHex(bg);
  const customFg = safeHex(fg);
  const custom = customBg !== null || customFg !== null;

  const className = [
    BASE,
    custom
      ? 'bg-[var(--nfr-cta-bg)] text-[var(--nfr-cta-fg)] border border-transparent hover:brightness-110'
      : STYLE_CLASSES[cta.style ?? 'primary'],
    SIZE_CLASSES[cta.size ?? 'md'],
    ANIMATION_CLASSES[animation] ?? '',
    fullWidth ? 'w-full' : '',
  ].filter(Boolean).join(' ');

  const styleVars = custom
    ? ({
      '--nfr-cta-bg': customBg ?? '#D4A757',
      '--nfr-cta-fg': customFg ?? '#0F1115',
    } as React.CSSProperties)
    : undefined;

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
    ...(styleVars ? { style: styleVars } : {}),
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
