import 'server-only';
import { listVenueSeoSubjects, listCompetitorSeoSubjects } from '../batch12Content';
import type { LandingEntityType, EntityFaq, EntitySeo } from '@prisma/client';
import { prisma } from '../db';
import { Actor } from './guard';
import { roleHasPermission } from '../auth/rbac';
import { ServiceError } from './articleService';
import {
  assertEntityExists,
  canEditEntitySeo,
  LANDING_TYPES,
  SEO_EDIT_DELEGATED_TYPES,
  SEO_ENTITY_EDIT_PERMISSION,
  HOMEPAGE_ENTITY_ID,
  COVERAGE_PAGE_SECTIONS,
  coveragePageEntityId,
  parseCoveragePageEntityId,
} from './landingEntities';
import { listPublicCoverageEditions } from './competitionService';
import { isSubcategoryArchiveIndexable, subcategoryIndexProtection } from './subcategoryContent';
import { readIndexingPolicyConfig } from './indexingPolicySettings';
import { publicArticleWhere, isHiddenFixtureSlug } from '../fixturePolicy';
import type { MandatoryProtection } from '../seo/policy';
import { getEntitySeo } from './entitySeoService';
import { listFaqsAdmin } from './faqService';
import { PRIMARY_SECTIONS, ROUTES, categoryArchiveUrl } from '../../config/routes';
import { LEGACY_SLUGS, readInfoPageSnapshot } from './infoPageService';
import { listAssignableClassifications, type PublicClassification } from './disciplineClassificationService';

/**
 * Read model for the Landing-Page SEO & FAQ admin manager (Batch 11). Listing requires
 * either landing permission (rodeo.manage or taxonomy.manage); per-entity editing is
 * still enforced by the services. Public URL + label are computed for the UI.
 */
/**
 * SEO-INT-01A (Task C) — `seo.config` now also opens this screen.
 *
 * The two entity-management permissions stay, so every existing holder keeps
 * the access they had. The addition is what lets the SEO Manager in: the role
 * is built for exactly this work and held neither of the other two, so the
 * only screen in the CMS that edits landing SEO was closed to it.
 *
 * Listing is the weaker of the two gates on purpose, as before: it shows which
 * entities exist and whether each carries SEO. Editing any one of them is
 * decided per entity by `canEditEntitySeo`, which is what `canEdit` reports and
 * what every mutation independently enforces — so a viewer who can open this
 * page still cannot write to a family they do not hold.
 */
export function canUseLandingManager(actor: Actor): boolean {
  return roleHasPermission(actor.roles, 'rodeo.manage')
    || roleHasPermission(actor.roles, 'taxonomy.manage')
    || roleHasPermission(actor.roles, SEO_ENTITY_EDIT_PERMISSION);
}

/**
 * SEO-INT-01A (Task A) — which families this generic editor may open, DERIVED
 * from the authoritative list rather than restated.
 *
 * WHAT WAS WRONG. The admin page kept its own literal array of seven types.
 * `LANDING_TYPES` holds eleven, `listLandingEntities` emits ten groups, and
 * `permForEntity`, `entityExists` and `upsertEntitySeoAction` all accept every
 * one of them — so three families (SUBCATEGORY, SECTION, INFO_PAGE) appeared in
 * the picker, were fully supported by every layer beneath, and were silently
 * dropped by a whitelist the page re-declared. Selecting one produced an empty
 * editor and no error. Git history shows the array only ever grew additively as
 * families were added, and these three were never appended.
 *
 * Deriving it means a family added to `LANDING_TYPES` in future is editable
 * here, or is explicitly delegated below. It can no longer be forgotten.
 */
export const LANDING_MANAGER_TYPES: ReadonlyArray<LandingEntityType> =
  LANDING_TYPES.filter((t) => !SEO_EDIT_DELEGATED_TYPES.has(t));

/**
 * Where an entity whose SEO is NOT edited here is edited instead.
 *
 * Requirement A-3 is that every family the manager lists has a valid
 * destination, and requirement A-7 is that a valid selection never renders an
 * empty editor. For these two the destination is another screen, not this one:
 * writing their SEO from here would create a second, live-write path around a
 * publication workflow that exists for a reason. So the picker still lists them
 * and selecting one hands the operator the authoritative editor.
 */
export const DELEGATED_SEO_EDITORS: Readonly<Partial<Record<LandingEntityType, { module: string; path: string; reason: string }>>> = {
  AUTHOR: {
    module: 'Organization & Taxonomy → Authors',
    path: '/admin/editorial-organization/',
    reason:
      'An author profile keeps its search metadata in the Author workspace, beside the byline it describes, '
      + 'so the person who may edit the identity is the person who may edit how it appears in search.',
  },
};

/**
 * SEO-INT-01A (Task A-7/A-8) — why a selection did not open an editor.
 *
 * The empty state ("select an entity on the left") must mean ONLY that nothing
 * was selected. Every other outcome — an unknown type, a missing id, a deleted
 * row, a family edited elsewhere, a permission the actor lacks — carries one of
 * these instead, so the screen never answers a click with silence.
 */
export interface LandingSelectionNotice {
  kind: 'delegated' | 'unsupported-type' | 'missing-id' | 'not-found' | 'forbidden';
  title: string;
  body: string;
  linkLabel?: string;
  linkPath?: string;
}

export interface LandingEntityRow {
  entityType: LandingEntityType;
  entityId: string;
  label: string;
  publicUrl: string;
  hasSeo: boolean;
  noindex: boolean;
  faqCount: number;
}
export interface LandingEntityGroup { type: LandingEntityType; label: string; items: LandingEntityRow[] }

const GROUP_LABEL: Record<LandingEntityType, string> = {
  RODEO_HUB: 'Rodeo Hubs', RODEO_EVENT: 'Rodeo Events', RODEO_EDITION: 'Event Editions', DISCIPLINE: 'Disciplines', CATEGORY: 'Categories',
  VENUE: 'Venues', COMPETITOR: 'Competitors', SECTION: 'Primary Sections', SUBCATEGORY: 'Subcategories', INFO_PAGE: 'Information & Policy Pages',
  /**
   * AUTH-01F — present so this map stays total over `LandingEntityType`, which
   * is what makes the compiler the thing that catches a missing label.
   *
   * Author SEO is EDITED IN THE AUTHOR WORKSPACE, beside the identity it
   * describes, rather than in this generic list — §4 Group 06 integrates author
   * SEO "with the existing SEO architecture", which is the STORE, not a second
   * place to find the control. `listLandingEntities` therefore emits no AUTHOR
   * group, and this label exists for completeness and for any future listing.
   */
  AUTHOR: 'Author Profiles',
  /**
   * SEO-INT-02 — the homepage and edition coverage pages. Both ARE listed by
   * `listLandingEntities`: unlike AUTHOR and INFO_PAGE they have no editor of
   * their own that owns a publication workflow, so the Landing SEO manager is
   * their authoritative editor.
   */
  HOMEPAGE: 'Homepage',
  COVERAGE_PAGE: 'Edition Coverage Pages',
};

export async function listLandingEntities(actor: Actor): Promise<LandingEntityGroup[]> {
  if (!canUseLandingManager(actor)) throw new ServiceError('forbidden', 'Not permitted to manage landing content.');
  const [hubs, events, editions, disciplines, categories, subcategories, infoPages, venues, competitors, seoRows, faqRows, coverage] = await Promise.all([
    prisma.rodeoHub.findMany({ orderBy: { title: 'asc' }, select: { id: true, title: true, slug: true } }),
    prisma.rodeoEvent.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true } }),
    prisma.rodeoEventEdition.findMany({ orderBy: [{ year: 'desc' }], select: { id: true, label: true, editionSlug: true, event: { select: { slug: true } } } }),
    prisma.discipline.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, slug: true } }),
    prisma.category.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, slug: true } }),
    /**
     * Archived subcategories are listed too, deliberately. An archived archive
     * keeps its URL at HTTP 200 with `noindex`, so its SEO row still decides
     * what a search engine is told about a page that remains reachable.
     */
    prisma.subcategory.findMany({
      orderBy: [{ categoryId: 'asc' }, { sortOrder: 'asc' }],
      select: { id: true, name: true, slug: true, category: { select: { name: true } } },
    }),
    /*
      Archived info pages are listed too. An archived page keeps its row and may
      be restored, so its SEO row still describes a page that can come back —
      dropping it from this screen would hide settings that are still in force.
    */
    prisma.infoPage.findMany({
      orderBy: { slug: 'asc' },
      select: { id: true, slug: true, title: true, pageType: true, archivedAt: true },
    }),
    prisma.venue.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true } }),
    prisma.competitor.findMany({ orderBy: [{ sortOrder: 'asc' }, { fullName: 'asc' }], select: { id: true, fullName: true, slug: true } }),
    prisma.entitySeo.findMany({ select: { entityType: true, entityId: true, noindex: true } }),
    prisma.entityFaq.groupBy({ by: ['entityType', 'entityId'], _count: { _all: true } }),
    /*
      SEO-INT-02 — the editions that have at least one PUBLISHED coverage
      section, which is exactly the set of coverage URLs that exist. One batched
      query, reused from the sitemap loader, so this screen adds no per-row read.
    */
    listPublicCoverageEditions(),
  ]);
  const seoBy = new Map(seoRows.map((s) => [`${s.entityType}:${s.entityId}`, s]));
  const faqBy = new Map(faqRows.map((f) => [`${f.entityType}:${f.entityId}`, f._count._all]));
  const row = (entityType: LandingEntityType, entityId: string, label: string, publicUrl: string): LandingEntityRow => {
    const seo = seoBy.get(`${entityType}:${entityId}`);
    return { entityType, entityId, label, publicUrl, hasSeo: !!seo, noindex: !!seo?.noindex, faqCount: faqBy.get(`${entityType}:${entityId}`) ?? 0 };
  };
  return [
    { type: 'RODEO_HUB', label: GROUP_LABEL.RODEO_HUB, items: hubs.map((h) => row('RODEO_HUB', h.id, h.title, `/rodeo-events/${h.slug}/`)) },
    { type: 'RODEO_EVENT', label: GROUP_LABEL.RODEO_EVENT, items: events.map((e) => row('RODEO_EVENT', e.id, e.name, `/rodeo-events/${e.slug}/`)) },
    { type: 'RODEO_EDITION', label: GROUP_LABEL.RODEO_EDITION, items: editions.map((e) => row('RODEO_EDITION', e.id, e.label, `/rodeo-events/${e.event.slug}/${e.editionSlug}/`)) },
    { type: 'DISCIPLINE', label: GROUP_LABEL.DISCIPLINE, items: disciplines.map((d) => row('DISCIPLINE', d.id, d.name, `/disciplines/${d.slug}/`)) },
    { type: 'CATEGORY', label: GROUP_LABEL.CATEGORY, items: categories.map((c) => row('CATEGORY', c.id, c.name, categoryArchiveUrl(c.slug))) },
    /**
     * The parent section is in the LABEL but not the URL. The flat route drops
     * it, and two sections can no longer share a slug, so the label is the only
     * place an operator can still see which section a subcategory belongs to.
     */
    {
      type: 'INFO_PAGE',
      label: GROUP_LABEL.INFO_PAGE,
      items: infoPages.map((ip) => row(
        'INFO_PAGE',
        ip.id,
        `${ip.title}${ip.archivedAt ? ' — archived' : ''}`,
        // A legacy policy slug is served from its own top-level route; anything
        // else lives under /info/. Matching `LegalPageView`'s own resolution.
        (LEGACY_SLUGS as readonly string[]).includes(ip.slug) ? `/${ip.slug}/` : `/info/${ip.slug}/`,
      )),
    },
    { type: 'SUBCATEGORY', label: GROUP_LABEL.SUBCATEGORY, items: subcategories.map((s) => row('SUBCATEGORY', s.id, `${s.name} — ${s.category.name}`, ROUTES.SUBCATEGORY(s.slug))) },
    { type: 'VENUE', label: GROUP_LABEL.VENUE, items: venues.map((v) => row('VENUE', v.id, v.name, `/venues/${v.slug}/`)) },
    { type: 'COMPETITOR', label: GROUP_LABEL.COMPETITOR, items: competitors.map((c) => row('COMPETITOR', c.id, c.fullName, `/competitors/${c.slug}/`)) },
    { type: 'SECTION', label: GROUP_LABEL.SECTION, items: Object.values(PRIMARY_SECTIONS).map((s) => row('SECTION', s.id, s.name, s.path)) },
    /*
      SEO-INT-02 — the homepage, as one row. It is listed here rather than given
      a screen of its own because its indexing policy is resolved by the same
      resolver and stored in the same table as every other family's.
    */
    { type: 'HOMEPAGE', label: GROUP_LABEL.HOMEPAGE, items: [row('HOMEPAGE', HOMEPAGE_ENTITY_ID, 'Homepage', '/')] },
    /*
      SEO-INT-02 — one row per PUBLISHED coverage section, because the schedule,
      results and standings of an edition are three URLs indexed on their own
      merits. A section with nothing published is not listed: it is an empty
      placeholder that no preference may index, so there is nothing to decide.
    */
    {
      type: 'COVERAGE_PAGE',
      label: GROUP_LABEL.COVERAGE_PAGE,
      items: coverage.flatMap((c) => COVERAGE_PAGE_SECTIONS
        .filter((section) => c[section])
        .map((section) => row(
          'COVERAGE_PAGE',
          coveragePageEntityId(c.editionId, section),
          `${c.eventSlug} ${c.editionSlug} — ${section}`,
          `/rodeo-events/${c.eventSlug}/${c.editionSlug}/${section}/`,
        ))),
    },
  ];
}

export interface LandingDetail {
  entityType: LandingEntityType;
  entityId: string;
  label: string;
  publicUrl: string;
  canEdit: boolean;
  seo: EntitySeo | null;
  faqs: EntityFaq[];
  /**
   * SEO-INT-02 §4 — everything the shared indexing control needs to resolve
   * this page's policy, computed from the SAME rules the public page applies.
   * It is NOT a second decision: the control feeds it to `resolveSeoPolicy`,
   * which is the one resolver, so what the operator is shown is what the page
   * emits.
   */
  policyContext: {
    protection: MandatoryProtection | null;
    protectionKeepsFollow?: boolean;
    contentEligible: boolean;
    contentEligibleKeepsFollow?: boolean;
    overridable: boolean;
    typeDefaultIndex: boolean;
    /** Why automatic eligibility decided as it did, for the editor's notice. */
    eligibilityNote?: string;
    /**
     * FINAL-SEO-RELEASE-01 §1 — when a saved value actually reaches the public
     * page, for a family that publishes by snapshot rather than live.
     *
     * Present ONLY when "saved" and "live" are different things. Its absence
     * means a save takes effect immediately, which is true of every other
     * family, so the editor never has to guess which kind of page it is on.
     */
    publicationNote?: string;
  };
  /**
   * Editable discipline fields. Issue 03 added `name`, `image`, `imageCredit`
   * and the evergreen `guide` — previously the loader exposed four fields and
   * the guide JSON was unreachable from any admin screen, so eleven of the
   * thirteen fields the public page renders had no owner.
   */
  disciplineFields?: {
    shortName: string | null;
    /** LEGACY classification text, preserved. Read-only in the editor now. */
    category: string | null;
    /** Batch 05 — the managed classification reference, or null. */
    classificationId?: string | null;
    /**
     * What the Classification select offers: active classifications, plus this
     * discipline's current one even if it has been deactivated. Empty when the
     * managed table is absent, in which case the editor falls back to the
     * compatibility vocabulary.
     */
    classificationOptions?: PublicClassification[];
    tagline: string | null;
    summary: string;
    name: string;
    image: string | null;
    imageCredit: string | null;
    guide: {
      introduction?: string;
      competitionFormat?: string;
      stockProfile?: string;
      historicBenchmark?: string;
      scoringBreakdown?: { title: string; description: string }[];
      rulesHighlights?: string[];
      terminology?: { term: string; definition: string }[];
      beginnerTips?: string[];
    };
  };
}

export async function getLandingDetail(actor: Actor, entityType: LandingEntityType, entityId: string): Promise<LandingDetail> {
  if (!canUseLandingManager(actor)) throw new ServiceError('forbidden', 'Not permitted to manage landing content.');
  await assertEntityExists(entityType, entityId);
  // Resolve label + public URL for the chosen entity.
  let label = entityId;
  let publicUrl = '#';
  if (entityType === 'RODEO_HUB') { const h = await prisma.rodeoHub.findUniqueOrThrow({ where: { id: entityId }, select: { title: true, slug: true } }); label = h.title; publicUrl = `/rodeo-events/${h.slug}/`; }
  else if (entityType === 'RODEO_EVENT') { const e = await prisma.rodeoEvent.findUniqueOrThrow({ where: { id: entityId }, select: { name: true, slug: true } }); label = e.name; publicUrl = `/rodeo-events/${e.slug}/`; }
  else if (entityType === 'RODEO_EDITION') { const e = await prisma.rodeoEventEdition.findUniqueOrThrow({ where: { id: entityId }, select: { label: true, editionSlug: true, event: { select: { slug: true } } } }); label = e.label; publicUrl = `/rodeo-events/${e.event.slug}/${e.editionSlug}/`; }
  let disciplineFields: LandingDetail['disciplineFields'];
  if (entityType === 'DISCIPLINE') {
    const d = await prisma.discipline.findUniqueOrThrow({
      where: { id: entityId },
      select: { name: true, slug: true, shortName: true, category: true, classificationId: true, tagline: true, summary: true, image: true, imageCredit: true, guide: true },
    });
    label = d.name;
    publicUrl = `/disciplines/${d.slug}/`;
    // The stored guide may be null (a discipline created from the admin) or a
    // JSON object. Anything that is not a plain object reads as empty rather
    // than crashing the editor; the write path still preserves the original.
    const guide = (d.guide && typeof d.guide === 'object' && !Array.isArray(d.guide)
      ? (d.guide as NonNullable<LandingDetail['disciplineFields']>['guide'])
      : {});
    disciplineFields = {
      shortName: d.shortName, category: d.category, tagline: d.tagline, summary: d.summary,
      name: d.name, image: d.image, imageCredit: d.imageCredit, guide,
      /**
       * Batch 05 — the managed classification reference, plus the options to
       * offer. `listAssignableClassifications(d.classificationId)` deliberately
       * includes this discipline's CURRENT classification even if it has since
       * been deactivated: otherwise the select renders with nothing chosen and
       * the next save silently clears a real assignment.
       */
      classificationId: d.classificationId,
      classificationOptions: await listAssignableClassifications(d.classificationId).catch(() => []),
    };
  }
  else if (entityType === 'CATEGORY') { const c = await prisma.category.findUniqueOrThrow({ where: { id: entityId }, select: { name: true, slug: true } }); label = c.name; publicUrl = categoryArchiveUrl(c.slug); }
  else if (entityType === 'VENUE') { const v = await prisma.venue.findUniqueOrThrow({ where: { id: entityId }, select: { name: true, slug: true } }); label = v.name; publicUrl = `/venues/${v.slug}/`; }
  else if (entityType === 'COMPETITOR') { const c = await prisma.competitor.findUniqueOrThrow({ where: { id: entityId }, select: { fullName: true, slug: true } }); label = c.fullName; publicUrl = `/competitors/${c.slug}/`; }
  /*
    SEO-INT-01A-FIX — `Object.hasOwn` guards the READ as well.

    `assertEntityExists` above now rejects a prototype key, so this line is no
    longer reachable with one. It is still written this way because the bug was
    never the existence check alone: a bare `PRIMARY_SECTIONS[entityId]` lookup
    yields a truthy `Object`/`Object.prototype`/function for an inherited key,
    and `if (s)` waves it through. Keeping the own-property test here means a
    future caller that reaches this function without the assertion cannot
    resurrect the same broken detail.
  */
  else if (entityType === 'SECTION') {
    if (Object.hasOwn(PRIMARY_SECTIONS, entityId)) {
      const s = PRIMARY_SECTIONS[entityId];
      label = s.name;
      publicUrl = s.path;
    }
  }
  /*
    SEO-INT-01A (Task A-4) — SUBCATEGORY and INFO_PAGE had no branch here.

    They were unreachable, so nothing exposed it: the generic fallbacks left
    `label` as the raw UUID and `publicUrl` as "#", which would have shown the
    operator a hex string above a dead "View page" link the moment the
    whitelist was fixed. Both now resolve the same way their rows do in
    `listLandingEntities`, so the picker and the editor agree.
  */
  else if (entityType === 'SUBCATEGORY') {
    const s = await prisma.subcategory.findUniqueOrThrow({
      where: { id: entityId },
      select: { name: true, slug: true, archivedAt: true, category: { select: { name: true } } },
    });
    // The parent section is in the label but not the URL — the flat route drops
    // it, and the label is the only place an operator still sees which section
    // a subcategory belongs to.
    label = `${s.name} — ${s.category.name}${s.archivedAt ? ' — archived' : ''}`;
    publicUrl = ROUTES.SUBCATEGORY(s.slug);
  }
  else if (entityType === 'INFO_PAGE') {
    const p = await prisma.infoPage.findUniqueOrThrow({
      where: { id: entityId },
      select: { title: true, slug: true, archivedAt: true },
    });
    label = `${p.title}${p.archivedAt ? ' — archived' : ''}`;
    // A legacy policy slug is served from its own top-level route; anything
    // else lives under /info/. Matching `LegalPageView`'s own resolution.
    publicUrl = (LEGACY_SLUGS as readonly string[]).includes(p.slug) ? `/${p.slug}/` : `/info/${p.slug}/`;
  }
  else if (entityType === 'HOMEPAGE') { label = 'Homepage'; publicUrl = '/'; }
  else if (entityType === 'COVERAGE_PAGE') {
    // `assertEntityExists` has already rejected a malformed id and a missing
    // edition, so this parse cannot fail; it is re-checked rather than asserted
    // so a future caller reaching here without the assertion cannot produce a
    // detail with a dead "View page" link.
    const parsed = parseCoveragePageEntityId(entityId);
    if (parsed) {
      const ed = await prisma.rodeoEventEdition.findUniqueOrThrow({
        where: { id: parsed.editionId },
        select: { label: true, editionSlug: true, event: { select: { name: true, slug: true } } },
      });
      label = `${ed.event.name} ${ed.label} — ${parsed.section}`;
      publicUrl = `/rodeo-events/${ed.event.slug}/${ed.editionSlug}/${parsed.section}/`;
    }
  }
  // canEdit = holds the entity's owning permission, or site-wide SEO editing
  // for a family that is not delegated to its own workflow (SEO-INT-01A).
  const canEdit = canEditEntitySeo(actor, entityType);
  const [seo, faqs] = await Promise.all([getEntitySeo(entityType, entityId), listFaqsAdmin(actor, entityType, entityId).catch(() => [])]);
  const policyContext = await loadLandingPolicyContext(entityType, entityId, seo);
  return { entityType, entityId, label, publicUrl, canEdit, seo, faqs, disciplineFields, policyContext };
}

/**
 * SEO-INT-02 §4 — the page's automatic eligibility and any mandatory
 * protection, per family, mirroring the rule the public page uses.
 *
 * Only the families whose pages actually HAVE a content rule are computed; the
 * rest are eligible with the page type's default, which is what their pages
 * render. A family added later without a branch here is shown as eligible —
 * the same default its page would take — rather than silently mis-reported as
 * restricted.
 */
async function loadLandingPolicyContext(
  entityType: LandingEntityType,
  entityId: string,
  seo: EntitySeo | null,
): Promise<LandingDetail['policyContext']> {
  const base = { protection: null as MandatoryProtection | null, contentEligible: true, overridable: true, typeDefaultIndex: true };

  /**
   * An information or policy page renders from `publishedSnapshot.seo`, and so
   * does the sitemap. Saving here records the decision on the live `EntitySeo`
   * row, which `publishInfoPage` re-reads at the moment it snapshots — so the
   * value is kept, and it goes public with the next publish, not with this save.
   * Saying so is the whole reason `seo.config` can be trusted with this family.
   */
  if (entityType === 'INFO_PAGE') {
    const page = await prisma.infoPage.findUnique({
      where: { id: entityId },
      select: { slug: true, status: true, archivedAt: true, publishedSnapshot: true },
    });
    const live = readInfoPageSnapshot(page?.publishedSnapshot ?? null);
    const publicationNote = page?.archivedAt
      ? 'This page is archived, so nothing saved here is public. Restore it in Info & Legal Pages first.'
      : live
        ? 'Saved immediately, public at the next publish. This page serves its approved snapshot, so the public page '
          + 'and the sitemap keep showing the previously published search settings until someone with publishing '
          + 'rights publishes it again in Info & Legal Pages.'
        : 'Saved immediately, public once this page is published for the first time in Info & Legal Pages. Until then '
          + 'the page has no approved snapshot, so these settings affect nothing public.';
    return { ...base, protection: page?.archivedAt ? 'archived' : null, publicationNote };
  }

  if (entityType === 'SUBCATEGORY') {
    const [sub, count, config] = await Promise.all([
      prisma.subcategory.findUniqueOrThrow({ where: { id: entityId }, select: { archivedAt: true, guide: true } }),
      prisma.article.count({ where: { ...publicArticleWhere(), subcategoryId: entityId } }),
      readIndexingPolicyConfig(),
    ]);
    const eligible = isSubcategoryArchiveIndexable({
      archived: !!sub.archivedAt,
      publishedArticleCount: count,
      intro: seo?.intro,
      guide: sub.guide,
      minPublishedArticles: config.minPublishedArticles,
    });
    return {
      ...base,
      protection: subcategoryIndexProtection({ archived: !!sub.archivedAt, publishedArticleCount: count }),
      protectionKeepsFollow: true,
      contentEligible: eligible,
      contentEligibleKeepsFollow: true,
      eligibilityNote: `${count} published article(s); the configured minimum is ${config.minPublishedArticles}, `
        + 'and an editor-written intro or guide also qualifies.',
    };
  }

  if (entityType === 'DISCIPLINE') {
    const d = await prisma.discipline.findUniqueOrThrow({ where: { id: entityId }, select: { archivedAt: true } });
    return {
      ...base,
      protection: d.archivedAt ? 'archived' : null,
      protectionKeepsFollow: false,
      eligibilityNote: d.archivedAt ? 'This discipline is archived.' : undefined,
    };
  }

  if (entityType === 'RODEO_HUB') {
    const h = await prisma.rodeoHub.findUniqueOrThrow({
      where: { id: entityId },
      select: { hubEvents: { select: { event: { select: { slug: true } } } }, _count: { select: { articles: { where: { article: publicArticleWhere() } } } } },
    });
    const visibleEvents = h.hubEvents.filter((he) => !isHiddenFixtureSlug(he.event.slug)).length;
    return {
      ...base,
      contentEligible: visibleEvents > 0 || h._count.articles > 0,
      eligibilityNote: `${visibleEvents} visible event(s) and ${h._count.articles} published article(s).`,
    };
  }

  if (entityType === 'RODEO_EVENT') {
    const e = await prisma.rodeoEvent.findUniqueOrThrow({
      where: { id: entityId },
      select: { description: true, _count: { select: { editions: true, articles: { where: { article: publicArticleWhere() } } } } },
    });
    return {
      ...base,
      contentEligible: e._count.editions > 0 || e._count.articles > 0 || !!e.description,
      eligibilityNote: `${e._count.editions} edition(s), ${e._count.articles} published article(s)`
        + `${e.description ? ', and a description' : ', and no description'}.`,
    };
  }

  if (entityType === 'VENUE' || entityType === 'COMPETITOR') {
    const [profile] = await (entityType === 'VENUE' ? listVenueSeoSubjects(entityId) : listCompetitorSeoSubjects(entityId));
    if (!profile) return { ...base, protection: 'missing-route' };
    return { ...base, ...profile };
  }

  if (entityType === 'COVERAGE_PAGE') {
    // Listed only when the section has published rows, so it is eligible. An
    // empty section is an `empty-placeholder` protection on the page itself and
    // never appears in this editor.
    return { ...base, eligibilityNote: 'This coverage section has published, verified rows.' };
  }

  return base;
}
