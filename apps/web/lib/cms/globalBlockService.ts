import 'server-only';
import { cache } from 'react';
import { z } from 'zod';
import { prisma } from '../db';
import type { Actor } from './guard';
import { audit } from './guard';
import { roleHasPermission } from '../auth/rbac';
import { ServiceError } from './articleService';
import { isSafeCtaHref } from '../content/ctaSchema';
import {
  promoCtas, isHexColor, isSafeMediaUrl,
  stripBlankPromoCtasFromBody, describeIncompletePromoCta,
  describeInvalidPromoClick, promoMediaUrls, promoColorFields,
  findPromoBanner, resolvePromoMedia,
} from '../content/promoBannerSchema';
import { lockGlobalBlockReferences } from './globalBlockIntegrity';
import type { ValidatedGlobalBlockBody } from '../content/articleBlockSchema';
import {
  ALLOWED_PLACEMENTS,
  type GlobalBlockPlacement,
  type PlacementRule,
  validatePlacementRules,
  validateGlobalBlockBody,
  readBody,
  readRules,
  publishedView,
  isNeverManaged,
  draftConfigOf,
  publishedConfigOf,
  configDiffers,
  type GlobalBlockConfig,
  ruleMatches,
  auditLegacyCtaUrl,
  promoPathsOf,
  type MidInsert,
} from './globalBlockContent';
import { resolveResponsiveImages } from '../media/responsiveUrls';
import type { PromoResponsiveSources } from '../content/promoBannerSchema';

export { ALLOWED_PLACEMENTS } from './globalBlockContent';
export type { GlobalBlockPlacement } from './globalBlockContent';

/**
 * GB-02 — reusable rich content, CTA groups, draft/published and targeted
 * placements.
 *
 * EVERY MUTATION REQUIRES `system.config`, unchanged from before GB-02 and
 * enforced here rather than only in the server actions, so a new caller cannot
 * acquire write access by forgetting the check. Reads used by the public site
 * are intentionally unauthenticated — they return published content only.
 */

const need = (a: Actor) => {
  if (!roleHasPermission(a.roles, 'system.config'))
    throw new ServiceError('forbidden', 'Not permitted (system.config).');
};

/* ── Input ──────────────────────────────────────────────────────── */

const DraftInput = z.object({
  internalName: z.string().trim().min(1).max(120),
  type: z.enum(['MESSAGE', 'CTA', 'FEATURED_STORY']),
  /** Structured content. CTA buttons live inside it as `ctaGroup` nodes. */
  body: z.array(z.unknown()).optional(),
  placementRules: z.array(z.unknown()).optional(),
  mediaUrl: z.string().max(500).optional().nullable(),
  mediaAlt: z.string().max(300).optional().nullable(),
  articleId: z.string().uuid().optional().nullable(),
  priority: z.number().int().min(0).max(100).optional(),
  startsAt: z.string().datetime().optional().nullable(),
  endsAt: z.string().datetime().optional().nullable(),
});
export type GlobalBlockDraftInput = z.input<typeof DraftInput>;

/**
 * Media URLs keep their own check rather than borrowing the CTA one.
 *
 * A media URL is a `src`, not a destination: it is legitimately a relative
 * `/assets/...` path from the Media Library, and it is never navigated to.
 * Running it through `isSafeCtaHref` would be the wrong rule in both
 * directions.
 */
function validateMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const u = url.trim();
  if (!u) return null;
  if (!/^(\/[^\s]*|https:\/\/[^\s]+)$/.test(u)) {
    throw new ServiceError('validation', 'Media URL must be an internal path or an https:// address.');
  }
  return u;
}

/**
 * Validate a draft body and refuse anything a renderer could not draw safely.
 *
 * Three refusals happen here, and each is the only place it can happen:
 *  - an unknown block type (the discriminated union rejects it);
 *  - a `globalBlockRef` inside a reusable block, which `globalBlockBodySchema`
 *    excludes by construction — the recursion guard;
 *  - a CTA destination that is not https/internal/fragment. `ctaSchema`'s own
 *    `href` refinement is the primary gate and rejects first, naming the
 *    offending field; the explicit sweep below is DEFENCE IN DEPTH, so that a
 *    future relaxation of the schema cannot silently let an executable
 *    destination through this service.
 */
function validateBody(raw: unknown): ValidatedGlobalBlockBody[] {
  /**
   * MON-04 — an untouched button slot is NO button, and is removed before the
   * parse that would otherwise refuse it.
   *
   * Adding a second promotional button writes an empty row, and `ctaSchema`
   * requires a label and a safe href, so the whole banner became unsaveable
   * the moment one existed. Stripping first makes "add a button, then think
   * about it" a reachable state; a HALF-finished button is still refused, by
   * the clearer message below rather than by a Zod path.
   */
  const incomplete = describeIncompletePromoCta(raw);
  if (incomplete) throw new ServiceError('validation', incomplete);
  const normalized = stripBlankPromoCtasFromBody(raw);

  let blocks: ValidatedGlobalBlockBody[];
  try {
    blocks = validateGlobalBlockBody(normalized);
  } catch (e) {
    const detail = e instanceof z.ZodError
      ? e.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'content'}: ${i.message}`).join('; ')
      : 'Invalid content.';
    throw new ServiceError('validation', `Content could not be saved. ${detail}`);
  }
  for (const b of blocks) {
    /**
     * MON-01 — a promotional banner's button goes through the SAME sweep.
     *
     * `ctaSchema` has already refused anything unsafe, because the banner
     * embeds that schema rather than declaring an `href` of its own. This is
     * the defence-in-depth pass the comment above describes, extended to the
     * one other place a destination can now live.
     */
    if (b.type === 'promoBanner') {
      if (!b.headline || !b.headline.trim()) {
        throw new ServiceError('validation', 'The promotional banner needs a headline.');
      }
      /**
       * MON-04 — every button in the row, and every operator-chosen colour.
       *
       * `promoCtas` reconciles the legacy single `cta` with the new `ctas`
       * array, so one sweep covers a banner saved before this change and one
       * saved after it.
       */
      for (const button of promoCtas(b)) {
        if (!isSafeCtaHref(button.href)) {
          throw new ServiceError(
            'validation',
            `The promotional button "${button.label}" has an unsafe destination. Use an https:// address, an internal /path, or a #fragment.`,
          );
        }
      }
      /**
       * COLOURS REACH A `style` ATTRIBUTE, so they are re-checked here.
       *
       * The schema's `hexColorSchema` has already refused anything that is not
       * six hex digits. This is the same defence-in-depth pass the destinations
       * get: a future relaxation of the schema still cannot let a CSS
       * expression through this service and into the DOM.
       */
      /**
       * MON-01-PRO — EVERY media URL is re-checked here too.
       *
       * A media URL reaches `src` on an element that FETCHES, which is a
       * stronger reason to re-check it than a destination an anchor merely
       * points at. The schema has already refused anything that is not an
       * internal path or an `https://` address; this is the same
       * defence-in-depth pass, so a future relaxation of the schema still
       * cannot put `javascript:` or a `data:` payload into the DOM.
       */
      for (const [what, value] of promoMediaUrls(b as never)) {
        if (value !== undefined && value !== null && value !== '' && !isSafeMediaUrl(value)) {
          throw new ServiceError(
            'validation',
            `The promotional banner's ${what} must be an internal /path or an https:// address.`,
          );
        }
      }

      /**
       * §8 — an entire-banner configuration with no destination is REFUSED.
       *
       * "If no valid destination exists, prevent enabling or publishing an
       * invalid clickable configuration." Refusing here rather than quietly
       * ignoring the flag is the difference between an operator being told
       * their banner is not clickable and an operator believing it is.
       */
      const clickProblem = describeInvalidPromoClick(b as never);
      if (clickProblem) throw new ServiceError('validation', clickProblem);

      for (const [what, value] of promoColorFields(b as never)) {
        if (value !== undefined && value !== null && value !== '' && !isHexColor(value)) {
          throw new ServiceError(
            'validation',
            `The promotional banner's ${what} must be a six-digit hex colour such as #D4A757.`,
          );
        }
      }
      continue;
    }
    if (b.type !== 'ctaGroup') continue;
    for (const button of b.buttons) {
      if (!isSafeCtaHref(button.href)) {
        throw new ServiceError(
          'validation',
          `Button "${button.label}" has an unsafe destination. Use an https:// address, an internal /path, or a #fragment.`,
        );
      }
    }
  }
  return blocks;
}

function validateRules(raw: unknown): PlacementRule[] {
  try {
    return validatePlacementRules(raw);
  } catch (e) {
    throw new ServiceError('validation', e instanceof Error ? e.message : 'Invalid placements.');
  }
}

function validateWindow(startsAt: string | null | undefined, endsAt: string | null | undefined): void {
  if (!startsAt || !endsAt) return;
  if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
    throw new ServiceError('validation', 'The end of the schedule must be after its start.');
  }
}

/* ── Admin row ──────────────────────────────────────────────────── */

export type GlobalBlockStatus = 'draft' | 'published' | 'archived';

export interface GlobalBlockRow {
  id: string;
  internalName: string;
  type: 'MESSAGE' | 'CTA' | 'FEATURED_STORY';
  enabled: boolean;
  status: GlobalBlockStatus;
  /** The draft differs from what is live. */
  hasUnpublishedChanges: boolean;
  isLegacy: boolean;
  draftBody: unknown[];
  publishedBody: unknown[];
  draftPlacements: PlacementRule[];
  publishedPlacements: PlacementRule[];
  mediaUrl: string | null;
  mediaAlt: string | null;
  articleId: string | null;
  priority: number;
  startsAt: string | null;
  endsAt: string | null;
  /**
   * HOME-03.01 — the LIVE configuration, beside the draft above.
   *
   * The admin list shows these so an editor can see what visitors get while the
   * editor form shows what they are about to change it to.
   */
  publishedType: 'MESSAGE' | 'CTA' | 'FEATURED_STORY';
  publishedMediaUrl: string | null;
  publishedMediaAlt: string | null;
  publishedPriority: number;
  publishedStartsAt: string | null;
  publishedEndsAt: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  updatedAt: string;
  /** Legacy fields, surfaced read-only so an editor can see what is still live. */
  legacyContent: string;
  legacyCtaLabel: string | null;
  legacyCtaUrl: string | null;
  /** An actionable warning about a legacy destination, or null. */
  legacyUrlWarning: string | null;
}

type DbBlock = Awaited<ReturnType<typeof prisma.globalBlock.findMany>>[number];

function statusOf(r: DbBlock): GlobalBlockStatus {
  if (r.archivedAt) return 'archived';
  const view = publishedView(r);
  /**
   * A row whose published content comes from the legacy columns has no
   * `publishedAt` to consult — the column did not exist when it was written —
   * so having content IS its publication record. Any other row is published
   * exactly when it has been published.
   */
  if (view.isLegacy) return view.hasPublished ? 'published' : 'draft';
  return r.publishedAt ? 'published' : 'draft';
}

function toRow(r: DbBlock): GlobalBlockRow {
  const view = publishedView(r);
  const cfg = draftConfigOf(r);
  const live = publishedConfigOf(r);
  const draftBody = r.draftBody === null || r.draftBody === undefined ? view.body : readBody(r.draftBody);
  const draftRules = r.draftPlacements === null || r.draftPlacements === undefined ? view.rules : readRules(r.draftPlacements);
  return {
    id: r.id,
    internalName: r.internalName,
    enabled: r.enabled,
    status: statusOf(r),
    /**
     * HOME-03.01 — the indicator now covers CONFIGURATION too.
     *
     * Before this correction a changed schedule or priority could not be an
     * "unpublished change", because it was never unpublished: it went live on
     * save. Now it waits for Publish like everything else, so the editor has to
     * be told it is waiting.
     */
    hasUnpublishedChanges:
      JSON.stringify(draftBody) !== JSON.stringify(view.body) ||
      JSON.stringify(draftRules) !== JSON.stringify(view.rules) ||
      configDiffers(r),
    // The BADGE asks "has this ever been through the new editor?", which is a
    // different question from "where does its published content come from?".
    isLegacy: isNeverManaged(r),
    draftBody,
    publishedBody: view.body,
    draftPlacements: draftRules,
    publishedPlacements: view.rules,
    /**
     * HOME-03.01 — the editor is handed the DRAFT configuration, so opening a
     * block shows what Publish will make live rather than what already is.
     * The published values travel alongside under `published*`, which is what
     * the list column and the Published preview tab read.
     */
    type: cfg.type,
    mediaUrl: cfg.mediaUrl,
    mediaAlt: cfg.mediaAlt,
    articleId: cfg.articleId,
    priority: cfg.priority,
    startsAt: cfg.startsAt,
    endsAt: cfg.endsAt,
    publishedType: live.type,
    publishedMediaUrl: live.mediaUrl,
    publishedMediaAlt: live.mediaAlt,
    publishedPriority: live.priority,
    publishedStartsAt: live.startsAt,
    publishedEndsAt: live.endsAt,
    publishedAt: r.publishedAt?.toISOString() ?? null,
    archivedAt: r.archivedAt?.toISOString() ?? null,
    updatedAt: r.updatedAt.toISOString(),
    legacyContent: r.content,
    legacyCtaLabel: r.ctaLabel,
    legacyCtaUrl: r.ctaUrl,
    legacyUrlWarning: auditLegacyCtaUrl(r.ctaUrl),
  };
}

export async function listGlobalBlocks(): Promise<GlobalBlockRow[]> {
  const rows = await prisma.globalBlock.findMany({ orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }] });
  return rows.map(toRow);
}

export async function getGlobalBlock(id: string): Promise<GlobalBlockRow | null> {
  const r = await prisma.globalBlock.findUnique({ where: { id } });
  return r ? toRow(r) : null;
}

/* ── Create / draft ─────────────────────────────────────────────── */

/**
 * GB-02.07 — a new block is a DRAFT. It has no `publishedAt` and a NULL
 * `publishedBody`, so no public read can see it however its placements are
 * configured, and `enabled` does not change that.
 */
export async function createGlobalBlock(actor: Actor, raw: GlobalBlockDraftInput): Promise<{ id: string }> {
  need(actor);
  const v = DraftInput.parse(raw);
  const body = validateBody(v.body ?? []);
  const rules = validateRules(v.placementRules ?? []);
  validateWindow(v.startsAt, v.endsAt);
  const mediaUrl = validateMediaUrl(v.mediaUrl);
  if (v.articleId) await assertArticleExists(v.articleId);

  /**
   * HOME-03.01 — a new block's configuration goes into the DRAFT.
   *
   * The scalar columns keep their schema defaults, so a block that is created
   * and never published has no published presentation, no published schedule
   * and no published priority — which is consistent with it having no published
   * content either. Writing them here would have made an unpublished block
   * carry live scheduling.
   */
  const r = await prisma.globalBlock.create({
    data: {
      internalName: v.internalName,
      type: v.type,
      enabled: false,
      content: '',
      draftBody: body as object[],
      draftPlacements: rules as object[],
      draftConfig: buildDraftConfig(v, mediaUrl) as object,
      createdById: actor.id,
      updatedById: actor.id,
    },
  });
  await audit(actor.id, 'global_block.create', 'GlobalBlock', r.id, v.internalName);
  return { id: r.id };
}

/**
 * HOME-03.01 — save the DRAFT, and ONLY the draft.
 *
 * THE DEFECT THIS CLOSES. GB-02 separated draft and published content and
 * placements, then wrote presentation type, media, the article reference,
 * priority and both schedule bounds straight to the scalar columns on every
 * save. Those seven therefore took effect on the LIVE block at once: an editor
 * shortening a campaign window, swapping a promotional image or changing a
 * block from a message strip to a dark CTA band published that change without
 * pressing Publish.
 *
 * The original reasoning — that scheduling is "operational, not content" — does
 * not survive contact with the requirement. A schedule decides what a VISITOR
 * sees and when, which makes it public-facing configuration; `enabled` and
 * `archivedAt` are the genuinely operational switches, and those stay
 * immediate.
 *
 * NOT ONE SCALAR COLUMN IS NAMED IN THIS UPDATE. That is the guarantee, and it
 * is structural rather than a rule to remember: the only writable public fields
 * here are `draftBody`, `draftPlacements` and `draftConfig`.
 *
 * `internalName` is the one exception, deliberately. It is an admin-facing
 * label that appears in no public output — it is how an administrator finds the
 * block in the list — so keeping two versions of it would make the list show a
 * name the editor had already changed.
 */
export async function saveGlobalBlockDraft(actor: Actor, id: string, raw: GlobalBlockDraftInput): Promise<void> {
  need(actor);
  const v = DraftInput.parse(raw);
  const existing = await prisma.globalBlock.findUnique({ where: { id } });
  if (!existing) throw new ServiceError('not_found', 'Global block not found.');

  const body = validateBody(v.body ?? []);
  const rules = validateRules(v.placementRules ?? []);
  validateWindow(v.startsAt, v.endsAt);
  const config = buildDraftConfig(v, validateMediaUrl(v.mediaUrl));
  if (v.articleId) await assertArticleExists(v.articleId);

  await prisma.globalBlock.update({
    where: { id },
    data: {
      internalName: v.internalName,
      draftBody: body as object[],
      draftPlacements: rules as object[],
      draftConfig: config as object,
      updatedById: actor.id,
    },
  });
  await audit(actor.id, 'global_block.draft_save', 'GlobalBlock', id, v.internalName);
}

/**
 * The draft's public-facing configuration, as one validated document.
 *
 * Dates are stored as ISO strings rather than `Date`s because this is JSON:
 * `JSON.stringify` would produce the same string anyway, and reading it back as
 * a string keeps the round trip lossless and comparable.
 */
function buildDraftConfig(v: z.infer<typeof DraftInput>, mediaUrl: string | null): GlobalBlockConfig {
  return {
    type: v.type,
    mediaUrl,
    mediaAlt: v.mediaAlt ?? null,
    articleId: v.articleId ?? null,
    priority: v.priority ?? 0,
    startsAt: v.startsAt ?? null,
    endsAt: v.endsAt ?? null,
  };
}

async function assertArticleExists(articleId: string): Promise<void> {
  const exists = await prisma.article.findUnique({ where: { id: articleId }, select: { id: true } });
  if (!exists) throw new ServiceError('validation', 'Referenced article not found.');
}

/* ── Publish ────────────────────────────────────────────────────── */

/**
 * GB-02.07 — promote the draft to published, ATOMICALLY.
 *
 * Content and placements move in ONE update, so there is no instant at which a
 * page could read new placements against old content. The whole payload is
 * re-validated first: a draft can be saved in a half-finished state, and
 * publishing is where that stops being acceptable.
 *
 * Publishing does NOT enable the block. Those are separate controls on purpose
 * — `enabled` is the immediate operational switch an administrator uses to pull
 * something off the site, and a publish quietly re-enabling a block someone had
 * deliberately disabled is the surprise §11 asks us to avoid.
 */
export async function publishGlobalBlock(actor: Actor, id: string): Promise<void> {
  need(actor);
  const r = await prisma.globalBlock.findUnique({ where: { id } });
  if (!r) throw new ServiceError('not_found', 'Global block not found.');
  if (r.archivedAt) throw new ServiceError('validation', 'This block is archived. Restore it before publishing.');

  const view = publishedView(r);
  const body = validateBody(r.draftBody ?? view.body);
  const rules = validateRules(r.draftPlacements ?? view.rules);
  // The draft could be saved half-finished; publishing is where that stops
  // being acceptable, so its schedule is re-checked before it goes live.
  const pending = draftConfigOf(r);
  validateWindow(pending.startsAt, pending.endsAt);
  if (body.length === 0) {
    throw new ServiceError('validation', 'There is no content to publish. Add at least one content block first.');
  }

  /**
   * HOME-03.01 — content, placements AND configuration move in ONE update.
   *
   * The configuration lands on the scalar columns, which are what every public
   * read already consults, so there is no instant at which a page could see a
   * new schedule against old content or vice versa. `draftConfig` is left in
   * place and equal to what was published, so reopening the editor shows the
   * state that is live.
   */
  const cfg = draftConfigOf(r);
  await prisma.globalBlock.update({
    where: { id },
    data: {
      publishedBody: body as object[],
      publishedPlacements: rules as object[],
      draftBody: body as object[],
      draftPlacements: rules as object[],
      type: cfg.type,
      mediaUrl: cfg.mediaUrl,
      mediaAlt: cfg.mediaAlt,
      articleId: cfg.articleId,
      priority: cfg.priority,
      startsAt: cfg.startsAt ? new Date(cfg.startsAt) : null,
      endsAt: cfg.endsAt ? new Date(cfg.endsAt) : null,
      draftConfig: cfg as object,
      publishedAt: new Date(),
      updatedById: actor.id,
    },
  });
  await audit(actor.id, 'global_block.publish', 'GlobalBlock', id, r.internalName);
}

/* ── Lifecycle ──────────────────────────────────────────────────── */

export async function toggleGlobalBlockEnabled(actor: Actor, id: string, enabled: boolean): Promise<void> {
  need(actor);
  const r = await prisma.globalBlock.findUnique({ where: { id } });
  if (!r) throw new ServiceError('not_found', 'Global block not found.');
  /**
   * Re-enabling must not publish. A block that has never been published has no
   * published content, so enabling it shows nothing — correct, and stated here
   * so the admin can be told why rather than seeing a silent no-op.
   */
  await prisma.globalBlock.update({ where: { id }, data: { enabled, updatedById: actor.id } });
  await audit(actor.id, 'global_block.toggle', 'GlobalBlock', id, enabled ? 'enabled' : 'disabled');
}

export async function setGlobalBlockArchived(actor: Actor, id: string, archived: boolean): Promise<void> {
  need(actor);
  const r = await prisma.globalBlock.findUnique({ where: { id } });
  if (!r) throw new ServiceError('not_found', 'Global block not found.');
  await prisma.globalBlock.update({
    where: { id },
    data: { archivedAt: archived ? new Date() : null, updatedById: actor.id },
  });
  await audit(actor.id, archived ? 'global_block.archive' : 'global_block.restore', 'GlobalBlock', id, r.internalName);
}

/**
 * GB-02.08 — duplicate as an INDEPENDENT, UNPUBLISHED draft.
 *
 * The copy carries the content and the placement rules but no publication, and
 * it is disabled. Copying `publishedAt` and `enabled` would put an unreviewed
 * duplicate of a promotional block straight onto every page the original was
 * assigned to, which is the opposite of what duplicating is for.
 */
export async function duplicateGlobalBlock(actor: Actor, id: string): Promise<{ id: string }> {
  need(actor);
  const r = await prisma.globalBlock.findUnique({ where: { id } });
  if (!r) throw new ServiceError('not_found', 'Global block not found.');
  const view = publishedView(r);
  const body = r.draftBody ?? (view.body as object[]);
  const rules = r.draftPlacements ?? (view.rules as object[]);

  const copy = await prisma.globalBlock.create({
    data: {
      internalName: `${r.internalName} (copy)`.slice(0, 120),
      type: r.type,
      enabled: false,
      content: '',
      draftBody: body as object[],
      draftPlacements: rules as object[],
      // HOME-03.01 — the copy's configuration is a DRAFT like everything else
      // about it, so the duplicate carries no published schedule or priority
      // until an administrator publishes it deliberately.
      draftConfig: draftConfigOf(r) as object,
      publishedBody: undefined,
      publishedPlacements: undefined,
      publishedAt: null,
      createdById: actor.id,
      updatedById: actor.id,
    },
  });
  await audit(actor.id, 'global_block.duplicate', 'GlobalBlock', copy.id, `from ${r.internalName}`);
  return { id: copy.id };
}

/* ── Usage and safe deletion ────────────────────────────────────── */

export interface GlobalBlockUsage {
  /** Placement rules currently published or drafted. */
  placements: { placement: string; mode: 'all' | 'specific'; targetCount: number; published: boolean }[];
  /** Articles whose body contains a `globalBlockRef` to this block. */
  articles: { id: string; title: string; slug: string; workflowStatus: string }[];
  totalReferences: number;
}

/**
 * GB-02.09 — where a block is used.
 *
 * ONE indexed query for the article references, over
 * `ArticleBlock.blockType = 'globalBlockRef'` (the index this migration adds),
 * then an id filter in memory. The alternative — scanning every block of every
 * article — is what §13 forbids, and it is also what the index exists to avoid.
 *
 * ADMIN-ONLY. No public request calls this; public rendering resolves
 * references the other way round, by id, in a batch.
 */
export async function getGlobalBlockUsage(id: string): Promise<GlobalBlockUsage> {
  const [block, refs] = await Promise.all([
    prisma.globalBlock.findUnique({ where: { id } }),
    prisma.articleBlock.findMany({
      where: { blockType: 'globalBlockRef' },
      select: { articleId: true, data: true },
    }),
  ]);
  if (!block) throw new ServiceError('not_found', 'Global block not found.');

  const articleIds = [...new Set(
    refs
      .filter((b) => (b.data as { blockId?: unknown } | null)?.blockId === id)
      .map((b) => b.articleId),
  )];

  const articles = articleIds.length
    ? await prisma.article.findMany({
      where: { id: { in: articleIds } },
      select: { id: true, title: true, slug: true, workflowStatus: true },
      orderBy: { title: 'asc' },
    })
    : [];

  const view = publishedView(block);
  const draftRules = readRules(block.draftPlacements ?? []);
  const placements = [
    ...view.rules.map((r) => ({ placement: r.placement, mode: r.mode, targetCount: r.targets.length, published: true })),
    ...draftRules
      .filter((d) => !view.rules.some((p) => p.placement === d.placement))
      .map((r) => ({ placement: r.placement, mode: r.mode, targetCount: r.targets.length, published: false })),
  ];

  return {
    placements,
    articles: articles.map((a) => ({ ...a, workflowStatus: String(a.workflowStatus) })),
    totalReferences: articles.length + placements.length,
  };
}

/**
 * GB-02.09 — permanent deletion, refused while the block is referenced.
 *
 * The check is SERVER-SIDE and uses the same transaction-scoped advisory lock
 * as article reference creation.  A transaction by itself does not close the
 * JSON-reference race: without this lock, a save could insert a reference just
 * after the check.  With it, either deletion wins and the article save rejects
 * the now-missing id, or the save wins and deletion observes the reference.
 *
 * Nothing is cascaded. Silently stripping `globalBlockRef` blocks out of
 * published articles to make a delete possible would be editing articles
 * without their author's knowledge — the administrator removes the references,
 * or archives the block instead.
 */
export async function deleteGlobalBlock(actor: Actor, id: string): Promise<void> {
  need(actor);
  const r = await prisma.globalBlock.findUnique({ where: { id } });
  if (!r) throw new ServiceError('not_found', 'Global block not found.');

  await prisma.$transaction(async (tx) => {
    await lockGlobalBlockReferences(tx, [id]);
    const refs = await tx.articleBlock.findMany({
      where: { blockType: 'globalBlockRef' },
      select: { articleId: true, data: true },
    });
    const using = refs.filter((b) => (b.data as { blockId?: unknown } | null)?.blockId === id);
    if (using.length > 0) {
      const count = new Set(using.map((u) => u.articleId)).size;
      throw new ServiceError(
        'validation',
        `This block cannot be deleted: ${count} ${count === 1 ? 'article references' : 'articles reference'} it. ` +
        'Remove those references first, or archive the block instead — archiving keeps it out of the public site and preserves the references.',
      );
    }
    await tx.globalBlock.delete({ where: { id } });
  });
  await audit(actor.id, 'global_block.delete', 'GlobalBlock', id, r.internalName);
}

/* ── Public reads ───────────────────────────────────────────────── */

export interface PublicGlobalBlockData {
  id: string;
  type: 'MESSAGE' | 'CTA' | 'FEATURED_STORY';
  body: ValidatedGlobalBlockBody[];
  mediaUrl: string | null;
  mediaAlt: string | null;
}

/**
 * The single visibility predicate, applied identically to a placement read and
 * to an article-body reference (GB-02.10).
 *
 * A block renders publicly only when ALL of these hold:
 *   enabled, not archived, has published content, inside its schedule window.
 *
 * The schedule bounds are evaluated in SQL rather than in JavaScript so an
 * expired block cannot be returned and then filtered — and so the window cannot
 * drift with a cached request's notion of "now".
 */
function publicWhere(now: Date) {
  return {
    enabled: true,
    archivedAt: null,
    AND: [
      { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
      { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    ],
  };
}

/**
 * SPEED-04C — the public candidate set, read ONCE per request.
 *
 * MEASURED on the homepage. Four reads issue this identical query, and none of
 * them knew about the others:
 *
 *   - `app/(public)/layout.tsx` → `getActiveBlocksForPlacement('footer-top')`
 *   - `app/(public)/layout.tsx` → `getActivePromoBanners()`
 *   - `app/(public)/page.tsx`   → `getActiveBlocksForPlacement('homepage-top')`
 *   - `app/(public)/page.tsx`   → `getActiveBlocksForPlacement('homepage-bottom')`
 *
 * Every one of them selects EVERY enabled, unarchived, in-schedule block with
 * no placement predicate at all — targeting is applied in memory afterwards, by
 * design (see `getActiveBlocksForPlacement`). So the four differ only in what
 * they do with the rows, and the database answered the same question four
 * times per homepage render, against a managed instance this project caps at
 * one build worker because it cannot spare the connections.
 *
 * React's `cache` is the deduplication already used for exactly this in
 * `lib/media/responsiveUrls.ts`: the memo lives for ONE request, so nothing is
 * held between visitors and no staleness is introduced. The schedule bounds
 * stay in SQL, unchanged; what changes is that one request now shares a single
 * `now` across its placements instead of taking four readings milliseconds
 * apart — strictly more self-consistent than before, since a block expiring
 * mid-render could previously appear in the header and vanish from the footer.
 *
 * It is NOT `unstable_cache`: that would persist across requests and make a
 * newly published or expired block wait for a revalidation window, which is
 * precisely the draft/publish isolation this project protects.
 */
const publicBlockRows = cache(async (): Promise<DbBlock[]> => {
  const now = new Date();
  return prisma.globalBlock.findMany({
    where: publicWhere(now),
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
  });
});

function toPublic(r: DbBlock): PublicGlobalBlockData | null {
  const view = publishedView(r);
  // A managed row must have been published; a legacy row needs content.
  if (!view.hasPublished || view.body.length === 0) return null;
  return {
    id: r.id,
    type: r.type as PublicGlobalBlockData['type'],
    body: view.body,
    mediaUrl: r.mediaUrl,
    mediaAlt: r.mediaAlt,
  };
}

/**
 * SPEED-04A — a page-region block, with the responsive sources its banner's
 * media resolved to. Same shape and same reasoning as `PublicPromoBanner`
 * below; declared separately only because a region block carries no `paths`.
 */
export interface PublicRegionBlock extends PublicGlobalBlockData {
  responsive?: PromoResponsiveSources;
}

/**
 * Blocks to render at `placement` on the page identified by `entityId`.
 *
 * ONE query per placement, as before GB-02. Targeting is applied in memory
 * afterwards because the rules live in a JSON column and the candidate set is
 * every enabled block — tens of rows, not thousands — so a JSON-path predicate
 * would add query complexity for no measurable gain.
 *
 * Ordering is `priority` then `createdAt`, unchanged, which keeps it
 * deterministic when several blocks share a placement.
 */
export async function getActiveBlocksForPlacement(
  placement: GlobalBlockPlacement | string,
  entityId?: string | null,
): Promise<PublicRegionBlock[]> {
  const rows = await publicBlockRows();

  const out: PublicGlobalBlockData[] = [];
  for (const r of rows) {
    const view = publishedView(r);
    const rule = view.rules.find((x) => x.placement === placement);
    if (!rule || !ruleMatches(rule, entityId)) continue;
    const pub = toPublic(r);
    if (pub) out.push(pub);
  }
  /**
   * SPEED-04A — A REGION-PLACED PROMOTIONAL BANNER GETS ITS DERIVATIVES TOO.
   *
   * THE DEFECT, measured on the production homepage. The same banner asset
   * rendered twice on one page, with two different results:
   *
   *   via getActivePromoBanners()        → srcset="…__thumb.webp 320w, …__md.webp 768w"
   *   via getActiveBlocksForPlacement()  → no srcset at all
   *
   * Both elements are `loading="eager"` with `fetchpriority="high"`, so the
   * second one pulled a 186.2 KiB original — a SECOND, larger download of a
   * picture the page had already fetched at 37.7 KiB, competing with the LCP
   * image for the first connections. That is the "duplicate or unnecessary
   * image downloads" and "oversized images" finding in one element.
   *
   * WHY IT HAPPENED: `withResponsiveMedia` was written for MON-01-PRO and wired
   * into the `site-promo` and `article-mid` reads only. Every PAGE-REGION
   * placement — `homepage-top`, `homepage-bottom`, `footer-top` — came through
   * here and silently skipped it, so whether a banner got responsive delivery
   * depended on which slot an operator had dropped it into.
   *
   * ONE BATCHED LOOKUP for the whole list, `cache`-memoised, and it contributes
   * nothing for a text block, a video banner or a hand-typed URL — so a region
   * with no image banner costs no query. There is now no placement that
   * resolves a banner's media differently from any other.
   */
  return withResponsiveMedia(out);
}

/* ── MON-01: the promotional announcement slot ──────────────────── */

/**
 * One published promotional banner, with the paths it is targeted at.
 *
 * `paths === null` means every public page; an array means exactly those
 * normalised paths. The TARGETING TRAVELS WITH THE BLOCK because this placement
 * is rendered by the shared public layout, which — unlike a page route — has no
 * pathname of its own to match against on the server. The match is therefore
 * made where the pathname is known, against data this read has already reduced
 * to the two shapes above. No raw placement rule reaches the browser.
 */
export interface PublicPromoBanner extends PublicGlobalBlockData {
  paths: string[] | null;
  /**
   * MON-01-PRO §14 — responsive sources for the banner's media, resolved from
   * the derivatives the upload pipeline already recorded.
   *
   * Resolved HERE rather than in the renderer because `resolveResponsiveImages`
   * is `server-only` and the banner renders in the admin's client preview too.
   * Absent whenever the media is a video, a hand-typed URL, or an asset with no
   * stored derivatives — in which case the original is served, exactly as
   * before this field existed.
   */
  responsive?: PromoResponsiveSources;
}

/**
 * Attach responsive sources to one published promotional block, if it has an
 * image to attach them to.
 *
 * A SINGLE BATCHED LOOKUP for a list of blocks: the desktop source and the
 * phone's own source of every banner go into one `resolveResponsiveImages`
 * call, which is one query for the whole page rather than one per banner. A
 * banner with no media, a video banner and a hand-typed URL all contribute
 * nothing to the batch and get nothing back.
 */
async function withResponsiveMedia<T extends PublicGlobalBlockData>(
  blocks: T[],
): Promise<Array<T & { responsive?: PromoResponsiveSources }>> {
  const urls: string[] = [];
  const perBlock = blocks.map((b) => {
    const promo = findPromoBanner(b.body);
    const media = promo ? resolvePromoMedia(promo) : null;
    if (!media || media.kind !== 'image') return null;
    const mobile = media.mobile.mode === 'own' && media.mobile.kind === 'image' ? media.mobile.url : null;
    urls.push(media.url);
    if (mobile) urls.push(mobile);
    return { url: media.url, mobile };
  });
  if (urls.length === 0) return blocks;

  const resolved = await resolveResponsiveImages(urls);
  return blocks.map((b, i) => {
    const hit = perBlock[i];
    if (!hit) return b;
    const srcSet = resolved.get(hit.url)?.srcSet;
    const mobileSrcSet = hit.mobile ? resolved.get(hit.mobile)?.srcSet : undefined;
    if (!srcSet && !mobileSrcSet) return b;
    return { ...b, responsive: { ...(srcSet ? { srcSet } : {}), ...(mobileSrcSet ? { mobileSrcSet } : {}) } };
  });
}

/**
 * Every published, enabled, in-schedule block placed at `site-promo`.
 *
 * ONE QUERY, on the same `publicWhere` predicate every other public read uses,
 * so "disabled", "archived", "never published" and "outside its window" mean
 * exactly what they mean everywhere else — including the schedule being
 * evaluated in SQL rather than filtered afterwards.
 *
 * ORDERED BY PRIORITY, then creation, and the caller renders the FIRST match
 * only (see `PromoBannerSlot`). Two overlapping rules therefore produce one
 * banner, not two, which is the duplicate-rendering guarantee §3 asks for.
 */
export async function getActivePromoBanners(): Promise<PublicPromoBanner[]> {
  // SPEED-04C — the shared per-request read; see `publicBlockRows`.
  const rows = await publicBlockRows();

  const out: PublicPromoBanner[] = [];
  for (const r of rows) {
    const view = publishedView(r);
    const rule = view.rules.find((x) => x.placement === 'site-promo');
    if (!rule) continue;
    const paths = promoPathsOf(rule);
    // A `specific` rule with no targets matches nothing — do not ship it.
    if (paths !== null && paths.length === 0) continue;
    const pub = toPublic(r);
    if (!pub) continue;
    out.push({ ...pub, paths });
  }
  return withResponsiveMedia(out);
}

/* ── MON-01-PRO: the mid-article slot ───────────────────────────── */

/**
 * The ONE block to draw inside this article's text, with the insertion point
 * its rule asked for — or null.
 *
 * THE FIRST MATCH ONLY, which is the whole of "prevent unintended duplicate
 * insertion". The candidates are ordered by priority then creation date exactly
 * as every other placement read is, and only the first is returned: two
 * overlapping `article-mid` rules — one for all articles, one naming this
 * article — produce ONE card in the middle of the piece, not two. A page-region
 * placement can legitimately stack several blocks; a position inside somebody's
 * prose cannot.
 *
 * The caller still resolves the index, because only the caller has the article's
 * blocks. This returns the operator's INSTRUCTION; `midInsertIndex` turns it
 * into a position and may decide there is none.
 */
export interface PublicMidArticleBlock extends PublicGlobalBlockData {
  insert: MidInsert;
  responsive?: PromoResponsiveSources;
}

export async function getActiveMidArticleBlock(articleId: string): Promise<PublicMidArticleBlock | null> {
  // SPEED-04C — the shared per-request read; see `publicBlockRows`.
  const rows = await publicBlockRows();

  for (const r of rows) {
    const view = publishedView(r);
    const rule = view.rules.find((x) => x.placement === 'article-mid');
    if (!rule || !ruleMatches(rule, articleId)) continue;
    const pub = toPublic(r);
    if (!pub) continue;
    const [withMedia] = await withResponsiveMedia([pub]);
    return { ...withMedia, insert: rule.insert ?? { at: 'middle' } };
  }
  return null;
}

/**
 * GB-02.05 — resolve article-body references, IN ONE QUERY.
 *
 * The renderer never fetches; it is handed this map. An id that resolves to
 * nothing — deleted, unpublished, disabled, archived or outside its schedule —
 * is simply absent from the map, and `ArticleBody` draws nothing for it. A
 * reader sees a slightly shorter article; they never see an id, an error or a
 * gap where private content would have been.
 */
export async function resolveGlobalBlockRefs(ids: readonly string[]): Promise<Map<string, PublicGlobalBlockData>> {
  const unique = [...new Set(ids.filter((v): v is string => typeof v === 'string' && v.length > 0))].slice(0, 50);
  if (unique.length === 0) return new Map();
  const now = new Date();
  const rows = await prisma.globalBlock.findMany({
    where: { id: { in: unique }, ...publicWhere(now) },
  });
  const map = new Map<string, PublicGlobalBlockData>();
  for (const r of rows) {
    const pub = toPublic(r);
    if (pub) map.set(r.id, pub);
  }
  return map;
}

/** Published blocks an article editor may insert, newest first. */
export async function listPublishableBlocksForPicker(q?: string): Promise<
  { id: string; internalName: string; status: GlobalBlockStatus; enabled: boolean }[]
> {
  const rows = await prisma.globalBlock.findMany({
    where: {
      archivedAt: null,
      ...(q?.trim() ? { internalName: { contains: q.trim(), mode: 'insensitive' as const } } : {}),
    },
    orderBy: [{ updatedAt: 'desc' }],
    take: 25,
  });
  return rows.map((r) => ({
    id: r.id,
    internalName: r.internalName,
    status: statusOf(r),
    enabled: r.enabled,
  }));
}
