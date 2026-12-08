import { describe, it, expect } from 'vitest';
import {
  resolveSeoPolicy,
  effectiveRobots,
  sitemapExclusionReason,
  legacyIndexingPreference,
  legacyFollowingPreference,
  isIndexingPreference,
  isFollowingPreference,
  type MandatoryProtection,
  type UnifiedPolicySubject,
} from '../lib/seo/policy';
import { robotsToString, parseRobotsDirective } from '../lib/seo/robots';
import {
  normalizeIndexingPolicyConfig,
  DEFAULT_INDEXING_POLICY_CONFIG,
  MIN_PUBLISHED_ARTICLES_RANGE,
} from '../lib/seo/indexingPolicyConfig';
import {
  isSubcategoryArchiveIndexable,
  subcategoryIndexProtection,
  SUBCATEGORY_INDEX_THRESHOLD,
} from '../lib/cms/subcategoryContent';
import { mergeSeoMeta, describeEntitySeoPolicy, isLandingIndexable } from '../lib/cms/entitySeoService';
import { publishedSeoPolicy } from '../lib/cms/infoPageService';
import { articleSeoPolicyData } from '../lib/cms/articleService';
import {
  coveragePageEntityId,
  parseCoveragePageEntityId,
  permForEntity,
  HOMEPAGE_ENTITY_ID,
  LANDING_TYPES,
} from '../lib/cms/landingEntities';
import type { EntitySeo } from '@prisma/client';

/**
 * SEO-INT-02 §6 — focused verification of the unified indexing policy engine.
 *
 * Everything here is PURE: the resolver, the legacy mappings, the configurable
 * threshold, the metadata merge, the sitemap verdict and the entity-id
 * validation carry no database access, so this suite pins the behaviour the
 * mission specifies without touching any data.
 */

const SITE = 'https://nfrguide.com';
const sub = (over: Partial<UnifiedPolicySubject> = {}): UnifiedPolicySubject =>
  ({ path: '/x/', published: true, ...over });

const seoRow = (over: Partial<EntitySeo> = {}): EntitySeo => ({
  id: 'e1', entityType: 'SUBCATEGORY', entityId: 's1', seoTitle: null, metaDescription: null,
  canonicalOverride: null, ogImage: null, ogTitle: null, ogDescription: null,
  noindex: false, indexPolicy: 'AUTO', followPolicy: 'AUTO', intro: null,
  updatedById: null, updatedAt: new Date(), ...over,
});

const ALL_PROTECTIONS: MandatoryProtection[] = [
  'unpublished', 'draft', 'archived', 'private', 'inaccessible',
  'preview', 'non-production', 'missing-route', 'empty-placeholder',
];

describe('SEO-INT-02 §2 — automatic eligibility (AUTO)', () => {
  it('indexes an eligible public page', () => {
    const r = resolveSeoPolicy(sub({ contentEligible: true }), SITE);
    expect(robotsToString(r.robots)).toBe('index, follow');
    expect(r.source).toBe('automatic-eligibility');
    expect(r.reasonCode).toBe('auto-eligible');
    expect(r.sitemapEligible).toBe(true);
  });

  it('withholds a thin page and says why', () => {
    const r = resolveSeoPolicy(sub({ contentEligible: false }), SITE);
    expect(robotsToString(r.robots)).toBe('noindex, nofollow');
    expect(r.source).toBe('automatic-eligibility');
    expect(r.reasonCode).toBe('auto-thin-content');
    expect(r.explanation).toContain('minimum published content');
    expect(r.sitemapEligible).toBe(false);
    expect(r.sitemapExclusionReason).toBe('content-noindex');
  });

  it('keeps follow for a thin page whose links are real', () => {
    const r = resolveSeoPolicy(sub({ contentEligible: false, contentEligibleKeepsFollow: true }), SITE);
    expect(robotsToString(r.robots)).toBe('noindex, follow');
  });

  it('falls back to the page-type default when no content rule is stated', () => {
    expect(resolveSeoPolicy(sub(), SITE).reasonCode).toBe('type-default-index');
    expect(resolveSeoPolicy(sub({ typeDefaultIndex: false }), SITE).reasonCode).toBe('type-default-noindex');
  });
});

describe('SEO-INT-02 §2 — explicit owner preferences', () => {
  it('INDEX overrides an editorial thin-content restriction', () => {
    const r = resolveSeoPolicy(sub({ contentEligible: false, indexing: 'INDEX' }), SITE);
    expect(robotsToString(r.robots)).toBe('index, follow');
    expect(r.source).toBe('owner-preference');
    expect(r.reasonCode).toBe('owner-index');
    expect(r.sitemapEligible).toBe(true);
  });

  it('INDEX also overrides a page-type default of noindex', () => {
    expect(resolveSeoPolicy(sub({ typeDefaultIndex: false, indexing: 'INDEX' }), SITE).robots.index).toBe(true);
  });

  it('INDEX does nothing where promotion is unavailable', () => {
    const r = resolveSeoPolicy(sub({ typeDefaultIndex: false, overridable: false, indexing: 'INDEX' }), SITE);
    expect(r.robots.index).toBe(false);
    expect(r.overrideAvailable).toBe(false);
    expect(r.source).toBe('page-type-default');
  });

  it('NOINDEX withholds an otherwise eligible page, keeping follow', () => {
    const r = resolveSeoPolicy(sub({ contentEligible: true, indexing: 'NOINDEX' }), SITE);
    expect(robotsToString(r.robots)).toBe('noindex, follow');
    expect(r.source).toBe('owner-preference');
    expect(r.sitemapExclusionReason).toBe('owner-noindex');
  });

  it('NOINDEX applies even where PROMOTION is unavailable — a restriction is always allowed', () => {
    const r = resolveSeoPolicy(sub({ overridable: false, indexing: 'NOINDEX' }), SITE);
    expect(r.robots.index).toBe(false);
  });
});

describe('SEO-INT-02 §2 — indexing and following resolve independently', () => {
  it('produces all four combinations', () => {
    const cases: Array<[UnifiedPolicySubject, string]> = [
      [sub({ indexing: 'AUTO', following: 'AUTO' }), 'index, follow'],
      [sub({ indexing: 'NOINDEX', following: 'AUTO' }), 'noindex, follow'],
      [sub({ indexing: 'AUTO', following: 'NOFOLLOW' }), 'index, nofollow'],
      [sub({ indexing: 'NOINDEX', following: 'NOFOLLOW' }), 'noindex, nofollow'],
    ];
    for (const [s, expected] of cases) expect(robotsToString(resolveSeoPolicy(s, SITE).robots)).toBe(expected);
  });

  it('an explicit FOLLOW restores follow on a thin page that would otherwise be nofollow', () => {
    const r = resolveSeoPolicy(sub({ contentEligible: false, following: 'FOLLOW' }), SITE);
    expect(robotsToString(r.robots)).toBe('noindex, follow');
  });

  it('following never affects sitemap eligibility', () => {
    expect(resolveSeoPolicy(sub({ following: 'NOFOLLOW' }), SITE).sitemapEligible).toBe(true);
  });
});

describe('SEO-INT-02 §2 — mandatory protections cannot be overridden', () => {
  it.each(ALL_PROTECTIONS)('%s is never indexable, even with INDEX stored', (protection) => {
    const r = resolveSeoPolicy(sub({ protection, indexing: 'INDEX', contentEligible: true }), SITE);
    expect(r.robots.index).toBe(false);
    expect(r.source).toBe('mandatory-protection');
    expect(r.mandatoryProtection).toBe(protection);
    expect(r.overrideAvailable).toBe(false);
    expect(r.indexingPreference).toBe('INDEX');
    expect(r.explanation).toContain('cannot take effect');
    expect(r.sitemapExclusionReason).toBe('protected');
  });

  it('an unpublished subject is excluded as "unpublished", not "protected"', () => {
    const r = resolveSeoPolicy(sub({ published: false, indexing: 'INDEX' }), SITE);
    expect(r.robots.index).toBe(false);
    expect(r.mandatoryProtection).toBe('unpublished');
    expect(r.sitemapExclusionReason).toBe('unpublished');
  });

  it('a soft-404 and an empty placeholder are nofollow; a withheld real page keeps follow', () => {
    expect(robotsToString(resolveSeoPolicy(sub({ protection: 'missing-route' }), SITE).robots)).toBe('noindex, nofollow');
    expect(robotsToString(resolveSeoPolicy(sub({ protection: 'empty-placeholder' }), SITE).robots)).toBe('noindex, nofollow');
    expect(robotsToString(resolveSeoPolicy(sub({ protection: 'draft' }), SITE).robots)).toBe('noindex, follow');
  });

  it('a route can keep follow under a protection where that was its existing directive', () => {
    expect(robotsToString(resolveSeoPolicy(sub({ protection: 'empty-placeholder', protectionKeepsFollow: true }), SITE).robots))
      .toBe('noindex, follow');
    expect(robotsToString(resolveSeoPolicy(sub({ protection: 'archived', protectionKeepsFollow: false }), SITE).robots))
      .toBe('noindex, nofollow');
  });
});

describe('SEO-INT-02 §2 — canonical eligibility stays independently enforced', () => {
  it('excludes a page that canonicalises elsewhere even when INDEX is set', () => {
    const r = resolveSeoPolicy(sub({ indexing: 'INDEX', canonical: `${SITE}/elsewhere/` }), SITE);
    expect(r.robots.index).toBe(true);
    expect(r.sitemapEligible).toBe(false);
    expect(r.sitemapExclusionReason).toBe('canonical-away');
  });

  it('a self-canonical page is still eligible', () => {
    expect(resolveSeoPolicy(sub({ path: '/x/', canonical: `${SITE}/x/` }), SITE).sitemapEligible).toBe(true);
  });
});

describe('SEO-INT-02 §1 — legacy migration compatibility', () => {
  it('maps an explicit legacy noindex to NOINDEX', () => {
    expect(legacyIndexingPreference({ path: '/x/', published: true, editorNoindex: true })).toBe('NOINDEX');
    expect(legacyIndexingPreference({ path: '/x/', published: true, storedRobots: 'noindex, follow' })).toBe('NOINDEX');
  });

  it('maps the ABSENCE of a legacy noindex to AUTO, never INDEX', () => {
    expect(legacyIndexingPreference({ path: '/x/', published: true, editorNoindex: false })).toBe('AUTO');
    // The ArticleSeo column default must not become an owner override.
    expect(legacyIndexingPreference({ path: '/x/', published: true, storedRobots: 'index, follow' })).toBe('AUTO');
    expect(legacyFollowingPreference({ path: '/x/', published: true, storedRobots: 'index, follow' })).toBe('AUTO');
  });

  it('preserves an existing explicit nofollow', () => {
    expect(legacyFollowingPreference({ path: '/x/', published: true, storedRobots: 'index, nofollow' })).toBe('NOFOLLOW');
    expect(legacyFollowingPreference({ path: '/x/', published: true, storedRobots: 'none' })).toBe('NOFOLLOW');
    expect(legacyIndexingPreference({ path: '/x/', published: true, storedRobots: 'none' })).toBe('NOINDEX');
  });

  it('preserves existing effective restrictions through the resolver', () => {
    // A legacy editor noindex on an eligible page: noindex, follow (as EDITOR_NOINDEX).
    expect(robotsToString(effectiveRobots({ path: '/x/', published: true, editorNoindex: true }))).toBe('noindex, follow');
    // A legacy content-based noindex: noindex, nofollow (as LEGACY_NOINDEX).
    expect(robotsToString(effectiveRobots({ path: '/x/', published: true, contentEligible: false }))).toBe('noindex, nofollow');
    // Both: still the most restrictive.
    expect(robotsToString(effectiveRobots({ path: '/x/', published: true, contentEligible: false, editorNoindex: true })))
      .toBe('noindex, nofollow');
    // Neither: unchanged.
    expect(robotsToString(effectiveRobots({ path: '/x/', published: true }))).toBe('index, follow');
  });

  it('keeps the legacy sitemap exclusion reasons and their order', () => {
    expect(sitemapExclusionReason({ path: '/x/', published: false }, SITE)).toBe('unpublished');
    expect(sitemapExclusionReason({ path: '/x/', published: true, contentEligible: false }, SITE)).toBe('content-noindex');
    expect(sitemapExclusionReason({ path: '/x/', published: true, storedRobots: 'noindex' }, SITE)).toBe('stored-robots-noindex');
    expect(sitemapExclusionReason({ path: '/x/', published: true, editorNoindex: true }, SITE)).toBe('editor-noindex');
    expect(sitemapExclusionReason({ path: '/x/', published: true, sitemapType: false }, SITE)).toBe('type-not-in-sitemap');
    expect(sitemapExclusionReason({ path: '/x/', published: true }, SITE)).toBeNull();
    // Content noindex still outranks the editor's own, exactly as before.
    expect(sitemapExclusionReason({ path: '/x/', published: true, contentEligible: false, editorNoindex: true }, SITE))
      .toBe('content-noindex');
  });

  it('reads an older published snapshot through its legacy boolean', () => {
    // A snapshot published before SEO-INT-02 carries only `noindex`.
    expect(publishedSeoPolicy({ seoTitle: null, metaDescription: null, canonicalOverride: null, ogImage: null, noindex: true }))
      .toEqual({ indexing: 'NOINDEX', following: 'AUTO' });
    expect(publishedSeoPolicy({ seoTitle: null, metaDescription: null, canonicalOverride: null, ogImage: null, noindex: false }))
      .toEqual({ indexing: 'AUTO', following: 'AUTO' });
    // No snapshot SEO at all.
    expect(publishedSeoPolicy(null)).toEqual({ indexing: 'AUTO', following: 'AUTO' });
    // A newer snapshot's own preferences win.
    expect(publishedSeoPolicy({
      seoTitle: null, metaDescription: null, canonicalOverride: null, ogImage: null,
      noindex: false, indexPolicy: 'INDEX', followPolicy: 'NOFOLLOW',
    })).toEqual({ indexing: 'INDEX', following: 'NOFOLLOW' });
  });

  it('keeps the ArticleSeo robots mirror in step with the preferences', () => {
    expect(articleSeoPolicyData('AUTO', 'AUTO')).toEqual({ indexPolicy: 'AUTO', followPolicy: 'AUTO', robots: 'index, follow' });
    expect(articleSeoPolicyData('NOINDEX', 'AUTO')).toMatchObject({ robots: 'noindex, follow' });
    expect(articleSeoPolicyData('AUTO', 'NOFOLLOW')).toMatchObject({ robots: 'index, nofollow' });
    expect(articleSeoPolicyData('NOINDEX', 'NOFOLLOW')).toMatchObject({ robots: 'noindex, nofollow' });
    // The mirror round-trips through the legacy parser, so a reader of `robots`
    // alone reaches the same conclusion as the resolver.
    for (const [i, f] of [['AUTO', 'AUTO'], ['NOINDEX', 'AUTO'], ['AUTO', 'NOFOLLOW'], ['NOINDEX', 'NOFOLLOW']] as const) {
      const d = articleSeoPolicyData(i, f);
      expect(parseRobotsDirective(d.robots)).toEqual(resolveSeoPolicy(sub({ indexing: i, following: f }), SITE).robots);
    }
  });

  it('isLandingIndexable honours the stored preference and the legacy boolean', () => {
    expect(isLandingIndexable(null, true)).toBe(true);
    expect(isLandingIndexable(null, false)).toBe(false);
    expect(isLandingIndexable({ noindex: true, indexPolicy: 'NOINDEX' }, true)).toBe(false);
    expect(isLandingIndexable({ noindex: false, indexPolicy: 'INDEX' }, false)).toBe(true);
    expect(isLandingIndexable({ noindex: false, indexPolicy: 'AUTO' }, false)).toBe(false);
  });
});

describe('SEO-INT-02 §2 — metadata and sitemap agree', () => {
  it('mergeSeoMeta emits the robots the resolver resolves', () => {
    const cases = [
      { seo: seoRow(), d: { title: 't', description: 'd', path: '/x/' }, expected: { index: true, follow: true } },
      { seo: seoRow({ indexPolicy: 'NOINDEX', noindex: true }), d: { title: 't', description: 'd', path: '/x/' }, expected: { index: false, follow: true } },
      { seo: seoRow(), d: { title: 't', description: 'd', path: '/x/', derivedNoindex: true }, expected: { index: false, follow: false } },
      { seo: seoRow(), d: { title: 't', description: 'd', path: '/x/', derivedNoindex: true, derivedNoindexKeepsFollow: true }, expected: { index: false, follow: true } },
      { seo: seoRow({ indexPolicy: 'INDEX' }), d: { title: 't', description: 'd', path: '/x/', derivedNoindex: true }, expected: { index: true, follow: true } },
      { seo: seoRow({ indexPolicy: 'INDEX' }), d: { title: 't', description: 'd', path: '/x/', protection: 'draft' as const }, expected: { index: false, follow: true } },
      { seo: seoRow({ followPolicy: 'NOFOLLOW' }), d: { title: 't', description: 'd', path: '/x/' }, expected: { index: true, follow: false } },
    ];
    for (const c of cases) {
      expect(mergeSeoMeta(c.seo, c.d).robots).toEqual(c.expected);
      // The admin projection reports the same verdict the page emits.
      expect(describeEntitySeoPolicy(c.seo, c.d).effectiveRobots).toBe(robotsToString(c.expected));
    }
  });

  it('the admin projection returns every field §2 requires', () => {
    const v = describeEntitySeoPolicy(seoRow({ indexPolicy: 'NOINDEX', noindex: true }), { title: 't', description: 'd', path: '/x/' });
    expect(v.indexing).toBe('NOINDEX');
    expect(v.following).toBe('AUTO');
    expect(v.effectiveRobots).toBe('noindex, follow');
    expect(v.source).toBe('owner-preference');
    expect(v.reasonCode).toBe('owner-noindex');
    expect(v.explanation).toContain('withheld from search');
    expect(v.overrideAvailable).toBe(true);
    expect(v.mandatoryProtection).toBeNull();
    expect(v.sitemapEligible).toBe(false);
    expect(v.sitemapExclusionReason).toBe('owner-noindex');
  });
});

describe('SEO-INT-02 §3 — configurable automatic eligibility', () => {
  it('defaults to three published articles', () => {
    expect(DEFAULT_INDEXING_POLICY_CONFIG.minPublishedArticles).toBe(3);
    expect(SUBCATEGORY_INDEX_THRESHOLD).toBe(3);
    expect(normalizeIndexingPolicyConfig(undefined)).toEqual({ minPublishedArticles: 3 });
  });

  it('falls back to the default for anything malformed or out of range', () => {
    for (const bad of [null, {}, { minPublishedArticles: 0 }, { minPublishedArticles: -2 }, { minPublishedArticles: 2.5 },
      { minPublishedArticles: MIN_PUBLISHED_ARTICLES_RANGE.max + 1 }, { minPublishedArticles: 'three' }, 'nope', 7]) {
      expect(normalizeIndexingPolicyConfig(bad).minPublishedArticles).toBe(3);
    }
    expect(normalizeIndexingPolicyConfig({ minPublishedArticles: 5 })).toEqual({ minPublishedArticles: 5 });
    expect(normalizeIndexingPolicyConfig({ minPublishedArticles: 1 })).toEqual({ minPublishedArticles: 1 });
  });

  it('the configured threshold decides archive eligibility', () => {
    const base = { archived: false, intro: null, guide: null };
    // Default of 3: two articles are not enough.
    expect(isSubcategoryArchiveIndexable({ ...base, publishedArticleCount: 2 })).toBe(false);
    expect(isSubcategoryArchiveIndexable({ ...base, publishedArticleCount: 3 })).toBe(true);
    // Lowered to 2.
    expect(isSubcategoryArchiveIndexable({ ...base, publishedArticleCount: 2, minPublishedArticles: 2 })).toBe(true);
    // Raised to 5.
    expect(isSubcategoryArchiveIndexable({ ...base, publishedArticleCount: 3, minPublishedArticles: 5 })).toBe(false);
    // An invalid configured value falls back to the default rather than indexing everything.
    expect(isSubcategoryArchiveIndexable({ ...base, publishedArticleCount: 2, minPublishedArticles: 0 })).toBe(false);
  });

  it('preserves the alternative editorial signals and the one-article floor', () => {
    const guide = ['A real paragraph of editorial copy about this archive.'];
    expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 1, guide })).toBe(true);
    expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 1, intro: 'A real editorial intro.' })).toBe(true);
    // The floor is fixed at ANY threshold: nothing published is never indexable.
    expect(isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 0, guide, minPublishedArticles: 1 })).toBe(false);
    // Archived is never indexable.
    expect(isSubcategoryArchiveIndexable({ archived: true, publishedArticleCount: 9, guide })).toBe(false);
  });

  it('separates the MANDATORY half of the archive rule from the editorial half', () => {
    expect(subcategoryIndexProtection({ archived: true, publishedArticleCount: 9 })).toBe('archived');
    expect(subcategoryIndexProtection({ archived: false, publishedArticleCount: 0 })).toBe('empty-placeholder');
    expect(subcategoryIndexProtection({ archived: false, publishedArticleCount: 1 })).toBeNull();

    // So INDEX lifts the thin-content rule...
    expect(resolveSeoPolicy(sub({
      protection: subcategoryIndexProtection({ archived: false, publishedArticleCount: 1 }),
      contentEligible: isSubcategoryArchiveIndexable({ archived: false, publishedArticleCount: 1 }),
      indexing: 'INDEX',
    }), SITE).robots.index).toBe(true);

    // ...and cannot lift "archived" or "nothing published".
    for (const p of [{ archived: true, publishedArticleCount: 9 }, { archived: false, publishedArticleCount: 0 }]) {
      expect(resolveSeoPolicy(sub({
        protection: subcategoryIndexProtection(p),
        protectionKeepsFollow: true,
        contentEligible: isSubcategoryArchiveIndexable({ ...p, guide: ['copy'] }),
        indexing: 'INDEX',
      }), SITE).robots.index).toBe(false);
    }
  });
});

describe('SEO-INT-02 §4/§5 — entity identity and invalid-ID rejection', () => {
  it('registers the two new families with an existing permission', () => {
    expect(LANDING_TYPES).toContain('HOMEPAGE');
    expect(LANDING_TYPES).toContain('COVERAGE_PAGE');
    expect(permForEntity('HOMEPAGE')).toBe('system.config');
    expect(permForEntity('COVERAGE_PAGE')).toBe('rodeo.manage');
    // Unchanged for every pre-existing family.
    expect(permForEntity('SUBCATEGORY')).toBe('taxonomy.manage');
    expect(permForEntity('AUTHOR')).toBe('author.manage');
    expect(permForEntity('SECTION')).toBe('system.config');
    expect(HOMEPAGE_ENTITY_ID).toBe('homepage');
  });

  it('round-trips a coverage page id and rejects every malformed one', () => {
    expect(parseCoveragePageEntityId(coveragePageEntityId('ed-1', 'schedule')))
      .toEqual({ editionId: 'ed-1', section: 'schedule' });
    for (const bad of ['', 'ed-1', 'ed-1:', ':schedule', 'ed-1:nope', 'ed-1:SCHEDULE', 'schedule']) {
      expect(parseCoveragePageEntityId(bad)).toBeNull();
    }
    // A UUID containing no colon is still rejected; one with a section is not.
    expect(parseCoveragePageEntityId('3f1c0e6a-0000-4000-8000-000000000000')).toBeNull();
    expect(parseCoveragePageEntityId('3f1c0e6a-0000-4000-8000-000000000000:results')?.section).toBe('results');
  });

  it('validates preference values, so a prototype key or junk is never accepted', () => {
    for (const v of ['AUTO', 'INDEX', 'NOINDEX']) expect(isIndexingPreference(v)).toBe(true);
    for (const v of ['AUTO', 'FOLLOW', 'NOFOLLOW']) expect(isFollowingPreference(v)).toBe(true);
    for (const v of ['auto', 'constructor', '__proto__', 'toString', '', null, undefined, 1, {}, 'FOLLOW']) {
      expect(isIndexingPreference(v)).toBe(v === 'FOLLOW' ? false : false);
    }
    for (const v of ['nofollow', 'constructor', '__proto__', 'INDEX', null, undefined, 1, {}]) {
      expect(isFollowingPreference(v)).toBe(false);
    }
  });
});

describe('SEO-INT-02 §4 — draft/publish isolation', () => {
  it('a draft page is protected whatever preference is stored on it', () => {
    for (const indexing of ['AUTO', 'INDEX', 'NOINDEX'] as const) {
      const r = resolveSeoPolicy(sub({ protection: 'draft', indexing }), SITE);
      expect(r.robots.index).toBe(false);
      // The stored preference is REPORTED rather than discarded, so publishing
      // the page applies the decision the operator actually made.
      expect(r.indexingPreference).toBe(indexing);
    }
  });

  it('an archived page is protected whatever preference is stored on it', () => {
    expect(resolveSeoPolicy(sub({ protection: 'archived', indexing: 'INDEX' }), SITE).robots.index).toBe(false);
  });
});
