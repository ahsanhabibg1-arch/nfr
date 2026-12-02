-- GB-02 — reusable rich content, CTA groups, draft/published and targeted
-- placements for Global Blocks.
--
-- PURELY ADDITIVE. Six nullable columns and two indexes. No column is dropped,
-- renamed or retyped; no row is written, deleted or backfilled; no default
-- changes. Every existing GlobalBlock row is valid the instant this runs and
-- keeps rendering exactly as it does today, because the application treats a
-- row with a NULL `publishedBody` as a legacy row whose published content is
-- the existing `content` / `ctaLabel` / `ctaUrl` columns.
--
-- WHY NULLABLE RATHER THAN DEFAULTED. A NULL `publishedBody` is meaningful: it
-- is precisely the signal "this is a legacy row, read the old columns". A
-- default of '[]' would erase that distinction and make every pre-GB-02 block
-- look like a published-but-empty one, which would blank the live site.
--
-- DEPLOYMENT ORDER. This migration is forward-compatible with the CURRENTLY
-- DEPLOYED application: the running code neither reads nor writes these
-- columns, so applying it before the release is safe and leaves the site
-- unchanged. The new application code requires the columns, so the order is
-- MIGRATION FIRST, THEN APPLICATION. The reverse would 500 the Global Blocks
-- admin and any page with a placement.
--
-- ROLLBACK. Rolling the APPLICATION back needs no database action — the old
-- code ignores these columns. Dropping the columns is only safe once no block
-- has been published through the new editor; after that, dropping them discards
-- published content with no legacy equivalent.

-- Structured content, validated by `globalBlockBodySchema` (the article block
-- union minus `globalBlockRef`, so a reusable block cannot nest another).
-- CTA buttons live inside these arrays as `ctaGroup` nodes — deliberately not
-- a separate column, so there is one editable representation and no ambiguity
-- about which copy of a button is authoritative.
ALTER TABLE "GlobalBlock" ADD COLUMN "draftBody" JSONB;
ALTER TABLE "GlobalBlock" ADD COLUMN "publishedBody" JSONB;

-- Placement rules with targeting:
--   [{ "placement": "category-top",
--      "mode": "all" | "specific",
--      "targets": [{ "entityType": "category", "entityId": "<id>" }] }]
-- `publishedPlacements` stays NULL on a legacy row, where the flat
-- `placements` TEXT[] column above remains authoritative.
ALTER TABLE "GlobalBlock" ADD COLUMN "draftPlacements" JSONB;
ALTER TABLE "GlobalBlock" ADD COLUMN "publishedPlacements" JSONB;

-- Set by the first successful publish through the new editor. NULL alongside a
-- non-NULL `draftBody` means "created but never published"; NULL alongside a
-- NULL `draftBody` means a legacy row, which is published iff `enabled`.
ALTER TABLE "GlobalBlock" ADD COLUMN "publishedAt" TIMESTAMP(3);

-- Archived blocks never render publicly and are retained for review. Separate
-- from `enabled`, which is the immediate operational on/off switch.
ALTER TABLE "GlobalBlock" ADD COLUMN "archivedAt" TIMESTAMP(3);

-- Public placement reads filter archived blocks out on every request.
CREATE INDEX "GlobalBlock_archivedAt_idx" ON "GlobalBlock"("archivedAt");

-- The admin usage lookup asks "which articles reference this Global Block?",
-- which filters `ArticleBlock` on blockType = 'globalBlockRef'. Without this
-- index that is a sequential scan of every block of every article.
CREATE INDEX "ArticleBlock_blockType_idx" ON "ArticleBlock"("blockType");
