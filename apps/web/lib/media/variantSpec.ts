/**
 * The variant ladder — widths, names and WebP quality — shared by every path
 * that produces a derivative.
 *
 * WHY IT IS ITS OWN MODULE. `lib/media/processing.ts` is `server-only` because
 * it carries sharp, and the static-asset generator in `scripts/` cannot import
 * a `server-only` module. Copying the widths into the script would be a second
 * ladder that drifts: a CMS upload and a static asset would then advertise
 * different candidate widths for the same layout. This module is pure, so both
 * read the same numbers.
 *
 * `thumb`/`md`/`lg` names are load-bearing — `buildResponsiveSources` reads
 * them in this order out of the stored `derivatives` map.
 */
export type VariantName = 'thumb' | 'md' | 'lg';

export const VARIANTS: { name: VariantName; w: number }[] = [
  { name: 'thumb', w: 320 },
  { name: 'md', w: 768 },
  { name: 'lg', w: 1600 },
];

/**
 * WebP quality. 72 is the pipeline's long-standing setting and is deliberately
 * not lowered here: SPEED-01 §7 is explicit that editorial image quality is not
 * to be traded for a byte target. The saving comes from serving the RIGHT
 * DIMENSIONS, not from crushing the encoder.
 */
export const WEBP_QUALITY = Math.min(100, Math.max(40, Number(process.env.MEDIA_WEBP_QUALITY || 72)));
