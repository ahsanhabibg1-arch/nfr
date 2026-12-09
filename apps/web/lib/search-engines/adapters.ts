import 'server-only';
import { SEARCH_PROVIDER_CAPABILITIES, normalizeBingVerdict, normalizeGoogleVerdict, type NormalizedVerdict, type SearchProvider } from './capabilities';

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
const json = async (fetcher: Fetcher, url: string, init: RequestInit = {}) => {
  const response = await fetcher(url, { ...init, headers: { accept: 'application/json', ...init.headers }, cache: 'no-store' });
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    throw Object.assign(new Error(`Provider request failed (${response.status}).`), { status: response.status, retryAfter: retry });
  }
  return response.json() as Promise<Record<string, unknown>>;
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const rows = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object') : [];
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const str = (v: unknown) => typeof v === 'string' && v ? v : undefined;

export interface SearchProviderAdapter {
  provider: SearchProvider;
  capabilities: typeof SEARCH_PROVIDER_CAPABILITIES[SearchProvider];
  discoverProperties(token: string): Promise<ProviderProperty[]>;
  inspectUrl(token: string, property: string, url: string): Promise<InspectionEvidence>;
  fetchPerformance(token: string, property: string, from: string, to: string, grain: string): Promise<PerformanceDatum[]>;
  fetchSitemaps(token: string, property: string): Promise<SitemapDatum[]>;
  submitUrls?(token: string, property: string, urls: string[]): Promise<{ accepted: boolean; status: number }>;
}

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
    async fetchPerformance(token, property, from, to, grain) {
      const dimensions = grain === 'DATE' ? ['date'] : grain === 'QUERY' ? ['date', 'query'] : grain === 'PAGE' ? ['date', 'page'] : grain === 'COUNTRY' ? ['date', 'country'] : ['date', 'device'];
      const body = await json(fetcher, `${base}/sites/${encodeURIComponent(property)}/searchAnalytics/query`, { method: 'POST', headers: { ...bearer(token), 'content-type': 'application/json' }, body: JSON.stringify({ startDate: from, endDate: to, dimensions, rowLimit: 25000, dataState: 'final' }) });
      return rows(body.rows).map((row) => { const keys = Array.isArray(row.keys) ? row.keys.map(String) : []; return { day: keys[0] ?? from, grain, ...(grain === 'QUERY' ? { query: keys[1] } : {}), ...(grain === 'PAGE' ? { page: keys[1] } : {}), ...(grain === 'COUNTRY' ? { country: keys[1] } : {}), ...(grain === 'DEVICE' ? { device: keys[1] } : {}), clicks: num(row.clicks) ?? 0, impressions: num(row.impressions) ?? 0, ctr: num(row.ctr), position: num(row.position) }; });
    },
    async fetchSitemaps(token, property) {
      const body = await json(fetcher, `${base}/sites/${encodeURIComponent(property)}/sitemaps`, { headers: bearer(token) });
      return rows(body.sitemap).map((item) => ({ url: String(item.path ?? ''), lastSubmittedAt: str(item.lastSubmitted), lastProcessedAt: str(item.lastDownloaded), errors: num(item.errors), warnings: num(item.warnings), submittedUrls: rows(item.contents).reduce((sum, c) => sum + (num(c.submitted) ?? 0), 0), indexedUrls: rows(item.contents).reduce((sum, c) => sum + (num(c.indexed) ?? 0), 0) })).filter((item) => item.url);
    },
  };
}

export function bingWebmasterAdapter(fetcher: Fetcher = fetch): SearchProviderAdapter {
  const endpoint = async (token: string, method: string, body?: object) => json(fetcher, `https://www.bing.com/webmaster/api.svc/json/${method}`, { method: body ? 'POST' : 'GET', headers: { ...bearer(token), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return {
    provider: 'BING_WEBMASTER', capabilities: SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER,
    async discoverProperties(token) { const body = await endpoint(token, 'GetUserSites'); return rows(body.d).map((site) => ({ id: String(site.Url ?? site.url ?? ''), permission: String(site.Role ?? 'owner'), verified: Boolean(site.IsVerified ?? true) })).filter((site) => site.id); },
    async inspectUrl(token, property, url) { const body = await endpoint(token, 'GetUrlInfo', { siteUrl: property, url }); const r = (body.d as Record<string, unknown> | undefined) ?? {}; const state = str(r.Status) ?? str(r.IndexStatus); return { url, verdict: normalizeBingVerdict(state), coverageState: state, lastCrawlAt: str(r.LastCrawled), pageFetchState: str(r.HttpStatus) }; },
    async fetchPerformance(token, property, from, _to, grain) { const body = await endpoint(token, grain === 'QUERY' ? 'GetQueryStats' : grain === 'PAGE' ? 'GetPageStats' : 'GetRankAndTrafficStats', { siteUrl: property }); return rows(body.d).map((r) => ({ day: str(r.Date)?.slice(0, 10) ?? from, grain, query: grain === 'QUERY' ? str(r.Query) : undefined, page: grain === 'PAGE' ? str(r.Url) : undefined, clicks: num(r.Clicks) ?? 0, impressions: num(r.Impressions) ?? 0, ctr: num(r.Ctr), position: num(r.AveragePosition) })); },
    async fetchSitemaps(token, property) { const body = await endpoint(token, 'GetFeeds', { siteUrl: property }); return rows(body.d).map((r) => ({ url: String(r.Url ?? ''), status: str(r.Status), lastSubmittedAt: str(r.Submitted), lastProcessedAt: str(r.LastCrawled), errors: num(r.Errors), warnings: num(r.Warnings), discoveredUrls: num(r.UrlCount) })).filter((r) => r.url); },
    async submitUrls(token, property, urls) { const body = await endpoint(token, 'SubmitUrlBatch', { siteUrl: property, urlList: urls }); return { accepted: true, status: num(body.status) ?? 200 }; },
  };
}
