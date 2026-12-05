import 'server-only';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../db';
import { Actor, audit } from './guard';
import { roleHasPermission } from '../auth/rbac';
import { ServiceError } from './articleService';
import { ACTIVE_ONLY, lifecycleWhere, type LifecycleFilter } from './lifecycle';
import { normalizeSlug, slugShapeError } from './slugRules';
import { RESERVED_SUBCATEGORY_SLUGS } from '../../config/routes';
import { WorkflowStatus } from '@prisma/client';
import { publicArticleWhere } from '../fixturePolicy';
import { lockRedirectGraph, writeMoveRedirect, invalidateRedirectCache } from '../redirects/write';
import {
  AuthorPresentationSchema, DEFAULT_AUTHOR_PRESENTATION, MONOGRAM_RE, RESERVED_AUTHOR_SLUGS,
  authorProfilePath, authorPublicationState, isProfilePublic, isProfileSubstantive,
  resolveAuthorPresentation, resolveMonogram,
  type AuthorPresentation, type AuthorPublicationState,
} from './authorProfile';
import { authorDraftDiffers, authorSnapshotFromDraft, readAuthorSnapshot } from './authorSnapshot';

/**
 * Editorial Organization: categories, tags, authors (Batch 04 §8/§9).
 * `taxonomy.manage` for categories/tags; `author.manage` for authors.
 * Foundational seeded categories (id `cat-*`) cannot be deleted. The five
 * primary-section slugs/routes are never changed here.
 */
const requireTaxonomy = (a: Actor) => { if (!roleHasPermission(a.roles, 'taxonomy.manage')) throw new ServiceError('forbidden', 'Not permitted to manage taxonomy'); };
const requireAuthor = (a: Actor) => { if (!roleHasPermission(a.roles, 'author.manage')) throw new ServiceError('forbidden', 'Not permitted to manage authors'); };
const slugify = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

// ---- Categories ----
export interface CategoryRow {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sortOrder: number;
  articleCount: number;
  subcategoryCount: number;
  protected: boolean;
  /** The chosen Media Library asset, or null. */
  heroMediaId: string | null;
  /**
   * That asset's served URL, resolved here so the editor can show a thumbnail
   * without a second round trip per row. Null when no hero is set, and also
   * when the asset has since been deleted — the foreign key empties the id, so
   * the two always agree.
   */
  heroImageUrl: string | null;
  /** The asset's alt text, carried so the public hero can stay accessible. */
  heroImageAlt: string | null;
}

/** The one include both the list and the single read need. */
const categoryHeroSelect = { select: { id: true, url: true, altText: true } } as const;

export async function listCategories(): Promise<CategoryRow[]> {
  const rows = await prisma.category.findMany({
    orderBy: { sortOrder: 'asc' },
    include: { _count: { select: { articles: true, subcategories: true } }, heroMedia: categoryHeroSelect },
  });
  return rows.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    description: c.description,
    sortOrder: c.sortOrder,
    articleCount: c._count.articles,
    subcategoryCount: c._count.subcategories,
    protected: c.id.startsWith('cat-'),
    heroMediaId: c.heroMediaId,
    heroImageUrl: c.heroMedia?.url ?? null,
    heroImageAlt: c.heroMedia?.altText ?? null,
  }));
}

/**
 * `heroMediaId` is OPTIONAL in the schema but NULLABLE in its value, and the
 * difference carries meaning:
 *
 *   - absent      -> leave whatever hero is set alone. A caller that only
 *                    renames a category must not silently clear its image.
 *   - null        -> remove the hero deliberately ("Remove" in the editor).
 *   - a uuid      -> set it, after checking the asset exists.
 */
const CategoryInput = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(600).optional(),
  sortOrder: z.number().int().optional(),
  heroMediaId: z.string().uuid().nullable().optional(),
});
export type CategoryInput = z.input<typeof CategoryInput>;

/**
 * Refuse an id the Media Library cannot serve.
 *
 * Without this the foreign key would reject the write with a constraint name,
 * which tells an operator nothing. Mirrors `saveInfoPageDraft`, which learned
 * the same lesson about `heroMediaId`.
 */
async function resolveCategoryHero(heroMediaId: string | null | undefined): Promise<string | null | undefined> {
  if (heroMediaId === undefined) return undefined;
  if (heroMediaId === null) return null;
  const asset = await prisma.mediaAsset.findUnique({ where: { id: heroMediaId }, select: { id: true } });
  if (!asset) throw new ServiceError('not_found', 'That image is no longer in the Media Library.');
  return asset.id;
}

export async function createCategory(actor: Actor, raw: CategoryInput): Promise<{ id: string }> {
  requireTaxonomy(actor);
  const v = CategoryInput.parse(raw);
  const slug = slugify(v.name);
  if (await prisma.category.findFirst({ where: { OR: [{ slug }, { name: v.name }] } })) throw new ServiceError('conflict', 'A category with that name/slug already exists.');
  const hero = await resolveCategoryHero(v.heroMediaId);
  const c = await prisma.category.create({
    data: { slug, name: v.name, description: v.description ?? null, sortOrder: v.sortOrder ?? 99, heroMediaId: hero ?? null },
  });
  await audit(actor.id, 'category.create', 'category', c.id, v.name);
  return { id: c.id };
}
export async function updateCategory(actor: Actor, id: string, raw: CategoryInput): Promise<void> {
  requireTaxonomy(actor);
  const v = CategoryInput.parse(raw);
  const existing = await prisma.category.findUnique({ where: { id } });
  if (!existing) throw new ServiceError('not_found', 'Category not found');
  const hero = await resolveCategoryHero(v.heroMediaId);
  // Protected (seeded) categories keep their canonical slug; only name/description/order/hero change.
  await prisma.category.update({
    where: { id },
    data: {
      name: v.name,
      description: v.description ?? null,
      sortOrder: v.sortOrder ?? existing.sortOrder,
      ...(hero === undefined ? {} : { heroMediaId: hero }),
    },
  });
  await audit(
    actor.id,
    'category.update',
    'category',
    id,
    hero === undefined || hero === existing.heroMediaId ? v.name : `${v.name} — hero ${hero ? 'set' : 'removed'}`,
  );
}
export async function deleteCategory(actor: Actor, id: string): Promise<void> {
  requireTaxonomy(actor);
  const c = await prisma.category.findUnique({ where: { id }, include: { _count: { select: { articles: true, subcategories: true } } } });
  if (!c) throw new ServiceError('not_found', 'Category not found');
  if (c.id.startsWith('cat-')) throw new ServiceError('forbidden', 'Foundational primary-section categories cannot be deleted.');
  if (c._count.articles > 0) throw new ServiceError('conflict', `Cannot delete: ${c._count.articles} article(s) use this category.`);
  if (c._count.subcategories > 0) throw new ServiceError('conflict', 'Remove or move the subcategories before deleting this category.');
  await prisma.category.delete({ where: { id } });
  // Batch 11: remove polymorphic SEO/FAQ rows for this category (orphan cleanup).
  const { deleteEntitySeoForEntity } = await import('./entitySeoService');
  const { deleteFaqsForEntity } = await import('./faqService');
  await deleteEntitySeoForEntity('CATEGORY', id);
  await deleteFaqsForEntity('CATEGORY', id);
  await audit(actor.id, 'category.delete', 'category', id, c.name);
}

// ---- Subcategories (Batch 04-B) ----

/**
 * Managed Subcategory taxonomy: a curated second level inside ONE primary
 * section. It lives here, beside Categories and Tags, because this service and
 * `taxonomy.manage` already own editorial organisation — a second taxonomy
 * administration system is exactly what the brief forbids.
 *
 * The database is the final integrity boundary (composite FK, three unique
 * constraints, `ON DELETE/UPDATE RESTRICT`). Every rule below is checked here
 * FIRST so an editor reads a sentence instead of a constraint name; the
 * constraint is what makes the rule true even if a future code path forgets it.
 */
export interface SubcategoryRow {
  id: string;
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  name: string;
  slug: string;
  description: string | null;
  /** Landing-page content for the public `/<slug>/` archive. */
  summary: string | null;
  image: string | null;
  imageCredit: string | null;
  guide: string[];
  sortOrder: number;
  archivedAt: Date | null;
  articleCount: number;
}

export interface ListSubcategoriesParams {
  /** Restrict to one primary section. */
  categoryId?: string;
  /** Matches name or slug, case-insensitively. */
  q?: string;
  /** Default `active` — archived rows are hidden unless asked for. */
  lifecycle?: LifecycleFilter;
}

export async function listSubcategories(params: ListSubcategoriesParams = {}): Promise<SubcategoryRow[]> {
  const where: Prisma.SubcategoryWhereInput = { ...lifecycleWhere(params.lifecycle ?? 'active') };
  if (params.categoryId) where.categoryId = params.categoryId;
  if (params.q?.trim()) {
    const q = params.q.trim();
    where.OR = [
      { name: { contains: q, mode: 'insensitive' } },
      { slug: { contains: q, mode: 'insensitive' } },
    ];
  }
  const rows = await prisma.subcategory.findMany({
    where,
    orderBy: [{ category: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { name: 'asc' }],
    include: { category: { select: { slug: true, name: true } }, _count: { select: { articles: true } } },
  });
  return rows.map((s) => ({
    id: s.id, categoryId: s.categoryId, categorySlug: s.category.slug, categoryName: s.category.name,
    name: s.name, slug: s.slug, description: s.description, sortOrder: s.sortOrder,
    summary: s.summary, image: s.image, imageCredit: s.imageCredit,
    guide: Array.isArray(s.guide) ? (s.guide as unknown[]).filter((g): g is string => typeof g === 'string') : [],
    archivedAt: s.archivedAt, articleCount: s._count.articles,
  }));
}

const SubcategoryInput = z.object({
  categoryId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  /** Omitted on create → derived from the name. */
  slug: z.string().trim().max(80).optional(),
  description: z.string().max(600).optional(),
  /**
   * Landing-page content. A subcategory archive is a public entity page, so it
   * carries the same editorial surface a discipline guide does.
   *
   * `guide` is an array of paragraphs rather than rich text: the archive is a
   * short orientation above a list of articles, not another article, and a
   * plain string array needs no sanitiser on the way out.
   */
  summary: z.string().max(600).optional(),
  image: z.string().max(600).optional(),
  imageCredit: z.string().max(300).optional(),
  guide: z.array(z.string().max(2000)).max(12).optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});
export type SubcategoryInput = z.input<typeof SubcategoryInput>;

/**
 * The landing-page columns, normalised the same way on create and update.
 *
 * Blank strings become NULL so "not filled in" is one value rather than two,
 * and an all-blank guide becomes NULL rather than an empty JSON array that
 * would read as "a guide exists and is empty".
 */
function landingFields(v: z.infer<typeof SubcategoryInput>) {
  const guide = v.guide?.map((p) => p.trim()).filter(Boolean) ?? [];
  return {
    summary: v.summary?.trim() || null,
    image: v.image?.trim() || null,
    imageCredit: v.imageCredit?.trim() || null,
    guide: guide.length ? guide : Prisma.DbNull,
  };
}

/** Shape + reserved-word rules, shared with the UI so both agree exactly. */
function resolveSlug(name: string, raw?: string): string {
  const slug = normalizeSlug(raw?.trim() ? raw : name);
  const shape = slugShapeError(slug);
  if (shape) throw new ServiceError('validation', shape);
  return slug;
}

/**
 * A subcategory slug becomes a depth-1 public path, so it shares a namespace
 * with every section and static page the site serves.
 *
 * Next.js would resolve the static route and leave the subcategory permanently
 * unreachable — no error, no warning, just a page nobody can ever open. Refusing
 * the name at write time is the only point where that is still visible.
 */
function assertSlugNotReserved(slug: string): void {
  if (!RESERVED_SUBCATEGORY_SLUGS.has(slug)) return;
  throw new ServiceError(
    'validation',
    `"${slug}" is already a page on this site, so a subcategory cannot use it as its URL — the subcategory would never be reachable. Choose a different slug, for example "nfr-${slug}".`,
  );
}

/**
 * Name is unique per section; SLUG is unique across the whole site.
 *
 * The two scopes differ because the flat public route `/<subcategory>/` is
 * identified by slug alone. Two sections may still both have a "Tickets" — but
 * not two `tickets` — so the slug clash is reported with the owning section
 * named, since that row is invisible from the section the operator is editing.
 */
async function assertUnique(categoryId: string, name: string, slug: string, excludeId?: string): Promise<void> {
  const exclude = excludeId ? { id: { not: excludeId } } : {};
  /**
   * NAME is checked first, and the order is deliberate.
   *
   * A slug is derived from the name, so a duplicate name inside one section
   * produces a duplicate slug as well and BOTH checks fail. Reporting the slug
   * first would answer a question the operator did not ask — they typed a name,
   * not a URL — and would send them to rename the slug when the real problem is
   * the name they just entered.
   */
  const nameClash = await prisma.subcategory.findFirst({
    where: { categoryId, name, ...exclude },
    select: { id: true },
  });
  if (nameClash) throw new ServiceError('conflict', `This section already has a subcategory named "${name}".`);

  const slugClash = await prisma.subcategory.findFirst({
    where: { slug, ...exclude },
    select: { category: { select: { name: true } } },
  });
  if (slugClash) {
    throw new ServiceError(
      'conflict',
      `The URL slug "${slug}" is already used by a subcategory in ${slugClash.category.name}. Subcategory URLs are site-wide, so each one must be unique across every section.`,
    );
  }
}

export async function createSubcategory(actor: Actor, raw: SubcategoryInput): Promise<{ id: string }> {
  requireTaxonomy(actor);
  const v = SubcategoryInput.parse(raw);
  const category = await prisma.category.findUnique({ where: { id: v.categoryId }, select: { id: true, name: true } });
  if (!category) throw new ServiceError('not_found', 'That primary section does not exist.');
  const slug = resolveSlug(v.name, v.slug);
  assertSlugNotReserved(slug);
  await assertUnique(v.categoryId, v.name, slug);
  const max = await prisma.subcategory.aggregate({ where: { categoryId: v.categoryId }, _max: { sortOrder: true } });
  const row = await prisma.subcategory.create({
    data: {
      categoryId: v.categoryId, name: v.name, slug,
      description: v.description?.trim() || null,
      ...landingFields(v),
      sortOrder: v.sortOrder ?? (max._max.sortOrder ?? -1) + 1,
    },
    select: { id: true },
  });
  await audit(actor.id, 'subcategory.create', 'subcategory', row.id, `${category.name} / ${v.name}`);
  return { id: row.id };
}

export async function updateSubcategory(actor: Actor, id: string, raw: SubcategoryInput): Promise<void> {
  requireTaxonomy(actor);
  const v = SubcategoryInput.parse(raw);
  const existing = await prisma.subcategory.findUnique({
    where: { id },
    select: { id: true, categoryId: true, _count: { select: { articles: true } } },
  });
  if (!existing) throw new ServiceError('not_found', 'Subcategory not found');

  /**
   * A parent change is blocked while articles are attached.
   *
   * Moving it would put those articles' subcategory in a section they do not
   * belong to. The database refuses it too (`ON UPDATE RESTRICT` on the
   * composite FK), which is what makes this safe rather than merely polite —
   * without that, Prisma's default CASCADE would have silently rewritten every
   * attached article's `categoryId`, relocating published articles as a side
   * effect of a taxonomy edit.
   */
  if (v.categoryId !== existing.categoryId && existing._count.articles > 0) {
    throw new ServiceError(
      'conflict',
      `Cannot move this subcategory to another section: ${existing._count.articles} article(s) use it. Detach them first, or create a new subcategory in the other section.`,
    );
  }
  if (v.categoryId !== existing.categoryId) {
    if (!(await prisma.category.findUnique({ where: { id: v.categoryId }, select: { id: true } }))) {
      throw new ServiceError('not_found', 'That primary section does not exist.');
    }
  }

  const slug = resolveSlug(v.name, v.slug);
  assertSlugNotReserved(slug);
  await assertUnique(v.categoryId, v.name, slug, id);
  await prisma.subcategory.update({
    where: { id },
    data: {
      categoryId: v.categoryId, name: v.name, slug,
      description: v.description?.trim() || null,
      ...landingFields(v),
      ...(v.sortOrder === undefined ? {} : { sortOrder: v.sortOrder }),
    },
  });
  await audit(actor.id, 'subcategory.update', 'subcategory', id, v.name);
}

/**
 * Archive / reactivate. Archiving keeps every existing article link — it only
 * withdraws the subcategory from NEW assignment, so a published article never
 * silently loses its classification.
 */
export async function setSubcategoryArchived(actor: Actor, id: string, archived: boolean): Promise<void> {
  requireTaxonomy(actor);
  const existing = await prisma.subcategory.findUnique({ where: { id }, select: { name: true } });
  if (!existing) throw new ServiceError('not_found', 'Subcategory not found');
  await prisma.subcategory.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
  await audit(actor.id, archived ? 'subcategory.archive' : 'subcategory.reactivate', 'subcategory', id, existing.name);
}

/**
 * Delete only when nothing references it — ANY article, in any workflow state,
 * blocks it. Mirrors `deleteCategory`, and the FK's `ON DELETE RESTRICT` is the
 * backstop if a future path skips this check.
 */
export async function deleteSubcategory(actor: Actor, id: string): Promise<void> {
  requireTaxonomy(actor);
  const row = await prisma.subcategory.findUnique({
    where: { id },
    select: { name: true, _count: { select: { articles: true } } },
  });
  if (!row) throw new ServiceError('not_found', 'Subcategory not found');
  if (row._count.articles > 0) {
    throw new ServiceError(
      'conflict',
      `Cannot delete: ${row._count.articles} article(s) use this subcategory. Archive it instead to keep those links intact.`,
    );
  }
  await prisma.subcategory.delete({ where: { id } });
  await audit(actor.id, 'subcategory.delete', 'subcategory', id, row.name);
}

/**
 * Active subcategories for one section — what the article editor offers.
 *
 * Archived rows are excluded so they cannot be newly assigned, while an article
 * that already points at an archived one keeps it (the editor adds the current
 * value separately, exactly as Batch 04-A does for a legacy article type).
 */
export async function listAssignableSubcategories(categoryId: string): Promise<{ id: string; name: string }[]> {
  const rows = await prisma.subcategory.findMany({
    where: { categoryId, ...ACTIVE_ONLY },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true },
  });
  return rows;
}

// ---- Tags ----
export interface TagRow { id: string; slug: string; name: string; articleCount: number; }
export async function listTags(q?: string): Promise<TagRow[]> {
  const rows = await prisma.tag.findMany({ where: q ? { name: { contains: q, mode: 'insensitive' } } : undefined, orderBy: { name: 'asc' }, include: { _count: { select: { articles: true } } }, take: 300 });
  return rows.map((t) => ({ id: t.id, slug: t.slug, name: t.name, articleCount: t._count.articles }));
}
export async function createTag(actor: Actor, name: string): Promise<{ id: string }> {
  requireTaxonomy(actor);
  const clean = z.string().min(1).max(60).parse(name);
  const id = `tag-${slugify(clean)}`;
  if (await prisma.tag.findUnique({ where: { id } })) throw new ServiceError('conflict', 'That tag already exists.');
  await prisma.tag.create({ data: { id, slug: slugify(clean), name: clean } });
  await audit(actor.id, 'tag.create', 'tag', id, clean);
  return { id };
}
/**
 * Stage 03 (G-03) — rename a tag IN PLACE.
 *
 * A tag could only be created and deleted, so the only way to correct a name
 * was delete-and-recreate — which drops every `ArticleTag` link, silently
 * unlabelling articles. This updates the row, so the id and all associations
 * survive by construction: nothing touches `ArticleTag` at all.
 *
 * The SLUG moves with the name, because the slug is derived from it and no
 * public tag route exists for an old slug to keep serving. The id does NOT
 * move: it is the association key, and `createTag` derives it from the
 * original name, so a renamed tag keeps an id that reflects its first name.
 * That is deliberate — an id is an identity, not a label.
 */
export async function updateTag(actor: Actor, id: string, name: string): Promise<void> {
  requireTaxonomy(actor);
  const clean = z.string().trim().min(1).max(60).parse(name);
  const existing = await prisma.tag.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!existing) throw new ServiceError('not_found', 'Tag not found');
  if (existing.name === clean) return; // nothing to do; not an error

  const slug = slugify(clean);
  if (!slug) throw new ServiceError('validation', 'That tag name has no usable characters.');
  // Uniqueness is checked here for a readable message; the unique index on
  // `slug` is what makes it true under a concurrent rename.
  const clash = await prisma.tag.findFirst({
    where: { id: { not: id }, OR: [{ name: clean }, { slug }] },
    select: { name: true },
  });
  if (clash) throw new ServiceError('conflict', `Another tag is already called "${clash.name}".`);

  try {
    await prisma.tag.update({ where: { id }, data: { name: clean, slug } });
  } catch (e) {
    // A concurrent rename to the same name loses the race on the unique index.
    if ((e as { code?: string }).code === 'P2002') {
      throw new ServiceError('conflict', `Another tag is already called "${clean}".`);
    }
    throw e;
  }
  await audit(actor.id, 'tag.update', 'tag', id, `${existing.name} → ${clean}`);
}

export async function deleteTag(actor: Actor, id: string): Promise<void> {
  requireTaxonomy(actor);
  const t = await prisma.tag.findUnique({ where: { id } });
  if (!t) throw new ServiceError('not_found', 'Tag not found');
  await prisma.tag.delete({ where: { id } }); // ArticleTag links cascade (associations only)
  await audit(actor.id, 'tag.delete', 'tag', id, t.name);
}

// ---- Authors (public byline identities, distinct from auth Users — §9) ----
/**
 * `bio` and `credentials` are part of the row because the editor EDITS them.
 *
 * They were missing, so the admin form had nothing to prefill from and opened
 * every byline with both fields blank — then saved those blanks back over the
 * stored text. The row a form writes has to be the row the form reads.
 *
 * AUTH-01B widened this for the same reason, and only for that reason: every
 * field below is one the author workspace shows and saves. Adding a control to
 * the workspace without adding its field here would reintroduce exactly the
 * blank-overwrite defect this comment records.
 */
export interface AuthorRow {
  id: string;
  slug: string;
  name: string;
  /** Editorial Title. */
  role: string;
  bio: string | null;
  credentials: string | null;
  /** The beat line under Credentials on the public byline card. */
  editorialBeat: string | null;
  articleCount: number;

  /* AUTH-01B */
  entityType: 'ORGANIZATION' | 'PERSON';
  monogram: string | null;
  /** The monogram the public avatar will actually draw, configured or derived. */
  effectiveMonogram: string;
  profileIntro: string | null;
  profileBody: string | null;
  avatar: string | null;
  avatarAlt: string | null;
  coverImage: string | null;
  coverImageAlt: string | null;
  presentation: AuthorPresentation;
  sameAs: string[];
  profileStatus: WorkflowStatus;
  profilePublishedAt: Date | null;
  archivedAt: Date | null;
  /* FIX-01 Task 03 */
  profileHidden: boolean;
  /** The one state the admin table renders: draft / live / hidden / unpublished / archived. */
  publicationState: AuthorPublicationState;
  /** Whether the draft has diverged from the published version. */
  hasUnpublishedChanges: boolean;
  /** True once a published version exists. */
  hasPublishedVersion: boolean;
  /** Publicly eligible articles — the number the public pages display. */
  publishedArticleCount: number;
  /** `/authors/<slug>/` when the profile is public, else null. */
  profilePath: string | null;
  /** Whether the profile is developed enough to be offered to the index. */
  substantive: boolean;
  /** Owner-pinned featured articles, in order. */
  featuredArticleIds: string[];
}

const AUTHOR_SELECT = {
  id: true, slug: true, name: true, role: true, bio: true, credentials: true, editorialBeat: true,
  entityType: true, monogram: true, profileIntro: true, profileBody: true,
  avatar: true, avatarAlt: true, coverImage: true, coverImageAlt: true,
  presentation: true, sameAs: true, profileStatus: true, profilePublishedAt: true, archivedAt: true,
  publishedSnapshot: true, profileHidden: true,
  _count: { select: { articles: true } },
  featuredArticles: { orderBy: { sortOrder: 'asc' }, select: { articleId: true } },
} satisfies Prisma.AuthorSelect;

function toAuthorRow(
  a: Prisma.AuthorGetPayload<{ select: typeof AUTHOR_SELECT }>,
  publishedArticleCount: number,
): AuthorRow {
  return {
    id: a.id, slug: a.slug, name: a.name, role: a.role,
    bio: a.bio, credentials: a.credentials, editorialBeat: a.editorialBeat,
    articleCount: a._count.articles,
    entityType: a.entityType,
    monogram: a.monogram,
    effectiveMonogram: resolveMonogram(a),
    profileIntro: a.profileIntro,
    profileBody: a.profileBody,
    avatar: a.avatar, avatarAlt: a.avatarAlt,
    coverImage: a.coverImage, coverImageAlt: a.coverImageAlt,
    presentation: resolveAuthorPresentation(a.presentation),
    sameAs: a.sameAs,
    profileStatus: a.profileStatus,
    profilePublishedAt: a.profilePublishedAt,
    archivedAt: a.archivedAt,
    profileHidden: a.profileHidden,
    publicationState: authorPublicationState(a),
    hasPublishedVersion: a.publishedSnapshot != null,
    hasUnpublishedChanges: authorDraftDiffers(
      { ...a, entityType: a.entityType as 'ORGANIZATION' | 'PERSON' },
      readAuthorSnapshot(a.publishedSnapshot),
    ),
    publishedArticleCount,
    profilePath: isProfilePublic(a) ? authorProfilePath(a.slug) : null,
    substantive: isProfileSubstantive({ ...a, publishedArticleCount }),
    featuredArticleIds: a.featuredArticles.map((f) => f.articleId),
  };
}

export async function listAuthors(): Promise<AuthorRow[]> {
  const rows = await prisma.author.findMany({ orderBy: { name: 'asc' }, select: AUTHOR_SELECT });
  if (rows.length === 0) return [];
  /*
    ONE grouped count for the whole list, not one per author. The admin list and
    the public directory both display "N articles" and both must show the
    PUBLICLY ELIGIBLE count — `_count.articles` counts drafts too, and the two
    numbers disagreeing between the workspace and the live page is the kind of
    discrepancy that gets reported as a bug in the page.
  */
  const counts = await prisma.article.groupBy({
    by: ['authorId'],
    where: { ...publicArticleWhere(), authorId: { in: rows.map((r) => r.id) } },
    _count: { _all: true },
  });
  const by = new Map(counts.map((c) => [c.authorId, c._count._all]));
  return rows.map((r) => toAuthorRow(r, by.get(r.id) ?? 0));
}

export async function getAuthor(id: string): Promise<AuthorRow | null> {
  const row = await prisma.author.findUnique({ where: { id }, select: AUTHOR_SELECT });
  if (!row) return null;
  const publishedArticleCount = await prisma.article.count({ where: { ...publicArticleWhere(), authorId: id } });
  return toAuthorRow(row, publishedArticleCount);
}

/**
 * The write contract.
 *
 * THREE-STATE OPTIONAL FIELDS, throughout. An ABSENT key leaves the stored
 * value alone, an EMPTY string clears it, and text replaces it. That rule
 * already governed `bio`, `credentials` and `editorialBeat` — collapsing absent
 * and empty into `?? null` is what once let a caller that never sent a bio
 * erase one — and AUTH-01B extends it to every new text field rather than
 * inventing a second convention for them.
 *
 * CHARACTER BUDGETS ARE PRESERVED EXACTLY: biography 1000, expertise 300, beat
 * 200 (§4 Group 02). The new long-form `profileBody` is deliberately a SEPARATE
 * field with its own larger budget, so the existing biography contract is
 * untouched.
 */
const AuthorInput = z.object({
  name: z.string().min(1).max(120),
  role: z.string().min(1).max(120),
  bio: z.string().max(1000).optional(),
  credentials: z.string().max(300).optional(),
  editorialBeat: z.string().max(200).optional(),

  /* AUTH-01B — identity */
  /**
   * MANUAL SLUG OVERRIDE. Absent means "leave the slug alone", which is the
   * protection §3 asks for against "accidental slug changes when editing
   * display names": renaming an author sends `name` and not `slug`, so the
   * public URL cannot move as a side effect of a typo fix. On CREATE, absent
   * means "generate from the name".
   */
  slug: z.string().max(80).optional(),
  entityType: z.enum(['ORGANIZATION', 'PERSON']).optional(),
  monogram: z.string().max(3).optional(),

  /* AUTH-01B — profile content */
  profileIntro: z.string().max(400).optional(),
  profileBody: z.string().max(6000).optional(),

  /* AUTH-01B — media */
  avatar: z.string().max(500).optional(),
  avatarAlt: z.string().max(300).optional(),
  coverImage: z.string().max(500).optional(),
  coverImageAlt: z.string().max(300).optional(),

  /* AUTH-01B — presentation, validated by the shared schema */
  presentation: AuthorPresentationSchema.partial().optional(),

  /* AUTH-01B — verified external profiles (schema.org sameAs) */
  sameAs: z.array(z.string().max(500)).max(8).optional(),

  /*
    AUTH-01B — publishing.

    FIX-01 Task 03: `profileStatus` is accepted only by `createAuthor`, which
    needs it to seed an already-published author during the AUTH-01A data
    update. `updateAuthor` ignores it; the five lifecycle operations below are
    the only way to change publication state after creation.
  */
  profileStatus: z.nativeEnum(WorkflowStatus).optional(),
  archived: z.boolean().optional(),

  /* AUTH-01B — ordered featured articles */
  featuredArticleIds: z.array(z.string()).max(6).optional(),
});
export type AuthorInput = z.input<typeof AuthorInput>;

/**
 * Validate a slug for an author, or throw.
 *
 * TWO RESERVED SETS, and they are different on purpose. `slugShapeError`
 * carries the shared shape rule and the site-wide reserved paths;
 * `RESERVED_AUTHOR_SLUGS` adds the names that would collide inside the
 * `/authors/` namespace specifically. An author is NOT subject to
 * `RESERVED_SUBCATEGORY_SLUGS`, because `/authors/search/` shadows nothing.
 */
function assertAuthorSlug(slug: string): void {
  const shape = slugShapeError(slug);
  if (shape) throw new ServiceError('validation', shape);
  if (RESERVED_AUTHOR_SLUGS.has(slug)) {
    throw new ServiceError('validation', `"${slug}" is reserved inside /authors/ and cannot be used as an author slug.`);
  }
}

/** Only an absolute http(s) URL is accepted as a verified external profile. */
function normalizeSameAs(values: string[] | undefined): string[] | undefined {
  if (values === undefined) return undefined;
  const out: string[] = [];
  for (const raw of values) {
    const v = raw.trim();
    if (!v) continue;
    let parsed: URL;
    try { parsed = new URL(v); } catch { throw new ServiceError('validation', `"${v}" is not a valid URL.`); }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new ServiceError('validation', 'An external profile URL must start with http:// or https://.');
    }
    if (!out.includes(parsed.toString())) out.push(parsed.toString());
  }
  return out;
}

/**
 * Pin the owner's featured selection, in order.
 *
 * ELIGIBILITY IS ENFORCED HERE, not trusted from the client. §4 Group 04
 * restricts the selection to "eligible published articles assigned to the
 * author", so each id is checked against BOTH conditions in one query and an
 * ineligible id is refused by name rather than silently dropped — dropping it
 * would leave the operator looking at a saved form that lost an entry without
 * saying why.
 */
async function replaceFeaturedArticles(
  tx: Prisma.TransactionClient,
  authorId: string,
  ids: string[],
): Promise<void> {
  await tx.authorFeaturedArticle.deleteMany({ where: { authorId } });
  if (ids.length === 0) return;

  const unique = [...new Set(ids)];
  const eligible = await tx.article.findMany({
    where: { id: { in: unique }, authorId, ...publicArticleWhere() },
    select: { id: true },
  });
  const ok = new Set(eligible.map((e) => e.id));
  const bad = unique.filter((id) => !ok.has(id));
  if (bad.length) {
    throw new ServiceError(
      'validation',
      `Featured articles must be published articles assigned to this author. Not eligible: ${bad.join(', ')}`,
    );
  }
  await tx.authorFeaturedArticle.createMany({
    data: unique.map((articleId, i) => ({ authorId, articleId, sortOrder: i })),
  });
}

/** The fields shared by create and update, with absent-vs-empty honoured. */
function authorWriteData(v: z.output<typeof AuthorInput>, isCreate: boolean): Prisma.AuthorUpdateInput {
  const text = (value: string | undefined) => (value === undefined ? undefined : value.trim() || null);
  const data: Prisma.AuthorUpdateInput = {
    name: v.name,
    role: v.role,
  };
  const assign = <K extends keyof Prisma.AuthorUpdateInput>(key: K, value: Prisma.AuthorUpdateInput[K] | undefined) => {
    if (value !== undefined) data[key] = value;
  };
  assign('bio', text(v.bio));
  assign('credentials', text(v.credentials));
  assign('editorialBeat', text(v.editorialBeat));
  assign('profileIntro', text(v.profileIntro));
  assign('profileBody', text(v.profileBody));
  assign('avatar', text(v.avatar));
  assign('avatarAlt', text(v.avatarAlt));
  assign('coverImage', text(v.coverImage));
  assign('coverImageAlt', text(v.coverImageAlt));
  assign('entityType', v.entityType);
  if (v.monogram !== undefined) {
    const m = v.monogram.trim().toUpperCase();
    if (m && !MONOGRAM_RE.test(m)) {
      throw new ServiceError('validation', 'A monogram must be one to three letters.');
    }
    data.monogram = m || null;
  }
  const sameAs = normalizeSameAs(v.sameAs);
  if (sameAs !== undefined) data.sameAs = sameAs;
  if (v.presentation !== undefined) {
    // Merge onto the complete default set, so a partial save cannot leave the
    // stored JSON missing keys the public page then has to guess.
    data.presentation = AuthorPresentationSchema.parse({
      ...DEFAULT_AUTHOR_PRESENTATION,
      ...v.presentation,
    }) as Prisma.InputJsonValue;
  }
  if (v.archived !== undefined) data.archivedAt = v.archived ? new Date() : null;
  if (isCreate && v.presentation === undefined) {
    data.presentation = DEFAULT_AUTHOR_PRESENTATION as unknown as Prisma.InputJsonValue;
  }
  return data;
}

export async function createAuthor(actor: Actor, raw: AuthorInput): Promise<{ id: string }> {
  requireAuthor(actor);
  const v = AuthorInput.parse(raw);

  // AUTOMATIC SLUG GENERATION, with a manual override (§3).
  const slug = normalizeSlug(v.slug?.trim() || v.name);
  assertAuthorSlug(slug);

  const id = `author-${slugify(v.name)}`;
  if (await prisma.author.findUnique({ where: { id } })) throw new ServiceError('conflict', 'An author byline with that name already exists.');
  // SERVER-SIDE UNIQUENESS, checked before the insert so the operator gets a
  // sentence rather than a unique-constraint error.
  if (await prisma.author.findUnique({ where: { slug } })) {
    throw new ServiceError('conflict', `The slug "${slug}" is already used by another author byline.`);
  }

  const data = authorWriteData(v, true);
  /*
    FIX-01 Task 03 — "New authors must start as drafts by default."

    `profileStatus` is still accepted so the AUTH-01A data update and the tests
    can create an already-published author, but the DEFAULT is DRAFT and a
    create that does publish must also write the snapshot — otherwise the row
    would claim PUBLISHED with nothing for the public to read, which is the one
    state `authorPublicationState` calls "unpublished".
  */
  const status = v.profileStatus ?? 'DRAFT';
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.author.create({
      data: {
        ...(data as Prisma.AuthorCreateInput),
        id,
        slug,
        profileStatus: status,
        profilePublishedAt: status === 'PUBLISHED' ? new Date() : null,
      },
      select: AUTHOR_DRAFT_SELECT,
    });
    if (status === 'PUBLISHED') {
      await tx.author.update({
        where: { id },
        data: { publishedSnapshot: authorSnapshotFromDraft(toDraftFields(row)) as unknown as Prisma.InputJsonValue },
      });
    }
    if (v.featuredArticleIds) await replaceFeaturedArticles(tx, id, v.featuredArticleIds);
    return row;
  });
  void created;
  await audit(actor.id, 'author.create', 'author', id, v.name);
  return { id };
}

/**
 * The result of an update, so the caller knows what to invalidate and whether a
 * redirect was written.
 */
export interface AuthorUpdateResult {
  slug: string;
  previousSlug: string;
  /** A permanent redirect was recorded from the old public profile URL. */
  redirectWritten: boolean;
}

export async function updateAuthor(actor: Actor, id: string, raw: AuthorInput): Promise<AuthorUpdateResult> {
  requireAuthor(actor);
  const v = AuthorInput.parse(raw);
  const existing = await prisma.author.findUnique({
    where: { id },
    select: { slug: true, profileStatus: true, archivedAt: true },
  });
  if (!existing) throw new ServiceError('not_found', 'Author not found');

  /*
    THE SLUG ONLY MOVES WHEN THE OPERATOR SAYS SO.

    §3 asks for "protection against accidental slug changes when editing display
    names". An absent `slug` key means exactly that and nothing else: the stored
    slug is kept, however much the name changed. A supplied slug that normalises
    to the current one is also a no-op, so re-saving the form does not write a
    redirect to itself.
  */
  let slug = existing.slug;
  if (v.slug !== undefined) {
    const next = normalizeSlug(v.slug.trim());
    if (next && next !== existing.slug) {
      assertAuthorSlug(next);
      const holder = await prisma.author.findUnique({ where: { slug: next }, select: { id: true } });
      if (holder && holder.id !== id) {
        throw new ServiceError('conflict', `The slug "${next}" is already used by another author byline.`);
      }
      slug = next;
    }
  }

  /*
    FIX-01 Task 03 — THIS IS NOW A DRAFT SAVE, and nothing else.

    Before FIX-01 this function wrote the columns the public read, so every
    save was an immediate publication: there was no way to correct a biography
    without the half-finished version being live while you worked. It now
    writes only the draft columns. The published version moves when, and only
    when, `publishAuthorProfile` is called.

    `profileStatus` is deliberately NO LONGER accepted here. Publishing,
    unpublishing, hiding, archiving and restoring are five named operations
    with their own guards and their own audit entries; letting a plain field
    save change the publication state is what made "Save" ambiguous in the
    first place. A caller that passes it is ignored rather than refused, so
    older callers keep working — and `profileStatus` has been removed from the
    input schema, so a NEW caller cannot pass it by accident.
  */
  const data = authorWriteData(v, false);
  if (slug !== existing.slug) data.slug = slug;

  let redirectWritten = false;
  await prisma.$transaction(async (tx) => {
    await tx.author.update({ where: { id }, data });
    if (v.featuredArticleIds !== undefined) await replaceFeaturedArticles(tx, id, v.featuredArticleIds);

    /*
      A PERMANENT REDIRECT, BUT ONLY FOR A URL THAT WAS REALLY PUBLIC.

      §8 forbids fabricating "historical URLs that never existed". A profile
      that was DRAFT when its slug changed never served a page at the old path,
      so writing a 308 from it would be inventing history and would occupy a
      path the managed redirect engine could otherwise use legitimately.

      `writeMoveRedirect` is the project's existing move recorder: it claims the
      destination, re-points anything already aimed at the old path, and only
      then writes the row — so chains are flattened and loops cannot form.
    */
    if (slug !== existing.slug && isProfilePublic(existing)) {
      await lockRedirectGraph(tx);
      const move = await writeMoveRedirect(tx, authorProfilePath(existing.slug), authorProfilePath(slug));
      redirectWritten = move.written;
    }
  });
  if (redirectWritten) await invalidateRedirectCache();

  await audit(
    actor.id,
    'author.update',
    'author',
    id,
    slug === existing.slug ? v.name : `${v.name}: slug ${existing.slug} → ${slug}${redirectWritten ? ' (308 written)' : ''}`,
  );
  return { slug, previousSlug: existing.slug, redirectWritten };
}

/**
 * Candidate articles for the featured-article picker.
 *
 * Restricted to publicly eligible articles ASSIGNED TO THIS AUTHOR, which is
 * the same predicate `replaceFeaturedArticles` enforces on save — so the picker
 * cannot offer something the save would refuse. Bounded and searchable, using
 * the same `contains`/`mode: insensitive` shape as `internalLinkSearch`.
 */
export async function searchAuthorArticles(
  actor: Actor,
  authorId: string,
  query = '',
  limit = 20,
): Promise<{ id: string; title: string; slug: string; publishedAt: Date | null }[]> {
  requireAuthor(actor);
  const q = query.trim();
  return prisma.article.findMany({
    where: {
      ...publicArticleWhere(),
      authorId,
      ...(q ? { OR: [{ title: { contains: q, mode: 'insensitive' } }, { slug: { contains: q, mode: 'insensitive' } }] } : {}),
    },
    orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
    take: Math.min(Math.max(limit, 1), 50),
    select: { id: true, title: true, slug: true, publishedAt: true },
  });
}

/* ── FIX-01 Task 04: article assignment ────────────────────────────────── */

export interface AssignableArticle {
  id: string;
  title: string;
  slug: string;
  workflowStatus: WorkflowStatus;
  categoryName: string;
  articleType: string;
  publishedAt: Date | null;
  /** Who it belongs to NOW — shown before any reassignment is confirmed. */
  currentAuthorId: string;
  currentAuthorName: string;
}

/**
 * Candidates for the Search & Assign picker.
 *
 * DELIBERATELY WIDER THAN THE FEATURED PICKER, which is the defect §4
 * diagnoses: the featured picker searches only published articles already
 * assigned to this author, so a NEW author with nothing assigned searched an
 * empty set and got an unexplained "no results". That restriction is correct
 * for Featured and wrong for Assign. This one covers every article the
 * operator could legitimately move, INCLUDING articles currently assigned to
 * somebody else, and it reports who that somebody is so the UI can warn before
 * confirming.
 *
 * Drafts are included on purpose: assigning a byline to an article that has
 * not shipped yet is ordinary editorial work, and refusing it would force the
 * operator to publish first.
 */
export async function searchAssignableArticles(
  actor: Actor,
  opts: { query?: string; categorySlug?: string | null; articleType?: string | null; excludeAuthorId?: string | null; limit?: number } = {},
): Promise<AssignableArticle[]> {
  requireAuthor(actor);
  const q = (opts.query ?? '').trim();
  const rows = await prisma.article.findMany({
    where: {
      ...(q ? { OR: [{ title: { contains: q, mode: 'insensitive' } }, { slug: { contains: q, mode: 'insensitive' } }] } : {}),
      ...(opts.categorySlug ? { category: { slug: opts.categorySlug } } : {}),
      ...(opts.articleType ? { articleType: opts.articleType } : {}),
      ...(opts.excludeAuthorId ? { authorId: { not: opts.excludeAuthorId } } : {}),
    },
    orderBy: [{ publishedAt: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }],
    take: Math.min(Math.max(opts.limit ?? 25, 1), 50),
    select: {
      id: true, title: true, slug: true, workflowStatus: true, articleType: true, publishedAt: true,
      category: { select: { name: true } },
      author: { select: { id: true, name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id, title: r.title, slug: r.slug, workflowStatus: r.workflowStatus,
    categoryName: r.category.name, articleType: r.articleType, publishedAt: r.publishedAt,
    currentAuthorId: r.author.id, currentAuthorName: r.author.name,
  }));
}

/** The articles currently assigned to an author, for the Assigned Articles list. */
export async function listAuthorAssignedArticles(actor: Actor, authorId: string): Promise<AssignableArticle[]> {
  requireAuthor(actor);
  const rows = await prisma.article.findMany({
    where: { authorId },
    orderBy: [{ workflowStatus: 'asc' }, { publishedAt: 'desc' }, { id: 'asc' }],
    take: 200,
    select: {
      id: true, title: true, slug: true, workflowStatus: true, articleType: true, publishedAt: true,
      category: { select: { name: true } },
      author: { select: { id: true, name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id, title: r.title, slug: r.slug, workflowStatus: r.workflowStatus,
    categoryName: r.category.name, articleType: r.articleType, publishedAt: r.publishedAt,
    currentAuthorId: r.author.id, currentAuthorName: r.author.name,
  }));
}

export interface AssignmentOutcome {
  assigned: { id: string; title: string; previousAuthorName: string }[];
  /** Articles whose author changed under the operator between preview and confirm. */
  skipped: { id: string; title: string; reason: string }[];
  /** Featured pins dropped because the article left this author. */
  unpinned: number;
}

/**
 * Reassign articles to an author — an EXPLICIT editorial operation.
 *
 * §4: "Never silently overwrite an article's author" and "Article reassignment
 * must be an explicit editorial operation, not an incidental side effect of
 * saving author profile settings." So this is its own function with its own
 * action and its own confirmation in the UI; nothing in the profile save path
 * reaches it.
 *
 * NOT A SECOND ASSIGNMENT SYSTEM. It writes `Article.authorId` — the one
 * relationship that has always decided authorship — with the same
 * `version: { increment: 1 }` bump `deleteAuthor`'s reassignment has used
 * since Batch 04, so optimistic locking and revision counting behave
 * identically.
 *
 * OPTIMISTIC-CONCURRENCY GUARD. `expected` carries the author the operator was
 * SHOWN when they confirmed. If an article has moved since, it is skipped and
 * reported rather than overwritten — the difference between a confirmation and
 * a race.
 *
 * FEATURED PINS ARE REVALIDATED. An article leaving an author takes its
 * featured pin with it, because a pin to an article the author no longer wrote
 * is exactly the stale claim §4's "eligibility revalidation after article
 * reassignment" asks about.
 */
export async function assignArticlesToAuthor(
  actor: Actor,
  authorId: string,
  items: { articleId: string; expectedAuthorId?: string }[],
): Promise<AssignmentOutcome> {
  requireAuthor(actor);
  if (items.length === 0) throw new ServiceError('validation', 'Select at least one article to assign.');
  if (items.length > 50) throw new ServiceError('validation', 'Assign at most 50 articles at a time.');

  const target = await prisma.author.findUnique({ where: { id: authorId }, select: { id: true, name: true } });
  if (!target) throw new ServiceError('not_found', 'Author not found');

  const out: AssignmentOutcome = { assigned: [], skipped: [], unpinned: 0 };

  await prisma.$transaction(async (tx) => {
    for (const item of items) {
      const article = await tx.article.findUnique({
        where: { id: item.articleId },
        select: { id: true, title: true, authorId: true, author: { select: { name: true } } },
      });
      if (!article) { out.skipped.push({ id: item.articleId, title: item.articleId, reason: 'The article no longer exists.' }); continue; }
      if (article.authorId === authorId) { out.skipped.push({ id: article.id, title: article.title, reason: 'Already assigned to this author.' }); continue; }
      if (item.expectedAuthorId && item.expectedAuthorId !== article.authorId) {
        out.skipped.push({ id: article.id, title: article.title, reason: `Reassigned to ${article.author.name} by someone else — review it again.` });
        continue;
      }

      const previousAuthorId = article.authorId;
      await tx.article.update({ where: { id: article.id }, data: { authorId, version: { increment: 1 } } });
      // The pin belonged to the previous author and no longer can.
      const dropped = await tx.authorFeaturedArticle.deleteMany({ where: { articleId: article.id, authorId: previousAuthorId } });
      out.unpinned += dropped.count;
      out.assigned.push({ id: article.id, title: article.title, previousAuthorName: article.author.name });
    }

    if (out.assigned.length) {
      await tx.auditLog.create({
        data: {
          actorId: actor.id, action: 'author.articles.assign', entityType: 'author', entityId: authorId,
          detail: `${target.name}: ${out.assigned.length} article(s) reassigned — ${out.assigned.map((a) => `${a.title} (was ${a.previousAuthorName})`).join('; ')}`,
        },
      });
    }
  });

  return out;
}

/** Category and article-type options for the assignment picker's filters. */
export async function getAssignmentFilters(actor: Actor): Promise<{
  categories: { slug: string; name: string }[];
  types: string[];
}> {
  requireAuthor(actor);
  const [categories, typeRows] = await Promise.all([
    prisma.category.findMany({ orderBy: { sortOrder: 'asc' }, select: { slug: true, name: true } }),
    prisma.article.findMany({ distinct: ['articleType'], select: { articleType: true }, orderBy: { articleType: 'asc' } }),
  ]);
  return { categories, types: typeRows.map((t) => t.articleType).filter(Boolean) };
}

/* ── FIX-01 Task 03: the author publication lifecycle ──────────────────── */

/** The draft half of the row — exactly what a snapshot is taken from. */
const AUTHOR_DRAFT_SELECT = {
  name: true, role: true, entityType: true, monogram: true, avatar: true, avatarAlt: true,
  coverImage: true, coverImageAlt: true, profileIntro: true, bio: true, profileBody: true,
  credentials: true, editorialBeat: true, sameAs: true, presentation: true,
} satisfies Prisma.AuthorSelect;

function toDraftFields(row: Prisma.AuthorGetPayload<{ select: typeof AUTHOR_DRAFT_SELECT }>) {
  return { ...row, entityType: row.entityType as 'ORGANIZATION' | 'PERSON' };
}

/** What a lifecycle operation reports back, so the caller can scope its cache. */
export interface AuthorLifecycleResult {
  slug: string;
  state: AuthorPublicationState;
}

async function lifecycleTarget(id: string) {
  const row = await prisma.author.findUnique({
    where: { id },
    select: {
      id: true, slug: true, name: true, profileStatus: true, profilePublishedAt: true,
      archivedAt: true, profileHidden: true, publishedSnapshot: true,
    },
  });
  if (!row) throw new ServiceError('not_found', 'Author not found');
  return row;
}

/**
 * PUBLISH PROFILE / PUBLISH CHANGES — copy the draft to the snapshot.
 *
 * One operation for both buttons, because they are one operation: the first
 * time it runs there is no snapshot and the profile goes live; afterwards it
 * replaces the snapshot and the live page updates. The workspace shows
 * different labels because the two mean different things to an operator, not
 * because the service does different work.
 *
 * ATOMIC. The snapshot, the status and the timestamp move in one transaction,
 * so there is no instant at which the row claims PUBLISHED with no version to
 * serve.
 *
 * Publishing also CLEARS `profileHidden` and `archivedAt`: pressing Publish on
 * a hidden or archived profile plainly means "make this live", and leaving it
 * invisible afterwards would be a silent no-op.
 */
export async function publishAuthorProfile(actor: Actor, id: string): Promise<AuthorLifecycleResult> {
  requireAuthor(actor);
  const target = await lifecycleTarget(id);
  const first = target.publishedSnapshot == null;

  await prisma.$transaction(async (tx) => {
    const draft = await tx.author.findUniqueOrThrow({ where: { id }, select: AUTHOR_DRAFT_SELECT });
    await tx.author.update({
      where: { id },
      data: {
        publishedSnapshot: authorSnapshotFromDraft(toDraftFields(draft)) as unknown as Prisma.InputJsonValue,
        profileStatus: 'PUBLISHED',
        profileHidden: false,
        archivedAt: null,
        // First publication only: the date it FIRST went live is a fact about
        // the record and is never rewritten by a later re-publish.
        ...(target.profilePublishedAt ? {} : { profilePublishedAt: new Date() }),
      },
    });
  });

  await audit(actor.id, 'author.publish', 'author', id, first ? `${target.name}: first publication` : `${target.name}: republished`);
  return { slug: target.slug, state: 'live' };
}

/**
 * HIDE / SHOW — take the published version off the site, or put it back.
 *
 * The snapshot is NOT discarded, which is the whole difference from Unpublish:
 * Show restores precisely what was live before, with no republish and no
 * chance of shipping draft edits made in between.
 *
 * It does not touch `Article.authorId`. §2: "Hiding or unpublishing a profile
 * must not remove the author identity from existing published articles." The
 * byline keeps the name and stops linking, because `profilePath` goes null.
 */
export async function setAuthorProfileHidden(actor: Actor, id: string, hidden: boolean): Promise<AuthorLifecycleResult> {
  requireAuthor(actor);
  const target = await lifecycleTarget(id);
  if (hidden && target.publishedSnapshot == null) {
    throw new ServiceError('validation', 'This profile has no published version to hide. Unpublish is not needed and Hide does nothing.');
  }
  await prisma.author.update({ where: { id }, data: { profileHidden: hidden } });
  await audit(actor.id, hidden ? 'author.hide' : 'author.show', 'author', id, target.name);
  return { slug: target.slug, state: hidden ? 'hidden' : 'live' };
}

/**
 * UNPUBLISH — discard the published version.
 *
 * Stronger than Hide and not reversible by a single click: there is nothing to
 * restore afterwards, so the profile must be published again from the draft.
 * The draft itself is untouched, as is every article's author.
 *
 * `profilePublishedAt` is kept, which is what lets `authorPublicationState`
 * tell "never published" from "published then withdrawn".
 */
export async function unpublishAuthorProfile(actor: Actor, id: string): Promise<AuthorLifecycleResult> {
  requireAuthor(actor);
  const target = await lifecycleTarget(id);
  await prisma.author.update({
    where: { id },
    data: { publishedSnapshot: Prisma.DbNull, profileStatus: 'DRAFT', profileHidden: false },
  });
  await audit(actor.id, 'author.unpublish', 'author', id, target.name);
  return { slug: target.slug, state: 'unpublished' };
}

/**
 * ARCHIVE / RESTORE — the soft delete every other family in this schema uses.
 *
 * Archiving withdraws the public page and keeps the row, its articles and its
 * audit trail. Restoring returns it to whatever it was: still published if it
 * has a snapshot, a draft if it does not. It never republishes something that
 * was not published, which is why the status is not forced here.
 */
export async function setAuthorArchived(actor: Actor, id: string, archived: boolean): Promise<AuthorLifecycleResult> {
  requireAuthor(actor);
  const target = await lifecycleTarget(id);
  await prisma.author.update({ where: { id }, data: { archivedAt: archived ? new Date() : null } });
  await audit(actor.id, archived ? 'author.archive' : 'author.restore', 'author', id, target.name);
  const state = archived
    ? 'archived'
    : authorPublicationState({ ...target, archivedAt: null });
  return { slug: target.slug, state };
}

export async function deleteAuthor(actor: Actor, id: string, replacementId?: string): Promise<void> {
  requireAuthor(actor);
  if (replacementId === id) throw new ServiceError('validation', 'Choose a different replacement byline.');

  try {
    await prisma.$transaction(async (tx) => {
      const author = await tx.author.findUnique({ where: { id }, select: { name: true } });
      if (!author) throw new ServiceError('not_found', 'Author not found.');

      let detail = author.name;
      if (replacementId) {
        const replacement = await tx.author.findUnique({ where: { id: replacementId }, select: { name: true } });
        if (!replacement) throw new ServiceError('not_found', 'The replacement byline no longer exists.');
        const { count } = await tx.article.updateMany({
          where: { authorId: id },
          data: { authorId: replacementId, version: { increment: 1 } },
        });
        detail = `${author.name}: reassigned ${count} article(s) to ${replacement.name} (${replacementId})`;
      } else {
        const count = await tx.article.count({ where: { authorId: id } });
        if (count > 0) throw new ServiceError('conflict', 'Choose a replacement byline for the linked articles before deleting.');
      }

      await tx.author.delete({ where: { id } });
      await tx.auditLog.create({ data: { actorId: actor.id, action: 'author.delete', entityType: 'author', entityId: id, detail } });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2003', 'P2025', 'P2034'].includes(error.code)) {
      throw new ServiceError('conflict', 'The byline or its linked articles changed. Refresh and try again.');
    }
    throw error;
  }
}
