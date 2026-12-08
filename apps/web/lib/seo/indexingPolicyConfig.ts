/**
 * SEO-INT-02 §3 — configurable automatic-eligibility settings.
 *
 * PURE (no DB, no Next runtime) so both the server services and the tests can
 * use it. It is NOT a settings store: the value lives in the EXISTING
 * `SeoConfig` key/value table under the key below, read and written by
 * `lib/cms/seoService.ts` exactly the way the SEO thresholds already are.
 *
 * Only one setting exists today — the minimum number of published articles an
 * archive needs before automatic eligibility indexes it. The shape is an object
 * rather than a bare number so a later setting is an additive key with a safe
 * default, not a second config record.
 */

/** The `SeoConfig.key` this configuration is stored under. */
export const INDEXING_POLICY_CONFIG_KEY = 'indexing-policy';

export interface IndexingPolicyConfig {
  /**
   * Minimum PUBLISHED articles for an archive to be automatically indexable.
   *
   * Default 3 — the value `SUBCATEGORY_INDEX_THRESHOLD` has always carried, so
   * an installation that never visits the setting behaves exactly as before.
   *
   * The separate "at least one published article" floor is NOT this setting and
   * is not configurable: an archive with nothing on it is an empty page, and
   * §2 forbids an empty placeholder becoming indexable.
   */
  minPublishedArticles: number;
}

export const DEFAULT_INDEXING_POLICY_CONFIG: IndexingPolicyConfig = {
  minPublishedArticles: 3,
};

/** Accepted range. 1 keeps the one-published-article floor as the only rule. */
export const MIN_PUBLISHED_ARTICLES_RANGE = { min: 1, max: 50 } as const;

/**
 * Validate stored/submitted configuration, falling back to the default for any
 * value that is missing, malformed or out of range. Never throws: a corrupt row
 * must not take the public site's indexing decisions with it.
 */
export function normalizeIndexingPolicyConfig(raw: unknown): IndexingPolicyConfig {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const n = Number(obj.minPublishedArticles);
  const ok = Number.isInteger(n)
    && n >= MIN_PUBLISHED_ARTICLES_RANGE.min
    && n <= MIN_PUBLISHED_ARTICLES_RANGE.max;
  return { minPublishedArticles: ok ? n : DEFAULT_INDEXING_POLICY_CONFIG.minPublishedArticles };
}
