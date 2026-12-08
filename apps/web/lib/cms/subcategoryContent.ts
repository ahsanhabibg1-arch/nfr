import 'server-only';
import { prisma } from '../db';
import { publicArticleWhere } from '../fixturePolicy';
import { articleInclude, toArticle } from '../mappers';
import { sectionCategorySlug } from '../content';
import type { Article } from '../../types';
import { PRIMARY_SECTIONS } from '../../config/routes';
import { hasMeaningfulEditorialContent } from '../content/editorialText';

/**
 * The public subcategory archive — `/<subcategory>/`.
 *
 * A subcategory is a full entity page now, not a filtered list: it carries a
 * hero, an editor-written summary and guide, admin SEO, FAQs and a page-view
 * beacon, the same surface a discipline guide has. This module is the one place
 * that decides what such a page contains and whether it may be indexed.
 */

/** The number of published articles that makes an archive indexable on its own. */
export const SUBCATEGORY_INDEX_THRESHOLD = 3;

/**
 * SEO-01 — the ONE rule deciding whether a subcategory archive may be indexed.
 *
 * WHAT THIS REPLACES. Indexability was `articles.length >= 3` and nothing else,
 * so a landing page an editor had written real original copy for was withheld
 * from search purely because it listed one or two articles. Article count is a
 * good proxy for a LIST's value and a poor one for a LANDING PAGE's.
 *
 * The rule now has three parts, in order:
 *
 *   1. An ARCHIVED subcategory is never indexable, whatever else is true.
 *   2. An archive listing NOTHING is never indexable. This is what keeps the
 *      "genuinely empty" protection intact: an intro cannot rescue a page that
 *      has no content to land on.
 *   3. Otherwise it is indexable when it either clears the article threshold OR
 *      carries an editor-written intro.
 *
 * WHY THE INTRO IS THE SECOND SIGNAL, and why it is not a length threshold.
 * `EntitySeo.intro` is an EXISTING per-page control (it already renders through
 * `EntityIntro` on this very route), and it is only ever non-empty because a
 * person deliberately wrote copy for this archive. So the signal is an
 * editorial ACT, not a measurement — which is why no character count appears
 * here. Inventing one would be arbitrary; asking "did an editor write an intro"
 * is not.
 *
 * This deliberately does NOT index every thin archive: one with one or two
 * articles and no intro stays `noindex`, exactly as before.
 *
 * An editor's explicit `EntitySeo.noindex` is NOT consulted here and must not
 * be: it is applied on top, most-restrictively, by `mergeSeoMeta` for the page
 * and by `effectiveRobots` for the sitemap, so it still wins in both places.
 *
 * SEO-INT-01A (Task D) — THE SECOND SIGNAL READS THE WRONG FIELD.
 *
 * The rule above describes the intro as "an EXISTING per-page control", and on
 * that basis treats it as the editorial act that rescues a thin archive. It is
 * not reachable. `EntitySeo.intro` can only be written from the Landing SEO
 * manager, whose entity whitelist omitted `SUBCATEGORY`, so no subcategory in
 * production has ever had an `EntitySeo` row at all — the second signal has
 * been unavailable since the day it was added, and the rule has silently
 * behaved as the bare `count >= 3` test it was written to replace.
 *
 * Meanwhile the editorial act it is looking for had already happened, in a
 * different column. `Subcategory.guide` holds the landing page's own prose —
 * the paragraphs `SubcategoryArchiveView` renders under the hero — and an
 * operator writes it in the subcategory editor. Fifteen archives carry three
 * to twelve paragraphs of it while being withheld from search for having too
 * few articles.
 *
 * So `guide` joins `intro` as an editorial signal (owner decision D-02). The
 * question the rule asks is unchanged — "did an editor write copy for this
 * page?" — it now reads both of the places an editor can answer it.
 *
 * WHY `hasMeaningfulEditorialContent` RATHER THAN A TRUTHINESS TEST. `guide`
 * is a JSON column, so `[]`, `[""]`, `["<p></p>"]` and `["TBD"]` are all
 * non-null and all empty. The helper strips markup and formatting markers and
 * requires one surviving sentence, which is what keeps the "genuinely empty
 * archive" protection intact; see `lib/content/editorialText.ts` for the five
 * criteria. `intro` goes through the same helper, which tightens it slightly:
 * an intro of `"   "` or `"**"` used to qualify and no longer does.
 *
 * STILL NOT EVERY THIN ARCHIVE. Rules 1 and 2 are untouched: archived stays
 * ineligible, and an archive listing NOTHING stays ineligible however much
 * copy it carries (D-02 keeps the one-article minimum for this mission). An
 * archive with one article and no copy anywhere stays `noindex`, exactly as
 * before.
 */
export function isSubcategoryArchiveIndexable(input: {
  archived: boolean;
  publishedArticleCount: number;
  /** `EntitySeo.intro` for this subcategory, when an editor has written one. */
  intro?: string | null;
  /**
   * `Subcategory.guide` — the landing page's own editorial paragraphs, as
   * stored (a JSON array of strings today). Passed raw; the helper decides
   * whether it holds prose.
   */
  guide?: unknown;
}): boolean {
  if (input.archived) return false;
  if (input.publishedArticleCount < 1) return false;
  if (input.publishedArticleCount >= SUBCATEGORY_INDEX_THRESHOLD) return true;
  return hasMeaningfulEditorialContent(input.intro)
    || hasMeaningfulEditorialContent(input.guide);
}

export interface PublicSubcategory {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  summary: string | null;
  image: string | null;
  imageCredit: string | null;
  guide: unknown;
  archivedAt: Date | null;
  /** The owning primary section — absent from the URL, still shown to readers. */
  section: { name: string; path: string; slug: string };
  articles: Article[];
  /**
   * Whether a search engine may index this archive.
   *
   * An archive holding one article is a near-duplicate of that article: the
   * same headline, the same deck, no other content. Publishing a few dozen of
   * those is the classic thin/duplicate-content pattern, and it costs the whole
   * site rather than only the thin pages. So an archive below the threshold
   * still renders at HTTP 200 and still carries its links — it is simply not
   * offered to search engines, and it stays out of the sitemap, until enough
   * articles make it worth reading on its own.
   *
   * An ARCHIVED subcategory is never indexable whatever its article count,
   * matching the discipline archive convention.
   */
  indexable: boolean;
}

function sectionForCategory(categoryName: string): { name: string; path: string; slug: string } {
  const match = Object.values(PRIMARY_SECTIONS).find((s) => s.categoryKey === categoryName);
  return match
    ? { name: match.name, path: match.path, slug: match.id }
    : { name: categoryName, path: '/', slug: '' };
}

export async function getSubcategoryBySlug(slug: string): Promise<PublicSubcategory | null> {
  const row = await prisma.subcategory.findUnique({
    where: { slug },
    select: {
      id: true, slug: true, name: true, description: true, summary: true,
      image: true, imageCredit: true, guide: true, archivedAt: true,
      category: { select: { name: true } },
    },
  });
  if (!row) return null;

  // SEO-01 — the archive's own editor-written intro is part of the indexability
  // decision, so it is read here rather than left to the caller. Same row the
  // page already loads for `EntityIntro`.
  const introRow = await prisma.entitySeo.findUnique({
    where: { entityType_entityId: { entityType: 'SUBCATEGORY', entityId: row.id } },
    select: { intro: true },
  });

  const articles = (
    await prisma.article.findMany({
      where: { ...publicArticleWhere(), subcategoryId: row.id },
      include: articleInclude,
      orderBy: { publishedAt: 'desc' },
    })
  ).map(toArticle);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    summary: row.summary,
    image: row.image,
    imageCredit: row.imageCredit,
    guide: row.guide,
    archivedAt: row.archivedAt,
    section: sectionForCategory(row.category.name),
    articles,
    indexable: isSubcategoryArchiveIndexable({
      archived: !!row.archivedAt,
      publishedArticleCount: articles.length,
      intro: introRow?.intro,
      // SEO-INT-01A — the same `guide` the view renders below, so the page's
      // own copy and its indexability cannot disagree about what exists.
      guide: row.guide,
    }),
  };
}

/**
 * Every subcategory slug, for `generateStaticParams` on the shared depth-1
 * route. Archived ones are included deliberately: their URL stays reachable at
 * HTTP 200 with `noindex` rather than breaking links that already exist.
 */
export async function getAllSubcategorySlugs(): Promise<string[]> {
  const rows = await prisma.subcategory.findMany({ select: { slug: true }, orderBy: { slug: 'asc' } });
  return rows.map((r) => r.slug);
}

/**
 * The cards shown on a primary section's landing page.
 *
 * Only ACTIVE subcategories of that section, in the operator's own sort order.
 * The article count comes from `publicArticleWhere()` rather than a raw
 * relation count, so an unpublished or fixture article never inflates what a
 * reader is promised.
 */
export interface SubcategoryCard {
  id: string;
  slug: string;
  name: string;
  summary: string | null;
  image: string | null;
  articleCount: number;
}

export async function getSubcategoryCardsForSection(categoryKey: string): Promise<SubcategoryCard[]> {
  // Stage 06 (UI-02): matched `category: { name: categoryKey }` alone, so it
  // returned nothing whenever the caller passed a section id or an admin had
  // renamed the category. Accept the archive slug too — see
  // `sectionCategorySlug` / `resolveSectionCategoryId` in lib/content.ts.
  const rows = await prisma.subcategory.findMany({
    where: {
      archivedAt: null,
      category: { OR: [{ name: categoryKey }, { slug: sectionCategorySlug(categoryKey) }] },
    },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, slug: true, name: true, summary: true, description: true, image: true },
  });
  if (rows.length === 0) return [];

  const counts = await prisma.article.groupBy({
    by: ['subcategoryId'],
    where: { ...publicArticleWhere(), subcategoryId: { in: rows.map((r) => r.id) } },
    _count: { _all: true },
  });
  const countBy = new Map(counts.map((c) => [c.subcategoryId, c._count._all]));

  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    // `summary` is the landing-page line; `description` is the older admin note.
    // Falling back keeps existing rows useful before anyone writes a summary.
    summary: r.summary ?? r.description,
    image: r.image,
    articleCount: countBy.get(r.id) ?? 0,
  }));
}
