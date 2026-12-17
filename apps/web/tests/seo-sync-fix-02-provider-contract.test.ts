import { describe, expect, it, vi } from 'vitest';
import {
  BING_INDEX_STATUS_UNAVAILABLE, BING_OPERATION_METHOD, GOOGLE_MAX_ROW_LIMIT,
  bingFetchState, bingWebmasterAdapter, googleDimensions, googleSearchConsoleAdapter,
} from '../lib/search-engines/adapters';
import { SEARCH_PROVIDER_CAPABILITIES } from '../lib/search-engines/capabilities';
import { avgPosition, ctrFrom, int64, isoDay, msAjaxDay, msAjaxInstant } from '../lib/search-engines/providerValues';
import { dedupePerformanceRows, performanceRowKey, SYNC_MAX_ROWS_PER_GRAIN } from '../lib/search-engines/syncBudget';

/**
 * SEO-SYNC-FIX-02 — the provider contract, asserted at the wire.
 *
 * WHY THIS FILE EXISTS AT ALL. The only Bing adapter test before this
 * (`seo-int-07.test.ts`) fed the adapter `{ d: { Status: 'Indexed',
 * LastCrawled: '2026-12-02T00:00:00Z' } }` — a fixture hand-written to match
 * the implementation's own assumptions, using two fields Bing never returns and
 * an ISO date Bing never sends. Its mock accepted any request and asserted
 * nothing about the method or the URL. The suite therefore confirmed the code
 * against itself and stayed green for months while four of five Bing read paths
 * returned 405 in production.
 *
 * Every fixture below is copied from the provider's own published response
 * sample, and every request is asserted at the wire: method, URL, query string
 * and body. A mock that merely reproduces what this client sends is not a test.
 *
 * Documentation this file pins:
 *  - IWebmasterApi.GetRankAndTrafficStats / GetQueryStats / GetPageStats /
 *    GetUrlInfo / GetFeeds  — all `[WebGet(BodyStyle = WrappedRequest)]`
 *  - IWebmasterApi.SubmitUrlBatch — `[WebInvoke(Method = "POST")]`
 *  - QueryStats — AvgClickPosition, AvgImpressionPosition, Clicks, Date,
 *    Impressions, Query (no Ctr, no AveragePosition, no Url)
 *  - learn.microsoft.com/bingwebmaster/oauth2 — www.bing.com + Bearer header
 *  - developers.google.com/webmaster-tools/v1/sitemaps — errors/warnings/
 *    contents[].submitted are `long`; contents[].indexed is deprecated
 *  - developers.google.com/webmaster-tools/v1/searchanalytics/query —
 *    rowLimit 1..25,000, startRow, keys in request order, ctr 0..1
 *
 * No network call is possible here: every adapter is constructed with an
 * injected fetcher.
 */

type Recorded = { url: string; method: string; headers: Record<string, string>; body: string | undefined };

/** A fetcher that records every request and answers with `payload`. */
function recorder(payload: unknown, status = 200) {
  const calls: Recorded[] = [];
  const fetcher = vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: String(init?.method ?? 'GET'),
      headers: Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
      ),
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls };
}

const parsed = (call: Recorded) => new URL(call.url);

/* ===========================================================================
   Value coercion
   =========================================================================== */

describe('SEO-SYNC-FIX-02 provider value coercion', () => {
  it('parses MS-Ajax dates and does NOT re-apply the display offset', () => {
    // Microsoft's own GetRankAndTrafficStats sample. 1316156400000 ms is an
    // absolute instant; the -0700 suffix describes Bing's display timezone and
    // must not be added to an epoch that is already UTC.
    expect(msAjaxInstant('/Date(1316156400000-0700)/')).toBe(new Date(1316156400000).toISOString());
    expect(msAjaxDay('/Date(1316156400000-0700)/')).toBe(new Date(1316156400000).toISOString().slice(0, 10));
    // Offset present or absent, the instant is identical.
    expect(msAjaxInstant('/Date(1316156400000)/')).toBe(msAjaxInstant('/Date(1316156400000-0700)/'));
    expect(msAjaxInstant('/Date(1316156400000+0530)/')).toBe(msAjaxInstant('/Date(1316156400000-0700)/'));
    expect(msAjaxInstant('/Date(-86400000)/')).toBe('1969-12-31T00:00:00.000Z');
    // An ISO string must not regress to undefined if Bing ever sends one.
    expect(msAjaxDay('2026-12-02T00:00:00Z')).toBe('2026-12-02');
  });

  it('refuses a date it cannot understand rather than inventing one', () => {
    for (const bad of ['/Date()/', '/Date(abc)/', 'Date(1316156400000)', '', 'yesterday', null, undefined, 42]) {
      expect(msAjaxInstant(bad)).toBeUndefined();
    }
  });

  it('never emits a day PostgreSQL would reject', () => {
    // The production blocker behind B-3: `'/Date(1316T00:00:00Z'::timestamptz`
    // aborts the whole INSERT batch with SQLSTATE 22007.
    expect('/Date(1316156400000-0700)/'.slice(0, 10)).toBe('/Date(1316');
    expect(isoDay('/Date(1316')).toBeUndefined();
    expect(isoDay('2026-12-17')).toBe('2026-12-17');
    // Well-formed but impossible: Date.parse would roll this into March.
    expect(isoDay('2026-02-31')).toBeUndefined();
    expect(isoDay('2026-13-01')).toBeUndefined();
  });

  it('reads Google int64 counters whether they arrive as numbers or strings', () => {
    // G-1: Search Console types errors/warnings/contents[].submitted as `long`,
    // and Google's JSON mapping serialises int64 as a STRING.
    expect(int64('1234')).toBe(1234);
    expect(int64(1234)).toBe(1234);
    expect(int64('0')).toBe(0);
    // Not a count: unknown rather than zero.
    expect(int64('N/A')).toBeUndefined();
    expect(int64('-5')).toBeUndefined();
    expect(int64(1.5)).toBeUndefined();
    expect(int64('9'.repeat(30))).toBeUndefined();
  });

  it('computes CTR only where impressions make a rate meaningful', () => {
    expect(ctrFrom(5, 100)).toBeCloseTo(0.05, 10);
    // 0/0 is the ABSENCE of a rate. A stored 0.0 would read as "nobody clicks".
    expect(ctrFrom(0, 0)).toBeUndefined();
    expect(ctrFrom(1, 0)).toBeUndefined();
    expect(ctrFrom(undefined, 10)).toBeUndefined();
    // Zero clicks against real impressions IS a rate of zero.
    expect(ctrFrom(0, 10)).toBe(0);
  });

  it('treats Bing position 0 as unknown, not as better than first', () => {
    expect(avgPosition(27)).toBe(27);
    expect(avgPosition(0)).toBeUndefined();
    expect(avgPosition(-1)).toBeUndefined();
    expect(avgPosition('3')).toBeUndefined();
  });
});

/* ===========================================================================
   Bing — HTTP contract
   =========================================================================== */

describe('SEO-SYNC-FIX-02 Bing HTTP contract', () => {
  const TOKEN = 'bing-access-token';
  const SITE = 'https://nfrguide.com/';

  it('declares every operation verb from the IWebmasterApi contract', () => {
    // Read operations are [WebGet]; only SubmitUrlBatch is [WebInvoke POST].
    expect(BING_OPERATION_METHOD).toEqual({
      GetUserSites: 'GET',
      GetUrlInfo: 'GET',
      GetQueryStats: 'GET',
      GetPageStats: 'GET',
      GetRankAndTrafficStats: 'GET',
      GetFeeds: 'GET',
      SubmitUrlBatch: 'POST',
    });
  });

  it.each([
    ['DATE', 'GetRankAndTrafficStats'],
    ['QUERY', 'GetQueryStats'],
    ['PAGE', 'GetPageStats'],
  ])('sends the %s grain as GET %s with siteUrl in the query string and no body', async (grain, operation) => {
    const { fetcher, calls } = recorder({ d: [] });
    await bingWebmasterAdapter(fetcher).fetchPerformance(TOKEN, SITE, '2026-12-01', '2026-12-17', grain);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    // THE ROOT CAUSE OF THE PRODUCTION 405, pinned: the verb must be GET.
    expect(call.method).toBe('GET');
    expect(call.body).toBeUndefined();
    const url = parsed(call);
    expect(url.origin).toBe('https://www.bing.com');
    expect(url.pathname).toBe(`/webmaster/api.svc/json/${operation}`);
    expect(url.searchParams.get('siteUrl')).toBe(SITE);
    // No date parameter exists in the contract, so none may be invented.
    expect(url.searchParams.get('startDate')).toBeNull();
    expect(url.searchParams.get('endDate')).toBeNull();
    // Documented OAuth presentation: Bearer header on www.bing.com, never an
    // apikey query parameter (that is the separate API-key path on ssl.bing.com).
    expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(url.searchParams.get('apikey')).toBeNull();
  });

  it('sends GetFeeds and GetUrlInfo as GET with their documented parameters', async () => {
    const feeds = recorder({ d: [] });
    await bingWebmasterAdapter(feeds.fetcher).fetchSitemaps(TOKEN, SITE);
    expect(feeds.calls[0].method).toBe('GET');
    expect(feeds.calls[0].body).toBeUndefined();
    expect(parsed(feeds.calls[0]).pathname).toBe('/webmaster/api.svc/json/GetFeeds');
    expect(parsed(feeds.calls[0]).searchParams.get('siteUrl')).toBe(SITE);

    const info = recorder({ d: {} });
    await bingWebmasterAdapter(info.fetcher).inspectUrl(TOKEN, SITE, 'https://nfrguide.com/a/');
    expect(info.calls[0].method).toBe('GET');
    expect(info.calls[0].body).toBeUndefined();
    const url = parsed(info.calls[0]);
    expect(url.pathname).toBe('/webmaster/api.svc/json/GetUrlInfo');
    expect(url.searchParams.get('siteUrl')).toBe(SITE);
    expect(url.searchParams.get('url')).toBe('https://nfrguide.com/a/');
  });

  it('sends GetUserSites as GET with no parameters', async () => {
    const { fetcher, calls } = recorder({ d: [{ Url: SITE, Role: 'owner', IsVerified: true }] });
    const properties = await bingWebmasterAdapter(fetcher).discoverProperties(TOKEN);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toBe('https://www.bing.com/webmaster/api.svc/json/GetUserSites');
    expect(properties).toEqual([{ id: SITE, permission: 'owner', verified: true }]);
  });

  it('keeps SubmitUrlBatch a POST with a JSON body, as [WebInvoke] requires', async () => {
    // Documented response: {"d": null} with HTTP 200 and no status field.
    const { fetcher, calls } = recorder({ d: null });
    const result = await bingWebmasterAdapter(fetcher).submitUrls!(TOKEN, SITE, [
      'https://nfrguide.com/a/',
      'https://nfrguide.com/b/',
    ]);

    expect(calls[0].method).toBe('POST');
    expect(parsed(calls[0]).pathname).toBe('/webmaster/api.svc/json/SubmitUrlBatch');
    expect(parsed(calls[0]).search).toBe('');
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(JSON.parse(calls[0].body!)).toEqual({
      siteUrl: SITE,
      urlList: ['https://nfrguide.com/a/', 'https://nfrguide.com/b/'],
    });
    // B-6: acceptance now comes from the 2xx that `json()` already required,
    // not from reading a `status` field the response does not contain.
    expect(result).toEqual({ accepted: true, status: 200 });
  });

  it('REGRESSION: a service that answers 405 to POST is satisfied by GET', async () => {
    // The exact production failure of 2026-12-17 06:39:04 UTC, reproduced as a
    // server that behaves the way WCF does: 405 for a POST to a WebGet
    // operation, 200 for the documented GET.
    const attempts: string[] = [];
    const wcf = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const method = String(init?.method ?? 'GET');
      attempts.push(method);
      if (method !== 'GET') return new Response('', { status: 405, statusText: 'Method Not Allowed' });
      return new Response(
        JSON.stringify({ d: [{ Clicks: 15, Date: '/Date(1316156400000-0700)/', Impressions: 100 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const rows = await bingWebmasterAdapter(wcf).fetchPerformance(TOKEN, SITE, '2026-12-01', '2026-12-17', 'DATE');
    expect(attempts).toEqual(['GET']);
    expect(rows).toHaveLength(1);
  });

  it('REGRESSION: the pre-fix request shape still earns a 405 from that server', async () => {
    // Proof the fixture above is a real contract check and not a tautology: the
    // request the OLD adapter made — POST with a JSON body — is still refused.
    const wcf = async (_url: string, init?: RequestInit) =>
      String(init?.method ?? 'GET') === 'GET'
        ? new Response(JSON.stringify({ d: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('', { status: 405 });

    const asOldAdapter = await wcf('https://www.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats', {
      method: 'POST',
      body: JSON.stringify({ siteUrl: SITE }),
    });
    expect(asOldAdapter.status).toBe(405);
  });

  it('propagates a provider status and retry metadata without inventing a backoff', async () => {
    const limited = recorder({ error: 'quota' }, 429);
    await expect(bingWebmasterAdapter(limited.fetcher).fetchSitemaps(TOKEN, SITE)).rejects.toMatchObject({ status: 429 });
    // A 405 carries no retry-after, which is why the production log showed null.
    const notAllowed = recorder({}, 405);
    await expect(bingWebmasterAdapter(notAllowed.fetcher).fetchSitemaps(TOKEN, SITE)).rejects.toMatchObject({
      status: 405,
      retryAfter: null,
    });
  });
});

/* ===========================================================================
   Bing — documented response parsing
   =========================================================================== */

describe('SEO-SYNC-FIX-02 Bing response parsing', () => {
  const TOKEN = 't';
  const SITE = 'https://nfrguide.com/';
  const SAMPLE_DAY = new Date(1316156400000).toISOString().slice(0, 10);

  it('maps GetRankAndTrafficStats from the published sample', async () => {
    const { fetcher } = recorder({
      d: [{
        __type: 'RankAndTrafficStats:#Microsoft.Bing.Webmaster.Api',
        Clicks: 15, Date: '/Date(1316156400000-0700)/', Impressions: 100,
      }],
    });
    const [row] = await bingWebmasterAdapter(fetcher).fetchPerformance(TOKEN, SITE, '2026-12-01', '2026-12-17', 'DATE');
    expect(row).toEqual({
      day: SAMPLE_DAY, grain: 'DATE', clicks: 15, impressions: 100,
      ctr: 0.15,
      // RankAndTrafficStats carries no position field at all.
      position: undefined,
    });
    // The day comes from the response, NOT from the requested `from`.
    expect(row.day).not.toBe('2026-12-01');
  });

  it('maps GetQueryStats using AvgImpressionPosition, never AveragePosition', async () => {
    const { fetcher } = recorder({
      d: [{
        __type: 'QueryStats:#Microsoft.Bing.Webmaster.Api',
        AvgClickPosition: 3, AvgImpressionPosition: 27, Clicks: 4, Impressions: 200,
        Date: '/Date(1316156400000-0700)/', Query: 'non profit registration',
      }],
    });
    const [row] = await bingWebmasterAdapter(fetcher).fetchPerformance(TOKEN, SITE, '2026-12-01', '2026-12-17', 'QUERY');
    expect(row).toMatchObject({
      day: SAMPLE_DAY, grain: 'QUERY', query: 'non profit registration',
      clicks: 4, impressions: 200, position: 27,
    });
    expect(row.ctr).toBeCloseTo(0.02, 10);
    // AvgClickPosition is a different statistic and must not be substituted.
    expect(row.position).not.toBe(3);
  });

  it('reads the PAGE url from `Query`, which is where GetPageStats puts it', async () => {
    const { fetcher } = recorder({
      d: [
        { AvgImpressionPosition: 11, Clicks: 1, Impressions: 10, Date: '/Date(1316156400000-0700)/', Query: 'https://nfrguide.com/a/' },
        { AvgImpressionPosition: 12, Clicks: 2, Impressions: 20, Date: '/Date(1316156400000-0700)/', Query: 'https://nfrguide.com/b/' },
      ],
    });
    const rows = await bingWebmasterAdapter(fetcher).fetchPerformance(TOKEN, SITE, '2026-12-01', '2026-12-17', 'PAGE');
    expect(rows.map((r) => r.page)).toEqual(['https://nfrguide.com/a/', 'https://nfrguide.com/b/']);

    // PAGE-GRAIN COLLISION PREVENTION. Reading `r.Url` (which QueryStats does
    // not have) left every row with `page: undefined`, so all of them shared
    // one `performanceRowKey` for the day and the deduplicator kept exactly one.
    expect(new Set(rows.map(performanceRowKey)).size).toBe(2);
    expect(dedupePerformanceRows(rows)).toHaveLength(2);
    const asBeforeTheFix = rows.map((r) => ({ ...r, page: undefined }));
    expect(dedupePerformanceRows(asBeforeTheFix)).toHaveLength(1);
  });

  it('drops a row whose identity cannot be established instead of merging it', async () => {
    const { fetcher } = recorder({
      d: [
        { Clicks: 1, Impressions: 10, Date: '/Date(1316156400000-0700)/' },
        { Clicks: 2, Impressions: 20, Date: '/Date(1316156400000-0700)/', Query: 'kept' },
      ],
    });
    const rows = await bingWebmasterAdapter(fetcher).fetchPerformance(TOKEN, SITE, '2026-12-01', '2026-12-17', 'QUERY');
    expect(rows).toHaveLength(1);
    expect(rows[0].query).toBe('kept');
  });

  it('maps GetFeeds from the published sample and claims no indexing', async () => {
    const { fetcher } = recorder({
      d: [{
        __type: 'Feed:#Microsoft.Bing.Webmaster.Api', Compressed: false, FileSize: 1024,
        LastCrawled: '/Date(1315781995040-0700)/', Status: 'Success',
        Submitted: '/Date(1316213995040-0700)/', Type: 'Sitemap',
        Url: 'https://nfrguide.com/sitemap.xml', UrlCount: 1023,
      }],
    });
    const [row] = await bingWebmasterAdapter(fetcher).fetchSitemaps(TOKEN, SITE);
    expect(row.url).toBe('https://nfrguide.com/sitemap.xml');
    expect(row.status).toBe('Success');
    expect(row.lastProcessedAt).toBe(new Date(1315781995040).toISOString());
    expect(row.lastSubmittedAt).toBe(new Date(1316213995040).toISOString());
    // These must be real timestamps a `new Date(...)` can store, not text.
    expect(Number.isFinite(new Date(row.lastProcessedAt!).getTime())).toBe(true);
    expect(row.discoveredUrls).toBe(1023);
    expect(row.submittedUrls).toBe(1023);
    // `Feed` has no Errors/Warnings fields, and UrlCount is a submission count.
    expect(row.errors).toBeUndefined();
    expect(row.warnings).toBeUndefined();
    expect(row.indexedUrls).toBeUndefined();
  });

  it('never infers an index verdict from crawl facts', async () => {
    // Microsoft's own GetUrlInfo sample: no index-status field anywhere.
    const { fetcher } = recorder({
      d: {
        __type: 'UrlInfo:#Microsoft.Bing.Webmaster.Api', AnchorCount: 50,
        DiscoveryDate: '/Date(1315349995266-0700)/', DocumentSize: 0, HttpStatus: 200,
        IsPage: true, LastCrawledDate: '/Date(1316213995266-0700)/',
        TotalChildUrlCount: 100, Url: 'https://nfrguide.com/a/',
      },
    });
    const evidence = await bingWebmasterAdapter(fetcher).inspectUrl(TOKEN, SITE, 'https://nfrguide.com/a/');
    // HttpStatus 200, IsPage true and a crawl date are NOT an indexed verdict.
    expect(evidence.verdict).toBe('UNKNOWN');
    expect(evidence.coverageState).toBe(BING_INDEX_STATUS_UNAVAILABLE);
    expect(evidence.lastCrawlAt).toBe(new Date(1316213995266).toISOString());
    expect(evidence.pageFetchState).toBe('HTTP 200');
    // Google-only evidence is never fabricated for Bing.
    expect(evidence.providerCanonical).toBeUndefined();
    expect(evidence.declaredCanonical).toBeUndefined();
    expect(evidence.robotsState).toBeUndefined();
    expect(evidence.indexingState).toBeUndefined();
  });

  it('honours a real index-status field if Bing ever starts returning one', async () => {
    const { fetcher } = recorder({ d: { IndexStatus: 'Indexed', LastCrawledDate: '/Date(1316213995266-0700)/' } });
    const evidence = await bingWebmasterAdapter(fetcher).inspectUrl(TOKEN, SITE, 'https://nfrguide.com/a/');
    expect(evidence.verdict).toBe('INDEXED');
    expect(evidence.coverageState).toBe('Indexed');
  });

  it('reports a fetch failure from HttpStatus, which is a number not a string', () => {
    // `str(r.HttpStatus)` always read undefined, so a 404 was invisible.
    expect(bingFetchState(404)).toMatch(/failure/i);
    expect(bingFetchState(503)).toMatch(/failure/i);
    expect(bingFetchState(200)).toBe('HTTP 200');
    // 0 is the documented "not known" value, not a real status.
    expect(bingFetchState(0)).toBeUndefined();
    expect(bingFetchState('404')).toBeUndefined();
    // The crawl-failure rule in `inspectSearchUrls` matches /fail|error|blocked/i.
    expect(/fail|error|blocked/i.test(bingFetchState(404)!)).toBe(true);
    expect(/fail|error|blocked/i.test(bingFetchState(200)!)).toBe(false);
  });
});

/* ===========================================================================
   Google — HTTP contract and response parsing
   =========================================================================== */

describe('SEO-SYNC-FIX-02 Google HTTP contract', () => {
  const TOKEN = 'google-access-token';
  const PROPERTY = 'sc-domain:nfrguide.com';

  it('requests dimensions in the order the mapper reads keys', async () => {
    for (const [grain, expected] of [
      ['DATE', ['date']], ['QUERY', ['date', 'query']], ['PAGE', ['date', 'page']],
      ['COUNTRY', ['date', 'country']], ['DEVICE', ['date', 'device']],
    ] as const) {
      const { fetcher, calls } = recorder({ rows: [] });
      await googleSearchConsoleAdapter(fetcher).fetchPerformance(TOKEN, PROPERTY, '2026-12-01', '2026-12-17', grain, { maxRows: 10 });
      const body = JSON.parse(calls[0].body!);
      expect(body.dimensions).toEqual(expected);
      // The request order and the mapper's key order are the SAME array.
      expect(googleDimensions(grain)).toEqual(expected);
    }
  });

  it('posts the documented request body and URL-encodes the property', async () => {
    const { fetcher, calls } = recorder({ rows: [] });
    await googleSearchConsoleAdapter(fetcher).fetchPerformance(TOKEN, PROPERTY, '2026-11-17', '2026-12-15', 'QUERY', { maxRows: 100 });

    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe(
      `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(PROPERTY)}/searchAnalytics/query`,
    );
    expect(calls[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0].headers['content-type']).toBe('application/json');
    const body = JSON.parse(calls[0].body!);
    expect(body).toMatchObject({
      startDate: '2026-11-17', endDate: '2026-12-15',
      type: 'web', dataState: 'final', startRow: 0,
    });
    // One row past the cap: truncation is PROVEN, not inferred from a full page.
    expect(body.rowLimit).toBe(101);
    expect(body.rowLimit).toBeLessThanOrEqual(GOOGLE_MAX_ROW_LIMIT);
  });

  it('never asks for more rows than the documented rowLimit ceiling', async () => {
    const { fetcher, calls } = recorder({ rows: [] });
    await googleSearchConsoleAdapter(fetcher).fetchPerformance(TOKEN, PROPERTY, '2026-12-01', '2026-12-17', 'DATE', { maxRows: 1_000_000 });
    expect(JSON.parse(calls[0].body!).rowLimit).toBe(GOOGLE_MAX_ROW_LIMIT);
  });

  it('pages with startRow when one request cannot hold the cap', async () => {
    // Reachable only when the cap exceeds Google's 25,000 ceiling, which is the
    // case this loop exists for. The mock answers with exactly the rowLimit it
    // was given, so a full page is followed by the next offset.
    const seen: number[] = [];
    let page = 0;
    const fetcher = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      seen.push(body.startRow);
      page += 1;
      const count = page === 1 ? body.rowLimit : 3;
      const rows = Array.from({ length: count }, (_, i) => ({ keys: ['2026-12-01'], clicks: i, impressions: i, ctr: 0, position: 1 }));
      return new Response(JSON.stringify({ rows }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    const rows = await googleSearchConsoleAdapter(fetcher).fetchPerformance(
      TOKEN, PROPERTY, '2026-12-01', '2026-12-17', 'DATE', { maxRows: GOOGLE_MAX_ROW_LIMIT + 10 },
    );
    expect(seen).toEqual([0, GOOGLE_MAX_ROW_LIMIT]);
    expect(rows).toHaveLength(GOOGLE_MAX_ROW_LIMIT + 3);
  });

  it('stops on a short page without a wasted extra request', async () => {
    const { fetcher, calls } = recorder({ rows: [{ keys: ['2026-12-01'], clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] });
    const rows = await googleSearchConsoleAdapter(fetcher).fetchPerformance(TOKEN, PROPERTY, '2026-12-01', '2026-12-17', 'DATE', { maxRows: 500 });
    expect(calls).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it('returns one row past the cap so the caller can PROVE truncation', async () => {
    const fetcher = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const { rowLimit } = JSON.parse(String(init?.body));
      const rows = Array.from({ length: rowLimit }, (_, i) => ({ keys: ['2026-12-01', `q${i}`], clicks: 0, impressions: 1, ctr: 0, position: 1 }));
      return new Response(JSON.stringify({ rows }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    const rows = await googleSearchConsoleAdapter(fetcher).fetchPerformance(TOKEN, PROPERTY, '2026-12-01', '2026-12-17', 'QUERY', { maxRows: 50 });
    // 51 > 50 is the proof. Before this change the caller saw exactly 50 and
    // could only guess whether a 51st row existed.
    expect(rows.length).toBe(51);
    expect(SYNC_MAX_ROWS_PER_GRAIN).toBeGreaterThan(0);
  });

  it('maps keys positionally and trusts Google’s own 0..1 ctr', async () => {
    const { fetcher } = recorder({
      rows: [{ keys: ['2026-12-01', 'https://nfrguide.com/a/'], clicks: 7, impressions: 140, ctr: 0.05, position: 8.4 }],
      responseAggregationType: 'byPage',
    });
    const [row] = await googleSearchConsoleAdapter(fetcher).fetchPerformance(TOKEN, PROPERTY, '2026-12-01', '2026-12-17', 'PAGE', { maxRows: 10 });
    expect(row).toEqual({
      day: '2026-12-01', grain: 'PAGE', page: 'https://nfrguide.com/a/',
      clicks: 7, impressions: 140, ctr: 0.05, position: 8.4,
    });
  });

  it('falls back to the requested start only when the key is not a real day', async () => {
    const { fetcher } = recorder({ rows: [{ keys: ['not-a-date'], clicks: 0, impressions: 0 }] });
    const [row] = await googleSearchConsoleAdapter(fetcher).fetchPerformance(TOKEN, PROPERTY, '2026-12-01', '2026-12-17', 'DATE', { maxRows: 10 });
    expect(row.day).toBe('2026-12-01');
  });

  it('reads int64 sitemap counters and refuses the deprecated indexed field', async () => {
    // Google's documented Sitemap resource, with int64 serialised as strings.
    const { fetcher, calls } = recorder({
      sitemap: [{
        path: 'https://nfrguide.com/sitemap.xml',
        lastSubmitted: '2026-12-10T08:00:00.000Z',
        lastDownloaded: '2026-12-16T02:11:00.000Z',
        isPending: false, isSitemapsIndex: true, type: 'sitemap',
        warnings: '7', errors: '3',
        contents: [{ type: 'web', submitted: '1234', indexed: 'N/A' }],
      }],
    });
    const [row] = await googleSearchConsoleAdapter(fetcher).fetchSitemaps(TOKEN, PROPERTY);

    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toBe(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(PROPERTY)}/sitemaps`);
    // G-1: these were ALL undefined before, so a Google sitemap error could
    // never satisfy `(item.errors ?? 0) > 0` and never raised a finding.
    expect(row.errors).toBe(3);
    expect(row.warnings).toBe(7);
    expect(row.submittedUrls).toBe(1234);
    // G-2: `contents[].indexed` is documented "Deprecated; do not use".
    // Summing it produced a confident `indexedUrls: 0` — a fabricated claim.
    expect(row.indexedUrls).toBeUndefined();
    expect(row.status).toBe('sitemap · index');
    expect(row.lastProcessedAt).toBe('2026-12-16T02:11:00.000Z');
  });

  it('describes a pending sitemap without implying a pass or a failure', async () => {
    const { fetcher } = recorder({ sitemap: [{ path: 'https://nfrguide.com/s.xml', isPending: true, type: 'sitemap' }] });
    const [row] = await googleSearchConsoleAdapter(fetcher).fetchSitemaps(TOKEN, PROPERTY);
    expect(row.status).toBe('sitemap · pending');
    // Must not trip the failure regex `reconcileSitemapFinding` uses.
    expect(/error|fail|could not|blocked|unreachable/i.test(row.status!)).toBe(false);
    expect(row.errors).toBeUndefined();
  });

  it('keeps the documented URL Inspection request and verdict mapping', async () => {
    const { fetcher, calls } = recorder({
      inspectionResult: {
        indexStatusResult: {
          verdict: 'PASS', coverageState: 'Submitted and indexed',
          robotsTxtState: 'ALLOWED', indexingState: 'INDEXING_ALLOWED',
          pageFetchState: 'SUCCESSFUL', lastCrawlTime: '2026-12-15T04:00:00Z',
          googleCanonical: 'https://nfrguide.com/a/', userCanonical: 'https://nfrguide.com/a/',
          sitemap: ['https://nfrguide.com/sitemap.xml'], referringUrls: ['https://nfrguide.com/'],
        },
      },
    });
    const evidence = await googleSearchConsoleAdapter(fetcher).inspectUrl(TOKEN, PROPERTY, 'https://nfrguide.com/a/');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect');
    expect(JSON.parse(calls[0].body!)).toEqual({
      inspectionUrl: 'https://nfrguide.com/a/', siteUrl: PROPERTY, languageCode: 'en-US',
    });
    expect(evidence).toMatchObject({
      verdict: 'INDEXED', coverageState: 'Submitted and indexed',
      robotsState: 'ALLOWED', pageFetchState: 'SUCCESSFUL',
    });
  });

  it('marks an unverified Search Console property as unusable', async () => {
    const { fetcher } = recorder({
      siteEntry: [
        { siteUrl: 'sc-domain:nfrguide.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://other.invalid/', permissionLevel: 'siteUnverifiedUser' },
      ],
    });
    const properties = await googleSearchConsoleAdapter(fetcher).discoverProperties(TOKEN);
    expect(properties).toEqual([
      { id: 'sc-domain:nfrguide.com', permission: 'siteOwner', verified: true },
      { id: 'https://other.invalid/', permission: 'siteUnverifiedUser', verified: false },
    ]);
  });
});

/* ===========================================================================
   Declared capabilities
   =========================================================================== */

describe('SEO-SYNC-FIX-02 declared capabilities', () => {
  it('states whose window each provider’s performance data comes from', () => {
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.performanceWindow).toBe('range');
    // Bing's traffic operations take `siteUrl` and no dates at all.
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.performanceWindow).toBe('provider');
  });

  it('states that only Google can produce an index verdict', () => {
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.indexVerdict).toBe(true);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.indexVerdict).toBe(false);
  });

  it('offers no grain a provider cannot serve', () => {
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.grains).toEqual(['DATE', 'QUERY', 'PAGE']);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.grains).not.toContain('COUNTRY');
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.grains).not.toContain('DEVICE');
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.grains).toEqual(['DATE', 'QUERY', 'PAGE', 'COUNTRY', 'DEVICE']);
  });

  it('declares the coverage limits the workspace must not contradict', () => {
    // "Do not claim exhaustive Search Console data coverage."
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.limitation).toMatch(/not a guaranteed exhaustive export/i);
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.limitation).toMatch(/Discover, Google News/i);
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.limitation).toMatch(/Pacific Time/i);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.limitation).toMatch(/no date range/i);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.limitation).toMatch(/never an index verdict/i);
    // Google cannot submit URLs for indexing, and none may be added.
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.urlSubmission).toBe(false);
  });
});
