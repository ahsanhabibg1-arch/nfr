import { publicAuthorWhere } from '../cms/authorContent';
import { readAuthorSnapshot } from '../cms/authorSnapshot';
import { isProfileSubstantive } from '../cms/authorProfile';
import 'server-only';
import type { MetadataRoute } from 'next';
import { Prisma, type LandingEntityType } from '@prisma/client';
import { prisma } from '../db';
import { SITE_URL } from '../seo';
import { articleUrl, PRIMARY_SECTIONS, categoryArchiveSlug, categoryArchiveUrl, canonicalCategorySlug } from '../../config/routes';
import { LEGAL_PAGES, isLegalPageIndexable } from '../../config/legalPages';
import { isSubcategoryArchiveIndexable, subcategoryIndexProtection } from '../cms/subcategoryContent';
import { publishedSeoPolicy, readInfoPageSnapshot } from '../cms/infoPageService';
import { HOMEPAGE_ENTITY_ID, coveragePageEntityId } from '../cms/landingEntities';
import { publicArticleWhere, isHiddenFixtureSlug } from '../fixturePolicy';
import { publicRodeoWhere, publicEditionWhere } from '../cms/lifecycle';
import { resolveCanonical } from '../cms/entitySeoService';
import { listVenueSeoSubjects, listCompetitorSeoSubjects } from '../batch12Content';
import { getPublished, type CoverageConfig } from '../cms/siteConfigService';
import { listPublicCoverageEditions } from '../cms/competitionService';
import { resolveArticleCanonical } from './canonical';
import {
  type SeoSubject, type SitemapExclusionReason, type UnifiedPolicySubject,
  type IndexingPreference, type FollowingPreference,
  sitemapExclusionReason, newestDate,
  storedIndexingPreference, storedFollowingPreference,
} from './policy';
import { readIndexingPolicyConfig } from '../cms/indexingPolicySettings';

/**
 * Batch S / S4 — sitemap entries built through the shared policy (lib/seo/policy.ts).
 *
 * Each content type keeps its EXISTING eligibility rules (mirrored from the page that
 * renders it) and is then filtered by the same policy for every type: published →
 * indexable (content rule + stored robots + EntitySeo noindex) → self-canonical.
 * One batched query per type — no per-URL database reads.
 *
 * lastModified (Next 16 `MetadataRoute.Sitemap` declares it optional and only writes
 * <lastmod> when set — node_modules/next/.../resolve-route-data.js): real timestamps only.
 *   home      newest of PageLayout('homepage').publishedAt and newest article updatedAt
 *   sections  newest of SectionConfig.updatedAt, PageLayout('section:<key>').publishedAt and
 *             the section's newest article updatedAt
 *   category  the category's newest article updatedAt (its listing is exactly those articles)
 *   articles  Article.updatedAt
 *   coverage  newest updatedAt of the published+verified rows for that page
 *   legal     InfoPage.updatedAt when a published DB version exists
 *   others    omitted — disciplines, hubs, events, editions, venues, competitors and the two
 *             directory indexes have no trustworthy modification timestamp; the current time
 *             is never substituted.
 */

type Freq = NonNullable<MetadataRoute.Sitemap[number]['changeFrequency']>;

export interface SitemapCandidate {
  subject: UnifiedPolicySubject & { target?: { type: LandingEntityType; id: string; updatedAt: string | null } | { type: 'ARTICLE'; id: string; version: number } };
  /** Content family, for reporting/tests (e.g. "article", "rodeo-hub"). */
  family: string;
  title?: string;
  lastModified?: Date;
  changeFrequency: Freq;
  priority: number;
}

export interface SitemapEvaluation {
  entries: MetadataRoute.Sitemap;
  included: SitemapCandidate[];
  excluded: { candidate: SitemapCandidate; reason: SitemapExclusionReason | 'duplicate-url' }[];
}

/** Pure: apply the shared policy to candidates (order preserved, duplicate URLs dropped). */
export function evaluateSitemap(candidates: SitemapCandidate[], siteUrl: string = SITE_URL): SitemapEvaluation {
  const base = siteUrl.replace(/\/+$/, '');
  const seen = new Set<string>();
  const out: SitemapEvaluation = { entries: [], included: [], excluded: [] };
  for (const c of candidates) {
    const reason = sitemapExclusionReason(c.subject, base);
    if (reason) { out.excluded.push({ candidate: c, reason }); continue; }
    const url = `${base}${c.subject.path}`;
    if (seen.has(url)) { out.excluded.push({ candidate: c, reason: 'duplicate-url' }); continue; }
    seen.add(url);
    out.included.push(c);
    out.entries.push({
      url,
      ...(c.lastModified ? { lastModified: c.lastModified } : {}),
      changeFrequency: c.changeFrequency,
      priority: c.priority,
    });
  }
  return out;
}

// SEO-01: one definition, shared with the route and the page (config/routes.ts).
const slugifyCategory = categoryArchiveSlug;

/** Load every sitemap candidate with its type's existing rules (server only). */
export async function loadSitemapCandidates({ includeTimestamps = true } = {}): Promise<SitemapCandidate[]> {
  const sectionKeys = Object.keys(PRIMARY_SECTIONS);
  // SEO-INT-02 §3 — one read of the configured automatic-eligibility minimum
  // for the whole build (memoised per request); no per-URL query is added.
  const indexingConfig = await readIndexingPolicyConfig();
  const [
    articles, entitySeo, sectionConfigs, layouts, categories, disciplines, subcategories,
    hubs, events, editions, venues, competitors, coverage, infoPages, managedLegalPages,
    authors, coverageConfig,
  ] = await Promise.all([
    prisma.article.findMany({
      where: publicArticleWhere(),
      // SEO-INT-02: the unified preferences join the select, so the sitemap
      // resolves an article's policy from the same fields the page does.
      select: { id: true, version: true, slug: true, title: true, updatedAt: true, category: { select: { name: true, slug: true } }, subcategoryTaxon: { select: { slug: true } }, seo: { select: { robots: true, canonicalUrl: true, indexPolicy: true, followPolicy: true } } },
      orderBy: { publishedAt: 'desc' },
    }),
    // SEO-01: `intro` joins the select because subcategory indexability now reads it.
    // SEO-INT-02: `indexPolicy`/`followPolicy` join the select; `noindex` stays
    // as the fallback for a row that predates the backfill.
    prisma.entitySeo.findMany({ select: { entityType: true, entityId: true, noindex: true, indexPolicy: true, followPolicy: true, canonicalOverride: true, intro: true, updatedAt: true } }),
    includeTimestamps ? prisma.sectionConfig.findMany({ where: { sectionKey: { in: sectionKeys } }, select: { sectionKey: true, updatedAt: true } }) : [],
    includeTimestamps ? prisma.pageLayout.findMany({ where: { pageKey: { in: ['homepage', ...sectionKeys.map((k) => `section:${k}`)] } }, select: { pageKey: true, publishedAt: true } }) : [],
    prisma.category.findMany({ select: { id: true, slug: true, name: true } }),
    prisma.discipline.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, slug: true, name: true, archivedAt: true } }),
    // SEO-INT-01A: `guide` joins the select because subcategory indexability
    // now reads it as an editorial signal alongside `EntitySeo.intro`. Omitting
    // it here would make the sitemap disagree with the page it describes.
    prisma.subcategory.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, slug: true, name: true, archivedAt: true, guide: true } }),
    prisma.rodeoHub.findMany({
      where: publicRodeoWhere(),
      select: { id: true, slug: true, title: true, hubEvents: { select: { event: { select: { slug: true } } } }, _count: { select: { articles: { where: { article: publicArticleWhere() } } } } },
    }),
    prisma.rodeoEvent.findMany({
      where: publicRodeoWhere(),
      select: { id: true, slug: true, name: true, description: true, _count: { select: { editions: true, articles: { where: { article: publicArticleWhere() } } } } },
    }),
    prisma.rodeoEventEdition.findMany({ where: publicEditionWhere(), select: { id: true, editionSlug: true, label: true, event: { select: { slug: true, name: true } } } }),
    listVenueSeoSubjects(),
    listCompetitorSeoSubjects(),
    listPublicCoverageEditions(),
    /*
      A page is in the sitemap when it has a LIVE SNAPSHOT and is not archived
      — not when its draft happens to be marked PUBLISHED. Those two parted
      company when draft and live content were separated: a page can be live
      while its draft sits back at DRAFT because someone is editing it, and an
      archived page can still carry a stale PUBLISHED status. The snapshot is
      the only thing a reader can actually reach, so it is what the sitemap
      follows.
    */
    prisma.infoPage.findMany({
      where: { archivedAt: null, publishedSnapshot: { not: Prisma.DbNull } },
      select: { slug: true, updatedAt: true, publishedSnapshot: true },
    }),
    // A withdrawn/unpublished CMS page must not fall through to the built-in copy in the sitemap.
    prisma.infoPage.findMany({
      where: { slug: { in: LEGAL_PAGES.map((p) => p.slug) } },
      select: { slug: true },
    }),
    /*
      AUTH-01F — public author profiles.

      ONE QUERY FOR EVERY AUTHOR, with the publicly eligible article count
      joined through `_count`, because thin-profile eligibility needs it and a
      per-author count would be an N+1 inside the sitemap build. Only
      PUBLISHED, non-archived profiles are even considered: a draft or withdrawn
      profile is not a URL, so it is not a candidate to be excluded — it never
      enters the list.
    */
    prisma.author.findMany({
      where: publicAuthorWhere(),
      orderBy: { slug: 'asc' },
      select: {
        id: true, slug: true, name: true, bio: true, profileBody: true, credentials: true,
        editorialBeat: true, publishedSnapshot: true, updatedAt: true,
        _count: { select: { articles: { where: publicArticleWhere() } } },
      },
    }),
    getPublished<CoverageConfig>('coverage'),
  ]);

  const seoBy = new Map(entitySeo.map((s) => [`${s.entityType}:${s.entityId}`, s]));
  /**
   * SEO-INT-02 — the stored unified preferences, so the sitemap and the page
   * resolve the same policy. `editorNoindex` is still supplied because it is
   * what `sitemapExclusionReason` reports as the reason, and an explicit
   * `indexing` preference takes precedence over it inside the resolver.
   */
  const entity = (type: LandingEntityType, id: string | undefined): Pick<SeoSubject, 'editorNoindex' | 'canonical'> & {
    indexing: IndexingPreference; following: FollowingPreference;
    target?: SitemapCandidate['subject']['target'];
  } => {
    const s = id ? seoBy.get(`${type}:${id}`) : undefined;
    return {
      ...(id && type !== 'AUTHOR' && type !== 'INFO_PAGE' ? { target: { type, id, updatedAt: s?.updatedAt?.toISOString() ?? null } } : {}),
      editorNoindex: !!s?.noindex,
      indexing: storedIndexingPreference(s),
      following: storedFollowingPreference(s),
      canonical: resolveCanonical(s?.canonicalOverride),
    };
  };
  const layoutAt = new Map(layouts.map((l) => [l.pageKey, l.publishedAt]));
  const sectionConfigAt = new Map(sectionConfigs.map((c) => [c.sectionKey, c.updatedAt]));
  const categoryIdBySlug = new Map(categories.map((c) => [c.slug, c.id]));
  const newestArticle = (pred: (a: (typeof articles)[number]) => boolean) =>
    includeTimestamps ? articles.reduce<Date | undefined>((current, article) =>
      pred(article) ? newestDate(current, article.updatedAt) : current, undefined) : undefined;

  const out: SitemapCandidate[] = [];

  // Home
  out.push({
    // SEO-INT-02 — the homepage is a managed entity now (LandingEntityType
    // HOMEPAGE, entityId "homepage"), so its indexing policy is editable in the
    // same editor and resolved by the same resolver as every other family.
    family: 'home', title: 'Homepage', subject: { path: '/', published: true, ...entity('HOMEPAGE', HOMEPAGE_ENTITY_ID) },
    lastModified: newestDate(layoutAt.get('homepage'), newestArticle(() => true)),
    changeFrequency: 'daily', priority: 1,
  });

  /**
   * Stage 06-R (R-04) — the site-wide editorial archive.
   *
   * ONLY the base URL. Paginated, searched, sorted and category-filtered views
   * are deliberately absent: `/coverage/?page=2` is self-canonical and
   * crawlable from the `rel="next"` link, but listing an unbounded set of
   * query-string permutations here is exactly the duplicate-crawl-path problem
   * the archive's SEO policy avoids. Its `lastModified` tracks the newest
   * eligible article, because that is literally what the page lists.
   */
  out.push({
    family: 'coverage', title: coverageConfig?.heading || 'NFR Coverage Archive',
    subject: { path: '/coverage/', published: true, editorNoindex: coverageConfig?.noindex === true },
    lastModified: newestArticle(() => true),
    changeFrequency: 'daily',
    priority: 0.7,
  });

  // Sections (EntitySeo SECTION keyed by PRIMARY_SECTIONS[key].id) + their category archives
  for (const key of sectionKeys) {
    const meta = PRIMARY_SECTIONS[key];
    out.push({
      family: 'section', title: meta.name, subject: { path: meta.path, published: true, ...entity('SECTION', meta.id) },
      lastModified: newestDate(sectionConfigAt.get(key), layoutAt.get(`section:${key}`), newestArticle((a) => a.category.name === meta.categoryKey)),
      changeFrequency: 'weekly', priority: 0.8,
    });
    const catSlug = slugifyCategory(meta.categoryKey);
    out.push({
      family: 'category', title: meta.categoryKey, subject: { path: categoryArchiveUrl(catSlug), published: true, ...entity('CATEGORY', categoryIdBySlug.get(catSlug)) },
      lastModified: newestArticle((a) => a.category.slug === catSlug),
      changeFrequency: 'weekly', priority: 0.5,
    });
  }

  /**
   * Stage 03 (R-1) — administrator-created category archives, conditionally.
   *
   * Stage 02 made a managed category usable and publicly reachable, but the
   * sitemap still listed only the five foundational archives, so a real,
   * populated section of the site was never offered to search engines.
   *
   * ELIGIBILITY — all of these, and nothing beyond them:
   *   - the archive resolves (a `Category` row exists, which is what this list is);
   *   - it holds at least one PUBLISHED article. `articles` is already filtered
   *     by `publicArticleWhere()`, so drafts, archived and hidden fixtures are
   *     excluded by construction — an empty or draft-only category produces no
   *     entry;
   *   - it is not one of the five canonical archives, which are pushed above.
   *
   * NO MINIMUM ARTICLE COUNT beyond "has published content" is invented here.
   *
   * EDITOR NOINDEX AND CANONICAL ARE NOT DECIDED HERE. `entity('CATEGORY', id)`
   * attaches the stored `EntitySeo`, and the shared evaluator applies noindex,
   * canonical ownership and URL de-duplication exactly as it does for every
   * other family — so sitemap inclusion cannot override SEO Intelligence.
   *
   * COSTS NOTHING EXTRA: both `categories` and `articles` are already loaded.
   */
  const canonicalCategorySlugs = new Set(
    sectionKeys.map((key) => slugifyCategory(PRIMARY_SECTIONS[key].categoryKey)),
  );
  const publishedCountBySlug = new Map<string, number>();
  for (const a of articles) {
    publishedCountBySlug.set(a.category.slug, (publishedCountBySlug.get(a.category.slug) ?? 0) + 1);
  }
  for (const cat of categories) {
    if (canonicalCategorySlugs.has(cat.slug) || canonicalCategorySlug(cat.slug) !== cat.slug) continue;
    out.push({
      family: 'category', title: cat.name,
      subject: { path: categoryArchiveUrl(cat.slug), published: true, sitemapType: (publishedCountBySlug.get(cat.slug) ?? 0) > 0, ...entity('CATEGORY', cat.id) },
      lastModified: newestArticle((a) => a.category.slug === cat.slug),
      changeFrequency: 'weekly', priority: 0.5,
    });
  }

  // Disciplines (no content-based noindex on the page)
  for (const d of disciplines) {
    out.push({ family: 'discipline', title: d.name, subject: { path: `/disciplines/${d.slug}/`, published: true, protection: d.archivedAt ? 'archived' : null, protectionKeepsFollow: false, ...entity('DISCIPLINE', d.id) }, changeFrequency: 'monthly', priority: 0.6 });
  }

  /**
   * Subcategory archives — only the ones that earn a place.
   *
   * An archive is listed when `isSubcategoryArchiveIndexable` says so — the
   * same function the page itself calls to decide its robots directive. The two
   * must agree: a sitemap entry for a `noindex` page is a contradiction search
   * engines report back.
   */
  const publishedBySubcategorySlug = new Map<string, number>();
  for (const a of articles) {
    const slug = a.subcategoryTaxon?.slug;
    if (slug) publishedBySubcategorySlug.set(slug, (publishedBySubcategorySlug.get(slug) ?? 0) + 1);
  }
  for (const sub of subcategories) {
    const count = publishedBySubcategorySlug.get(sub.slug) ?? 0;
    /*
      SEO-01 — the SAME function the page calls, so the two cannot disagree.
      This loop previously re-stated the rule as `count < THRESHOLD`; once the
      page also accepted an editor-written intro, a re-statement would have
      silently dropped newly indexable archives from the sitemap.
    */
    /*
      SEO-INT-02 — the candidate is ALWAYS pushed and the shared resolver
      decides, instead of this loop filtering it out first.

      That matters because an explicit owner INDEX preference may now lift the
      thin-content restriction. A `continue` here would have dropped such an
      archive from the sitemap while the page itself rendered `index, follow` —
      the page/sitemap contradiction this module's header forbids. The rule is
      unchanged: it is carried as `contentEligible` (editorial, overridable) and
      `protection` (archived / nothing published, never overridable).
    */
    const subProtection = subcategoryIndexProtection({ archived: !!sub.archivedAt, publishedArticleCount: count });
    out.push({
      family: 'subcategory', title: sub.name,
      subject: {
        path: `/${sub.slug}/`,
        published: true,
        protection: subProtection,
        protectionKeepsFollow: true,
        contentEligible: isSubcategoryArchiveIndexable({
          archived: !!sub.archivedAt,
          publishedArticleCount: count,
          intro: seoBy.get(`SUBCATEGORY:${sub.id}`)?.intro,
          guide: sub.guide,
          minPublishedArticles: indexingConfig.minPublishedArticles,
        }),
        // The archive's links are real published articles (SEO-01).
        contentEligibleKeepsFollow: true,
        ...entity('SUBCATEGORY', sub.id),
      },
      lastModified: newestArticle((a) => a.subcategoryTaxon?.slug === sub.slug),
      changeFrequency: 'weekly', priority: 0.6,
    });
  }

  // Articles — stored ArticleSeo robots + same-site canonical (as rendered by S1)
  for (const a of articles) {
    const path = articleUrl({ slug: a.slug, subcategoryRef: a.subcategoryTaxon });
    out.push({
      family: 'article', title: a.title,
      subject: {
        /*
          An article with a subcategory lives at `/<subcategory>/<slug>/` and
          `/articles/<slug>/` 308s to it. Listing the old path would fill the
          sitemap with redirects, which is exactly what a sitemap must not
          contain.
        */
        path, published: true,
        target: { type: 'ARTICLE', id: a.id, version: a.version },
        storedRobots: a.seo ? a.seo.robots : undefined,
        // SEO-INT-02 — the stored preferences decide; `robots` above remains
        // the legacy mirror and the reason reported for an excluded article.
        ...(a.seo ? { indexing: a.seo.indexPolicy, following: a.seo.followPolicy } : {}),
        // Batch 02 Task E: the same resolver the renderer uses, so a stale
        // legacy canonical can no longer drop an article from the sitemap
        // while the page itself renders as self-canonical.
        canonical: resolveArticleCanonical(
          a.seo?.canonicalUrl,
          path,
          a.slug,
          SITE_URL,
        ),
      },
      lastModified: a.updatedAt, changeFrequency: 'weekly', priority: 0.7,
    });
  }

  // Rodeo: hubs + events share /rodeo-events/<slug>/ (event takes precedence, as resolveRodeoEntity)
  const eventSlugs = new Set(events.map((e) => e.slug));
  for (const h of hubs) {
    const visibleEvents = h.hubEvents.filter((he) => !isHiddenFixtureSlug(he.event.slug)).length;
    out.push({
      family: 'rodeo-hub', title: h.title,
      subject: {
        path: `/rodeo-events/${h.slug}/`,
        published: !eventSlugs.has(h.slug), // shadowed by an event with the same slug → never renders
        contentEligible: visibleEvents > 0 || h._count.articles > 0, // = getPublicHubBySlug().indexable
        ...entity('RODEO_HUB', h.id),
      },
      changeFrequency: 'monthly', priority: 0.5,
    });
  }
  for (const e of events) {
    out.push({
      family: 'rodeo-event', title: e.name,
      subject: {
        path: `/rodeo-events/${e.slug}/`, published: true,
        contentEligible: e._count.editions > 0 || e._count.articles > 0 || !!e.description, // = getPublicEventBySlug().indexable
        ...entity('RODEO_EVENT', e.id),
      },
      changeFrequency: 'monthly', priority: 0.6,
    });
  }
  for (const ed of editions) {
    out.push({ family: 'rodeo-edition', title: `${ed.event.name}: ${ed.label}`, subject: { path: `/rodeo-events/${ed.event.slug}/${ed.editionSlug}/`, published: true, ...entity('RODEO_EDITION', ed.id) }, changeFrequency: 'weekly', priority: 0.6 });
  }

  // Directory indexes (unfiltered listing is index, follow)
  out.push({ family: 'directory', title: 'Rodeo Competitors Directory', subject: { path: '/competitors/', published: true }, changeFrequency: 'weekly', priority: 0.6 });
  out.push({ family: 'directory', title: 'Rodeo Venues Directory', subject: { path: '/venues/', published: true }, changeFrequency: 'weekly', priority: 0.6 });

  // Venues & competitors — existing content rule (candidates) + EntitySeo policy
  for (const v of venues) out.push({ family: 'venue', title: v.name, subject: { path: `/venues/${v.slug}/`, published: true, contentEligible: v.contentEligible, protection: v.protection, protectionKeepsFollow: v.protectionKeepsFollow, ...entity('VENUE', v.id) }, changeFrequency: 'monthly', priority: 0.5 });
  for (const c of competitors) out.push({ family: 'competitor', title: c.fullName, subject: { path: `/competitors/${c.slug}/`, published: true, contentEligible: c.contentEligible, ...entity('COMPETITOR', c.id) }, changeFrequency: 'monthly', priority: 0.5 });

  /*
    AUTH-01F — the authors directory and each public profile.

    Profiles use their published content and article count for automatic
    eligibility. The owner preferences also apply to the all-articles view,
    whose page-type default keeps it out of the index and sitemap.

    The directory itself is unconditionally eligible: it is a real index page
    whose content is the roster, and when the roster is empty the page renders
    its empty state and no profile candidates exist to list anyway.
  */
  out.push({ family: 'directory', title: 'Editorial Desks & Authors', subject: { path: '/authors/', published: true }, changeFrequency: 'weekly', priority: 0.6 });
  for (const a of authors) {
    const profile = readAuthorSnapshot(a.publishedSnapshot) ?? a;
    const substantive = isProfileSubstantive({ ...profile, publishedArticleCount: a._count.articles });
    out.push({
      family: 'author', title: profile.name,
      subject: {
        path: `/authors/${a.slug}/`,
        published: true,
        contentEligible: substantive,
        contentEligibleKeepsFollow: true,
        ...entity('AUTHOR', a.id),
      },
      // A real timestamp: when the author record last changed. Never `new Date()`.
      lastModified: a.updatedAt,
      changeFrequency: 'monthly',
      priority: 0.5,
    });
    out.push({
      family: 'author', title: `${profile.name} — all articles`,
      subject: {
        path: `/authors/${a.slug}/articles/`, published: true, sitemapType: false,
        typeDefaultIndex: false, overridable: false, contentEligibleKeepsFollow: true,
        ...entity('AUTHOR', a.id),
      },
      changeFrequency: 'weekly',
      priority: 0.5,
    });
  }

  // Edition coverage — only sections with published+verified rows (page is noindex when empty)
  const editionTitles = new Map(editions.map((edition) => [edition.id, `${edition.event.name}: ${edition.label}`]));
  for (const c of coverage) {
    const base = `/rodeo-events/${c.eventSlug}/${c.editionSlug}`;
    const published = !isHiddenFixtureSlug(c.eventSlug); // page 404s for hidden fixture events
    // SEO-INT-02 — each coverage section is its own managed entity
    // (COVERAGE_PAGE, entityId "<editionId>:<section>"), so its indexing policy
    // is editable and resolved exactly like every other family's.
    const cov = (section: 'schedule' | 'results' | 'standings') => entity('COVERAGE_PAGE', coveragePageEntityId(c.editionId, section));
    const event = editionTitles.get(c.editionId);
    if (c.schedule) out.push({ family: 'coverage', title: event && `${event} schedule`, subject: { path: `${base}/schedule/`, published, ...cov('schedule') }, lastModified: c.scheduleUpdatedAt ?? undefined, changeFrequency: 'weekly', priority: 0.6 });
    if (c.results) out.push({ family: 'coverage', title: event && `${event} results`, subject: { path: `${base}/results/`, published, ...cov('results') }, lastModified: c.resultsUpdatedAt ?? undefined, changeFrequency: 'weekly', priority: 0.6 });
    if (c.standings) out.push({ family: 'coverage', title: event && `${event} standings`, subject: { path: `${base}/standings/`, published, ...cov('standings') }, lastModified: c.standingsUpdatedAt ?? undefined, changeFrequency: 'weekly', priority: 0.6 });
  }

  // Legal/info pages — same rule as LegalPageView: indexable when a published DB version
  // exists OR the config copy is owner-approved; otherwise rendered noindex.
  const managedLegalSlugs = new Set(managedLegalPages.map((p) => p.slug));
  /**
   * An operator can mark a LIVE page noindex through Landing SEO, and that
   * setting is captured in the published snapshot. A sitemap entry for a page
   * that renders `noindex` is a contradiction search engines report back, so
   * the two are read from the same place.
   */
  /*
    SEO-INT-02 — the snapshot's UNIFIED preference, read through the same helper
    the page uses (`publishedSeoPolicy`), so a snapshot published before this
    mission resolves through its legacy `noindex` boolean and the two agree.
  */
  const infoPolicyBySlug = new Map(
    infoPages.flatMap((p) => {
      const snap = readInfoPageSnapshot(p.publishedSnapshot);
      if (!snap) return [];
      return [[p.slug, { title: snap.title, policy: { ...publishedSeoPolicy(snap.seo), canonical: snap.seo?.canonicalOverride } }] as const];
    }),
  );
  const infoAt = new Map(infoPages.filter((p) => infoPolicyBySlug.has(p.slug)).map((p) => [p.slug, p.updatedAt]));
  const infoPolicy = (slug: string) => infoPolicyBySlug.get(slug)?.policy ?? { indexing: 'AUTO' as const, following: 'AUTO' as const };

  for (const p of LEGAL_PAGES) {
    out.push({
      family: 'legal', title: infoPolicyBySlug.get(p.slug)?.title ?? p.title,
      subject: {
        path: p.path,
        published: infoAt.has(p.slug) || !managedLegalSlugs.has(p.slug),
        contentEligible: infoAt.has(p.slug) || (!managedLegalSlugs.has(p.slug) && isLegalPageIndexable(p)),
        ...infoPolicy(p.slug),
      },
      lastModified: infoAt.get(p.slug),
      changeFrequency: 'yearly', priority: 0.3,
    });
  }

  /**
   * CUSTOM information pages, which had no sitemap entry at all before PM-04.
   * Only the slugs that are NOT one of the seven legacy policy routes, since
   * those are emitted above at their own top-level path.
   */
  const legalSlugs = new Set(LEGAL_PAGES.map((p) => p.slug));
  for (const ip of infoPages) {
    if (legalSlugs.has(ip.slug) || !infoAt.has(ip.slug)) continue;
    out.push({
      family: 'legal', title: infoPolicyBySlug.get(ip.slug)?.title,
      subject: {
        path: `/info/${ip.slug}/`,
        published: true,
        contentEligible: true,
        ...infoPolicy(ip.slug),
      },
      lastModified: ip.updatedAt,
      changeFrequency: 'yearly', priority: 0.3,
    });
  }

  // The origin-wide kill switch applies even on the canonical hostname.
  if (process.env.STAGING_NOINDEX === 'true') {
    for (const { subject } of out) {
      subject.protection = 'non-production';
      subject.protectionKeepsFollow = false;
    }
  }
  return out;
}

/** The sitemap: every candidate filtered through the shared policy. */
export async function buildSitemapEntries(): Promise<MetadataRoute.Sitemap> {
  return evaluateSitemap(await loadSitemapCandidates(), SITE_URL).entries;
}
