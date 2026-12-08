import type { MetadataRoute } from 'next';
import { buildSitemapEntries } from '@/lib/seo/sitemapEntries';

/**
 * XML sitemap (Master Requirements §8.2 / Batch 01 §12). Thin route wrapper — eligibility
 * is decided by the shared SEO policy (lib/seo/policy.ts) over each content type's existing
 * rules (lib/seo/sitemapEntries.ts): only published, indexable, self-canonical URLs are
 * listed. Admin, drafts, noindex and canonical-away pages are excluded by construction.
 */
/**
 * SEO-INT-01A (Task G) — BOUND THE STALENESS. 300s, matching the section landings.
 *
 * THE PROBLEM. This route exported no `revalidate`, so Next treated it as a
 * fully static metadata route: generated once and then served from the cache
 * until something in THAT PROCESS called `revalidatePath('/sitemap.xml')`.
 * The SEO mutation actions do call it, which is why an edit appears promptly on
 * the origin that handled it — and exactly why it never appears on the other
 * one. Contabo and Render share the Aiven database but cache independently, and
 * `revalidatePath` does not cross a process boundary, so the origin that did
 * not serve the edit had NO mechanism to ever rebuild its sitemap. A measured
 * `x-nextjs-cache: HIT` with `max-age=0, must-revalidate` is that state: the
 * CDN revalidates against the origin, and the origin keeps answering from a
 * cache with no expiry.
 *
 * A time-based window closes it without new infrastructure. Both origins
 * rebuild within five minutes whichever one took the write, so the worst case
 * becomes "briefly stale" instead of "stale until the next deploy".
 *
 * 300s rather than a shorter value because `buildSitemapEntries` fans out
 * across every content table; the section landings already chose 300s for the
 * same reason, and matching them keeps one number to reason about.
 *
 * WHAT THIS DOES NOT DO. It does not make an edit instant on the peer origin —
 * immediate cross-origin invalidation is SEO-INT-03, which will extend
 * `/api/internal/revalidate` (today its `ALLOWED_PATHS` holds only `/`). It
 * also does not change CDN behaviour: Cloudflare's own cache lifetime is
 * configured outside the application and is not touched here. Those two limits
 * are documented separately in the mission report.
 */
export const revalidate = 300;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildSitemapEntries();
}
