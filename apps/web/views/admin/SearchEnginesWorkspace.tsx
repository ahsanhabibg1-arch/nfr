"use client";

import React, { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SearchEnginesWorkspace } from "../../lib/cms/searchEngineIntelligenceService";
import type { SearchProvider } from "../../lib/search-engines/capabilities";
import {
  acknowledgeUncertainSubmissionAction,
  applySearchSubmissionAction,
  discoverSearchPropertiesAction,
  disconnectSearchProviderAction,
  importSearchReportAction,
  inspectSearchUrlsAction,
  previewSearchSubmissionAction,
  selectSearchPropertyAction,
  startSearchOAuthAction,
  syncSearchEvidenceAction,
} from "../../app/admin/search-engine-actions";
import type { SubmissionProvider } from "../../lib/search-engines/submission";
import { SEARCH_SETUP_ANCHOR } from "./SearchEngineSetupPanel";
import { ROUTES } from "../../config/routes";

const fmt = (value: string | null) =>
  value ? `${value.slice(0, 16).replace("T", " ")} UTC` : "Never";
const today = new Date().toISOString().slice(0, 10);
const monthAgo = new Date(Date.now() - 28 * 86400000)
  .toISOString()
  .slice(0, 10);

export function SearchEnginesWorkspaceView({
  data,
  canConfig,
  canRun,
  canManage,
}: {
  data: SearchEnginesWorkspace;
  canConfig: boolean;
  canRun: boolean;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // SEO-INT-07 — provider-dependent controls stay disabled until BOTH the
  // server configuration and the connection are actually usable, so no button
  // can issue a request that is certain to fail.
  const setupHref = `${ROUTES.ADMIN_SEO}?tab=settings#${SEARCH_SETUP_ANCHOR}`;
  const setupItem = (key: "encryption" | "oauthBaseUrl" | "google" | "bing" | "indexnow") =>
    data.setup.items.find((item) => item.key === key);
  const configReady = (p: SearchProvider) =>
    Boolean(setupItem(p === "GOOGLE_SEARCH_CONSOLE" ? "google" : "bing")?.ready);
  const connectionOf = (p: SearchProvider) =>
    data.providers.find((item) => item.provider === p)?.connection;
  /** Connected AND a verified property chosen — every read/sync needs both. */
  const providerUsable = (p: SearchProvider) => {
    const connection = connectionOf(p);
    return Boolean(connection && connection.status !== "NOT_CONNECTED" && connection.propertyRef);
  };
  const blockedReason = (p: SearchProvider) => {
    if (!configReady(p)) return "Server configuration is incomplete. Open Setup & configuration.";
    const connection = connectionOf(p);
    if (!connection || connection.status === "NOT_CONNECTED") return "Connect the provider first.";
    if (!connection.propertyRef) return "Select a verified property first.";
    return null;
  };
  /**
   * IndexNow needs no OAuth connection — only a configured key, matching
   * `planSubmission`, which resolves IndexNow against the site origin. Bing
   * URL submission needs the connection and its verified property.
   */
  const submissionBlockedReason = (p: SubmissionProvider) =>
    p === "INDEXNOW"
      ? setupItem("indexnow")?.ready
        ? null
        : "INDEXNOW_KEY is not configured on the server."
      : blockedReason("BING_WEBMASTER");
  const [notice, setNotice] = useState<string | null>(null);
  const [urls, setUrls] = useState("");
  const [provider, setProvider] = useState<SearchProvider>(
    "GOOGLE_SEARCH_CONSOLE",
  );
  const [properties, setProperties] = useState<
    Array<{ id: string; permission: string; verified: boolean }>
  >([]);
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const [importDate, setImportDate] = useState(today);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [breakdownGrain, setBreakdownGrain] = useState("QUERY");
  const [breakdownPage, setBreakdownPage] = useState(1);
  const [submissionProvider, setSubmissionProvider] =
    useState<SubmissionProvider>("INDEXNOW");
  const [submissionUrls, setSubmissionUrls] = useState("");
  const [submissionPreview, setSubmissionPreview] = useState<{
    token: string;
    rows: Array<{ url: string; eligible: boolean; reason: string | null }>;
  } | null>(null);
  const [submissionConfirmed, setSubmissionConfirmed] = useState(false);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const run = (
    // `rows` is deliberately NOT narrowed here: other actions passed through
    // `run` return their own row shapes, and only `reused`/`partial` are read.
    // `rows` is deliberately NOT narrowed here: other actions passed through
    // `run` return their own row shapes, and only `outcome` is read.
    task: Promise<{ ok: boolean; error?: string; outcome?: string }>,
    success: string,
  ) =>
    startTransition(async () => {
      // SEO-SYNC-FIX-01 — a TRANSPORT failure must stay in this screen.
      //
      // The awaited action was unguarded, so when the gateway timed out a long
      // synchronization the browser received an HTML error page where the
      // action's payload should have been. Next threw, nothing caught it, and
      // the (dashboard) error boundary replaced the whole workspace with "This
      // screen couldn't be loaded" — the operator lost the page instead of
      // being told the request timed out. Server-side refusals already arrive
      // as `{ ok: false }`; this covers the case where no reply arrives at all.
      try {
        const result = await task;
        // SEO-SYNC-FIX-01-R — each outcome reads differently, because a
        // bounded run and a run still in flight are not successes. Saying so is
        // the difference between the operator knowing they hold part of the
        // range and believing they hold all of it.
        const message =
          result.outcome === "partial"
            ? `${success} This run was bounded and stored only PART of the range — run it again, or over a shorter window, to collect the rest.`
            : result.outcome === "already-synchronized"
              ? "This exact range was already synchronized in full. Nothing was re-requested."
              : result.outcome === "in-progress"
                ? "Another synchronization of this exact range is still running. Check Synchronization History before starting another."
                : success;
        setNotice(result.ok ? message : (result.error ?? "Request failed."));
        // A run still in flight must not trigger a refresh loop that looks like
        // progress; the operator refreshes when they choose to.
        if (result.ok && result.outcome !== "in-progress") router.refresh();
      } catch {
        setNotice(
          "The server did not reply in time. The synchronization may still be running — reload this page in a minute before retrying.",
        );
      }
    });
  const connect = (p: SearchProvider) =>
    startTransition(async () => {
      const result = await startSearchOAuthAction(p);
      if (result.ok) window.location.assign(result.authorizationUrl);
      else setNotice(result.error ?? "OAuth is not configured.");
    });
  const discover = (p: SearchProvider) =>
    startTransition(async () => {
      const result = await discoverSearchPropertiesAction(p);
      if (result.ok) {
        setProvider(p);
        setProperties(result.rows);
        setNotice(
          result.rows.length
            ? "Verified properties loaded."
            : "The provider returned no accessible properties.",
        );
      } else setNotice(result.error);
    });
  const importCsv = () =>
    startTransition(async () => {
      if (!importFile) return setNotice("Choose an official CSV export first.");
      const csv = await importFile.text();
      const result = await importSearchReportAction({
        provider,
        reportDate: importDate,
        originalName: importFile.name,
        csv,
      });
      setNotice(
        result.ok ? `Imported ${result.rows} validated rows.` : result.error,
      );
      if (result.ok) router.refresh();
    });
  const submissionList = submissionUrls
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  const previewSubmission = () =>
    startTransition(async () => {
      const result = await previewSearchSubmissionAction(
        submissionProvider,
        submissionList,
      );
      if (result.ok) {
        setSubmissionPreview({ token: result.token, rows: result.rows });
        setSubmissionConfirmed(false);
        setNotice(
          "Review eligibility, then explicitly confirm the external submission.",
        );
      } else setNotice(result.error);
    });
  const applySubmission = () =>
    startTransition(async () => {
      if (!submissionPreview || !submissionConfirmed) return;
      const result = await applySearchSubmissionAction(
        submissionProvider,
        submissionList,
        submissionPreview.token,
      );
      setNotice(result.ok ? result.message : result.error);
      if (result.ok) {
        setSubmissionPreview(null);
        setSubmissionConfirmed(false);
        router.refresh();
      }
    });
  const maxImpressions = Math.max(
    1,
    ...data.performance.map((row) => row.impressions),
  );
  const filteredBreakdowns = data.breakdowns.filter(
    (row) => row.grain === breakdownGrain,
  );
  const breakdownPages = Math.max(1, Math.ceil(filteredBreakdowns.length / 25));
  const breakdownRows = filteredBreakdowns.slice(
    (breakdownPage - 1) * 25,
    breakdownPage * 25,
  );

  return (
    <div className="space-y-4">
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded border border-line bg-surface-raised p-3 text-xs text-content"
        >
          {notice}
        </div>
      )}
      {!data.setup.allReady && (
        <div className="rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          <p>
            {data.credentialEncryptionReady
              ? "Some search engine configuration is missing on the server, so the actions it enables stay disabled."
              : "Credential encryption is not configured. Connections fail closed until the server key ring is set."}
          </p>
          <Link href={setupHref} className="mt-1 inline-block font-semibold underline">
            Setup &amp; configuration →
          </Link>
        </div>
      )}

      <section
        className="grid gap-3 lg:grid-cols-2"
        aria-labelledby="search-provider-overview"
      >
        <h2 id="search-provider-overview" className="sr-only">
          Provider overview
        </h2>
        {data.providers.map((item) => (
          <article
            key={item.provider}
            className="rounded-md border border-line bg-surface-raised p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-bold text-content">{item.label}</h3>
                <p className="text-[11px] text-ink-muted">
                  {item.connection.propertyRef ?? "No property selected"}
                </p>
              </div>
              <span className="rounded border border-line px-2 py-1 text-[10px] font-semibold">
                {item.connection.status.replaceAll("_", " ")}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div>
                <b className="block text-lg text-emerald-700">{item.indexed}</b>
                <span className="text-[9px] text-ink-muted">Known indexed</span>
              </div>
              <div>
                <b className="block text-lg text-rose-700">{item.notIndexed}</b>
                <span className="text-[9px] text-ink-muted">
                  Known not indexed
                </span>
              </div>
              <div>
                <b className="block text-lg text-stone-600">{item.unknown}</b>
                <span className="text-[9px] text-ink-muted">Unknown</span>
              </div>
              <div>
                <b className="block text-lg text-content">
                  {item.denominator
                    ? Math.round(
                        (item.connection.inspectionCount / item.denominator) *
                          100,
                      )
                    : 0}
                  %
                </b>
                <span className="text-[9px] text-ink-muted">
                  Inspection coverage
                </span>
              </div>
            </div>
            <p className="text-[10px] text-ink-muted">
              Population: {data.population.label}, {item.denominator} URLs. URL
              inspection is evidence for inspected URLs only. {item.staleEvidence} result(s)
              older than {data.population.evidenceStaleAfterDays} days are stale and counted as unknown.
              Last successful sync: {fmt(item.connection.lastSuccessAt)}.
            </p>
            {item.connection.error && (
              <p className="rounded bg-rose-50 p-2 text-[10px] text-rose-800">
                {item.connection.error}
              </p>
            )}
            <div className="flex flex-wrap gap-2 text-[10px] font-semibold">
              {item.connection.status === "NOT_CONNECTED" ? (
                canConfig && (
                  <>
                    <button
                      disabled={pending || !configReady(item.provider)}
                      onClick={() => connect(item.provider)}
                      title={
                        configReady(item.provider)
                          ? undefined
                          : "Server configuration is incomplete; see Setup & configuration."
                      }
                      className="rounded bg-[#0F1115] px-2 py-1 text-[#D4A757] disabled:opacity-40"
                    >
                      Connect
                    </button>
                    <Link
                      href={setupHref}
                      className="rounded border border-line px-2 py-1 underline"
                    >
                      Setup &amp; configuration
                    </Link>
                  </>
                )
              ) : (
                <>
                  {canConfig && (
                    <button
                      disabled={pending}
                      onClick={() => discover(item.provider)}
                      className="rounded border border-line px-2 py-1"
                    >
                      Select verified property
                    </button>
                  )}
                  {canConfig && (
                    <button
                      disabled={pending}
                      onClick={() =>
                        run(
                          disconnectSearchProviderAction(item.provider),
                          "Provider disconnected and encrypted credentials removed.",
                        )
                      }
                      className="rounded border border-line px-2 py-1"
                    >
                      Disconnect
                    </button>
                  )}
                </>
              )}
              <Link
                href={item.dashboardUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded border border-line px-2 py-1"
              >
                Official dashboard ↗
              </Link>
            </div>
            {blockedReason(item.provider) && (
              <p className="rounded border border-amber-200 bg-amber-50 p-2 text-[10px] text-amber-900">
                Provider actions are disabled: {blockedReason(item.provider)}
                {!configReady(item.provider) && (
                  <>
                    {" Missing: "}
                    {data.setup.items
                      .filter(
                        (entry) =>
                          !entry.ready &&
                          (entry.key === "encryption" ||
                            entry.key === "oauthBaseUrl" ||
                            entry.key ===
                              (item.provider === "GOOGLE_SEARCH_CONSOLE" ? "google" : "bing")),
                      )
                      .flatMap((entry) => entry.variables.filter((v) => !v.present).map((v) => v.name))
                      .join(", ") || "server configuration"}
                    .
                  </>
                )}
              </p>
            )}
            <p className="text-[10px] text-ink-muted">{item.limitation}</p>
          </article>
        ))}
      </section>

      {properties.length > 0 && (
        <section className="rounded-md border border-line bg-surface-raised p-4">
          <h2 className="text-sm font-bold text-content">
            Verified properties ·{" "}
            {provider === "GOOGLE_SEARCH_CONSOLE" ? "Google" : "Bing"}
          </h2>
          <div className="mt-2 space-y-2">
            {properties.map((property) => (
              <div
                key={property.id}
                className="flex items-center justify-between gap-2 rounded border border-line p-2 text-xs"
              >
                <span className="break-all">
                  {property.id} · {property.permission}
                </span>
                <button
                  disabled={!property.verified || pending}
                  onClick={() =>
                    run(
                      selectSearchPropertyAction(provider, property.id),
                      "Verified property selected.",
                    )
                  }
                  className="rounded bg-[#0F1115] px-2 py-1 text-[#D4A757] disabled:opacity-40"
                >
                  Select
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-md border border-line bg-surface-raised p-4 space-y-3">
          <h2 className="text-sm font-bold text-content">URL Inspection</h2>
          <p className="text-[11px] text-ink-muted">
            Up to 25 current URL Inventory paths. Uninspected URLs remain
            Unknown.
          </p>
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as SearchProvider)}
            className="w-full rounded border border-line bg-surface px-2 py-1 text-xs"
          >
            <option value="GOOGLE_SEARCH_CONSOLE">Google</option>
            <option value="BING_WEBMASTER">Bing</option>
          </select>
          <textarea
            value={urls}
            onChange={(e) => setUrls(e.target.value)}
            rows={5}
            placeholder="One URL or path per line"
            className="w-full rounded border border-line bg-surface p-2 text-xs"
          />
          {canRun && (
            <button
              disabled={pending || !providerUsable(provider)}
              title={blockedReason(provider) ?? undefined}
              onClick={() =>
                run(
                  inspectSearchUrlsAction(
                    provider,
                    urls
                      .split(/\r?\n/)
                      .map((v) => v.trim())
                      .filter(Boolean),
                  ),
                  "URL inspection completed.",
                )
              }
              className="rounded bg-[#0F1115] px-3 py-1.5 text-xs font-semibold text-[#D4A757] disabled:opacity-40"
            >
              Inspect selected URLs
            </button>
          )}
          {blockedReason(provider) && (
            <p className="text-[10px] text-amber-900">
              Unavailable: {blockedReason(provider)}{" "}
              <Link href={setupHref} className="underline">
                Setup &amp; configuration
              </Link>
            </p>
          )}
        </section>
        <section className="rounded-md border border-line bg-surface-raised p-4 space-y-3">
          <h2 className="text-sm font-bold text-content">
            Search Performance &amp; Sitemap Sync
          </h2>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[10px] text-ink-muted">
              From
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="mt-1 block w-full rounded border border-line bg-surface p-2 text-xs"
              />
            </label>
            <label className="text-[10px] text-ink-muted">
              To
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="mt-1 block w-full rounded border border-line bg-surface p-2 text-xs"
              />
            </label>
          </div>
          {canRun && (
            <button
              disabled={pending || !providerUsable(provider)}
              title={blockedReason(provider) ?? undefined}
              onClick={() =>
                run(
                  syncSearchEvidenceAction(provider, {
                    from,
                    to,
                    grains:
                      provider === "GOOGLE_SEARCH_CONSOLE"
                        ? ["DATE", "QUERY", "PAGE", "COUNTRY", "DEVICE"]
                        : ["DATE", "QUERY", "PAGE"],
                  }),
                  "Search performance and sitemap evidence synchronized.",
                )
              }
              className="rounded bg-[#0F1115] px-3 py-1.5 text-xs font-semibold text-[#D4A757] disabled:opacity-40"
            >
              Synchronize bounded range
            </button>
          )}
          {blockedReason(provider) && (
            <p className="text-[10px] text-amber-900">
              Unavailable: {blockedReason(provider)}{" "}
              <Link href={setupHref} className="underline">
                Setup &amp; configuration
              </Link>
            </p>
          )}
          <p className="text-[10px] text-ink-muted">
            Synchronization is manual and deduplicated. No dashboard load
            triggers provider requests.
          </p>
        </section>
      </div>

      <section className="rounded-md border border-line bg-surface-raised p-4">
        <h2 className="text-sm font-bold text-content">Search Performance</h2>
        {data.performance.length === 0 ? (
          <p className="mt-2 text-xs text-ink-muted">
            No synchronized performance data. Provider data may also be delayed
            or incomplete.
          </p>
        ) : (
          <>
            <div className="mt-3 flex h-28 items-end gap-1 overflow-hidden">
              {data.performance
                .slice()
                .reverse()
                .slice(-60)
                .map((row, index) => (
                  <div
                    key={`${row.provider}-${row.day}-${index}`}
                    title={`${row.day}: ${row.impressions} impressions`}
                    className="min-w-1 flex-1 bg-sky-500"
                    style={{
                      height: `${Math.max(2, (row.impressions * 100) / maxImpressions)}%`,
                    }}
                  />
                ))}
            </div>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-[10px] uppercase text-ink-muted">
                    <th className="p-2">Provider</th>
                    <th className="p-2">Date</th>
                    <th className="p-2">Clicks</th>
                    <th className="p-2">Impressions</th>
                    <th className="p-2">CTR</th>
                    <th className="p-2">Position</th>
                  </tr>
                </thead>
                <tbody>
                  {data.performance.slice(0, 30).map((row, i) => (
                    <tr
                      key={`${row.provider}-${row.day}-${i}`}
                      className="border-b border-line/60"
                    >
                      <td className="p-2">{row.provider}</td>
                      <td className="p-2">{row.day}</td>
                      <td className="p-2">{row.clicks}</td>
                      <td className="p-2">{row.impressions}</td>
                      <td className="p-2">
                        {row.ctr == null
                          ? "Unavailable"
                          : `${(row.ctr * 100).toFixed(1)}%`}
                      </td>
                      <td className="p-2">
                        {row.position?.toFixed(1) ?? "Unavailable"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="space-y-3 rounded-md border border-line bg-surface-raised p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><h2 className="text-sm font-bold text-content">Performance Breakdowns</h2><p className="text-[10px] text-ink-muted">Top provider rows, kept separate from daily totals.</p></div>
          <select value={breakdownGrain} onChange={(e) => { setBreakdownGrain(e.target.value); setBreakdownPage(1); }} className="rounded border border-line bg-surface p-2 text-xs">
            <option value="QUERY">Top queries</option><option value="PAGE">Top pages</option><option value="COUNTRY">Countries (Google)</option><option value="DEVICE">Devices (Google)</option>
          </select>
        </div>
        {breakdownRows.length === 0 ? <p className="text-xs text-ink-muted">No rows available for this dimension.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="border-b border-line text-[10px] uppercase text-ink-muted"><th className="p-2">Provider</th><th className="p-2">Value</th><th className="p-2">Date</th><th className="p-2">Clicks</th><th className="p-2">Impressions</th><th className="p-2">CTR</th><th className="p-2">Position</th></tr></thead><tbody>
            {breakdownRows.map((row, index) => <tr key={`${row.provider}-${row.day}-${row.label}-${index}`} className="border-b border-line/60"><td className="p-2">{row.provider}</td><td className="p-2 break-all">{row.label || "Unavailable"}</td><td className="p-2">{row.day}</td><td className="p-2">{row.clicks}</td><td className="p-2">{row.impressions}</td><td className="p-2">{row.ctr == null ? "Unavailable" : `${(row.ctr * 100).toFixed(1)}%`}</td><td className="p-2">{row.position?.toFixed(1) ?? "Unavailable"}</td></tr>)}
          </tbody></table></div>
        )}
        <div className="flex items-center gap-2 text-[10px]"><button disabled={breakdownPage <= 1} onClick={() => setBreakdownPage((value) => value - 1)} className="rounded border border-line px-2 py-1 disabled:opacity-40">Previous</button><span>Page {breakdownPage} of {breakdownPages}</span><button disabled={breakdownPage >= breakdownPages} onClick={() => setBreakdownPage((value) => value + 1)} className="rounded border border-line px-2 py-1 disabled:opacity-40">Next</button></div>
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="rounded-md border border-line bg-surface-raised p-4">
          <h2 className="text-sm font-bold text-content">
            Sitemap Intelligence
          </h2>
          {data.sitemaps.length === 0 ? (
            <p className="mt-2 text-xs text-ink-muted">
              No provider sitemap snapshots.
            </p>
          ) : (
            <div className="mt-2 space-y-2">
              {data.sitemaps.map((s) => (
                <div
                  key={s.id}
                  className="rounded border border-line p-2 text-xs"
                >
                  <div className="font-semibold break-all">{s.url}</div>
                  <div className="text-[10px] text-ink-muted">
                    {s.provider} · {s.status ?? "Status unavailable"} ·
                    processed {fmt(s.lastProcessedAt)} · errors{" "}
                    {s.errors ?? "unavailable"} · warnings{" "}
                    {s.warnings ?? "unavailable"} · discovered{" "}
                    {s.discoveredUrls ?? "unavailable"} · indexed{" "}
                    {s.indexedUrls ?? "unavailable"}
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="mt-2 text-[10px] text-ink-muted">
            Discovered/submitted counts are not proof of indexing.
          </p>
        </section>
        <section className="rounded-md border border-line bg-surface-raised p-4 space-y-3">
          <h2 className="text-sm font-bold text-content">
            Official Report Import
          </h2>
          <p className="text-[10px] text-ink-muted">
            Validated CSV provenance remains separate from URL Inspection
            evidence. Example URLs never stand for every affected URL.
          </p>
          <input
            type="date"
            value={importDate}
            onChange={(e) => setImportDate(e.target.value)}
            className="rounded border border-line bg-surface p-2 text-xs"
          />
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
            className="block w-full text-xs"
          />
          {canManage && (
            <button
              disabled={pending || !importFile || !providerUsable(provider)}
              title={blockedReason(provider) ?? undefined}
              onClick={importCsv}
              className="rounded bg-[#0F1115] px-3 py-1.5 text-xs font-semibold text-[#D4A757] disabled:opacity-40"
            >
              Validate and import
            </button>
          )}
          {blockedReason(provider) && (
            <p className="text-[10px] text-amber-900">
              Import needs a connected provider with a verified property: {blockedReason(provider)}{" "}
              <Link href={setupHref} className="underline">
                Setup &amp; configuration
              </Link>
            </p>
          )}
          <div className="space-y-1">
            {data.imports.map((i) => (
              <div key={i.id} className="text-[10px] text-ink-muted">
                {i.provider} · {i.originalName} · report {i.reportDate} ·{" "}
                {i.rowCount} rows
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="space-y-3 rounded-md border border-line bg-surface-raised p-4">
        <h2 className="text-sm font-bold text-content">Supported URL Submission</h2>
        <p className="text-[10px] text-ink-muted">Only current public, index-permitted, sitemap-listed, self-canonical URLs qualify. Provider acceptance is a receipt, never proof of indexing. Google ordinary article submission is not automated; use its official dashboard.</p>
        <select value={submissionProvider} onChange={(e) => { setSubmissionProvider(e.target.value as SubmissionProvider); setSubmissionPreview(null); setSubmissionConfirmed(false); }} className="rounded border border-line bg-surface p-2 text-xs"><option value="INDEXNOW">IndexNow</option><option value="BING_WEBMASTER">Bing URL Submission</option></select>
        {submissionBlockedReason(submissionProvider) && (
          <p className="text-[10px] text-amber-900">
            Unavailable: {submissionBlockedReason(submissionProvider)}{" "}
            <Link href={setupHref} className="underline">
              Setup &amp; configuration
            </Link>
          </p>
        )}
        <textarea value={submissionUrls} onChange={(e) => { setSubmissionUrls(e.target.value); setSubmissionPreview(null); setSubmissionConfirmed(false); }} rows={4} placeholder="One NFRGuide URL or path per line" className="w-full rounded border border-line bg-surface p-2 text-xs" />
        {canRun && <button disabled={pending || !submissionList.length || Boolean(submissionBlockedReason(submissionProvider))} title={submissionBlockedReason(submissionProvider) ?? undefined} onClick={previewSubmission} className="rounded border border-line px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Preview eligibility</button>}
        {submissionPreview && <div className="space-y-2 rounded border border-line p-3"><div className="space-y-1">{submissionPreview.rows.map((row) => <div key={row.url} className={`text-[10px] ${row.eligible ? "text-emerald-700" : "text-rose-700"}`}>{row.eligible ? "Eligible" : `Blocked: ${row.reason}`} - {row.url}</div>)}</div><label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={submissionConfirmed} onChange={(e) => setSubmissionConfirmed(e.target.checked)} />I explicitly confirm this external submission. Acceptance will not be shown as indexing.</label><button disabled={pending || !submissionConfirmed || submissionPreview.rows.some((row) => !row.eligible) || Boolean(submissionBlockedReason(submissionProvider))} title={submissionBlockedReason(submissionProvider) ?? undefined} onClick={applySubmission} className="rounded bg-[#0F1115] px-3 py-1.5 text-xs font-semibold text-[#D4A757] disabled:opacity-40">Submit externally</button></div>}
        <div className="space-y-2">{data.submissions.map((item) => <div key={item.id} className={`rounded border p-2 text-[10px] ${item.needsManualReview ? "border-amber-300 bg-amber-50 text-amber-900" : "border-line text-ink-muted"}`}><div>{item.provider} - {item.urlCount} URL(s) - {item.status} - {fmt(item.submittedAt)}. {item.responseDetail}</div>{item.needsManualReview && canRun && <div className="mt-2 flex flex-wrap gap-2"><input value={reviewNotes[item.id] ?? ""} onChange={(e) => setReviewNotes((current) => ({ ...current, [item.id]: e.target.value }))} placeholder="What did you verify in the provider dashboard?" className="min-w-64 flex-1 rounded border border-amber-300 bg-white p-1.5 text-xs" /><button disabled={pending || !(reviewNotes[item.id] ?? "").trim()} onClick={() => run(acknowledgeUncertainSubmissionAction(item.id, reviewNotes[item.id] ?? ""), "Manual review recorded; no retry was sent.")} className="rounded border border-amber-400 px-2 py-1 font-semibold">Record manual review</button></div>}</div>)}</div>
      </section>

      <section className="rounded-md border border-line bg-surface-raised p-4">
        <h2 className="text-sm font-bold text-content">
          Synchronization History
        </h2>
        {data.syncRuns.length === 0 ? (
          <p className="mt-2 text-xs text-ink-muted">
            No synchronization attempts.
          </p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-line text-[10px] uppercase text-ink-muted">
                  <th className="p-2">Provider</th>
                  <th className="p-2">Kind</th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Rows</th>
                  <th className="p-2">Requests</th>
                  <th className="p-2">Started</th>
                </tr>
              </thead>
              <tbody>
                {data.syncRuns.map((run) => (
                  <tr key={run.id} className="border-b border-line/60">
                    <td className="p-2">{run.provider}</td>
                    <td className="p-2">{run.syncKind}</td>
                    <td className="p-2">
                      {run.status}
                      {run.partial ? " (partial)" : ""}
                    </td>
                    <td className="p-2">{run.rowsIngested}</td>
                    <td className="p-2">{run.requestsMade}</td>
                    <td className="p-2">{fmt(run.startedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
