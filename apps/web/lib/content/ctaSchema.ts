import { z } from 'zod';
import { isSafeHref } from './articleInline';

/**
 * GB-02.03 — the ONE validated shape of a call-to-action button.
 *
 * WHY THIS EXISTS. Before GB-02 every surface that rendered a button wrote its
 * own anchor with inline Tailwind: the Page Builder's CTA banner, the section
 * headings, the three Global Block shapes, the affiliate offer list. Four
 * implementations, four sets of defaults, and only ONE of them — the affiliate
 * list — got `target`/`rel` right. A new CTA surface meant a fifth.
 *
 * So the shape is declared once here and drawn once by `components/ui/CtaButton`.
 * Both the article body's `ctaGroup` block and the Global Block editor validate
 * against this schema, which is what makes "a CTA" mean the same thing in both.
 *
 * NOTHING EDITORIAL IS ENCODED HERE. There is no list of button labels, no
 * provider, no campaign and no URL. "Watch Now", "Buy Tickets" and the rest are
 * values an administrator types; this file only says what a button may be.
 */

/* ── Vocabularies ───────────────────────────────────────────────── */

export const CTA_STYLES = ['primary', 'secondary', 'outline', 'outline-gold'] as const;
export const CTA_SIZES = ['sm', 'md', 'lg'] as const;
export const CTA_ALIGNMENTS = ['left', 'center', 'right'] as const;

/**
 * A CLOSED icon catalogue.
 *
 * Deliberately not "any icon name": an open string would be rendered into the
 * DOM, and the point of a controlled list is that nothing an editor types can
 * become markup. Each entry maps to an inline SVG in `CtaButton`, so there is
 * no icon font, no sprite request and no client JavaScript.
 *
 * `none` is the default and is stored as an absent key, so a button without an
 * icon serialises exactly as it did before icons existed.
 */
export const CTA_ICONS = ['play', 'ticket', 'external', 'calendar', 'clock', 'pin', 'info', 'arrow'] as const;

/**
 * Link relationship, mirroring `AffiliateRelAttribute` in the Prisma schema.
 *
 * `normal` is the DEFAULT and owner decision D01: an ordinary editorial link to
 * a broadcaster is an ordinary link, and must not silently acquire `sponsored`
 * or `nofollow` — that would throw away link equity the publisher intended to
 * give. The paid-link values exist for when an administrator says a button IS
 * an affiliate or sponsored placement, and they are rendered through the
 * existing `lib/monetization/rel.ts` policy rather than a second copy of it.
 */
export const CTA_RELS = ['normal', 'sponsored', 'nofollow', 'sponsored-nofollow', 'ugc'] as const;

export type CtaStyle = (typeof CTA_STYLES)[number];
export type CtaSize = (typeof CTA_SIZES)[number];
export type CtaAlignment = (typeof CTA_ALIGNMENTS)[number];
export type CtaIcon = (typeof CTA_ICONS)[number];
export type CtaRel = (typeof CTA_RELS)[number];

/* ── URL safety ─────────────────────────────────────────────────── */

/**
 * GB-02.03 / owner decision D04 — what a CTA may point at.
 *
 * `isSafeHref` is the authoritative check and is reused rather than
 * re-implemented: it already refuses `javascript:`, `data:`, control characters
 * and anything that does not parse, and it already permits `/relative`,
 * `#fragment`, `https:` and `mailto:`. The Global Block service used to carry
 * its OWN regex that accepted `http://`, which is the divergence this closes.
 *
 * ONE RULE IS ADDED ON TOP, and only for new or edited values: an external
 * destination must be `https:`. A plaintext `http://` CTA on an HTTPS page is a
 * mixed-content downgrade and browsers increasingly refuse it outright.
 *
 * Protocol-relative `//host/path` is refused as a side effect that is worth
 * stating: it starts with `/`, so it reads as internal, but a browser resolves
 * it as external. `isSafeHref` admits it; this does not.
 */
export function isSafeCtaHref(href: unknown): href is string {
  if (typeof href !== 'string') return false;
  const raw = href.trim();
  if (!raw) return false;
  // Protocol-relative: looks internal, behaves external.
  if (raw.startsWith('//')) return false;
  if (!isSafeHref(raw)) return false;
  if (raw.startsWith('/') || raw.startsWith('#')) return true;
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Whether a destination leaves this site, which decides `target`/`rel` handling. */
export function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href.trim()) || href.trim().startsWith('mailto:');
}

/* ── The schema ─────────────────────────────────────────────────── */

/**
 * `.strict()`, unlike the article blocks around it.
 *
 * Article blocks keep `.passthrough()` because stored articles predate any real
 * validation and may carry fields the schema does not model; stripping them
 * would be silent data loss. A CTA has no such history — it is introduced here
 * — so no stored CTA can carry an unknown key, and refusing one keeps the
 * stored shape exactly as modelled.
 */
export const ctaSchema = z.object({
  label: z.string().trim().min(1).max(80),
  href: z.string().refine(isSafeCtaHref, 'Use an https:// address, an internal /path, or a #fragment'),
  style: z.enum(CTA_STYLES).optional(),
  size: z.enum(CTA_SIZES).optional(),
  icon: z.enum(CTA_ICONS).optional(),
  /** Opens in a new tab. Honoured as given — D01 forbids forcing it. */
  newTab: z.boolean().optional(),
  rel: z.enum(CTA_RELS).optional(),
  /** Overrides the accessible name when the visible label is not enough on its own. */
  ariaLabel: z.string().trim().max(160).optional(),
}).strict();

export type Cta = z.infer<typeof ctaSchema>;

/* ── Operator-chosen colour ─────────────────────────────────────── */

/**
 * SIX HEX DIGITS, and nothing else. This is the security boundary for every
 * colour an operator picks anywhere on the site.
 *
 * The value reaches the DOM as a CSS custom property, so the question is not
 * "is this a nice colour" but "can this string close a declaration and open
 * something else". `#RRGGBB` cannot: it admits no parentheses, no `url(`, no
 * semicolon, no whitespace and no keyword. Named colours, `rgb()`, `hsl()`,
 * gradients and `var()` are all refused for that reason, not for taste.
 *
 * It lives HERE, beside the button it colours, because both the promotional
 * banner's buttons and the Editorial Hero's buttons need it. One regular
 * expression means one place to be right.
 */
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const hexColorSchema = z
  .string()
  .trim()
  .regex(HEX_COLOR, 'Use a six-digit hex colour such as #D4A757');

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value.trim());
}

/**
 * The two optional colour overrides a button may carry.
 *
 * Declared as a fragment so `promoCtaSchema` and `heroActionSchema` extend the
 * SAME pair rather than each declaring its own `bg`/`fg`.
 */
export const ctaColorFields = {
  bg: hexColorSchema.optional(),
  fg: hexColorSchema.optional(),
} as const;

/**
 * How many buttons one group may hold.
 *
 * Four is the point at which a row stops reading as a choice and starts
 * reading as navigation. It is a cap per GROUP, not per block: a rich Global
 * Block may hold several `ctaGroup` nodes between its paragraphs, so the limit
 * shapes each row without limiting the page.
 */
export const MAX_CTAS_PER_GROUP = 4;

export const ctaGroupSchema = z.object({
  type: z.literal('ctaGroup'),
  buttons: z.array(ctaSchema).min(1).max(MAX_CTAS_PER_GROUP),
  align: z.enum(CTA_ALIGNMENTS).optional(),
  /** Each button spans the row. Useful on mobile-first promotional blocks. */
  fullWidth: z.boolean().optional(),
}).passthrough();

export type CtaGroupBlock = z.infer<typeof ctaGroupSchema>;

/** A starting payload for a newly inserted group — one button, nothing assumed. */
export function emptyCtaGroup(): CtaGroupBlock {
  return { type: 'ctaGroup', buttons: [{ label: 'Button', href: '/' }] };
}

/* ── Legacy adapter ─────────────────────────────────────────────── */

/**
 * GB-02.01 — the single `ctaLabel`/`ctaUrl` pair a legacy Global Block carries,
 * expressed as the one-button group it has always effectively been.
 *
 * Returns `null` rather than an empty group when either half is missing, which
 * is the pre-GB-02 rendering rule: `GlobalBlockRenderer` drew the anchor only
 * when `ctaUrl` was present.
 *
 * `isSafeCtaHref` is NOT applied here. A legacy row may hold an `http://`
 * destination that the old validator accepted, and silently dropping a live
 * promotional link on first render would be a worse outcome than displaying it
 * exactly as it displays today. Such rows are REPORTED to the administrator by
 * `auditLegacyCtaUrls` instead, and the stricter rule applies the moment the
 * block is next edited.
 */
export function legacyCtaToGroup(
  ctaLabel: string | null | undefined,
  ctaUrl: string | null | undefined,
  fallbackLabel = 'Learn more',
): CtaGroupBlock | null {
  const href = (ctaUrl ?? '').trim();
  if (!href) return null;
  return {
    type: 'ctaGroup',
    buttons: [{ label: (ctaLabel ?? '').trim() || fallbackLabel, href }],
  };
}
