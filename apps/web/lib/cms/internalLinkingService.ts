import 'server-only';
import type { Prisma, PrismaClient, SeoLinkPlacement, SeoLinkHealth } from '@prisma/client';
import { prisma } from '../db';
import { SITE_URL } from '../seo';
import { roleHasPermission } from '../auth/rbac';
import { audit, type Actor } from './guard';
import { ServiceError } from './articleService';
import { buildInventory } from '../seo-intel/orchestrator';
import { acquireAuditLock, AuditLockError, type AuditLockHandle } from '../seo-intel/auditLock';
import { SEO_ENGINE_VERSION, DEFAULT_THRESHOLDS } from '../seo-intel/rules';
import { discoverEdges, type GraphExtras, type ResolvedEdge, type LinkPlacement } from '../seo-intel/linkGraph';
import { collectArticleLinks } from '../seo/articleLinkInventory';
import { buildRecommendations, contentHash } from '../seo-intel/linkRecommendations';
import { anchorIssues, classifyOrphans, summarizeGraph, type GraphTotals, type OrphanReport } from '../seo-intel/linkDiagnostics';
import { buildContentGaps, buildQualityIssues, buildTopicClusters, type ClusterKind, type ContentGap, type QualityIssue, type TopicCluster } from '../seo-intel/contentIntelligence';
import { measureEditorialText } from '../seo-intel/editorialText';
import { articleUrl } from '../../config/routes';
import { log } from '../logger';

/**
 * SEO-INT-08 — Internal Linking & Content Intelligence service.
 *
 * Analysis reuses the EXISTING audit infrastructure: the same advisory lock and
 * the same `SeoAuditRun` table (Option B). A link run is told apart from an
 * ordinary rule audit by its `scope` prefix, `LINK_ANALYSIS_SCOPE`, and carries
 * its own coverage/freshness metrics in `summary` — the two never share a
 * counter, and no parallel SEO system is introduced.
 *
 * Confirmed defects continue to flow into `SeoFinding` through the existing
 * rule codes; `SeoInternalLink` stores the graph (healthy edges included) and
 * `SeoLinkRecommendation` stores the editor decision lifecycle.
 */

/** Scope prefix that marks a link analysis run inside the shared run table. */
export const LINK_ANALYSIS_SCOPE = 'link-graph';
/** Bounded write batch, so a growing site never builds one enormous statement. */
const WRITE_BATCH = 200;
/** Upper bound on rows pulled into memory for whole-graph computations. */
const GRAPH_READ_CAP = 20_000;
const PAGE_SIZES = [25, 50, 100] as const;

const need = (actor: Actor, permission: Parameters<typeof roleHasPermission>[1]) => {
  if (!roleHasPermission(actor.roles, permission)) throw new ServiceError('forbidden', `Not permitted (${permission}).`);
};

export type LinkAnalysisScope = { kind: 'full' } | { kind: 'article'; articleId: string };

const scopeKeyOf = (scope: LinkAnalysisScope) =>
  scope.kind === 'full' ? LINK_ANALYSIS_SCOPE : `${LINK_ANALYSIS_SCOPE}:article:${scope.articleId}`;

export interface LinkAnalysisResult {
  auditRunId: string;
  totals: GraphTotals;
  linksUpserted: number;
  linksRemoved: number;
  recommendationsProposed: number;
  recommendationsRefreshed: number;
  recommendationsStale: number;
  decisionsPreserved: number;
  coverage: { analyzedSources: number; scope: string };
}

type Inv = Awaited<ReturnType<typeof buildInventory>>;

/** Columns needed to rebuild a `ResolvedEdge` from storage. */
const EDGE_SELECT = {
  sourceType: true, sourceId: true, sourcePath: true, declaredHref: true, targetPath: true,
  resolvedPath: true, targetType: true, targetId: true, placement: true, anchorText: true,
  health: true, blockIndex: true, itemIndex: true, occurrenceIndex: true, edgeFingerprint: true,
  contextExcerpt: true, redirectTo: true, targetPublication: true, targetIndexing: true,
} as const;

type StoredEdgeRow = {
  sourceType: string; sourceId: string; sourcePath: string; declaredHref: string; targetPath: string;
  resolvedPath: string | null; targetType: string | null; targetId: string | null;
  placement: SeoLinkPlacement; anchorText: string; health: SeoLinkHealth;
  blockIndex: number | null; itemIndex: number | null; occurrenceIndex: number;
  edgeFingerprint: string; contextExcerpt: string | null; redirectTo: string | null;
  targetPublication: string | null; targetIndexing: string | null;
};

/** Storage row -> in-memory edge. `redirectProblem` is a run-time-only detail. */
function toResolvedEdge(row: StoredEdgeRow): ResolvedEdge {
  return {
    sourceType: row.sourceType as ResolvedEdge['sourceType'], sourceId: row.sourceId, sourcePath: row.sourcePath,
    declaredHref: row.declaredHref, placement: row.placement as LinkPlacement, anchorText: row.anchorText,
    contextExcerpt: row.contextExcerpt, blockIndex: row.blockIndex, itemIndex: row.itemIndex,
    occurrenceIndex: row.occurrenceIndex, edgeFingerprint: row.edgeFingerprint, targetPath: row.targetPath,
    resolvedPath: row.resolvedPath, targetType: row.targetType, targetId: row.targetId,
    health: row.health as ResolvedEdge['health'], redirectTo: row.redirectTo,
    targetPublication: row.targetPublication, targetIndexing: row.targetIndexing, redirectProblem: null,
  };
}

/* ─────────────────────────── extra link sources ─────────────────────────── */

/**
 * The published sources `buildInventory` does not model: navigation, landing
 * introductions and FAQ answers, enabled global blocks, and the category /
 * subcategory listings that make an article structurally discoverable.
 *
 * A bounded, batched set of queries — no per-article round trip.
 */
async function loadGraphExtras(db: PrismaClient, inv: Inv): Promise<GraphExtras> {
  const [navigation, entitySeo, entityFaq, globalBlocks, categories, subcategories] = await Promise.all([
    db.navigationItem.findMany({ select: { id: true, location: true, label: true, url: true, isExternal: true, visible: true } }),
    db.entitySeo.findMany({ where: { intro: { not: null } }, select: { entityType: true, entityId: true, intro: true } }),
    db.entityFaq.findMany({ where: { enabled: true }, select: { entityType: true, entityId: true, question: true, answer: true } }),
    db.globalBlock.findMany({ where: { enabled: true }, select: { id: true, internalName: true, publishedBody: true, ctaUrl: true, ctaLabel: true } }),
    db.category.findMany({ select: { id: true, slug: true, name: true } }),
    db.subcategory.findMany({ select: { id: true, slug: true, name: true } }),
  ]);

  const landingPathFor = (entityType: string, entityId: string): string | null => {
    if (entityType === 'CATEGORY') {
      const row = categories.find((c) => c.id === entityId);
      return row ? `/categories/${row.slug}/` : null;
    }
    if (entityType === 'SUBCATEGORY') {
      const row = subcategories.find((s) => s.id === entityId);
      return row ? `/${row.slug}/` : null;
    }
    if (entityType === 'DISCIPLINE') {
      const row = inv.disciplines.find((d) => d.id === entityId);
      return row ? `/disciplines/${row.slug}/` : null;
    }
    if (entityType === 'RODEO_HUB') {
      const row = inv.hubs.find((h) => h.id === entityId);
      return row ? `/rodeo-hubs/${row.slug}/` : null;
    }
    if (entityType === 'RODEO_EVENT') {
      const row = inv.events.find((e) => e.id === entityId);
      return row ? `/rodeo-events/${row.slug}/` : null;
    }
    if (entityType === 'HOMEPAGE') return '/';
    return null;
  };

  const byEntity = new Map<string, GraphExtras['landings'][number]>();
  const addText = (entityType: string, entityId: string, field: string, text: string, title: string) => {
    if (!text.trim()) return;
    const path = landingPathFor(entityType, entityId);
    // An unresolvable landing family is SKIPPED rather than guessed; the run
    // records this as a coverage limitation.
    if (!path) return;
    const key = `${entityType}:${entityId}`;
    const row = byEntity.get(key) ?? { entityType, entityId, path, title, texts: [] };
    row.texts.push({ field, text });
    byEntity.set(key, row);
  };
  for (const row of entitySeo) addText(row.entityType, row.entityId, 'Editorial introduction', row.intro ?? '', `${row.entityType} introduction`);
  for (const row of entityFaq) addText(row.entityType, row.entityId, `FAQ: ${row.question}`, row.answer, `${row.entityType} FAQ`);

  // Structural listings: every published article is listed on its section page,
  // and on its managed subcategory page when it has one. These prove
  // reachability; they are never treated as contextual editorial links.
  const listings: GraphExtras['listings'] = [];
  for (const article of inv.articles) {
    if (article.status !== 'PUBLISHED' || article.hiddenFixture) continue;
    const target = article.publicPath ?? `/articles/${article.slug}/`;
    const category = article.categoryId ? categories.find((c) => c.id === article.categoryId) : undefined;
    if (category) {
      listings.push({
        fromPath: `/categories/${category.slug}/`, fromType: 'CATEGORY', fromId: category.id,
        fromTitle: category.name, toPath: target, anchor: article.title,
      });
    }
    const subcategoryId = article.subcategoryId;
    const subcategory = subcategoryId ? subcategories.find((s) => s.id === subcategoryId) : undefined;
    if (subcategory) {
      listings.push({
        fromPath: `/${subcategory.slug}/`, fromType: 'SUBCATEGORY', fromId: subcategory.id,
        fromTitle: subcategory.name, toPath: target, anchor: article.title,
      });
    }
  }

  return {
    navigation,
    landings: [...byEntity.values()],
    globalBlocks: globalBlocks.map((block) => ({
      id: block.id,
      internalName: block.internalName,
      links: Array.isArray(block.publishedBody) ? collectArticleLinks(block.publishedBody as unknown[]) : [],
      legacyCtaUrl: block.ctaUrl?.trim() || null,
      legacyCtaLabel: block.ctaLabel?.trim() || null,
    })),
    listings,
  };
}

/**
 * Pillar resolver for topic clusters.
 *
 * Only returns a path the EXISTING route index says actually renders, so a
 * cluster never claims a pillar page that does not exist.
 */
function clusterPillarResolver(inv: Inv) {
  const renders = (path: string) => {
    const info = inv.routes?.get(path);
    return Boolean(info && ['indexable', 'noindex', 'canonical-away'].includes(info.status));
  };
  return (kind: ClusterKind, id: string): string | null => {
    let candidate: string | null = null;
    if (kind === 'category') {
      const slug = inv.categories?.find((c) => c.id === id)?.slug;
      candidate = slug ? `/categories/${slug}/` : null;
    } else if (kind === 'discipline') {
      candidate = `/disciplines/${id}/`;
    } else if (kind === 'hub') {
      const slug = inv.hubs.find((h) => h.id === id)?.slug;
      candidate = slug ? `/rodeo-hubs/${slug}/` : null;
    } else if (kind === 'event') {
      const slug = inv.events.find((e) => e.id === id)?.slug;
      candidate = slug ? `/rodeo-events/${slug}/` : null;
    } else if (kind === 'edition') {
      const edition = inv.editions.find((e) => e.id === id);
      const event = edition ? inv.events.find((ev) => ev.id === edition.eventId) : undefined;
      candidate = edition && event ? `/rodeo-events/${event.slug}/${edition.slug}/` : null;
    }
    return candidate && renders(candidate) ? candidate : null;
  };
}

/* ───────────────────────────── analysis run ───────────────────────────── */

/**
 * Runs the link graph analysis.
 *
 * Safety properties (§02/§15):
 *  - one advisory lock per scope, reusing the existing coordination, so two
 *    concurrent runs cannot interleave writes;
 *  - reconciliation is SCOPED to the sources this run actually analyzed, so a
 *    partial or failed run never removes valid unseen links;
 *  - removal happens only after every upsert succeeded, while the lock is held;
 *  - recommendation decisions are never overwritten by a later run.
 */
export async function runLinkAnalysis(
  actor: Actor,
  scope: LinkAnalysisScope = { kind: 'full' },
  db: PrismaClient = prisma,
): Promise<LinkAnalysisResult> {
  need(actor, 'seo.audit.run');
  const scopeKey = scopeKeyOf(scope);
  const acquired = await acquireAuditLock(db, scopeKey);
  if (!acquired.ok) throw new ServiceError('validation', 'Another link analysis is already running for this scope.');
  const lock: AuditLockHandle = acquired.handle;

  const run = await db.seoAuditRun.create({
    data: { scope: scopeKey, engineVersion: SEO_ENGINE_VERSION, status: 'running', triggeredById: actor.id },
  });

  try {
    const inv = await buildInventory(db);
    const extras = await loadGraphExtras(db, inv);
    await lock.assertHeld();

    const allEdges = discoverEdges(inv, extras, SITE_URL);
    // A scoped analysis narrows BOTH what is written and what is reconciled.
    const edges = scope.kind === 'article'
      ? allEdges.filter((e) => e.sourceType === 'article' && e.sourceId === scope.articleId)
      : allEdges;

    const analyzedSources = new Set(edges.map((e) => `${e.sourceType}\u0000${e.sourceId}`));
    if (scope.kind === 'article') {
      analyzedSources.add(`article\u0000${scope.articleId}`);
    } else {
      // A published article with zero links WAS analyzed. Including it is what
      // lets its removed links reconcile, and keeps coverage honest.
      for (const a of inv.articles) {
        if (a.status === 'PUBLISHED' && !a.hiddenFixture) analyzedSources.add(`article\u0000${a.id}`);
      }
    }

    // ---- links: upsert by stable fingerprint, in bounded batches ----
    const now = new Date();
    let linksUpserted = 0;
    for (let i = 0; i < edges.length; i += WRITE_BATCH) {
      await lock.assertHeld();
      const batch = edges.slice(i, i + WRITE_BATCH);
      await db.$transaction(batch.map((edge) => db.seoInternalLink.upsert({
        where: { edgeFingerprint: edge.edgeFingerprint },
        create: {
          edgeFingerprint: edge.edgeFingerprint,
          sourceType: edge.sourceType, sourceId: edge.sourceId, sourcePath: edge.sourcePath,
          declaredHref: edge.declaredHref.slice(0, 2000), targetPath: edge.targetPath.slice(0, 2000),
          resolvedPath: edge.resolvedPath, targetType: edge.targetType, targetId: edge.targetId,
          placement: edge.placement as SeoLinkPlacement, anchorText: edge.anchorText.slice(0, 500),
          contextExcerpt: edge.contextExcerpt, blockIndex: edge.blockIndex, itemIndex: edge.itemIndex,
          occurrenceIndex: edge.occurrenceIndex, health: edge.health as SeoLinkHealth,
          redirectTo: edge.redirectTo, targetPublication: edge.targetPublication, targetIndexing: edge.targetIndexing,
          analysisRunId: run.id, firstSeenAt: now, lastSeenAt: now,
        },
        update: {
          sourcePath: edge.sourcePath, resolvedPath: edge.resolvedPath,
          targetType: edge.targetType, targetId: edge.targetId,
          contextExcerpt: edge.contextExcerpt, health: edge.health as SeoLinkHealth,
          redirectTo: edge.redirectTo, targetPublication: edge.targetPublication,
          targetIndexing: edge.targetIndexing, analysisRunId: run.id, lastSeenAt: now,
        },
      })));
      linksUpserted += batch.length;
    }

    // ---- recommendations: refresh evidence, PRESERVE decisions ----
    const scoringEdges = scope.kind === 'full' ? edges : await loadEdgesForScoring(db, edges);
    const produced = buildRecommendations({ inv, edges: scoringEdges });
    const recommendations = scope.kind === 'article'
      ? produced.filter((r) => r.sourceId === scope.articleId)
      : produced;

    let proposed = 0;
    let refreshed = 0;
    let decisionsPreserved = 0;
    for (const rec of recommendations) {
      await lock.assertHeld();
      const key = {
        sourceType_sourceId_targetType_targetId: {
          sourceType: rec.sourceType, sourceId: rec.sourceId,
          targetType: rec.targetType, targetId: rec.targetId,
        },
      };
      const existing = await db.seoLinkRecommendation.findUnique({ where: key, select: { id: true, status: true } });
      if (!existing) {
        await db.seoLinkRecommendation.create({ data: {
          sourceType: rec.sourceType, sourceId: rec.sourceId, sourcePath: rec.sourcePath,
          targetType: rec.targetType, targetId: rec.targetId, targetPath: rec.targetPath,
          suggestedAnchor: rec.suggestedAnchor, reason: rec.reason,
          signals: rec.signals as unknown as Prisma.InputJsonValue, score: rec.score,
          blockIndex: rec.blockIndex, sourceContentHash: rec.sourceContentHash,
          analysisRunId: run.id, firstSeenAt: now, lastSeenAt: now,
        } });
        proposed += 1;
        continue;
      }
      // A decided recommendation keeps its decision; only the evidence refreshes.
      const decided = existing.status === 'ACCEPTED' || existing.status === 'REJECTED' || existing.status === 'INSERTED';
      if (decided) decisionsPreserved += 1;
      await db.seoLinkRecommendation.update({ where: { id: existing.id }, data: {
        sourcePath: rec.sourcePath, targetPath: rec.targetPath, suggestedAnchor: rec.suggestedAnchor,
        reason: rec.reason, signals: rec.signals as unknown as Prisma.InputJsonValue, score: rec.score,
        blockIndex: rec.blockIndex, analysisRunId: run.id, lastSeenAt: now,
        // The hash refreshes ONLY for undecided rows: an accepted row must keep
        // the hash the editor acted on, so staleness stays detectable.
        ...(decided ? {} : { sourceContentHash: rec.sourceContentHash }),
        // A previously stale suggestion that is produced again is live again.
        ...(existing.status === 'STALE' ? { status: 'PROPOSED' as const } : {}),
      } });
      refreshed += 1;
    }

    await lock.assertHeld(); // checkpoint: nothing is removed before this point
    // ---- scoped reconciliation: only links of sources this run analyzed ----
    const sourceFilters = [...analyzedSources].map((key) => {
      const [sourceType, sourceId] = key.split('\u0000');
      return { sourceType, sourceId };
    });
    let linksRemoved = 0;
    for (let i = 0; i < sourceFilters.length; i += WRITE_BATCH) {
      const removed = await db.seoInternalLink.deleteMany({
        where: { OR: sourceFilters.slice(i, i + WRITE_BATCH), lastSeenAt: { lt: now } },
      });
      linksRemoved += removed.count;
    }

    // An ACCEPTED suggestion whose source body changed becomes STALE, so no
    // editor acts on content that no longer looks like what was analyzed.
    const freshHashes = new Map(inv.articles.map((a) => [a.id, contentHash(a)]));
    const acceptedRows = await db.seoLinkRecommendation.findMany({
      where: { status: 'ACCEPTED', sourceType: 'article' },
      select: { id: true, sourceId: true, sourceContentHash: true },
    });
    let stale = 0;
    for (const row of acceptedRows) {
      const fresh = freshHashes.get(row.sourceId);
      if (fresh && fresh !== row.sourceContentHash) {
        await db.seoLinkRecommendation.update({ where: { id: row.id }, data: { status: 'STALE' } });
        stale += 1;
      }
    }

    const orphans = classifyOrphans(inv, edges);
    const totals = summarizeGraph(inv, edges, orphans, recommendations.length);
    const summary = {
      kind: 'link-analysis',
      coverage: { analyzedSources: analyzedSources.size, scope: scopeKey },
      totals,
      linksUpserted,
      linksRemoved,
      recommendations: { proposed, refreshed, stale, decisionsPreserved },
      limitations: [
        'Link health is resolved from database routes; no HTTP request is made and no external destination is verified.',
        'Breadcrumb trails are rendered label-only by the current layout, so they contribute no link edges.',
        'Landing families without a resolvable public path are skipped rather than guessed.',
      ],
    };

    await lock.assertHeld();
    const done = await db.seoAuditRun.updateMany({
      where: { id: run.id, status: 'running' },
      data: {
        status: 'completed', completedAt: new Date(),
        totalFindings: totals.broken + totals.unpublished + orphans.trueOrphans.length,
        summary: summary as unknown as Prisma.InputJsonValue,
      },
    });
    if (done.count !== 1) throw new AuditLockError('lock-lost', 'The link analysis run is no longer owned by this execution.');

    await audit(actor.id, 'seo.link.analysis', 'seo_audit', run.id, `${scopeKey}: ${edges.length} links, ${recommendations.length} recommendations`);
    return {
      auditRunId: run.id, totals, linksUpserted, linksRemoved,
      recommendationsProposed: proposed, recommendationsRefreshed: refreshed,
      recommendationsStale: stale, decisionsPreserved,
      coverage: { analyzedSources: analyzedSources.size, scope: scopeKey },
    };
  } catch (error) {
    // A failed run marks itself failed and removes NOTHING.
    await db.seoAuditRun.updateMany({
      where: { id: run.id, status: 'running' },
      data: { status: 'failed', completedAt: new Date() },
    });
    log.warn('seo.link.analysis.failed', { scope: scopeKey, reason: error instanceof Error ? error.message : 'unknown' });
    throw error;
  } finally {
    await lock.release();
  }
}

/**
 * A single-article run still needs the WHOLE contextual graph to know what is
 * already linked. It is read from storage rather than recomputed.
 */
async function loadEdgesForScoring(db: PrismaClient, scopedEdges: ResolvedEdge[]): Promise<ResolvedEdge[]> {
  const stored = await db.seoInternalLink.findMany({
    where: { placement: 'EDITORIAL' }, select: EDGE_SELECT, take: GRAPH_READ_CAP,
  });
  const seen = new Set(scopedEdges.map((e) => e.edgeFingerprint));
  return [...scopedEdges, ...stored.map(toResolvedEdge).filter((e) => !seen.has(e.edgeFingerprint))];
}

/* ─────────────────────────── workspace reads ─────────────────────────── */

export interface LinkInventoryFilters {
  placement?: string;
  health?: string;
  sourceType?: string;
  q?: string;
  page?: number;
  size?: number;
}

const PLACEMENTS = new Set<LinkPlacement>(['EDITORIAL', 'NAVIGATION', 'BREADCRUMB', 'RELATED', 'LISTING', 'GLOBAL_BLOCK']);
const HEALTHS = new Set(['OK', 'BROKEN', 'REDIRECTED', 'UNPUBLISHED', 'PROTECTED', 'CANONICAL_CONFLICT', 'UNRESOLVED']);
const SOURCE_TYPES = new Set(['article', 'landing', 'navigation', 'global_block']);

/** Server-side paginated inventory. The browser never receives the whole graph. */
export async function getLinkInventory(actor: Actor, filters: LinkInventoryFilters = {}) {
  need(actor, 'seo.audit.view');
  const size = (PAGE_SIZES as readonly number[]).includes(filters.size ?? 0) ? filters.size! : 25;
  const page = Number.isSafeInteger(filters.page) && (filters.page ?? 0) > 0 ? filters.page! : 1;
  const q = filters.q?.trim().slice(0, 200);
  const where: Prisma.SeoInternalLinkWhereInput = {
    ...(filters.placement && PLACEMENTS.has(filters.placement as LinkPlacement) ? { placement: filters.placement as SeoLinkPlacement } : {}),
    ...(filters.health && HEALTHS.has(filters.health) ? { health: filters.health as SeoLinkHealth } : {}),
    ...(filters.sourceType && SOURCE_TYPES.has(filters.sourceType) ? { sourceType: filters.sourceType } : {}),
    ...(q ? { OR: [
      { sourcePath: { contains: q, mode: 'insensitive' as const } },
      { targetPath: { contains: q, mode: 'insensitive' as const } },
      { anchorText: { contains: q, mode: 'insensitive' as const } },
    ] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.seoInternalLink.count({ where }),
    prisma.seoInternalLink.findMany({
      where, orderBy: [{ health: 'asc' }, { sourcePath: 'asc' }, { targetPath: 'asc' }],
      skip: (page - 1) * size, take: size,
    }),
  ]);
  const titles = await titlesForPaths(rows.flatMap((r) => [r.sourcePath, r.resolvedPath ?? r.targetPath]));
  return {
    total, page, pageSize: size,
    rows: rows.map((row) => ({
      id: row.id, sourceType: row.sourceType, sourceId: row.sourceId, sourcePath: row.sourcePath,
      sourceTitle: titles.get(row.sourcePath) ?? null,
      declaredHref: row.declaredHref, targetPath: row.targetPath, resolvedPath: row.resolvedPath,
      targetTitle: titles.get(row.resolvedPath ?? row.targetPath) ?? null,
      targetType: row.targetType, targetId: row.targetId,
      placement: row.placement as LinkPlacement, anchorText: row.anchorText, contextExcerpt: row.contextExcerpt,
      blockIndex: row.blockIndex, itemIndex: row.itemIndex,
      health: row.health as string, redirectTo: row.redirectTo,
      targetPublication: row.targetPublication, targetIndexing: row.targetIndexing,
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
  };
}

/** Article titles for the paths on ONE page of results (a single batched query). */
async function titlesForPaths(paths: (string | null)[]): Promise<Map<string, string>> {
  const slugs = [...new Set(paths.map((p) => /\/([^/]+)\/$/.exec(p ?? '')?.[1]).filter((s): s is string => Boolean(s)))];
  if (!slugs.length) return new Map();
  const articles = await prisma.article.findMany({
    where: { slug: { in: slugs.slice(0, 400) } },
    select: { slug: true, title: true, subcategoryTaxon: { select: { slug: true } } },
  });
  const map = new Map<string, string>();
  for (const a of articles) map.set(articleUrl({ slug: a.slug, subcategoryRef: a.subcategoryTaxon }), a.title);
  return map;
}

/** Inbound and outbound link inspection for one URL (§05). */
export async function inspectUrlLinks(actor: Actor, rawPath: string) {
  need(actor, 'seo.audit.view');
  const path = rawPath.trim().slice(0, 500);
  if (!path.startsWith('/')) throw new ServiceError('validation', 'Provide a site path beginning with "/".');
  const [outbound, inbound] = await Promise.all([
    prisma.seoInternalLink.findMany({ where: { sourcePath: path }, orderBy: [{ placement: 'asc' }, { targetPath: 'asc' }], take: 200 }),
    prisma.seoInternalLink.findMany({
      where: { OR: [{ resolvedPath: path }, { targetPath: path }] },
      orderBy: [{ placement: 'asc' }, { sourcePath: 'asc' }], take: 200,
    }),
  ]);
  const shape = (row: typeof outbound[number]) => ({
    id: row.id, sourcePath: row.sourcePath, targetPath: row.targetPath, resolvedPath: row.resolvedPath,
    placement: row.placement as LinkPlacement, anchorText: row.anchorText, health: row.health as string,
    contextExcerpt: row.contextExcerpt, sourceType: row.sourceType, sourceId: row.sourceId,
  });
  return { path, outbound: outbound.map(shape), inbound: inbound.map(shape) };
}

export interface RecommendationFilters { status?: string; q?: string; page?: number; size?: number }

const REC_STATUSES = new Set(['PROPOSED', 'ACCEPTED', 'REJECTED', 'INSERTED', 'STALE']);

export async function listLinkRecommendations(actor: Actor, filters: RecommendationFilters = {}) {
  need(actor, 'seo.audit.view');
  const size = (PAGE_SIZES as readonly number[]).includes(filters.size ?? 0) ? filters.size! : 25;
  const page = Number.isSafeInteger(filters.page) && (filters.page ?? 0) > 0 ? filters.page! : 1;
  const q = filters.q?.trim().slice(0, 200);
  const where: Prisma.SeoLinkRecommendationWhereInput = {
    ...(filters.status && REC_STATUSES.has(filters.status) ? { status: filters.status as Prisma.SeoLinkRecommendationWhereInput['status'] } : {}),
    ...(q ? { OR: [
      { sourcePath: { contains: q, mode: 'insensitive' as const } },
      { targetPath: { contains: q, mode: 'insensitive' as const } },
      { suggestedAnchor: { contains: q, mode: 'insensitive' as const } },
    ] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.seoLinkRecommendation.count({ where }),
    prisma.seoLinkRecommendation.findMany({ where, orderBy: [{ score: 'desc' }, { sourcePath: 'asc' }], skip: (page - 1) * size, take: size }),
  ]);
  return {
    total, page, pageSize: size,
    rows: rows.map((row) => ({
      id: row.id, sourceType: row.sourceType, sourceId: row.sourceId, sourcePath: row.sourcePath,
      targetType: row.targetType, targetId: row.targetId, targetPath: row.targetPath,
      suggestedAnchor: row.suggestedAnchor, reason: row.reason,
      signals: (Array.isArray(row.signals) ? row.signals : []) as unknown as { key: string; label: string; points: number }[],
      score: row.score, blockIndex: row.blockIndex, status: row.status as string,
      decidedAt: row.decidedAt?.toISOString() ?? null, decisionNote: row.decisionNote,
      verifiedAt: row.verifiedAt?.toISOString() ?? null, lastSeenAt: row.lastSeenAt.toISOString(),
    })),
  };
}

/* ───────────────────────── recommendation lifecycle ───────────────────────── */

export type RecommendationDecision = 'ACCEPTED' | 'REJECTED';

/**
 * Records an editor's decision.
 *
 * Accepting does NOT claim the link exists: the row stays ACCEPTED until
 * `verifyRecommendationLink` finds a real link in SAVED content. A source body
 * that changed since the suggestion was produced is refused as stale rather
 * than acted on.
 */
export async function decideRecommendation(actor: Actor, id: string, decision: RecommendationDecision, note?: string) {
  need(actor, 'seo.finding.manage');
  const row = await prisma.seoLinkRecommendation.findUnique({ where: { id } });
  if (!row) throw new ServiceError('not_found', 'Recommendation not found.');
  if (row.status === 'INSERTED') throw new ServiceError('validation', 'This recommendation is already verified as inserted.');

  if (decision === 'ACCEPTED' && row.sourceType === 'article') {
    const fresh = await currentSourceHash(row.sourceId);
    if (!fresh) throw new ServiceError('validation', 'The source article no longer exists; re-run the analysis.');
    if (fresh !== row.sourceContentHash) {
      await prisma.seoLinkRecommendation.update({ where: { id }, data: { status: 'STALE' } });
      throw new ServiceError('validation', 'The source article changed since this suggestion was produced. Re-run the analysis before acting on it.');
    }
  }
  const updated = await prisma.seoLinkRecommendation.update({ where: { id }, data: {
    status: decision, decidedById: actor.id, decidedAt: new Date(),
    decisionNote: note?.trim().slice(0, 500) || null,
  } });
  await audit(actor.id, 'seo.link.recommendation.decide', 'seo_link_recommendation', id, `${decision}: ${row.sourcePath} -> ${row.targetPath}`);
  return { status: updated.status as string };
}

/**
 * Verification after the editor saved the article.
 *
 * Re-reads the STORED body and marks INSERTED only when a renderable link to
 * the target is really present. This is what keeps "accepted" from ever being
 * mistaken for "inserted".
 */
export async function verifyRecommendationLink(actor: Actor, id: string) {
  need(actor, 'seo.audit.run');
  const row = await prisma.seoLinkRecommendation.findUnique({ where: { id } });
  if (!row) throw new ServiceError('not_found', 'Recommendation not found.');
  if (row.sourceType !== 'article') throw new ServiceError('validation', 'Only article sources can be verified automatically.');

  const article = await prisma.article.findUnique({
    where: { id: row.sourceId },
    select: { id: true, blocks: { select: { data: true }, orderBy: { sortOrder: 'asc' } } },
  });
  if (!article) throw new ServiceError('not_found', 'The source article no longer exists.');

  const wanted = row.targetPath.replace(/\/+$/, '');
  const match = collectArticleLinks(article.blocks.map((b) => b.data))
    .find((link) => link.renderable && link.href.replace(/[?#].*$/, '').replace(/\/+$/, '').endsWith(wanted));

  if (!match) {
    await audit(actor.id, 'seo.link.recommendation.verify', 'seo_link_recommendation', id, 'not present in saved content');
    return { inserted: false, message: 'No link to the suggested target is present in the saved article body yet.' };
  }
  await prisma.seoLinkRecommendation.update({ where: { id }, data: {
    status: 'INSERTED', verifiedAt: new Date(),
    decidedById: row.decidedById ?? actor.id, decidedAt: row.decidedAt ?? new Date(),
  } });
  await audit(actor.id, 'seo.link.recommendation.verify', 'seo_link_recommendation', id, `verified anchor "${match.anchor}"`);
  return { inserted: true, message: `Verified: the saved body links to ${row.targetPath} with anchor "${match.anchor}".` };
}

/** Hash of the CURRENT stored body, for the staleness guard. */
async function currentSourceHash(articleId: string): Promise<string | null> {
  const article = await prisma.article.findUnique({
    where: { id: articleId },
    select: { id: true, title: true, blocks: { select: { blockType: true, data: true }, orderBy: { sortOrder: 'asc' } } },
  });
  if (!article) return null;
  const editorial = measureEditorialText(article.blocks);
  return contentHash({
    id: article.id, title: article.title, bodyWords: editorial.words, headings: editorial.headings,
    bodyLinks: collectArticleLinks(article.blocks.map((b) => b.data)),
  } as Parameters<typeof contentHash>[0]);
}

/* ─────────────────────── clusters, gaps, quality ─────────────────────── */

export interface ContentIntelligence {
  clusters: TopicCluster[];
  gaps: ContentGap[];
  quality: QualityIssue[];
}

/**
 * Computed on demand for the Clusters / Gaps / Quality tabs, from the already
 * stored graph plus the existing audit inventory.
 *
 * Never triggered by a public page request, and never by opening Overview.
 */
export async function getContentIntelligence(actor: Actor, db: PrismaClient = prisma): Promise<ContentIntelligence> {
  need(actor, 'seo.audit.view');
  const inv = await buildInventory(db);
  const stored = await db.seoInternalLink.findMany({ select: EDGE_SELECT, take: GRAPH_READ_CAP });
  const edges = stored.map(toResolvedEdge);
  const clusters = buildTopicClusters({ inv, edges, landingPath: clusterPillarResolver(inv) });
  return {
    clusters,
    gaps: buildContentGaps({ inv, clusters }),
    quality: buildQualityIssues({ inv, edges, minBodyWords: DEFAULT_THRESHOLDS.minBodyWords }),
  };
}

/** Overview metrics: computed values read from the stored graph, never placeholders. */
export async function getLinkOverview(actor: Actor, db: PrismaClient = prisma) {
  need(actor, 'seo.audit.view');
  const [byHealth, byPlacement, total, lastRun, recByStatus] = await Promise.all([
    db.seoInternalLink.groupBy({ by: ['health'], _count: { _all: true } }),
    db.seoInternalLink.groupBy({ by: ['placement'], _count: { _all: true } }),
    db.seoInternalLink.count(),
    db.seoAuditRun.findFirst({ where: { scope: { startsWith: LINK_ANALYSIS_SCOPE } }, orderBy: { startedAt: 'desc' } }),
    db.seoLinkRecommendation.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);
  const summary = (lastRun?.summary ?? null) as null | {
    coverage?: { analyzedSources?: number; scope?: string };
    totals?: Partial<GraphTotals>;
    limitations?: string[];
  };
  return {
    discoveredLinks: total,
    health: Object.fromEntries(byHealth.map((row) => [row.health as string, row._count._all])) as Record<string, number>,
    placements: Object.fromEntries(byPlacement.map((row) => [row.placement as string, row._count._all])) as Record<string, number>,
    recommendations: Object.fromEntries(recByStatus.map((row) => [row.status as string, row._count._all])) as Record<string, number>,
    /** Freshness and coverage come from the run that produced this graph. */
    lastAnalysis: lastRun ? {
      id: lastRun.id, scope: lastRun.scope, status: lastRun.status,
      startedAt: lastRun.startedAt.toISOString(), completedAt: lastRun.completedAt?.toISOString() ?? null,
      engineVersion: lastRun.engineVersion,
      analyzedResources: summary?.coverage?.analyzedSources ?? null,
      orphanResources: summary?.totals?.orphanResources ?? null,
      weakContextual: summary?.totals?.weakContextual ?? null,
      opportunities: summary?.totals?.opportunities ?? null,
      limitations: summary?.limitations ?? [],
    } : null,
  };
}

/** Orphan and anchor diagnostics for the Overview and the Issue Center hand-off. */
export async function getLinkDiagnostics(
  actor: Actor,
  db: PrismaClient = prisma,
): Promise<{ orphans: OrphanReport; anchors: { kind: string; detail: string; sourcePath: string; targetPath: string }[] }> {
  need(actor, 'seo.audit.view');
  const inv = await buildInventory(db);
  const stored = await db.seoInternalLink.findMany({ select: EDGE_SELECT, take: GRAPH_READ_CAP });
  const edges = stored.map(toResolvedEdge);
  return {
    orphans: classifyOrphans(inv, edges),
    anchors: anchorIssues(edges).map((issue) => ({
      kind: issue.kind, detail: issue.detail,
      sourcePath: issue.edge.sourcePath, targetPath: issue.edge.targetPath,
    })),
  };
}
