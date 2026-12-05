-- AUTH-01 — rollback, in increasing order of destructiveness.
--
-- READ THIS FIRST. Rolling back the APPLICATION needs none of the SQL below.
-- Every column AUTH-01 adds is nullable or defaulted and nothing reads it but
-- AUTH-01 code, so the previous build runs unchanged against a migrated
-- database. Reverting the deploy is the whole rollback for the common case.
--
-- Do not assume that rolling back application code rolls back the database. It
-- does not, and it does not need to here.

-- ─────────────────────────────────────────────────────────────────────────────
-- LEVEL 1 — withdraw the public author pages, keep everything else.
--
-- Use when the profiles are wrong or premature but the work should stay.
-- Byline identity on every article is untouched: an article keeps its author,
-- the compact byline keeps rendering the name, and it simply stops linking.
-- `/authors/` renders its empty state and no profile enters the sitemap.
-- ─────────────────────────────────────────────────────────────────────────────

UPDATE "Author" SET "profileStatus" = 'DRAFT';

-- ─────────────────────────────────────────────────────────────────────────────
-- LEVEL 2 — undo the AUTH-01A identity correction.
--
-- Restores the six legacy slugs and clears the monograms. Run the exact
-- statements the data-update script PRINTED on the run you are undoing: it
-- emits them per author with the real previous values, and ids are stable so
-- the mapping is exact. The statements below are the shipped mapping, correct
-- only if no slug has changed since.
--
-- If any profile was public when its slug changed, the script also wrote a 308
-- redirect. Reversing the slug without removing that row leaves a redirect
-- pointing away from the now-live path, so the DELETE must run too.
-- ─────────────────────────────────────────────────────────────────────────────

UPDATE "Author" SET "slug" = 'elena-morales',   "monogram" = NULL WHERE "id" = 'author-elena-morales';
UPDATE "Author" SET "slug" = 'cache-probe-desk', "monogram" = NULL WHERE "id" = 'author-cache-probe-desk';
UPDATE "Author" SET "slug" = 'media-http-desk',  "monogram" = NULL WHERE "id" = 'author-media-http-desk';
UPDATE "Author" SET "slug" = 'clayton-vance',    "monogram" = NULL WHERE "id" = 'author-clayton-vance';
UPDATE "Author" SET "slug" = 'sarah-jenkins',    "monogram" = NULL WHERE "id" = 'author-sarah-jenkins';
UPDATE "Author" SET "slug" = 'marcus-sterling',  "monogram" = NULL WHERE "id" = 'author-marcus-sterling';

DELETE FROM "ArticleRedirect" WHERE "sourcePath" LIKE '/authors/%' AND "origin" = 'AUTOMATIC';
-- The managed redirect engine caches its graph; bump the generation so the
-- deletion is observed rather than served from the cached snapshot.
UPDATE "RedirectCacheState" SET "version" = "version" + 1 WHERE "id" = 1;

-- ─────────────────────────────────────────────────────────────────────────────
-- LEVEL 3 — DESTRUCTIVE. Remove the schema itself.
--
-- THIS DESTROYS OWNER-ENTERED CONTENT: every profile introduction, long-form
-- biography, cover image, alt text, presentation choice, verified external
-- profile URL and featured-article selection, plus the Open Graph title and
-- description for EVERY landing entity, not just authors. There is no undo.
--
-- It is a last resort for a schema that must be returned to its pre-AUTH-01
-- shape, not a routine rollback step. Take a dump first.
--
-- Note what is NOT reversible: PostgreSQL cannot remove a value from an enum
-- type, so `LandingEntityType.AUTHOR` stays. It is harmless — an unused enum
-- label — and the EntitySeo rows that carry it are deleted below.
-- ─────────────────────────────────────────────────────────────────────────────

-- BEGIN;
--
-- DELETE FROM "EntitySeo" WHERE "entityType" = 'AUTHOR';
-- DROP TABLE "AuthorFeaturedArticle";
--
-- ALTER TABLE "Author"
--   DROP COLUMN "entityType",
--   DROP COLUMN "monogram",
--   DROP COLUMN "profileIntro",
--   DROP COLUMN "profileBody",
--   DROP COLUMN "avatarAlt",
--   DROP COLUMN "coverImage",
--   DROP COLUMN "coverImageAlt",
--   DROP COLUMN "presentation",
--   DROP COLUMN "sameAs",
--   DROP COLUMN "profileStatus",
--   DROP COLUMN "profilePublishedAt",
--   DROP COLUMN "archivedAt";
--
-- ALTER TABLE "EntitySeo"
--   DROP COLUMN "ogTitle",
--   DROP COLUMN "ogDescription";
--
-- DROP TYPE "AuthorEntityType";
--
-- DELETE FROM "_prisma_migrations"
--  WHERE "migration_name" = '20261205120000_auth01_author_identity_profile';
--
-- COMMIT;
