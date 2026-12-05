-- AUTH-01 — author identity, public profile and SEO.
--
-- PURELY ADDITIVE. Every column is nullable or carries a DEFAULT, no column is
-- dropped, renamed or retyped, and no existing row is rewritten. Three
-- consequences the production rollout depends on:
--
--   1. FORWARD COMPATIBLE. The pre-AUTH-01 application runs unchanged against a
--      migrated database: it selects the columns it knows and never names the
--      new ones. So this migration may be deployed BEFORE the application code,
--      which is what makes a zero-downtime rollout across Contabo and Render
--      possible while the two origins are briefly on different builds.
--
--   2. NO DATA CHANGE HERE. Slug correction, monograms and profile publication
--      are a SEPARATE, idempotent data update
--      (`scripts/auth01-author-identity.mts`), run after the schema is in place.
--      Schema and data are split so either can be rehearsed on its own and so a
--      failed data update does not leave half a migration behind.
--
--   3. ROLLBACK. Reverting the application needs NO database change — the new
--      columns simply stop being read. If the columns themselves must go, see
--      the DOWN script in `docs/auth01-rollback.sql`; dropping them destroys
--      owner-entered profile content, so it is a last resort, not a routine
--      step.
--
-- `ALTER TYPE "LandingEntityType" ADD VALUE 'AUTHOR'` is safe inside this
-- transaction because nothing in this file USES the new value. PostgreSQL only
-- refuses an added enum value that is referenced in the same transaction, and
-- the first row carrying it is written later, by the application.

-- CreateEnum
CREATE TYPE "AuthorEntityType" AS ENUM ('ORGANIZATION', 'PERSON');

-- AlterEnum
ALTER TYPE "LandingEntityType" ADD VALUE 'AUTHOR';

-- AlterTable
ALTER TABLE "Author" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "avatarAlt" TEXT,
ADD COLUMN     "coverImage" TEXT,
ADD COLUMN     "coverImageAlt" TEXT,
ADD COLUMN     "entityType" "AuthorEntityType" NOT NULL DEFAULT 'ORGANIZATION',
ADD COLUMN     "monogram" TEXT,
ADD COLUMN     "presentation" JSONB,
ADD COLUMN     "profileBody" TEXT,
ADD COLUMN     "profileIntro" TEXT,
ADD COLUMN     "profilePublishedAt" TIMESTAMP(3),
ADD COLUMN     "profileStatus" "WorkflowStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "sameAs" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "EntitySeo" ADD COLUMN     "ogDescription" TEXT,
ADD COLUMN     "ogTitle" TEXT;

-- CreateTable
CREATE TABLE "AuthorFeaturedArticle" (
    "authorId" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AuthorFeaturedArticle_pkey" PRIMARY KEY ("authorId","articleId")
);

-- CreateIndex
CREATE INDEX "AuthorFeaturedArticle_articleId_idx" ON "AuthorFeaturedArticle"("articleId");

-- CreateIndex
CREATE INDEX "AuthorFeaturedArticle_authorId_sortOrder_idx" ON "AuthorFeaturedArticle"("authorId", "sortOrder");

-- CreateIndex
CREATE INDEX "Author_profileStatus_archivedAt_idx" ON "Author"("profileStatus", "archivedAt");

-- AddForeignKey
ALTER TABLE "AuthorFeaturedArticle" ADD CONSTRAINT "AuthorFeaturedArticle_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Author"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthorFeaturedArticle" ADD CONSTRAINT "AuthorFeaturedArticle_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article"("id") ON DELETE CASCADE ON UPDATE CASCADE;

