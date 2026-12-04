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
export const PROMO_SIZES = ['compact', 'standard', 'large'] as const;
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
