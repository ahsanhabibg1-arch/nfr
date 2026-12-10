'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ROUTES } from '../../config/routes';
import {
  runLinkAnalysisAction, getLinkInventoryAction, listLinkRecommendationsAction,
  inspectUrlLinksAction, decideRecommendationAction, verifyRecommendationLinkAction,
  getContentIntelligenceAction, getLinkDiagnosticsAction,
} from '../../app/admin/internal-linking-actions';
import type { getLinkOverview, getLinkInventory, listLinkRecommendations, inspectUrlLinks, getContentIntelligence, getLinkDiagnostics } from '../../lib/cms/internalLinkingService';

/**
 * SEO-INT-08 §13 — Internal Linking & Content Intelligence workspace.
 *
 * Lives inside the existing SEO Intelligence screen as one more tab; it is not
 * a separate SEO product. Only the cheap Overview aggregates are server-rendered
 * with the page. Every heavier section (the paginated graph, the recommendation
 * queue, clusters, gaps, quality) is fetched by a server action the first time
 * its section is opened, so opening SEO Intelligence never runs an analysis.
 *
 * Nothing here is a placeholder: every number shown is a value computed from
 * the stored graph or the existing audit inventory.
 */

export type LinkOverview = Awaited<ReturnType<typeof getLinkOverview>>;
type InventoryData = Awaited<ReturnType<typeof getLinkInventory>>;
type RecommendationData = Awaited<ReturnType<typeof listLinkRecommendations>>;
type Inspection = Awaited<ReturnType<typeof inspectUrlLinks>>;
type Intelligence = Awaited<ReturnType<typeof getContentIntelligence>>;
type Diagnostics = Awaited<ReturnType<typeof getLinkDiagnostics>>;

interface Props {
  overview: LinkOverview;
  /** `seo.audit.run` — analysis and link verification. */
  canRun: boolean;
  /** `seo.finding.manage` — accepting or rejecting a recommendation. */
  canManage: boolean;
}

type Section = 'overview' | 'inventory' | 'opportunities' | 'clusters' | 'gaps';

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'inventory', label: 'Link Inventory' },
  { id: 'opportunities', label: 'Linking Opportunities' },
  { id: 'clusters', label: 'Topic Clusters' },
  { id: 'gaps', label: 'Content Gaps & Quality' },
];

const HEALTH_LABELS: Record<string, string> = {
  OK: 'Healthy', BROKEN: 'Broken', REDIRECTED: 'Redirected', UNPUBLISHED: 'Unpublished target',
  PROTECTED: 'Protected target', CANONICAL_CONFLICT: 'Canonical conflict', UNRESOLVED: 'Unresolved',
};
const HEALTH_COLOR: Record<string, string> = {
  OK: 'bg-emerald-50 border-emerald-200 text-emerald-800',
  BROKEN: 'bg-rose-50 border-rose-200 text-rose-800',
  UNPUBLISHED: 'bg-rose-50 border-rose-200 text-rose-800',
  PROTECTED: 'bg-rose-50 border-rose-200 text-rose-800',
  REDIRECTED: 'bg-amber-50 border-amber-200 text-amber-800',
  CANONICAL_CONFLICT: 'bg-amber-50 border-amber-200 text-amber-800',
  UNRESOLVED: 'bg-stone-50 border-stone-200 text-stone-700',
};
const PLACEMENT_LABELS: Record<string, string> = {
  EDITORIAL: 'Editorial (prose)', NAVIGATION: 'Navigation', BREADCRUMB: 'Breadcrumb',
  RELATED: 'Related articles', LISTING: 'Section listing', GLOBAL_BLOCK: 'Global block',
};
const SOURCE_LABELS: Record<string, string> = {
  article: 'Article', landing: 'Landing page', navigation: 'Navigation', global_block: 'Global block',
};
const STATUS_LABELS: Record<string, string> = {
  PROPOSED: 'Proposed', ACCEPTED: 'Accepted (link not yet verified)', REJECTED: 'Rejected',
  INSERTED: 'Inserted and verified', STALE: 'Stale — re-run analysis',
};
const PAGE_SIZES = [25, 50, 100];

const timestamp = (value: string | null) => (value ? `${value.slice(0, 16).replace('T', ' ')} UTC` : '—');

const Tile: React.FC<{ label: string; value: React.ReactNode; hint?: string }> = ({ label, value, hint }) => (
  <div className="rounded-xs border border-line bg-surface p-3">
    <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">{label}</p>
    <p className="mt-1 text-2xl font-bold tabular-nums text-content">{value}</p>
    {hint && <p className="mt-1 text-[11px] text-ink-muted">{hint}</p>}
  </div>
);

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="rounded-xs border border-dashed border-line p-4 text-xs text-ink-muted">{children}</p>
);

const Loading: React.FC = () => (
  <p role="status" aria-live="polite" className="rounded-xs border border-dashed border-line p-4 text-xs text-ink-muted">Loading…</p>
);

/** Instant-apply dropdown: a change filters immediately, with no Apply button. */
const Select: React.FC<{ label: string; value: string; onChange: (v: string) => void; options: [string, string][] }> =
  ({ label, value, onChange, options }) => (
    <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}
        className="rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal text-content">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );

/** Debounced text box, so typing does not fire a request per keystroke. */
function useDebounced(value: string, delay = 350): string {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return out;
}

export const InternalLinkingWorkspace: React.FC<Props> = ({ overview, canRun, canManage }) => {
  const router = useRouter();
  const [section, setSection] = useState<Section>('overview');
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const flash = (m: string) => { setNotice(m); setTimeout(() => setNotice(null), 9000); };

  const runAnalysis = () => startTransition(async () => {
    const r = await runLinkAnalysisAction({ kind: 'full' });
    if (!r.ok) { flash(r.error || 'Link analysis failed.'); return; }
    const t = r.result.totals;
    flash(`Analysis complete: ${r.result.linksUpserted} links recorded, ${r.result.linksRemoved} stale links removed, ${t.opportunities} opportunities, ${t.orphanResources} true orphan(s), ${t.weakContextual} weakly linked.`);
    router.refresh();
  });

  return (
    <section className="space-y-4" aria-label="Internal Linking and Content Intelligence" data-testid="internal-linking-workspace">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-content">Internal Linking &amp; Content Intelligence</h2>
          <p className="mt-1 max-w-3xl text-xs text-ink-muted">
            Discovered from stored CMS content only — no crawling and no external requests. Every link, orphan and
            opportunity below comes from the last analysis run; defects are filed as findings in the Issue Center.
          </p>
        </div>
        {canRun && (
          <button onClick={runAnalysis} disabled={pending}
            className="rounded-xs bg-[#0F1115] px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#D4A757] disabled:opacity-50">
            {pending ? 'Analyzing…' : 'Run link analysis'}
          </button>
        )}
      </header>

      {notice && <div role="status" aria-live="polite" className="rounded-xs border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</div>}

      <nav className="flex flex-wrap gap-1 border-b border-line" aria-label="Internal linking sections">
        {SECTIONS.map((s) => (
          <button key={s.id} onClick={() => setSection(s.id)} aria-current={section === s.id ? 'page' : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-xs font-semibold ${section === s.id ? 'border-[#D4A757] text-content' : 'border-transparent text-ink-muted hover:text-content'}`}>
            {s.label}
          </button>
        ))}
      </nav>

      {section === 'overview' && <OverviewSection overview={overview} />}
      {section === 'inventory' && <InventorySection />}
      {section === 'opportunities' && <OpportunitiesSection canManage={canManage} canRun={canRun} />}
      {section === 'clusters' && <IntelligenceSection view="clusters" />}
      {section === 'gaps' && <IntelligenceSection view="gaps" />}
    </section>
  );
};

/* ───────────────────────────── Overview ───────────────────────────── */

const OverviewSection: React.FC<{ overview: LinkOverview }> = ({ overview }) => {
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setState('loading');
    void getLinkDiagnosticsAction().then((r) => {
      if (r.ok) { setDiag(r.data); setState('idle'); }
      else { setError(r.error || 'Could not load diagnostics.'); setState('error'); }
    });
  };

  const last = overview.lastAnalysis;
  const defects = ['BROKEN', 'UNPUBLISHED', 'PROTECTED'].reduce((n, k) => n + (overview.health[k] ?? 0), 0);

  return (
    <div className="space-y-4">
      {!last && <Empty>No link analysis has been run yet. Run one to populate the graph; nothing below is estimated.</Empty>}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile label="Discovered links" value={overview.discoveredLinks} hint="Every placement, healthy links included" />
        <Tile label="Link defects" value={defects} hint="Broken, unpublished or protected targets" />
        <Tile label="Open opportunities" value={overview.recommendations.PROPOSED ?? 0} hint="Awaiting an editorial decision" />
        <Tile label="Verified insertions" value={overview.recommendations.INSERTED ?? 0} hint="Confirmed present in saved content" />
      </div>

      {last && (
        <div className="rounded-xs border border-line bg-surface p-3 text-xs text-content">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Freshness &amp; coverage</h3>
          <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
            <div><dt className="inline text-ink-muted">Status: </dt><dd className="inline font-semibold">{last.status}</dd></div>
            <div><dt className="inline text-ink-muted">Scope: </dt><dd className="inline font-mono text-[11px]">{last.scope}</dd></div>
            <div><dt className="inline text-ink-muted">Engine: </dt><dd className="inline font-mono text-[11px]">{last.engineVersion}</dd></div>
            <div><dt className="inline text-ink-muted">Started: </dt><dd className="inline tabular-nums">{timestamp(last.startedAt)}</dd></div>
            <div><dt className="inline text-ink-muted">Completed: </dt><dd className="inline tabular-nums">{timestamp(last.completedAt)}</dd></div>
            <div><dt className="inline text-ink-muted">Resources analyzed: </dt><dd className="inline tabular-nums">{last.analyzedResources ?? '—'}</dd></div>
            <div><dt className="inline text-ink-muted">True orphans: </dt><dd className="inline tabular-nums">{last.orphanResources ?? '—'}</dd></div>
            <div><dt className="inline text-ink-muted">Weak contextual: </dt><dd className="inline tabular-nums">{last.weakContextual ?? '—'}</dd></div>
            <div><dt className="inline text-ink-muted">Opportunities: </dt><dd className="inline tabular-nums">{last.opportunities ?? '—'}</dd></div>
          </dl>
          {last.limitations.length > 0 && (
            <>
              <h4 className="mt-3 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Analysis limitations</h4>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-ink-muted">
                {last.limitations.map((l) => <li key={l}>{l}</li>)}
              </ul>
            </>
          )}
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        <Breakdown title="Link health" labels={HEALTH_LABELS} counts={overview.health} />
        <Breakdown title="Placement" labels={PLACEMENT_LABELS} counts={overview.placements} />
      </div>

      <div className="rounded-xs border border-line bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Orphans &amp; anchor quality</h3>
          <button onClick={load} disabled={state === 'loading'}
            className="rounded-xs border border-line px-2.5 py-1 text-[11px] font-semibold text-content hover:border-[#D4A757] disabled:opacity-50">
            {state === 'loading' ? 'Computing…' : diag ? 'Recompute' : 'Compute diagnostics'}
          </button>
        </div>
        <p className="mt-1 text-[11px] text-ink-muted">
          Computed on demand from the stored graph, because it reads the whole graph at once.
          A page reachable through a listing, navigation or a global block is reported as weakly
          linked, never as an orphan.
        </p>
        {state === 'error' && <p className="mt-2 text-xs text-rose-700">{error}</p>}
        {state === 'loading' && <div className="mt-2"><Loading /></div>}
        {diag && (
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <div>
              <h4 className="text-xs font-semibold text-content">True orphans ({diag.orphans.trueOrphans.length})</h4>
              {diag.orphans.trueOrphans.length === 0
                ? <p className="mt-1 text-[11px] text-ink-muted">No published article is unreachable by every internal link.</p>
                : <ul className="mt-1 space-y-1 text-[11px]">{diag.orphans.trueOrphans.map((o) => (
                  <li key={o.id}><Link href={ROUTES.ADMIN_ARTICLE_EDIT(o.id)} className="text-[#8B5E3C] hover:underline">{o.title}</Link> <span className="font-mono text-ink-muted">{o.path}</span></li>
                ))}</ul>}
            </div>
            <div>
              <h4 className="text-xs font-semibold text-content">Weak contextual linking ({diag.orphans.weakContextual.length})</h4>
              {diag.orphans.weakContextual.length === 0
                ? <p className="mt-1 text-[11px] text-ink-muted">Every reachable article also has at least one editorial link.</p>
                : <ul className="mt-1 space-y-1 text-[11px]">{diag.orphans.weakContextual.slice(0, 50).map((o) => (
                  <li key={o.id}>
                    <Link href={ROUTES.ADMIN_ARTICLE_EDIT(o.id)} className="text-[#8B5E3C] hover:underline">{o.title}</Link>{' '}
                    <span className="text-ink-muted">({o.structuralInbound} structural inbound)</span>
                  </li>
                ))}</ul>}
            </div>
            <div className="lg:col-span-2">
              <h4 className="text-xs font-semibold text-content">Anchor issues ({diag.anchors.length})</h4>
              {diag.anchors.length === 0
                ? <p className="mt-1 text-[11px] text-ink-muted">No empty, context-free or over-repeated editorial anchors.</p>
                : <ul className="mt-1 space-y-1 text-[11px]">{diag.anchors.slice(0, 50).map((a, i) => (
                  <li key={`${a.sourcePath}:${a.targetPath}:${i}`}>
                    <span className="font-semibold">{a.kind}</span> — {a.detail}{' '}
                    <span className="font-mono text-ink-muted">{a.sourcePath} → {a.targetPath}</span>
                  </li>
                ))}</ul>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const Breakdown: React.FC<{ title: string; labels: Record<string, string>; counts: Record<string, number> }> = ({ title, labels, counts }) => {
  const rows = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const max = rows.reduce((n, [, v]) => Math.max(n, v), 0) || 1;
  return (
    <div className="rounded-xs border border-line bg-surface p-3">
      <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">{title}</h3>
      {rows.length === 0 ? <p className="mt-2 text-[11px] text-ink-muted">No links recorded yet.</p> : (
        <ul className="mt-2 space-y-1.5">
          {rows.map(([key, value]) => (
            <li key={key} className="grid grid-cols-[10rem_1fr_3rem] items-center gap-2 text-[11px]">
              <span className="text-content">{labels[key] ?? key}</span>
              <span className="h-1.5 rounded bg-surface-sunken"><span className="block h-1.5 rounded bg-[#8B5E3C]" style={{ width: `${Math.round((value / max) * 100)}%` }} /></span>
              <span className="text-right tabular-nums text-ink-muted">{value}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/* ────────────────────────── Link Inventory ────────────────────────── */

const InventorySection: React.FC = () => {
  const [placement, setPlacement] = useState('');
  const [health, setHealth] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [size, setSize] = useState(25);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const q = useDebounced(search);

  const [data, setData] = useState<InventoryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  // Any filter change returns to page 1: page 3 of the previous filter is meaningless.
  const filterKey = `${placement}|${health}|${sourceType}|${q}|${size}`;
  const lastKey = useRef(filterKey);
  useEffect(() => { if (lastKey.current !== filterKey) { lastKey.current = filterKey; setPage(1); } }, [filterKey]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    void getLinkInventoryAction({ placement: placement || undefined, health: health || undefined, sourceType: sourceType || undefined, q: q || undefined, page, size })
      .then((r) => {
        if (!live) return;
        if (r.ok) { setData(r.data); setError(null); } else setError(r.error || 'Could not load the link inventory.');
        setLoading(false);
      });
    return () => { live = false; };
  }, [placement, health, sourceType, q, page, size]);

  const from = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? (data.page - 1) * data.pageSize + data.rows.length : 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3 rounded-xs border border-line bg-surface p-3">
        <Select label="Placement" value={placement} onChange={setPlacement}
          options={[['', 'All placements'], ...Object.entries(PLACEMENT_LABELS)] as [string, string][]} />
        <Select label="Health" value={health} onChange={setHealth}
          options={[['', 'All health states'], ...Object.entries(HEALTH_LABELS)] as [string, string][]} />
        <Select label="Source" value={sourceType} onChange={setSourceType}
          options={[['', 'All sources'], ...Object.entries(SOURCE_LABELS)] as [string, string][]} />
        <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
          Source, target or anchor
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="/articles/…"
            className="w-56 rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal text-content" />
        </label>
        <Select label="Per page" value={String(size)} onChange={(v) => setSize(Number(v))}
          options={PAGE_SIZES.map((n) => [String(n), String(n)]) as [string, string][]} />
        <p className="ml-auto text-[11px] tabular-nums text-ink-muted">
          {data ? (data.total ? `${from}–${to} of ${data.total} links` : '0 matching links') : ''}
        </p>
      </div>

      {error && <p className="rounded-xs border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{error}</p>}
      {loading && !data && <Loading />}
      {data && data.rows.length === 0 && !loading && (
        <Empty>No link matches these filters. If the graph is empty, run a link analysis first.</Empty>
      )}

      {data && data.rows.length > 0 && (
        <div className={`overflow-x-auto rounded-xs border border-line ${loading ? 'opacity-60' : ''}`}>
          <table className="w-full text-left text-xs text-content">
            <thead className="bg-surface-sunken">
              <tr>{['Source', 'Target', 'Placement', 'Anchor', 'Health', ''].map((h, i) => (
                <th key={h || i} scope="col" className="px-3 py-2 font-semibold">{h}</th>
              ))}</tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <React.Fragment key={row.id}>
                  <tr className="border-t border-line align-top">
                    <td className="px-3 py-2">
                      <span className="block font-semibold">{row.sourceTitle ?? SOURCE_LABELS[row.sourceType] ?? row.sourceType}</span>
                      <span className="font-mono text-[10px] text-ink-muted">{row.sourcePath}</span>
                    </td>
                    <td className="px-3 py-2">
                      <span className="block font-semibold">{row.targetTitle ?? '—'}</span>
                      <span className="font-mono text-[10px] text-ink-muted">{row.resolvedPath ?? row.targetPath}</span>
                    </td>
                    <td className="px-3 py-2 text-[11px]">{PLACEMENT_LABELS[row.placement] ?? row.placement}</td>
                    <td className="px-3 py-2 text-[11px]">{row.anchorText || <span className="text-ink-muted">(no anchor text)</span>}</td>
                    <td className="px-3 py-2">
                      <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] ${HEALTH_COLOR[row.health] ?? 'border-line'}`}>
                        {HEALTH_LABELS[row.health] ?? row.health}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button onClick={() => setOpen(open === row.id ? null : row.id)}
                        aria-expanded={open === row.id}
                        className="text-[11px] font-semibold text-[#8B5E3C] hover:underline">
                        {open === row.id ? 'Hide' : 'Details'}
                      </button>
                    </td>
                  </tr>
                  {open === row.id && (
                    <tr className="border-t border-line bg-surface-sunken/40">
                      <td colSpan={6} className="px-3 py-3">
                        <dl className="grid gap-x-6 gap-y-1 text-[11px] sm:grid-cols-2 lg:grid-cols-3">
                          <div><dt className="inline text-ink-muted">Declared href: </dt><dd className="inline font-mono">{row.declaredHref}</dd></div>
                          <div><dt className="inline text-ink-muted">Declared target: </dt><dd className="inline font-mono">{row.targetPath}</dd></div>
                          <div><dt className="inline text-ink-muted">Resolved target: </dt><dd className="inline font-mono">{row.resolvedPath ?? '— (unresolved)'}</dd></div>
                          {row.redirectTo && <div><dt className="inline text-ink-muted">Redirects to: </dt><dd className="inline font-mono">{row.redirectTo}</dd></div>}
                          <div><dt className="inline text-ink-muted">Target publication: </dt><dd className="inline">{row.targetPublication ?? '—'}</dd></div>
                          <div><dt className="inline text-ink-muted">Target indexing: </dt><dd className="inline">{row.targetIndexing ?? '—'}</dd></div>
                          <div><dt className="inline text-ink-muted">Block: </dt><dd className="inline tabular-nums">{row.blockIndex === null ? '—' : row.blockIndex + 1}{row.itemIndex === null ? '' : `, item ${row.itemIndex + 1}`}</dd></div>
                          <div><dt className="inline text-ink-muted">Last seen: </dt><dd className="inline tabular-nums">{timestamp(row.lastSeenAt)}</dd></div>
                        </dl>
                        {row.contextExcerpt && <p className="mt-2 border-l-2 border-line pl-2 text-[11px] italic text-ink-muted">“{row.contextExcerpt}”</p>}
                        <div className="mt-2 flex flex-wrap gap-3 text-[11px]">
                          {row.sourceType === 'article' && (
                            <Link href={ROUTES.ADMIN_ARTICLE_EDIT(row.sourceId)} className="font-semibold text-[#8B5E3C] hover:underline">Open source in the editor →</Link>
                          )}
                          {row.targetType === 'article' && row.targetId && (
                            <Link href={ROUTES.ADMIN_ARTICLE_EDIT(row.targetId)} className="font-semibold text-[#8B5E3C] hover:underline">Open target in the editor →</Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && pages > 1 && (
        <div className="flex items-center justify-between text-[11px]">
          <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading}
            className="rounded-xs border border-line px-2.5 py-1 font-semibold disabled:opacity-40">Previous</button>
          <span className="tabular-nums text-ink-muted">Page {data.page} of {pages}</span>
          <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages || loading}
            className="rounded-xs border border-line px-2.5 py-1 font-semibold disabled:opacity-40">Next</button>
        </div>
      )}

      <UrlInspector />
    </div>
  );
};

/** Inbound/outbound inspection for one URL, reusing the stored graph. */
const UrlInspector: React.FC = () => {
  const [path, setPath] = useState('');
  const [result, setResult] = useState<Inspection | null>(null);
  const [state, setState] = useState<'idle' | 'loading'>('idle');
  const [error, setError] = useState<string | null>(null);

  const inspect = () => {
    if (!path.trim()) return;
    setState('loading');
    void inspectUrlLinksAction(path).then((r) => {
      if (r.ok) { setResult(r.data); setError(null); } else { setResult(null); setError(r.error || 'Could not inspect this URL.'); }
      setState('idle');
    });
  };

  return (
    <div className="rounded-xs border border-line bg-surface p-3">
      <h3 className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Inspect one URL</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input value={path} onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') inspect(); }}
          placeholder="/articles/example-article/"
          className="w-80 rounded-xs border border-line bg-surface px-2 py-1 text-xs text-content" />
        <button onClick={inspect} disabled={state === 'loading' || !path.trim()}
          className="rounded-xs border border-line px-2.5 py-1 text-[11px] font-semibold text-content hover:border-[#D4A757] disabled:opacity-50">
          {state === 'loading' ? 'Inspecting…' : 'Inspect'}
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-rose-700">{error}</p>}
      {result && (
        <div className="mt-3 grid gap-3 lg:grid-cols-2 text-[11px]">
          <div>
            <h4 className="text-xs font-semibold text-content">Outbound ({result.outbound.length})</h4>
            {result.outbound.length === 0 ? <p className="mt-1 text-ink-muted">No outbound link recorded from this path.</p> : (
              <ul className="mt-1 space-y-1">{result.outbound.map((l) => (
                <li key={l.id}><span className="font-mono">{l.resolvedPath ?? l.targetPath}</span> — {PLACEMENT_LABELS[l.placement] ?? l.placement}, {HEALTH_LABELS[l.health] ?? l.health}</li>
              ))}</ul>
            )}
          </div>
          <div>
            <h4 className="text-xs font-semibold text-content">Inbound ({result.inbound.length})</h4>
            {result.inbound.length === 0 ? <p className="mt-1 text-ink-muted">Nothing links to this path in the stored graph.</p> : (
              <ul className="mt-1 space-y-1">{result.inbound.map((l) => (
                <li key={l.id}><span className="font-mono">{l.sourcePath}</span> — {PLACEMENT_LABELS[l.placement] ?? l.placement}{l.anchorText ? `, “${l.anchorText}”` : ''}</li>
              ))}</ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/* ───────────────────── Linking Opportunities ───────────────────── */

const OpportunitiesSection: React.FC<{ canManage: boolean; canRun: boolean }> = ({ canManage, canRun }) => {
  const [status, setStatus] = useState('PROPOSED');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<RecommendationData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reload, setReload] = useState(0);

  const filterKey = `${status}|${q}`;
  const lastKey = useRef(filterKey);
  useEffect(() => { if (lastKey.current !== filterKey) { lastKey.current = filterKey; setPage(1); } }, [filterKey]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    void listLinkRecommendationsAction({ status: status || undefined, q: q || undefined, page, size: 25 }).then((r) => {
      if (!live) return;
      if (r.ok) { setData(r.data); setError(null); } else setError(r.error || 'Could not load recommendations.');
      setLoading(false);
    });
    return () => { live = false; };
  }, [status, q, page, reload]);

  const act = useCallback(async (id: string, fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) => {
    setBusy(id);
    const r = await fn();
    setBusy(null);
    setNotice(r.ok ? ok : r.error || 'Action failed.');
    if (r.ok) setReload((n) => n + 1);
  }, []);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-3">
      <p className="rounded-xs border border-line bg-surface p-3 text-[11px] text-ink-muted">
        Accepting a recommendation records the decision only. The link itself is added in the article
        editor — the editor is the single place article content is written — and <strong>Verify link</strong> then
        re-reads the saved body and marks it inserted only if a real link to the target is present.
        A suggestion whose source article changed since it was produced is refused as stale.
      </p>

      <div className="flex flex-wrap items-end gap-3 rounded-xs border border-line bg-surface p-3">
        <Select label="Status" value={status} onChange={setStatus}
          options={[['', 'All statuses'], ...Object.entries(STATUS_LABELS)] as [string, string][]} />
        <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
          Source, target or anchor
          <input value={search} onChange={(e) => setSearch(e.target.value)}
            className="w-56 rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal text-content" />
        </label>
        <p className="ml-auto text-[11px] tabular-nums text-ink-muted">{data ? `${data.total} recommendation${data.total === 1 ? '' : 's'}` : ''}</p>
      </div>

      {notice && <div role="status" aria-live="polite" className="rounded-xs border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</div>}
      {error && <p className="rounded-xs border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{error}</p>}
      {loading && !data && <Loading />}
      {data && data.rows.length === 0 && !loading && (
        <Empty>No recommendation matches these filters. Opportunities are produced by a link analysis run.</Empty>
      )}

      <ul className={`space-y-2 ${loading ? 'opacity-60' : ''}`}>
        {(data?.rows ?? []).map((row) => (
          <li key={row.id} className="rounded-xs border border-line bg-surface p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-content">
                  <span className="font-mono text-[11px]">{row.sourcePath}</span> → <span className="font-mono text-[11px]">{row.targetPath}</span>
                </p>
                <p className="mt-0.5 text-[11px] text-ink-muted">{row.reason}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="rounded border border-line px-1.5 py-0.5 text-[10px] text-content">{STATUS_LABELS[row.status] ?? row.status}</span>
                <span className="rounded border border-line px-1.5 py-0.5 text-[10px] tabular-nums text-ink-muted">score {row.score}</span>
              </div>
            </div>

            <p className="mt-2 text-[11px] text-content">
              Suggested anchor: <span className="font-semibold">“{row.suggestedAnchor}”</span>
              {row.blockIndex !== null && <span className="text-ink-muted"> · suggested near block {row.blockIndex + 1}</span>}
            </p>
            {row.signals.length > 0 && (
              <ul className="mt-1 flex flex-wrap gap-1">
                {row.signals.map((s) => (
                  <li key={s.key} className="rounded border border-line px-1.5 py-0.5 text-[10px] text-ink-muted">{s.label} +{s.points}</li>
                ))}
              </ul>
            )}
            {row.decisionNote && <p className="mt-1 text-[11px] text-ink-muted">Note: {row.decisionNote}</p>}
            {row.verifiedAt && <p className="mt-1 text-[11px] text-emerald-700">Verified in saved content at {timestamp(row.verifiedAt)}.</p>}

            <div className="mt-2 flex flex-wrap items-center gap-2">
              {row.sourceType === 'article' && (
                <Link href={ROUTES.ADMIN_ARTICLE_EDIT(row.sourceId)} className="text-[11px] font-semibold text-[#8B5E3C] hover:underline">
                  Open the source article in the editor →
                </Link>
              )}
              {canManage && row.status !== 'INSERTED' && (
                <>
                  <input value={notes[row.id] ?? ''} onChange={(e) => setNotes((n) => ({ ...n, [row.id]: e.target.value }))}
                    placeholder="Decision note (optional)"
                    className="w-56 rounded-xs border border-line bg-surface px-2 py-1 text-[11px] text-content" />
                  <button disabled={busy === row.id}
                    onClick={() => void act(row.id, () => decideRecommendationAction(row.id, 'ACCEPTED', notes[row.id]), 'Accepted. Add the link in the editor, save, then verify it.')}
                    className="rounded-xs border border-line px-2.5 py-1 text-[11px] font-semibold text-content hover:border-[#D4A757] disabled:opacity-50">Accept</button>
                  <button disabled={busy === row.id}
                    onClick={() => void act(row.id, () => decideRecommendationAction(row.id, 'REJECTED', notes[row.id]), 'Rejected. It will not be proposed again.')}
                    className="rounded-xs border border-line px-2.5 py-1 text-[11px] font-semibold text-content hover:border-[#D4A757] disabled:opacity-50">Reject</button>
                </>
              )}
              {canRun && row.sourceType === 'article' && row.status !== 'INSERTED' && (
                <button disabled={busy === row.id}
                  onClick={() => void act(row.id, async () => {
                    const r = await verifyRecommendationLinkAction(row.id);
                    return r.ok ? { ok: true, error: r.message } : r;
                  }, 'Verification finished — see the status above.')}
                  className="rounded-xs border border-line px-2.5 py-1 text-[11px] font-semibold text-content hover:border-[#D4A757] disabled:opacity-50">Verify link</button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {data && pages > 1 && (
        <div className="flex items-center justify-between text-[11px]">
          <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading}
            className="rounded-xs border border-line px-2.5 py-1 font-semibold disabled:opacity-40">Previous</button>
          <span className="tabular-nums text-ink-muted">Page {data.page} of {pages}</span>
          <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages || loading}
            className="rounded-xs border border-line px-2.5 py-1 font-semibold disabled:opacity-40">Next</button>
        </div>
      )}
    </div>
  );
};

/* ──────────────── Clusters / Gaps / Quality (one fetch) ──────────────── */

const IntelligenceSection: React.FC<{ view: 'clusters' | 'gaps' }> = ({ view }) => {
  const [data, setData] = useState<Intelligence | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const search = useDebounced(q).toLowerCase();

  useEffect(() => {
    let live = true;
    void getContentIntelligenceAction().then((r) => {
      if (!live) return;
      if (r.ok) { setData(r.data); setError(null); } else setError(r.error || 'Could not compute content intelligence.');
      setLoading(false);
    });
    return () => { live = false; };
  }, []);

  const clusters = useMemo(
    () => (data?.clusters ?? []).filter((c) => !search || c.title.toLowerCase().includes(search) || c.kind.includes(search)),
    [data, search],
  );
  const gaps = useMemo(
    () => (data?.gaps ?? []).filter((g) => !search || g.subjectTitle.toLowerCase().includes(search) || g.kind.includes(search)),
    [data, search],
  );
  const quality = useMemo(
    () => (data?.quality ?? []).filter((item) => !search || item.title.toLowerCase().includes(search) || item.kind.includes(search)),
    [data, search],
  );

  if (loading) return <Loading />;
  if (error) return <p className="rounded-xs border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{error}</p>;

  return (
    <div className="space-y-3">
      <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
        Filter by title or kind
        <input value={q} onChange={(e) => setQ(e.target.value)}
          className="w-64 rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal text-content" />
      </label>

      {view === 'clusters' && (
        clusters.length === 0 ? <Empty>No topic cluster matches. Clusters are built from category, subcategory, discipline, hub, event and edition membership.</Empty> : (
          <ul className="space-y-2">
            {clusters.map((c) => (
              <li key={`${c.kind}:${c.id}`} className="rounded-xs border border-line bg-surface p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-xs font-semibold text-content">{c.title} <span className="font-normal text-ink-muted">({c.kind})</span></h3>
                  <span className="text-[11px] tabular-nums text-ink-muted">{c.supportingPublished} published · {c.supportingIndexPermitted} index-permitted</span>
                </div>
                <p className="mt-1 text-[11px] text-ink-muted">
                  Pillar: {c.pillarPath ? <span className="font-mono">{c.pillarPath}</span> : 'none that renders publicly'} ·
                  pillar→supporting {c.pillarToSupporting} · supporting→pillar {c.supportingToPillar} · within cluster {c.internalLinks}
                </p>
                {c.weaklyConnected.length > 0 && (
                  <details className="mt-1 text-[11px]">
                    <summary className="cursor-pointer text-[#8B5E3C]">{c.weaklyConnected.length} weakly connected article(s)</summary>
                    <ul className="mt-1 space-y-0.5 pl-3">{c.weaklyConnected.slice(0, 30).map((a) => (
                      <li key={a.id}><Link href={ROUTES.ADMIN_ARTICLE_EDIT(a.id)} className="text-[#8B5E3C] hover:underline">{a.title}</Link></li>
                    ))}</ul>
                  </details>
                )}
                {c.missingSupportingToPillar.length > 0 && (
                  <details className="mt-1 text-[11px]">
                    <summary className="cursor-pointer text-[#8B5E3C]">{c.missingSupportingToPillar.length} article(s) with no link up to the pillar</summary>
                    <ul className="mt-1 space-y-0.5 pl-3">{c.missingSupportingToPillar.slice(0, 30).map((a) => (
                      <li key={a.id}><Link href={ROUTES.ADMIN_ARTICLE_EDIT(a.id)} className="text-[#8B5E3C] hover:underline">{a.title}</Link></li>
                    ))}</ul>
                  </details>
                )}
                {c.crossClusterOpportunities.length > 0 && (
                  <p className="mt-1 text-[11px] text-ink-muted">
                    Shares articles with: {c.crossClusterOpportunities.map((o) => `${o.title} (${o.sharedArticles})`).join(', ')}
                  </p>
                )}
                <p className="mt-1 text-[10px] text-ink-muted">Search demand is not shown: no search-console evidence is connected for this cluster.</p>
              </li>
            ))}
          </ul>
        )
      )}

      {view === 'gaps' && (
        <div className="space-y-4">
          <div>
            <h3 className="text-xs font-semibold text-content">Content gaps ({gaps.length})</h3>
            {gaps.length === 0 ? <p className="mt-1"><Empty>No structural coverage gap or opportunity found.</Empty></p> : (
              <ul className="mt-2 space-y-2">
                {gaps.map((g) => (
                  <li key={`${g.kind}:${g.subjectType}:${g.subjectId}`} className="rounded-xs border border-line bg-surface p-3 text-[11px]">
                    <p className="text-xs font-semibold text-content">
                      {g.subjectTitle} <span className={`ml-1 rounded border px-1.5 py-0.5 text-[10px] ${g.classification === 'defect' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-line text-ink-muted'}`}>{g.classification}</span>
                    </p>
                    <p className="mt-1 text-ink-muted">{g.evidence}</p>
                    <p className="mt-1 text-content">{g.recommendation}</p>
                    {g.subjectPath && <p className="mt-1 font-mono text-[10px] text-ink-muted">{g.subjectPath}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="text-xs font-semibold text-content">Content quality ({quality.length})</h3>
            {quality.length === 0 ? <p className="mt-1"><Empty>No quality issue found in published content.</Empty></p> : (
              <ul className="mt-2 space-y-1">
                {quality.map((item, i) => (
                  <li key={`${item.articleId}:${item.kind}:${i}`} className="rounded-xs border border-line bg-surface p-2 text-[11px]">
                    <Link href={ROUTES.ADMIN_ARTICLE_EDIT(item.articleId)} className="font-semibold text-[#8B5E3C] hover:underline">{item.title}</Link>
                    <span className={`ml-2 rounded border px-1.5 py-0.5 text-[10px] ${item.classification === 'defect' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-line text-ink-muted'}`}>{item.kind}</span>
                    <p className="mt-0.5 text-ink-muted">{item.evidence}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
