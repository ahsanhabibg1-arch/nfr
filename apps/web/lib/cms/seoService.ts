import 'server-only';
import { createHash } from 'node:crypto';
import { PRIMARY_SECTIONS, ROUTES } from '../../config/routes';
import { SITE_URL } from '../seo';
import { loadSitemapCandidates, evaluateSitemap } from '../seo/sitemapEntries';
import { buildRouteIndex, RENDERS_PUBLICLY, type RouteInfo } from '../seo/routeIndex';
import { indexingRows, summarizeIndexing, type InventoryFilters, type SeoFamily } from '../seo-intel/indexingOverview';
import { canEditEntitySeo } from './landingEntities';
import type { LandingEntityType } from '@prisma/client';
import { z } from 'zod';
import type { Prisma, SeoSeverity, SeoFindingStatus } from '@prisma/client';
import { prisma } from '../db';
import { log } from '../logger';
import { Actor, audit } from './guard';
import { roleHasPermission } from '../auth/rbac';
import { ServiceError, setPublishedArticleSeoPolicy } from './articleService';
import { applyLiveEntitySeoPolicy } from './entitySeoService';
import { FOLLOWING_PREFERENCES, INDEXING_PREFERENCES, resolveSeoPolicy } from '../seo/policy';
import { robotsToString } from '../seo/robots';
import { productionCanonicalUrl } from '../seo/canonical';
import { runAudit } from '../seo-intel/orchestrator';
import { accountIndexing, partitionError } from '../search-engines/indexingAccounting';
import { SEARCH_PROVIDER_CAPABILITIES } from '../search-engines/capabilities';
import { AuditScope } from '../seo-intel/types';
import { RULES, RULE_BY_CODE, DEFAULT_THRESHOLDS } from '../seo-intel/rules';
import {
  ACTION_LABELS, RULE_EDITOR_ANCHOR, issueState, mergeFindingDetail, playbookFor,
  readHistory, resourceKey, SEVERITY_RANK, type ActionKind, type HistoryEntry, type IssueGroup,
  type IssueState, type SeverityBucket, type CategoryBucket,
} from '../seo-intel/issueCenter';
import {
  INDEXING_POLICY_CONFIG_KEY,
  MIN_PUBLISHED_ARTICLES_RANGE,
  normalizeIndexingPolicyConfig,
  type IndexingPolicyConfig,
} from '../seo/indexingPolicyConfig';

/**
 * SEO Intelligence service (Batch 06). Default-deny RBAC (seo.*) + audit. Audits
 * run bounded + synchronously (no worker). Findings are advisory — they never
 * block publishing (§19). Authors see findings for their OWN articles only.
 */
const need = (a: Actor, p: Parameters<typeof roleHasPermission>[1]) => { if (!roleHasPermission(a.roles, p)) throw new ServiceError('forbidden', `Not permitted (${p}).`); };
const canViewAll = (a: Actor) => roleHasPermission(a.roles, 'seo.finding.manage') || roleHasPermission(a.roles, 'seo.audit.run');

/** Author scope: restrict to findings on the actor's own articles. */
function viewScope(a: Actor): Prisma.SeoFindingWhereInput {
  if (canViewAll(a)) return {};
  return { article: { createdById: a.id } };
}

// ---------------- Audit ----------------
export async function runSeoAudit(actor: Actor, scope: AuditScope): Promise<Awaited<ReturnType<typeof runAudit>>> {
  need(actor, 'seo.audit.run');
  return runAudit(prisma, scope, actor.id);
}

// ---------------- Dashboard ----------------
const ACTIVE_STATUSES = ['OPEN', 'IN_PROGRESS', 'REOPENED'] as const;

export async function getSeoDashboard(actor: Actor) {
  need(actor, 'seo.audit.view');
  const scope = viewScope(actor);
  const [activeIssues, recentRuns, policyInventory, connections] = await Promise.all([
    prisma.seoFinding.count({ where: { ...scope, status: { in: [...ACTIVE_STATUSES] } } }),
    prisma.seoAuditRun.findMany({
      orderBy: { startedAt: 'desc' }, take: 5,
      select: { id: true, scope: true, startedAt: true, completedAt: true, status: true, totalFindings: true },
    }),
    loadPolicyInventory(),
    prisma.analyticsProviderConnection.findMany({ where: { provider: { in: ['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'] } }, select: { provider: true, status: true, propertyRef: true, lastSuccessAt: true } }),
  ]);
  const selected = connections.filter((row) => row.propertyRef);
  const inspections = selected.length ? await prisma.searchUrlInspection.findMany({
    where: { OR: selected.map((row) => ({ provider: row.provider, propertyRef: row.propertyRef! })) },
    orderBy: { inspectedAt: 'desc' }, distinct: ['provider', 'propertyRef', 'inspectedUrl'],
    select: { provider: true, propertyRef: true, inspectedUrl: true, verdict: true, inspectedAt: true },
  }) : [];
  const staleDays = Math.max(1, Math.min(365, Number(process.env.SEARCH_EVIDENCE_STALE_DAYS) || 30));
  const freshAfter = Date.now() - staleDays * 86400000;
  /**
   * NFR-FINAL-01.02 / A1 — the dashboard carried a SECOND copy of the broken
   * accounting (`unknown = population - inspected.size` beside row-counted
   * verdicts), so fixing only the Search Engines workspace would have left the
   * same wrong trio on the SEO landing page. Both now call one module.
   */
  const inventoryPaths = new Set(indexingRows(policyInventory.routes, policyInventory.listed, SITE_URL, policyInventory.duplicates).map((row) => row.path));
  const toPath = (inspectedUrl: string): string | null => {
    try { return new URL(inspectedUrl, SITE_URL).pathname; } catch { return null; }
  };
  const searchProviders = (['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'] as const).map((provider) => {
    const connection = connections.find((row) => row.provider === provider); const propertyRef = connection?.propertyRef ?? null;
    const latest = inspections.filter((row) => row.provider === provider && row.propertyRef === propertyRef);
    const accounting = accountIndexing({
      inventoryPaths, evidence: latest, freshAfter,
      verdictSupported: SEARCH_PROVIDER_CAPABILITIES[provider].indexVerdict, toPath,
    });
    // NFR-FINAL-01.03 — logged, never thrown: see `partitionError`.
    const partitionFault = partitionError(accounting);
    if (partitionFault) log.error('SEO dashboard indexing accounting invariant failed', { provider, detail: partitionFault });
    return { provider, label: provider === 'GOOGLE_SEARCH_CONSOLE' ? 'Google' : 'Bing', connected: connection?.status === 'CONNECTED', propertyRef,
      indexing: accounting, stale: accounting.stale, coverage: accounting.inspectionCoverage,
      denominator: accounting.total, dataSource: propertyRef ? 'Stored URL inspection evidence' : 'No selected provider property',
      lastEvidenceAt: latest[0]?.inspectedAt.toISOString() ?? null, lastSuccessAt: connection?.lastSuccessAt?.toISOString() ?? null, staleAfterDays: staleDays };
  });
  return {
    activeIssues,
    recentRuns: recentRuns.map((run) => ({
      id: run.id, scope: run.scope, status: run.status, total: run.totalFindings,
      startedAt: run.startedAt.toISOString(), completedAt: run.completedAt?.toISOString() ?? null,
    })),
    scopedToOwn: !canViewAll(actor),
    searchProviders,
  };
}

export type SeoDashboard = Awaited<ReturnType<typeof getSeoDashboard>>;

const LANDING_EDITOR: Partial<Record<SeoFamily, LandingEntityType>> = {
  home: 'HOMEPAGE', category: 'CATEGORY', subcategory: 'SUBCATEGORY', section: 'SECTION', discipline: 'DISCIPLINE',
  'rodeo-hub': 'RODEO_HUB', 'rodeo-event': 'RODEO_EVENT', 'rodeo-edition': 'RODEO_EDITION',
  coverage: 'COVERAGE_PAGE', venue: 'VENUE', competitor: 'COMPETITOR',
};

function familyEditor(actor: Actor, family: SeoFamily): { href: string; label: string } | null {
  const type = LANDING_EDITOR[family];
  if (type && canEditEntitySeo(actor, type)) {
    const selection = family === 'home' ? '?type=HOMEPAGE&id=homepage' : `#landing-family-${type}`;
    return { href: ROUTES.ADMIN_LANDING_SEO + selection, label: 'Landing SEO' };
  }
  const has = (permission: Parameters<typeof roleHasPermission>[1]) => roleHasPermission(actor.roles, permission);
  if (family === 'article' && (has('article.edit.any') || has('article.edit.own'))) return { href: ROUTES.ADMIN_ARTICLES, label: 'Articles' };
  if (family === 'author' && has('author.manage')) return { href: ROUTES.ADMIN_EDITORIAL_ORG, label: 'Author Bylines' };
  if (family === 'legal' && has('system.config')) return { href: ROUTES.ADMIN_INFO_PAGES, label: 'Info Pages' };
  return null;
}

async function loadPolicyInventory() {
  const [candidates, redirects] = await Promise.all([
    loadSitemapCandidates({ includeTimestamps: false }),
    prisma.articleRedirect.findMany({ where: { status: 'ACTIVE' }, select: { sourcePath: true, targetPath: true } }),
  ]);
  const sitemap = evaluateSitemap(candidates, SITE_URL);
  const routes = buildRouteIndex({
    sitemap,
    articles: candidates.filter((c) => c.family === 'article' && c.subject.published).map(({ subject }) => ({
      slug: subject.path.split('/').at(-2)!, status: 'PUBLISHED', publicPath: subject.path,
    })),
    editions: candidates.filter((c) => c.family === 'rodeo-edition' && c.subject.published).map(({ subject }) => {
      const [, , eventSlug, editionSlug] = subject.path.split('/');
      return { eventSlug, editionSlug };
    }),
    venueSlugs: [], competitorSlugs: [], categorySlugs: Object.keys(PRIMARY_SECTIONS),
    redirects: new Map(redirects.map((row) => [row.sourcePath, row.targetPath])),
  });
  return {
    routes,
    listed: new Set(sitemap.included.map((c) => c.subject.path)),
    duplicates: new Set(sitemap.excluded.filter((x) => x.reason === 'duplicate-url').map((x) => x.candidate.subject.path)),
  };
}

export async function getSeoIndexingOverview(actor: Actor) {
  need(actor, 'seo.audit.view');
  const { routes, listed, duplicates } = await loadPolicyInventory();
  const { totals, families } = summarizeIndexing(routes, listed, SITE_URL, duplicates);
  return {
    totals,
    families: families.map((family) => ({ ...family, editor: familyEditor(actor, family.id) })),
    computedAt: new Date().toISOString(),
  };
}

/**
 * NFR-FINAL-01.02 / A4, A5 — one stored inspection row, presented honestly.
 *
 * Carries the fields the detail panel needs and two judgements the panel must
 * not make for itself: whether this evidence is still current under the shared
 * freshness window, and whether the provider that produced it can express an
 * indexing verdict at all. A row from a provider that cannot is NOT given a
 * verdict to display, however the verdict column happens to be filled.
 */
function providerEvidenceView(
  row: { verdict: string; coverageState: string | null; inspectedAt: Date; lastCrawlAt: Date | null; declaredCanonical: string | null; providerCanonical: string | null; robotsState: string | null; indexingState: string | null; pageFetchState: string | null; source: string } | undefined,
  freshAfter: number,
  verdictSupported: boolean,
) {
  if (!row) return null;
  const stale = row.inspectedAt.getTime() < freshAfter;
  return {
    ...row,
    inspectedAt: row.inspectedAt.toISOString(),
    lastCrawlAt: row.lastCrawlAt?.toISOString() ?? null,
    stale,
    verdictSupported,
    /**
     * What the panel should actually print for the verdict. A provider with no
     * verdict capability reports unavailability; stale evidence is labelled as
     * last-known rather than presented as the current state.
     */
    verdictLabel: !verdictSupported
      ? 'Not supported by this provider'
      : stale ? `${row.verdict} (stale — last known)` : row.verdict,
  };
}

export async function getSeoUrlInventory(actor: Actor, filters: InventoryFilters) {
  need(actor, 'seo.audit.view');
  const [{ routes, listed, duplicates }, providerConnections] = await Promise.all([
    loadPolicyInventory(),
    prisma.analyticsProviderConnection.findMany({ where: { provider: { in: ['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'] }, propertyRef: { not: null } }, select: { provider: true, propertyRef: true } }),
  ]);
  const externalEvidence = providerConnections.length ? await prisma.searchUrlInspection.findMany({
      where: { OR: providerConnections.map((row) => ({ provider: row.provider, propertyRef: row.propertyRef! })) },
      orderBy: { inspectedAt: 'desc' }, distinct: ['provider', 'propertyRef', 'inspectedUrl'],
      select: { provider: true, inspectedUrl: true, verdict: true, coverageState: true, inspectedAt: true, lastCrawlAt: true, declaredCanonical: true, providerCanonical: true, robotsState: true, indexingState: true, pageFetchState: true, source: true },
    }) : [];
  const evidenceByPath = new Map<string, Record<string, typeof externalEvidence[number]>>();
  for (const evidence of externalEvidence) {
    let path: string; try { path = new URL(evidence.inspectedUrl, SITE_URL).pathname; } catch { continue; }
    const current = evidenceByPath.get(path) ?? {}; current[evidence.provider] = evidence; evidenceByPath.set(path, current);
  }
  /** A4 — the SAME window as the summary, read from the same environment value. */
  const staleDays = Math.max(1, Math.min(365, Number(process.env.SEARCH_EVIDENCE_STALE_DAYS) || 30));
  const freshAfter = Date.now() - staleDays * 86400000;
  const query = filters.q?.toLowerCase();
  const rows = indexingRows(routes, listed, SITE_URL, duplicates).filter((row) =>
    (!filters.family || row.family === filters.family) &&
    (!filters.indexing || row.indexing === filters.indexing) &&
    (!filters.sitemap || row.sitemap === filters.sitemap) &&
    (!filters.canonical || row.canonical === filters.canonical) &&
    (!filters.google || (evidenceByPath.get(row.path)?.GOOGLE_SEARCH_CONSOLE?.verdict ?? 'UNKNOWN') === filters.google) &&
    (!filters.bing || (evidenceByPath.get(row.path)?.BING_WEBMASTER?.verdict ?? 'UNKNOWN') === filters.bing) &&
    (!query || row.path.toLowerCase().includes(query) || row.title?.toLowerCase().includes(query)));
  rows.sort((a, b) => a.path.localeCompare(b.path));
  const pageSize = filters.size ?? 25;
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(filters.page ?? 1, totalPages);
  return {
    rows: rows.slice((page - 1) * pageSize, page * pageSize).map((row) => {
      const route = routes.get(row.path)!;
      const subject = route.subject;
      const target = subject?.target;
      const policy = subject && resolveSeoPolicy(subject, SITE_URL);
      const publicHref = RENDERS_PUBLICLY.has(route.status) && /^\/(?!\/)[^\\]*$/.test(row.path) ? row.path : null;
      const editor = target?.type === 'ARTICLE' && roleHasPermission(actor.roles, 'article.edit.any')
        ? { href: ROUTES.ADMIN_ARTICLE_EDIT(target.id), label: 'Edit SEO' }
        : target && target.type !== 'ARTICLE' && canEditEntitySeo(actor, target.type)
          ? { href: `${ROUTES.ADMIN_LANDING_SEO}?${new URLSearchParams({ type: target.type, id: target.id })}`, label: 'Edit SEO' }
          : familyEditor(actor, row.family);
      return {
        ...row, publicHref, editor, editable: Boolean(editableSeoSubject(actor, route)) && !duplicates.has(row.path),
        /**
         * NFR-FINAL-01.02 / A4, A5 — the SAME freshness rule the summary uses.
         *
         * This query deliberately keeps HISTORICAL evidence (no `freshAfter`
         * filter, so nothing is deleted or hidden), but the summary counted
         * anything past the window as unknown while this panel presented it as
         * a plain verdict. The two then disagreed about the same URL. Each row
         * now carries `stale` and `verdictSupported`, so the view can say
         * "last known, now stale" instead of asserting a current verdict, and
         * can decline to present a verdict for a provider that has none.
         */
        providerEvidence: {
          google: providerEvidenceView(evidenceByPath.get(row.path)?.GOOGLE_SEARCH_CONSOLE, freshAfter, SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.indexVerdict),
          bing: providerEvidenceView(evidenceByPath.get(row.path)?.BING_WEBMASTER, freshAfter, SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.indexVerdict),
        },
        policy: policy && {
          indexing: policy.indexingPreference, following: policy.followingPreference,
          robots: robotsToString(policy.robots), source: policy.source, explanation: policy.explanation,
        },
        canonicalTarget: subject?.published ? subject.canonical ?? row.path : null,
        publication: route.status === 'redirect' ? 'Redirect' : route.status === 'unpublished' ? 'Unpublished'
          : subject?.protection === 'archived' ? 'Archived' : publicHref ? 'Public' : 'Protected',
      };
    }),
    total: rows.length, page, totalPages, pageSize,
    /**
     * NFR-FINAL-01.02 / A1 — every path in the inventory, not just this page.
     *
     * The provider summary has to count its evidence against the WHOLE
     * population, and it already pays for this inventory. Returning the paths
     * it has computed anyway is what lets `accountIndexing` intersect evidence
     * with the inventory instead of trusting a raw row count, and is far
     * cheaper than resolving the route index a second time.
     */
    paths: rows.map((row) => row.path),
  };
}

export type SeoUrlInventory = Awaited<ReturnType<typeof getSeoUrlInventory>>;
export type SeoIndexingOverview = Awaited<ReturnType<typeof getSeoIndexingOverview>>;

export async function getRelatedSeoFindings(actor: Actor, rawPath: unknown) {
  need(actor, 'seo.audit.view');
  const path = z.string().max(1024).regex(/^\/(?!\/)[^\\?#]*$/).parse(rawPath);
  const rows = await prisma.seoFinding.findMany({
    where: { ...viewScope(actor), affectedUrl: { in: [...new Set([path, `${SITE_URL.replace(/\/$/, '')}${path}`, productionCanonicalUrl(path)])] } },
    orderBy: { lastSeenAt: 'desc' }, take: 5,
    select: { id: true, ruleCode: true, severity: true, status: true },
  });
  return rows.map((row) => ({ ...row, title: RULE_BY_CODE[row.ruleCode]?.title ?? row.ruleCode }));
}

const policySelection = z.object({
  paths: z.array(z.string().min(1).max(1024)).min(1).max(25),
  indexing: z.enum(['KEEP', ...INDEXING_PREFERENCES]),
  following: z.enum(['KEEP', ...FOLLOWING_PREFERENCES]),
}).refine((input) => input.indexing !== 'KEEP' || input.following !== 'KEEP', 'Choose a change to indexing or following.');

export type SeoPolicySelection = z.input<typeof policySelection>;
export type SeoPolicyPreview = {
  path: string; token?: string; message?: string;
  before?: string; after?: string; sitemapBefore?: boolean; sitemapAfter?: boolean;
};
export type SeoPolicyResult = { path: string; status: 'updated' | 'skipped' | 'failed'; message: string };

function editableSeoSubject(actor: Actor, route?: RouteInfo) {
  const subject = route?.subject;
  const target = subject?.target;
  if (!subject || !target || !subject.published || subject.protection) return null;
  const allowed = target.type === 'ARTICLE' ? roleHasPermission(actor.roles, 'article.edit.any')
    : target.type !== 'INFO_PAGE' && target.type !== 'AUTHOR' && canEditEntitySeo(actor, target.type);
  return allowed ? subject : null;
}

async function planSeoPolicy(actor: Actor, raw: SeoPolicySelection) {
  need(actor, 'seo.audit.view');
  const input = policySelection.parse(raw);
  const { routes, duplicates } = await loadPolicyInventory();
  return [...new Set(input.paths)].map((path) => {
    const preview: SeoPolicyPreview = { path };
    const subject = editableSeoSubject(actor, routes.get(path));
    const target = subject?.target;
    if (!subject || !target || duplicates.has(path)) {
      preview.message = 'Unavailable for inventory editing. Use the page’s editor if permitted.';
      return { preview };
    }
    const before = resolveSeoPolicy(subject, SITE_URL);
    const indexing = input.indexing === 'KEEP' ? before.indexingPreference : input.indexing;
    const following = input.following === 'KEEP' ? before.followingPreference : input.following;
    const after = resolveSeoPolicy({ ...subject, indexing, following, editorNoindex: false, storedRobots: undefined }, SITE_URL);
    preview.before = robotsToString(before.robots);
    preview.after = robotsToString(after.robots);
    preview.sitemapBefore = before.sitemapEligible;
    preview.sitemapAfter = after.sitemapEligible;
    if (indexing === before.indexingPreference && following === before.followingPreference) {
      preview.message = 'Preferences already match.';
      return { preview };
    }
    preview.token = createHash('sha256').update(JSON.stringify([actor.id, subject, indexing, following])).digest('hex');
    return { preview, target, indexing, following };
  });
}

export async function previewSeoPolicy(actor: Actor, input: SeoPolicySelection): Promise<SeoPolicyPreview[]> {
  return (await planSeoPolicy(actor, input)).map(({ preview }) => preview);
}

export async function applySeoPolicy(actor: Actor, input: SeoPolicySelection, rawConfirmations: unknown): Promise<SeoPolicyResult[]> {
  const confirmations = new Map(z.array(z.tuple([z.string().max(1024), z.string().regex(/^[a-f0-9]{64}$/)])).max(25).parse(rawConfirmations));
  const results: SeoPolicyResult[] = [];
  for (const { preview, target, indexing, following } of await planSeoPolicy(actor, input)) {
    const { path } = preview;
    if (!target || !indexing || !following || preview.token !== confirmations.get(path)) {
      results.push({ path, status: 'skipped', message: preview.message ?? 'This URL changed or was not confirmed. Preview again.' });
      continue;
    }
    try {
      if (target.type === 'ARTICLE') await setPublishedArticleSeoPolicy(actor, target.id, target.version, indexing, following);
      else await applyLiveEntitySeoPolicy(actor, target.type, target.id, target.updatedAt, indexing, following);
      results.push({ path, status: 'updated', message: 'Preferences saved.' });
    } catch (error) {
      results.push({ path, status: 'failed', message: error instanceof ServiceError ? error.message : 'Could not save this URL.' });
    }
  }
  return results;
}

// ---------------- Findings list ----------------
export interface FindingRow {
  id: string; ruleCode: string; title: string; category: string; kind: string; severity: string; status: string;
  evidence: string; recommendation: string | null; affectedUrl: string | null; entityType: string;
  assignedToId: string | null; lastSeenAt: string; firstSeenAt: string; resolutionNote: string | null;
  entityId: string | null; entityTitle: string | null; state: IssueState; rootCause: string; impact: string;
  fix: 'DIRECT' | 'GUIDED' | 'MANUAL'; actions: Array<{ kind: ActionKind; label: string; href: string }>;
  evidenceStale: boolean;
  history: ReturnType<typeof readHistory>;
}
export interface FindingListParams { status?: string; severity?: string; category?: string; kind?: string; q?: string; articleId?: string; page?: number; pageSize?: number; recent?: boolean; findingId?: string; }
export interface FindingListResult {
  rows: FindingRow[]; total: number; page: number; pageSize: number; totalPages: number;
  severitySummary: SeverityBucket[]; categorySummary: CategoryBucket[]; groups: IssueGroup[];
}

const FINDING_SEVERITY_ORDER: SeoSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'WARNING', 'LOW', 'NOTICE', 'INFO', 'PASSED'];

const titleByCode = Object.fromEntries(RULES.map((r) => [r.code, r.title]));

function actionHref(kind: ActionKind, f: { articleId: string | null; affectedUrl: string | null; ruleCode: string }): string | null {
  const anchor = RULE_EDITOR_ANCHOR[f.ruleCode];
  const editor = f.articleId ? `${ROUTES.ADMIN_ARTICLE_EDIT(f.articleId)}${anchor ? `#${anchor}` : ''}` : null;
  switch (kind) {
    case 'EDIT_ARTICLE': case 'MANAGE_SOURCES': case 'EDIT_RODEO_ASSOCIATIONS': case 'REVIEW_INTERNAL_LINKS': return editor;
    case 'EDIT_INDEXING_POLICY': case 'DIRECT_FIX_INDEXING': case 'INSPECT_URL': return f.affectedUrl ? `${ROUTES.ADMIN_SEO}?${new URLSearchParams({ tab: 'inventory', q: f.affectedUrl })}` : null;
    case 'VERIFY_PROVIDER_SITEMAP': return `${ROUTES.ADMIN_SEO}?tab=engines`;
    case 'MANAGE_EDITION_COVERAGE': return ROUTES.ADMIN_RODEO_COVERAGE;
    case 'MANAGE_REDIRECTS': return ROUTES.ADMIN_REDIRECTS;
    case 'MANAGE_MEDIA': return ROUTES.ADMIN_MEDIA;
    case 'INSPECT_CONFLICTING_ENTITIES': return `${ROUTES.ADMIN_SEO}?${new URLSearchParams({ tab: 'issues', q: f.affectedUrl ?? f.ruleCode })}`;
    case 'VIEW_PUBLIC_PAGE': return f.affectedUrl?.startsWith('/') ? f.affectedUrl : null;
  }
}

function allowedActions(actor: Actor, f: { articleId: string | null; affectedUrl: string | null; ruleCode: string }, candidates: readonly ActionKind[]) {
  const has = (permission: Parameters<typeof roleHasPermission>[1]) => roleHasPermission(actor.roles, permission);
  return candidates.flatMap((kind) => {
    if ((kind === 'EDIT_ARTICLE' || kind === 'MANAGE_SOURCES' || kind === 'EDIT_RODEO_ASSOCIATIONS' || kind === 'REVIEW_INTERNAL_LINKS') && !has('article.edit.any') && !has('article.edit.own')) return [];
    if (kind === 'MANAGE_EDITION_COVERAGE' && !has('rodeo.manage')) return [];
    if (kind === 'MANAGE_REDIRECTS' && !has('redirect.manage')) return [];
    if (kind === 'MANAGE_MEDIA' && !has('media.view')) return [];
    if ((kind === 'DIRECT_FIX_INDEXING' || kind === 'EDIT_INDEXING_POLICY') && !has('seo.finding.manage')) return [];
    const href = actionHref(kind, f);
    return href ? [{ kind, label: ACTION_LABELS[kind], href }] : [];
  });
}

export async function listFindings(actor: Actor, params: FindingListParams = {}): Promise<FindingListResult> {
  need(actor, 'seo.audit.view');
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(params.recent ? 1 : 10, params.pageSize ?? 25));
  const where: Prisma.SeoFindingWhereInput = { ...viewScope(actor) };
  const requestedState = params.status;
  if (requestedState === 'MANUALLY_RESOLVED' || requestedState === 'VERIFIED_RESOLVED') where.status = 'RESOLVED';
  else if (requestedState === 'DISMISSED') where.status = 'IGNORED';
  else if (requestedState && ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'IGNORED', 'REOPENED'].includes(requestedState)) where.status = requestedState as SeoFindingStatus;
  else if (!params.findingId) where.status = { in: [...ACTIVE_STATUSES] };
  if (params.findingId) where.id = params.findingId;
  if (params.severity) where.severity = params.severity as SeoSeverity;
  if (params.category) where.category = params.category;
  if (params.kind) where.kind = params.kind as never;
  if (params.articleId) where.articleId = params.articleId;
  const found = await prisma.seoFinding.findMany({ where, include: { article: { select: { title: true } } } });
  const query = params.q?.toLocaleLowerCase();
  const filtered = found.filter((f) =>
    (!requestedState || !['MANUALLY_RESOLVED', 'VERIFIED_RESOLVED'].includes(requestedState) || issueState(f) === requestedState) &&
    (!query || [f.evidence, f.affectedUrl, f.ruleCode, titleByCode[f.ruleCode], f.article?.title, f.entityType, f.entityId]
      .some((value) => value?.toLocaleLowerCase().includes(query))));
  filtered.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 99) - (SEVERITY_RANK[b.severity] ?? 99) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime() || a.id.localeCompare(b.id));
  const total = filtered.length;
  const selectedRows = params.recent ? filtered.slice(0, pageSize) : filtered.slice((page - 1) * pageSize, page * pageSize);
  const bucket = <T extends string>(key: (f: typeof filtered[number]) => T) => {
    const map = new Map<T, { findings: number; resources: Set<string> }>();
    for (const f of filtered) { const k = key(f); const value = map.get(k) ?? { findings: 0, resources: new Set<string>() }; value.findings++; value.resources.add(resourceKey(f)); map.set(k, value); }
    return map;
  };
  const severity = bucket((f) => String(f.severity));
  const category = bucket((f) => f.category);
  const grouped = new Map<string, { first: typeof filtered[number]; resources: Set<string>; findings: number }>();
  for (const f of filtered) { const g = grouped.get(f.ruleCode) ?? { first: f, resources: new Set<string>(), findings: 0 }; g.findings++; g.resources.add(resourceKey(f)); grouped.set(f.ruleCode, g); }
  return {
    rows: selectedRows.map((f) => { const playbook = playbookFor(f.ruleCode, f.category); const detail = f.detail && typeof f.detail === 'object' && !Array.isArray(f.detail) ? f.detail as Record<string, unknown> : {}; const expiresAt = typeof detail.externalEvidenceExpiresAt === 'string' ? Date.parse(detail.externalEvidenceExpiresAt) : NaN; return {
      id: f.id, ruleCode: f.ruleCode, title: titleByCode[f.ruleCode] ?? f.ruleCode, category: f.category, kind: f.kind, severity: f.severity, status: f.status,
      evidence: f.evidence ?? '', recommendation: f.recommendation, affectedUrl: f.affectedUrl, entityType: f.entityType, entityId: f.entityId,
      entityTitle: f.article?.title ?? f.affectedUrl ?? f.entityId, assignedToId: f.assignedToId, lastSeenAt: f.lastSeenAt.toISOString(), firstSeenAt: f.firstSeenAt.toISOString(),
      resolutionNote: f.resolutionNote, state: issueState(f), rootCause: playbook.rootCause, impact: playbook.impact, fix: playbook.fix,
      evidenceStale: Number.isFinite(expiresAt) && expiresAt < Date.now(),
      actions: allowedActions(actor, f, playbook.actions), history: readHistory(f.detail),
    }; }),
    total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)),
    severitySummary: [...severity].map(([severity, v]) => ({ severity, findings: v.findings, resources: v.resources.size })).sort((a, b) => (SEVERITY_RANK[a.severity] ?? 99) - (SEVERITY_RANK[b.severity] ?? 99)),
    categorySummary: [...category].map(([category, v]) => ({ category, findings: v.findings, resources: v.resources.size })).sort((a, b) => b.findings - a.findings),
    groups: [...grouped].map(([ruleCode, g]) => { const rule = RULE_BY_CODE[ruleCode]; return { ruleCode, title: rule?.title ?? ruleCode, category: g.first.category, severity: String(g.first.severity), kind: String(g.first.kind), fix: playbookFor(ruleCode, g.first.category).fix, findings: g.findings, resources: g.resources.size, sampleFindingId: g.first.id }; }).sort((a, b) => (SEVERITY_RANK[a.severity] ?? 99) - (SEVERITY_RANK[b.severity] ?? 99) || b.findings - a.findings),
  };
}

// ---------------- Finding workflow ----------------
const FindingPatch = z.object({
  status: z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'IGNORED', 'REOPENED']).optional(),
  assignedToId: z.string().max(64).nullable().optional(),
  resolutionNote: z.string().max(1000).optional(),
});
export type FindingPatchInput = z.input<typeof FindingPatch>;

export async function updateFinding(actor: Actor, id: string, raw: FindingPatchInput): Promise<void> {
  need(actor, 'seo.finding.manage');
  const v = FindingPatch.parse(raw);
  const existing = await prisma.seoFinding.findFirst({ where: { id, ...viewScope(actor) }, select: { id: true, detail: true } });
  if (!existing) throw new ServiceError('not_found', 'Finding not found');
  const data: Prisma.SeoFindingUpdateInput = {};
  if (v.assignedToId !== undefined) data.assignedToId = v.assignedToId;
  if (v.resolutionNote !== undefined) data.resolutionNote = v.resolutionNote;
  if (v.status) {
    data.status = v.status;
    // Manual status is distinct from verified technical resolution. Mark who/when
    // but keep it as a manually-recorded state (a re-audit still reconciles reality).
    const at = new Date().toISOString();
    const event: HistoryEntry['event'] = v.status === 'IN_PROGRESS' ? 'in-progress' : v.status === 'RESOLVED' ? 'manually-resolved' : v.status === 'IGNORED' ? 'dismissed' : 'reopened';
    const resolution = v.status === 'RESOLVED' ? { mode: 'MANUAL' as const, at, by: actor.id } : v.status === 'OPEN' || v.status === 'REOPENED' ? 'clear' as const : undefined;
    data.detail = mergeFindingDetail(existing.detail, existing.detail, { append: { at, event, by: actor.id, note: v.resolutionNote }, resolution }) as Prisma.InputJsonValue;
    if (v.status === 'RESOLVED') { data.resolvedById = actor.id; data.resolvedAt = new Date(at); }
    else if (v.status === 'OPEN' || v.status === 'REOPENED') { data.resolvedById = null; data.resolvedAt = null; }
  }
  await prisma.seoFinding.update({ where: { id }, data });
  await audit(actor.id, 'seo.finding.update', 'seo_finding', id, v.status ?? 'edit');
}

/** Re-run the audit for a finding's scope to get a VERIFIED current status (§14). */
export async function recheckFinding(actor: Actor, id: string): Promise<{ status: string }> {
  need(actor, 'seo.audit.run');
  const f = await prisma.seoFinding.findFirst({ where: { id, ...viewScope(actor) }, select: { ruleCode: true, entityType: true, entityId: true } });
  if (!f) throw new ServiceError('not_found', 'Finding not found');
  if (f.ruleCode.startsWith('EXT_')) throw new ServiceError('validation', 'External evidence must be verified from the Search Engines workspace; no provider request is made by Issue Center Recheck.');
  await runAudit(prisma, { kind: 'finding', ruleCode: f.ruleCode, entityType: f.entityType, entityId: f.entityId }, actor.id);
  const after = await prisma.seoFinding.findUnique({ where: { id }, select: { status: true, detail: true, resolutionNote: true } });
  return { status: after ? issueState(after) : 'VERIFIED_RESOLVED' };
}

// ---------------- Rules & config (§15) ----------------
export async function listSeoRules(actor: Actor) {
  need(actor, 'seo.audit.view');
  const rows = await prisma.seoRule.findMany({ select: { code: true, enabled: true } });
  const enabled = new Map(rows.map((row) => [row.code, row.enabled]));
  return RULES.map((rule) => ({ ...rule, enabled: enabled.get(rule.code) ?? true }))
    .sort((a, b) => a.category.localeCompare(b.category) || a.code.localeCompare(b.code));
}

export async function setRuleEnabled(actor: Actor, code: string, enabled: boolean): Promise<void> {
  need(actor, 'seo.config');
  const rule = Object.hasOwn(RULE_BY_CODE, code) ? RULE_BY_CODE[code] : undefined;
  if (!rule) throw new ServiceError('not_found', 'Rule not found');
  await prisma.seoRule.upsert({
    where: { code },
    create: {
      code, enabled, group: rule.category, category: rule.category, title: rule.title,
      severity: rule.severity, description: rule.description, defaultKind: rule.kind,
    },
    update: { enabled },
  });
  await audit(actor.id, 'seo.rule.toggle', 'seo_rule', code, enabled ? 'enabled' : 'disabled');
}

const ThresholdsInput = z.object({
  seoTitleMin: z.number().int().min(5).max(100), seoTitleMax: z.number().int().min(10).max(200),
  metaDescMin: z.number().int().min(20).max(200), metaDescMax: z.number().int().min(50).max(400),
  minBodyWords: z.number().int().min(10).max(2000),
}).refine((v) => v.seoTitleMax > v.seoTitleMin && v.metaDescMax > v.metaDescMin, { message: 'max must exceed min' });
export type ThresholdsInput = z.input<typeof ThresholdsInput>;

export async function getSeoThresholds(actor: Actor): Promise<typeof DEFAULT_THRESHOLDS> {
  need(actor, 'seo.audit.view');
  const row = await prisma.seoConfig.findUnique({ where: { key: 'thresholds' } });
  return { ...DEFAULT_THRESHOLDS, ...((row?.value as Partial<typeof DEFAULT_THRESHOLDS>) ?? {}) };
}

export async function updateSeoThresholds(actor: Actor, raw: ThresholdsInput): Promise<void> {
  need(actor, 'seo.config');
  const v = ThresholdsInput.parse(raw);
  await prisma.seoConfig.upsert({ where: { key: 'thresholds' }, update: { value: v, updatedById: actor.id }, create: { key: 'thresholds', value: v, updatedById: actor.id } });
  await audit(actor.id, 'seo.config.thresholds', 'seo_config', 'thresholds');
}

/* ---------------- SEO-INT-02 §3 — automatic-eligibility configuration -------- */

const IndexingPolicyInput = z.object({
  minPublishedArticles: z.number().int()
    .min(MIN_PUBLISHED_ARTICLES_RANGE.min)
    .max(MIN_PUBLISHED_ARTICLES_RANGE.max),
});
export type IndexingPolicyInput = z.input<typeof IndexingPolicyInput>;

/**
 * Read the configured automatic-eligibility minimum, for the ADMIN screen.
 *
 * It reuses the EXISTING `SeoConfig` store, under its own key, exactly as
 * `getSeoThresholds` does — no second settings store. The public, unauthorized
 * read used by pages and the sitemap is `readIndexingPolicyConfig`
 * (lib/cms/indexingPolicySettings.ts); both normalise through the same pure
 * function, so an admin screen and a public page can never disagree about what
 * the stored value means.
 */
export async function getIndexingPolicyConfig(actor: Actor): Promise<IndexingPolicyConfig> {
  need(actor, 'seo.audit.view');
  const row = await prisma.seoConfig.findUnique({ where: { key: INDEXING_POLICY_CONFIG_KEY } });
  return normalizeIndexingPolicyConfig(row?.value);
}

export async function updateIndexingPolicyConfig(actor: Actor, raw: IndexingPolicyInput): Promise<void> {
  need(actor, 'seo.config');
  const v = IndexingPolicyInput.parse(raw);
  await prisma.seoConfig.upsert({
    where: { key: INDEXING_POLICY_CONFIG_KEY },
    update: { value: v, updatedById: actor.id },
    create: { key: INDEXING_POLICY_CONFIG_KEY, value: v, updatedById: actor.id },
  });
  await audit(actor.id, 'seo.config.indexing-policy', 'seo_config', INDEXING_POLICY_CONFIG_KEY,
    `minPublishedArticles=${v.minPublishedArticles}`);
}

export async function getFindingDetail(actor: Actor, id: string) {
  need(actor, 'seo.audit.view');
  const f = await prisma.seoFinding.findFirst({ where: { id, ...viewScope(actor) } });
  if (!f) throw new ServiceError('not_found', 'Finding not found');
  return f;
}
