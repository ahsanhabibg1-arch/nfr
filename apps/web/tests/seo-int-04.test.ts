import { renderToStaticMarkup } from 'react-dom/server';
import { filterQuery } from '../components/admin/CmsUrlFilters';
import { describe, expect, it, vi } from 'vitest';
import Page from '../app/admin/(dashboard)/seo/page';
import { applySeoPolicy, getRelatedSeoFindings, getSeoIndexingOverview, getSeoUrlInventory, listFindings, listSeoRules, previewSeoPolicy, setRuleEnabled } from '../lib/cms/seoService';
import { evaluateSitemap, type SitemapCandidate } from '../lib/seo/sitemapEntries';
import { buildRouteIndex } from '../lib/seo/routeIndex';
import { summarizeIndexing } from '../lib/seo-intel/indexingOverview';
import { analyzeTechnical, type Inventory } from '../lib/seo-intel/analyzers';
import { setPublishedArticleSeoPolicy } from '../lib/cms/articleService';
import type { RoleKey } from '../lib/auth/rbac';

const mock = vi.hoisted(() => ({
  candidates: vi.fn(), findFindings: vi.fn(), rules: vi.fn(), upsertRule: vi.fn(),
  user: vi.fn(), audit: vi.fn(), writeLanding: vi.fn(), article: vi.fn(),
  transaction: vi.fn(), updateArticle: vi.fn(), updateArticleSeo: vi.fn(),
}));

it('merges rapid filter changes in the query and resets only the appropriate parameters', () => {
  const reset = ['page', 'finding'];
  const status = filterQuery('tab=issues&page=3&finding=issue-1&severity=HIGH', { status: 'OPEN' }, reset);
  expect(status).toBe('severity=HIGH&status=OPEN&tab=issues');
  const search = filterQuery(status, { q: 'arena & schedule' }, reset);
  expect(new URLSearchParams(search).get('q')).toBe('arena & schedule');
  expect(filterQuery(search, { q: 'arena & schedule' }, reset)).toBe(search);
  const paginated = filterQuery(search, { page: '2' }, []);
  expect(new URLSearchParams(paginated).get('status')).toBe('OPEN');
  expect(filterQuery(paginated, {}, [...reset, 'q', 'status', 'severity', 'category'])).toBe('tab=issues');
});
vi.mock('../lib/seo/sitemapEntries', async (original) => ({
  ...await original<typeof import('../lib/seo/sitemapEntries')>(),
  loadSitemapCandidates: mock.candidates,
}));
vi.mock('../lib/auth/currentUser', () => ({ requireUser: mock.user }));
vi.mock('../lib/cms/guard', () => ({ audit: mock.audit }));
vi.mock('../lib/cms/entitySeoService', async (original) => ({
  ...await original<typeof import('../lib/cms/entitySeoService')>(),
  applyLiveEntitySeoPolicy: mock.writeLanding,
}));
vi.mock('../app/admin/seo-actions', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (path: string) => { throw new Error(path); },
}));
vi.mock('../lib/db', () => ({
  prisma: {
    articleRedirect: { findMany: async () => [{ sourcePath: '/old/', targetPath: '/' }] },
    seoFinding: { count: async () => 1, findMany: mock.findFindings },
    seoAuditRun: { findMany: async () => [{
      id: 'audit', scope: 'full', status: 'completed', totalFindings: 1,
      startedAt: new Date('2026-01-01T10:00:00Z'), completedAt: new Date('2026-01-01T10:02:00Z'),
    }] },
    seoRule: { findMany: mock.rules, upsert: mock.upsertRule },
    seoConfig: { findUnique: async () => null },
    analyticsProviderConnection: { findMany: async () => [] },
    searchUrlInspection: { findMany: async () => [] },
    article: { findUnique: mock.article },
    $transaction: mock.transaction,
  },
}));

const siteUrl = 'https://nfrguide.com';
const seoManager = { id: 'manager', roles: ['seo_manager'] as RoleKey[] };
const author = { id: 'author', roles: ['author'] as RoleKey[] };
const candidate = (family: string, path: string, options: Partial<SitemapCandidate['subject']> = {}): SitemapCandidate => ({
  family, subject: { path, published: true, ...options }, priority: 0.5, changeFrequency: 'weekly',
});
const candidates = [
  candidate('home', '/'),
  candidate('category', '/categories/owner/', { indexing: 'NOINDEX', canonical: '/categories/other/' }),
  candidate('subcategory', '/thin/', { contentEligible: false }),
  candidate('discipline', '/disciplines/archived/', { protection: 'archived', indexing: 'INDEX' }),
  { ...candidate('venue', '/venues/unexpected/', { typeDefaultIndex: false, contentEligible: true, canonical: '/disciplines/archived/' }), title: 'Practice Arena' },
  candidate('author', '/authors/editor/articles/', { typeDefaultIndex: false, overridable: false, sitemapType: false, indexing: 'INDEX' }),
  candidate('legal', '/info/canonical/', { canonical: '/' }),
  candidate('article', '/news/dispatch/'),
  candidate('article', '/news/dispatch/'),
];

describe('SEO overview', () => {
  it('assigns one primary status per URL and counts canonical conflicts independently', () => {
    const sitemap = evaluateSitemap(candidates, siteUrl);
    const routes = buildRouteIndex({
      sitemap, articles: [], venueSlugs: [], competitorSlugs: [], categorySlugs: [],
      editions: [], redirects: new Map([['/old/', '/']]),
    });
    const summary = summarizeIndexing(routes, new Set(sitemap.included.map(({ subject }) => subject.path)), siteUrl);
    expect(summary.totals.statuses).toEqual({ permitted: 5, owner: 1, automatic: 2, protected: 8, unexpected: 1, redirect: 1 });
    expect(summary.totals.total).toBe(18);
    expect(summary.totals.included).toBe(2);
    expect(summary.totals.excluded).toBe(16);
    expect(summary.totals.canonicalConflicts).toBe(1);
    expect(summary.totals.canonicalOverrides).toBe(1);
    expect(summary.totals.canonicalUnverified).toBe(11);
    expect(summary.families.find(({ id }) => id === 'subcategory')?.statuses.automatic).toBe(1);
    expect(summary.families.find(({ id }) => id === 'article')?.total).toBe(1);
    expect(summary.families.reduce((total, family) => total + family.total, 0)).toBe(summary.totals.total);

    const inventory: Inventory = {
      routes, articles: [], articleStatusBySlug: new Map(), validPaths: new Set(), redirectSources: new Map(),
      hubs: [], events: [], editions: [], disciplines: [], venues: [], categories: [], mediaByUrl: new Map(), currentYear: 2026,
    };
    expect(analyzeTechnical(inventory, siteUrl)).toEqual([expect.objectContaining({
      ruleCode: 'TECH_PUBLISHED_NOINDEX', affectedUrl: '/venues/unexpected/',
    })]);
  });

  it('uses existing permissions for scoped findings, rule updates and editor links', async () => {
    mock.candidates.mockResolvedValue(candidates);
    mock.findFindings.mockResolvedValue([]);
    mock.rules.mockResolvedValue([{ code: 'TECH_PUBLISHED_NOINDEX', enabled: false }]);
    await expect(getSeoIndexingOverview({ id: 'denied', roles: [] })).rejects.toMatchObject({ code: 'forbidden' });
    const overview = await getSeoIndexingOverview(seoManager);
    expect(overview.families.find(({ id }) => id === 'venue')?.editor?.href).toBe('/admin/landing-seo/#landing-family-VENUE');
    expect(overview.families.find(({ id }) => id === 'legal')?.editor).toBeNull();
    expect((await getSeoIndexingOverview(author)).families.find(({ id }) => id === 'venue')?.editor).toBeNull();
    await listFindings(author, { findingId: 'scoped-finding' });
    expect(mock.findFindings).toHaveBeenLastCalledWith(expect.objectContaining({ where: {
      id: 'scoped-finding', article: { createdById: author.id },
    } }));
    expect((await listSeoRules(author)).find((rule) => rule.code === 'TECH_PUBLISHED_NOINDEX')?.enabled).toBe(false);
    await expect(setRuleEnabled(author, 'TECH_PUBLISHED_NOINDEX', true)).rejects.toMatchObject({ code: 'forbidden' });
    expect(mock.upsertRule).not.toHaveBeenCalled();
  });

  it('renders the overview and scheduled inventory tab without starting an audit', async () => {
    mock.user.mockResolvedValue(seoManager);
    mock.candidates.mockResolvedValue(candidates);
    const recent = {
      id: 'recent', ruleCode: 'TECH_PUBLISHED_NOINDEX', category: 'technical', kind: 'DEFECT', severity: 'HIGH',
      status: 'OPEN', evidence: 'Unexpected restriction', affectedUrl: '/venues/unexpected/',
      firstSeenAt: new Date(0), lastSeenAt: new Date(0),
    };
    mock.findFindings.mockImplementation(async ({ where }) => {
      if (where.severity === 'CRITICAL') return [{ ...recent, id: 'critical', severity: 'CRITICAL' }];
      return !where.severity || where.severity === 'HIGH' ? [recent] : [];
    });
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Google indexing evidence');
    expect(html).toContain('Bing indexing evidence');
    /**
     * SEO-INT-07 made this dead-end status a link to the connection screen, so
     * "Not connected" and " / Unknown" are no longer one text node. Both
     * providers must still show the status and offer the way out of it.
     */
    expect(html.match(/Not connected<\/a>/g)).toHaveLength(2);
    expect(html.match(/ \/ Unknown; denominator /g)).toHaveLength(2);
    expect(html.match(/Setup &amp; configuration/g)).toHaveLength(2);
    expect(html).toContain('2026-01-01 10:02 UTC');
    expect(html).toContain('tab=issues&amp;finding=recent');
    expect(html.indexOf('finding=critical')).toBeLessThan(html.indexOf('finding=recent'));
    expect(html).toContain('tab=inventory&amp;family=venue&amp;indexing=unexpected');
    expect(html).toMatch(/href="\/admin\/landing-seo\/?#landing-family-VENUE"/);
    const issues = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ tab: 'issues', finding: 'recent' }) }));
    expect(issues).toContain('Mark resolved');
    expect(issues).toContain('Recheck');
    const filteredIssues = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ tab: 'issues', severity: 'HIGH', q: 'venue' }) }));
    expect(filteredIssues).toContain('<option value="HIGH" selected="">HIGH</option>');
    expect(filteredIssues).toContain('value="venue"');
    expect(filteredIssues).toContain('Clear filters');
    mock.candidates.mockClear();
    const inventory = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ tab: 'inventory', family: 'venue', canonical: 'conflict' }) }));
    expect(inventory).toContain('1 matching URLs');
    expect(inventory).toContain('<option value="venue" selected="">Venues</option>');
    expect(inventory).toContain('<option value="conflict" selected="">Canonical conflict</option>');
    expect(inventory).not.toMatch(/Apply filters/i);
    expect(inventory).toContain('/venues/unexpected/');
    expect(inventory).toContain('Practice Arena');
    expect(inventory).toContain('View Public Page');
    expect(inventory).not.toContain('/info/canonical/');
    expect(mock.audit).not.toHaveBeenCalled();
    mock.user.mockResolvedValue(author);
    const settings = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ tab: 'settings' }) }));
    expect(settings).toContain('Automatic indexing eligibility');
    expect(settings).not.toContain('Save eligibility');
    mock.user.mockResolvedValue({ id: 'denied', roles: [] });
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('/admin/?denied=1');
  });

  it('returns title matches and policy details, paginates server-side, and scopes related findings', async () => {
    mock.candidates.mockResolvedValue([...candidates, ...Array.from({ length: 26 }, (_, i) => candidate('venue', `/venues/extra-${i}/`))]);
    const match = await getSeoUrlInventory(seoManager, { q: 'practice arena' });
    expect(match.rows).toEqual([expect.objectContaining({
      title: 'Practice Arena', canonical: 'conflict', canonicalTarget: '/disciplines/archived/',
      publication: 'Public', publicHref: '/venues/unexpected/', sitemap: 'excluded',
      policy: expect.objectContaining({ robots: 'noindex, follow', source: 'page-type-default' }),
    })]);
    const secondPage = await getSeoUrlInventory(seoManager, { family: 'venue', page: 2 });
    expect(secondPage).toMatchObject({ total: 27, page: 2, pageSize: 25, totalPages: 2 });
    expect(secondPage.rows).toHaveLength(2);
    expect(await getSeoUrlInventory(seoManager, { family: 'venue', size: 50 })).toMatchObject({ total: 27, page: 1, pageSize: 50, totalPages: 1 });
    mock.findFindings.mockResolvedValue([]);
    await getRelatedSeoFindings(author, '/venues/unexpected/');
    expect(mock.findFindings).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { article: { createdById: author.id }, affectedUrl: { in: expect.arrayContaining(['/venues/unexpected/']) } },
    }));
  });

  it('previews and applies confirmed URLs only, preserving protected, delegated, stale and unauthorized rows', async () => {
    mock.writeLanding.mockReset();
    const landings = [
      candidate('venue', '/venues/edit/', { target: { type: 'VENUE', id: 'one', updatedAt: null }, editorNoindex: true }),
      candidate('venue', '/venues/stale/', { target: { type: 'VENUE', id: 'two', updatedAt: null } }),
      candidate('venue', '/venues/fail/', { target: { type: 'VENUE', id: 'three', updatedAt: null } }),
      candidate('venue', '/venues/archived/', { target: { type: 'VENUE', id: 'archive', updatedAt: null }, protection: 'archived' }),
      candidate('legal', '/info/live/', { target: { type: 'INFO_PAGE', id: 'snapshot', updatedAt: null } }),
      candidate('article', '/articles/live/', { target: { type: 'ARTICLE', id: 'article', version: 2 } }),
    ];
    mock.candidates.mockResolvedValue(landings);
    const input = { paths: landings.map((row) => row.subject.path), indexing: 'AUTO', following: 'NOFOLLOW' } as const;
    const request = { ...input, paths: [...input.paths] };
    const preview = await previewSeoPolicy(seoManager, request);
    expect(preview[0]).toMatchObject({ before: 'noindex, follow', after: 'index, nofollow', sitemapBefore: false, sitemapAfter: true });
    expect(preview.slice(3).every((row) => !row.token)).toBe(true);
    expect(mock.writeLanding).not.toHaveBeenCalled();
    expect((await previewSeoPolicy(author, request)).every((row) => !row.token)).toBe(true);

    landings[1] = candidate('venue', '/venues/stale/', { target: { type: 'VENUE', id: 'two', updatedAt: new Date(0).toISOString() } });
    mock.writeLanding.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('DB failure'));
    const result = await applySeoPolicy(seoManager, request, preview.flatMap(({ path, token }) => token ? [[path, token]] : []));
    expect(result.map((row) => row.status)).toEqual(['updated', 'skipped', 'failed', 'skipped', 'skipped', 'skipped']);
    expect(mock.writeLanding).toHaveBeenCalledTimes(2);
    expect(mock.writeLanding).toHaveBeenNthCalledWith(1, seoManager, 'VENUE', 'one', null, 'AUTO', 'NOFOLLOW');
  });

  it('changes only live article policy fields under the existing version guard', async () => {
    mock.article.mockResolvedValue({ id: 'article', createdById: author.id, workflowStatus: 'PUBLISHED', version: 2 });
    mock.updateArticle.mockResolvedValue({ count: 1 });
    mock.transaction.mockImplementation((run) => run({
      article: { updateMany: mock.updateArticle },
      articleSeo: { upsert: mock.updateArticleSeo },
      auditLog: { create: mock.audit },
    }));
    const editor = { id: 'editor', roles: ['editor'] as RoleKey[] };
    await expect(setPublishedArticleSeoPolicy(author, 'article', 2, 'AUTO', 'NOFOLLOW')).rejects.toMatchObject({ code: 'forbidden' });
    await expect(setPublishedArticleSeoPolicy(editor, 'article', 1, 'AUTO', 'NOFOLLOW')).rejects.toMatchObject({ code: 'conflict' });
    expect(mock.transaction).not.toHaveBeenCalled();
    await setPublishedArticleSeoPolicy(editor, 'article', 2, 'AUTO', 'NOFOLLOW');
    expect(mock.updateArticle).toHaveBeenCalledWith({ where: { id: 'article', version: 2, workflowStatus: 'PUBLISHED' }, data: { version: { increment: 1 } } });
    expect(mock.updateArticleSeo).toHaveBeenCalledWith(expect.objectContaining({
      update: { indexPolicy: 'AUTO', followPolicy: 'NOFOLLOW', robots: 'index, nofollow' },
    }));
  });
});
