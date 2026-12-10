import { beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { RouteIndex, RouteInfo } from '../lib/seo/routeIndex';

/**
 * SEO-INT-10 §06 — ONE indexing policy, honoured identically by every consumer.
 *
 * The risk this suite exists to catch is divergence, not a wrong answer: the
 * public page, the sitemap, the URL Inventory, the findings, the link
 * diagnostics, the historical snapshots and provider inspection eligibility all
 * answer "may this URL be indexed?" — and SEO work becomes unfalsifiable the
 * moment two of them disagree.
 *
 * So each test takes the REAL route index built from the isolated test database
 * (the S4 sitemap evaluation is its authority) and asserts that a second
 * consumer's answer is derivable from it, for every resource family at once
 * rather than for one hand-picked page. Nothing here writes to the database,
 * contacts a provider or submits a URL.
 */

let prisma: PrismaClient;
let orchestrator: typeof import('../lib/seo-intel/orchestrator');
let routeIndexMod: typeof import('../lib/seo/routeIndex');
let overview: typeof import('../lib/seo-intel/indexingOverview');
let policyMod: typeof import('../lib/seo/policy');
let snapshotsMod: typeof import('../lib/seo-monitor/snapshots');
let SITE_URL = '';
let available = false;

if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    orchestrator = await import('../lib/seo-intel/orchestrator');
    routeIndexMod = await import('../lib/seo/routeIndex');
    overview = await import('../lib/seo-intel/indexingOverview');
    policyMod = await import('../lib/seo/policy');
    snapshotsMod = await import('../lib/seo-monitor/snapshots');
    SITE_URL = (await import('../lib/seo')).SITE_URL;
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;

pg('SEO-INT-10 §06 — unified SEO policy across every resource type', () => {
  let routes: RouteIndex;
  let listed: Set<string>;
  let inventory: Awaited<ReturnType<typeof orchestrator.buildInventory>>;

  beforeAll(async () => {
    inventory = await orchestrator.buildInventory(prisma);
    routes = inventory.routes!;
    listed = inventory.sitemap!.urls;
  }, 120_000);

  const entries = (): [string, RouteInfo][] => Array.from(routes);
  const publicly = () => entries().filter(([, r]) => routeIndexMod.RENDERS_PUBLICLY.has(r.status));

  it('has a route index covering every family the inventory discovered', () => {
    expect(routes.size).toBeGreaterThan(20);
    const families = new Set(entries().map(([, r]) => r.family));
    // Not every family needs rows in a fixture database, but the three that
    // carry the site's editorial weight must be present or the rest of this
    // suite is checking an empty set.
    for (const required of ['article', 'home', 'legal']) expect(families).toContain(required);
  });

  it('answers the indexing question identically for the sitemap and the inventory', () => {
    const rows = overview.indexingRows(routes, listed, SITE_URL);
    expect(rows).toHaveLength(routes.size);

    for (const row of rows) {
      const route = routes.get(row.path)!;
      if (row.sitemap !== 'included') continue;
      // A URL may only be listed if it renders AND indexing is permitted. A
      // noindex, protected or redirecting URL in the sitemap is the classic
      // way a site asks Google to index what it also forbids.
      expect(routeIndexMod.RENDERS_PUBLICLY.has(route.status)).toBe(true);
      expect(row.indexing, `sitemap-listed ${row.path}`).toBe('permitted');
    }
  });

  it('never lists a URL whose own resolved policy forbids indexing', () => {
    for (const path of listed) {
      const route = routes.get(path);
      expect(route, `sitemap URL absent from the route index: ${path}`).toBeDefined();
      const subject = route!.subject;
      if (!subject) continue;
      const resolved = policyMod.resolveSeoPolicy(subject, SITE_URL);
      expect(resolved.robots.index, `listed but noindex: ${path}`).toBe(true);
      expect(resolved.mandatoryProtection, `listed but protected: ${path}`).toBeFalsy();
    }
  });

  it('derives validPaths from exactly the publicly rendering routes', () => {
    // `validPaths` is what the link analyzers treat as a real destination. If it
    // drifted from the route index, a working link would be reported broken.
    expect([...inventory.validPaths].sort()).toEqual(publicly().map(([p]) => p).sort());
  });

  it('counts the same index-permitted resources in the inventory and the snapshot metrics', async () => {
    const summary = overview.summarizeIndexing(routes, listed, SITE_URL);
    const policy = await snapshotsMod.computeWebsitePolicyMetrics(prisma);
    // The historical chart and the workspace table must be the same number, or
    // a trend line silently measures something the screen never showed.
    expect(policy.metrics.indexPermittedResources).toBe(summary.totals.statuses.permitted);
    expect(policy.metrics.discoveredResources).toBe(summary.totals.total);
    expect(policy.metrics.unexpectedIndexingResources).toBe(summary.totals.statuses.unexpected);
  }, 120_000);

  it('sums every family to the site totals, with nothing uncounted', () => {
    const summary = overview.summarizeIndexing(routes, listed, SITE_URL);
    const sum = (pick: (c: typeof summary.totals) => number) =>
      summary.families.reduce((total, family) => total + pick(family), 0);
    expect(sum((c) => c.total)).toBe(summary.totals.total);
    expect(sum((c) => c.included)).toBe(summary.totals.included);
    for (const status of Object.keys(summary.totals.statuses) as (keyof typeof summary.totals.statuses)[]) {
      expect(sum((c) => c.statuses[status]), status).toBe(summary.totals.statuses[status]);
    }
  });

  it('offers only index-permitted URLs for provider inspection', async () => {
    const targets = await snapshotsMod.inspectionTargets(prisma, 'GOOGLE_SEARCH_CONSOLE', 'sc-domain:example', 50);
    expect(targets.eligible).toBeGreaterThan(0);
    for (const path of targets.paths) {
      const route = routes.get(path);
      expect(route, `inspection target outside the route index: ${path}`).toBeDefined();
      // Spending a provider's quota asking about a URL the site tells robots to
      // ignore is both wasteful and misleading.
      expect(route!.status, path).not.toBe('noindex');
      expect(routeIndexMod.RENDERS_PUBLICLY.has(route!.status), path).toBe(true);
      expect(overview.indexingStatus(route!, SITE_URL), path).toBe('permitted');
    }
    const eligible = publicly().filter(([, r]) => r.status !== 'noindex');
    expect(targets.eligible).toBe(eligible.length);
    // Eligibility is the SAME predicate the inventory screen calls "indexing
    // permitted": a provider is never asked about a URL the screen withholds.
    for (const [path, route] of eligible) {
      expect(overview.indexingStatus(route, SITE_URL), path).toBe('permitted');
    }
  }, 120_000);

  it('treats a noindex page as a valid link destination, not a broken link', () => {
    const noindex = publicly().filter(([, r]) => r.status === 'noindex');
    // The site has noindex-but-real pages by design (search, auth, thin
    // directory records). Linking to one is correct; reporting it broken is not.
    expect(noindex.length).toBeGreaterThan(0);
    for (const [path] of noindex) {
      expect(inventory.validPaths.has(path), `noindex route missing from validPaths: ${path}`).toBe(true);
      expect(routeIndexMod.resolveRoute(routes, path).status).toBe('noindex');
    }
  });

  it('keeps admin and API paths out of every public surface', () => {
    for (const prefix of routeIndexMod.NON_PUBLIC_PREFIXES) {
      const leaked = entries().filter(([path, r]) =>
        path.startsWith(prefix) && routeIndexMod.RENDERS_PUBLICLY.has(r.status));
      expect(leaked.map(([p]) => p)).toEqual([]);
      expect([...listed].filter((p) => p.startsWith(prefix))).toEqual([]);
    }
    const rows = overview.indexingRows(routes, listed, SITE_URL);
    for (const row of rows) {
      if (!routeIndexMod.NON_PUBLIC_PREFIXES.some((prefix) => row.path.startsWith(prefix))) continue;
      expect(row.indexing).toBe('protected');
      expect(row.sitemap).toBe('excluded');
    }
  });

  it('classifies a redirect as a redirect everywhere, and never as a destination', () => {
    const redirects = entries().filter(([, r]) => r.status === 'redirect');
    for (const [path, route] of redirects) {
      expect(overview.indexingStatus(route, SITE_URL)).toBe('redirect');
      expect(listed.has(path), `redirect in the sitemap: ${path}`).toBe(false);
      expect(inventory.validPaths.has(path), `redirect treated as a destination: ${path}`).toBe(false);
      expect(inventory.redirectSources.has(path)).toBe(true);
    }
  });

  it('reports an unpublished resource as absent, not as noindex', () => {
    for (const [path, route] of entries()) {
      if (route.status !== 'unpublished') continue;
      // A draft is a 404, so it is neither a link target nor a sitemap URL nor
      // something to ask a provider about.
      expect(inventory.validPaths.has(path)).toBe(false);
      expect(listed.has(path)).toBe(false);
      expect(overview.indexingStatus(route, SITE_URL)).toBe('protected');
    }
  });

  it('gives every publicly rendering resource with a subject a resolvable policy', () => {
    for (const [path, route] of publicly()) {
      if (!route.subject) continue;
      const resolved = policyMod.resolveSeoPolicy(route.subject, SITE_URL);
      expect(typeof resolved.robots.index, path).toBe('boolean');
      expect(typeof resolved.robots.follow, path).toBe('boolean');
      expect(policyMod.INDEXING_PREFERENCES).toContain(resolved.indexingPreference);
      // The route status and the resolved policy must agree about indexing;
      // 'unexpected' is the audit's name for the case where they do not, and it
      // must be reported rather than silently reconciled.
      const agrees = resolved.robots.index === (route.status !== 'noindex');
      if (!agrees) expect(overview.indexingStatus(route, SITE_URL)).toBe('unexpected');
    }
  });
});
