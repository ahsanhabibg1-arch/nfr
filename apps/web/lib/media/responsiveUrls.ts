import 'server-only';
import { cache } from 'react';
import { prisma } from '../db';
import { buildResponsiveSources } from './imageMeta';
import { getStorage } from './storage';

/**
 * SPEED-01 — resolve responsive delivery metadata for an image that is only
 * known by its URL.
 *
 * WHY THIS EXISTS. Most image surfaces reach the renderer through a Prisma
 * relation (`heroMedia`, `heroAsset`), so `buildResponsiveSources` can be fed
 * directly from the selected row. Several do not: site branding, directory hero
 * images and competitor portraits store a free-form URL string that an operator
 * picked in the Media Library. Those surfaces were shipping the full-resolution
 * original because nothing connected the URL back to the derivatives the upload
 * pipeline had already generated.
 *
 * This module is that one connection, and it is deliberately the ONLY one:
 * every such call site goes through it instead of writing its own Prisma
 * lookup, which is what the first pass at branding did.
 *
 * COST CONTROL (SPEED-01 §9). The site runs on constrained hosting, so:
 *  - a URL maps to `MediaAsset.storageKey`, which is `@unique`, by stripping a
 *    known prefix — no `LIKE`, no scan, no new column and no migration;
 *  - many URLs resolve in ONE `findMany`, never one query per image;
 *  - the query is wrapped in React's `cache`, so repeated resolution inside a
 *    single render pass costs nothing;
 *  - the batch is capped, so a page cannot turn an operator's list into an
 *    unbounded `IN (...)`;
 *  - nothing is generated, written or transformed here. It reads metadata the
 *    pipeline recorded at upload time.
 *
 * Derivative URLs are produced by the same `getStorage().publicUrl`, i.e. the
 * gated `/api/media/<key>` proxy, so the publication gate is unchanged: a draft
 * asset's variants are no more reachable than its original.
 */

export interface ResponsiveImage {
  /** `srcset` of stored derivatives, or undefined when there is nothing safe to offer. */
  srcSet?: string;
  /** Intrinsic pixel size of the original, for `width`/`height` attributes. */
  width?: number;
  height?: number;
}

const EMPTY: ResponsiveImage = {};

/** The prefix every storage adapter's `publicUrl` produces. */
const MEDIA_URL_PREFIX = '/api/media/';

/**
 * Upper bound on one batch. A directory page renders a handful of operator
 * images; anything beyond this is a bug or an attempt to make the database do
 * expensive work, and silently truncating is better than either.
 */
const MAX_BATCH = 40;

/**
 * The `storageKey` a public media URL refers to, or null when the URL is not
 * one of ours (an absolute external URL, a `/images/...` static file, a data
 * URI). Query strings and hashes are discarded; `..` is refused outright so a
 * crafted URL cannot be used to probe keys outside the media namespace.
 */
export function mediaStorageKeyFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith(MEDIA_URL_PREFIX)) return null;
  const key = decodeURIComponent(trimmed.slice(MEDIA_URL_PREFIX.length).split(/[?#]/)[0] ?? '');
  if (!key || key.includes('..')) return null;
  return key;
}

/**
 * One batched lookup, memoised per render pass. The cache key has to be a
 * primitive for `cache` to deduplicate, hence the joined string rather than an
 * array argument.
 */
const lookupByKeys = cache(async (joinedKeys: string): Promise<Map<string, ResponsiveImage>> => {
  const keys = joinedKeys.split('\u0000').filter(Boolean);
  const out = new Map<string, ResponsiveImage>();
  if (keys.length === 0) return out;
  try {
    const rows = await prisma.mediaAsset.findMany({
      where: { storageKey: { in: keys } },
      // `bytes` (SPEED-04-FIX-01): see the byte guard in `buildResponsiveSources`.
      select: { storageKey: true, url: true, width: true, height: true, derivatives: true, bytes: true },
    });
    const storage = getStorage();
    for (const row of rows) {
      const responsive = buildResponsiveSources(
        row.derivatives,
        { key: row.storageKey, url: row.url, width: row.width, bytes: row.bytes },
        (key) => storage.publicUrl(key),
      );
      out.set(row.storageKey, {
        srcSet: responsive.srcSet,
        width: row.width ?? undefined,
        height: row.height ?? undefined,
      });
    }
  } catch {
    // An image surface must never be the reason a page fails to render. With no
    // metadata the caller simply omits `srcset` and serves the original, which
    // is exactly today's behaviour.
    return out;
  }
  return out;
});

/** Resolve many URLs at once. Keys of the returned map are the URLs as passed. */
export async function resolveResponsiveImages(
  urls: (string | null | undefined)[],
): Promise<Map<string, ResponsiveImage>> {
  const byUrl = new Map<string, ResponsiveImage>();
  const keyForUrl = new Map<string, string>();
  for (const url of urls) {
    const key = mediaStorageKeyFromUrl(url);
    if (!key || !url) continue;
    if (!keyForUrl.has(url)) keyForUrl.set(url, key);
  }
  if (keyForUrl.size === 0) return byUrl;
  const keys = [...new Set(keyForUrl.values())].sort().slice(0, MAX_BATCH);
  const resolved = await lookupByKeys(keys.join('\u0000'));
  for (const [url, key] of keyForUrl) {
    const hit = resolved.get(key);
    if (hit) byUrl.set(url, hit);
  }
  return byUrl;
}

/** Resolve a single URL. Returns an empty object when nothing is known. */
export async function resolveResponsiveImage(
  url: string | null | undefined,
): Promise<ResponsiveImage> {
  if (!url || !mediaStorageKeyFromUrl(url)) return EMPTY;
  return (await resolveResponsiveImages([url])).get(url) ?? EMPTY;
}
