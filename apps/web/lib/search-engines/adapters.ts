import 'server-only';
import { SEARCH_PROVIDER_CAPABILITIES, normalizeBingVerdict, normalizeGoogleVerdict, type NormalizedVerdict, type SearchProvider } from './capabilities';
import { PROVIDER_REQUEST_TIMEOUT_MS, SYNC_MAX_ROWS_PER_GRAIN } from './syncBudget';
import { avgPosition, ctrFrom, int64, isoDay, msAjaxInstant, num, rows, str } from './providerValues';

export interface ProviderProperty { id: string; permission: string; verified: boolean }
export interface InspectionEvidence {
  url: string; verdict: NormalizedVerdict; coverageState?: string; robotsState?: string; indexingState?: string;
  pageFetchState?: string; lastCrawlAt?: string; declaredCanonical?: string; providerCanonical?: string;
  sitemaps?: string[]; referringUrls?: string[];
}
export interface PerformanceDatum {
  day: string; grain: string; query?: string; page?: string; country?: string; device?: string;
  clicks: number; impressions: number; ctr?: number; position?: number;
}
export interface SitemapDatum {
  url: string; status?: string; lastSubmittedAt?: string; lastProcessedAt?: string;
  errors?: number; warnings?: number; discoveredUrls?: number; submittedUrls?: number; indexedUrls?: number;
}

type Fetcher = typeof fetch;

/** What a caller may tighten on one provider request. Never loosens it. */
export interface RequestBounds {
  signal?: AbortSignal;
  timeoutMs?: number;
  /**
   * SEO-SYNC-FIX-02 / G-3. The most rows the caller will accept for one grain.
   * The Google adapter asks for ONE MORE than this so truncation is PROVEN by
   * an extra row rather than inferred from a full page.
   */
  maxRows?: number;
}

/** Only `signal` and `timeoutMs` reach `json()`; `maxRows` is the adapter's own. */
const wire = (bounds?: RequestBounds) => ({ signal: bounds?.signal, timeoutMs: bounds?.timeoutMs });

/**
 * SEO-SYNC-FIX-01 — every provider request is time-boxed.
 *
 * These calls carried no timeout, so a provider that accepted the connection
 * and then stopped responding would hold the request open indefinitely: inside
 * a server action that is an operation the operator cannot cancel and the
 * gateway eventually kills, and inside a monitoring job it is a held lease.
 *
 * SEO-SYNC-FIX-01-R — the caller's signal ADDS to the timeout, never replaces
 * it. The first version read `init.signal ?? AbortSignal.timeout(...)`, so any
 * caller passing its own signal silently gave up the timeout protection
 * entirely. `AbortSignal.any` aborts on whichever fires first, so a caller can
 * only ever tighten the bound. `timeoutMs` lets the caller tighten it further
 * still — the synchronization service passes the budget it has left, so five
 * grains cannot each claim a fresh twenty seconds.
 */
const json = async (fetcher: Fetcher, url: string, init: RequestInit & { timeoutMs?: number } = {}) => {
  const { timeoutMs, signal, ...rest } = init;
  const ceiling = Math.max(1, Math.min(timeoutMs ?? PROVIDER_REQUEST_TIMEOUT_MS, PROVIDER_REQUEST_TIMEOUT_MS));
  const deadline = AbortSignal.timeout(ceiling);
  const response = await fetcher(url, {
    ...rest,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    headers: { accept: 'application/json', ...init.headers },
    cache: 'no-store',
  });
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    throw Object.assign(new Error(`Provider request failed (${response.status}).`), { status: response.status, retryAfter: retry });
  }
  return response.json() as Promise<Record<string, unknown>>;
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export interface SearchProviderAdapter {
  provider: SearchProvider;
  capabilities: typeof SEARCH_PROVIDER_CAPABILITIES[SearchProvider];
  discoverProperties(token: string): Promise<ProviderProperty[]>;
  inspectUrl(token: string, property: string, url: string): Promise<InspectionEvidence>;
  /** `bounds` is optional so existing callers and test doubles stay valid. */
  fetchPerformance(token: string, property: string, from: string, to: string, grain: string, bounds?: RequestBounds): Promise<PerformanceDatum[]>;
  fetchSitemaps(token: string, property: string, bounds?: RequestBounds): Promise<SitemapDatum[]>;
  submitUrls?(token: string, property: string, urls: string[]): Promise<{ accepted: boolean; status: number }>;
}

/* ===========================================================================
   GOOGLE SEARCH CONSOLE
   =========================================================================== */

/** Documented maximum for `rowLimit` on searchAnalytics.query. */
export const GOOGLE_MAX_ROW_LIMIT = 25_000;

/**
 * The dimension list for one grain, in REQUEST ORDER.
 *
 * Google returns `rows[].keys[]` "in the order specified in the request", so
 * this array is also the key order the mapper below relies on. Exported so a
 * test can assert the request and the mapping agree instead of restating the
 * order a second time.
 */
export const googleDimensions = (grain: string): string[] =>
  grain === 'DATE' ? ['date']
    : grain === 'QUERY' ? ['date', 'query']
      : grain === 'PAGE' ? ['date', 'page']
        : grain === 'COUNTRY' ? ['date', 'country']
          : ['date', 'device'];

export function googleSearchConsoleAdapter(fetcher: Fetcher = fetch): SearchProviderAdapter {
  const base = 'https://www.googleapis.com/webmasters/v3';
  return {
    provider: 'GOOGLE_SEARCH_CONSOLE', capabilities: SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE,
    async discoverProperties(token) {
      const body = await json(fetcher, `${base}/sites`, { headers: bearer(token) });
      return rows(body.siteEntry).map((site) => ({ id: String(site.siteUrl ?? ''), permission: String(site.permissionLevel ?? ''), verified: site.permissionLevel !== 'siteUnverifiedUser' })).filter((site) => site.id);
    },
    async inspectUrl(token, property, url) {
      const body = await json(fetcher, 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', { method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify({ inspectionUrl: url, siteUrl: property, languageCode: 'en-US' }) });
      const result = (body.inspectionResult as Record<string, unknown> | undefined)?.indexStatusResult as Record<string, unknown> | undefined ?? {};
      return { url, verdict: normalizeGoogleVerdict(result.verdict), coverageState: str(result.coverageState), robotsState: str(result.robotsTxtState), indexingState: str(result.indexingState), pageFetchState: str(result.pageFetchState), lastCrawlAt: str(result.lastCrawlTime), declaredCanonical: str(result.userCanonical), providerCanonical: str(result.googleCanonical), sitemaps: Array.isArray(result.sitemap) ? result.sitemap.map(String) : undefined, referringUrls: Array.isArray(result.referringUrls) ? result.referringUrls.map(String) : undefined };
    },
    /**
     * SEO-SYNC-FIX-02 / G-3 — paged, and truncation is proven rather than guessed.
     *
     * The previous version issued ONE request with `rowLimit: 5000` and treated a
     * response of exactly 5000 rows as "possibly truncated". That was honest but
     * lossy twice over: it never collected row 5001, and it could not tell a
     * property with exactly 5000 rows from one with 50,000.
     *
     * Two documented facts make this worse than it looks. Rows are "sorted by
     * click count descending, UNLESS you group by date, in which case results are
     * sorted by date, ascending". Every grain here includes `date`, so a truncated
     * single request silently dropped the MOST RECENT days, not the least
     * important rows. `startRow` is the documented remedy.
     *
     * This asks for `maxRows + 1`: if the extra row arrives, more data provably
     * exists and the caller is told so; if it does not, the set is complete. The
     * page size is still capped at Google's documented `rowLimit` maximum.
     */
    async fetchPerformance(token, property, from, to, grain, bounds) {
      const dimensions = googleDimensions(grain);
      const cap = Math.max(1, bounds?.maxRows ?? SYNC_MAX_ROWS_PER_GRAIN);
      // One row past the cap is the proof of truncation; never exceed the
      // provider's documented ceiling for a single request.
      const want = Math.min(GOOGLE_MAX_ROW_LIMIT, cap + 1);
      const collected: PerformanceDatum[] = [];
      for (let startRow = 0; collected.length <= cap; startRow += want) {
        const body = await json(fetcher, `${base}/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
          method: 'POST',
          headers: { ...bearer(token), 'content-type': 'application/json' },
          // `type: 'web'` is Google's own default, stated explicitly so the
          // coverage limitation is visible in the request: the combined "All"
          // tab only — never Discover, Google News, Image or Video.
          body: JSON.stringify({ startDate: from, endDate: to, dimensions, type: 'web', rowLimit: want, startRow, dataState: 'final' }),
          ...wire(bounds),
        });
        const page = rows(body.rows);
        for (const row of page) {
          const keys = Array.isArray(row.keys) ? row.keys.map(String) : [];
          // `keys` is positional and matches `dimensions`; `date` is always index 0.
          const keyed = (dimension: string) => { const at = dimensions.indexOf(dimension); return at >= 0 ? keys[at] : undefined; };
          collected.push({
            day: isoDay(keyed('date')) ?? from,
            grain,
            ...(grain === 'QUERY' ? { query: keyed('query') } : {}),
            ...(grain === 'PAGE' ? { page: keyed('page') } : {}),
            ...(grain === 'COUNTRY' ? { country: keyed('country') } : {}),
            ...(grain === 'DEVICE' ? { device: keyed('device') } : {}),
            clicks: num(row.clicks) ?? 0,
            impressions: num(row.impressions) ?? 0,
            // Google reports `ctr` itself as a 0..1 double; it is trusted here
            // rather than recomputed, because Google's own figure accounts for
            // aggregation this client cannot reproduce.
            ctr: num(row.ctr),
            position: num(row.position),
          });
        }
        // A short page is the end of the result set. `startRow` past the end is
        // documented to return a successful response with zero rows, so this also
        // terminates when the total is an exact multiple of the page size.
        if (page.length < want) break;
      }
      return collected;
    },
    /**
     * SEO-SYNC-FIX-02 / G-1, G-2 — int64 counters and a deprecated field.
     *
     * `errors`, `warnings` and `contents[].submitted` are typed `long` and arrive
     * as JSON STRINGS. `num()` rejects strings, so all three read `undefined`:
     * `reconcileSitemapFinding` tests `(item.errors ?? 0) > 0`, which was
     * therefore always false. A Google sitemap error has never been able to raise
     * a finding.
     *
     * `contents[].indexed` is documented "Deprecated; do not use" with value
     * `N/A`. Summing it produced a confident `indexedUrls: 0` — a fabricated
     * indexing claim. It is now left unknown.
     */
    async fetchSitemaps(token, property, bounds) {
      const body = await json(fetcher, `${base}/sites/${encodeURIComponent(property)}/sitemaps`, { headers: bearer(token), ...wire(bounds) });
      return rows(body.sitemap).map((item) => {
        const contents = rows(item.contents);
        const submitted = contents.map((c) => int64(c.submitted)).filter((v): v is number => v !== undefined);
        // Google publishes no status string. These are the two booleans it does
        // publish, phrased as facts so they cannot be read as a pass/fail verdict
        // and cannot trip the failure regex in `reconcileSitemapFinding`.
        const descriptor = [str(item.type), item.isPending === true ? 'pending' : null, item.isSitemapsIndex === true ? 'index' : null].filter(Boolean).join(' · ');
        return {
          url: String(item.path ?? ''),
          status: descriptor || undefined,
          lastSubmittedAt: str(item.lastSubmitted),
          lastProcessedAt: str(item.lastDownloaded),
          errors: int64(item.errors),
          warnings: int64(item.warnings),
          submittedUrls: submitted.length ? submitted.reduce((sum, v) => sum + v, 0) : undefined,
          // `contents[].indexed` is deprecated and carries no value. Unknown, not zero.
          indexedUrls: undefined,
        };
      }).filter((item) => item.url);
    },
  };
}

/* ===========================================================================
   BING WEBMASTER TOOLS
   =========================================================================== */

/**
 * SEO-SYNC-FIX-02 / B-1 — the verb comes from the OPERATION, never from whether
 * parameters happen to exist.
 *
 * ROOT CAUSE OF THE PRODUCTION 405. The previous helper chose
 * `method: body ? 'POST' : 'GET'`, so every operation that needs a `siteUrl`
 * was sent as POST with a JSON body. Every Bing read operation is declared
 * `[WebGet(BodyStyle = WrappedRequest)]` in `IWebmasterApi` — GET only — and
 * WCF answers a POST to a `WebGet` operation with 405 Method Not Allowed. Four
 * of the five Bing read paths had therefore never once succeeded, while
 * `GetUserSites` (the only parameterless call) worked and kept the connection
 * reporting CONNECTED.
 *
 * The host and the Bearer header are NOT changed: `www.bing.com` with
 * `Authorization: Bearer` is exactly what Microsoft's OAuth guide documents.
 * `ssl.bing.com` with `?apikey=` is the API-key path, which this install does
 * not use.
 */
const BING_API_BASE = 'https://www.bing.com/webmaster/api.svc/json';

/** Every Bing operation this client calls, with its documented verb. */
export const BING_OPERATION_METHOD = {
  GetUserSites: 'GET',
  GetUrlInfo: 'GET',
  GetQueryStats: 'GET',
  GetPageStats: 'GET',
  GetRankAndTrafficStats: 'GET',
  GetFeeds: 'GET',
  SubmitUrlBatch: 'POST',
} as const satisfies Record<string, 'GET' | 'POST'>;

export type BingOperation = keyof typeof BING_OPERATION_METHOD;

/**
 * What `GetUrlInfo` can and cannot tell us.
 *
 * DEC — an indexed verdict must NOT be inferred from an HTTP status, a crawl
 * date or `IsPage`. Bing's `UrlInfo` carries `AnchorCount`, `DiscoveryDate`,
 * `DocumentSize`, `HttpStatus`, `IsPage`, `LastCrawledDate`,
 * `TotalChildUrlCount` and `Url` — crawl and discovery facts, and not one field
 * stating whether the URL is in the index. "Bing has crawled this" is not "Bing
 * has indexed this", so the verdict stays UNKNOWN and says why.
 */
export const BING_INDEX_STATUS_UNAVAILABLE =
  'Bing Webmaster API (GetUrlInfo) exposes crawl and discovery facts only; it does not report index status. Verdict is unknown by provider limitation, not by evidence.';

/**
 * `HttpStatus` as a reportable string.
 *
 * It is a NUMBER in the response, so the previous `str(r.HttpStatus)` always
 * read `undefined`. `0` is the documented "not known" value, not a real status.
 * A 4xx/5xx is phrased so the crawl-failure rule in `inspectSearchUrls`
 * (`/fail|error|blocked/i`) recognises it, which is the behaviour that rule was
 * written for.
 */
export const bingFetchState = (value: unknown): string | undefined => {
  const status = num(value);
  if (status === undefined || status <= 0) return undefined;
  if (status >= 400) return `HTTP ${status} — provider-reported fetch failure`;
  return `HTTP ${status}`;
};

export function bingWebmasterAdapter(fetcher: Fetcher = fetch): SearchProviderAdapter {
  /** A documented `WebGet` operation: parameters in the query string, no body. */
  const get = (token: string, operation: BingOperation, params: Record<string, string> = {}, bounds?: RequestBounds) => {
    const query = new URLSearchParams(params).toString();
    return json(fetcher, `${BING_API_BASE}/${operation}${query ? `?${query}` : ''}`, {
      method: 'GET',
      headers: bearer(token),
      ...wire(bounds),
    });
  };
  /** A documented `WebInvoke(Method = "POST")` operation: JSON body, no query. */
  const post = (token: string, operation: BingOperation, body: object, bounds?: RequestBounds) =>
    json(fetcher, `${BING_API_BASE}/${operation}`, {
      method: 'POST',
      headers: { ...bearer(token), 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...wire(bounds),
    });

  return {
    provider: 'BING_WEBMASTER', capabilities: SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER,

    async discoverProperties(token) {
      const body = await get(token, 'GetUserSites');
      return rows(body.d).map((site) => ({ id: String(site.Url ?? site.url ?? ''), permission: String(site.Role ?? 'owner'), verified: Boolean(site.IsVerified ?? true) })).filter((site) => site.id);
    },

    async inspectUrl(token, property, url) {
      const body = await get(token, 'GetUrlInfo', { siteUrl: property, url });
      // `GetUrlInfo` returns a single object under `d`, not an array.
      const r = (body.d as Record<string, unknown> | undefined) ?? {};
      // Honoured only if Bing ever starts returning one; neither field is
      // documented on `UrlInfo` today, so this normally stays undefined.
      const state = str(r.IndexStatus) ?? str(r.Status);
      return {
        url,
        verdict: state ? normalizeBingVerdict(state) : 'UNKNOWN',
        coverageState: state ?? BING_INDEX_STATUS_UNAVAILABLE,
        lastCrawlAt: msAjaxInstant(r.LastCrawledDate ?? r.LastCrawled),
        pageFetchState: bingFetchState(r.HttpStatus),
        // Bing publishes no canonical, robots or indexing state. Left absent
        // rather than invented; the workspace renders absent as unknown.
      };
    },

    /**
     * SEO-SYNC-FIX-02 / B-2, B-3, B-4 — three distinct operations, no date range,
     * MS-Ajax dates, and documented metric names.
     *
     * Each grain is a SEPARATE Bing operation, not a dimension of one query, and
     * none of the three accepts a start or end date: the signature is
     * `GetRankAndTrafficStats(siteUrl)`, `GetQueryStats(siteUrl)`,
     * `GetPageStats(siteUrl)`. Bing chooses the window. `from` and `to` are
     * accepted here only to satisfy the shared adapter interface and are used
     * solely as a last-resort day for a row whose own date will not parse; the
     * service calls this in provider-window mode and reports the window Bing
     * actually returned.
     *
     * `GetPageStats` returns the page URL in `Query`, not in `Url` — the previous
     * `str(r.Url)` left every PAGE row with `page: undefined`, so all of them
     * collapsed onto one `performanceRowKey` per day and the deduplicator kept
     * exactly one. A row whose identity cannot be established is now DROPPED
     * rather than merged into a false aggregate.
     */
    async fetchPerformance(token, property, from, _to, grain, bounds) {
      const operation: BingOperation = grain === 'QUERY' ? 'GetQueryStats' : grain === 'PAGE' ? 'GetPageStats' : 'GetRankAndTrafficStats';
      const body = await get(token, operation, { siteUrl: property }, bounds);
      const out: PerformanceDatum[] = [];
      for (const r of rows(body.d)) {
        const day = (msAjaxInstant(r.Date)?.slice(0, 10)) ?? isoDay(from);
        if (!day) continue;
        const clicks = num(r.Clicks) ?? 0;
        const impressions = num(r.Impressions) ?? 0;
        // Both GetQueryStats and GetPageStats return `QueryStats`; the field
        // named `Query` carries the search term for one and the page URL for the
        // other. Documented, and verified against the published JSON samples.
        const label = str(r.Query) ?? (grain === 'PAGE' ? str(r.Url) : undefined);
        if (grain !== 'DATE' && !label) continue;
        out.push({
          day,
          grain,
          ...(grain === 'QUERY' ? { query: label } : {}),
          ...(grain === 'PAGE' ? { page: label } : {}),
          clicks,
          impressions,
          // `QueryStats` has no CTR field. Derived, and only where impressions
          // make a rate meaningful.
          ctr: ctrFrom(clicks, impressions),
          // `AvgImpressionPosition` is the documented name — the average rank at
          // which the row was SEEN, which is what an average position means here.
          // `AvgClickPosition` is a different statistic and is not substituted.
          // `AveragePosition`, read previously, does not exist.
          position: avgPosition(r.AvgImpressionPosition),
        });
      }
      return out;
    },

    /**
     * SEO-SYNC-FIX-02 / B-5 — the `Feed` contract.
     *
     * `Feed` carries `Compressed`, `FileSize`, `LastCrawled`, `Status`,
     * `Submitted`, `Type`, `Url` and `UrlCount`. It has NO `Errors` or
     * `Warnings`; the previous code read both, so they were always undefined,
     * and `Submitted`/`LastCrawled` were MS-Ajax literals passed straight to
     * `new Date(...)` as text.
     *
     * `UrlCount` is Bing's count of URLs IN THE FEED — a submission figure, not
     * an indexing figure — so it stays in `discoveredUrls`/`submittedUrls` and
     * never in `indexedUrls`.
     */
    async fetchSitemaps(token, property, bounds) {
      const body = await get(token, 'GetFeeds', { siteUrl: property }, bounds);
      return rows(body.d).map((r) => {
        const urlCount = int64(r.UrlCount);
        return {
          url: String(r.Url ?? ''),
          status: str(r.Status),
          lastSubmittedAt: msAjaxInstant(r.Submitted),
          lastProcessedAt: msAjaxInstant(r.LastCrawled),
          // Not fields of `Feed`. Unknown, so that a sitemap error finding is
          // raised from `Status` alone rather than from a fabricated zero.
          errors: undefined,
          warnings: undefined,
          discoveredUrls: urlCount,
          submittedUrls: urlCount,
          indexedUrls: undefined,
        };
      }).filter((r) => r.url);
    },

    /**
     * The one Bing operation that was already correct: `SubmitUrlBatch` is
     * declared `[WebInvoke(Method = "POST")]`.
     *
     * SEO-SYNC-FIX-02 / B-6. It returns `{"d": null}` and HTTP 200 with no
     * status field, so the previous `num(body.status) ?? 200` reported a
     * confident 200 whether or not one was received. `json()` has already
     * thrown on any non-2xx, so reaching this line IS the acceptance signal —
     * and acceptance of a submission request is not confirmation of indexing,
     * which is what the caller records.
     */
    async submitUrls(token, property, urls) {
      await post(token, 'SubmitUrlBatch', { siteUrl: property, urlList: urls });
      return { accepted: true, status: 200 };
    },
  };
}
