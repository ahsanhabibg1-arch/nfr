import 'server-only';
import { prisma } from '../db';
import { publicArticleWhere } from '../fixturePolicy';
import { articleInclude, toArticle } from '../mappers';
import { sectionCategorySlug } from '../content';
import type { Article } from '../../types';
import { PRIMARY_SECTIONS } from '../../config/routes';
import { hasMeaningfulEditorialContent } from '../content/editorialText';
import { DEFAULT_INDEXING_POLICY_CONFIG } from '../seo/indexingPolicyConfig';
import { readIndexingPolicyConfig } from './indexingPolicySettings';

/**
 * The public subcategory archive — `/<subcategory>/`.
 *
 * A subcategory is a full entity page now, not a filtered list: it carries a
 * hero, an editor-written summary and guide, admin SEO, FAQs and a page-view
 * beacon, the same surface a discipline guide has. This module is the one place
 * that decides what such a page contains and whether it may be indexed.
 */

/**
 * The number of published articles that makes an archive indexable on its own.
 *
 * SEO-INT-02 §3 — this is now the DEFAULT, not the only value. An administrator
 * can raise or lower it (`SeoConfig` key `indexing-policy`, read by
 * `readIndexingPolicyConfig`), and every caller that knows the configured value
 * passes it as `minPublishedArticles`. The constant stays exported because it
 * is the safe fallback used whenever the configuration is unavailable, and
 * because it is the value every existing caller behaves as before with.
 */
export const SUBCATEGORY_INDEX_THRESHOLD = DEFAULT_INDEXING_POLICY_CONFIG.minPublishedArticles;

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
  /**
   * SEO-INT-02 §3 — the ADMIN-CONFIGURED minimum published-article count.
   * Omitted (or non-positive) falls back to the default, so every existing
   * caller keeps the behaviour it had.
   *
   * The separate "at least one published article" floor below is NOT this
   * setting and stays fixed: an archive listing nothing is an empty page, and
   * an empty page must not become indexable at any threshold.
   */
  minPublishedArticles?: number | null;
}): boolean {
  const threshold = typeof input.minPublishedArticles === 'number' && input.minPublishedArticles > 0
    ? input.minPublishedArticles
    : SUBCATEGORY_INDEX_THRESHOLD;
  if (input.archived) return false;
  if (input.publishedArticleCount < 1) return false;
  if (input.publishedArticleCount >= threshold) return true;
  return hasMeaningfulEditorialContent(input.intro)
    || hasMeaningfulEditorialContent(input.guide);
}

/**
 * SEO-INT-02 — which part of `isSubcategoryArchiveIndexable` is MANDATORY.
 *
 * The rule has always had three parts, and they are not the same kind of rule:
 *
 *   archived                      → a mandatory protection. The page is
 *                                   withdrawn, so no owner preference may
 *                                   index it.
 *   no published article          → an empty placeholder, likewise mandatory
 *                                   (§2 forbids an empty page becoming
 *                                   indexable).
 *   below the article threshold   → an EDITORIAL thin-content restriction, and
 *                                   the one an explicit INDEX preference may
 *                                   lift.
 *
 * Returning them separately is what lets the resolver honour that difference;
 * `isSubcategoryArchiveIndexable` is unchanged and still answers the combined
 * question for every existing caller.
 */
export function subcategoryIndexProtection(input: {
  archived: boolean;
  publishedArticleCount: number;
}): 'archived' | 'empty-placeholder' | null {
  if (input.archived) return 'archived';
  if (input.publishedArticleCount < 1) return 'empty-placeholder';
  return null;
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
  /**
   * SEO-INT-02 — the mandatory part of the rule above, when one applies. The
   * page passes this to the resolver as `protection`, so an owner INDEX
   * preference can lift the thin-content restriction and can never lift
   * "archived" or "nothing published".
   */
  indexProtection: 'archived' | 'empty-placeholder' | null;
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
    // SEO-INT-02 — the unified preferences come from the same row, so the
    // archive's robots are resolved from one read rather than two.
    select: { intro: true, noindex: true, indexPolicy: true, followPolicy: true, canonicalOverride: true },
  });

  // SEO-INT-02 §3 — the configured minimum, memoised per request.
  const indexingConfig = await readIndexingPolicyConfig();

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
      minPublishedArticles: indexingConfig.minPublishedArticles,
    }),
    indexProtection: subcategoryIndexProtection({
      archived: !!row.archivedAt,
      publishedArticleCount: articles.length,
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
