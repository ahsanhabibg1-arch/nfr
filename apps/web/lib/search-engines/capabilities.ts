/** Provider differences are explicit so the UI never implies Google/Bing parity. */
export const SEARCH_PROVIDER_CAPABILITIES = {
  GOOGLE_SEARCH_CONSOLE: {
    label: 'Google Search Console', auth: 'OAuth 2.0', scope: 'https://www.googleapis.com/auth/webmasters.readonly',
    propertyDiscovery: true, urlInspection: true, performance: true, country: true, device: true,
    sitemaps: true, urlSubmission: false, completeIndexingReport: false,
    /** Search Analytics accepts an explicit startDate/endDate the operator chooses. */
    performanceWindow: 'range',
    /** Google reports an index verdict per URL; Bing does not. */
    indexVerdict: true,
    grains: ['DATE', 'QUERY', 'PAGE', 'COUNTRY', 'DEVICE'],
    dashboardUrl: 'https://search.google.com/search-console',
    limitation: 'URL Inspection is per URL and is not the complete Page Indexing report. Search Analytics returns Search Console\u2019s top rows, not a guaranteed exhaustive export, and requests the \u201cweb\u201d type only \u2014 Discover, Google News, Image and Video traffic are excluded. Dates are Google\u2019s reporting days in Pacific Time. Sitemap \u201cindexed\u201d counts are deprecated by Google and are reported as unknown.',
  },
  BING_WEBMASTER: {
    label: 'Bing Webmaster Tools', auth: 'OAuth 2.0', scope: 'webmaster.manage',
    propertyDiscovery: true, urlInspection: true, performance: true, country: false, device: false,
    sitemaps: true, urlSubmission: true, completeIndexingReport: false,
    /**
     * SEO-SYNC-FIX-02 / B-2. GetRankAndTrafficStats, GetQueryStats and
     * GetPageStats take `siteUrl` and nothing else. There is no date parameter
     * in the contract, so a caller-chosen range cannot be honoured and must not
     * be offered.
     */
    performanceWindow: 'provider',
    /**
     * GetUrlInfo returns crawl and discovery facts only \u2014 no index status \u2014 so
     * a Bing inspection can never produce an indexed or not-indexed verdict.
     */
    indexVerdict: false,
    grains: ['DATE', 'QUERY', 'PAGE'],
    dashboardUrl: 'https://www.bing.com/webmasters/',
    limitation: 'Bing chooses the reporting window: the traffic operations accept a site and no date range, so a date range cannot be requested. Query and page statistics are Bing\u2019s own ranked sets, refreshed periodically, and must not be summed into site totals. URL Inspection reports crawl facts only and never an index verdict. Country and device breakdowns, canonical selection and sitemap error counts are not offered by the API and are reported as unknown.',
  },
} as const;

export type SearchProvider = keyof typeof SEARCH_PROVIDER_CAPABILITIES;

export type NormalizedVerdict = 'INDEXED' | 'NOT_INDEXED' | 'UNKNOWN' | 'PARTIAL';

export function normalizeGoogleVerdict(value: unknown): NormalizedVerdict {
  if (value === 'PASS') return 'INDEXED';
  if (value === 'FAIL') return 'NOT_INDEXED';
  if (value === 'PARTIAL') return 'PARTIAL';
  return 'UNKNOWN';
}
export function normalizeBingVerdict(value: unknown): NormalizedVerdict {
  const text = typeof value === 'string' ? value.toLowerCase() : '';
  if (/indexed|available/.test(text) && !/not|blocked|error/.test(text)) return 'INDEXED';
  if (/not indexed|blocked|error|failed/.test(text)) return 'NOT_INDEXED';
  return 'UNKNOWN';
}
