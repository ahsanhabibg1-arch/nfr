import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth/currentUser';
import { roleHasPermission } from '@/lib/auth/rbac';
import { canUseLandingManager } from '@/lib/cms/landingAdminService';
import { getSeoDashboard, getSeoIndexingOverview, getSeoUrlInventory, listFindings, listSeoRules, getSeoThresholds, getIndexingPolicyConfig } from '@/lib/cms/seoService';
import { SEO_FAMILIES, INDEXING_STATUS_LABELS, CANONICAL_LABELS, type InventoryFilters } from '@/lib/seo-intel/indexingOverview';
import { AdminSEOPage, type SeoTab } from '@/views/admin/AdminSEOPage';
import { getSearchEnginesWorkspace, getSearchEngineSetup } from '@/lib/cms/searchEngineIntelligenceService';
import { getLinkOverview } from '@/lib/cms/internalLinkingService';
import { getMonitoringOverview } from '@/lib/cms/seoMonitorService';

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  if (!roleHasPermission(user.roles, 'seo.audit.view')) redirect('/admin/?denied=1');
  const actor = { id: user.id, roles: user.roles };
  const sp = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
  }
  const requestedTab = str(sp.tab);
  const tab: SeoTab = requestedTab === 'inventory' || requestedTab === 'issues' || requestedTab === 'engines' || requestedTab === 'linking' || requestedTab === 'monitoring' || requestedTab === 'rules' || requestedTab === 'settings' ? requestedTab : 'overview';
  const page = Number(str(sp.page));
  const size = Number(str(sp.size));
  const filters = { status: str(sp.status), severity: str(sp.severity), category: str(sp.category), q: str(sp.q)?.trim().slice(0, 200), page: Number.isSafeInteger(page) && page > 0 && page <= 100_000 ? page : 1, findingId: str(sp.finding) };
  const pick = <T extends string>(key: string, labels: Record<T, string>): T | undefined => {
    const value = str(sp[key]);
    return value && Object.hasOwn(labels, value) ? value as T : undefined;
  };
  const inventoryFilters: InventoryFilters = {
    family: pick('family', SEO_FAMILIES), indexing: pick('indexing', INDEXING_STATUS_LABELS),
    canonical: pick('canonical', CANONICAL_LABELS), sitemap: pick('sitemap', { included: 'Included', excluded: 'Excluded' }),
    q: str(sp.q)?.trim().slice(0, 200), page: filters.page,
    google: pick('google', { INDEXED: 'Indexed', NOT_INDEXED: 'Not indexed', UNKNOWN: 'Unknown', PARTIAL: 'Partial' }),
    bing: pick('bing', { INDEXED: 'Indexed', NOT_INDEXED: 'Not indexed', UNKNOWN: 'Unknown', PARTIAL: 'Partial' }),
    size: size === 50 || size === 100 ? size : 25,
  };
  const canConfig = roleHasPermission(user.roles, 'seo.config');
  const [dashboard, overview, findings, rules, settings, inventory, engines, setup, linkOverview, monitoring] = await Promise.all([
    tab === 'overview' || tab === 'issues' ? getSeoDashboard(actor) : null,
    tab === 'overview' ? getSeoIndexingOverview(actor) : null,
    tab === 'overview' ? listFindings(actor, { recent: true, pageSize: 5 }) : tab === 'issues' ? listFindings(actor, filters) : null,
    tab === 'rules' ? listSeoRules(actor) : [],
    tab === 'settings' ? Promise.all([getSeoThresholds(actor), getIndexingPolicyConfig(actor)]) : null,
    tab === 'inventory' ? getSeoUrlInventory(actor, inventoryFilters) : null,
    tab === 'engines' ? getSearchEnginesWorkspace(actor) : null,
    // SEO-INT-07 — the Settings tab explains the disabled Connect buttons, so it
    // needs the presence-only configuration report without the engines workspace.
    tab === 'settings' ? getSearchEngineSetup(actor) : null,
    // SEO-INT-08 — cheap stored aggregates only. The graph, the recommendation
    // queue, clusters and gaps are fetched by server action when their section
    // is opened, so opening this screen never runs an analysis.
    tab === 'linking' ? getLinkOverview(actor) : null,
    // SEO-INT-09 — status only: schedules, readiness, last/next execution and
    // alert counts. Reads rows; claims, starts and recovers nothing (§03).
    tab === 'monitoring' ? getMonitoringOverview(actor) : null,
  ]);
  return (
    <AdminSEOPage
      key={tab}
      tab={tab}
      query={query.toString()}
      dashboard={dashboard}
      overview={overview}
      inventory={inventory}
      engines={engines}
      setup={setup ?? undefined}
      linkOverview={linkOverview}
      monitoring={monitoring}
      findings={findings}
      filters={filters}
      rules={rules}
      thresholds={settings?.[0]}
      indexingPolicy={settings?.[1]}
      canEditLandings={canUseLandingManager(actor)}
      canRun={roleHasPermission(user.roles, 'seo.audit.run')}
      canManage={roleHasPermission(user.roles, 'seo.finding.manage')}
      canConfig={canConfig}
    />
  );
}
