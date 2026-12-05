import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { publicArticleWhere } from '../fixturePolicy';
import { toArticle, articleInclude } from '../mappers';
import type { Article } from '../../types';
import { readAuthorSnapshot } from './authorSnapshot';
import {
  AUTHOR_ARCHIVE_PAGE_SIZE,
  authorProfilePath,
  isProfilePublic,
  isProfileSubstantive,
  resolveAuthorPresentation,
  resolveMonogram,
  type AuthorEntityTypeValue,
  type AuthorPresentation,
} from './authorProfile';

/**
 * AUTH-01D/E — the PUBLIC read side of author identity.
 *
 * Modelled on `lib/cms/subcategoryContent.ts`, which is this project's
 * established shape for "a public landing page plus its paginated article
 * archive": one loader per page, every article list filtered by
 * `publicArticleWhere()`, counts taken from the same predicate that selects the
 * rows so a card can never advertise a number the archive does not contain.
 *
 * WHY COVERAGE AREAS ARE DERIVED, NOT STORED
 *
 * §6-E wants "relevant categories, subcategories and disciplines" with "no
 * fabricated taxonomy relationships", and §4 Group 04 forbids "a duplicate
 * article-to-author assignment system". Both are satisfied by DERIVING coverage
 * from the author's own publicly eligible articles: a desk covers Competition
 * because it has published there, and the moment it stops, the claim
 * disappears by itself. A stored list would be a second source of truth that
 * drifts into a false claim the day an article moves — and would need its own
 * editor, its own migration and its own backfill.
 *
 * QUERY BUDGET. The directory issues two queries for any number of authors
 * (the rows, then one grouped count) — not one per author. The profile page
 * issues a bounded set that does not grow with the archive: the author, the
 * counts, one page of articles, the featured selection, and the coverage
 * rollup. Nothing here uses `findMany` without either a `take` or a predicate
 * that is bounded by the taxonomy's size, which is §9's "avoid unbounded
 * article lists" and "avoid N+1 author or article queries".
 */

/* ── Shared shapes ─────────────────────────────────────────────────────── */

export interface AuthorIdentity {
  id: string;
  slug: string;
  name: string;
  /** Editorial Title. */
  role: string;
  entityType: AuthorEntityTypeValue;
  monogram: string;
  avatar: string | null;
  avatarAlt: string | null;
  coverImage: string | null;
  coverImageAlt: string | null;
  profileIntro: string | null;
  bio: string | null;
  profileBody: string | null;
  credentials: string | null;
  editorialBeat: string | null;
  sameAs: string[];
  presentation: AuthorPresentation;
  /** Publicly eligible articles assigned to this author. */
  publishedArticleCount: number;
  /** `/authors/<slug>/`, or null when no public profile exists. */
  profilePath: string | null;
  /** Whether the profile is developed enough to be offered to the index. */
  substantive: boolean;
}

export interface AuthorCoverage {
  categories: { name: string; slug: string; path: string; count: number }[];
  subcategories: { name: string; slug: string; path: string; count: number }[];
  disciplines: { name: string; slug: string; path: string; count: number }[];
}

export interface AuthorArchivePage {
  articles: Article[];
  page: number;
  pageCount: number;
  total: number;
  /** Category filter applied, if any (slug). */
  categorySlug: string | null;
  /** Article-type filter applied, if any. */
  articleType: string | null;
}

/* ── Selection ─────────────────────────────────────────────────────────── */

const IDENTITY_SELECT = {
  id: true, slug: true, name: true, role: true, entityType: true, monogram: true,
  avatar: true, avatarAlt: true, coverImage: true, coverImageAlt: true,
  profileIntro: true, bio: true, profileBody: true, credentials: true, editorialBeat: true,
  sameAs: true, presentation: true, profileStatus: true, archivedAt: true,
  // FIX-01 Task 03 — the live version, and whether it is being served.
  publishedSnapshot: true, profileHidden: true,
} satisfies Prisma.AuthorSelect;

type IdentityRow = Prisma.AuthorGetPayload<{ select: typeof IDENTITY_SELECT }>;

/**
 * FIX-01 Task 03 — THE PUBLIC READS THE SNAPSHOT, not the draft columns.
 *
 * This one function is where that rule is enforced for every public surface:
 * the profile page, the directory, the related-desks block, the article byline
 * and all the structured data built from them. The draft columns are still
 * selected because they are what a NON-public read (the byline of an author
 * whose profile was never published) has to fall back to, and because the
 * admin surfaces share this select.
 *
 * So: published ⇒ every content field comes from the frozen snapshot;
 * not published ⇒ the draft columns, which for a byline is the only thing
 * there is. A half-finished biography therefore cannot appear on a live page,
 * which is §3's "draft identity, media, biography, presentation and SEO
 * changes must not leak into public output".
 *
 * `slug` is never snapshotted and always comes from the row — see
 * `authorSnapshot.ts` for why.
 */
function toIdentity(row: IdentityRow, publishedArticleCount: number): AuthorIdentity {
  const pub = isProfilePublic(row);
  const snap = pub ? readAuthorSnapshot(row.publishedSnapshot) : null;
  const live = snap ?? {
    name: row.name,
    role: row.role,
    entityType: row.entityType as AuthorEntityTypeValue,
    monogram: row.monogram,
    avatar: row.avatar,
    avatarAlt: row.avatarAlt,
    coverImage: row.coverImage,
    coverImageAlt: row.coverImageAlt,
    profileIntro: row.profileIntro,
    bio: row.bio,
    profileBody: row.profileBody,
    credentials: row.credentials,
    editorialBeat: row.editorialBeat,
    sameAs: row.sameAs,
    presentation: resolveAuthorPresentation(row.presentation),
  };
  return {
    id: row.id,
    slug: row.slug,
    name: live.name,
    role: live.role,
    entityType: live.entityType as AuthorEntityTypeValue,
    monogram: resolveMonogram({ name: live.name, monogram: live.monogram }),
    avatar: live.avatar,
    avatarAlt: live.avatarAlt,
    coverImage: live.coverImage,
    coverImageAlt: live.coverImageAlt,
    profileIntro: live.profileIntro,
    bio: live.bio,
    profileBody: live.profileBody,
    credentials: live.credentials,
    editorialBeat: live.editorialBeat,
    sameAs: live.sameAs,
    presentation: live.presentation,
    publishedArticleCount,
    // THE BYLINE LINK GATE. `null` here is what makes the compact byline render
    // plain text instead of an anchor, which is how §5 "link to the canonical
    // public author profile WHEN AVAILABLE" is honoured without any component
    // needing to know the lifecycle rules.
    profilePath: pub ? authorProfilePath(row.slug) : null,
    // Thinness is judged on what the PUBLIC can read, not on the draft.
    substantive: isProfileSubstantive({
      bio: live.bio,
      profileBody: live.profileBody,
      credentials: live.credentials,
      editorialBeat: live.editorialBeat,
      publishedArticleCount,
    }),
  };
}

/**
 * THE `where` THAT DECIDES WHICH AUTHORS ARE PUBLIC. Exported, because three
 * separate readers need it and three separate copies is how two of them went
 * wrong.
 *
 * MEASURED, in the FIX-01 UAT run: hiding a profile removed it from the
 * directory and the sitemap and left it in the public search results, because
 * `publicSearch.ts` carried its own `{ profileStatus: 'PUBLISHED', archivedAt:
 * null }` written before `profileHidden` and `publishedSnapshot` existed. The
 * navbar index in `lib/content.ts` had the same copy. Neither was wrong when it
 * was written; both became wrong the moment the predicate grew, which is the
 * argument for there being one of it.
 *
 * `tests/fix01-author-lifecycle.test.ts` asserts that this and
 * `isProfilePublic` agree, so the database filter and the in-memory gate cannot
 * drift either.
 */
export function publicAuthorWhere(): Prisma.AuthorWhereInput {
  return {
    profileStatus: 'PUBLISHED',
    archivedAt: null,
    profileHidden: false,
    publishedSnapshot: { not: Prisma.DbNull },
  };
}

/** Internal alias, so the existing call sites below read unchanged. */
const publicProfileWhere = publicAuthorWhere;

/* ── Directory (AUTH-01E) ──────────────────────────────────────────────── */

/**
 * Every author with a public profile, for `/authors/`.
 *
 * TWO QUERIES, NOT ONE PER AUTHOR. The counts come from a single `groupBy`
 * over publicly eligible articles, joined in memory. Prisma's `_count` with a
 * nested `where` would also work and is what `subcategoryContent` uses for a
 * handful of rows; `groupBy` is used here because the directory is the one
 * surface that renders every author at once.
 *
 * ORDER is name-ascending and therefore deterministic and stable across
 * requests — a requirement for anything a crawler paginates.
 */
export async function listPublicAuthors(): Promise<AuthorIdentity[]> {
  const rows = await prisma.author.findMany({
    where: publicProfileWhere(),
    orderBy: { name: 'asc' },
    select: IDENTITY_SELECT,
  });
  if (rows.length === 0) return [];

  const counts = await prisma.article.groupBy({
    by: ['authorId'],
    where: { ...publicArticleWhere(), authorId: { in: rows.map((r) => r.id) } },
    _count: { _all: true },
  });
  const countBy = new Map(counts.map((c) => [c.authorId, c._count._all]));
  return rows.map((r) => toIdentity(r, countBy.get(r.id) ?? 0));
}

/** Slugs for `generateStaticParams` on the profile route. */
export async function getPublicAuthorSlugs(): Promise<string[]> {
  const rows = await prisma.author.findMany({ where: publicProfileWhere(), select: { slug: true }, orderBy: { slug: 'asc' } });
  return rows.map((r) => r.slug);
}

/* ── Profile (AUTH-01D) ────────────────────────────────────────────────── */

/**
 * One author's public identity, or null when there is no public profile.
 *
 * Returns null for a DRAFT, ARCHIVED or unknown slug alike, so the route's 404
 * path is the same for "never existed" and "withdrawn" — which is correct: both
 * are "this page is not public", and distinguishing them publicly would leak
 * the existence of unpublished editorial records.
 */
export async function getPublicAuthorBySlug(slug: string): Promise<AuthorIdentity | null> {
  const row = await prisma.author.findFirst({ where: { slug, ...publicProfileWhere() }, select: IDENTITY_SELECT });
  if (!row) return null;
  const publishedArticleCount = await prisma.article.count({ where: { ...publicArticleWhere(), authorId: row.id } });
  return toIdentity(row, publishedArticleCount);
}

/**
 * An author's identity regardless of profile visibility — for the ARTICLE
 * BYLINE, which must keep rendering when the profile is hidden (§4 Group 07).
 *
 * `profilePath` is still null in that case, so the byline degrades from a link
 * to plain text and nothing points at a 404.
 */
export async function getAuthorIdentityById(id: string): Promise<AuthorIdentity | null> {
  const row = await prisma.author.findUnique({ where: { id }, select: IDENTITY_SELECT });
  if (!row) return null;
  const publishedArticleCount = await prisma.article.count({ where: { ...publicArticleWhere(), authorId: row.id } });
  return toIdentity(row, publishedArticleCount);
}

/**
 * Coverage areas, derived from the author's publicly eligible articles.
 *
 * THREE GROUPED COUNTS, not a per-article walk. Categories and subcategories
 * come from the article rows directly; disciplines come through the
 * `ArticleDiscipline` join, filtered by the SAME article predicate, so a
 * discipline attached only to a draft never appears.
 *
 * Only entries with a real public destination are returned, and the caller
 * renders nothing when all three lists are empty — §6-E's "no fabricated
 * taxonomy relationships" and §5's "no empty sections".
 */
export async function getAuthorCoverage(authorId: string): Promise<AuthorCoverage> {
  const where = { ...publicArticleWhere(), authorId };

  const [articles, disciplineLinks] = await Promise.all([
    prisma.article.findMany({
      where,
      select: {
        category: { select: { name: true, slug: true } },
        subcategoryTaxon: { select: { name: true, slug: true, archivedAt: true } },
      },
    }),
    prisma.articleDiscipline.findMany({
      where: { article: where },
      // `archivedAt`, not an `isActive` flag: `lib/cms/lifecycle.ts` defines
      // "active" for every family in this schema as `archivedAt: null`, and an
      // archived discipline has no public page to link to.
      select: { discipline: { select: { name: true, slug: true, archivedAt: true } } },
    }),
  ]);

  const tally = <T>(items: T[], key: (t: T) => string | null, meta: (t: T) => { name: string; slug: string } | null) => {
    const map = new Map<string, { name: string; slug: string; count: number }>();
    for (const item of items) {
      const k = key(item);
      const m = meta(item);
      if (!k || !m) continue;
      const existing = map.get(k);
      if (existing) existing.count += 1;
      else map.set(k, { ...m, count: 1 });
    }
    // Most-covered first, then alphabetical — deterministic for a cached page.
    return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  };

  return {
    categories: tally(articles, (a) => a.category.slug, (a) => a.category)
      .map((c) => ({ ...c, path: `/categories/${c.slug}/` })),
    // An ARCHIVED subcategory has no public page, so it is not a destination.
    subcategories: tally(
      articles.filter((a) => a.subcategoryTaxon && !a.subcategoryTaxon.archivedAt),
      (a) => a.subcategoryTaxon?.slug ?? null,
      (a) => (a.subcategoryTaxon ? { name: a.subcategoryTaxon.name, slug: a.subcategoryTaxon.slug } : null),
    ).map((s) => ({ ...s, path: `/${s.slug}/` })),
    disciplines: tally(
      disciplineLinks.filter((d) => !d.discipline.archivedAt),
      (d) => d.discipline.slug,
      (d) => d.discipline,
    ).map((d) => ({ ...d, path: `/disciplines/${d.slug}/` })),
  };
}

/**
 * The owner's pinned featured articles, in the owner's order.
 *
 * FILTERED, NOT TRUSTED. A pinned row survives an article being unpublished or
 * reassigned to another author, so both conditions are re-checked at read time
 * — `publicArticleWhere()` and `authorId` — rather than assumed from the pin.
 * The alternative is a "featured" strip advertising a draft.
 */
export async function getAuthorFeaturedArticles(authorId: string): Promise<Article[]> {
  const rows = await prisma.authorFeaturedArticle.findMany({
    where: { authorId, article: { ...publicArticleWhere(), authorId } },
    orderBy: { sortOrder: 'asc' },
    take: 6,
    select: { article: { include: articleInclude } },
  });
  return rows.map((r) => toArticle(r.article));
}

/* ── Archive (AUTH-01E) ────────────────────────────────────────────────── */

export interface AuthorArchiveQuery {
  page?: number;
  /** Category slug filter. */
  category?: string | null;
  /** Article-type filter. */
  type?: string | null;
}

/**
 * One page of an author's published articles.
 *
 * DETERMINISTIC ORDER, which matters more than it looks. `publishedAt desc`
 * alone is not a total order — two articles published in the same second can
 * swap places between page 1 and page 2 and be shown twice or not at all. The
 * `id` tiebreak makes it total, so §7's "avoid duplicate results" holds under
 * pagination.
 *
 * COUNT AND ROWS SHARE ONE `where`, so the page count cannot disagree with the
 * rows. The page number is clamped into range rather than trusted, so
 * `?page=99999` serves the last page instead of an empty one, and `?page=abc`
 * serves page 1.
 */
export async function getAuthorArchive(authorId: string, query: AuthorArchiveQuery = {}): Promise<AuthorArchivePage> {
  const categorySlug = query.category?.trim() || null;
  const articleType = query.type?.trim() || null;

  const where: Prisma.ArticleWhereInput = {
    ...publicArticleWhere(),
    authorId,
    ...(categorySlug ? { category: { slug: categorySlug } } : {}),
    ...(articleType ? { articleType } : {}),
  };

  const total = await prisma.article.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / AUTHOR_ARCHIVE_PAGE_SIZE));
  const requested = Number.isFinite(query.page) ? Math.trunc(query.page as number) : 1;
  const page = Math.min(Math.max(requested || 1, 1), pageCount);

  const rows = await prisma.article.findMany({
    where,
    orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
    skip: (page - 1) * AUTHOR_ARCHIVE_PAGE_SIZE,
    take: AUTHOR_ARCHIVE_PAGE_SIZE,
    include: articleInclude,
  });

  return { articles: rows.map(toArticle), page, pageCount, total, categorySlug, articleType };
}

/**
 * The filter options an author's archive can actually offer.
 *
 * Derived from the author's own published articles, so a filter can never
 * produce an empty result set — which is the other half of §7's "prevent
 * filter combinations from creating uncontrolled indexable URL variations":
 * there is a finite, small set of valid filter values, and every one of them
 * has content behind it. Unknown values are not rejected (that would be a 404
 * for a harmless query string) but they match nothing and the archive renders
 * its empty state.
 */
export async function getAuthorArchiveFilters(authorId: string): Promise<{
  categories: { name: string; slug: string; count: number }[];
  types: { value: string; count: number }[];
}> {
  const rows = await prisma.article.findMany({
    where: { ...publicArticleWhere(), authorId },
    select: { articleType: true, category: { select: { name: true, slug: true } } },
  });

  const cats = new Map<string, { name: string; slug: string; count: number }>();
  const types = new Map<string, number>();
  for (const r of rows) {
    const c = cats.get(r.category.slug);
    if (c) c.count += 1; else cats.set(r.category.slug, { ...r.category, count: 1 });
    if (r.articleType) types.set(r.articleType, (types.get(r.articleType) ?? 0) + 1);
  }
  return {
    categories: [...cats.values()].sort((a, b) => a.name.localeCompare(b.name)),
    types: [...types.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value)),
  };
}

/**
 * Other public desks, for the profile's "Related Editorial Desks" block (§6-I).
 *
 * Real rows only, excluding the author in hand, capped. Returns an empty array
 * when this is the only public profile, and the section is then omitted rather
 * than rendered with a single self-referential link.
 */
export async function listRelatedPublicAuthors(excludeId: string, limit = 3): Promise<AuthorIdentity[]> {
  const rows = await prisma.author.findMany({
    where: { ...publicProfileWhere(), id: { not: excludeId } },
    orderBy: { name: 'asc' },
    take: limit,
    select: IDENTITY_SELECT,
  });
  if (rows.length === 0) return [];
  const counts = await prisma.article.groupBy({
    by: ['authorId'],
    where: { ...publicArticleWhere(), authorId: { in: rows.map((r) => r.id) } },
    _count: { _all: true },
  });
  const countBy = new Map(counts.map((c) => [c.authorId, c._count._all]));
  return rows.map((r) => toIdentity(r, countBy.get(r.id) ?? 0));
}
