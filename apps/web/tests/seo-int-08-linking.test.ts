import { describe, expect, it } from 'vitest';
import { analyzeInternalLinks, type ArticleInv, type Inventory } from '../lib/seo-intel/analyzers';
import { discoverEdges, edgeFingerprint, type GraphExtras } from '../lib/seo-intel/linkGraph';
import { buildRecommendations, contentHash } from '../lib/seo-intel/linkRecommendations';
import { anchorIssues, classifyOrphans, summarizeGraph } from '../lib/seo-intel/linkDiagnostics';
import { buildContentGaps, buildQualityIssues, buildTopicClusters } from '../lib/seo-intel/contentIntelligence';
import { RULES } from '../lib/seo-intel/rules';
import { ISSUE_PLAYBOOK } from '../lib/seo-intel/issueCenter';
import { buildRouteIndex } from '../lib/seo/routeIndex';
import type { ArticleLink } from '../lib/seo/articleLinkInventory';

const SITE = 'https://nfrguide.test';

const inventory = (over: Partial<Inventory> = {}): Inventory => ({
  articles: [], articleStatusBySlug: new Map(), validPaths: new Set(), redirectSources: new Map(),
  hubs: [], events: [], editions: [], disciplines: [], venues: [], categories: [], mediaByUrl: new Map(), currentYear: 2026,
  ...over,
});

const article = (over: Partial<ArticleInv>): ArticleInv => ({
  id: 'a1', slug: 'guide', title: 'Barrel Racing Guide', excerpt: 'Summary', status: 'PUBLISHED',
  categoryId: 'cat', categoryName: 'News', authorName: 'Editor', createdById: 'user',
  heroImageUrl: '/hero.jpg', publishedAt: new Date('2026-01-01'), robots: 'index, follow',
  seoTitle: 'Barrel Racing Guide', metaDescription: 'A complete description of this editorial guide and what it covers in detail.',
  canonicalUrl: null, ogImage: '/hero.jpg', imageAltText: 'Rider', imageSeoTitle: 'Rider',
  headings: [], bodyWords: 600, internalLinks: [], disciplineSlugs: [], hubIds: [], eventIds: [],
  editions: [], sourceCount: 2, relatedIds: [],
  ...over,
});

const bodyLink = (href: string, anchor: string, over: Partial<ArticleLink> = {}): ArticleLink => ({
  blockIndex: 0, blockType: 'paragraph', field: 'runs', href, anchor, role: 'editorial', renderable: true, ...over,
});

/* ───────────────────── §06 orphan vs weak contextual ───────────────────── */

describe('SEO-INT-08 link health diagnostics', () => {
  it('reports a listed article as weakly linked, and only an unreachable one as an orphan', () => {
    const listed = article({ id: 'listed', slug: 'listed', title: 'Listed Article', categoryId: 'cat' });
    const hidden = article({ id: 'hidden', slug: 'hidden', title: 'Hidden Article', categoryId: null });
    const inv = inventory({
      articles: [listed, hidden],
      articleStatusBySlug: new Map([['listed', 'PUBLISHED'], ['hidden', 'PUBLISHED']]),
      validPaths: new Set(['/articles/listed/', '/articles/hidden/', '/categories/news/']),
      categories: [{ id: 'cat', slug: 'news', name: 'News' }],
    });
    const codes = (id: string) => analyzeInternalLinks(inv, SITE).filter((f) => f.entityId === id).map((f) => f.ruleCode);

    expect(codes('listed')).toContain('LINK_WEAK_CONTEXTUAL');
    expect(codes('listed')).not.toContain('LINK_ORPHAN');
    expect(codes('hidden')).toContain('LINK_ORPHAN');
    expect(codes('hidden')).not.toContain('LINK_WEAK_CONTEXTUAL');
  });

  it('names the structural evidence that kept an article out of the orphan list', () => {
    const inv = inventory({
      articles: [article({ id: 'nav', slug: 'nav-linked', categoryId: null })],
      articleStatusBySlug: new Map([['nav-linked', 'PUBLISHED']]),
      validPaths: new Set(['/articles/nav-linked/']),
      structuralTargets: new Set(['/articles/nav-linked/']),
    });
    const finding = analyzeInternalLinks(inv, SITE).find((f) => f.ruleCode === 'LINK_WEAK_CONTEXTUAL');
    expect(finding?.evidence).toContain('navigation');
  });

  it('classifies a redirect chain as a defect and a single hop as guidance', () => {
    const inv = inventory({
      articles: [
        article({ id: 'src', slug: 'src', internalLinks: ['/old/', '/one-hop/'] }),
      ],
      articleStatusBySlug: new Map([['src', 'PUBLISHED']]),
      validPaths: new Set(['/articles/src/', '/final/', '/target/']),
      redirectSources: new Map([['/old/', '/middle/'], ['/middle/', '/final/'], ['/one-hop/', '/target/']]),
    });
    const findings = analyzeInternalLinks(inv, SITE);
    const chain = findings.find((f) => f.ruleCode === 'LINK_REDIRECT_CHAIN');
    expect(chain?.evidence).toContain('/final/');
    expect(findings.some((f) => f.ruleCode === 'LINK_REDIRECTED' && f.discriminator === '/one-hop/')).toBe(true);
    expect(findings.some((f) => f.ruleCode === 'LINK_REDIRECT_CHAIN' && f.discriminator === '/one-hop/')).toBe(false);
  });

  it('does not loop forever on a redirect cycle and reports it', () => {
    const inv = inventory({
      articles: [article({ id: 'src', slug: 'src', internalLinks: ['/a/'] })],
      articleStatusBySlug: new Map([['src', 'PUBLISHED']]),
      validPaths: new Set(['/articles/src/']),
      redirectSources: new Map([['/a/', '/b/'], ['/b/', '/a/']]),
    });
    expect(analyzeInternalLinks(inv, SITE).find((f) => f.ruleCode === 'LINK_REDIRECT_CHAIN')?.evidence).toContain('loop');
  });

  it('reports a sign-in or admin destination as protected, not broken', () => {
    const routes = buildRouteIndex({
      sitemap: { included: [], excluded: [] },
      articles: [{ slug: 'src', status: 'PUBLISHED', publicPath: '/articles/src/', hiddenFixture: false }],
      venueSlugs: [], competitorSlugs: [], categorySlugs: [], editions: [], redirects: new Map(),
    });
    const inv = inventory({
      articles: [article({ id: 'src', slug: 'src', internalLinks: ['/admin/articles/', '/account/'] })],
      articleStatusBySlug: new Map([['src', 'PUBLISHED']]),
      validPaths: new Set(['/articles/src/']),
      routes,
    });
    const protectedFindings = analyzeInternalLinks(inv, SITE).filter((f) => f.ruleCode === 'LINK_TO_PROTECTED');
    expect(protectedFindings.map((f) => f.discriminator).sort()).toEqual(['/account/', '/admin/articles/']);
    expect(analyzeInternalLinks(inv, SITE).some((f) => f.ruleCode === 'LINK_BROKEN')).toBe(false);
  });

  it('flags one destination repeated past the guidance limit, but not four distinct targets', () => {
    const repeated = Array.from({ length: 4 }, (_, i) => bodyLink('/articles/target/', 'Target', { blockIndex: i }));
    const distinct = ['/articles/one/', '/articles/two/', '/articles/three/', '/articles/four/']
      .map((href, i) => bodyLink(href, `Link ${i}`, { blockIndex: i }));
    const inv = inventory({
      articles: [
        article({ id: 'rep', slug: 'rep', bodyLinks: repeated }),
        article({ id: 'var', slug: 'var', bodyLinks: distinct }),
      ],
      articleStatusBySlug: new Map([['rep', 'PUBLISHED'], ['var', 'PUBLISHED']]),
      validPaths: new Set(['/articles/rep/', '/articles/var/']),
    });
    const findings = analyzeInternalLinks(inv, SITE);
    expect(findings.some((f) => f.entityId === 'rep' && f.ruleCode === 'LINK_REPEATED_CONTEXTUAL')).toBe(true);
    expect(findings.some((f) => f.entityId === 'var' && f.ruleCode === 'LINK_REPEATED_CONTEXTUAL')).toBe(false);
  });

  it('registers every new rule code with a severity and an Issue Center playbook', () => {
    for (const code of ['LINK_WEAK_CONTEXTUAL', 'LINK_REDIRECT_CHAIN', 'LINK_CANONICAL_CONFLICT', 'LINK_TO_PROTECTED', 'LINK_REPEATED_CONTEXTUAL']) {
      expect(RULES.find((r) => r.code === code), code).toBeTruthy();
      expect(ISSUE_PLAYBOOK[code], code).toBeTruthy();
    }
    expect(RULES.find((r) => r.code === 'LINK_TO_PROTECTED')?.kind).toBe('DEFECT');
    expect(RULES.find((r) => r.code === 'LINK_WEAK_CONTEXTUAL')?.kind).toBe('RECOMMENDATION');
  });
});

/* ───────────────────────── §04 discovery engine ───────────────────────── */

const extras = (over: Partial<GraphExtras> = {}): GraphExtras => ({
  navigation: [], landings: [], globalBlocks: [], listings: [], ...over,
});

describe('SEO-INT-08 link discovery', () => {
  const inv = inventory({
    articles: [
      article({ id: 'src', slug: 'src', bodyLinks: [bodyLink('/articles/dst/', 'Destination')], relatedIds: ['dst'] }),
      article({ id: 'dst', slug: 'dst', title: 'Destination' }),
      article({ id: 'draft', slug: 'draft', status: 'DRAFT' }),
    ],
    articleStatusBySlug: new Map([['src', 'PUBLISHED'], ['dst', 'PUBLISHED'], ['draft', 'DRAFT']]),
    validPaths: new Set(['/articles/src/', '/articles/dst/']),
  });

  it('separates a prose link from the curated related-article relation', () => {
    const edges = discoverEdges(inv, extras(), SITE).filter((e) => e.sourceId === 'src');
    expect(edges.filter((e) => e.placement === 'EDITORIAL')).toHaveLength(1);
    expect(edges.filter((e) => e.placement === 'RELATED')).toHaveLength(1);
    expect(edges.every((e) => e.health === 'OK')).toBe(true);
  });

  it('marks a link to a draft article as UNPUBLISHED, not OK', () => {
    const withDraftLink = inventory({
      ...inv,
      articles: [article({ id: 'src', slug: 'src', bodyLinks: [bodyLink('/articles/draft/', 'Draft')] }), ...inv.articles.slice(1)],
    });
    const edge = discoverEdges(withDraftLink, extras(), SITE).find((e) => e.placement === 'EDITORIAL');
    expect(edge?.health).toBe('UNPUBLISHED');
  });

  it('keeps the declared target and the resolved target distinguishable', () => {
    const redirected = inventory({
      ...inv,
      articles: [article({ id: 'src', slug: 'src', bodyLinks: [bodyLink('/old-path/', 'Old')] })],
      redirectSources: new Map([['/old-path/', '/articles/dst/']]),
    });
    const edge = discoverEdges(redirected, extras(), SITE).find((e) => e.placement === 'EDITORIAL');
    expect(edge).toMatchObject({ targetPath: '/old-path/', resolvedPath: '/articles/dst/', health: 'REDIRECTED' });
  });

  it('gives two occurrences of the same href in one block different fingerprints', () => {
    const twice = inventory({
      ...inv,
      articles: [article({ id: 'src', slug: 'src', bodyLinks: [
        bodyLink('/articles/dst/', 'Destination'),
        bodyLink('/articles/dst/', 'Destination'),
      ] })],
    });
    const prints = discoverEdges(twice, extras(), SITE).filter((e) => e.placement === 'EDITORIAL').map((e) => e.edgeFingerprint);
    expect(new Set(prints).size).toBe(prints.length);
  });

  it('changes the fingerprint when the placement changes, so one occurrence is never two rows', () => {
    const base = {
      sourceType: 'article' as const, sourceId: 'src', sourcePath: '/articles/src/', declaredHref: '/articles/dst/',
      anchorText: 'Destination', contextExcerpt: null, blockIndex: 0, itemIndex: null, occurrenceIndex: 0,
    };
    expect(edgeFingerprint({ ...base, placement: 'EDITORIAL' })).not.toBe(edgeFingerprint({ ...base, placement: 'RELATED' }));
    expect(edgeFingerprint({ ...base, placement: 'EDITORIAL' })).toBe(edgeFingerprint({ ...base, placement: 'EDITORIAL' }));
  });

  it('discovers navigation and listing structure as non-editorial placements', () => {
    const edges = discoverEdges(inv, extras({
      navigation: [{ id: 'n1', location: 'header', label: 'Destination', url: '/articles/dst/', isExternal: false, visible: true }],
      listings: [{ fromPath: '/categories/news/', fromType: 'category', fromId: 'cat', fromTitle: 'News', toPath: '/articles/dst/', anchor: 'Destination' }],
    }), SITE);
    expect(edges.some((e) => e.placement === 'NAVIGATION')).toBe(true);
    expect(edges.some((e) => e.placement === 'LISTING')).toBe(true);
  });

  it('splits true orphans from structurally reachable pages in the stored graph too', () => {
    const edges = discoverEdges(inv, extras({
      listings: [{ fromPath: '/categories/news/', fromType: 'category', fromId: 'cat', fromTitle: 'News', toPath: '/articles/dst/', anchor: 'Destination' }],
    }), SITE);
    const report = classifyOrphans(inv, edges);
    expect(report.trueOrphans.map((o) => o.id)).toContain('src');
    expect(report.weakContextual.map((o) => o.id)).not.toContain('src');
    expect(summarizeGraph(inv, edges, report, 0).orphanResources).toBe(report.trueOrphans.length);
  });

  it('never reports anchor repetition for navigation, which repeats by design', () => {
    const navEdges = discoverEdges(inv, extras({
      navigation: Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, location: 'header', label: 'Click here', url: '/articles/dst/', isExternal: false, visible: true })),
    }), SITE).filter((e) => e.placement === 'NAVIGATION');
    expect(navEdges).toHaveLength(6);
    expect(anchorIssues(navEdges)).toHaveLength(0);
  });
});

/* ──────────────────────── §07 recommendation engine ──────────────────────── */

describe('SEO-INT-08 recommendations', () => {
  const related = (id: string, over: Partial<ArticleInv> = {}) => article({
    id, slug: id, title: over.title ?? `Barrel Racing ${id}`, bodyWords: 700,
    categoryId: 'cat', subcategoryId: 'sub', disciplineSlugs: ['barrel-racing'], ...over,
  });

  it('suggests a relevant pair and refuses one that only shares a category', () => {
    const inv = inventory({
      articles: [
        related('alpha', { title: 'Barrel Racing Technique Fundamentals' }),
        related('beta', { title: 'Barrel Racing Technique Drills' }),
        article({ id: 'gamma', slug: 'gamma', title: 'Saddle Bronc Rider Profile Interview', categoryId: 'cat', bodyWords: 700 }),
      ],
      articleStatusBySlug: new Map([['alpha', 'PUBLISHED'], ['beta', 'PUBLISHED'], ['gamma', 'PUBLISHED']]),
      validPaths: new Set(['/articles/alpha/', '/articles/beta/', '/articles/gamma/']),
      categories: [{ id: 'cat', slug: 'news', name: 'News' }],
    });
    const recs = buildRecommendations({ inv, edges: [] });
    expect(recs.some((r) => r.sourceId === 'alpha' && r.targetId === 'beta')).toBe(true);
    expect(recs.some((r) => r.targetId === 'gamma')).toBe(false);
    expect(recs.every((r) => r.sourceId !== r.targetId)).toBe(true);
  });

  it('never suggests a pair that is already linked contextually', () => {
    const inv = inventory({
      articles: [
        related('alpha', { title: 'Barrel Racing Technique Fundamentals', bodyLinks: [bodyLink('/articles/beta/', 'Drills')] }),
        related('beta', { title: 'Barrel Racing Technique Drills' }),
      ],
      articleStatusBySlug: new Map([['alpha', 'PUBLISHED'], ['beta', 'PUBLISHED']]),
      validPaths: new Set(['/articles/alpha/', '/articles/beta/']),
    });
    const edges = discoverEdges(inv, extras(), SITE);
    expect(buildRecommendations({ inv, edges }).some((r) => r.sourceId === 'alpha' && r.targetId === 'beta')).toBe(false);
  });

  it('never suggests an unpublished or noindex destination', () => {
    const inv = inventory({
      articles: [
        related('alpha', { title: 'Barrel Racing Technique Fundamentals' }),
        related('draft', { title: 'Barrel Racing Technique Drills', status: 'DRAFT' }),
        related('noindex', { title: 'Barrel Racing Technique Clinics', robots: 'noindex, follow' }),
      ],
      articleStatusBySlug: new Map([['alpha', 'PUBLISHED'], ['draft', 'DRAFT'], ['noindex', 'PUBLISHED']]),
      validPaths: new Set(['/articles/alpha/', '/articles/noindex/']),
    });
    const targets = buildRecommendations({ inv, edges: [] }).map((r) => r.targetId);
    expect(targets).not.toContain('draft');
    expect(targets).not.toContain('noindex');
  });

  it('caps suggestions per source so one article cannot flood the queue', () => {
    const many = Array.from({ length: 9 }, (_, i) => related(`t${i}`, { title: `Barrel Racing Technique Part ${i}` }));
    const inv = inventory({
      articles: many,
      articleStatusBySlug: new Map(many.map((a) => [a.slug, 'PUBLISHED'])),
      validPaths: new Set(many.map((a) => `/articles/${a.slug}/`)),
    });
    const perSource = new Map<string, number>();
    for (const r of buildRecommendations({ inv, edges: [], maxPerSource: 3 })) {
      perSource.set(r.sourceId, (perSource.get(r.sourceId) ?? 0) + 1);
    }
    expect([...perSource.values()].every((n) => n <= 3)).toBe(true);
  });

  it('changes the source content hash when the body changes, which is what makes a decision stale', () => {
    const before = article({ id: 'a', bodyWords: 600, bodyLinks: [] });
    const after = article({ id: 'a', bodyWords: 600, bodyLinks: [bodyLink('/articles/dst/', 'Destination')] });
    expect(contentHash(before)).not.toBe(contentHash(after));
    expect(contentHash(before)).toBe(contentHash(article({ id: 'a', bodyWords: 600, bodyLinks: [] })));
  });
});

/* ────────────────── §09–§11 clusters, gaps, content quality ────────────────── */

describe('SEO-INT-08 content intelligence', () => {
  const inv = inventory({
    articles: [
      article({ id: 'pillarA', slug: 'a', title: 'Barrel Racing One', categoryId: 'cat', disciplineSlugs: ['barrel-racing'] }),
      article({ id: 'pillarB', slug: 'b', title: 'Barrel Racing Two', categoryId: 'cat', disciplineSlugs: ['barrel-racing'] }),
      article({ id: 'empty', slug: 'empty', title: 'Empty One', categoryId: 'cat', bodyWords: 0, editorialBlocks: 0, headings: [], sourceCount: 0 }),
    ],
    articleStatusBySlug: new Map([['a', 'PUBLISHED'], ['b', 'PUBLISHED'], ['empty', 'PUBLISHED']]),
    validPaths: new Set(['/articles/a/', '/articles/b/', '/disciplines/barrel-racing/']),
    categories: [{ id: 'cat', slug: 'news', name: 'News' }],
    disciplines: [{ id: 'd1', slug: 'barrel-racing', name: 'Barrel Racing' }],
  });
  const landingPath = (kind: string, id: string) => (kind === 'discipline' ? `/disciplines/${id}/` : null);

  it('builds a cluster with a validated pillar and reports its unlinked members', () => {
    const clusters = buildTopicClusters({ inv, edges: [], landingPath });
    const discipline = clusters.find((c) => c.kind === 'discipline');
    expect(discipline?.pillarPath).toBe('/disciplines/barrel-racing/');
    expect(discipline?.supportingPublished).toBe(2);
    expect(discipline?.missingSupportingToPillar.map((a) => a.id).sort()).toEqual(['pillarA', 'pillarB']);
    expect(discipline?.searchEvidence).toBeNull();
  });

  it('never invents search demand for a gap', () => {
    for (const gap of buildContentGaps({ inv, clusters: buildTopicClusters({ inv, edges: [], landingPath }) })) {
      expect(gap.evidence).not.toMatch(/search volume|keyword difficulty|monthly searches/i);
    }
  });

  it('separates a genuinely empty body from thin editorial guidance', () => {
    const issues = buildQualityIssues({ inv, edges: [], minBodyWords: 300 });
    const emptyIssue = issues.find((i) => i.articleId === 'empty' && i.kind === 'empty');
    expect(emptyIssue?.classification).toBe('defect');
    expect(issues.filter((i) => i.articleId === 'empty' && i.kind === 'thin')).toHaveLength(0);
  });
});
