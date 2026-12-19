'use client';

import React, { useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CheckCircle2, Clock3, GitFork, Globe2, Link2, ListTree, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { ROUTES } from '../../config/routes';
import { CANONICAL_LABELS, INDEXING_STATUS_LABELS, INVENTORY_PAGE_SIZES, SEO_FAMILIES, type InventoryFilters } from '../../lib/seo-intel/indexingOverview';
import { AdminPageHeader } from '../../components/admin/AdminPageHeader';
import { CmsUrlFilters, useCmsUrlFilters } from '../../components/admin/CmsUrlFilters';
import { AdminTabs } from '../../components/admin/AdminTabs';
import { AdminModal } from '../../components/admin/AdminModal';
import type { SeoDashboard, SeoIndexingOverview, SeoUrlInventory, FindingListResult, SeoPolicyPreview, SeoPolicyResult, SeoPolicySelection } from '../../lib/cms/seoService';
import {
  runSeoAuditAction, updateFindingAction, recheckFindingAction, setRuleEnabledAction, updateSeoThresholdsAction,
  updateIndexingPolicyConfigAction,
  applySeoPolicyAction, previewSeoPolicyAction, getRelatedSeoFindingsAction,
} from '../../app/admin/seo-actions';
import {
  MIN_PUBLISHED_ARTICLES_RANGE,
  DEFAULT_INDEXING_POLICY_CONFIG,
  type IndexingPolicyConfig,
} from '../../lib/seo/indexingPolicyConfig';
import { FIX_CLASS_LABELS, HISTORY_EVENT_LABELS, ISSUE_STATE_LABELS } from '../../lib/seo-intel/issueCenter';
import type { SearchEnginesWorkspace } from '../../lib/cms/searchEngineIntelligenceService';
import { SearchEnginesWorkspaceView } from './SearchEnginesWorkspace';
import type { SearchEngineSetup } from '../../lib/search-engines/setupReadiness';
import { SearchEngineSetupPanel, SEARCH_SETUP_ANCHOR } from './SearchEngineSetupPanel';
import { InternalLinkingWorkspace, type LinkOverview } from './InternalLinkingWorkspace';
import { SeoMonitoringWorkspace, type MonitoringOverview } from './SeoMonitoringWorkspace';

interface RuleRow { code: string; title: string | null; category: string; severity: string; enabled: boolean; description: string | null }
interface Thresholds { seoTitleMin: number; seoTitleMax: number; metaDescMin: number; metaDescMax: number; minBodyWords: number }
export type SeoTab = 'overview' | 'inventory' | 'issues' | 'engines' | 'linking' | 'monitoring' | 'rules' | 'settings';
interface Filters { findingId?: string; status?: string; severity?: string; category?: string; q?: string; page?: number }
interface Props {
  tab: SeoTab; query: string; dashboard: SeoDashboard | null; overview: SeoIndexingOverview | null;
  inventory: SeoUrlInventory | null;
  engines: SearchEnginesWorkspace | null;
  /** SEO-INT-07 — presence-only provider configuration report. */
  setup?: SearchEngineSetup;
  /** SEO-INT-08 — stored link-graph aggregates; null unless the Linking tab is open. */
  linkOverview?: LinkOverview | null;
  /**
   * SEO-INT-09 — monitoring status; null unless the Monitoring tab is open, so
   * opening any other tab does not even read the monitoring tables.
   */
  monitoring?: MonitoringOverview | null;
  findings: FindingListResult | null; filters: Filters; rules: RuleRow[]; thresholds?: Thresholds;
  /** SEO-INT-02 §3 — the configured automatic-eligibility minimum. */
  indexingPolicy?: IndexingPolicyConfig;
  canEditLandings: boolean; canRun: boolean; canManage: boolean; canConfig: boolean;
}

const SEV_COLOR: Record<string, string> = {
  CRITICAL: 'bg-rose-100 border-rose-300 text-rose-800', HIGH: 'bg-orange-100 border-orange-300 text-orange-800',
  MEDIUM: 'bg-amber-100 border-amber-300 text-amber-800', LOW: 'bg-stone-100 border-stone-300 text-stone-600',
  INFO: 'bg-sky-100 border-sky-300 text-sky-800', WARNING: 'bg-amber-100 border-amber-300 text-amber-800', NOTICE: 'bg-stone-100 border-stone-300 text-stone-600',
};
const KIND_LABEL: Record<string, string> = { DEFECT: 'Defect', RECOMMENDATION: 'Recommendation', OPPORTUNITY: 'Opportunity', NOT_PERFORMED: 'Not performed' };

const timestamp = (value: string) => `${value.slice(0, 16).replace('T', ' ')} UTC`;
const statusColumns = Object.entries(INDEXING_STATUS_LABELS) as [keyof typeof INDEXING_STATUS_LABELS, string][];
const STATUS_COLORS = {
  permitted: 'bg-emerald-600', owner: 'bg-amber-600', automatic: 'bg-sky-500',
  protected: 'bg-violet-500', unexpected: 'bg-rose-600', redirect: 'bg-stone-500',
};

const DONUT_COLORS = {
  permitted: 'stroke-emerald-600', owner: 'stroke-amber-600', automatic: 'stroke-sky-500',
  protected: 'stroke-violet-500', unexpected: 'stroke-rose-600', redirect: 'stroke-stone-500',
};

function IndexingDonut({ total, statuses }: { total?: number; statuses?: SeoIndexingOverview['totals']['statuses'] }) {
  let offset = 0;
  return (
    <svg viewBox="0 0 84 84" className="size-20 shrink-0 sm:size-24" aria-hidden="true">
      <circle cx="42" cy="42" r="34" fill="none" stroke="var(--color-line)" strokeWidth="8" />
      {total && statuses ? statusColumns.map(([id]) => {
        const percent = statuses[id] * 100 / total;
        const start = offset;
        offset += percent;
        return percent > 0 && <circle key={id} className={DONUT_COLORS[id]} cx="42" cy="42" r="34" fill="none"
          strokeWidth="8" pathLength="100" strokeDasharray={`${percent} ${100 - percent}`} strokeDashoffset={-start} transform="rotate(-90 42 42)" />;
      }) : null}
      <text x="42" y="42" textAnchor="middle" dominantBaseline="central" fill="currentColor" className="text-content text-xl font-bold">{total ?? '?'}</text>
    </svg>
  );
}

/**
 * NFR-FINAL-01.02 / A1, A2 — the dashboard donut reads from the shared
 * accounting, so its three arcs are the same partition the Search Engines panel
 * shows. For a provider that cannot return a verdict the verdict arcs would
 * both be zero and the ring would render as a flat "all unknown" circle; that
 * is now exactly what it means, and the caption says so rather than implying
 * the provider looked and found nothing.
 */
function ProviderDonut({ row }: { row: SeoDashboard['searchProviders'][number] }) {
  const values = [row.indexing.indexed, row.indexing.notIndexed, row.indexing.unknown]; const colors = ['stroke-emerald-600', 'stroke-rose-600', 'stroke-stone-400']; let offset = 0;
  return <svg viewBox="0 0 84 84" className="size-20 shrink-0 sm:size-24" aria-label={row.indexing.verdictSupported ? `${row.label}: ${row.indexing.indexed} indexed, ${row.indexing.notIndexed} not indexed, ${row.indexing.unknown} unknown of ${row.indexing.total}` : `${row.label}: indexing verdict unavailable from this provider; ${row.indexing.inspected} of ${row.indexing.total} URLs inspected for crawl evidence only`}>
    <circle cx="42" cy="42" r="34" fill="none" stroke="var(--color-line)" strokeWidth="8" />
    {row.denominator > 0 && values.map((value, index) => { const percent = value * 100 / row.denominator; const start = offset; offset += percent; return percent > 0 && <circle key={index} className={colors[index]} cx="42" cy="42" r="34" fill="none" strokeWidth="8" pathLength="100" strokeDasharray={`${percent} ${100 - percent}`} strokeDashoffset={-start} transform="rotate(-90 42 42)" />; })}
    <text x="42" y="42" textAnchor="middle" dominantBaseline="central" fill="currentColor" className="text-content text-xl font-bold">{row.denominator}</text>
  </svg>;
}

/**
 * NFR-FINAL-01.02 / A5 — an inspection timestamp, or nothing at all.
 *
 * Returns `undefined` rather than a placeholder when there is no evidence, so
 * the field list omits the row entirely instead of printing a date-shaped
 * absence next to a provider that was never asked.
 */
function fmtEvidenceDate(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  return `${value.slice(0, 16).replace('T', ' ')} UTC`;
}

/** A4 — whether what is shown above is the current state or the last known one. */
function evidenceFreshness(evidence: { stale: boolean; verdictSupported: boolean }): string {
  if (!evidence.verdictSupported) return 'Crawl evidence only — this provider reports no indexing verdict';
  return evidence.stale ? 'Stale — outside the freshness window, counted as unknown in summaries' : 'Current';
}

/**
 * A5 — one provider's stored inspection, as detail rows.
 *
 * With no evidence this is a SINGLE row saying so. The alternative — emitting
 * every field and letting the renderer print "Unknown" for each — filled the
 * panel with a dozen identical absences and buried the fields that did carry
 * evidence. `Not reported by provider` and `Not reported` are kept distinct:
 * the first is a documented provider limitation, the second a field the
 * provider may supply but did not on this occasion.
 */
type UrlEvidence = NonNullable<SeoUrlInventory['rows'][number]['providerEvidence']['google']>;
function evidenceFields(label: string, evidence: UrlEvidence | null): [string, string | null | undefined][] {
  if (!evidence) return [[`${label} indexing evidence`, 'Unknown / not inspected']];
  const absent = evidence.verdictSupported ? 'Not reported' : 'Not reported by provider';
  return [
    [`${label} indexing evidence`, evidence.verdictLabel],
    [`${label} status detail`, evidence.coverageState],
    [`${label} selected canonical`, evidence.providerCanonical ?? absent],
    [`${label} robots state`, evidence.robotsState ?? absent],
    [`${label} page fetch state`, evidence.pageFetchState ?? absent],
    [`${label} inspected at`, fmtEvidenceDate(evidence.inspectedAt) ?? absent],
    [`${label} last crawl`, fmtEvidenceDate(evidence.lastCrawlAt) ?? absent],
    [`${label} evidence freshness`, evidenceFreshness(evidence)],
  ];
}

function inventoryHref(filters: InventoryFilters = {}) {
  const params = new URLSearchParams({ tab: 'inventory' });
  for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') params.set(key, String(value));
  return `${ROUTES.ADMIN_SEO}?${params}`;
}

function Tile({ label, value, icon: Icon, filters }: { label: string; value: number; icon: typeof Globe2; filters?: InventoryFilters }) {
  return (
    <Link href={inventoryHref(filters)} className="group flex flex-col justify-between gap-3 rounded-md border border-line bg-surface-raised p-3 sm:p-4 hover:border-[#D4A757] focus-visible:outline-2 focus-visible:outline-[#D4A757]">
      <div className="flex items-start justify-between gap-1 text-xs font-semibold text-content">
        <span>{label}</span><Icon aria-hidden="true" className="size-4 shrink-0 text-ink-muted" />
      </div>
      <div className="flex items-end justify-between">
        <span className="text-2xl font-bold tabular-nums text-content">{value}</span>
        <ArrowUpRight aria-hidden="true" className="size-3.5 text-ink-muted group-hover:text-content" />
      </div>
    </Link>
  );
}

function Overview({ overview, dashboard, findings }: {
  overview: SeoIndexingOverview; dashboard: SeoDashboard; findings: FindingListResult['rows'];
}) {
  const { totals, families, computedAt } = overview;
  const latest = dashboard.recentRuns[0];
  return (
    <div className="space-y-5">
      <section className="space-y-3" aria-labelledby="seo-current-policy">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="seo-current-policy" className="text-base font-bold text-content">Current website policy</h2>
            <p className="text-xs text-ink-muted">Website permission and stored provider inspection evidence are separate. Imported aggregate reports are not included in these URL counts.</p>
          </div>
          <p className="flex items-center gap-1.5 text-xs text-ink-muted"><Clock3 aria-hidden="true" className="size-3.5" /> Updated <time dateTime={computedAt}>{timestamp(computedAt)}</time></p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <Tile label="Discovered URLs" value={totals.total} icon={Globe2} />
          <Tile label="Indexing permitted" value={totals.statuses.permitted} icon={CheckCircle2} filters={{ indexing: 'permitted' }} />
          <Tile label="Unexpected restrictions" value={totals.statuses.unexpected} icon={TriangleAlert} filters={{ indexing: 'unexpected' }} />
          <Tile label="In sitemap" value={totals.included} icon={ListTree} filters={{ sitemap: 'included' }} />
          <Tile label="Canonical overrides" value={totals.canonicalOverrides} icon={Link2} filters={{ canonical: 'override' }} />
          <Tile label="Canonical conflicts" value={totals.canonicalConflicts} icon={GitFork} filters={{ canonical: 'conflict' }} />
        </div>
        <div className="grid gap-2 lg:grid-cols-3">
          <div className="flex items-center gap-3 rounded-md border border-line bg-surface-raised p-3">
            <IndexingDonut total={totals.total} statuses={totals.statuses} />
            <div><h3 className="text-sm font-semibold text-content">Website indexing permission</h3>
              <Link className="mt-1 block text-sm tabular-nums text-content hover:underline" href={inventoryHref({ indexing: 'permitted' })}>
                <strong>{totals.statuses.permitted} / {totals.total}</strong> permitted{totals.total > 0 && <span className="text-ink-muted"> · {Math.round(totals.statuses.permitted / totals.total * 100)}%</span>}
              </Link>
            </div>
          </div>
          {dashboard.searchProviders.map((engine) => <div key={engine.provider} className="flex items-center gap-3 rounded-md border border-line bg-surface-raised p-3">
            <ProviderDonut row={engine} /><div><h3 className="text-sm font-semibold text-content">{engine.label} indexing evidence</h3>
              {engine.indexing.verdictSupported
                ? <p className="text-xs text-content"><strong>{engine.indexing.indexed}</strong> indexed · <strong>{engine.indexing.notIndexed}</strong> not indexed · <strong>{engine.indexing.unknown}</strong> unknown</p>
                : <p className="text-xs text-content"><strong>Indexing verdict unavailable</strong> from this provider · <strong>{engine.indexing.inspected}</strong> inspected · <strong>{engine.indexing.notInspected}</strong> not inspected</p>}
              <p className="text-[10px] text-ink-muted">{engine.connected && engine.propertyRef ? `${engine.indexing.coverage.inspection} inspection coverage (${engine.indexing.inspected} / ${engine.indexing.total}); ${engine.stale} stale` : (
                <>
                  {/* SEO-INT-07 — the dead-end status now routes to the place the connection is made. */}
                  <Link href={`${ROUTES.ADMIN_SEO}?tab=engines`} className="font-semibold text-[#8B5E3C] hover:underline">
                    {engine.connected ? 'No property selected' : 'Not connected'}
                  </Link>
                  {` / Unknown; denominator ${engine.denominator}. `}
                  <Link href={`${ROUTES.ADMIN_SEO}?tab=settings#${SEARCH_SETUP_ANCHOR}`} className="text-[#8B5E3C] hover:underline">
                    Setup &amp; configuration
                  </Link>
                </>
              )}</p>
              <p className="text-[10px] text-ink-muted">Source: {engine.dataSource}. Evidence {engine.lastEvidenceAt ? timestamp(engine.lastEvidenceAt) : 'never'}; sync {engine.lastSuccessAt ? timestamp(engine.lastSuccessAt) : 'never'}.</p>
            </div>
          </div>)}
        </div>
        <div className="space-y-2 rounded-md border border-line bg-surface-raised p-4">
          <h3 className="text-xs font-semibold text-content">Indexing distribution</h3>
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-content">
            {statusColumns.map(([id, label]) => (
              <Link key={id} href={inventoryHref({ indexing: id })} className="flex items-center gap-1.5 hover:underline">
                <span aria-hidden="true" className={`size-2 rounded-full ${STATUS_COLORS[id]}`} />{label} <strong>{totals.statuses[id]}</strong>
              </Link>
            ))}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-2 text-xs text-ink-muted">
            <Link className="hover:underline" href={inventoryHref({ sitemap: 'excluded' })}>Outside sitemap <strong>{totals.excluded}</strong></Link>
            <Link className="hover:underline" href={inventoryHref({ canonical: 'unverified' })}>Unknown canonical status <strong>{totals.canonicalUnverified}</strong></Link>
          </div>
          <p className="text-xs text-ink-muted">Canonical overrides point to a known indexable destination. Conflicts include redirecting or non-indexable targets, canonical chains, and duplicate sitemap candidates.</p>
        </div>
      </section>

      <section className="rounded-md border border-line bg-surface-raised" aria-labelledby="seo-families">
        <h2 id="seo-families" className="px-4 py-3 text-sm font-bold text-content">Page families</h2>
        <div className="divide-y divide-line border-t border-line">
          {families.map((family) => (
            <details key={family.id} className="px-4 py-2 text-xs text-content">
              <summary className="cursor-pointer rounded-sm py-1">
                <span className="inline-grid w-[calc(100%-1.25rem)] grid-cols-[minmax(0,1fr)_5rem] items-center gap-x-2 gap-y-1 align-middle sm:grid-cols-[minmax(0,1fr)_6rem_7rem_6rem]">
                  <strong>{SEO_FAMILIES[family.id]}</strong>
                  <Link className="text-right tabular-nums text-ink-muted hover:underline" href={inventoryHref({ family: family.id })}>{family.total} URLs</Link>
                  <Link className="text-right tabular-nums text-ink-muted hover:underline" href={inventoryHref({ family: family.id, indexing: 'permitted' })}>{family.statuses.permitted} permitted</Link>
                  <progress aria-label={`${SEO_FAMILIES[family.id]} indexing permission`} className="h-1.5 w-full accent-emerald-600" value={family.statuses.permitted} max={family.total || 1} />
                </span>
              </summary>
              <div className="flex flex-wrap gap-x-4 gap-y-2 py-2 pl-4">
                <Link className="hover:underline" href={inventoryHref({ family: family.id })}>All URLs <strong>{family.total}</strong></Link>
                {statusColumns.map(([id, label]) => <Link key={id} className="hover:underline" href={inventoryHref({ family: family.id, indexing: id })}>{label} <strong>{family.statuses[id]}</strong></Link>)}
                <Link className="hover:underline" href={inventoryHref({ family: family.id, sitemap: 'included' })}>In sitemap <strong>{family.included}</strong></Link>
                <Link className="hover:underline" href={inventoryHref({ family: family.id, sitemap: 'excluded' })}>Outside sitemap <strong>{family.excluded}</strong></Link>
                <Link className="hover:underline" href={inventoryHref({ family: family.id, canonical: 'override' })}>Canonical overrides <strong>{family.canonicalOverrides}</strong></Link>
                <Link className="hover:underline" href={inventoryHref({ family: family.id, canonical: 'conflict' })}>Canonical conflicts <strong>{family.canonicalConflicts}</strong></Link>
                <Link className="hover:underline" href={inventoryHref({ family: family.id, canonical: 'unverified' })}>Unknown canonical status <strong>{family.canonicalUnverified}</strong></Link>
                {family.editor && <Link href={family.editor.href} className="font-semibold hover:underline">{family.editor.label} &rarr;</Link>}
              </div>
            </details>
          ))}
        </div>
      </section>

      <section className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)]" aria-label="Audit history and findings">
        <div className="rounded-sm border border-stone-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-bold">Recent active findings <span className="font-normal text-ink-muted">({dashboard.activeIssues} open)</span></h2>
          {findings.length === 0 ? <p className="text-xs text-ink-muted">No active findings in your scope.</p> : (
            <ul className="divide-y divide-stone-100">
              {findings.map((finding) => (
                <li key={finding.id} className="flex items-start gap-2 py-2 text-xs">
                  <span className={`rounded border px-1 font-mono text-[10px] ${SEV_COLOR[finding.severity] ?? ''}`}>{finding.severity}</span>
                  <div className="min-w-0">
                    <Link href={`${ROUTES.ADMIN_SEO}?tab=issues&finding=${encodeURIComponent(finding.id)}`} className="font-semibold text-[#8B5E3C] hover:underline">{finding.title}</Link>
                    {finding.affectedUrl && <p className="break-all text-ink-muted">{finding.affectedUrl}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-sm border border-stone-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-bold">Latest audit</h2>
          {latest ? (
            <>
              <p className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full border border-line bg-surface-sunken px-2 py-0.5 font-semibold capitalize text-content">{latest.status}</span>
                <span className="text-ink-muted">{latest.completedAt ? 'Finished' : 'Started'}</span>
                <time dateTime={latest.completedAt ?? latest.startedAt}>{timestamp(latest.completedAt ?? latest.startedAt)}</time>
              </p>
              <p className="mt-1 text-xs text-ink-muted">{latest.scope} audit · {latest.status === 'completed' ? `${latest.total} findings at completion` : 'Results unavailable'}</p>
              {dashboard.recentRuns.length > 1 && (
                <ul className="mt-2 divide-y divide-stone-100 text-xs text-ink-muted">
                  {dashboard.recentRuns.slice(1).map((audit) => (
                    <li key={audit.id} className="py-1">{audit.scope} · {audit.status} · <time dateTime={audit.startedAt}>{timestamp(audit.startedAt)}</time></li>
                  ))}
                </ul>
              )}
            </>
          ) : <p className="text-xs text-ink-muted">No recorded audits.</p>}
        </div>
      </section>
    </div>
  );
}

const INVENTORY_CHOICES = [
  ['family', 'Page family', SEO_FAMILIES],
  ['indexing', 'Indexing status', INDEXING_STATUS_LABELS],
  ['sitemap', 'Sitemap', { included: 'In sitemap', excluded: 'Outside sitemap' }],
  ['canonical', 'Canonical', CANONICAL_LABELS],
  ['google', 'Google evidence', { INDEXED: 'Indexed', NOT_INDEXED: 'Not indexed', UNKNOWN: 'Unknown', PARTIAL: 'Partial' }],
  ['bing', 'Bing evidence', { INDEXED: 'Indexed', NOT_INDEXED: 'Not indexed', UNKNOWN: 'Unknown', PARTIAL: 'Partial' }],
  ['size', 'Page size', INVENTORY_PAGE_SIZES, null],
] as const;

const ISSUE_CHOICES = [
  ['status', 'Status', ISSUE_STATE_LABELS, 'Active'],
  ['severity', 'Severity', Object.fromEntries(Object.keys(SEV_COLOR).map((value) => [value, value]))],
  ['category', 'Category', Object.fromEntries(['content', 'editorial', 'technical', 'structured_data', 'internal_link', 'rodeo_entity', 'image'].map((value) => [value, value.replace('_', ' ')]))],
] as const;

function UrlDetails({ row, onClose }: { row: SeoUrlInventory['rows'][number]; onClose: () => void }) {
  type Related = Extract<Awaited<ReturnType<typeof getRelatedSeoFindingsAction>>, { ok: true }>['rows'];
  const [findings, setFindings] = useState<Related | null>(null);
  const [failed, setFailed] = useState(false);
  const request = useRef<ReturnType<typeof getRelatedSeoFindingsAction> | null>(null);
  useEffect(() => {
    let active = true;
    request.current ??= getRelatedSeoFindingsAction(row.path);
    request.current.then((result) => {
      if (!active) return;
      if (result.ok) setFindings(result.rows);
      else setFailed(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [row.path]);
  const fields = [
    ['Publication', row.publication],
    ['Stored indexing preference', row.policy?.indexing],
    ['Stored following preference', row.policy?.following],
    ['Effective robots', row.policy?.robots],
    ['Policy source', row.policy?.source.replaceAll('-', ' ')],
    ['Restriction reason', row.policy?.explanation ?? row.detail],
    ['Canonical status', CANONICAL_LABELS[row.canonical]],
    ['Canonical target', row.canonicalTarget],
    ['Sitemap', row.sitemap === 'included' ? 'Included' : 'Excluded'],
    /*
      NFR-FINAL-01.02 / A5 — the evidence the service already retrieved.
      `inspectedAt`, `lastCrawlAt` and `pageFetchState` were selected from the
      database, passed to this component and then dropped on the floor, so the
      operator could see a verdict but not when it was gathered or whether the
      provider's own fetch had failed. `evidenceFields` expands the detail rows
      only where there IS evidence, so an uninspected URL shows one honest line
      per provider instead of six rows reading "Unknown".
    */
    ...evidenceFields('Google', row.providerEvidence.google),
    ...evidenceFields('Bing', row.providerEvidence.bing),
  ];
  return (
    <AdminModal isOpen onClose={onClose} title={row.title ?? 'URL details'} subtitle={row.path} maxWidth="md" className="ml-auto h-[85dvh]">
      {(row.publicHref || row.editor) && <div className="flex flex-wrap gap-x-3 text-xs font-semibold">
        {row.publicHref && <Link href={row.publicHref} prefetch={false} target="_blank" rel="noopener noreferrer" className="hover:underline">View Public Page</Link>}
        {row.editor && <Link href={row.editor.href} prefetch={false} className="hover:underline">{row.editor.label}</Link>}
      </div>}
      <dl className="grid grid-cols-[minmax(6rem,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2 text-xs">
        {fields.map(([label, value]) => <React.Fragment key={label}>
          <dt className="font-semibold text-content">{label}</dt><dd className="break-words text-ink-muted">{value ?? 'Unknown'}</dd>
        </React.Fragment>)}
      </dl>
      <section className="mt-4 space-y-2 border-t border-line pt-3 text-xs" aria-label="Related SEO findings">
        <h3 className="font-semibold text-content">Related SEO findings</h3>
        {failed ? <p>Findings could not be loaded.</p> : findings === null ? <p role="status">Loading findings…</p> :
          findings.length === 0 ? <p>No matching findings in your scope.</p> : (
            <ul className="space-y-1">{findings.map((finding) => <li key={finding.id}>
              <Link href={`${ROUTES.ADMIN_SEO}?tab=issues&finding=${encodeURIComponent(finding.id)}`} className="hover:underline">{finding.title}</Link>
              <span className="text-ink-muted"> · {finding.severity} · {finding.status}</span>
            </li>)}</ul>
          )}
      </section>
    </AdminModal>
  );
}

function UrlInventory({ data, filtering, changePage }: { data: SeoUrlInventory; filtering: boolean; changePage: (page: number) => void }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [indexing, setIndexing] = useState<SeoPolicySelection['indexing']>('KEEP');
  const [following, setFollowing] = useState<SeoPolicySelection['following']>('KEEP');
  const [preview, setPreview] = useState<{ input: SeoPolicySelection; rows: SeoPolicyPreview[] } | null>(null);
  const [results, setResults] = useState<SeoPolicyResult[]>([]);
  const [error, setError] = useState('');
  const [detailPath, setDetailPath] = useState<string | null>(null);
  const detailRow = data.rows.find((row) => row.path === detailPath);
  const [pending, startTransition] = useTransition();
  const eligible = data.rows.filter((row) => row.editable).map((row) => row.path);
  const allSelected = selected.length === Math.min(25, eligible.length);
  const clearPreview = () => { setPreview(null); setResults([]); setError(''); };
  const select = (paths: string[]) => { setSelected(paths); clearPreview(); };
  const loadPreview = () => startTransition(async () => {
    clearPreview();
    const input = { paths: selected, indexing, following };
    const response = await previewSeoPolicyAction(input);
    if (response.ok) setPreview({ input, rows: response.rows });
    else setError(response.error);
  });
  const apply = () => startTransition(async () => {
    if (!preview || filtering) return;
    const confirmations = preview.rows.flatMap(({ path, token }) => token ? [[path, token] as [string, string]] : []);
    const response = await applySeoPolicyAction(preview.input, confirmations);
    if (response.ok) {
      setPreview(null);
      setSelected([]);
      setResults(response.rows);
      router.refresh();
    } else setError(response.error);
  });
  return (
    <section className="space-y-3" aria-label="URL Inventory results" aria-busy={filtering}>
      {eligible.length > 0 && <div className="flex flex-wrap items-end gap-3 rounded-md border border-line bg-surface-raised p-3 text-xs text-content">
        <label className="grid gap-1">Indexing
          <select disabled={pending || filtering} value={indexing} onChange={(e) => { setIndexing(e.target.value as SeoPolicySelection['indexing']); clearPreview(); }} className="rounded border border-line bg-surface-raised p-2">
            <option value="KEEP">Keep current</option><option value="AUTO">Automatic</option><option value="INDEX">Index</option><option value="NOINDEX">Noindex</option>
          </select>
        </label>
        <label className="grid gap-1">Following
          <select disabled={pending || filtering} value={following} onChange={(e) => { setFollowing(e.target.value as SeoPolicySelection['following']); clearPreview(); }} className="rounded border border-line bg-surface-raised p-2">
            <option value="KEEP">Keep current</option><option value="AUTO">Automatic</option><option value="FOLLOW">Follow</option><option value="NOFOLLOW">Nofollow</option>
          </select>
        </label>
        <button type="button" onClick={loadPreview} disabled={pending || filtering || !selected.length || (indexing === 'KEEP' && following === 'KEEP')} className="rounded border border-line px-3 py-2 font-semibold disabled:opacity-50">Preview changes ({selected.length})</button>
      </div>}
      {error && <p role="alert" className="text-sm text-content">{error}</p>}
      {preview && <section className="space-y-2 rounded-md border border-line bg-surface-raised p-4 text-xs text-content" aria-label="Confirm policy changes">
        <h3 className="font-semibold">Confirm policy changes</h3>
        <p>Indexing: {preview.input.indexing} · Following: {preview.input.following}</p>
        <ul className="space-y-1">
          {preview.rows.map((row) => <li key={row.path}><strong className="break-all">{row.path}</strong>{row.before && <span> · {row.before} → {row.after} · Sitemap: {row.sitemapBefore ? 'included' : 'excluded'} → {row.sitemapAfter ? 'included' : 'excluded'}</span>}{row.message && <span> · {row.message}</span>}</li>)}
        </ul>
        <button type="button" disabled={pending || filtering || !preview.rows.some((row) => row.token)} onClick={apply} className="rounded bg-[#0F1115] px-3 py-2 font-semibold text-[#D4A757] disabled:opacity-50">Confirm and apply</button>
        <button type="button" disabled={pending || filtering} onClick={clearPreview} className="ml-2 px-2 py-2 hover:underline">Cancel</button>
      </section>}
      {results.length > 0 && <section className="rounded-md border border-line bg-surface-raised p-4 text-xs text-content" aria-live="polite">
        <h3 className="mb-2 font-semibold">Execution results</h3>
        <ul>{results.map((row) => <li key={row.path} className="break-all">{row.path} · <strong className="capitalize">{row.status}</strong> · {row.message}</li>)}</ul>
      </section>}
      <div className="overflow-x-auto rounded-md border border-line bg-surface-raised">
        <table className="w-full text-left text-xs text-content">
          <thead className="bg-surface-sunken"><tr>{eligible.length > 0 && <th scope="col" className="px-3 py-2"><input type="checkbox" aria-label="Select up to 25 editable URLs on this page" checked={allSelected} disabled={pending || filtering} onChange={(e) => select(e.target.checked ? eligible.slice(0, 25) : [])} /></th>}{['Page', 'Family', 'Indexing', 'Sitemap', 'Canonical'].map((label) => <th key={label} scope="col" className="px-3 py-2">{label}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {data.rows.length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-ink-muted">No URLs match these filters.</td></tr>}
            {data.rows.map((row) => (
              <tr key={row.path}>
                {eligible.length > 0 && <td className="px-3 py-2">{row.editable && <input type="checkbox" aria-label={`Select ${row.path}`} disabled={pending || filtering || (selected.length >= 25 && !selected.includes(row.path))} checked={selected.includes(row.path)} onChange={(e) => select(e.target.checked ? [...selected, row.path] : selected.filter((path) => path !== row.path))} />}</td>}
                <th scope="row" className="px-3 py-2 font-normal">
                  {row.title && <strong className="block">{row.title}</strong>}
                  <span className="break-all font-mono text-ink-muted">{row.path}</span>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                    <button type="button" aria-label={`Details for ${row.path}`} disabled={filtering} onClick={() => setDetailPath(row.path)} className="font-semibold hover:underline disabled:opacity-40">Details</button>
                    {row.publicHref && <Link href={row.publicHref} prefetch={false} target="_blank" rel="noopener noreferrer" className="hover:underline">View Public Page</Link>}
                    {row.editor && <Link href={row.editor.href} prefetch={false} className="hover:underline">{row.editor.label}</Link>}
                  </div>
                </th>
                <td className="px-3 py-2">{SEO_FAMILIES[row.family]}</td>
                <td className="px-3 py-2">{INDEXING_STATUS_LABELS[row.indexing]}</td>
                <td className="px-3 py-2">{row.sitemap === 'included' ? 'Included' : 'Excluded'}</td>
                <td className="px-3 py-2">{row.canonical ? CANONICAL_LABELS[row.canonical] : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.totalPages > 1 && <nav aria-label="Inventory pages" className="flex items-center gap-3 text-xs text-content">
        <button type="button" disabled={filtering || data.page === 1} className="rounded border border-line px-2 py-1 disabled:opacity-40" onClick={() => changePage(data.page - 1)}>Previous</button>
        <span>Page {data.page} of {data.totalPages}</span>
        <button type="button" disabled={filtering || data.page === data.totalPages} className="rounded border border-line px-2 py-1 disabled:opacity-40" onClick={() => changePage(data.page + 1)}>Next</button>
      </nav>}
      {detailRow && <UrlDetails key={detailRow.path} row={detailRow} onClose={() => setDetailPath(null)} />}
    </section>
  );
}

export const AdminSEOPage: React.FC<Props> = ({ tab, query, dashboard, overview, inventory, engines, setup, linkOverview, monitoring, findings, filters, rules, thresholds, indexingPolicy, canEditLandings, canRun, canManage, canConfig }) => {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const flash = (m: string) => { setNotice(m); setTimeout(() => setNotice(null), 7000); };
  const [selId, setSelId] = useState<string | null>(findings?.rows[0]?.id ?? null);
  const selected = findings?.rows.find((f) => f.id === selId) ?? findings?.rows[0] ?? null;

  const run = (p: Promise<{ ok: boolean; error?: string }>, ok: string) =>
    startTransition(async () => { const r = await p; flash(r.ok ? ok : r.error || 'Error'); if (r.ok) router.refresh(); });
  const controls = useCmsUrlFilters(ROUTES.ADMIN_SEO, query, tab === 'issues' ? ['page', 'finding'] : ['page']);
  const runAudit = () => startTransition(async () => {
    const r = await runSeoAuditAction({ kind: 'full' });
    flash(r.ok ? `Audit complete: ${r.total} findings (${r.created} new, ${r.reopened} reopened, ${r.resolved} resolved).` : r.error || 'Audit failed');
    if (r.ok) router.refresh();
  });

  const [note, setNote] = useState('');
  const [thr, setThr] = useState(thresholds);
  const [minArticles, setMinArticles] = useState(indexingPolicy?.minPublishedArticles ?? DEFAULT_INDEXING_POLICY_CONFIG.minPublishedArticles);

  return (
    <div className="space-y-6">
      <AdminPageHeader title="SEO Intelligence" description="Database-backed, deterministic SEO auditing of real CMS content. Findings are explainable diagnostics and recommendations — they do not block publishing."
        actions={(
          <div className="flex items-center gap-2">
            {canEditLandings && <Link href={ROUTES.ADMIN_LANDING_SEO} className="px-3.5 py-1.5 text-xs font-sans font-semibold text-stone-800 bg-white border border-stone-300 hover:bg-stone-50 rounded-xs">Landing SEO &amp; FAQ &rarr;</Link>}
            {canRun && <button onClick={runAudit} disabled={pending} className="px-3.5 py-1.5 bg-[#0F1115] text-[#D4A757] text-xs font-semibold uppercase tracking-wider rounded-xs disabled:opacity-50">{pending ? 'Running…' : 'Run full audit'}</button>}
          </div>
        )}
      />
      {notice && <div role="status" aria-live="polite" className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xs">{notice}</div>}
      {dashboard?.scopedToOwn && <div className="p-2 bg-sky-50 border border-sky-200 text-sky-800 text-xs rounded-xs">Findings are limited to your own articles.</div>}
      <AdminTabs tabs={[
        { id: 'overview', label: 'Overview' },
        { id: 'inventory', label: 'URL Inventory' },
        { id: 'issues', label: 'Issues', count: dashboard?.activeIssues },
        { id: 'engines', label: 'Search Engines' },
        { id: 'linking', label: 'Internal Linking' },
        { id: 'monitoring', label: 'Monitoring', count: monitoring?.totals.unacknowledgedAlerts || undefined },
        { id: 'rules', label: 'Rules' },
        { id: 'settings', label: 'Settings' },
      ]} activeTab={tab} onChange={(next) => router.push(`${ROUTES.ADMIN_SEO}?tab=${next}`)} />

      {tab === 'overview' && overview && dashboard && <Overview overview={overview} dashboard={dashboard} findings={findings?.rows ?? []} />}
      {tab === 'inventory' && inventory && (
        <section className="space-y-3" aria-label="URL Inventory">
          <CmsUrlFilters controls={controls} choices={INVENTORY_CHOICES} searchLabel="Title or URL path" count={inventory.total ? `${(inventory.page - 1) * inventory.pageSize + 1}–${(inventory.page - 1) * inventory.pageSize + inventory.rows.length} of ${inventory.total} matching URLs` : '0 matching URLs'} />
          <UrlInventory key={`${query}:${controls.revision}`} data={inventory} filtering={controls.filtering} changePage={controls.page} />
        </section>
      )}
      {tab === 'engines' && engines && <SearchEnginesWorkspaceView data={engines} canConfig={canConfig} canRun={canRun} canManage={canManage} />}
      {tab === 'linking' && linkOverview && <InternalLinkingWorkspace overview={linkOverview} canRun={canRun} canManage={canManage} />}
      {tab === 'monitoring' && monitoring && <SeoMonitoringWorkspace overview={monitoring} />}

      {tab === 'issues' && findings && (
        <div className="space-y-3">
          {filters.findingId && <Link href={`${ROUTES.ADMIN_SEO}?tab=issues`} className="text-xs text-[#8B5E3C] hover:underline">All issues</Link>}
          <CmsUrlFilters controls={controls} choices={ISSUE_CHOICES} searchLabel="Search findings" count={`${findings.total} matching findings`} />

          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label="Issue summaries">
            <div className="rounded-sm border border-line bg-surface-raised p-3 sm:col-span-2">
              <h2 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-ink-muted">Severity summary</h2>
              <div className="flex flex-wrap gap-2">{findings.severitySummary.map((item) => <Link key={item.severity} href={`${ROUTES.ADMIN_SEO}?${new URLSearchParams({ tab: 'issues', severity: item.severity })}`} className={`rounded border px-2 py-1 text-[10px] ${SEV_COLOR[item.severity] ?? ''}`}>{item.severity}: {item.findings} finding{item.findings === 1 ? '' : 's'} · {item.resources} resource{item.resources === 1 ? '' : 's'}</Link>)}</div>
            </div>
            <div className="rounded-sm border border-line bg-surface-raised p-3 sm:col-span-2">
              <h2 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-ink-muted">Category summary</h2>
              <div className="flex flex-wrap gap-2">{findings.categorySummary.map((item) => <Link key={item.category} href={`${ROUTES.ADMIN_SEO}?${new URLSearchParams({ tab: 'issues', category: item.category })}`} className="rounded border border-line px-2 py-1 text-[10px] text-content hover:border-[#D4A757]">{item.category.replace('_', ' ')}: {item.findings} · {item.resources} resources</Link>)}</div>
            </div>
          </div>

          {findings.groups.length > 0 && <details className="rounded-sm border border-line bg-surface-raised p-3" open>
            <summary className="cursor-pointer text-xs font-bold text-content">Grouped findings ({findings.groups.length} rules)</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{findings.groups.map((group) => <Link key={group.ruleCode} href={`${ROUTES.ADMIN_SEO}?${new URLSearchParams({ tab: 'issues', finding: group.sampleFindingId })}`} className="rounded border border-line p-2 hover:border-[#D4A757]">
              <div className="flex items-center gap-2"><span className={`text-[9px] font-mono rounded border px-1 ${SEV_COLOR[group.severity] ?? ''}`}>{group.severity}</span><span className="text-[9px] uppercase text-ink-muted">{FIX_CLASS_LABELS[group.fix]}</span></div>
              <div className="mt-1 text-xs font-semibold text-content">{group.title}</div><div className="text-[10px] text-ink-muted">{group.findings} findings across {group.resources} resources</div>
            </Link>)}</div>
          </details>}

          <div aria-busy={controls.filtering} className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 bg-white border border-stone-200 rounded-sm overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead><tr className="bg-stone-50 border-b border-stone-200 text-stone-600 uppercase text-[10px]"><th className="py-2 px-3">Sev</th><th className="py-2 px-3">Finding</th><th className="py-2 px-3">Category</th><th className="py-2 px-3">Status</th></tr></thead>
                <tbody className="divide-y divide-stone-100">
                  {findings.rows.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-ink-muted">No findings match. {dashboard?.recentRuns.length ? '' : 'Run an audit first.'}</td></tr>}
                  {findings.rows.map((f) => (
                    <tr key={f.id} onClick={() => { setSelId(f.id); setNote(''); }} className={`cursor-pointer hover:bg-stone-50 ${selected?.id === f.id ? 'bg-amber-50/40' : ''}`}>
                      <td className="py-2 px-3"><span className={`text-[9px] font-mono px-1 rounded border ${SEV_COLOR[f.severity] || ''}`}>{f.severity}</span></td>
                      <td className="py-2 px-3"><button type="button" onClick={() => { setSelId(f.id); setNote(''); }} aria-pressed={selected?.id === f.id} className="block text-left font-semibold text-stone-800 hover:underline">{f.title}</button><div className="text-ink-muted truncate max-w-[280px]">{f.evidence}</div></td>
                      <td className="py-2 px-3 text-ink-muted capitalize">{f.category.replace('_', ' ')}</td>
                      <td className="py-2 px-3 text-ink-muted">{ISSUE_STATE_LABELS[f.state]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {findings.totalPages > 1 && (
                <div className="flex items-center justify-between text-xs p-2 border-t border-stone-100">
                  <button disabled={controls.filtering || findings.page <= 1} onClick={() => controls.page(findings.page - 1)} className="px-2 py-1 border border-stone-300 rounded-xs disabled:opacity-40">← Prev</button>
                  <span className="text-ink-muted">Page {findings.page}/{findings.totalPages}</span>
                  <button disabled={controls.filtering || findings.page >= findings.totalPages} onClick={() => controls.page(findings.page + 1)} className="px-2 py-1 border border-stone-300 rounded-xs disabled:opacity-40">Next →</button>
                </div>
              )}
            </div>

            <div className="lg:col-span-5">
              {!selected ? <div className="bg-white border border-stone-200 rounded-sm p-6 text-center text-ink-muted text-xs">Select a finding to inspect its evidence and remediation.</div> : (
                <div className="bg-white border border-stone-200 rounded-sm p-4 space-y-3 sticky top-20 text-xs">
                  <div className="flex items-center gap-2"><span className={`text-[9px] font-mono px-1 rounded border ${SEV_COLOR[selected.severity] || ''}`}>{selected.severity}</span><span className="text-[10px] font-mono text-ink-muted">{KIND_LABEL[selected.kind] || selected.kind}</span><span className="font-mono text-[10px] text-ink-muted ml-auto">{selected.ruleCode}</span></div>
                  <h2 className="font-bold text-sm text-stone-900">{selected.title}</h2>
                  <div className="flex flex-wrap items-center gap-2"><span className="rounded border border-line px-1.5 py-0.5 text-[10px] font-semibold">{FIX_CLASS_LABELS[selected.fix]}</span><span className="text-[10px] text-ink-muted">{ISSUE_STATE_LABELS[selected.state]}</span></div>
                  <div><div className="text-[10px] font-mono uppercase text-ink-muted">Affected resource</div><p className="font-semibold text-content">{selected.entityTitle ?? 'Untitled resource'}</p><p className="text-[10px] text-ink-muted">{selected.entityType}{selected.entityId ? ` · ${selected.entityId}` : ''}</p></div>
                  <div><div className="text-[10px] font-mono uppercase text-ink-muted">Evidence</div><p className="text-stone-700">{selected.evidence}</p></div>
                  {selected.evidenceStale && <div className="rounded border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900">This provider evidence is stale. Synchronize the selected provider before treating this finding as current.</div>}
                  <div><div className="text-[10px] font-mono uppercase text-ink-muted">Root cause</div><p className="text-stone-700">{selected.rootCause}</p></div>
                  <div><div className="text-[10px] font-mono uppercase text-ink-muted">SEO impact</div><p className="text-stone-700">{selected.impact}</p></div>
                  {selected.recommendation && <div><div className="text-[10px] font-mono uppercase text-ink-muted">Recommended action</div><p className="text-stone-700">{selected.recommendation}</p></div>}
                  {selected.affectedUrl && <div><div className="text-[10px] font-mono uppercase text-ink-muted">Affected</div><a href={selected.affectedUrl} target="_blank" rel="noreferrer" className="text-[#8B5E3C] hover:underline font-mono break-all">{selected.affectedUrl}</a></div>}
                  <div className="text-[10px] text-ink-muted">First seen {timestamp(selected.firstSeenAt)} · last seen {timestamp(selected.lastSeenAt)}</div>
                  {selected.resolutionNote && <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xs p-2">{selected.resolutionNote}</div>}
                  {selected.actions.length > 0 && <div><div className="mb-1 text-[10px] font-mono uppercase text-ink-muted">Contextual actions</div><div className="flex flex-wrap gap-2">{selected.actions.map((action) => <Link key={action.kind} href={action.href} prefetch={false} target={action.kind === 'VIEW_PUBLIC_PAGE' ? '_blank' : undefined} rel={action.kind === 'VIEW_PUBLIC_PAGE' ? 'noopener noreferrer' : undefined} className={`rounded-xs px-2 py-1 text-[10px] font-semibold ${action.kind === 'DIRECT_FIX_INDEXING' ? 'bg-[#0F1115] text-[#D4A757]' : 'border border-stone-300 text-content'}`}>{action.label}</Link>)}</div></div>}
                  <details className="border-t border-stone-100 pt-2"><summary className="cursor-pointer text-[10px] font-mono uppercase text-ink-muted">Detection &amp; resolution history ({selected.history.length || 1})</summary><ol className="mt-2 space-y-1 text-[10px] text-ink-muted">{selected.history.length ? selected.history.map((entry, index) => <li key={`${entry.at}-${index}`}><span className="font-semibold text-content">{HISTORY_EVENT_LABELS[entry.event]}</span> · {timestamp(entry.at)}{entry.note ? ` — ${entry.note}` : ''}</li>) : <li>Detected · {timestamp(selected.firstSeenAt)}</li>}</ol></details>

                  {canManage ? (
                    <div className="space-y-2 pt-2 border-t border-stone-100">
                      <textarea aria-label="Resolution note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Resolution / note (optional)…" rows={2} className="w-full p-2 bg-stone-50 border border-stone-200 rounded-xs" />
                      <div className="flex flex-wrap gap-2">
                        <button onClick={() => run(updateFindingAction(selected.id, { status: 'IN_PROGRESS', resolutionNote: note || undefined }), 'Marked in progress.')} className="px-2 py-1 border border-stone-300 rounded-xs">In progress</button>
                        <button onClick={() => run(updateFindingAction(selected.id, { status: 'RESOLVED', resolutionNote: note || undefined }), 'Marked resolved (manual).')} className="px-2 py-1 bg-emerald-700 text-white rounded-xs">Mark resolved</button>
                        <button onClick={() => run(updateFindingAction(selected.id, { status: 'IGNORED', resolutionNote: note || undefined }), 'Dismissed (accepted risk).')} className="px-2 py-1 border border-stone-300 rounded-xs">Dismiss</button>
                        {canRun && !selected.ruleCode.startsWith('EXT_') && <button onClick={() => run(recheckFindingAction(selected.id), 'Re-checked (verified).')} className="px-2 py-1 bg-[#0F1115] text-[#D4A757] rounded-xs ml-auto">Recheck</button>}
                      </div>
                      <p className="text-[10px] text-ink-muted">Manual status is recorded separately from verified technical resolution. A re-audit (Recheck) reconciles the finding against current data.</p>
                    </div>
                  ) : <p className="text-[11px] text-ink-muted pt-2 border-t border-stone-100">You have read-only access to this finding.</p>}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'settings' && (
        <div className="space-y-4">
          {setup && <SearchEngineSetupPanel setup={setup} />}
        </div>
      )}
      {tab === 'settings' && thr && (
        <div className="space-y-4">
          <div className="bg-white border border-stone-200 rounded-sm p-4 space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-stone-700">Editorial thresholds (guidance)</h2>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                {([['seoTitleMin', 'Title min'], ['seoTitleMax', 'Title max'], ['metaDescMin', 'Desc min'], ['metaDescMax', 'Desc max'], ['minBodyWords', 'Min body words']] as const).map(([k, label]) => (
                  <div key={k}><label htmlFor={`seo-threshold-${k}`} className="block text-[10px] font-mono uppercase text-ink-muted mb-1">{label}</label><input id={`seo-threshold-${k}`} type="number" disabled={!canConfig} value={thr[k]} onChange={(e) => setThr({ ...thr, [k]: Number(e.target.value) })} className="w-full p-2 bg-stone-50 border border-stone-200 rounded-xs" /></div>
                ))}
              </div>
              {canConfig && <button onClick={() => run(updateSeoThresholdsAction(thr), 'Thresholds saved.')} disabled={pending} className="px-3 py-1.5 bg-[#0F1115] text-[#D4A757] text-xs font-semibold rounded-xs disabled:opacity-50">Save thresholds</button>}
              <p className="text-[10px] text-ink-muted">Length checks are internal editorial guidance, not Google indexing rules.</p>
          </div>
          <div className="bg-white border border-stone-200 rounded-sm p-4 space-y-3" data-testid="indexing-policy-config">
              <h2 className="text-xs font-bold uppercase tracking-wider text-stone-700">Automatic indexing eligibility</h2>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                <div>
                  <label htmlFor="seo-min-published-articles" className="block text-[10px] font-mono uppercase text-ink-muted mb-1">Min published articles</label>
                  <input
                    id="seo-min-published-articles"
                    type="number"
                    disabled={!canConfig}
                    min={MIN_PUBLISHED_ARTICLES_RANGE.min}
                    max={MIN_PUBLISHED_ARTICLES_RANGE.max}
                    value={minArticles}
                    onChange={(e) => setMinArticles(Number(e.target.value))}
                    className="w-full p-2 bg-stone-50 border border-stone-200 rounded-xs"
                  />
                </div>
              </div>
              {canConfig && <button
                onClick={() => run(updateIndexingPolicyConfigAction({ minPublishedArticles: minArticles }), 'Indexing eligibility saved.')}
                disabled={pending}
                className="px-3 py-1.5 bg-[#0F1115] text-[#D4A757] text-xs font-semibold rounded-xs disabled:opacity-50"
              >
                Save eligibility
              </button>}
              <p className="text-[10px] text-ink-muted">
                How many published articles an archive needs before it is indexed automatically
                (default {DEFAULT_INDEXING_POLICY_CONFIG.minPublishedArticles}). An editor-written intro or guide also qualifies, and the
                floor of at least one published article is fixed: an archive listing nothing is never
                indexed. A page set to INDEX in its own editor overrides this threshold; a mandatory
                restriction still cannot be overridden.
              </p>
          </div>
        </div>
      )}
      {tab === 'rules' && (
          <div className="bg-white border border-stone-200 rounded-sm overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead><tr className="bg-stone-50 border-b border-stone-200 text-stone-600 uppercase text-[10px]"><th className="py-2 px-3">Rule</th><th className="py-2 px-3">Category</th><th className="py-2 px-3">Severity</th><th className="py-2 px-3 text-right">Enabled</th></tr></thead>
              <tbody className="divide-y divide-stone-100">
                {rules.map((r) => (
                  <tr key={r.code} className="hover:bg-stone-50/60">
                    <td className="py-2 px-3"><div className="font-semibold text-stone-800">{r.title || r.code}</div><div className="text-ink-muted font-mono text-[10px]">{r.code}</div></td>
                    <td className="py-2 px-3 text-ink-muted capitalize">{r.category.replace('_', ' ')}</td>
                    <td className="py-2 px-3"><span className={`text-[9px] font-mono px-1 rounded border ${SEV_COLOR[r.severity] || ''}`}>{r.severity}</span></td>
                    <td className="py-2 px-3 text-right">{canConfig ? <input type="checkbox" aria-label={`Enable rule ${r.title || r.code}`} checked={r.enabled} onChange={(e) => run(setRuleEnabledAction(r.code, e.target.checked), 'Rule updated.')} /> : <span className="text-ink-muted">{r.enabled ? 'on' : 'off'}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
      )}
    </div>
  );
};

export default AdminSEOPage;
