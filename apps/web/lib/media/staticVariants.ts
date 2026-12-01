import manifest from './staticVariants.generated.json';

/**
 * SPEED-01 — responsive delivery for the STATIC editorial images under
 * `public/assets/images/`.
 *
 * WHY A SECOND RESOLVER. `buildResponsiveSources` and `responsiveUrls.ts` cover
 * images the Media Library manages. They cannot help the images this site
 * actually ships: every public photograph is one of four ~1 MB JPEGs committed
 * to `public/assets/images/`, referenced by a bare `/assets/images/…` path.
 * Those rows carry no width, no height and no `derivatives`, so every surface —
 * homepage hero, discipline cards, article heroes — was serving the
 * full-resolution original to a 320px card.
 *
 * This module is the delivery half of that fix. The variants themselves are
 * produced offline by `scripts/generate-static-image-variants.mts` into the
 * generated manifest this file imports, so answering "what `srcset` does this
 * path get?" is a map lookup:
 *
 *  - PURE and SYNCHRONOUS, with no `server-only` marker, so the client
 *    components that render cards (`CompetitionSection`, `LatestCoverage`) can
 *    call it in render exactly as the server components do;
 *  - NO DATABASE and NO REQUEST-TIME WORK — nothing is measured, transformed or
 *    queried per request (SPEED-01 §9);
 *  - NO NEW ROUTE — the files sit beside their originals and are served by the
 *    same static handler, with its existing immutable caching;
 *  - SAFE BY OMISSION — a path with no manifest entry returns nothing and the
 *    caller renders the original exactly as it does today, which is what makes
 *    this safe to apply through shared components.
 *
 * The ORIGINAL is deliberately never a `srcset` candidate: the generator emits
 * a WebP at the source's own width, so the widest candidate is already the full
 * picture at a fraction of the bytes. Advertising the JPEG as well would let a
 * wide viewport step back up to it and undo the saving.
 */

export interface StaticVariantSource {
  /** `srcset` over the generated WebP variants, or undefined when unavailable. */
  srcSet?: string;
  /** Intrinsic size of the ORIGINAL, for the `width`/`height` attributes. */
  width?: number;
  height?: number;
}

interface ManifestEntry {
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  variants: { file: string; width: number; height: number; bytes: number }[];
}

const ENTRIES = manifest as unknown as Record<string, ManifestEntry>;

const EMPTY: StaticVariantSource = {};

/** Strip a query string or hash so a cache-busted path still matches. */
function normalise(src: string): string {
  return src.trim().split(/[?#]/)[0] ?? '';
}

/**
 * What a static `/assets/images/…` path should be delivered as.
 *
 * Returns `{}` for every other kind of src — a managed `/api/media/…` URL (the
 * DAM resolvers own those), an absolute external URL, a data URI, or a static
 * image that has no generated variants yet.
 */
export function staticResponsiveSource(src: string | null | undefined): StaticVariantSource {
  if (!src) return EMPTY;
  const entry = ENTRIES[normalise(src)];
  if (!entry) return EMPTY;
  const candidates = entry.variants
    .filter((v) => v.width > 0)
    .sort((a, b) => a.width - b.width);
  // A single candidate is pointless: the browser has no choice to make, and a
  // lone small variant would be upscaled into a large box.
  return {
    srcSet: candidates.length >= 2
      ? candidates.map((v) => `${v.file} ${v.width}w`).join(', ')
      : undefined,
    width: entry.width || undefined,
    height: entry.height || undefined,
  };
}

/**
 * Combine what the DAM resolved with the static manifest, DAM first.
 *
 * Every raw `<img>` that renders an editorial photograph needs the same three
 * lines — prefer the stored derivatives, fall back to the generated static
 * ladder, and take the intrinsic size from whichever answered. Written out at
 * each call site they drift; here there is one rule.
 *
 * The DAM `srcSet` wins WHOLE: mixing candidates from two different sources
 * would advertise widths the browser cannot reconcile with one `sizes`.
 */
export function mergeResponsive(
  src: string | null | undefined,
  dam?: { srcSet?: string; width?: number; height?: number },
): StaticVariantSource {
  const fallback = dam?.srcSet ? EMPTY : staticResponsiveSource(src);
  return {
    srcSet: dam?.srcSet ?? fallback.srcSet,
    width: dam?.width ?? fallback.width,
    height: dam?.height ?? fallback.height,
  };
}

/** True when this src has generated variants. Exported for tests and audits. */
export function hasStaticVariants(src: string | null | undefined): boolean {
  return Boolean(src && ENTRIES[normalise(src)]);
}

/** Every source path the manifest covers — for the coverage test and tooling. */
export function staticVariantPaths(): string[] {
  return Object.keys(ENTRIES).sort();
}
