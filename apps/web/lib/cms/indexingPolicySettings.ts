import 'server-only';
import { cache } from 'react';
import { prisma } from '../db';
import {
  INDEXING_POLICY_CONFIG_KEY,
  normalizeIndexingPolicyConfig,
  type IndexingPolicyConfig,
} from '../seo/indexingPolicyConfig';

/**
 * SEO-INT-02 §3 — the UNAUTHENTICATED read of the automatic-eligibility
 * configuration, for public pages and the sitemap.
 *
 * It reuses the EXISTING `SeoConfig` key/value store (the same table the SEO
 * thresholds live in); no second settings store is introduced. The authorized
 * write lives with the other SEO configuration in `lib/cms/seoService.ts`.
 *
 * `cache()` memoises per request, so a page that asks twice (its own
 * eligibility and a listing's) issues one query. Nothing here runs in proxy or
 * middleware code paths.
 *
 * A missing row, a malformed row or an out-of-range value yields the default
 * (minimum 3 published articles) rather than throwing: a corrupt configuration
 * row must not take the public site's indexing decisions with it.
 */
export const readIndexingPolicyConfig = cache(async (): Promise<IndexingPolicyConfig> => {
  const row = await prisma.seoConfig.findUnique({
    where: { key: INDEXING_POLICY_CONFIG_KEY },
    select: { value: true },
  });
  return normalizeIndexingPolicyConfig(row?.value);
});
