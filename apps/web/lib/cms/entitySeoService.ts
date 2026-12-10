import 'server-only';
import { z } from 'zod';
import type { LandingEntityType, EntitySeo } from '@prisma/client';
import { prisma } from '../db';
import { Actor, audit } from './guard';
import { ServiceError } from './articleService';
import { requireEntityPerm, assertEntityExists } from './landingEntities';
import { SITE_URL, buildMetadata } from '../seo';
import { robotsToString } from '../seo/robots';
import { normalizeSameSiteCanonical } from '../seo/canonical';
import {
  resolveSeoPolicy,
  INDEXING_PREFERENCES,
  FOLLOWING_PREFERENCES,
  type IndexingPreference,
  type FollowingPreference,
  type MandatoryProtection,
  type ResolvedSeoPolicy,
  storedIndexingPreference,
  storedFollowingPreference,
} from '../seo/policy';

/**
 * Editor-controlled SEO overrides for landing entities (Batch 11). Public reads are
 * unauthenticated (used by generateMetadata/sitemap); mutations require the entity's
 * owning permission + existence check + audit. `noindex` is additive-only — the page
 * combines it with content-based noindex and can never force-index a thin/unpublished
 * entity (Safeguard 2). Canonical overrides are restricted to this site.
 */
export async function getEntitySeo(entityType: LandingEntityType, entityId: string): Promise<EntitySeo | null> {
  return prisma.entitySeo.findUnique({ where: { entityType_entityId: { entityType, entityId } } });
}

/**
 * Resolve a stored canonical override to an absolute, same-site URL, or null.
 * Batch S5: uses the single normalizer (lib/seo/canonical.ts) — same-site only (off-site /
 * malformed → null, never emitted), re-based on SITE_URL, one trailing slash, no query or
 * fragment — so render, save validation, sitemap and audit all agree.
 */
export function resolveCanonical(override: string | null | undefined): string | null {
  return normalizeSameSiteCanonical(override, SITE_URL);
}

const Input = z.object({
  seoTitle: z.string().max(160).optional().nullable(),
  metaDescription: z.string().max(320).optional().nullable(),
  canonicalOverride: z.string().max(500).optional().nullable(),
  ogImage: z.string().max(500).optional().nullable(),
  /**
   * AUTH-01F — Open Graph title and description.
   *
   * OPTIONAL, and ABSENT MEANS "LEAVE ALONE" rather than "clear" (see the
   * conditional spread in `upsertEntitySeo`). That matters because the existing
   * landing-SEO form does not render these two fields and therefore never sends
   * them: collapsing absent into `null` would make every save from that form
   * silently erase OG text an author panel had set.
   */
  ogTitle: z.string().max(160).optional().nullable(),
  ogDescription: z.string().max(320).optional().nullable(),
  noindex: z.boolean().default(false),
  /**
   * SEO-INT-02 — the unified indexing and link-following preferences.
   *
   * OPTIONAL, and ABSENT MEANS "LEAVE ALONE" (as `ogTitle`/`ogDescription`
   * already do), because not every existing form sends them. A form that sends
   * only the legacy `noindex` boolean still works: `upsertEntitySeo` derives
   * `indexPolicy` from it (true → NOINDEX, false → AUTO, never INDEX) so the
   * two can never contradict each other in the row.
   */
  indexing: z.enum(INDEXING_PREFERENCES).optional(),
  following: z.enum(FOLLOWING_PREFERENCES).optional(),
  intro: z.string().max(4000).regex(/^[^<>]*$/s, 'HTML is not allowed').optional().nullable(),
});
export type EntitySeoInput = z.input<typeof Input>;

function validateCanonicalOverride(v: string | null | undefined): void {
  if (!v || !v.trim()) return;
  // Same rule as rendering (resolveCanonical): a value is accepted only if it would be emitted.
  if (!normalizeSameSiteCanonical(v, SITE_URL)) throw new ServiceError('validation', 'Canonical override must be a path or a URL on this site (prevents duplicate/off-site canonicals).');
}

export async function upsertEntitySeo(actor: Actor, entityType: LandingEntityType, entityId: string, raw: EntitySeoInput): Promise<EntitySeo> {
  requireEntityPerm(actor, entityType);
  await assertEntityExists(entityType, entityId);
  const v = Input.parse(raw);
  validateCanonicalOverride(v.canonicalOverride);
  /**
   * SEO-INT-02 — the two preferences and the legacy mirror are written TOGETHER
   * so they cannot disagree.
   *
   *   `indexing` sent      → it decides, and `noindex` mirrors it
   *                          (`noindex = indexing === 'NOINDEX'`).
   *   `indexing` absent    → the legacy `noindex` boolean decides:
   *                          true → NOINDEX, false → AUTO. NEVER 'INDEX': a
   *                          form that merely did not tick "noindex" has not
   *                          asked to force-index a thin page.
   *
   * `noindex` is kept because published Info Page snapshots embed `seo.noindex`
   * in their JSON, and older snapshots must keep resolving without any rewrite
   * of stored content.
   */
  const indexPolicy: IndexingPreference = v.indexing ?? (v.noindex ? 'NOINDEX' : 'AUTO');
  const followPolicy: FollowingPreference = v.following ?? 'AUTO';
  const data = {
    seoTitle: v.seoTitle?.trim() || null,
    metaDescription: v.metaDescription?.trim() || null,
    canonicalOverride: v.canonicalOverride?.trim() || null,
    ogImage: v.ogImage?.trim() || null,
    noindex: indexPolicy === 'NOINDEX',
    indexPolicy,
    followPolicy,
    intro: v.intro?.trim() || null,
    updatedById: actor.id,
    // Three-state: absent leaves the stored value, empty clears it, text replaces it.
    ...(v.ogTitle === undefined ? {} : { ogTitle: v.ogTitle?.trim() || null }),
    ...(v.ogDescription === undefined ? {} : { ogDescription: v.ogDescription?.trim() || null }),
  };
  const row = await prisma.entitySeo.upsert({
    where: { entityType_entityId: { entityType, entityId } },
    create: { entityType, entityId, ...data },
    update: data,
  });
  await audit(actor.id, 'entity.seo.upsert', 'entity_seo', `${entityType}:${entityId}`, `index:${indexPolicy} follow:${followPolicy}`);
  return row;
}

/**
 * SEO-INT-02 — updates ONLY the two indexing preferences, preserving every
 * other SEO override. The legacy `noindex` mirror is written from the indexing
 * preference, so the row stays self-consistent.
 */
export async function setEntitySeoIndexingPolicy(
  actor: Actor,
  entityType: LandingEntityType,
  entityId: string,
  prefs: { indexing: IndexingPreference; following: FollowingPreference },
): Promise<EntitySeo> {
  requireEntityPerm(actor, entityType);
  await assertEntityExists(entityType, entityId);
  const data = {
    indexPolicy: prefs.indexing,
    followPolicy: prefs.following,
    noindex: prefs.indexing === 'NOINDEX',
    updatedById: actor.id,
  };
  const row = await prisma.entitySeo.upsert({
    where: { entityType_entityId: { entityType, entityId } },
    create: { entityType, entityId, ...data },
    update: data,
  });
  await audit(
    actor.id, 'entity.seo.upsert', 'entity_seo', `${entityType}:${entityId}`,
    `index:${prefs.indexing} follow:${prefs.following}`,
  );
  return row;
}

/** Apply a confirmed live policy without rewriting metadata or draft snapshots. */
export async function applyLiveEntitySeoPolicy(
  actor: Actor, entityType: LandingEntityType, entityId: string, expectedUpdatedAt: string | null,
  indexing: IndexingPreference, following: FollowingPreference,
): Promise<void> {
  /**
   * FINAL-SEO-RELEASE-01 §1 — these two stay out of the BULK live-write path,
   * and the reason is no longer permission.
   *
   * INFO_PAGE is now editable through `seo.config` in the Page Manager, which
   * tells the operator that the value goes public at the next publish. This
   * path is the URL Inventory's bulk "apply policy", which reports its results
   * as applied — and for a page that renders from a published snapshot that
   * would be untrue. AUTHOR keeps its own workspace. Both refusals name the
   * editor to use instead, so neither is a dead end.
   */
  if (entityType === 'INFO_PAGE') {
    throw new ServiceError(
      'forbidden',
      'An information or policy page publishes its search settings by snapshot, so they cannot be applied in bulk. '
      + 'Set them in Page Manager, then publish the page.',
    );
  }
  if (entityType === 'AUTHOR') throw new ServiceError('forbidden', 'Use this page’s existing editor.');
  requireEntityPerm(actor, entityType);
  await assertEntityExists(entityType, entityId);
  const data = { indexPolicy: indexing, followPolicy: following, noindex: indexing === 'NOINDEX', updatedById: actor.id };
  await prisma.$transaction(async (tx) => {
    if (expectedUpdatedAt === null) {
      const created = await tx.entitySeo.createMany({ data: [{ entityType, entityId, ...data }], skipDuplicates: true });
      if (!created.count) throw new ServiceError('conflict', 'SEO settings changed after preview.');
    } else {
      const updated = await tx.entitySeo.updateMany({ where: { entityType, entityId, updatedAt: new Date(expectedUpdatedAt) }, data });
      if (!updated.count) throw new ServiceError('conflict', 'SEO settings changed after preview.');
    }
    await tx.auditLog.create({
      data: { actorId: actor.id, action: 'entity.seo.upsert', entityType: 'entity_seo', entityId: `${entityType}:${entityId}`, detail: `index:${indexing} follow:${following}` },
    });
  });
}

/** Updates only the indexing flag while preserving the other SEO overrides. */
export async function setEntitySeoNoindex(
  actor: Actor,
  entityType: LandingEntityType,
  entityId: string,
  noindex: boolean,
): Promise<EntitySeo> {
  requireEntityPerm(actor, entityType);
  await assertEntityExists(entityType, entityId);
  // SEO-INT-02 — the unified preference moves with the legacy boolean, so this
  // older entry point cannot leave the two fields contradicting each other.
  // `false` becomes AUTO, never INDEX.
  const indexPolicy: IndexingPreference = noindex ? 'NOINDEX' : 'AUTO';
  const row = await prisma.entitySeo.upsert({
    where: { entityType_entityId: { entityType, entityId } },
    create: { entityType, entityId, noindex, indexPolicy, updatedById: actor.id },
    update: { noindex, indexPolicy, updatedById: actor.id },
  });
  await audit(actor.id, 'entity.seo.upsert', 'entity_seo', `${entityType}:${entityId}`, noindex ? 'noindex' : 'index');
  return row;
}

/**
 * Merge editor SEO overrides onto a page's derived metadata, for `buildMetadata`.
 * Overrides fall back to derived values; `noindex` is additive-only (derived OR editor),
 * so an editor can never force-index a content-based-noindex page (Safeguard 2).
 *
 * Robots (Batch S3), combined most-restrictively:
 *   - editor `EntitySeo.noindex`  → noindex, FOLLOW (EDITOR_NOINDEX — must not block links)
 *   - content `derivedNoindex`    → noindex, nofollow (LEGACY_NOINDEX — unchanged route policy)
 *   - neither                     → index, follow
 *
 * SEO-01 adds `derivedNoindexKeepsFollow`. A route that sets it gets
 * noindex, FOLLOW for its content-based noindex instead of noindex, nofollow.
 * It exists because the two cases are genuinely different: a SOFT-404 (a slug
 * naming nothing) has no links worth following, while a real editorial archive
 * withheld from the index for being thin still carries legitimate links to
 * published articles — and `nofollow` there throws away internal signal for no
 * benefit. The default is unchanged, so every existing caller keeps its policy.
 */
export interface DerivedMeta {
  title: string;
  description: string;
  path: string;
  image?: string;
  type?: 'website' | 'article';
  derivedNoindex?: boolean;
  /**
   * SEO-01 — when `derivedNoindex` applies, keep `follow`. For public editorial
   * archives, whose outbound links are real. Ignored unless `derivedNoindex`.
   */
  derivedNoindexKeepsFollow?: boolean;
  /**
   * SEO-INT-02 — a MANDATORY protection an owner may not lift (draft, private,
   * archived, preview, non-production, a route that does not exist, an empty
   * placeholder). Distinct from `derivedNoindex`, which is the editorial
   * thin-content rule an explicit INDEX preference MAY lift.
   */
  protection?: MandatoryProtection | null;
  /** SEO-INT-02 — set false where owner PROMOTION must not apply at all. */
  overridable?: boolean;
  /**
   * SEO-INT-02 — keep `follow` while `protection` applies. Supplied only where
   * a route's existing directive differs from the protection's default.
   */
  protectionKeepsFollow?: boolean;
  /** SEO-INT-02 — the page type's global default. Default true (indexed). */
  typeDefaultIndex?: boolean;
}

/** The EntitySeo fields the unified resolver reads. A null row means "no overrides". */
export type EntitySeoPolicyFields = Pick<EntitySeo, 'noindex' | 'indexPolicy' | 'followPolicy' | 'canonicalOverride'>;

/**
 * SEO-INT-02 — THE single resolution of a landing entity's indexing policy.
 *
 * Both the public page (through `mergeSeoMeta`) and the admin editors (through
 * `describeEntitySeoPolicy`) call this, so what an operator is shown is what
 * the page emits. The legacy `noindex` boolean is NOT consulted here: the row's
 * `indexPolicy` is authoritative and is kept in step with it on every write,
 * and a row written before the migration was backfilled from it.
 */
export function resolveEntityPolicy(
  seo: Partial<EntitySeoPolicyFields> | null,
  d: DerivedMeta,
  siteUrl: string = SITE_URL,
): ResolvedSeoPolicy {
  return resolveSeoPolicy(
    {
      path: d.path,
      // A mandatory protection is stated through `protection`; a page that
      // reaches metadata generation is otherwise being rendered publicly.
      published: true,
      protection: d.protection ?? null,
      ...(d.protectionKeepsFollow === undefined ? {} : { protectionKeepsFollow: d.protectionKeepsFollow }),
      contentEligible: d.derivedNoindex ? false : true,
      contentEligibleKeepsFollow: d.derivedNoindexKeepsFollow === true,
      overridable: d.overridable !== false,
      typeDefaultIndex: d.typeDefaultIndex !== false,
      indexing: storedIndexingPreference(seo),
      following: storedFollowingPreference(seo),
      canonical: resolveCanonical(seo?.canonicalOverride),
    },
    siteUrl,
  );
}

/**
 * Merge editor SEO overrides onto a page's derived metadata, for `buildMetadata`.
 * Overrides fall back to derived values.
 *
 * SEO-INT-02 — robots now come from the ONE resolver (`resolveEntityPolicy`),
 * replacing the local `combineRobots` chain. Behaviour for every existing row
 * is unchanged, because a row with no explicit preference resolves to AUTO:
 *
 *   derived thin-content noindex, AUTO   → noindex, nofollow  (as LEGACY_NOINDEX)
 *   ditto with `derivedNoindexKeepsFollow` → noindex, follow   (as NOINDEX_FOLLOW)
 *   owner NOINDEX on an eligible page    → noindex, follow     (as EDITOR_NOINDEX)
 *   nothing restricting                  → index, follow
 *
 * What is NEW is that an explicit owner INDEX lifts the thin-content rule — and
 * still cannot lift a `protection`, which is exactly Safeguard 2 restated:
 * an owner can never force-index a private, draft, unpublished, archived,
 * inaccessible, preview or non-production page.
 */
export function mergeSeoMeta(seo: EntitySeo | null, d: DerivedMeta): Parameters<typeof buildMetadata>[0] {
  const canonical = resolveCanonical(seo?.canonicalOverride) ?? undefined;
  const policy = resolveEntityPolicy(seo, d);
  return {
    title: seo?.seoTitle?.trim() || d.title,
    description: seo?.metaDescription?.trim() || d.description,
    path: d.path,
    image: seo?.ogImage?.trim() || d.image,
    type: d.type,
    robots: policy.robots,
    canonical,
  };
}

/** What an admin editor shows for a page's unified indexing policy. */
export interface EntitySeoPolicyView {
  indexing: IndexingPreference;
  following: FollowingPreference;
  /** e.g. "index, follow". */
  effectiveRobots: string;
  source: ResolvedSeoPolicy['source'];
  reasonCode: ResolvedSeoPolicy['reasonCode'];
  explanation: string;
  overrideAvailable: boolean;
  mandatoryProtection: MandatoryProtection | null;
  sitemapEligible: boolean;
  sitemapExclusionReason: ResolvedSeoPolicy['sitemapExclusionReason'];
}

/**
 * SEO-INT-02 §4 — the admin-facing projection of the resolver, so every editor
 * displays the stored preferences, the effective robots, the deciding level,
 * the explanation, sitemap eligibility and any mandatory restriction from the
 * SAME computation the public page uses.
 */
export function describeEntitySeoPolicy(
  seo: Partial<EntitySeoPolicyFields> | null,
  d: DerivedMeta,
  siteUrl: string = SITE_URL,
): EntitySeoPolicyView {
  const r = resolveEntityPolicy(seo, d, siteUrl);
  return {
    indexing: r.indexingPreference,
    following: r.followingPreference,
    effectiveRobots: robotsToString(r.robots),
    source: r.source,
    reasonCode: r.reasonCode,
    explanation: r.explanation,
    overrideAvailable: r.overrideAvailable,
    mandatoryProtection: r.mandatoryProtection,
    sitemapEligible: r.sitemapEligible,
    sitemapExclusionReason: r.sitemapExclusionReason,
  };
}

/**
 * Whether a landing entity is indexable: content-based eligibility AND the
 * owner's indexing preference.
 *
 * SEO-INT-02: an explicit INDEX preference now makes an entity indexable even
 * when `contentIndexable` is false, because that restriction is editorial. It
 * is the CALLER's job to pass `contentIndexable: false` only for editorial
 * eligibility — a mandatory protection must be expressed as `protection` and
 * resolved through `resolveEntityPolicy`, where no preference can lift it.
 */
export function isLandingIndexable(
  seo: Pick<EntitySeo, 'noindex' | 'indexPolicy'> | null,
  contentIndexable: boolean,
): boolean {
  const pref = storedIndexingPreference(seo);
  if (pref === 'NOINDEX') return false;
  if (pref === 'INDEX') return true;
  return contentIndexable;
}

/** Internal cleanup — called from the owning entity's delete path to avoid orphans. */
export async function deleteEntitySeoForEntity(entityType: LandingEntityType, entityId: string): Promise<void> {
  await prisma.entitySeo.deleteMany({ where: { entityType, entityId } });
}
