import { z } from 'zod';
import {
  ctaSchema, ctaColorFields, isSafeCtaHref, isHexColor,
  CTA_ICONS, CTA_STYLES, CTA_SIZES, CTA_RELS,
  type Cta, type CtaIcon,
} from '../content/ctaSchema';

/**
 * MON-02 — the Editorial Hero's optional INFORMATION & ACTION PANEL, declared
 * once for the editor, the validator and the renderer.
 *
 * WHERE THIS LIVES AND WHY. `lib/cms/sectionRegistry.ts` carries no
 * `server-only` marker precisely so that the Page Builder's property panel
 * (a client component) and `pageLayoutService` (server-only) can share one
 * contract. This module sits beside it for the same reason: the panel's shape
 * is validated server-side on save, read by a component rendered through a
 * client boundary, and edited in the browser. Three copies of "what an
 * information item is" is how a form comes to accept something the server then
 * rejects.
 *
 * WHY IT IS STORED IN THE EXISTING SLOT PROPS AND NEEDS NO MIGRATION. A page
 * layout's sections already live in `PageLayout.draftSections` /
 * `publishedSections` as JSON, and a slot's `props` is already
 * `Record<string, unknown>`. Two optional array-valued properties are therefore
 * additive: a layout stored before MON-02 has neither key, every reader below
 * resolves an absent key to empty, and the panel is OFF by default — so no
 * existing homepage changes appearance.
 *
 * NOTHING EVENT-SPECIFIC IS ENCODED HERE. "Event dates", "nightly start time",
 * a venue and a broadcaster are values an administrator types. This file only
 * says what an item and a button may be, which is what lets the same hero serve
 * a rodeo final, a concert series or an ordinary feature with no source change.
 */

/* ── Information items ──────────────────────────────────────────── */

/**
 * The approved icon set, which is the CTA catalogue — not a second list.
 *
 * `ctaSchema`'s `CTA_ICONS` is already a closed record of inline SVG paths with
 * a renderer that cannot be made to emit markup from a stored string. A
 * separate hero-only catalogue would be a second set of glyphs to keep in step
 * and a second place to get the "no editor-supplied markup" rule wrong.
 */
export const HERO_INFO_ICONS = CTA_ICONS;
export type HeroInfoIcon = CtaIcon;

/**
 * `.strict()`, unlike the article blocks elsewhere in the project.
 *
 * The asymmetry is the one `ctaSchema` documents: article blocks are
 * permissive because stored articles predate validation and may carry unmodelled
 * fields. An information item has no such history — it is introduced here — so
 * no stored item can legitimately carry an unknown key, and refusing one keeps
 * the stored shape exactly as modelled.
 */
export const heroInfoItemSchema = z.object({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(120),
  icon: z.enum(HERO_INFO_ICONS).optional(),
}).strict();

export type HeroInfoItem = z.infer<typeof heroInfoItemSchema>;

/**
 * Four compact items, as §10 specifies.
 *
 * Four is also what the two-column grid can show without the panel becoming a
 * table: beyond that the cells stop reading as "two facts at a glance", which
 * is the whole purpose of the panel.
 */
export const MAX_HERO_INFO_ITEMS = 4;
export const heroInfoItemsSchema = z.array(heroInfoItemSchema).max(MAX_HERO_INFO_ITEMS);

/* ── Custom actions ─────────────────────────────────────────────── */

/**
 * A hero action is a CTA plus an on/off switch.
 *
 * It EXTENDS the shared `ctaSchema` rather than redeclaring its fields, so the
 * label cap, the URL-safety rule, the icon catalogue, the new-tab honouring and
 * the `rel` vocabulary are the project's single definitions of those things.
 * `enabled` is the one addition: §10 asks for a per-button enable/disable, and
 * expressing "configured but off" as a flag preserves the operator's URL and
 * label instead of making them retype it to turn the button back on.
 *
 * ABSENT `enabled` MEANS ON. A button an operator added and never touched is a
 * button they want; defaulting to off would have made the control appear
 * broken.
 */
export const heroActionSchema = ctaSchema.extend({
  enabled: z.boolean().optional(),
  /**
   * MON-05 — the SAME two colour overrides the promotional banner's buttons
   * take, from the same `ctaColorFields` fragment and the same six-digit hex
   * gate. The hero's panel can now be given a crimson accent, and a gold-only
   * button row under a crimson panel is not a design, it is an oversight.
   */
  ...ctaColorFields,
});

export type HeroAction = z.infer<typeof heroActionSchema>;

/** What the renderer receives: a CTA plus its optional colours. */
export type HeroActionRendered = Cta & { bg?: string; fg?: string };

/** Two buttons, as §10 specifies: a primary action and one alternative. */
export const MAX_HERO_ACTIONS = 2;
export const heroActionsSchema = z.array(heroActionSchema).max(MAX_HERO_ACTIONS);

/* ── Presentation vocabularies ──────────────────────────────────── */

/**
 * Vertical placement of the hero's whole content stack.
 *
 * `''` is "not configured" and resolves to the hero's EXISTING behaviour, which
 * is bottom-aligned (`justify-end`). That is what makes the property safe to
 * add to layouts that are already stored: an absent value renders the hero
 * exactly as it renders today.
 */
export const HERO_CONTENT_ALIGNS = ['top', 'center', 'bottom'] as const;
export type HeroContentAlign = (typeof HERO_CONTENT_ALIGNS)[number];

export const HERO_PANEL_LAYOUTS = ['two-column', 'stacked'] as const;
export type HeroPanelLayout = (typeof HERO_PANEL_LAYOUTS)[number];

/** Translucent is the default: an elegant frosted plate over the hero image. */
export const HERO_PANEL_SURFACES = ['translucent', 'ink', 'outline'] as const;
export type HeroPanelSurface = (typeof HERO_PANEL_SURFACES)[number];

export const HERO_PANEL_ACCENTS = ['left', 'top', 'none'] as const;
export type HeroPanelAccent = (typeof HERO_PANEL_ACCENTS)[number];

/**
 * MON-05 — the accent's COLOUR, as a closed vocabulary rather than free hex.
 *
 * The panel's edge is a structural brand mark, not per-item decoration: three
 * named choices keep every hero on the site recognisably the same product,
 * where an open colour well would let one page's panel stop looking like the
 * rest. Gold is the existing default and stays the default, so a hero stored
 * before MON-05 renders exactly as it did.
 *
 * Crimson is `#B3122B`, the broadcast-rail red already used across the site's
 * live-event surfaces; white is for a photograph with warm highlights that gold
 * disappears into.
 */
export const HERO_PANEL_ACCENT_COLORS = ['gold', 'crimson', 'white'] as const;
export type HeroPanelAccentColor = (typeof HERO_PANEL_ACCENT_COLORS)[number];

export const HERO_ACCENT_HEX: Record<HeroPanelAccentColor, string> = {
  gold: '#D4A757',
  crimson: '#B3122B',
  white: '#F5F2EC',
};

export const HERO_PANEL_SPACINGS = ['compact', 'normal'] as const;
export type HeroPanelSpacing = (typeof HERO_PANEL_SPACINGS)[number];

export const HERO_CTA_ALIGNS = ['left', 'center', 'right'] as const;
export type HeroCtaAlign = (typeof HERO_CTA_ALIGNS)[number];

/* ── Readers ────────────────────────────────────────────────────── */

/**
 * Read stored information items, dropping anything unusable.
 *
 * SAFE-BY-DEFAULT, not strict-by-default. A stored layout is read on every page
 * render, and one malformed item must not blank the homepage's hero — so each
 * item is parsed on its own and a failing one is omitted. The SAVE path is the
 * strict one (`validateOneProp` refuses the whole property), which is where an
 * operator can still be told what is wrong.
 *
 * Accepts a JSON string as well as an array: that is the same dual shape
 * `featured` and `multiselect` already tolerate, because the Builder's API path
 * may serialise a property on the way in.
 */
export function readHeroInfoItems(raw: unknown): HeroInfoItem[] {
  const arr = toArray(raw);
  const out: HeroInfoItem[] = [];
  for (const candidate of arr) {
    const parsed = heroInfoItemSchema.safeParse(candidate);
    if (parsed.success) out.push(parsed.data);
    if (out.length >= MAX_HERO_INFO_ITEMS) break;
  }
  return out;
}

/**
 * Read stored hero actions, keeping only ENABLED buttons with a safe
 * destination.
 *
 * The href is re-checked here even though `ctaSchema` checked it on save, and
 * `CtaButton` checks it a third time at render. That is deliberate repetition:
 * storage is not the only way data arrives in a database, and a promotional
 * button is exactly the kind of value worth refusing three times.
 */
export function readHeroActions(raw: unknown): HeroActionRendered[] {
  const arr = toArray(raw);
  const out: HeroActionRendered[] = [];
  for (const candidate of arr) {
    /*
      THE COLOURS ARE SEPARATED FROM THE BUTTON BEFORE PARSING, deliberately.

      `heroActionSchema` is strict, so a stored `bg` of "red" would fail the
      whole row and the operator's working link would vanish from the hero
      because of a presentation value. Losing a link to a bad colour is a worse
      outcome than rendering it in the preset style, so the link is parsed on
      its own and each colour is admitted only if it passes `isHexColor` —
      exactly the gate the save path applies, applied again here because
      storage is not the only way data arrives in a database.

      This is not a relaxation: a colour that fails is DISCARDED, never
      rendered, and the save path still refuses it outright with a message.
    */
    const raw = (candidate ?? {}) as Record<string, unknown>;
    const { bg, fg, ...withoutColors } = raw;
    const parsed = heroActionSchema.safeParse(withoutColors);
    if (!parsed.success) continue;
    const { enabled, ...cta } = parsed.data;
    if (enabled === false) continue;
    if (!isSafeCtaHref(cta.href)) continue;
    const action: HeroActionRendered = { ...cta };
    if (isHexColor(bg)) action.bg = bg.trim();
    if (isHexColor(fg)) action.fg = fg.trim();
    out.push(action);
    if (out.length >= MAX_HERO_ACTIONS) break;
  }
  return out;
}

/**
 * The EDITOR's reader for action buttons: keeps HALF-FINISHED rows.
 *
 * MON-03A ISSUE 02 — this used to parse each candidate with
 * `heroActionSchema` and drop whatever failed. That schema requires a label of
 * at least one character and a safe `href`, which a button the operator has
 * just added has neither of. The consequences were exactly what the owner hit:
 *
 *   1. "Add a button" wrote `{ label: '', href: '' }` into the slot's props.
 *   2. This reader parsed that row, failed, and dropped it — so the panel
 *      rendered "No buttons yet" and offered NO label or URL field to fill in.
 *   3. The invalid row was still in `props.heroActions`, so saving the layout
 *      reached the server and `validateOneProp` refused the whole property:
 *      `button 0.label is invalid: Too small: ...`.
 *   4. Because the row was invisible, "Remove" could not reach it, and the
 *      operator could not save ANY unrelated hero edit again.
 *
 * It now mirrors `readHeroInfoItemDrafts`: parse LOOSELY, coerce each field to
 * something the controls can bind to, and never drop a row. Validation still
 * happens — strictly — at save time on the server and again in
 * `readHeroActions` before anything is rendered. The form's job is to let an
 * operator type; the renderer's job is to refuse what is not publishable.
 */
export function readHeroActionDrafts(raw: unknown): HeroAction[] {
  const arr = toArray(raw);
  const out: HeroAction[] = [];
  for (const candidate of arr.slice(0, MAX_HERO_ACTIONS)) {
    const o = (candidate ?? {}) as Record<string, unknown>;
    const draft: HeroAction = {
      label: typeof o.label === 'string' ? o.label : '',
      href: typeof o.href === 'string' ? o.href : '',
    };
    if (typeof o.enabled === 'boolean') draft.enabled = o.enabled;
    if (typeof o.style === 'string' && (CTA_STYLES as readonly string[]).includes(o.style)) {
      draft.style = o.style as HeroAction['style'];
    }
    if (typeof o.size === 'string' && (CTA_SIZES as readonly string[]).includes(o.size)) {
      draft.size = o.size as HeroAction['size'];
    }
    if (typeof o.icon === 'string' && (CTA_ICONS as readonly string[]).includes(o.icon)) {
      draft.icon = o.icon as HeroAction['icon'];
    }
    if (typeof o.rel === 'string' && (CTA_RELS as readonly string[]).includes(o.rel)) {
      draft.rel = o.rel as HeroAction['rel'];
    }
    if (typeof o.newTab === 'boolean') draft.newTab = o.newTab;
    if (typeof o.ariaLabel === 'string') draft.ariaLabel = o.ariaLabel;
    /*
      A half-typed colour (`#B31`) is kept in the DRAFT so the operator's
      keystrokes are not eaten mid-entry; the editor only COMMITS a complete
      one, and the server refuses anything that is not six hex digits.
    */
    if (typeof o.bg === 'string' && o.bg.trim() !== '') draft.bg = o.bg;
    if (typeof o.fg === 'string' && o.fg.trim() !== '') draft.fg = o.fg;
    out.push(draft);
  }
  return out;
}

/**
 * Is this row an EMPTY SLOT rather than an unfinished button?
 *
 * A row with neither a label nor a destination carries no intent at all: it is
 * what "Add a button" leaves behind before anything is typed, and what remains
 * if an operator clears both fields. Treating it as "no button" — rather than
 * as an invalid one — is what makes "zero custom buttons" a reachable, valid
 * configuration from inside the form.
 *
 * A row with ONE of the two filled in IS an unfinished button, and must still
 * be reported field by field rather than silently discarded.
 */
export function isBlankHeroAction(candidate: unknown): boolean {
  const o = (candidate ?? {}) as Record<string, unknown>;
  const label = typeof o.label === 'string' ? o.label.trim() : '';
  const href = typeof o.href === 'string' ? o.href.trim() : '';
  return label === '' && href === '';
}

function toArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Whether the information panel has anything at all to draw.
 *
 * The enable switch is necessary but not sufficient: a panel that is switched
 * on with no items, no venue row and no buttons would render an empty plate
 * over the hero image. Asking this one question in one place is what keeps the
 * renderer and the editor's own guidance consistent.
 */
export function heroPanelHasContent(
  items: readonly HeroInfoItem[],
  rowValue: string,
  actions: readonly Cta[],
): boolean {
  return items.length > 0 || rowValue.trim().length > 0 || actions.length > 0;
}
