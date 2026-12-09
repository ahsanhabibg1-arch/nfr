/** Provider differences are explicit so the UI never implies Google/Bing parity. */
export const SEARCH_PROVIDER_CAPABILITIES = {
  GOOGLE_SEARCH_CONSOLE: {
    label: 'Google Search Console', auth: 'OAuth 2.0', scope: 'https://www.googleapis.com/auth/webmasters.readonly',
    propertyDiscovery: true, urlInspection: true, performance: true, country: true, device: true,
    sitemaps: true, urlSubmission: false, completeIndexingReport: false,
    dashboardUrl: 'https://search.google.com/search-console',
    limitation: 'URL Inspection is per URL and is not the complete Page Indexing report. Search Analytics returns top rows, not a guaranteed exhaustive export.',
  },
  BING_WEBMASTER: {
    label: 'Bing Webmaster Tools', auth: 'OAuth 2.0', scope: 'webmaster.manage',
    propertyDiscovery: true, urlInspection: true, performance: true, country: false, device: false,
    sitemaps: true, urlSubmission: true, completeIndexingReport: false,
    dashboardUrl: 'https://www.bing.com/webmasters/',
    limitation: 'Bing fields and performance semantics are provider-specific; Google-only canonical, country and device fields are not inferred.',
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
