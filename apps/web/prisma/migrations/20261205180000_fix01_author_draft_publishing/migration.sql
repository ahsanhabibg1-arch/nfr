-- AUTH-01-FIX-01 Task 03 — author draft / published separation.
--
-- TWO ADDITIVE COLUMNS AND ONE BACKFILL.
--
-- The columns are additive and defaulted, so the pre-FIX-01 application still
-- runs against a migrated database: it reads the draft columns, which remain
-- the authoritative content until this release's code starts preferring the
-- snapshot. The migration may therefore be deployed before the code.
--
-- THE BACKFILL IS THE PART THAT MATTERS, and it is why this migration writes
-- rows where the AUTH-01 one deliberately did not.
--
-- After this release the public reads `publishedSnapshot`. Every author who is
-- PUBLISHED today has no snapshot, because the column did not exist — so
-- without a backfill, deploying the code would take all six live editorial
-- profiles off the site at once, break every byline link, and empty
-- `/authors/` and the sitemap. §3 requires the opposite: "preserve the current
-- published behavior of existing production authors during migration."
--
-- So each currently-published author's live content is snapshotted from the
-- columns that are serving it right now. The result is a no-op in behavioural
-- terms: the same bytes the public is reading today are what it reads
-- tomorrow, through a different column.
--
-- IDEMPOTENT: `WHERE "publishedSnapshot" IS NULL` means a re-run writes
-- nothing. SCOPED: only rows that are PUBLISHED and not archived — a draft
-- author must not acquire a published version it never had.
--
-- The key set is fixed by `authorSnapshotFromDraft()` in
-- `lib/cms/authorSnapshot.ts`; `tests/fix01-author-lifecycle.test.ts` asserts
-- that this SQL and that function agree, so the backfill cannot drift from the
-- reader.

-- AlterTable
ALTER TABLE "Author" ADD COLUMN     "profileHidden" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "publishedSnapshot" JSONB;

-- Backfill: the live version of every author who is published right now.
UPDATE "Author" SET "publishedSnapshot" = jsonb_build_object(
  'name',          "name",
  'role',          "role",
  'entityType',    "entityType"::text,
  'monogram',      "monogram",
  'avatar',        "avatar",
  'avatarAlt',     "avatarAlt",
  'coverImage',    "coverImage",
  'coverImageAlt', "coverImageAlt",
  'profileIntro',  "profileIntro",
  'bio',           "bio",
  'profileBody',   "profileBody",
  'credentials',   "credentials",
  'editorialBeat', "editorialBeat",
  'sameAs',        to_jsonb("sameAs"),
  'presentation',  "presentation"
)
WHERE "profileStatus" = 'PUBLISHED'
  AND "archivedAt" IS NULL
  AND "publishedSnapshot" IS NULL;
