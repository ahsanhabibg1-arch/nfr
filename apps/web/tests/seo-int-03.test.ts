import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { notifySeoPeer } from '../lib/cms/seoCache';
import { POST } from '../app/api/internal/revalidate/route';
import { venueSeoEligibility, competitorSeoEligibility } from '../lib/batch12Content';
import { resolveSeoPolicy } from '../lib/seo/policy';
import { evaluateSitemap, loadSitemapCandidates } from '../lib/seo/sitemapEntries';
import { buildRouteIndex } from '../lib/seo/routeIndex';
import { resolveEntityPolicy } from '../lib/cms/entitySeoService';
import { analyzeTechnical, type ArticleInv, type Inventory } from '../lib/seo-intel/analyzers';

const { invalidate, warn } = vi.hoisted(() => ({ invalidate: vi.fn(), warn: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: invalidate }));
vi.mock('../lib/logger', () => ({ log: { warn } }));
vi.mock('../lib/db', () => {
  const empty = { findMany: async () => [] };
  const coverage = { groupBy: async () => [] };
  return { prisma: {
    article: empty, entitySeo: empty, sectionConfig: empty, pageLayout: empty, category: empty,
    discipline: empty, subcategory: empty, rodeoHub: empty, rodeoEvent: empty, rodeoEventEdition: empty,
    venue: empty, competitor: empty, author: empty,
    competitionSession: coverage, competitionResult: coverage, competitionStanding: coverage,
    seoConfig: { findUnique: async () => null },
    siteConfig: { findUnique: async () => ({ published: { noindex: true } }) },
    infoPage: {
      findMany: async ({ where }: { where: { archivedAt?: null } }) => 'archivedAt' in where
        ? [{ slug: 'editorial-guide', updatedAt: new Date(0), publishedSnapshot: {
          title: 'Published guide', body: 'Published content',
          seo: { canonicalOverride: '/info/canonical-guide/', indexPolicy: 'INDEX' },
        } }]
        : [],
    },
  } };
});

const peer = 'https://peer.example.test';
const secret = 'isolated-revalidation-test';

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('INTERNAL_REVALIDATE_SECRET', secret);
  vi.stubEnv('INTERNAL_REVALIDATE_PEER_ORIGIN', peer);
  vi.stubEnv('STAGING_NOINDEX', 'false');
});

it('excludes a canonical-away Info Page using its published snapshot', async () => {
  const sitemap = evaluateSitemap(await loadSitemapCandidates(), peer);
  expect(sitemap.excluded).toContainEqual(expect.objectContaining({
    reason: 'canonical-away',
    candidate: expect.objectContaining({
      subject: expect.objectContaining({ path: '/info/editorial-guide/', published: true, indexing: 'INDEX' }),
    }),
  }));
});

it('honors the published owner noindex on the Coverage archive', async () => {
  const sitemap = evaluateSitemap(await loadSitemapCandidates(), peer);
  expect(sitemap.excluded).toContainEqual(expect.objectContaining({
    reason: 'editor-noindex',
    candidate: expect.objectContaining({ subject: expect.objectContaining({ path: '/coverage/' }) }),
  }));
});

it('excludes sitemap candidates when the origin-wide indexing switch is off', async () => {
  vi.stubEnv('STAGING_NOINDEX', 'true');
  expect(evaluateSitemap(await loadSitemapCandidates(), peer).entries).toEqual([]);
});

it('audits the nested article URL and honors an explicit policy over a stale robots mirror', () => {
  const article: ArticleInv = {
    id: 'a', slug: 'dispatch', title: 'Dispatch', status: 'PUBLISHED', publicPath: '/news/dispatch/',
    indexing: 'INDEX', robots: 'noindex, follow', canonicalUrl: peer + '/articles/dispatch/',
    excerpt: null, categoryId: null, categoryName: null, authorName: null, createdById: null,
    heroImageUrl: null, publishedAt: null, seoTitle: null, metaDescription: null, ogImage: null,
    imageAltText: null, imageSeoTitle: null, bodyWords: 0, sourceCount: 0,
    headings: [], internalLinks: [], disciplineSlugs: [], hubIds: [], eventIds: [], editions: [], relatedIds: [],
  };
  const inventory: Inventory = {
    articles: [article], articleStatusBySlug: new Map([['dispatch', 'PUBLISHED']]),
    validPaths: new Set(['/news/dispatch/']), redirectSources: new Map(),
    sitemap: { urls: new Set(['/news/dispatch/']), duplicates: [] },
    hubs: [], events: [], editions: [], disciplines: [], venues: [], categories: [],
    mediaByUrl: new Map(), currentYear: 2026,
  };
  expect(analyzeTechnical(inventory, peer)).toEqual([]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('peer SEO invalidation', () => {
  it('authenticates to the exact endpoint and invalidates locally at the receiver without forwarding', async () => {
    const fetch = vi.fn(async (_endpoint: URL, init: RequestInit) => POST({
      json: async () => JSON.parse(String(init.body)),
    } as NextRequest));
    vi.stubGlobal('fetch', fetch);
    await notifySeoPeer();
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [endpoint, init] of fetch.mock.calls) {
      expect(endpoint.href).toBe(peer + '/api/internal/revalidate/');
      expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    }
    expect(invalidate.mock.calls).toEqual([['/', 'layout'], ['/sitemap.xml']]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('skips absent configuration and rejects URL components', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const origin of ['', peer + '/evil', peer + '?redirect=yes', 'https://secret@peer.example.test', 'https://127.0.0.1']) {
      vi.stubEnv('INTERNAL_REVALIDATE_PEER_ORIGIN', origin);
      await notifySeoPeer();
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('reports unsuccessful responses and bounded timeouts without rejecting the save', async () => {
    const timer = setTimeout(() => {}, 3_000);
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(async (_endpoint, { signal }: { signal: AbortSignal }) => {
        await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }));
    try {
      await expect(notifySeoPeer()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith('SEO peer revalidation failed', { path: '/', status: 503 });
      expect(warn).toHaveBeenCalledWith('SEO peer revalidation unavailable', { path: '/sitemap.xml', reason: 'TimeoutError' });
    } finally {
      clearTimeout(timer);
    }
  });
});

it('keeps profile robots and sitemap eligibility aligned for thin, archived, and canonical-away profiles', () => {
  const thin = competitorSeoEligibility({ summary: '', articleCount: 0, editionCount: 0, disciplineCount: 0 });
  const archived = venueSeoEligibility({ archivedAt: true, summary: 'A venue', description: null, editionCount: 1 });
  const subjects = [
    { path: '/competitors/auto/', published: true, ...thin },
    { path: '/competitors/index/', published: true, ...thin, indexing: 'INDEX' as const },
    { path: '/venues/archived/', published: true, ...archived, indexing: 'INDEX' as const, following: 'FOLLOW' as const },
    { path: '/competitors/duplicate/', published: true, ...thin, indexing: 'INDEX' as const, canonical: peer + '/competitors/index/' },
  ];
  const sitemap = evaluateSitemap(subjects.map((subject) => ({
    subject, family: 'competitor', changeFrequency: 'monthly', priority: 0.5,
  })), peer);
  expect(sitemap.entries.map(({ url }) => url)).toEqual([peer + '/competitors/index/']);
  expect(subjects.map((subject) => resolveSeoPolicy(subject, peer).robots)).toEqual([
    { index: false, follow: false }, { index: true, follow: true },
    { index: false, follow: false }, { index: true, follow: true },
  ]);
  expect(resolveEntityPolicy({ indexPolicy: 'INDEX', followPolicy: 'FOLLOW' }, {
    title: 'Venue', description: 'Archived venue', path: subjects[2].path,
    protection: archived.protection, protectionKeepsFollow: archived.protectionKeepsFollow,
  }, peer).robots).toEqual({ index: false, follow: false });

  const routes = buildRouteIndex({
    sitemap, articles: [{ slug: 'dispatch', status: 'PUBLISHED', publicPath: '/news/dispatch/' }],
    venueSlugs: [], competitorSlugs: [], categorySlugs: [], editions: [], redirects: new Map(),
  });
  expect(routes.get('/venues/archived/')?.status).toBe('noindex');
  expect(routes.get('/competitors/duplicate/')?.status).toBe('canonical-away');
  expect(routes.get('/articles/dispatch/')).toMatchObject({ status: 'redirect', redirectTo: '/news/dispatch/' });
});
