-- SEO-INT-02 — Unified Indexing Policy Engine.
--
-- ADDITIVE ONLY. Nothing is dropped, renamed or re-typed:
--   * two new enums;
--   * two new LandingEntityType values (HOMEPAGE, COVERAGE_PAGE);
--   * two new NOT NULL DEFAULT 'AUTO' columns on "EntitySeo" and "ArticleSeo".
--
-- "EntitySeo"."noindex" and "ArticleSeo"."robots" ARE DELIBERATELY KEPT. They
-- are the legacy mirrors that published Info Page snapshots (which embed
-- `seo.noindex` in JSON) and existing readers still consult, so older snapshots
-- keep resolving without any rewrite of production content.
--
-- BACKFILL RULES (see lib/seo/policy.ts for the resolver these feed):
--   EntitySeo.noindex = true   -> indexPolicy = NOINDEX   (an explicit restriction)
--   EntitySeo.noindex = false  -> indexPolicy = AUTO      (NOT 'INDEX': no owner
--                                 ever chose to force-index these rows, and
--                                 writing INDEX would silently promote every
--                                 thin page that is currently withheld by
--                                 automatic eligibility)
--   ArticleSeo.robots contains 'noindex' or 'none' -> indexPolicy = NOINDEX
--   ArticleSeo.robots contains 'nofollow' or 'none' -> followPolicy = NOFOLLOW
--                                 (existing explicit nofollow is preserved)
--   the default "index, follow" -> AUTO / AUTO (again NOT an explicit override)
--
-- The four intentional production noindex decisions are EntitySeo rows with
-- noindex = true, so they land on NOINDEX and keep their effective robots.

CREATE TYPE "SeoIndexingPreference" AS ENUM ('AUTO', 'INDEX', 'NOINDEX');
CREATE TYPE "SeoFollowingPreference" AS ENUM ('AUTO', 'FOLLOW', 'NOFOLLOW');

ALTER TYPE "LandingEntityType" ADD VALUE IF NOT EXISTS 'HOMEPAGE';
ALTER TYPE "LandingEntityType" ADD VALUE IF NOT EXISTS 'COVERAGE_PAGE';

ALTER TABLE "EntitySeo"
  ADD COLUMN IF NOT EXISTS "indexPolicy"  "SeoIndexingPreference"  NOT NULL DEFAULT 'AUTO',
  ADD COLUMN IF NOT EXISTS "followPolicy" "SeoFollowingPreference" NOT NULL DEFAULT 'AUTO';

ALTER TABLE "ArticleSeo"
  ADD COLUMN IF NOT EXISTS "indexPolicy"  "SeoIndexingPreference"  NOT NULL DEFAULT 'AUTO',
  ADD COLUMN IF NOT EXISTS "followPolicy" "SeoFollowingPreference" NOT NULL DEFAULT 'AUTO';

UPDATE "EntitySeo"
   SET "indexPolicy" = 'NOINDEX'
 WHERE "noindex" = true
   AND "indexPolicy" = 'AUTO';

UPDATE "ArticleSeo"
   SET "indexPolicy" = 'NOINDEX'
 WHERE "indexPolicy" = 'AUTO'
   AND (
     lower("robots") ~ '(^|[^a-z])noindex([^a-z]|$)'
     OR lower("robots") ~ '(^|[^a-z])none([^a-z]|$)'
   );

UPDATE "ArticleSeo"
   SET "followPolicy" = 'NOFOLLOW'
 WHERE "followPolicy" = 'AUTO'
   AND (
     lower("robots") ~ '(^|[^a-z])nofollow([^a-z]|$)'
     OR lower("robots") ~ '(^|[^a-z])none([^a-z]|$)'
   );
