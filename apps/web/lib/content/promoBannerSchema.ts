import type React from 'react';
import { z } from 'zod';
import { ctaSchema, ctaColorFields, hexColorSchema, isHexColor, isSafeCtaHref, type Cta } from './ctaSchema';

/**
 * MON-01 — what a PROMOTIONAL ANNOUNCEMENT BANNER is, declared once.
 *
 * WHY IT IS A GLOBAL BLOCK BODY NODE AND NOT A NEW BLOCK TYPE OR A NEW TABLE.
 *
 * A promotional banner needs exactly the five things the Global Blocks module
 * already provides and nothing else: draft/published isolation, a schedule
 * window, enable/disable, archiving, and targeted placement. Reproducing those
 * in a second publishing engine is explicitly out of scope, and adding a fourth
 * member to the `GlobalBlockType` Postgres enum would require a migration for
 * no behavioural gain.
 *
 * So the banner is stored as ONE node inside the Global Block's existing
 * `draftBody` / `publishedBody` JSON columns — the same columns that already
 * carry paragraphs and CTA groups, already validated at the service boundary,
 * already copied atomically on publish and already read by the public site
 * through `publishedView`. A block whose body contains this node is drawn as a
 * banner by `GlobalBlockShell`; every other block is untouched, because no
 * stored body can contain a node type that did not exist until now.
 *
 * NOTHING EDITORIAL IS ENCODED HERE. There is no event year, no streaming
 * provider, no discount, no affiliate URL and no campaign copy — every string
 * below is a value an administrator types, and every default is empty or off.
 * The only closed vocabularies are presentation ones, and they are closed
 * precisely so that nothing an editor types can become CSS or markup.
 */

/* ── Vocabularies ───────────────────────────────────────────────── */

/**
 * Height presets, expressed as a minimum height and the padding that goes with
 * it rather than as a fixed height.
 *
 * MIN-height, deliberately: §4 asks for the presets to be "visual targets, not
 * fixed heights", and a banner whose headline wraps to three lines on a phone
 * must grow rather than clip. The numbers are the midpoints of the ranges the
 * requirement names.
 */
export const PROMO_SIZES = ['compact', 'standard', 'large', 'xl'] as const;
export type PromoSize = (typeof PROMO_SIZES)[number];

/** Contained sits on the site's 1280px measure; full bleeds its surface edge to edge. */
export const PROMO_WIDTHS = ['contained', 'full'] as const;
export type PromoWidth = (typeof PROMO_WIDTHS)[number];

/**
 * The surfaces a banner may paint.
 *
 * These are the SAME four keys `lib/cms/sectionAppearance.ts` offers every
 * Page Builder band, and for the same reason given there: the dark theme in
 * `app/globals.css` re-maps specific utility classes, so a surface this module
 * invented would look correct in light mode and stay stubbornly light in dark
 * mode. `ink` is the default because §4 asks for charcoal.
 */
export const PROMO_SURFACES = ['ink', 'navy', 'sand', 'white'] as const;
export type PromoSurface = (typeof PROMO_SURFACES)[number];

/** Where the refined gold accent goes. `none` keeps the plain bordered band. */
export const PROMO_ACCENTS = ['left', 'top', 'none'] as const;
export type PromoAccent = (typeof PROMO_ACCENTS)[number];

export const PROMO_ALIGNMENTS = ['left', 'center'] as const;
export type PromoAlignment = (typeof PROMO_ALIGNMENTS)[number];

/** How many feature highlights one banner may list (§5 — "up to four items"). */
export const MAX_PROMO_HIGHLIGHTS = 4;

/* ── The schema ─────────────────────────────────────────────────── */

/**
 * `.passthrough()`, matching every other member of the Global Block body union.
 *
 * The union is a discriminated one and its other members are permissive for a
 * documented reason (stored bodies predate validation). A `.strict()` member in
 * a `.passthrough()` union is an inconsistency that bites the first time a
 * later feature adds a key and an older deployment reads it back.
 */
/* ── MON-04: colour, gradient and motion ────────────────────────── */

/**
 * A colour is SIX HEX DIGITS, and nothing else is a colour.
 *
 * The owner asked for a visual palette rather than a fixed list of surfaces,
 * which means an operator-chosen value now reaches a `style` attribute. That is
 * exactly the input §10 means by "no arbitrary CSS", so the gate is this regex
 * and not a trim: `#D4A757` passes, and `red; background:url(javascript:…)`,
 * `var(--x)`, `calc(…)` and every CSS function fail. A value that survives this
 * cannot express anything but a colour, so it is safe to interpolate.
 *
 * Validated in the schema, again in `validateBody` at the service boundary, and
 * once more in the renderer before it is written to the DOM.
 *
 * MON-05 moved the three definitions down to `ctaSchema`, because the Editorial
 * Hero's buttons now take the same two colours and a second regular expression
 * would be a second place for this gate to be got wrong. They are re-exported
 * here so every existing importer keeps working and so this file still reads as
 * the whole of what a promotional banner is.
 */
export { HEX_COLOR, hexColorSchema, isHexColor } from './ctaSchema';

/**
 * Gradient DIRECTIONS, closed.
 *
 * The two stop colours are operator-chosen hex; only the direction is a fixed
 * vocabulary, so the generated `linear-gradient()` is assembled here from parts
 * that have each been validated rather than from a string an editor typed.
 */
export const PROMO_GRADIENTS = ['none', 'to-right', 'to-bottom-right', 'to-bottom'] as const;
export type PromoGradient = (typeof PROMO_GRADIENTS)[number];

/**
 * Which text colour set a custom surface carries.
 *
 * A hex surface cannot tell the renderer whether its copy should be light or
 * dark, and guessing from luminance would silently produce 2:1 text the day an
 * operator picks a mid-tone. So the operator states it, and the renderer uses
 * the SAME paired muted/faint/rule tokens the four preset surfaces use — which
 * is what keeps contrast predictable instead of accidental.
 */
export const PROMO_INK_MODES = ['light', 'dark'] as const;
export type PromoInkMode = (typeof PROMO_INK_MODES)[number];

/**
 * Button motion, closed and CSS-only.
 *
 * No JavaScript and no animation library: these are keyframes in
 * `app/globals.css`, so §11's "no additional external font, JavaScript or
 * animation dependency" still holds. Every one of them is disabled under
 * `prefers-reduced-motion`, which is not optional for a looping animation.
 */
export const PROMO_BUTTON_ANIMATIONS = ['none', 'pulse', 'shine', 'lift', 'glow'] as const;
export type PromoButtonAnimation = (typeof PROMO_BUTTON_ANIMATIONS)[number];

/**
 * A promotional button: the shared CTA, plus its own two colours.
 *
 * `ctaSchema` is extended rather than replaced, so the URL-safety rule, the
 * icon catalogue, the new-tab policy and the `rel` policy remain the single
 * shared ones. Only presentation is added here, and only as validated hex.
 */
export const promoCtaSchema = ctaSchema.extend({
  /** Background and label colour. Omitted means "use the chosen style preset". */
  ...ctaColorFields,
});

export type PromoCta = z.infer<typeof promoCtaSchema>;

/**
 * How many conversion buttons one banner may carry.
 *
 * Three is the point at which a promotional row stops reading as a choice and
 * starts reading as navigation — the same reasoning `MAX_CTAS_PER_GROUP` gives
 * for four in a full-width article group, tightened because this band is
 * shorter and shares its row with the copy column.
 */
export const MAX_PROMO_CTAS = 3;

/* ── MON-01-PRO: design presets ─────────────────────────────────── */

/**
 * The four selectable compositions.
 *
 * `classic` IS THE DEFAULT AND IS THE PRE-MON-01-PRO BANNER, byte for byte.
 * Every banner stored before this change has no `preset` key, reads as
 * `classic`, and therefore renders through exactly the branch it rendered
 * through yesterday — which is the whole of §13's "existing published banners
 * must not unexpectedly change appearance".
 *
 * The other three are compositions, not themes: they re-arrange the same
 * content and read the same configuration. None of them invents copy, none of
 * them hardcodes a campaign, and switching between them changes no stored
 * value except `preset` itself.
 */
export const PROMO_PRESETS = ['classic', 'broadcast', 'ticket', 'streaming'] as const;
export type PromoPreset = (typeof PROMO_PRESETS)[number];

/* ── MON-01-PRO: ONE unified media configuration ────────────────── */

/**
 * WHY ONE `media` NODE AND NOT FOUR FIELDS.
 *
 * §4 is explicit: a background image, an inline image, a background video and
 * an inline video are not four features, they are two axes — WHAT the media is
 * and WHERE it sits. Four independent fields is how a banner comes to carry a
 * background image and a side video at once, with the outcome decided by
 * whichever branch the renderer happens to check first. Here `kind` and
 * `placement` are a single pair, so "both at once" is not a representable
 * state and `kind: 'none'` is a complete, meaningful configuration rather than
 * four fields that each have to be cleared.
 */
export const PROMO_MEDIA_KINDS = ['none', 'image', 'video'] as const;
export type PromoMediaKind = (typeof PROMO_MEDIA_KINDS)[number];

export const PROMO_MEDIA_PLACEMENTS = ['background', 'left', 'right'] as const;
export type PromoMediaPlacement = (typeof PROMO_MEDIA_PLACEMENTS)[number];

/** Cover crops to fill; contain fits the whole frame. Never a stretch. */
export const PROMO_MEDIA_FITS = ['cover', 'contain'] as const;
export type PromoMediaFit = (typeof PROMO_MEDIA_FITS)[number];

/**
 * The nine focal positions, as a closed vocabulary rather than a percentage
 * pair — so the value that reaches `object-position` can only ever be one of
 * nine strings this module wrote itself.
 */
export const PROMO_FOCALS = [
  'top-left', 'top', 'top-right',
  'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
] as const;
export type PromoFocal = (typeof PROMO_FOCALS)[number];

/** How much of the row a side-media column takes. */
export const PROMO_MEDIA_AREAS = ['third', 'two-fifths', 'half'] as const;
export type PromoMediaArea = (typeof PROMO_MEDIA_AREAS)[number];

/**
 * Overlay gradient directions, closed.
 *
 * `flat` is a plain translucent wash; the rest are linear gradients assembled
 * here from a validated hex and a validated direction. Text readability over
 * an arbitrary photograph is not something an operator should have to solve
 * with CSS, so the overlay is a first-class control with a non-zero default.
 */
export const PROMO_OVERLAY_DIRECTIONS = ['flat', 'to-right', 'to-left', 'to-top', 'to-bottom'] as const;
export type PromoOverlayDirection = (typeof PROMO_OVERLAY_DIRECTIONS)[number];

/* ── MON-01-PRO: mobile composition ─────────────────────────────── */

/**
 * The mobile compositions §10 asks for — and `inherit`, which is the default.
 *
 * `inherit` means "behave as the desktop configuration always did on a narrow
 * screen", which is what every banner stored before this change must keep
 * doing. The other three are deliberate choices an operator makes.
 */
export const PROMO_MOBILE_LAYOUTS = ['inherit', 'media-top', 'media-background', 'text-only'] as const;
export type PromoMobileLayout = (typeof PROMO_MOBILE_LAYOUTS)[number];

/** What a phone loads when the desktop media is a video. */
export const PROMO_MOBILE_MEDIA_MODES = ['inherit', 'poster', 'own', 'none'] as const;
export type PromoMobileMediaMode = (typeof PROMO_MOBILE_MEDIA_MODES)[number];

export const PROMO_MOBILE_CTA_MODES = ['stack', 'row'] as const;
export type PromoMobileCtaMode = (typeof PROMO_MOBILE_CTA_MODES)[number];

/* ── MON-01-PRO: measure, rhythm and typography ─────────────────── */

export const PROMO_CONTENT_WIDTHS = ['narrow', 'normal', 'wide', 'full'] as const;
export type PromoContentWidth = (typeof PROMO_CONTENT_WIDTHS)[number];

export const PROMO_TEXT_SCALES = ['sm', 'md', 'lg', 'xl'] as const;
export type PromoTextScale = (typeof PROMO_TEXT_SCALES)[number];

export const PROMO_SPACINGS = ['tight', 'normal', 'roomy'] as const;
export type PromoSpacing = (typeof PROMO_SPACINGS)[number];

export const PROMO_RADII = ['none', 'sm', 'md', 'lg'] as const;
export type PromoRadius = (typeof PROMO_RADII)[number];

/* ── MON-01-PRO: media URL safety ───────────────────────────────── */

/**
 * A media source is an INTERNAL PATH or an `https://` URL. Nothing else.
 *
 * This is deliberately NOT `isSafeCtaHref`: a destination may be a `#fragment`
 * and a picture may not, and a media URL reaches `src` on an `img` or a
 * `video` — an element that fetches — rather than `href` on an anchor the
 * reader has to click. `javascript:`, `data:`, `blob:`, `file:` and
 * protocol-relative `//host/…` are all refused, the last because it inherits
 * the page's scheme and therefore cannot be reasoned about from the stored
 * value alone.
 *
 * Applied in the schema, again in `validateBody` at the service boundary, and
 * once more in the renderer before the attribute is written.
 */
export function isSafeMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (!v || /[\s<>"']/.test(v)) return false;
  if (v.startsWith('//')) return false;
  if (v.startsWith('/')) return true;
  return /^https:\/\/[^/]+/i.test(v);
}

const mediaUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(isSafeMediaUrl, 'Use an internal /path or an https:// address.');

/**
 * ONE media configuration: what, where, how it is framed, and what a phone
 * gets instead.
 *
 * `.passthrough()` for the same reason the banner itself is permissive — this
 * node travels inside a stored JSON body that predates its own validation.
 *
 * THE METADATA FIELDS (`width`, `height`, `bytes`, `mime`) ARE RECORDED, NOT
 * REQUIRED. §6 asks the admin to show the ACTUAL dimensions of the selected
 * asset and to warn when they are unsuitable — and to "not pretend metadata is
 * available when it cannot be determined". So they are written when the Media
 * Library knows them and absent when the operator typed a bare URL, and every
 * consumer treats absent as unknown rather than as zero.
 */
export const promoMediaSchema = z.object({
  kind: z.enum(PROMO_MEDIA_KINDS).optional(),
  placement: z.enum(PROMO_MEDIA_PLACEMENTS).optional(),

  /** The image or video itself. */
  url: mediaUrlSchema.optional(),
  /** Alternative text for an image; a label for a video. */
  alt: z.string().trim().max(300).optional(),
  /** The video's poster, and the static fallback when playback is refused. */
  posterUrl: mediaUrlSchema.optional(),

  /** Media Library asset id, when the selection came from the library. */
  assetId: z.string().trim().max(64).optional(),
  /** Recorded metadata, for the admin's guidance panel. Never required. */
  width: z.number().int().positive().max(100000).optional(),
  height: z.number().int().positive().max(100000).optional(),
  bytes: z.number().int().positive().optional(),
  mime: z.string().trim().max(100).optional(),

  fit: z.enum(PROMO_MEDIA_FITS).optional(),
  focal: z.enum(PROMO_FOCALS).optional(),
  area: z.enum(PROMO_MEDIA_AREAS).optional(),

  /** Overlay: a validated hex, an opacity in whole percent, a direction. */
  overlayColor: hexColorSchema.optional(),
  overlayOpacity: z.number().int().min(0).max(95).optional(),
  overlayDirection: z.enum(PROMO_OVERLAY_DIRECTIONS).optional(),

  /* Mobile. */
  mobileMode: z.enum(PROMO_MOBILE_MEDIA_MODES).optional(),
  mobileUrl: mediaUrlSchema.optional(),
  mobileAlt: z.string().trim().max(300).optional(),
  mobilePosterUrl: mediaUrlSchema.optional(),
  mobileFocal: z.enum(PROMO_FOCALS).optional(),
  mobileWidth: z.number().int().positive().max(100000).optional(),
  mobileHeight: z.number().int().positive().max(100000).optional(),
  mobileBytes: z.number().int().positive().optional(),
}).passthrough();

export type PromoMedia = z.infer<typeof promoMediaSchema>;

/** The mobile composition, separate from the mobile MEDIA above. */
export const promoMobileSchema = z.object({
  layout: z.enum(PROMO_MOBILE_LAYOUTS).optional(),
  align: z.enum(PROMO_ALIGNMENTS).optional(),
  spacing: z.enum(PROMO_SPACINGS).optional(),
  textScale: z.enum(PROMO_TEXT_SCALES).optional(),
  /** A full-width primary action is the recommended default for new banners. */
  ctaFullWidth: z.boolean().optional(),
  ctaMode: z.enum(PROMO_MOBILE_CTA_MODES).optional(),
}).passthrough();

export type PromoMobile = z.infer<typeof promoMobileSchema>;

export const promoBannerSchema = z.object({
  type: z.literal('promoBanner'),

  /* Content. */
  /** Optional eyebrow or date line above the headline. */
  eyebrow: z.string().trim().max(120).optional(),
  /** The main headline. The only required piece of copy. */
  headline: z.string().trim().min(1).max(200),
  /**
   * An optional second headline fragment, drawn in the gold accent.
   *
   * Rendered as part of the same heading element rather than as a heading of
   * its own, so a banner adds exactly one `h2` to the page and never a second
   * `h1` — the document-outline rule `globalBlockBodySchema` already enforces
   * for headings.
   */
  highlight: z.string().trim().max(200).optional(),
  description: z.string().trim().max(600).optional(),
  highlights: z.array(z.string().trim().min(1).max(120)).max(MAX_PROMO_HIGHLIGHTS).optional(),
  /** Disclosure or supporting note, e.g. a visible affiliate disclosure. */
  note: z.string().trim().max(400).optional(),

  /* Action. */
  /**
   * The conversion button, validated by the SHARED `ctaSchema`.
   *
   * That is what makes "a button" mean the same thing here as in an article
   * body and in a CTA group: one URL-safety rule, one icon catalogue, one
   * new-tab policy, one `rel` policy. It is optional because an announcement
   * without an action is a legitimate announcement.
   */
  cta: ctaSchema.optional(),
  /**
   * MON-04 — up to three conversion buttons.
   *
   * `cta` above is KEPT and still honoured. Every banner saved before this
   * change stores its single button there, and rewriting those rows would have
   * been a migration of live promotional content to gain nothing: `promoCtas()`
   * below reads whichever of the two is populated. New and edited banners write
   * `ctas`, one button or three.
   */
  ctas: z.array(promoCtaSchema).max(MAX_PROMO_CTAS).optional(),
  /** Supporting text under the button row. */
  ctaNote: z.string().trim().max(240).optional(),
  /** Motion applied to every button in the row. Default: none. */
  buttonAnimation: z.enum(PROMO_BUTTON_ANIMATIONS).optional(),

  /* Layout and appearance. */
  size: z.enum(PROMO_SIZES).optional(),
  width: z.enum(PROMO_WIDTHS).optional(),
  surface: z.enum(PROMO_SURFACES).optional(),
  accent: z.enum(PROMO_ACCENTS).optional(),
  align: z.enum(PROMO_ALIGNMENTS).optional(),

  /**
   * A CUSTOM surface, overriding the `surface` preset when present.
   *
   * Absent on every banner stored before MON-04, so the four presets remain
   * exactly what they were and no existing banner changes appearance.
   */
  surfaceColor: hexColorSchema.optional(),
  /** The gradient's second stop. Ignored unless `gradient` is set. */
  surfaceColor2: hexColorSchema.optional(),
  gradient: z.enum(PROMO_GRADIENTS).optional(),
  /** Which paired text tokens a custom surface carries. Default: light copy. */
  ink: z.enum(PROMO_INK_MODES).optional(),
  /** Overrides the gold accent rule. Omitted keeps the brand gold. */
  accentColor: hexColorSchema.optional(),

  /* ── MON-01-PRO ─────────────────────────────────────────────── */

  /**
   * The composition. Absent reads as `classic`, which is the pre-MON-01-PRO
   * banner unchanged — so no stored banner changes appearance.
   */
  preset: z.enum(PROMO_PRESETS).optional(),

  /** Copy colour, when the surface is a custom fill or a photograph. */
  textColor: hexColorSchema.optional(),

  contentWidth: z.enum(PROMO_CONTENT_WIDTHS).optional(),
  textScale: z.enum(PROMO_TEXT_SCALES).optional(),
  spacing: z.enum(PROMO_SPACINGS).optional(),
  radius: z.enum(PROMO_RADII).optional(),

  /** The ONE unified media configuration (§4). */
  media: promoMediaSchema.optional(),

  /** The mobile composition (§10). */
  mobile: promoMobileSchema.optional(),

  /**
   * §8 — make the ENTIRE banner clickable.
   *
   * Off by default and absent on every banner stored before this change, so
   * "existing banners retain their current click behaviour until this option is
   * enabled" is the default rather than a migration.
   *
   * The destination is NOT a second URL. It is the destination of one of the
   * conversion buttons, named by index, so there is exactly one place a
   * promotional destination is typed and the banner can never disagree with its
   * own primary button about where it goes — including its `rel`, its new-tab
   * behaviour and its affiliate tracking parameters, which travel with it
   * untouched.
   */
  clickable: z.boolean().optional(),
  clickableCta: z.number().int().min(0).max(MAX_PROMO_CTAS - 1).optional(),
}).passthrough();

export type PromoBannerBlock = z.infer<typeof promoBannerSchema>;

/** A starting payload for a newly created banner — nothing editorial assumed. */
export function emptyPromoBanner(): PromoBannerBlock {
  return { type: 'promoBanner', headline: '' };
}

/**
 * The promotional banner inside a Global Block body, or null.
 *
 * A body is "a promotional banner" when it contains one of these nodes, and the
 * FIRST such node wins. That rule lives here so the public renderer, the admin
 * preview and the editor cannot disagree about it.
 */
export function findPromoBanner(body: readonly unknown[] | null | undefined): PromoBannerBlock | null {
  for (const node of body ?? []) {
    if (node && typeof node === 'object' && (node as { type?: unknown }).type === 'promoBanner') {
      const parsed = promoBannerSchema.safeParse(node);
      if (parsed.success) return parsed.data;
      /**
       * An unparseable banner renders NOTHING rather than falling through to
       * the rich-content shells. Falling through would draw a promotional
       * block's raw remains inside a message strip, which is a worse outcome
       * for a reader than an absent banner is for an editor — and the editor is
       * told, because the service refuses to save or publish one.
       */
      return null;
    }
  }
  return null;
}

/** Whether a body is a promotional banner at all, without parsing it. */
export function isPromoBody(body: readonly unknown[] | null | undefined): boolean {
  return (body ?? []).some(
    (n) => !!n && typeof n === 'object' && (n as { type?: unknown }).type === 'promoBanner',
  );
}

/**
 * Re-check a banner's destination at the point of use.
 *
 * `ctaSchema` is the primary gate and rejects first. This exists because
 * storage is not the only way data arrives in a database — the same reasoning
 * `CtaButton` gives for validating its own `href` at render time.
 */
export function promoCtaIsSafe(cta: Cta | undefined): boolean {
  return !cta || isSafeCtaHref(cta.href);
}

/**
 * MON-04 — the banner's buttons, from whichever field holds them.
 *
 * ONE reader for the renderer, the preview and the editor, so the "new `ctas`
 * wins, legacy `cta` is the fallback" rule cannot be implemented three ways.
 * An unsafe destination is dropped here as well as in `CtaButton`, so a banner
 * with one good and one hostile button still shows the good one instead of
 * rendering nothing.
 */
export function promoCtas(promo: PromoBannerBlock): PromoCta[] {
  const list = Array.isArray(promo.ctas) && promo.ctas.length > 0
    ? promo.ctas
    : promo.cta
      ? [promo.cta as PromoCta]
      : [];
  return list.filter((c) => c && isSafeCtaHref(c.href)).slice(0, MAX_PROMO_CTAS);
}

/**
 * Is this button an EMPTY SLOT rather than an unfinished one?
 *
 * "Add a button" writes a row with no label and no destination. Until the
 * operator types something it expresses no intent, so it must count as "no
 * button" — not as an invalid one. Without this, `ctaSchema` refused the whole
 * array and the ENTIRE banner became unsaveable the moment a second button was
 * added, with the operator given a Zod message about `ctas.1.label`.
 *
 * A row with one of the two filled in is NOT blank: it is unfinished, and it is
 * still refused by name so the operator is told which field is missing.
 */
export function isBlankPromoCta(candidate: unknown): boolean {
  const o = (candidate ?? {}) as Record<string, unknown>;
  const label = typeof o.label === 'string' ? o.label.trim() : '';
  const href = typeof o.href === 'string' ? o.href.trim() : '';
  return label === '' && href === '';
}

/**
 * Drop every empty button slot from a banner node, leaving everything else.
 *
 * Shared by the editor (so a draft never stores an empty row) and the service
 * (so a body that already carries one still saves). Returns the input unchanged
 * when there is nothing to strip, so no other block type is touched.
 */
export function stripBlankPromoCtas<T>(node: T): T {
  if (!node || typeof node !== 'object') return node;
  const n = node as unknown as Record<string, unknown>;
  if (n.type !== 'promoBanner' || !Array.isArray(n.ctas)) return node;
  const kept = (n.ctas as unknown[]).filter((c) => !isBlankPromoCta(c));
  if (kept.length === (n.ctas as unknown[]).length) return node;
  const copy = { ...n };
  if (kept.length > 0) copy.ctas = kept;
  else delete copy.ctas;
  return copy as unknown as T;
}

/**
 * The same strip, across a whole Global Block body.
 *
 * Applied before the body is parsed, because the parse is what would otherwise
 * refuse the empty row — normalising afterwards would be too late.
 */
export function stripBlankPromoCtasFromBody(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((node) => stripBlankPromoCtas(node));
}

/**
 * A clear, field-level complaint about a half-finished button, or null.
 *
 * Runs BEFORE the schema so the operator is told "button 2 needs a destination
 * URL" rather than being handed `ctas.1.href: Use an https:// address…`.
 */
export function describeIncompletePromoCta(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  for (const node of raw) {
    if (!node || typeof node !== 'object') continue;
    const n = node as Record<string, unknown>;
    if (n.type !== 'promoBanner' || !Array.isArray(n.ctas)) continue;
    const buttons = (n.ctas as unknown[]).filter((c) => !isBlankPromoCta(c));
    for (let i = 0; i < buttons.length; i += 1) {
      const b = (buttons[i] ?? {}) as Record<string, unknown>;
      const label = typeof b.label === 'string' ? b.label.trim() : '';
      const href = typeof b.href === 'string' ? b.href.trim() : '';
      if (!label) return `Promotional button ${i + 1} needs a label.`;
      if (!href) {
        return `Promotional button ${i + 1} ("${label}") needs a destination URL — an https:// address, an internal /path/, or a #fragment.`;
      }
    }
  }
  return null;
}

/**
 * The banner's background, as a `style` value — or undefined for a preset.
 *
 * Built from parts that have each passed `HEX_COLOR`, never from stored text.
 * A gradient needs both stops; one stop alone falls back to a flat fill rather
 * than producing `linear-gradient(#abc, undefined)`.
 */
export function promoSurfaceStyle(promo: PromoBannerBlock): React.CSSProperties | undefined {
  const a = isHexColor(promo.surfaceColor) ? promo.surfaceColor.trim() : null;
  if (!a) return undefined;
  const b = isHexColor(promo.surfaceColor2) ? promo.surfaceColor2.trim() : null;
  const dir = promo.gradient;
  if (!b || !dir || dir === 'none') return { backgroundColor: a };
  const css = dir === 'to-right' ? 'to right'
    : dir === 'to-bottom' ? 'to bottom'
      : 'to bottom right';
  return { backgroundImage: `linear-gradient(${css}, ${a}, ${b})` };
}

/* ── MON-01-PRO: resolved reads, shared by renderer, preview and editor ──── */

/** The composition, with `classic` as the documented default. */
export function promoPreset(promo: PromoBannerBlock): PromoPreset {
  const p = (promo as { preset?: unknown }).preset;
  return (PROMO_PRESETS as readonly string[]).includes(p as string) ? (p as PromoPreset) : 'classic';
}

/**
 * The media configuration a banner will actually DRAW, or null.
 *
 * ONE READER for the public renderer, the admin live preview and the admin
 * guidance panel, so the three cannot disagree about whether a banner has
 * media. The rules it owns:
 *
 *   - `kind: 'none'`, an absent `kind` and an absent/unsafe `url` all mean NO
 *     MEDIA. A banner whose picture was deleted from the library falls back to
 *     its colour or gradient surface rather than drawing a broken image.
 *   - the URL is re-validated here, not trusted from storage.
 *   - defaults are stated once: background placement, cover fit, centre focal.
 */
export interface PromoMediaResolved {
  kind: 'image' | 'video';
  placement: PromoMediaPlacement;
  url: string;
  alt: string;
  posterUrl: string | null;
  fit: PromoMediaFit;
  focal: PromoFocal;
  area: PromoMediaArea;
  overlayColor: string | null;
  overlayOpacity: number;
  overlayDirection: PromoOverlayDirection;
  /** What a narrow screen gets: a separate source, the poster, or nothing. */
  mobile:
    | { mode: 'inherit' }
    | { mode: 'none' }
    | { mode: 'poster'; url: string }
    | { mode: 'own'; kind: 'image' | 'video'; url: string; alt: string; posterUrl: string | null; focal: PromoFocal };
}

export function resolvePromoMedia(promo: PromoBannerBlock): PromoMediaResolved | null {
  const m = (promo as { media?: unknown }).media;
  if (!m || typeof m !== 'object') return null;
  const media = m as PromoMedia;

  const kind = media.kind;
  if (kind !== 'image' && kind !== 'video') return null;
  if (!isSafeMediaUrl(media.url)) return null;

  const poster = isSafeMediaUrl(media.posterUrl) ? media.posterUrl.trim() : null;
  const focal: PromoFocal = (PROMO_FOCALS as readonly string[]).includes(media.focal as string)
    ? (media.focal as PromoFocal) : 'center';

  /**
   * The mobile decision, made once.
   *
   * `own` requires its own safe URL — an operator who selected "separate
   * mobile media" and then removed it falls back to `inherit` rather than to a
   * missing source. `poster` requires a poster to fall back to, for the same
   * reason: §10 forbids downloading both a desktop and a mobile video, and
   * "poster instead of video" with no poster would download neither and show
   * nothing.
   */
  let mobile: PromoMediaResolved['mobile'] = { mode: 'inherit' };
  const mobileMode = media.mobileMode;
  if (mobileMode === 'none') mobile = { mode: 'none' };
  else if (mobileMode === 'poster') {
    const p = isSafeMediaUrl(media.mobilePosterUrl) ? media.mobilePosterUrl.trim() : poster;
    if (p) mobile = { mode: 'poster', url: p };
  } else if (mobileMode === 'own' && isSafeMediaUrl(media.mobileUrl)) {
    const url = media.mobileUrl.trim();
    const own: 'image' | 'video' = /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url) ? 'video' : 'image';
    mobile = {
      mode: 'own',
      kind: own,
      url,
      alt: (media.mobileAlt ?? media.alt ?? '').trim(),
      posterUrl: isSafeMediaUrl(media.mobilePosterUrl) ? media.mobilePosterUrl.trim() : poster,
      focal: (PROMO_FOCALS as readonly string[]).includes(media.mobileFocal as string)
        ? (media.mobileFocal as PromoFocal) : focal,
    };
  }

  return {
    kind,
    placement: (PROMO_MEDIA_PLACEMENTS as readonly string[]).includes(media.placement as string)
      ? (media.placement as PromoMediaPlacement) : 'background',
    url: media.url.trim(),
    alt: (media.alt ?? '').trim(),
    posterUrl: poster,
    fit: media.fit === 'contain' ? 'contain' : 'cover',
    focal,
    area: (PROMO_MEDIA_AREAS as readonly string[]).includes(media.area as string)
      ? (media.area as PromoMediaArea) : 'two-fifths',
    overlayColor: isHexColor(media.overlayColor) ? media.overlayColor.trim() : null,
    /**
     * The overlay's DEFAULT IS NOT ZERO for background media.
     *
     * A headline over an uncontrolled photograph is the single most reliable
     * way for a promotional banner to become unreadable, and §5 requires that
     * "text readability must remain strong regardless of the selected media".
     * So a background image starts with a wash and an operator may reduce it;
     * side media, which sits beside the copy rather than under it, starts at
     * none because nothing is layered over anything.
     */
    overlayOpacity: typeof media.overlayOpacity === 'number'
      ? Math.max(0, Math.min(95, Math.round(media.overlayOpacity)))
      : (media.placement === 'left' || media.placement === 'right') ? 0 : 55,
    overlayDirection: (PROMO_OVERLAY_DIRECTIONS as readonly string[]).includes(media.overlayDirection as string)
      ? (media.overlayDirection as PromoOverlayDirection) : 'flat',
    mobile,
  };
}

/** `object-position`, from the nine-position vocabulary. Never from stored text. */
export const PROMO_FOCAL_POSITION: Record<PromoFocal, string> = {
  'top-left': 'left top',
  top: 'center top',
  'top-right': 'right top',
  left: 'left center',
  center: 'center center',
  right: 'right center',
  'bottom-left': 'left bottom',
  bottom: 'center bottom',
  'bottom-right': 'right bottom',
};

/**
 * The overlay, as a `style` value — or undefined when there is nothing to lay.
 *
 * Assembled from a validated hex, a clamped integer and a closed direction, so
 * the generated `linear-gradient()` and `rgba()` are built here from parts
 * rather than interpolated from anything an operator typed.
 */
export function promoOverlayStyle(media: PromoMediaResolved): React.CSSProperties | undefined {
  if (media.overlayOpacity <= 0) return undefined;
  const hex = media.overlayColor ?? '#0F1115';
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const a = media.overlayOpacity / 100;
  const solid = `rgba(${r}, ${g}, ${b}, ${a})`;
  if (media.overlayDirection === 'flat') return { backgroundColor: solid };
  const clear = `rgba(${r}, ${g}, ${b}, ${Math.max(0, a - 0.55).toFixed(3)})`;
  const dir = media.overlayDirection === 'to-right' ? 'to right'
    : media.overlayDirection === 'to-left' ? 'to left'
      : media.overlayDirection === 'to-top' ? 'to top'
        : 'to bottom';
  return { backgroundImage: `linear-gradient(${dir}, ${solid}, ${clear})` };
}

/**
 * §8 — the destination the whole banner navigates to, or null.
 *
 * Returns the NAMED BUTTON's CTA, so the entire-banner link reuses that
 * button's URL, its `rel` and its new-tab behaviour exactly, with its affiliate
 * tracking parameters untouched. Null whenever the option is off, the chosen
 * button does not exist, or its destination is unsafe — and a null is a banner
 * that simply is not clickable, never a banner with a dead overlay link.
 */
export function promoClickTarget(promo: PromoBannerBlock): PromoCta | null {
  if (!(promo as { clickable?: unknown }).clickable) return null;
  const buttons = promoCtas(promo);
  if (buttons.length === 0) return null;
  const raw = (promo as { clickableCta?: unknown }).clickableCta;
  const i = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < buttons.length ? raw : 0;
  const cta = buttons[i];
  return cta && isSafeCtaHref(cta.href) ? cta : null;
}

/**
 * Why an entire-banner configuration cannot be saved, or null.
 *
 * §8: "if no valid destination exists, prevent enabling or publishing an
 * invalid clickable configuration". Enforced at the service boundary and
 * surfaced in the editor from this one function, so the message an operator
 * reads while editing is the message the save would have produced.
 */
export function describeInvalidPromoClick(promo: PromoBannerBlock): string | null {
  if (!(promo as { clickable?: unknown }).clickable) return null;
  const buttons = promoCtas(promo);
  if (buttons.length === 0) {
    return 'The whole banner cannot be made clickable: it has no conversion button to take its destination from. Add a button, or switch the option off.';
  }
  if (!promoClickTarget(promo)) {
    return 'The whole banner cannot be made clickable: the selected button has no usable destination.';
  }
  return null;
}

/**
 * Every media URL a banner stores, for a defence-in-depth sweep at the service
 * boundary. Labelled, so a refusal names the field the operator filled in.
 */
export function promoMediaUrls(promo: PromoBannerBlock): Array<[string, unknown]> {
  const m = (promo as { media?: unknown }).media;
  if (!m || typeof m !== 'object') return [];
  const media = m as PromoMedia;
  return [
    ['media source', media.url],
    ['poster image', media.posterUrl],
    ['mobile media source', media.mobileUrl],
    ['mobile poster image', media.mobilePosterUrl],
  ];
}

/** Every operator-chosen colour a banner stores, labelled, for the same sweep. */
export function promoColorFields(promo: PromoBannerBlock): Array<[string, unknown]> {
  const media = ((promo as { media?: unknown }).media ?? {}) as PromoMedia;
  return [
    ['surface colour', promo.surfaceColor],
    ['second gradient colour', promo.surfaceColor2],
    ['accent colour', promo.accentColor],
    ['text colour', (promo as { textColor?: unknown }).textColor],
    ['media overlay colour', media.overlayColor],
    ...promoCtas(promo).flatMap((c, i): Array<[string, unknown]> => [
      [`button ${i + 1} background`, c.bg],
      [`button ${i + 1} text colour`, c.fg],
    ]),
  ];
}

/**
 * Responsive sources for a banner's media, resolved by a SERVER caller from the
 * derivatives the upload pipeline already recorded.
 *
 * Declared here rather than beside the component because the resolver
 * (`lib/media/responsiveUrls.ts`) is `server-only` and the renderer must stay
 * usable from the admin's client preview. So the type lives in the shared
 * module both sides already import, the public data layer fills it in, and the
 * preview omits it and serves the original — which is what it showed before.
 */
export interface PromoResponsiveSources {
  srcSet?: string;
  mobileSrcSet?: string;
}
