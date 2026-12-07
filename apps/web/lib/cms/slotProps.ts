/**
 * Pure slot-property readers, shared by the resolvers and the Admin inspector
 * (Stage 06 Task 8).
 *
 * These three functions were part of `slotUtils.ts`, which carries
 * `import 'server-only'` because the rest of it queries the database. The
 * Builder's Content Source panel has to describe what a slot will actually do —
 * "showing the 6 newest articles", "your 2 picks then 4 automatic" — and it runs
 * in the browser, so it could not import them.
 *
 * Copying the logic into the Admin would have created a second interpretation of
 * the same stored props: the inspector could then claim one thing while the page
 * rendered another, which is precisely the class of divergence Stages 04 and 05
 * were spent removing. So the readers moved here, with no `server-only`, and
 * `slotUtils.ts` re-exports them. There is exactly one implementation, used by
 * both sides.
 */

/**
 * The ceiling a homepage article feed's `articleCount` is read and validated
 * against — the registry's declared `max`, the resolver's clamp, the pin
 * reservation count and the Builder's inspector all use THIS number.
 *
 * It was four hardcoded literals that had drifted apart: the registry allowed 8
 * on a category section and 12 on Latest Coverage, while the resolver clamped
 * everything to 12. An editor who typed 10 into Plan & Watch had the whole save
 * REJECTED by server-side validation (`must be at most 8`), saw only a
 * transient toast, and then published the untouched draft — so the page kept
 * rendering the old count and nothing in the UI said why.
 *
 * It is deliberately a large bound rather than no bound at all. Asking for more
 * articles than a category holds is already harmless — the query returns what
 * exists and the section renders that — so a ceiling this far above any real
 * editorial need costs an admin nothing, while still stopping a mistyped 5000
 * from reaching a query and a render.
 */
export const MAX_SECTION_ARTICLES = 48;

/** Clamped integer read. An out-of-range stored value can never reach a query. */
export function numProp(props: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const raw = props[key];
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Apply a slot's count property to a resolved list (Stage 04 Task D).
 *
 * `landing-grid.articleCount` was declared in the registry but ignored — the
 * resolver passed the whole secondary list through. An absent or zero value
 * keeps the previous "show everything" behaviour, so layouts stored before the
 * fix render exactly as they did.
 */
export function limitList<T>(items: T[], props: Record<string, unknown>, key: string, max: number): T[] {
  const requested = numProp(props, key, 0, 0, max);
  return requested > 0 ? items.slice(0, requested) : items;
}

/** Trimmed string read; empty / non-string values collapse to `''`. */
export function stringProp(props: Record<string, unknown>, key: string): string {
  const raw = props[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Read a stored value that must be one of a fixed set.
 *
 * Anything unrecognised falls back, so a hand-edited layout, an older stored
 * value or a future policy name can never put a resolver into an undefined
 * state — it simply behaves as the default. Pure, so the Builder inspector and
 * the resolver agree on what a stored value means.
 */
export function enumProp<T extends string>(
  props: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = props[key];
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim() as T;
  return allowed.includes(v) ? v : fallback;
}

/** Accepts a comma string or an array; trims and drops empties. */
export function idListProp(props: Record<string, unknown>, key: string): string[] {
  const raw = props[key];
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string' && v.length > 0);
  if (typeof raw === 'string') return raw.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}
