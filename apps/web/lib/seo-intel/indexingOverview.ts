import { isCanonicalSelf, resolveSeoPolicy, type UnifiedPolicySubject } from '../seo/policy';
import { classifyLink, resolveRoute, type RouteIndex, type RouteInfo } from '../seo/routeIndex';

export const INDEXING_STATUS_LABELS = {
  permitted: 'Indexing permitted',
  owner: 'Explicit owner noindex',
  automatic: 'Automatic noindex',
  protected: 'Mandatory protected',
  unexpected: 'Unexpected restrictions',
  redirect: 'Redirects',
} as const;

export type IndexingStatus = keyof typeof INDEXING_STATUS_LABELS;

export function indexingStatus(route: RouteInfo, siteUrl: string): IndexingStatus {
  if (route.status === 'redirect') return 'redirect';
  if (route.status !== 'indexable' && route.status !== 'canonical-away' && route.status !== 'noindex') return 'protected';
  const subject = route.subject;
  if (!subject) {
    if (route.status === 'indexable' || route.status === 'canonical-away') return 'permitted';
    return route.status === 'noindex' && ['venue', 'competitor'].includes(route.family) ? 'automatic' : 'protected';
  }

  const policy = resolveSeoPolicy(subject, siteUrl);
  if (policy.mandatoryProtection) return 'protected';
  if (policy.indexingPreference === 'NOINDEX') return 'owner';
  // Diagnose a route contradicting its resolved permission, or a noindex
  // default withholding an otherwise eligible URL intended for the sitemap.
  if (policy.robots.index) return route.status === 'noindex' ? 'unexpected' : 'permitted';
  if (subject.sitemapType !== false
    && (policy.indexingPreference === 'INDEX' || policy.reasonCode === 'type-default-noindex')) return 'unexpected';
  return 'automatic';
}

export function unexpectedIndexing(subject: UnifiedPolicySubject, siteUrl: string, route?: RouteInfo): boolean {
  return indexingStatus({ status: route?.status ?? 'indexable', family: route?.family ?? '', subject }, siteUrl) === 'unexpected';
}

export const SEO_FAMILIES = {
  home: 'Homepage', article: 'Articles', category: 'Categories', subcategory: 'Subcategories',
  section: 'Sections', discipline: 'Disciplines', 'rodeo-hub': 'Rodeo hubs',
  'rodeo-event': 'Rodeo events', 'rodeo-edition': 'Rodeo editions', coverage: 'Coverage pages',
  venue: 'Venues', competitor: 'Competitors', author: 'Authors', legal: 'Info and legal pages',
  system: 'System routes',
} as const;

export type SeoFamily = keyof typeof SEO_FAMILIES;

function familyOf(path: string, family: string): SeoFamily {
  if (path === '/coverage/') return 'coverage';
  if (path === '/authors/') return 'author';
  if (path === '/competitors/') return 'competitor';
  if (path === '/venues/') return 'venue';
  return Object.hasOwn(SEO_FAMILIES, family) ? family as SeoFamily : 'system';
}

function emptyCounts() {
  return {
    total: 0, included: 0, excluded: 0, canonicalOverrides: 0, canonicalConflicts: 0, canonicalUnverified: 0,
    statuses: { permitted: 0, owner: 0, automatic: 0, protected: 0, unexpected: 0, redirect: 0 },
  };
}

export type SeoCounts = ReturnType<typeof emptyCounts>;

export const CANONICAL_LABELS = { self: 'Self-canonical', override: 'Canonical override', conflict: 'Canonical conflict', unverified: 'Unknown' } as const;
export const INVENTORY_PAGE_SIZES = { 25: '25', 50: '50', 100: '100' } as const;
export type ProviderVerdictFilter = 'INDEXED' | 'NOT_INDEXED' | 'UNKNOWN' | 'PARTIAL';
export type InventoryFilters = { family?: SeoFamily; indexing?: IndexingStatus; sitemap?: 'included' | 'excluded'; canonical?: keyof typeof CANONICAL_LABELS; google?: ProviderVerdictFilter; bing?: ProviderVerdictFilter; q?: string; page?: number; size?: 25 | 50 | 100 };

export function indexingRows(routes: RouteIndex, listed: ReadonlySet<string>, siteUrl: string, duplicates: ReadonlySet<string> = new Set()) {
  return Array.from(routes, ([path, route]) => {
    const canonicalTarget = route.subject?.canonical ?? null;
    let canonical: NonNullable<InventoryFilters['canonical']> = route.subject?.published ? 'self' : 'unverified';
    if (duplicates.has(path)) canonical = 'conflict';
    else if (route.subject?.published && canonicalTarget && !isCanonicalSelf(route.subject, siteUrl)) {
      const link = classifyLink(canonicalTarget, siteUrl);
      if (link.kind === 'internal') {
        const target = resolveRoute(routes, link.path);
        if (target.status === 'not-found' || target.subject?.protection === 'non-production') canonical = 'unverified';
        else canonical = indexingStatus(target, siteUrl) !== 'permitted' ||
          duplicates.has(link.path) || (target.subject && !isCanonicalSelf(target.subject, siteUrl)) ? 'conflict' : 'override';
      } else canonical = link.kind === 'external' ? 'unverified' : 'conflict';
    }
    return {
      path, title: route.title, family: familyOf(path, route.family), indexing: indexingStatus(route, siteUrl),
      sitemap: listed.has(path) ? 'included' as const : 'excluded' as const,
      canonical, target: canonicalTarget ?? route.redirectTo, detail: route.detail,
    };
  });
}

export type IndexingRow = ReturnType<typeof indexingRows>[number];

export function summarizeIndexing(routes: RouteIndex, listed: ReadonlySet<string>, siteUrl: string, duplicates?: ReadonlySet<string>) {
  const totals = emptyCounts();
  const families = (Object.keys(SEO_FAMILIES) as SeoFamily[]).map((id) => ({ id, ...emptyCounts() }));
  const byFamily = new Map(families.map((family) => [family.id, family]));

  for (const row of indexingRows(routes, listed, siteUrl, duplicates)) {
    for (const counts of [totals, byFamily.get(row.family)!]) {
      counts.total++;
      counts.statuses[row.indexing]++;
      counts[row.sitemap]++;
      if (row.canonical === 'override') counts.canonicalOverrides++;
      if (row.canonical === 'conflict') counts.canonicalConflicts++;
      if (row.canonical === 'unverified') counts.canonicalUnverified++;
    }
  }
  return { totals, families };
}
