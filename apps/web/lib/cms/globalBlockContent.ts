import { z } from 'zod';
import { globalBlockBodySchema, type ValidatedGlobalBlockBody } from '../content/articleBlockSchema';
import { legacyCtaToGroup } from '../content/ctaSchema';

/**
 * GB-02 — what a Global Block's content and placements ARE, independent of how
 * they are stored or who is asking.
 *
 * No `server-only` marker: the admin editor validates the same shapes in the
 * browser that the service validates on the server, from this one file. A
 * second copy for the client is how a form comes to accept something the
 * service then rejects.
 */

/* ── Placements ─────────────────────────────────────────────────── */

/**
 * Every position a Global Block may occupy.
 *
 * THE FIRST SEVEN ARE PRE-EXISTING AND KEEP THEIR EXACT KEYS, so no stored
 * `placements` value changes meaning. Three of them — `rodeo-hub-top`,
 * `event-detail`, `edition-detail` — were offered in the admin UI and fetched
 * by nothing: an administrator could tick them, save successfully, and the
 * block rendered nowhere. GB-02.06 / owner decision D03 wires them rather than
 * withdrawing them.
 *
 * The rest are new and follow one naming rule: `<page family>-<position>`.
 */
export const ALLOWED_PLACEMENTS = [
  // Pre-existing, already rendered.
  'homepage-top', 'homepage-bottom',
  'article-end',
  'footer-top',
  // Pre-existing, DECLARED BUT NEVER RENDERED before GB-02 (D03).
  'rodeo-hub-top',
  'event-detail',
  'edition-detail',
  // GB-02 additions.
  'article-top',
  'section-top', 'section-bottom',
  'category-top', 'category-bottom',
  'subcategory-top', 'subcategory-bottom',
  'discipline-top', 'discipline-bottom',
  'info-page-end',
  /**
   * MON-01 — the PROMOTIONAL ANNOUNCEMENT slot, immediately below the public
   * masthead and navigation and before the main content of the page.
   *
   * It is a placement rather than a separate advertising module because
   * everything that makes a promotion safe to run — draft/published isolation,
   * the schedule window, enable/disable, archiving, the publication record —
   * already belongs to a Global Block, and §3 asks for the existing system to
   * be extended rather than duplicated.
   *
   * ONE placement covers all three targeting modes §3 requires. `all` is
   * sitewide; `specific` with `page-path` targets is selected-pages, and
   * homepage-only is the single target `/`. A second homepage-specific
   * placement key would have been a second way to say the same thing and the
   * one reliable way to render the banner twice.
   */
  'site-promo',
  /**
   * MON-01-PRO — INSIDE the article, near the middle of the content.
   *
   * It is a placement and not a new feature for the same reason `site-promo`
   * is: scheduling, enable/disable, draft isolation, archiving and targeting
   * already belong to a Global Block, and the requirement asks explicitly for
   * the existing renderer and targeting to be reused rather than duplicated.
   *
   * It targets ARTICLES, exactly like `article-top` and `article-end`, so "all
   * articles" and "these articles" already mean what they mean everywhere else.
   * WHERE inside the article it lands is the one genuinely new question, and it
   * is answered by `insert` on the rule below rather than by three more
   * placement keys — because "after 3 paragraphs" and "after 2 sections" are
   * the same placement with a different offset, and three keys would have been
   * three ways to render two banners in one article.
   */
  'article-mid',
] as const;
export type GlobalBlockPlacement = (typeof ALLOWED_PLACEMENTS)[number];

/**
 * The kind of entity a `specific` placement may name.
 *
 * Each value is a MANAGED identifier — a `Category.id`, `Subcategory.id`,
 * `Discipline.id`, `Article.id`, `RodeoHub.id`, `RodeoEvent.id`,
 * `RodeoEdition.id`, `InfoPage.slug` — never a slug an editor types, except for
 * info pages and section landings, which are addressed by their stable key in
 * the application itself. Using ids is what makes a placement survive a rename:
 * HOME-01 found a section emptied by exactly that, through a name-keyed lookup.
 */
export const TARGET_ENTITY_TYPES = [
  'category', 'subcategory', 'discipline', 'article',
  'rodeo-hub', 'rodeo-event', 'rodeo-edition', 'info-page', 'section',
  /**
   * MON-01 — a PUBLIC PATH, for a placement that is rendered by the shared
   * public layout rather than by one page's own route.
   *
   * It is the one target type whose `entityId` is not a managed row id, and
   * that is a consequence of where the promotional slot lives: the layout above
   * every public page has no single entity to be the id of. A path is the only
   * identifier such a slot can match on.
   *
   * It is still not free text in the admin — the editor picks from
   * `listLinkTargets()`, the same catalogue of real routes the navigation
   * editor uses, so a path that 404s cannot be assigned. And it is normalised
   * on both sides by `normalizePagePath`, so `/venues`, `/venues/` and
   * `/Venues/` are one target rather than three near-misses.
   */
  'page-path',
] as const;
export type TargetEntityType = (typeof TARGET_ENTITY_TYPES)[number];

/**
 * Which entity types a placement may target.
 *
 * This is the compatibility rule GB-02.06 asks for: assigning an article id to
 * a `category-top` placement is a configuration error, not a narrower
 * placement, and it is refused at the service boundary rather than silently
 * never matching. Placements with no entry take no targets at all — the
 * homepage and the footer are single pages, so `specific` is meaningless there.
 */
export const PLACEMENT_TARGETS: Partial<Record<GlobalBlockPlacement, readonly TargetEntityType[]>> = {
  'article-top': ['article'],
  'article-mid': ['article'],
  'article-end': ['article'],
  'section-top': ['section'],
  'section-bottom': ['section'],
  'category-top': ['category'],
  'category-bottom': ['category'],
  'subcategory-top': ['subcategory'],
  'subcategory-bottom': ['subcategory'],
  'discipline-top': ['discipline'],
  'discipline-bottom': ['discipline'],
  'rodeo-hub-top': ['rodeo-hub'],
  'event-detail': ['rodeo-event'],
  'edition-detail': ['rodeo-edition'],
  'info-page-end': ['info-page'],
  'site-promo': ['page-path'],
};

/**
 * MON-01 — an editor-facing label for a placement whose key does not explain
 * itself.
 *
 * Only placements that need one have an entry; everything else falls back to
 * its key, which is what the admin already displayed. The map exists because
 * `site-promo` is the first placement whose position ("below the navigation, on
 * every public page") is not derivable from a `<family>-<position>` key, and an
 * operator choosing it from a list of twenty needs to know that before they
 * publish a sitewide band.
 */
export const PLACEMENT_LABELS: Partial<Record<GlobalBlockPlacement, string>> = {
  'site-promo': 'site-promo — promotional banner below the navigation',
};

export function placementLabel(placement: string): string {
  return PLACEMENT_LABELS[placement as GlobalBlockPlacement] ?? placement;
}

/* ── MON-01-PRO §11: placements as an operator reads them ────────── */

/**
 * A HUMAN NAME and a sentence for every placement, plus the group it belongs
 * to — so the admin can stop printing `subcategory-bottom` at someone and
 * asking them to infer where their promotion will appear.
 *
 * THE KEYS ARE UNCHANGED AND THIS IS DISPLAY ONLY. §11 requires the stored
 * identifiers and the targeting semantics to be preserved exactly; nothing here
 * is written to the database, nothing is renamed, and a placement missing from
 * this table still works — `placementDisplay` falls back to its key, which is
 * what the admin showed before. Adding a placement without touching this file
 * therefore degrades to the old behaviour rather than breaking.
 *
 * The nine names §11 lists verbatim are used verbatim. The rest follow the same
 * pattern, because half a list translated is harder to read than none of it.
 *
 * `reach` is the one piece of information an operator choosing a placement for
 * a PROMOTIONAL BANNER actually needs, and the one the previous UI never gave
 * them: whether the banner becomes a sitewide band under the navigation, a
 * block inside one page region, or a card inside the article text. Every
 * placement renders a promotional banner — they all go through the same
 * `GlobalBlockShell` — so there is no such thing as an unsupported placement
 * here, and claiming otherwise would have been a false warning.
 */
export interface PlacementInfo {
  label: string;
  group: string;
  description: string;
  reach: 'sitewide' | 'page-region' | 'in-article';
}

export const PLACEMENT_INFO: Record<GlobalBlockPlacement, PlacementInfo> = {
  'site-promo': {
    label: 'Below Navigation',
    group: 'Site-wide',
    description: 'Directly under the masthead on every public page, above the page content. The only placement that produces a site-wide promotional band.',
    reach: 'sitewide',
  },
  'footer-top': {
    label: 'Above the Footer',
    group: 'Site-wide',
    description: 'The last thing on every public page, immediately above the footer.',
    reach: 'sitewide',
  },
  'homepage-top': {
    label: 'Homepage Top',
    group: 'Homepage',
    description: 'At the top of the homepage, above the editorial hero.',
    reach: 'page-region',
  },
  'homepage-bottom': {
    label: 'Homepage Bottom',
    group: 'Homepage',
    description: 'At the foot of the homepage, after the last editorial section.',
    reach: 'page-region',
  },
  'article-top': {
    label: 'Start of Articles',
    group: 'Articles',
    description: 'Above the headline of an article, before the reading column begins.',
    reach: 'page-region',
  },
  'article-mid': {
    label: 'Inside Article — Mid Content',
    group: 'Articles',
    description: 'Inside the article text, at a safe boundary between blocks. Choose the middle of the article, a paragraph count, or a section count.',
    reach: 'in-article',
  },
  'article-end': {
    label: 'End of Articles',
    group: 'Articles',
    description: 'After the article body, above the disclosure and author card.',
    reach: 'page-region',
  },
  'section-top': {
    label: 'Section Page Top',
    group: 'Sections & categories',
    description: 'At the top of a section landing page.',
    reach: 'page-region',
  },
  'section-bottom': {
    label: 'Section Page Bottom',
    group: 'Sections & categories',
    description: 'At the foot of a section landing page.',
    reach: 'page-region',
  },
  'category-top': {
    label: 'Category Page Top',
    group: 'Sections & categories',
    description: 'At the top of a category archive.',
    reach: 'page-region',
  },
  'category-bottom': {
    label: 'Category Page Bottom',
    group: 'Sections & categories',
    description: 'At the foot of a category archive.',
    reach: 'page-region',
  },
  'subcategory-top': {
    label: 'Subcategory Page Top',
    group: 'Sections & categories',
    description: 'At the top of a subcategory archive.',
    reach: 'page-region',
  },
  'subcategory-bottom': {
    label: 'Subcategory Page Bottom',
    group: 'Sections & categories',
    description: 'At the foot of a subcategory archive.',
    reach: 'page-region',
  },
  'discipline-top': {
    label: 'Discipline Page Top',
    group: 'Rodeo',
    description: 'At the top of a discipline guide.',
    reach: 'page-region',
  },
  'discipline-bottom': {
    label: 'Discipline Page Bottom',
    group: 'Rodeo',
    description: 'At the foot of a discipline guide.',
    reach: 'page-region',
  },
  'rodeo-hub-top': {
    label: 'Rodeo Hub Top',
    group: 'Rodeo',
    description: 'At the top of a rodeo hub page.',
    reach: 'page-region',
  },
  'event-detail': {
    label: 'Rodeo Event Pages',
    group: 'Rodeo',
    description: 'Inside a rodeo event page.',
    reach: 'page-region',
  },
  'edition-detail': {
    label: 'Event Edition Pages',
    group: 'Rodeo',
    description: 'Inside a specific edition of a rodeo event.',
    reach: 'page-region',
  },
  'info-page-end': {
    label: 'Information Page Bottom',
    group: 'Information pages',
    description: 'At the foot of an information page.',
    reach: 'page-region',
  },
};

/** The groups, in the order an operator should read them. */
export const PLACEMENT_GROUP_ORDER = [
  'Site-wide', 'Homepage', 'Articles', 'Sections & categories', 'Rodeo', 'Information pages',
] as const;

/** The human name, falling back to the stored key for an unlisted placement. */
export function placementDisplay(placement: string): string {
  return PLACEMENT_INFO[placement as GlobalBlockPlacement]?.label ?? placement;
}

export function placementInfo(placement: string): PlacementInfo | null {
  return PLACEMENT_INFO[placement as GlobalBlockPlacement] ?? null;
}

/** Whether a placement supports naming individual pages at all. */
export function placementAcceptsTargets(placement: string): boolean {
  return (PLACEMENT_TARGETS[placement as GlobalBlockPlacement] ?? []).length > 0;
}

const targetSchema = z.object({
  entityType: z.enum(TARGET_ENTITY_TYPES),
  entityId: z.string().trim().min(1).max(200),
  /** Display name captured at assignment time, for the admin list only. */
  label: z.string().trim().max(200).optional(),
}).strict();

/**
 * One placement rule.
 *
 * `mode` is the whole of owner decision D02. `all` is the pre-GB-02 behaviour —
 * every page of that family — and stays the default, so a legacy placement key
 * promoted to a rule means exactly what it meant before. `specific` restricts
 * it to the named entities, and a `specific` rule with no targets matches
 * NOTHING: an unfinished assignment must not silently become site-wide.
 */
/**
 * MON-01-PRO — WHERE inside the article text an `article-mid` rule lands.
 *
 * `middle` is the default and needs no number: it is the requirement's "insert
 * the banner near the middle of the article". The other two take a count, and
 * the count is a COUNT OF CONTENT, not an index into an array — "after 3
 * paragraphs" means after the third paragraph an author wrote, so headings,
 * images and tables in between do not shift it.
 *
 * `n` is optional even for the counted modes, because an operator who picks
 * "after N paragraphs" and has not yet typed N must not have their rule
 * refused mid-edit; an absent count falls back to the middle, which is the
 * safe reading of an unfinished choice and never a surprise insertion at
 * position zero.
 */
export const MID_INSERT_MODES = ['middle', 'paragraphs', 'sections'] as const;
export type MidInsertMode = (typeof MID_INSERT_MODES)[number];

export const midInsertSchema = z.object({
  at: z.enum(MID_INSERT_MODES).default('middle'),
  n: z.number().int().min(1).max(50).optional(),
}).strict();

export type MidInsert = z.infer<typeof midInsertSchema>;

export const placementRuleSchema = z.object({
  placement: z.enum(ALLOWED_PLACEMENTS),
  mode: z.enum(['all', 'specific']).default('all'),
  targets: z.array(targetSchema).max(50).default([]),
  /**
   * Only meaningful for `article-mid`. Normalised away for every other
   * placement by `validatePlacementRules`, so a stored rule can never carry an
   * insertion point the renderer would have to ignore — the same rule that
   * already forces a non-targetable placement to `all` with no targets.
   */
  insert: midInsertSchema.optional(),
}).strict();

export type PlacementRule = z.infer<typeof placementRuleSchema>;
export const placementRulesSchema = z.array(placementRuleSchema).max(40);

/**
 * Validate placement rules and refuse an incompatible target type.
 *
 * Returns the rules normalised: a placement that cannot take targets is forced
 * to `all` with none, so a stored rule can never carry targeting the renderer
 * would have to ignore.
 */
export function validatePlacementRules(raw: unknown): PlacementRule[] {
  const rules = placementRulesSchema.parse(raw ?? []);
  const seen = new Set<string>();
  return rules.map((rule) => {
    if (seen.has(rule.placement)) {
      throw new Error(`Placement "${rule.placement}" is listed more than once.`);
    }
    seen.add(rule.placement);

    /**
     * An insertion point belongs to `article-mid` and nowhere else.
     *
     * Dropped rather than refused: an operator who configured "after 3
     * paragraphs" and then changed the placement to `article-end` has made a
     * reasonable edit, and refusing to save it would be unhelpful. What must
     * not happen is the value surviving on a rule nothing reads.
     */
    const insert = rule.placement === 'article-mid'
      ? (rule.insert ?? { at: 'middle' as const })
      : undefined;

    const allowed = PLACEMENT_TARGETS[rule.placement] ?? [];
    if (allowed.length === 0) {
      return { placement: rule.placement, mode: 'all' as const, targets: [], ...(insert ? { insert } : {}) };
    }

    for (const t of rule.targets) {
      if (!allowed.includes(t.entityType)) {
        throw new Error(
          `Placement "${rule.placement}" cannot target a ${t.entityType}. It accepts: ${allowed.join(', ')}.`,
        );
      }
    }
    if (!insert) {
      if (!rule.insert) return rule;
      const { insert: _dropped, ...rest } = rule;
      return rest;
    }
    return { ...rule, insert };
  });
}

/**
 * Whether a rule applies to the page currently rendering.
 *
 * `all` matches the family. `specific` matches only when the page's own entity
 * id is listed — and matches nothing when the list is empty, which is the
 * deliberate reading of an assignment an editor started and did not finish.
 */
export function ruleMatches(rule: PlacementRule, entityId: string | null | undefined): boolean {
  if (rule.mode === 'all') return true;
  if (!entityId) return false;
  return rule.targets.some((t) => t.entityId === entityId);
}

/**
 * MON-01 — one canonical spelling of a public path, for `page-path` targets.
 *
 * `next.config.mjs` sets `trailingSlash: true`, so the site serves `/venues/`
 * while `config/routes.ts` and hand-typed values disagree about the final
 * slash. Comparing raw strings would make "selected pages" silently match
 * nothing for half the routes an editor can pick — the exact class of control
 * that saves successfully and does nothing.
 *
 * Lower-cased, query and fragment dropped, exactly one leading and one
 * trailing slash. The root stays `/`.
 */
export function normalizePagePath(raw: string | null | undefined): string {
  const cut = (raw ?? '').trim().split('?')[0].split('#')[0];
  if (!cut) return '/';
  const lowered = cut.toLowerCase();
  const withLead = lowered.startsWith('/') ? lowered : `/${lowered}`;
  const collapsed = withLead.replace(/\/{2,}/g, '/');
  if (collapsed === '/') return '/';
  return collapsed.endsWith('/') ? collapsed : `${collapsed}/`;
}

/**
 * The normalised paths a `site-promo` rule names, or `null` for "every page".
 *
 * `null` and `[]` mean opposite things and the distinction is load-bearing:
 * `null` is a sitewide rule, an empty array is a `specific` rule whose target
 * list an editor started and did not finish, which matches NOTHING. That is
 * the same reading `ruleMatches` already gives an unfinished assignment.
 */
export function promoPathsOf(rule: PlacementRule): string[] | null {
  if (rule.mode === 'all') return null;
  return rule.targets.map((t) => normalizePagePath(t.entityId));
}

/* ── Public-facing configuration (HOME-03.01) ───────────────────── */

/**
 * The public-facing settings that are NOT content and NOT placements, held as
 * one document so the draft and the published version each have exactly one.
 *
 * WHY ONE DOCUMENT RATHER THAN SEVEN COLUMN PAIRS. GB-02 had already split
 * content and placements; adding `draftType`, `draftMediaUrl`,
 * `draftPriority`, `draftStartsAt` and the rest would have been seven more
 * pairs to keep in step, and every future public setting would add another two.
 * One document means one thing to copy on publish and one thing to compare when
 * asking whether a draft differs from what is live.
 *
 * The PUBLISHED side is not stored here: it stays on the existing scalar
 * columns, which is what every public read already consults and what keeps the
 * schedule filterable in SQL.
 */
export const globalBlockConfigSchema = z.object({
  type: z.enum(['MESSAGE', 'CTA', 'FEATURED_STORY']),
  mediaUrl: z.string().max(500).nullable().default(null),
  mediaAlt: z.string().max(300).nullable().default(null),
  articleId: z.string().uuid().nullable().default(null),
  priority: z.number().int().min(0).max(100).default(0),
  /** ISO strings, because this is JSON — see `buildDraftConfig`. */
  startsAt: z.string().datetime().nullable().default(null),
  endsAt: z.string().datetime().nullable().default(null),
}).strict();

export type GlobalBlockConfig = z.infer<typeof globalBlockConfigSchema>;

/** The shape `draftConfigOf` needs from a stored row. */
export interface GlobalBlockConfigRecordLike {
  type: string;
  mediaUrl: string | null;
  mediaAlt: string | null;
  articleId: string | null;
  priority: number;
  startsAt: Date | null;
  endsAt: Date | null;
  draftConfig?: unknown;
}

/**
 * The DRAFT configuration: the stored document, or the live scalar values when
 * there is none.
 *
 * The fallback is what makes this safe to add to a database full of rows that
 * predate it. A legacy block and an untouched GB-02 block both have a NULL
 * `draftConfig`, and both open in the editor showing exactly what is live —
 * rather than an empty presentation and no schedule, which is what a defaulted
 * column would have shown.
 *
 * An unparseable document falls back the same way: a corrupted draft must not
 * make a block uneditable.
 */
export function draftConfigOf(r: GlobalBlockConfigRecordLike): GlobalBlockConfig {
  const live: GlobalBlockConfig = {
    type: (['MESSAGE', 'CTA', 'FEATURED_STORY'].includes(r.type) ? r.type : 'MESSAGE') as GlobalBlockConfig['type'],
    mediaUrl: r.mediaUrl,
    mediaAlt: r.mediaAlt,
    articleId: r.articleId,
    priority: r.priority,
    startsAt: r.startsAt?.toISOString() ?? null,
    endsAt: r.endsAt?.toISOString() ?? null,
  };
  if (r.draftConfig === null || r.draftConfig === undefined) return live;
  const parsed = globalBlockConfigSchema.safeParse(r.draftConfig);
  return parsed.success ? parsed.data : live;
}

/** The PUBLISHED configuration, which is always the scalar columns. */
export function publishedConfigOf(r: GlobalBlockConfigRecordLike): GlobalBlockConfig {
  return draftConfigOf({ ...r, draftConfig: null });
}

/** Whether the draft's configuration differs from what is published. */
export function configDiffers(r: GlobalBlockConfigRecordLike): boolean {
  return JSON.stringify(draftConfigOf(r)) !== JSON.stringify(publishedConfigOf(r));
}

/* ── Content ────────────────────────────────────────────────────── */

/**
 * A Global Block body: the article block union MINUS `globalBlockRef`.
 *
 * That exclusion is the recursion guard, and it is structural rather than
 * procedural — there is no depth counter and no visited set, because a cycle
 * cannot be expressed. A body containing a reference fails here, at the
 * service boundary, and never reaches storage.
 */
export const globalBlockBodyArraySchema = z.array(globalBlockBodySchema).max(100);

export function validateGlobalBlockBody(raw: unknown): ValidatedGlobalBlockBody[] {
  return globalBlockBodyArraySchema.parse(raw ?? []);
}

/** Safe read of a stored JSON body; anything unparseable reads as empty. */
export function readBody(raw: unknown): ValidatedGlobalBlockBody[] {
  const parsed = globalBlockBodyArraySchema.safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** Safe read of stored placement rules; anything unparseable reads as empty. */
export function readRules(raw: unknown): PlacementRule[] {
  const parsed = placementRulesSchema.safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/* ── Legacy compatibility ───────────────────────────────────────── */

/**
 * GB-02.01 / GB-02.07 — THE BACKWARD-COMPATIBILITY RULE, in one place.
 *
 * A row written before GB-02 has a NULL `publishedBody`, a NULL
 * `publishedPlacements` and a NULL `publishedAt`. Reading those three NULLs as
 * "never published" would blank every live Global Block on the site the moment
 * this deploys, which is the failure mode §11 warns against explicitly.
 *
 * So the rule is:
 *
 *   publishedBody IS NULL  ->  LEGACY ROW.
 *                              Its published content is the old `content`
 *                              string plus the old `ctaLabel`/`ctaUrl` pair,
 *                              its published placements are the old flat
 *                              `placements` array, and it counts as published
 *                              if and only if `enabled` — which is exactly how
 *                              it behaved yesterday.
 *
 *   publishedBody IS NOT NULL -> MANAGED ROW.
 *                              Published content and placements come from the
 *                              new columns, and `publishedAt` records when.
 *
 * The legacy string is converted to a single `paragraph` block rather than
 * being rendered through a separate code path, so one renderer draws both and
 * there is no second presentation to keep in step.
 */
export interface PublishedView {
  body: ValidatedGlobalBlockBody[];
  rules: PlacementRule[];
  /**
   * The PUBLISHED content came from the legacy columns.
   *
   * Distinct from `neverManaged` below, and the distinction matters: once an
   * editor saves a draft on a legacy row, that row has been managed but its
   * PUBLISHED content is still the old columns until they press Publish.
   * Conflating the two is how a block shows the wrong badge, or worse, gets its
   * live content read from the wrong place.
   */
  isLegacy: boolean;
  /** True when this block has published content to show at all. */
  hasPublished: boolean;
}

export interface GlobalBlockRecordLike {
  content: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
  placements: string[];
  draftBody?: unknown;
  publishedBody: unknown;
  publishedPlacements: unknown;
  publishedAt: Date | null;
}

/**
 * Whether this row has NEVER been through the GB-02 editor.
 *
 * This, not `publishedView().isLegacy`, is what the admin badge should ask. A
 * block created in the new editor has a `draftBody` and a NULL
 * `publishedBody` until it is first published — which satisfies the
 * published-content test for "legacy" while being nothing of the sort. Showing
 * it as "Legacy block — edit to convert to rich content" told an editor their
 * brand-new rich block was an old plain-text one.
 */
export function isNeverManaged(r: GlobalBlockRecordLike): boolean {
  const noPublished = r.publishedBody === null || r.publishedBody === undefined;
  const noDraft = r.draftBody === null || r.draftBody === undefined;
  return noPublished && noDraft;
}

export function publishedView(r: GlobalBlockRecordLike): PublishedView {
  if (r.publishedBody === null || r.publishedBody === undefined) {
    const body: ValidatedGlobalBlockBody[] = [];
    const text = (r.content ?? '').trim();
    if (text) body.push({ type: 'paragraph', text } as ValidatedGlobalBlockBody);
    const cta = legacyCtaToGroup(r.ctaLabel, r.ctaUrl);
    if (cta) body.push(cta as ValidatedGlobalBlockBody);
    return {
      body,
      // A legacy placement key is an `all`-mode rule: that is what it meant.
      rules: (r.placements ?? [])
        .filter((p): p is GlobalBlockPlacement => (ALLOWED_PLACEMENTS as readonly string[]).includes(p))
        .map((placement) => ({ placement, mode: 'all' as const, targets: [] })),
      isLegacy: true,
      // Legacy rows carry no publication record, so `enabled` is the gate — the
      // caller applies it. Content existing at all is what "hasPublished" means
      // here, and an empty legacy block rendered nothing before GB-02 either.
      hasPublished: body.length > 0,
    };
  }
  return {
    body: readBody(r.publishedBody),
    rules: readRules(r.publishedPlacements),
    isLegacy: false,
    hasPublished: r.publishedAt !== null,
  };
}

/**
 * GB-02.03 — legacy CTA destinations that the pre-GB-02 validator accepted and
 * the new one would not.
 *
 * REPORTED, NEVER REWRITTEN. The old regex allowed `http://`; silently
 * upgrading a stored destination to `https://` could point a live promotional
 * button at a host that does not serve TLS, and silently deleting it would
 * remove a link an editor put there deliberately. Either is a worse outcome
 * than telling the administrator which blocks need attention — which is what
 * this returns.
 */
export function auditLegacyCtaUrl(ctaUrl: string | null | undefined): string | null {
  const u = (ctaUrl ?? '').trim();
  if (!u) return null;
  if (/^http:\/\//i.test(u)) return 'Uses an insecure http:// address. Update it to https:// when you next edit this block.';
  if (u.startsWith('//')) return 'Uses a protocol-relative address. Replace it with a full https:// URL.';
  return null;
}
