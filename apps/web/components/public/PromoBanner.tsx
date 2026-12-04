import React from 'react';
import { CtaButton } from '../ui/CtaButton';
import {
  type PromoBannerBlock,
  type PromoSize,
  type PromoSurface,
  type PromoAccent,
  promoCtas,
  promoSurfaceStyle,
  isHexColor,
} from '../../lib/content/promoBannerSchema';

/**
 * MON-01 — the public presentation of a promotional announcement banner.
 *
 * A PLAIN COMPONENT WITH NO `'use client'` AND NO STATE. It is rendered on the
 * server inside the public layout and, identically, inside the admin preview
 * modal — which is a client subtree, so this file must be usable from both.
 * That rules out `server-only` imports and is why the button comes from the
 * shared `CtaButton` (also handler-free) rather than from a local anchor.
 *
 * WHY NOTHING HERE IS CAMPAIGN-SPECIFIC. Every string on screen arrives in
 * `promo`; the only literals below are layout utilities. There is no event
 * year, no provider name, no discount and no fallback copy — a banner with no
 * headline is refused at the service boundary and renders nothing here, rather
 * than falling back to invented text.
 *
 * THEMING IS INHERITED, NOT RE-SPECIFIED. The four surfaces are the exact
 * utility strings `lib/cms/sectionAppearance.ts` already emits for Page Builder
 * bands, so `app/globals.css`'s `[data-nfr-theme='dark']` layer re-maps them
 * for free. A fifth, bespoke surface is precisely how a component comes to look
 * right in one theme and wrong in the other.
 *
 * NO LAYOUT SHIFT. The banner is part of the server-rendered document, above
 * the main content and below the masthead, with its height set by its own
 * content and padding. Nothing is inserted after paint, nothing animates, and
 * there is no image to load.
 */

/**
 * Size presets as MIN-height plus padding.
 *
 * §4 names 110–140px, 150–190px and 190–240px and calls them visual targets
 * rather than fixed heights. `min-h-*` honours that in the one direction that
 * matters: a long headline on a 360px screen grows the band instead of
 * clipping it, which a fixed `h-*` could not do.
 */
const SIZE_CLASSES: Record<PromoSize, string> = {
  compact: 'md:min-h-[125px] py-5 md:py-6',
  standard: 'md:min-h-[170px] py-6 md:py-8',
  large: 'md:min-h-[215px] py-8 md:py-11',
};

/** The surfaces, copied verbatim from the shared section appearance table. */
const SURFACE_CLASSES: Record<PromoSurface, { surface: string; dark: boolean }> = {
  ink: { surface: 'bg-[#0F1115] text-white', dark: true },
  navy: { surface: 'bg-[#1E293B] text-white', dark: true },
  sand: { surface: 'bg-[#F7F3EA] text-[#0F1115]', dark: false },
  white: { surface: 'bg-[#FFFFFF] text-[#0F1115]', dark: false },
};

const GOLD = '#D4A757';

export const PromoBanner: React.FC<{ promo: PromoBannerBlock; blockId?: string }> = ({ promo, blockId }) => {
  const headline = promo.headline?.trim();
  if (!headline) return null;

  const size = promo.size ?? 'standard';
  const surfaceKey = promo.surface ?? 'ink';
  const { surface, dark } = SURFACE_CLASSES[surfaceKey] ?? SURFACE_CLASSES.ink;
  const accent: PromoAccent = promo.accent ?? 'left';
  const centred = promo.align === 'center';
  const contained = (promo.width ?? 'contained') === 'contained';

  const highlights = (promo.highlights ?? []).map((h) => h.trim()).filter(Boolean);

  /**
   * MON-04 — one to three buttons, from `ctas` or the legacy `cta`.
   *
   * `promoCtas` owns that reconciliation and drops unsafe destinations, so a
   * banner carrying one good and one hostile button still shows the good one.
   */
  const ctas = promoCtas(promo);

  /**
   * MON-04 — a custom surface overrides the preset, including its text pairing.
   *
   * `ink` says which paired token set the custom colour carries, so the muted,
   * faint and rule colours below stay the ones that were measured against a
   * dark or a light fill rather than being guessed from the hex.
   */
  const customSurface = promoSurfaceStyle(promo);
  const customInkIsDark = (promo.ink ?? 'light') === 'light';
  const accentHex = isHexColor(promo.accentColor) ? promo.accentColor.trim() : GOLD;

  /**
   * Muted copy colours per surface.
   *
   * Both pairs are utilities the theme layer already knows, and both clear
   * 4.5:1 against their own surface — `text-stone-300` on `#0F1115` is 9.3:1,
   * `text-stone-600` on `#F7F3EA` is 5.9:1.
   */
  const onDark = customSurface ? customInkIsDark : dark;
  const muted = onDark ? 'text-stone-300' : 'text-stone-600';
  const faint = onDark ? 'text-stone-400' : 'text-stone-500';
  const rule = onDark ? 'border-white/15' : 'border-stone-300';
  /** A custom fill brings its own copy colour; a preset keeps the one it ships. */
  const inkClass = customSurface ? (customInkIsDark ? 'text-white' : 'text-[#0F1115]') : '';

  /** The refined accent border: one edge, no shadow, no gradient. */
  const accentClass =
    accent === 'left' ? 'border-l-4' : accent === 'top' ? 'border-t-4' : '';
  const accentStyle = accent === 'none' ? undefined : { borderColor: accentHex };

  return (
    <aside
      /*
        `aside`, with a label: a promotional announcement is complementary to
        the page's content, so it is announced as such and can be skipped. A
        `section` would have joined the document's content outline, and a bare
        `div` would have given assistive technology nothing to skip.
      */
      aria-label="Promotional announcement"
      data-promo-banner={blockId ?? ''}
      /*
        MON-04: when a custom fill is set, the preset's `bg-*`/`text-*` pair is
        dropped entirely rather than layered under an inline style, so the
        outcome does not depend on which rule happens to win.
      */
      className={`w-full ${customSurface ? inkClass : surface} border-b ${rule}`}
      style={customSurface}
    >
      <div
        className={[
          contained ? 'max-w-[1280px] mx-auto' : 'w-full',
          'px-4 sm:px-6 lg:px-8',
          accentClass,
          SIZE_CLASSES[size],
          'flex flex-col md:flex-row md:items-center gap-5 md:gap-8',
        ].filter(Boolean).join(' ')}
        style={accentStyle}
      >
        {/* Content — 65–70% of the row on desktop (§4). */}
        <div className={`md:w-[67%] min-w-0 ${centred ? 'text-center md:text-left' : ''}`}>
          {promo.eyebrow?.trim() && (
            <p className="text-[11px] font-sans font-semibold uppercase tracking-[0.18em]" style={{ color: accentHex }}>
              {promo.eyebrow.trim()}
            </p>
          )}

          {/*
            An `h2`, never an `h1`.

            The banner sits above a page that already owns its `h1` — on the
            homepage that is the lead story's headline — so a second one would
            break the document outline. This mirrors the rule
            `globalBlockBodySchema` enforces for every heading inside a reusable
            block, and it is why the gold "highlight" fragment is a `span`
            inside this heading rather than a heading of its own.
          */}
          <h2 className="mt-1.5 font-serif font-bold leading-[1.18] tracking-tight text-balance text-xl sm:text-2xl md:text-[1.75rem]">
            {headline}
            {promo.highlight?.trim() && (
              <>
                {' '}
                <span style={{ color: accentHex }}>{promo.highlight.trim()}</span>
              </>
            )}
          </h2>

          {promo.description?.trim() && (
            <p className={`mt-2 font-sans text-sm leading-relaxed ${muted} text-balance`}>
              {promo.description.trim()}
            </p>
          )}

          {highlights.length > 0 && (
            /*
              A real `ul`. Four short facts are a list, and marking them as one
              is what lets a screen reader announce "list, 4 items" instead of
              running them together. `flex-wrap` is the whole of the mobile
              story: they reflow rather than overflowing.
            */
            <ul className={`mt-3 flex flex-wrap gap-x-5 gap-y-1.5 font-sans text-xs ${muted} ${centred ? 'justify-center md:justify-start' : ''}`}>
              {highlights.map((h, i) => (
                <li key={`${h}-${i}`} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="inline-block h-1 w-1 rounded-full" style={{ backgroundColor: accentHex }} />
                  <span>{h}</span>
                </li>
              ))}
            </ul>
          )}

          {promo.note?.trim() && (
            <p className={`mt-3 font-sans text-[11px] leading-snug ${faint}`}>{promo.note.trim()}</p>
          )}
        </div>

        {/*
          Action — 30–35% of the row, vertically centred on desktop (§4).

          `md:items-center` on the row does the centring, so this column needs
          no height of its own and cannot be clipped by one. On mobile it is a
          full-width block below the copy, which is the stacking §4 asks for.
        */}
        {ctas.length > 0 && (
          <div className="md:w-[33%] md:shrink-0 flex flex-col items-stretch md:items-end gap-2">
            {/*
              MON-04 — ONE TO THREE buttons, wrapping rather than overflowing.

              `flex-wrap` is the whole of the mobile story: three buttons that
              sit in a row on a wide screen stack into a full-width column at
              360px with no media query, which is why each anchor is stretched
              below `md` and left to its natural width above it.

              The first button keeps the large size so the primary conversion
              action stays the heaviest thing in the band; the rest default to
              medium unless the operator set a size.
            */}
            <div className="w-full md:w-auto flex flex-col md:flex-row md:flex-wrap md:justify-end gap-2 [&_a]:w-full md:[&_a]:w-auto">
              {ctas.map((c, i) => (
                <CtaButton
                  key={`${c.href}-${i}`}
                  cta={{ ...c, size: c.size ?? (i === 0 ? 'lg' : 'md') }}
                  bg={c.bg}
                  fg={c.fg}
                  animation={promo.buttonAnimation ?? 'none'}
                />
              ))}
            </div>
            {promo.ctaNote?.trim() && (
              <p className={`font-sans text-[11px] leading-snug ${faint} text-center md:text-right`}>
                {promo.ctaNote.trim()}
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
