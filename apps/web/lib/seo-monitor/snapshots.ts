import 'server-only';
import type { PrismaClient, Prisma } from '@prisma/client';
import { buildInventory } from '../seo-intel/orchestrator';
import { classifyOrphans } from '../seo-intel/linkDiagnostics';
import { RENDERS_PUBLICLY } from '../seo/routeIndex';
import { unexpectedIndexing } from '../seo-intel/indexingOverview';
import { SITE_URL } from '../seo';

/**
 * SEO-INT-09 §09 — historical SEO snapshots.
 *
 * EVERY NUMBER HERE IS COUNTED, NEVER ESTIMATED. There is no extrapolation from
 * a sample to a site total: a URL-inspection batch of 10 can tell you about 10
 * URLs and nothing more, so `knownIndexed` is a count of confirmations and the
 * rest is `unknown` — reported as unknown, not as "not indexed".
 *
 * THREE LANES, NEVER MIXED (the `source` column):
 *   website-policy    what this site declares about itself (inventory, sitemap,
 *                     findings, link graph). Complete by construction.
 *   provider-evidence what Google or Bing actually confirmed, per property.
 *                     Always partial coverage, and says so.
 *   imported-report   operator-uploaded aggregate reports, kept apart because
 *                     their grain and freshness differ from live evidence.
 */

export const SNAPSHOT_SOURCES = ['website-policy', 'provider-evidence', 'imported-report'] as const;
export type SnapshotSource = (typeof SNAPSHOT_SOURCES)[number];

/** How old provider evidence may be before the freshness check calls it stale. */
export const STALE_EVIDENCE_DAYS = 30;

export interface SnapshotInput {
  source: SnapshotSource;
  /** "" when the lane is not provider-scoped — never null (see the schema note). */
  providerKey?: string;
  propertyKey?: string;
  observedAt: Date;
  complete: boolean;
  coverage: number;
  metrics: Record<string, number>;
  occurrenceId?: string | null;
}

/** UTC calendar day of an instant, as a date-only value. */
export const utcDay = (instant: Date): Date =>
  new Date(Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()));

export type RecordOutcome = 'created' | 'updated' | 'kept-existing';

/**
 * Store one observation for one day and lane.
 *
 * `@@unique([day, source, providerKey, propertyKey])` makes the day/lane the
 * identity, so a job that runs twice in one day refreshes its row instead of
 * producing two conflicting histories.
 *
 * REFUSES TO DOWNGRADE. If a complete observation already exists for the day, a
 * later INCOMPLETE one does not replace it, and neither does one with strictly
 * less coverage. Partial evidence must never erase better evidence (§02).
 */
export async function recordSnapshot(db: PrismaClient, input: SnapshotInput): Promise<RecordOutcome> {
  const day = utcDay(input.observedAt);
  const providerKey = input.providerKey ?? '';
  const propertyKey = input.propertyKey ?? '';
  const identity = { day, source: input.source, providerKey, propertyKey };

  const existing = await db.seoMonitorSnapshot.findUnique({
    where: { day_source_providerKey_propertyKey: identity },
    select: { id: true, complete: true, coverage: true },
  });

  if (existing) {
    const downgrade = (existing.complete && !input.complete) || input.coverage < existing.coverage;
    if (downgrade) return 'kept-existing';
    await db.seoMonitorSnapshot.update({
      where: { id: existing.id },
      data: {
        observedAt: input.observedAt, complete: input.complete, coverage: input.coverage,
        metrics: input.metrics as unknown as Prisma.InputJsonValue,
        occurrenceId: input.occurrenceId ?? undefined,
      },
    });
    return 'updated';
  }

  await db.seoMonitorSnapshot.create({
    data: {
      ...identity, observedAt: input.observedAt, complete: input.complete, coverage: input.coverage,
      metrics: input.metrics as unknown as Prisma.InputJsonValue,
      occurrenceId: input.occurrenceId ?? null,
    },
  });
  return 'created';
}

/**
 * What the site itself declares, right now.
 *
 * Reuses the audit inventory and the stored link graph — the same data the SEO
 * Intelligence screens already show, so a chart can never disagree with the
 * workspace it was computed from.
 */
export async function computeWebsitePolicyMetrics(db: PrismaClient): Promise<{ metrics: Record<string, number>; coverage: number }> {
  const inv = await buildInventory(db);

  let discoveredResources = 0;
  let indexPermitted = 0;
  let renders = 0;
  let unexpected = 0;
  for (const [, route] of inv.routes ?? new Map()) {
    discoveredResources += 1;
    if (!RENDERS_PUBLICLY.has(route.status)) continue;
    renders += 1;
    if (route.status !== 'noindex') indexPermitted += 1;
    // Reuses the SAME predicate the Overview screen uses, so "unexpected"
    // cannot mean one thing in a chart and another in the inventory.
    if (route.subject && unexpectedIndexing(route.subject, SITE_URL, route)) unexpected += 1;
  }

  const [findingsBySeverity, findingsByStatus, linksByHealth, recommendations] = await Promise.all([
    db.seoFinding.groupBy({ by: ['severity'], where: { status: 'OPEN' }, _count: { _all: true } }),
    db.seoFinding.groupBy({ by: ['status'], _count: { _all: true } }),
    db.seoInternalLink.groupBy({ by: ['health'], _count: { _all: true } }),
    db.seoLinkRecommendation.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);

  const edges = await db.seoInternalLink.findMany({
    select: {
      sourceType: true, sourceId: true, sourcePath: true, targetType: true, targetId: true,
      targetPath: true, resolvedPath: true, placement: true, anchorText: true, health: true,
    },
    take: 20_000,
  });
  const orphans = classifyOrphans(inv, edges.map((edge) => ({
    sourceType: edge.sourceType as 'article' | 'landing' | 'navigation' | 'global_block',
    sourceId: edge.sourceId, sourcePath: edge.sourcePath,
    declaredHref: edge.targetPath, placement: edge.placement as never,
    anchorText: edge.anchorText, contextExcerpt: null, blockIndex: null, itemIndex: null,
    occurrenceIndex: 0, edgeFingerprint: '', targetPath: edge.targetPath,
    resolvedPath: edge.resolvedPath, targetType: edge.targetType, targetId: edge.targetId,
    health: edge.health as never, redirectTo: null, targetPublication: null,
    targetIndexing: null, redirectProblem: null,
  })));

  const bySeverity = Object.fromEntries(findingsBySeverity.map((row) => [row.severity, row._count._all]));
  const byStatus = Object.fromEntries(findingsByStatus.map((row) => [row.status, row._count._all]));
  const byHealth = Object.fromEntries(linksByHealth.map((row) => [row.health, row._count._all]));
  const byRec = Object.fromEntries(recommendations.map((row) => [row.status, row._count._all]));

  const publishedArticles = inv.articles.filter((a) => a.status === 'PUBLISHED' && !a.hiddenFixture).length;

  return {
    coverage: discoveredResources,
    metrics: {
      discoveredResources,
      renderingResources: renders,
      indexPermittedResources: indexPermitted,
      sitemapEligibleResources: inv.sitemap?.urls.size ?? 0,
      sitemapDuplicateFamilies: inv.sitemap?.duplicates.length ?? 0,
      publishedArticles,
      unexpectedIndexingResources: unexpected,

      openFindingsCritical: bySeverity.CRITICAL ?? 0,
      openFindingsHigh: bySeverity.HIGH ?? 0,
      openFindingsMedium: bySeverity.MEDIUM ?? 0,
      openFindingsLow: bySeverity.LOW ?? 0,
      openFindingsInfo: bySeverity.INFO ?? 0,
      openFindingsTotal: findingsBySeverity.reduce((n, row) => n + row._count._all, 0),
      resolvedFindingsTotal: byStatus.RESOLVED ?? 0,

      internalLinksTotal: linksByHealth.reduce((n, row) => n + row._count._all, 0),
      internalLinksOk: byHealth.OK ?? 0,
      internalLinksBroken: byHealth.BROKEN ?? 0,
      internalLinksUnpublished: byHealth.UNPUBLISHED ?? 0,
      internalLinksProtected: byHealth.PROTECTED ?? 0,
      internalLinksRedirected: byHealth.REDIRECTED ?? 0,
      internalLinksCanonicalConflict: byHealth.CANONICAL_CONFLICT ?? 0,
      trueOrphanResources: orphans.trueOrphans.length,
      weakContextualResources: orphans.weakContextual.length,
      linkOpportunitiesOpen: byRec.PROPOSED ?? 0,
    },
  };
}

/**
 * What ONE provider actually confirmed about ONE property.
 *
 * `knownIndexed` + `knownNotIndexed` + `unknown` always sums to the eligible
 * population, and `unknown` is normally the largest of the three. That is the
 * honest shape of inspection evidence and the reason no total here is ever
 * presented as the site's index coverage.
 */
export async function computeProviderEvidenceMetrics(
  db: PrismaClient,
  provider: 'GOOGLE_SEARCH_CONSOLE' | 'BING_WEBMASTER',
  propertyRef: string,
  eligibleResources: number,
  now = new Date(),
): Promise<{ metrics: Record<string, number>; coverage: number; complete: boolean }> {
  const staleBefore = new Date(now.getTime() - STALE_EVIDENCE_DAYS * 24 * 60 * 60_000);

  const inspections = await db.searchUrlInspection.findMany({
    where: { provider, propertyRef },
    select: { inspectedUrl: true, verdict: true, coverageState: true, inspectedAt: true },
    orderBy: { inspectedAt: 'desc' },
    take: 20_000,
  });

  // Latest observation per URL only: an old verdict must never outvote a newer one.
  const latest = new Map<string, { verdict: string; inspectedAt: Date }>();
  for (const row of inspections) if (!latest.has(row.inspectedUrl)) latest.set(row.inspectedUrl, row);

  let knownIndexed = 0;
  let knownNotIndexed = 0;
  let stale = 0;
  for (const row of latest.values()) {
    const indexed = /^(PASS|INDEXED|NEUTRAL_INDEXED)$/i.test(row.verdict) || /^indexed$/i.test(row.verdict);
    if (indexed) knownIndexed += 1; else knownNotIndexed += 1;
    if (row.inspectedAt < staleBefore) stale += 1;
  }

  const [performance, sitemaps] = await Promise.all([
    db.searchPerformanceRow.aggregate({
      where: { provider, propertyRef, grain: 'date' },
      _sum: { clicks: true, impressions: true },
      _avg: { ctr: true, position: true },
    }),
    db.searchSitemapSnapshot.findMany({
      where: { provider, propertyRef },
      orderBy: { observedAt: 'desc' }, take: 50,
      select: { sitemapUrl: true, errors: true, warnings: true, submittedUrls: true, indexedUrls: true, observedAt: true },
    }),
  ]);

  const newestPerSitemap = new Map<string, (typeof sitemaps)[number]>();
  for (const row of sitemaps) if (!newestPerSitemap.has(row.sitemapUrl)) newestPerSitemap.set(row.sitemapUrl, row);

  const inspected = latest.size;
  return {
    coverage: inspected,
    // Inspection evidence is complete only in the (unlikely) case that every
    // eligible resource has been inspected. Otherwise the row says so.
    complete: eligibleResources > 0 && inspected >= eligibleResources,
    metrics: {
      eligibleResources,
      inspectedResources: inspected,
      knownIndexed,
      knownNotIndexed,
      unknownEvidence: Math.max(0, eligibleResources - inspected),
      staleEvidence: stale,
      sitemapsTracked: newestPerSitemap.size,
      sitemapErrors: [...newestPerSitemap.values()].reduce((n, row) => n + (row.errors ?? 0), 0),
      sitemapWarnings: [...newestPerSitemap.values()].reduce((n, row) => n + (row.warnings ?? 0), 0),
      performanceClicks: Math.round(performance._sum.clicks ?? 0),
      performanceImpressions: Math.round(performance._sum.impressions ?? 0),
      performanceCtrBasisPoints: Math.round((performance._avg.ctr ?? 0) * 10_000),
      performanceAveragePositionTenths: Math.round((performance._avg.position ?? 0) * 10),
    },
  };
}

/**
 * SEO-INT-10 §04 — which URLs a bounded URL-inspection run should ask about.
 *
 * THE SAME ELIGIBILITY THE REST OF THE SYSTEM USES: a route that renders
 * publicly and is not noindex. No URL outside the inventory is ever proposed,
 * which is also what `inspectSearchUrls` independently enforces.
 *
 * ORDERING IS THE WHOLE POINT. Never-inspected URLs come first, then the
 * oldest evidence. A bounded batch therefore raises coverage and refreshes
 * staleness instead of re-asking about the same page every run.
 */
export async function inspectionTargets(
  db: PrismaClient,
  provider: string,
  propertyRef: string,
  limit: number,
): Promise<{ paths: string[]; eligible: number }> {
  const inv = await buildInventory(db);
  const eligible: string[] = [];
  for (const [path, route] of inv.routes ?? new Map()) {
    if (!RENDERS_PUBLICLY.has(route.status)) continue;
    if (route.status === 'noindex') continue;
    eligible.push(path);
  }

  const inspections = await db.searchUrlInspection.findMany({
    where: { provider: provider as never, propertyRef },
    select: { inspectedUrl: true, inspectedAt: true },
    orderBy: { inspectedAt: 'desc' },
    take: 20_000,
  });
  const newest = new Map<string, Date>();
  for (const row of inspections) if (!newest.has(row.inspectedUrl)) newest.set(row.inspectedUrl, row.inspectedAt);

  const ranked = eligible
    .map((path) => ({ path, at: newest.get(new URL(path, SITE_URL).href) ?? null }))
    .sort((a, b) => {
      if (a.at === null && b.at === null) return a.path.localeCompare(b.path);
      if (a.at === null) return -1;
      if (b.at === null) return 1;
      return a.at.getTime() - b.at.getTime();
    });

  return { paths: ranked.slice(0, Math.max(0, limit)).map((row) => row.path), eligible: eligible.length };
}

/** Metrics from operator-uploaded aggregate reports, kept in their own lane. */
export async function computeImportedReportMetrics(
  db: PrismaClient,
  provider: 'GOOGLE_SEARCH_CONSOLE' | 'BING_WEBMASTER',
  propertyRef: string,
): Promise<{ metrics: Record<string, number>; coverage: number }> {
  const imports = await db.searchReportImport.findMany({
    where: { provider, propertyRef }, orderBy: { importedAt: 'desc' }, take: 25,
    select: { id: true, rowCount: true, reportDate: true },
  });
  return {
    coverage: imports.length,
    metrics: {
      importedReports: imports.length,
      importedRows: imports.reduce((n, row) => n + (row.rowCount ?? 0), 0),
    },
  };
}
