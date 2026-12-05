import React from 'react';
import { CtaButton } from '../ui/CtaButton';
import { PromoBannerMedia, PromoMediaOverlay, type PromoResponsiveSources } from './PromoBannerMedia';
import {
  type PromoBannerBlock,
  type PromoSize,
  type PromoSurface,
  type PromoAccent,
  type PromoPreset,
  type PromoCta,
  type PromoMediaResolved,
  type PromoMobileLayout,
  type PromoTextScale,
  type PromoContentWidth,
  type PromoSpacing,
  type PromoRadius,
  type PromoMediaArea,
  promoCtas,
  promoSurfaceStyle,
  promoPreset,
  promoClickTarget,
  resolvePromoMedia,
  isHexColor,
} from '../../lib/content/promoBannerSchema';

/**
 * MON-01 / MON-01-PRO — the public presentation of a promotional banner.
 *
 * A PLAIN COMPONENT WITH NO `'use client'` AND NO STATE. It is rendered on the
 * server inside the public layout and, identically, inside the admin preview
 * panel — which is a client subtree, so this file must be usable from both.
 * That rules out `server-only` imports and is why the buttons come from the
 * shared `CtaButton` (also handler-free) rather than from a local anchor, and
 * why the only client code in the banner is `PromoVideo`, imported through the
 * media layer because pausing off screen genuinely needs the browser.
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
 * ── MON-01-PRO: FOUR PRESETS, ONE RENDERER ──────────────────────────────────
 *
 * `classic` IS THE OLD BANNER, DELIBERATELY UNTOUCHED. Every banner saved
 * before this change has no `preset` key, so it reads as `classic` and renders
 * through `ClassicComposition` below — which is the pre-MON-01-PRO JSX, class
 * string for class string. That is how §13's "existing published banners must
 * not unexpectedly change appearance after deployment" is kept: not by
 * promising it, but by not changing the code that draws them.
 *
 * The other three are COMPOSITIONS of the same parts. They read the same
 * configuration, draw the same `PromoContent` and `PromoActions`, and use the
 * same media layer; what differs is the frame, the rhythm and the typographic
 * weight. A preset therefore cannot "lose" a field, and switching preset
 * overwrites nothing an operator set — `preset` is one more stored value, not a
 * template that replaces the others.
 */

/* ── Scales and surfaces ────────────────────────────────────────── */

/**
 * Size presets as MIN-height plus padding.
 *
 * §4 names 110–140px, 150–190px and 190–240px and calls them visual targets
 * rather than fixed heights. `min-h-*` honours that in the one direction that
 * matters: a long headline on a 360px screen grows the band instead of
 * clipping it, which a fixed `h-*` could not do. `xl` is MON-01-PRO's
 * extra-large background, added to the same pattern.
 */
const SIZE_MIN_HEIGHT: Record<PromoSize, string> = {
  compact: 'md:min-h-[125px]',
  standard: 'md:min-h-[170px]',
  large: 'md:min-h-[215px]',
  xl: 'md:min-h-[300px]',
};

const SIZE_PADDING: Record<PromoSize, string> = {
  compact: 'py-5 md:py-6',
  standard: 'py-6 md:py-8',
  large: 'py-8 md:py-11',
  xl: 'py-10 md:py-14',
};

/** An explicit spacing choice REPLACES the size preset's padding. */
const SPACING_PADDING: Record<PromoSpacing, string> = {
  tight: 'py-3.5 md:py-5',
  normal: '',
  roomy: 'py-10 md:py-16',
};

/** The surfaces, copied verbatim from the shared section appearance table. */
const SURFACE_CLASSES: Record<PromoSurface, { surface: string; dark: boolean }> = {
  ink: { surface: 'bg-[#0F1115] text-white', dark: true },
  navy: { surface: 'bg-[#1E293B] text-white', dark: true },
  sand: { surface: 'bg-[#F7F3EA] text-[#0F1115]', dark: false },
  white: { surface: 'bg-[#FFFFFF] text-[#0F1115]', dark: false },
};

const HEADLINE_SCALE: Record<PromoTextScale, string> = {
  sm: 'text-lg sm:text-xl md:text-[1.4rem]',
  md: 'text-xl sm:text-2xl md:text-[1.75rem]',
  lg: 'text-2xl sm:text-3xl md:text-[2.15rem]',
  xl: 'text-[1.75rem] sm:text-4xl md:text-[2.75rem]',
};

const CONTENT_MEASURE: Record<PromoContentWidth, string> = {
  narrow: 'max-w-[40ch]',
  normal: 'max-w-[58ch]',
  wide: 'max-w-[78ch]',
  full: '',
};

const RADIUS_CLASSES: Record<PromoRadius, string> = {
  none: 'rounded-none',
  sm: 'rounded-sm',
  md: 'rounded-md',
  lg: 'rounded-xl',
};

/** A side-media column's share of the desktop row. */
const AREA_CLASSES: Record<PromoMediaArea, string> = {
  third: 'md:w-1/3',
  'two-fifths': 'md:w-2/5',
  half: 'md:w-1/2',
};

const GOLD = '#D4A757';

/* ── Shared derived state ───────────────────────────────────────── */

/**
 * Everything both compositions need, worked out once.
 *
 * It exists so the classic branch and the premium branch cannot disagree about
 * what a banner says or what colour it is — the only thing a composition
 * decides is arrangement.
 */
interface BannerTone {
  /** Copy sits on a dark surface. Decides the muted/faint/rule triplet. */
  onDark: boolean;
  muted: string;
  faint: string;
  rule: string;
  accentHex: string;
  /** An operator-chosen copy colour, as an inline style, or undefined. */
  inkStyle: React.CSSProperties | undefined;
  /**
   * §5 — a legibility scrim for copy that sits ON a photograph.
   *
   * The overlay handles the bulk of the contrast, but an operator may choose a
   * DIRECTIONAL overlay, and a gradient that fades out leaves the small copy —
   * the description, the highlight list, the disclosure line — over whatever
   * the picture happens to be doing there. Browser verification at 1280px on a
   * bright neon photograph showed exactly that. A one-pixel shadow restores
   * local contrast without darkening the image or overriding any setting the
   * operator chose.
   *
   * `undefined` for every banner WITHOUT background media, which is every
   * banner that existed before MON-01-PRO — so no stored banner changes.
   */
  copyScrim: React.CSSProperties | undefined;
}

function toneOf(promo: PromoBannerBlock, media: PromoMediaResolved | null): BannerTone {
  const surfaceKey = promo.surface ?? 'ink';
  const { dark } = SURFACE_CLASSES[surfaceKey] ?? SURFACE_CLASSES.ink;
  const customSurface = promoSurfaceStyle(promo);
  const customInkIsDark = (promo.ink ?? 'light') === 'light';

  /**
   * BACKGROUND MEDIA FORCES THE LIGHT COPY PAIRING.
   *
   * §5 requires that "text readability must remain strong regardless of the
   * selected media". A photograph under the copy is, for contrast purposes, a
   * dark surface — the overlay above it is dark by default — so the muted and
   * faint tokens must be the ones measured against a dark fill, whatever the
   * surface preset underneath happens to be. Without this, a `sand` banner that
   * gains a background photograph would keep `text-stone-600` over it.
   */
  const mediaIsBackdrop = !!media && media.placement === 'background';
  const onDark = mediaIsBackdrop ? true : customSurface ? customInkIsDark : dark;

  const textColor = (promo as { textColor?: unknown }).textColor;
  return {
    onDark,
    muted: onDark ? 'text-stone-300' : 'text-stone-600',
    faint: onDark ? 'text-stone-400' : 'text-stone-500',
    rule: onDark ? 'border-white/15' : 'border-stone-300',
    accentHex: isHexColor(promo.accentColor) ? promo.accentColor.trim() : GOLD,
    inkStyle: isHexColor(textColor) ? { color: textColor.trim() } : undefined,
    copyScrim: mediaIsBackdrop ? { textShadow: '0 1px 3px rgba(15, 17, 21, 0.55)' } : undefined,
  };
}

/* ── §8: the entire-banner link ─────────────────────────────────── */

/**
 * The whole banner as ONE native link, without a single nested anchor.
 *
 * WHY AN OVERLAY ANCHOR AND NOT A WRAPPER. §8 asks for the headline, the
 * description, the image, the video surface, the background and the empty space
 * to navigate, while the secondary buttons keep their own destinations and the
 * video's pause control keeps working. Wrapping the banner in an `<a>` would put
 * the CTA anchors inside it — an anchor inside an anchor, which is invalid HTML
 * and which browsers resolve by closing the outer one wherever they feel like
 * it. So instead this is a sibling that COVERS the banner:
 *
 *   - `absolute inset-0` over a `relative` parent, so every pixel of the band
 *     is the link, including empty space;
 *   - `z-10`, with the buttons and the pause control at `z-20` as siblings, so
 *     those are hit first and nothing is nested;
 *   - a real `href`, so middle-click, long-press, "copy link address", the
 *     status bar and crawlers all behave. There is no `onClick` anywhere in
 *     this file, which is the whole of §8's "no JavaScript-only navigation" and
 *     "no duplicate navigation events";
 *   - its accessible name is the HEADLINE, because "promotional banner" tells a
 *     screen-reader user nothing about where they are about to go;
 *   - `focus-visible` ring on the parent via `peer`-free plain CSS: the ring is
 *     drawn on the anchor itself, inset so it is visible against the band.
 *
 * `next/link` is deliberately NOT used: an absolute-positioned overlay has
 * nothing to prefetch that the CTA inside it does not already prefetch, and a
 * plain `<a>` keeps this component free of router context so it still renders
 * in the admin preview.
 */
const PromoOverlayLink: React.FC<{ cta: PromoCta; headline: string }> = ({ cta, headline }) => {
  const rel = cta.rel && cta.rel !== 'normal'
    ? [cta.rel === 'sponsored-nofollow' ? 'sponsored nofollow' : cta.rel, ...(cta.newTab ? ['noopener', 'noreferrer'] : [])].join(' ')
    : cta.newTab ? 'noopener noreferrer' : undefined;
  return (
    <a
      href={cta.href.trim()}
      aria-label={`${headline} — ${cta.label}`}
      data-promo-overlay-link=""
      className="absolute inset-0 z-10 rounded-[inherit] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#D4A757]"
      {...(cta.newTab ? { target: '_blank' as const } : {})}
      {...(rel ? { rel } : {})}
    >
      <span className="sr-only">{cta.label}</span>
    </a>
  );
};

/* ── Content and actions, shared by every composition ───────────── */

interface ContentProps {
  promo: PromoBannerBlock;
  tone: BannerTone;
  headline: string;
  /** Classes for the headline element, so a preset can set its own weight. */
  headlineClass: string;
  eyebrowClass: string;
  centred: boolean;
  measure: string;
}

const PromoContent: React.FC<ContentProps> = ({
  promo, tone, headline, headlineClass, eyebrowClass, centred, measure,
}) => {
  const highlights = (promo.highlights ?? []).map((h) => h.trim()).filter(Boolean);
  return (
    <>
      {promo.eyebrow?.trim() && (
        <p className={eyebrowClass} style={{ color: tone.accentHex }}>
          {promo.eyebrow.trim()}
        </p>
      )}

      {/*
        An `h2`, never an `h1`.

        The banner sits on a page that already owns its `h1` — on the homepage
        that is the lead story's headline — so a second one would break the
        document outline. This mirrors the rule `globalBlockBodySchema` enforces
        for every heading inside a reusable block, and it is why the gold
        "highlight" fragment is a `span` inside this heading rather than a
        heading of its own.
      */}
      <h2 className={headlineClass} style={tone.inkStyle}>
        {headline}
        {promo.highlight?.trim() && (
          <>
            {' '}
            <span style={{ color: tone.accentHex }}>{promo.highlight.trim()}</span>
          </>
        )}
      </h2>

      {promo.description?.trim() && (
        <p className={`mt-2 font-sans text-sm leading-relaxed ${tone.muted} text-balance ${measure} ${centred ? 'mx-auto md:mx-0' : ''}`.trim()}>
          {promo.description.trim()}
        </p>
      )}

      {highlights.length > 0 && (
        /*
          A real `ul`. Four short facts are a list, and marking them as one is
          what lets a screen reader announce "list, 4 items" instead of running
          them together. `flex-wrap` is the whole of the mobile story: they
          reflow rather than overflowing.
        */
        <ul className={`mt-3 flex flex-wrap gap-x-5 gap-y-1.5 font-sans text-xs ${tone.muted} ${centred ? 'justify-center md:justify-start' : ''}`}>
          {highlights.map((h, i) => (
            <li key={`${h}-${i}`} className="flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-block h-1 w-1 rounded-full" style={{ backgroundColor: tone.accentHex }} />
              <span>{h}</span>
            </li>
          ))}
        </ul>
      )}

      {promo.note?.trim() && (
        <p className={`mt-3 font-sans text-[11px] leading-snug ${tone.faint}`}>{promo.note.trim()}</p>
      )}
    </>
  );
};

interface ActionsProps {
  promo: PromoBannerBlock;
  tone: BannerTone;
  ctas: PromoCta[];
  /** Per-preset default style for the first and the remaining buttons. */
  defaults: readonly [PromoCta['style'], PromoCta['style']];
  /** Column classes for the action area. */
  className: string;
  /** Row classes for the buttons themselves. */
  rowClassName: string;
  noteClassName: string;
}

const PromoActions: React.FC<ActionsProps> = ({
  promo, tone, ctas, defaults, className, rowClassName, noteClassName,
}) => {
  if (ctas.length === 0) return null;
  return (
    /*
      `relative z-20`: the buttons sit ABOVE the §8 overlay link as siblings of
      it, never inside it. That is what keeps each secondary button's own
      destination working while the band as a whole points at the primary one.
    */
    <div className={`relative z-20 ${className}`.trim()}>
      <div className={rowClassName}>
        {ctas.map((c, i) => (
          <CtaButton
            key={`${c.href}-${i}`}
            cta={{
              ...c,
              size: c.size ?? (i === 0 ? 'lg' : 'md'),
              style: c.style ?? (i === 0 ? defaults[0] : defaults[1]),
            }}
            bg={c.bg}
            fg={c.fg}
            animation={promo.buttonAnimation ?? 'none'}
          />
        ))}
      </div>
      {promo.ctaNote?.trim() && (
        <p className={`${noteClassName} ${tone.faint}`.trim()}>{promo.ctaNote.trim()}</p>
      )}
    </div>
  );
};

/* ── The component ──────────────────────────────────────────────── */

export interface PromoBannerProps {
  promo: PromoBannerBlock;
  blockId?: string;
  /**
   * MON-01-PRO (mid-article) — draw inside the article measure.
   *
   * An inline banner is a CARD in a reading column, not a band across the
   * page: it takes the column's own width, gains a border on all four sides
   * instead of only the bottom, and never bleeds full width. Everything else —
   * presets, media, buttons, the entire-banner link — is identical, because
   * §(mid-article) asks for the same banner in a different position and not for
   * a second component.
   */
  inline?: boolean;
  /** Responsive sources resolved by a server caller; absent serves the original. */
  responsive?: PromoResponsiveSources;
  /**
   * SPEED-04A — is this banner ABOVE THE FOLD?
   *
   * It used to be inferred from `inline`: a band got `eager` + `fetchPriority:
   * high`, a mid-article card did not. That inference is right for the
   * `site-promo` strip at the top of the page and wrong for every other band —
   * a `footer-top` banner sits above the footer and a `homepage-bottom` banner
   * at the end of the page, and both were being fetched eagerly at HIGH
   * priority, competing with the real LCP image for the first connections.
   *
   * Default `undefined` keeps the `!inline` inference, so every existing caller
   * renders exactly as before; a caller that knows its region is below the fold
   * passes `false`.
   */
  eager?: boolean;
}

export const PromoBanner: React.FC<PromoBannerProps> = ({ promo, blockId, inline = false, responsive, eager }) => {
  const headline = promo.headline?.trim();
  if (!headline) return null;

  const preset = promoPreset(promo);
  const media = resolvePromoMedia(promo);
  const tone = toneOf(promo, media);
  const ctas = promoCtas(promo);
  const clickTarget = promoClickTarget(promo);

  /* SPEED-04A — an explicit `eager` wins; absent keeps the `!inline` inference. */
  const shared = {
    promo, blockId, inline, responsive, headline, preset, media, tone, ctas, clickTarget,
    eager: eager ?? !inline,
  };

  /**
   * THE CLASSIC BRANCH IS THE OLD COMPONENT. Reached by every banner stored
   * before MON-01-PRO, because an absent `preset` reads as `classic`.
   */
  if (preset === 'classic') return <ClassicComposition {...shared} />;
  return <PremiumComposition {...shared} />;
};

interface CompositionProps {
  promo: PromoBannerBlock;
  blockId?: string;
  inline: boolean;
  responsive?: PromoResponsiveSources;
  /** SPEED-04A — resolved by `PromoBanner`; see its `eager` prop. */
  eager: boolean;
  headline: string;
  preset: PromoPreset;
  media: PromoMediaResolved | null;
  tone: BannerTone;
  ctas: PromoCta[];
  clickTarget: PromoCta | null;
}

/* ── Mobile composition helpers, shared by both branches ────────── */

function mobileLayoutOf(promo: PromoBannerBlock): PromoMobileLayout {
  const l = (promo as { mobile?: { layout?: unknown } }).mobile?.layout;
  return l === 'media-top' || l === 'media-background' || l === 'text-only' ? l : 'inherit';
}

/**
 * The box the media sits in — the whole of how a background photograph becomes
 * a stacked plate on a phone.
 *
 * ONE ELEMENT, REPOSITIONED BY BREAKPOINT. `media-top` is expressed as
 * `relative aspect-video` below `md` and `absolute inset-0` above it, so the
 * phone gets the plate-above-the-copy composition §10 recommends and the
 * desktop gets the cinematic background — from a single `img` or `video`, which
 * is why §10's "no unnecessary duplication of desktop/mobile media downloads"
 * holds without a second element to hide.
 */
function mediaBoxClass(
  media: PromoMediaResolved,
  mobileLayout: PromoMobileLayout,
  radius: string,
): string {
  if (media.placement === 'background') {
    if (mobileLayout === 'media-top') {
      return `relative aspect-[16/9] w-full overflow-hidden md:absolute md:inset-0 md:aspect-auto ${radius} md:rounded-none`;
    }
    if (mobileLayout === 'text-only') {
      return 'absolute inset-0 overflow-hidden hidden md:block';
    }
    return 'absolute inset-0 overflow-hidden';
  }
  // Side media: a framed plate that becomes a full-width plate on a phone.
  const order = media.placement === 'left' ? 'md:order-first' : 'md:order-last';
  const hide = mobileLayout === 'text-only' ? 'hidden md:block' : '';
  return [
    'relative w-full shrink-0 overflow-hidden aspect-[16/9]',
    AREA_CLASSES[media.area],
    radius,
    order,
    hide,
  ].filter(Boolean).join(' ');
}

/* ── Classic: the pre-MON-01-PRO banner ─────────────────────────── */

/**
 * The original composition, unchanged.
 *
 * Its class strings are the ones MON-01 and MON-04 shipped, so an existing
 * banner's rendered markup is the same markup. The only additions are the two
 * features that are OFF on every stored banner and therefore render nothing
 * when absent: the media layer and the §8 overlay link.
 */
const ClassicComposition: React.FC<CompositionProps> = ({
  promo, blockId, inline, responsive, eager, headline, media, tone, ctas, clickTarget,
}) => {
  const size = promo.size ?? 'standard';
  const surfaceKey = promo.surface ?? 'ink';
  const { surface } = SURFACE_CLASSES[surfaceKey] ?? SURFACE_CLASSES.ink;
  const accent: PromoAccent = promo.accent ?? 'left';
  const centred = promo.align === 'center';
  const contained = (promo.width ?? 'contained') === 'contained';
  const mobileLayout = mobileLayoutOf(promo);

  const customSurface = promoSurfaceStyle(promo);
  const inkClass = customSurface ? (tone.onDark ? 'text-white' : 'text-[#0F1115]') : '';

  /** The refined accent border: one edge, no shadow, no gradient. */
  const accentClass = accent === 'left' ? 'border-l-4' : accent === 'top' ? 'border-t-4' : '';
  const accentStyle = accent === 'none' ? undefined : { borderColor: tone.accentHex };

  const spacing = promo.spacing && promo.spacing !== 'normal' ? SPACING_PADDING[promo.spacing] : '';
  const padding = spacing || SIZE_PADDING[size];
  const measure = promo.contentWidth ? CONTENT_MEASURE[promo.contentWidth] : '';
  const headlineScale = HEADLINE_SCALE[promo.textScale ?? 'md'];
  const radius = inline ? RADIUS_CLASSES[promo.radius ?? 'sm'] : RADIUS_CLASSES[promo.radius ?? 'none'];

  const sideMedia = media && media.placement !== 'background';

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
      data-promo-preset="classic"
      /*
        MON-04: when a custom fill is set, the preset's `bg-*`/`text-*` pair is
        dropped entirely rather than layered under an inline style, so the
        outcome does not depend on which rule happens to win.

        MON-01-PRO: `relative` and `isolate` are what let the media sit behind
        the copy and the §8 overlay link sit above it, and they change nothing
        for a banner with neither.
      */
      className={[
        'relative isolate w-full',
        customSurface ? inkClass : surface,
        inline ? `border ${tone.rule} ${radius} overflow-hidden` : `border-b ${tone.rule}`,
      ].filter(Boolean).join(' ')}
      style={customSurface}
    >
      {media && media.placement === 'background' && (
        <div className={mediaBoxClass(media, mobileLayout, radius)}>
          <PromoBannerMedia media={media} variant="background" responsive={responsive} eager={eager} />
          <PromoMediaOverlay media={media} />
        </div>
      )}

      <div
        className={[
          contained && !inline ? 'max-w-[1280px] mx-auto' : 'w-full',
          'relative px-4 sm:px-6 lg:px-8',
          accentClass,
          SIZE_MIN_HEIGHT[size],
          padding,
          'flex flex-col md:flex-row md:items-center gap-5 md:gap-8',
        ].filter(Boolean).join(' ')}
        style={accentStyle}
      >
        {sideMedia && media && (
          <div className={mediaBoxClass(media, mobileLayout, RADIUS_CLASSES[promo.radius ?? 'sm'])}>
            <PromoBannerMedia media={media} variant="plate" responsive={responsive} eager={eager} />
            <PromoMediaOverlay media={media} />
          </div>
        )}

        {/* Content — 65–70% of the row on desktop (§4). */}
        <div
          className={`${sideMedia ? 'min-w-0 flex-1' : 'md:w-[67%] min-w-0'} ${centred ? 'text-center md:text-left' : ''}`}
          style={tone.copyScrim}
        >
          <PromoContent
            promo={promo}
            tone={tone}
            headline={headline}
            headlineClass={`mt-1.5 font-serif font-bold leading-[1.18] tracking-tight text-balance ${headlineScale} ${measure} ${centred ? 'mx-auto md:mx-0' : ''}`.trim()}
            eyebrowClass="text-[11px] font-sans font-semibold uppercase tracking-[0.18em]"
            centred={centred}
            measure={measure}
          />
        </div>

        {/*
          Action — 30–35% of the row, vertically centred on desktop (§4).

          `md:items-center` on the row does the centring, so this column needs
          no height of its own and cannot be clipped by one. On mobile it is a
          full-width block below the copy, which is the stacking §4 asks for.
        */}
        <PromoActions
          promo={promo}
          tone={tone}
          ctas={ctas}
          defaults={['primary', 'primary']}
          className={sideMedia ? 'md:w-auto md:shrink-0 flex flex-col items-stretch md:items-end gap-2' : 'md:w-[33%] md:shrink-0 flex flex-col items-stretch md:items-end gap-2'}
          /*
            MON-04 — ONE TO THREE buttons, wrapping rather than overflowing.
            `flex-wrap` is the whole of the mobile story: three buttons that sit
            in a row on a wide screen stack into a full-width column at 360px
            with no media query.
          */
          rowClassName={mobileCtaRow(promo, 'w-full md:w-auto flex flex-col md:flex-row md:flex-wrap md:justify-end gap-2 [&_a]:w-full md:[&_a]:w-auto')}
          noteClassName="font-sans text-[11px] leading-snug text-center md:text-right"
        />
      </div>

      {clickTarget && <PromoOverlayLink cta={clickTarget} headline={headline} />}
    </aside>
  );
};

/**
 * §10 — the mobile CTA arrangement, applied to whichever row a preset uses.
 *
 * The default is already a full-width column on a phone, which is the
 * recommended arrangement; `ctaMode: 'row'` is the opt-out for two short
 * labels, and `ctaFullWidth: false` is the opt-out from stretching. Both are
 * expressed as classes appended to the preset's own row, so a preset keeps its
 * desktop arrangement and only the phone changes.
 */
function mobileCtaRow(promo: PromoBannerBlock, base: string): string {
  const m = (promo as { mobile?: { ctaMode?: unknown; ctaFullWidth?: unknown } }).mobile;
  if (!m) return base;
  let out = base;
  if (m.ctaMode === 'row') out += ' max-md:flex-row max-md:flex-wrap';
  if (m.ctaFullWidth === false) out += ' max-md:[&_a]:w-auto';
  return out;
}

/* ── Premium: broadcast, ticket and streaming ───────────────────── */

/**
 * The three MON-01-PRO compositions, as ONE card with three frames.
 *
 * WHY A CARD AND NOT A BAND. §3 asks for something that reads as a premium
 * streaming campaign rather than "a generic announcement strip or another
 * oversized editorial hero". The difference is almost entirely containment: a
 * band is page furniture, a card is a product. So the surface, the media, the
 * radius and the accent all belong to an inner card, the gutter belongs to the
 * wrapper, and the banner stops competing with the editorial hero below it.
 *
 * WHAT EACH PRESET ACTUALLY CHANGES — and it is only ever presentation:
 *
 *   broadcast  a heavy gold rail down the leading edge, a ruled eyebrow and
 *              condensed-feeling headline weight; the action column sits
 *              against the trailing edge. Reads as a score bar.
 *   ticket     a dashed perforation between the content and the action areas
 *              with two punched notches on it, and a lighter typographic
 *              weight. Reads as an access pass.
 *   streaming  no border at all, the media allowed to fill the card, a strong
 *              directional overlay and the largest headline. Reads as a tile
 *              on a streaming service's home row.
 */
const PremiumComposition: React.FC<CompositionProps> = ({
  promo, blockId, inline, responsive, eager, headline, preset, media, tone, ctas, clickTarget,
}) => {
  const size = promo.size ?? 'standard';
  const surfaceKey = promo.surface ?? 'ink';
  const { surface } = SURFACE_CLASSES[surfaceKey] ?? SURFACE_CLASSES.ink;
  const customSurface = promoSurfaceStyle(promo);
  const inkClass = customSurface ? (tone.onDark ? 'text-white' : 'text-[#0F1115]') : '';
  const contained = (promo.width ?? 'contained') === 'contained';
  const centred = promo.align === 'center';
  const mobileLayout = mobileLayoutOf(promo);

  const spacing = promo.spacing && promo.spacing !== 'normal' ? SPACING_PADDING[promo.spacing] : '';
  const padding = spacing || SIZE_PADDING[size];
  const measure = CONTENT_MEASURE[promo.contentWidth ?? (preset === 'streaming' ? 'normal' : 'wide')];
  const defaultScale: PromoTextScale = preset === 'streaming' ? 'lg' : preset === 'broadcast' ? 'lg' : 'md';
  const headlineScale = HEADLINE_SCALE[promo.textScale ?? defaultScale];
  const radius = RADIUS_CLASSES[promo.radius ?? (preset === 'ticket' ? 'md' : 'sm')];

  const accent: PromoAccent = promo.accent ?? (preset === 'streaming' ? 'none' : 'left');
  const accentEdge = preset === 'streaming'
    ? ''
    : accent === 'left' ? 'border-l-[6px]' : accent === 'top' ? 'border-t-[5px]' : '';
  const accentStyle = accentEdge ? { borderColor: tone.accentHex } : undefined;

  const sideMedia = media && media.placement !== 'background';
  const backdrop = media && media.placement === 'background';

  /** Per-preset button defaults. Nothing stored changes; only an absent style. */
  const ctaDefaults: readonly [PromoCta['style'], PromoCta['style']] =
    preset === 'broadcast' ? ['primary', 'outline-gold']
      : preset === 'ticket' ? ['primary', 'outline']
        : ['primary', 'outline-gold'];

  const headlineFont = preset === 'ticket'
    ? 'font-serif font-bold leading-[1.15] tracking-tight'
    : 'font-sans font-extrabold uppercase leading-[1.05] tracking-[-0.01em]';

  return (
    <aside
      aria-label="Promotional announcement"
      data-promo-banner={blockId ?? ''}
      data-promo-preset={preset}
      className="w-full"
    >
      <div className={contained && !inline ? 'mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8' : 'w-full'}>
        <div
          className={[
            'relative isolate overflow-hidden',
            radius,
            customSurface ? inkClass : surface,
            accentEdge,
            /*
              A hairline rather than a shadow. §3 asks for refined accent lines
              and §14 for no heavy decoration; a border separates the card from
              the page without the gradient-and-shadow stack that makes a
              promotional block look like an advertisement.
            */
            preset === 'streaming' ? '' : `border ${tone.rule}`,
            preset === 'ticket' ? 'border-dashed' : '',
          ].filter(Boolean).join(' ')}
          style={{ ...(customSurface ?? {}), ...(accentStyle ?? {}) }}
        >
          {backdrop && media && (
            <div className={mediaBoxClass(media, mobileLayout, radius)}>
              <PromoBannerMedia media={media} variant="background" responsive={responsive} eager={eager} />
              <PromoMediaOverlay media={media} />
            </div>
          )}

          <div
            className={[
              'relative flex flex-col gap-5',
              sideMedia ? 'md:flex-row md:items-center md:gap-8' : 'md:flex-row md:items-center md:gap-10',
              /*
                Side media reaches the card's edge; the padding is applied to
                the content column instead, which is what stops a photograph
                floating in a box inside a box.
              */
              sideMedia ? '' : 'px-5 sm:px-7 lg:px-9',
              sideMedia ? '' : padding,
              SIZE_MIN_HEIGHT[size],
            ].filter(Boolean).join(' ')}
          >
            {sideMedia && media && (
              <div className={mediaBoxClass(media, mobileLayout, '')}>
                <PromoBannerMedia media={media} variant="plate" responsive={responsive} eager={eager} />
                <PromoMediaOverlay media={media} />
              </div>
            )}

            <div
              className={[
                'min-w-0 flex-1',
                sideMedia ? `px-5 sm:px-7 ${padding}` : '',
                centred ? 'text-center md:text-left' : '',
              ].filter(Boolean).join(' ')}
              style={tone.copyScrim}
            >
              <PromoContent
                promo={promo}
                tone={tone}
                headline={headline}
                headlineClass={`mt-2 text-balance ${headlineFont} ${headlineScale} ${measure} ${centred ? 'mx-auto md:mx-0' : ''}`.trim()}
                eyebrowClass={
                  preset === 'broadcast'
                    ? 'inline-flex items-center gap-2 text-[11px] font-sans font-bold uppercase tracking-[0.22em] before:block before:h-px before:w-6 before:bg-current'
                    : 'text-[11px] font-sans font-semibold uppercase tracking-[0.2em]'
                }
                centred={centred}
                measure={measure}
              />
            </div>

            {/*
              §(Premium Ticket) — the perforation.

              A dashed rule with two punched notches, drawn as paint: two
              `rounded-full` dots the colour of the page behind the card, sitting
              on the ends of a dashed divider. It is `aria-hidden` because it is
              decoration, and it exists only for this preset.
            */}
            {preset === 'ticket' && ctas.length > 0 && (
              <div aria-hidden="true" className="relative shrink-0 self-stretch max-md:h-0 max-md:w-full max-md:border-t max-md:border-dashed md:w-0 md:border-l md:border-dashed" style={{ borderColor: tone.accentHex }}>
                <span className={`absolute -top-2 -left-2 block h-4 w-4 rounded-full ${tone.onDark ? 'bg-[#F7F3EA]' : 'bg-[#0F1115]'} max-md:left-auto max-md:-right-2`} />
                <span className={`absolute -bottom-2 -left-2 block h-4 w-4 rounded-full ${tone.onDark ? 'bg-[#F7F3EA]' : 'bg-[#0F1115]'} max-md:bottom-auto max-md:-top-2 max-md:left-[-0.5rem]`} />
              </div>
            )}

            <PromoActions
              promo={promo}
              tone={tone}
              ctas={ctas}
              defaults={ctaDefaults}
              className={[
                'flex flex-col items-stretch gap-2 md:shrink-0 md:items-end',
                sideMedia ? `px-5 sm:px-7 md:pl-0 md:pr-7 ${padding} max-md:pt-0` : '',
              ].filter(Boolean).join(' ')}
              rowClassName={mobileCtaRow(promo, 'flex w-full flex-col gap-2.5 md:w-auto md:flex-row md:flex-wrap md:justify-end [&_a]:w-full md:[&_a]:w-auto')}
              noteClassName="font-sans text-[11px] leading-snug text-center md:text-right"
            />
          </div>

          {clickTarget && <PromoOverlayLink cta={clickTarget} headline={headline} />}
        </div>
      </div>
    </aside>
  );
};
