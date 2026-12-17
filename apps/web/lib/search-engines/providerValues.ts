/**
 * SEO-SYNC-FIX-02 — coercion of PROVIDER-SHAPED values into our own types.
 *
 * WHY THIS MODULE EXISTS. The adapters read JSON written by two services that
 * disagree with each other, and with us, about how to spell a number and a
 * date. Those disagreements were previously handled inline by `num()` and
 * `str()`, which silently answered `undefined` whenever the provider's spelling
 * was not the one assumed — so a wrong assumption produced a null column rather
 * than a failure, and nothing ever pointed at it.
 *
 * Each helper here is deliberately total (never throws) and deliberately
 * CONSERVATIVE: a value it cannot understand becomes `undefined`, which the
 * callers persist as NULL and the workspace renders as "unknown". That is the
 * project's standing rule — absent evidence is reported as absent, never
 * inferred, never defaulted to zero.
 */

/** A plain finite number. Rejects NaN, Infinity, booleans and strings. */
export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** A non-empty string. */
export const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined;

/**
 * An integer that may arrive as a JSON number OR as a decimal string.
 *
 * SEO-SYNC-FIX-02 / G-1. Google's Search Console `Sitemap` resource types
 * `errors`, `warnings` and `contents[].submitted` as `long` (int64). Google's
 * JSON REST mapping serialises int64 as a STRING, because 2^53 does not fit a
 * JSON number. `num()` rejects strings, so every one of these counters was read
 * as `undefined` — which is why `reconcileSitemapFinding` could never see a
 * Google sitemap error: `(item.errors ?? 0) > 0` was always `0 > 0`.
 *
 * Only a whole, finite, non-negative count is accepted; anything else is
 * unknown rather than zero.
 */
export const int64 = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) && Number.isInteger(v) ? v : undefined;
  if (typeof v !== 'string' || !/^\d+$/.test(v.trim())) return undefined;
  const parsed = Number(v.trim());
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

/**
 * `YYYY-MM-DD`, and only if it names a real calendar day.
 *
 * SEO-SYNC-FIX-02 / B-3. `persistPerformanceChunk` interpolates this straight
 * into `'<day>T00:00:00Z'::timestamptz::date`, so a string PostgreSQL cannot
 * parse aborts the whole batch with SQLSTATE 22007. The round-trip comparison
 * rejects a well-formed but impossible day such as `2026-02-31`, which
 * `Date.parse` would silently roll forward to March.
 */
export const isoDay = (v: unknown): string | undefined => {
  const text = str(v);
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : undefined;
};

/**
 * Bing's MS-Ajax date literal, as an ISO instant.
 *
 * SEO-SYNC-FIX-02 / B-3. `GetRankAndTrafficStats`, `GetQueryStats`,
 * `GetPageStats`, `GetFeeds` and `GetUrlInfo` all serialise dates as
 * `"/Date(1316156400000-0700)/"`: epoch MILLISECONDS, then an optional signed
 * offset. The epoch part is already absolute UTC, so the offset describes the
 * provider's display timezone and must NOT be added again — doing so would
 * shift every Bing row by up to a day.
 *
 * The previous code did `str(r.Date)?.slice(0, 10)`, which yielded the literal
 * text `"/Date(1316"`.
 *
 * An ISO-8601 string is accepted too: Microsoft's own documentation shows the
 * MS-Ajax form, but the live service is not contractually bound to it, and a
 * future ISO response must not regress to `undefined`.
 */
export const msAjaxInstant = (v: unknown): string | undefined => {
  const text = str(v);
  if (!text) return undefined;
  const ajax = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(text);
  if (ajax) {
    const epochMs = Number(ajax[1]);
    if (!Number.isFinite(epochMs)) return undefined;
    const date = new Date(epochMs);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
};

/** The UTC day of an MS-Ajax or ISO date, as `YYYY-MM-DD`. */
export const msAjaxDay = (v: unknown): string | undefined => {
  const instant = msAjaxInstant(v);
  return instant ? instant.slice(0, 10) : undefined;
};

/**
 * Click-through rate, computed ONLY where the inputs support one.
 *
 * SEO-SYNC-FIX-02 / B-4. Bing's `QueryStats` and `RankAndTrafficStats` carry no
 * CTR field at all; the adapter read a non-existent `r.Ctr`. Deriving it is
 * correct, but `0 / 0` is not a rate of zero — it is the absence of a rate, and
 * a stored 0.0 would be read as "nobody clicks this", which is a claim the data
 * does not make. Impressions of zero therefore yield `undefined`.
 */
export const ctrFrom = (clicks: number | undefined, impressions: number | undefined): number | undefined => {
  if (clicks === undefined || impressions === undefined) return undefined;
  if (!Number.isFinite(clicks) || !Number.isFinite(impressions)) return undefined;
  if (impressions <= 0 || clicks < 0) return undefined;
  return clicks / impressions;
};

/**
 * A 1-based average search position.
 *
 * Bing reports `AvgImpressionPosition` and `AvgClickPosition` and uses 0 to mean
 * "no data" (a page with zero impressions reports position 0). Position 0 does
 * not exist in a ranking, so it is unknown rather than "better than first".
 */
export const avgPosition = (v: unknown): number | undefined => {
  const value = num(v);
  return value !== undefined && value > 0 ? value : undefined;
};

/** `rows(x)` for a provider array, dropping anything that is not an object. */
export const rows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object') : [];
