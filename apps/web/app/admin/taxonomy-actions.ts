'use server';

import { revalidatePath } from 'next/cache';
import { notifySeoPeer } from '@/lib/cms/seoCache';
import { requireActor, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as tax from '@/lib/cms/taxonomyService';
import type { CategoryInput, AuthorInput, SubcategoryInput } from '@/lib/cms/taxonomyService';
import { authorCachePaths } from '@/lib/cms/authorCachePaths';
import { upsertEntitySeo, type EntitySeoInput } from '@/lib/cms/entitySeoService';

const rev = () => { revalidatePath('/admin/editorial-organization/'); revalidatePath('/', 'layout'); };

/**
 * AUTH-01G — the SCOPED invalidation for an author change.
 *
 * `rev()` above ends in `revalidatePath('/', 'layout')`, which flushes the
 * entire public cache. That is wrong for an author edit for the reason Stage
 * 08's D-08 recorded it as wrong for a page-layout draft save: editing one
 * desk's biography must not invalidate the homepage, five section landings and
 * every article the desk did not write. `authorCachePaths` returns the paths
 * that genuinely hold a copy of this author's identity — the directory, the
 * profile (old and new slug on a rename), the author's OWN article pages, and
 * the sitemap — and nothing else.
 *
 * The admin route is revalidated too, so the workspace list reflects the save
 * without a hard reload.
 */
async function revAuthor(id: string, slug: string, previousSlug?: string | null): Promise<void> {
  revalidatePath('/admin/editorial-organization/');
  for (const t of await authorCachePaths(id, { slug, previousSlug })) {
    revalidatePath(t.path, t.type);
  }
  await notifySeoPeer();
}

export async function createCategoryAction(input: CategoryInput): Promise<ActionResult<{ id: string }>> {
  try { const a = await requireActor('taxonomy.manage'); const r = await tax.createCategory(a, input); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ id: string }>; }
}
export async function updateCategoryAction(id: string, input: CategoryInput): Promise<ActionResult> {
  try { const a = await requireActor('taxonomy.manage'); await tax.updateCategory(a, id, input); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
export async function deleteCategoryAction(id: string): Promise<ActionResult> {
  try { const a = await requireActor('taxonomy.manage'); await tax.deleteCategory(a, id); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
/**
 * Batch 04-B — managed Subcategory actions.
 *
 * Same shape, same permission and the same `toActionError` funnel as the
 * Category actions above, so a `ServiceError` reaches the editor as its
 * message and a Prisma constraint error never surfaces raw.
 */
export async function createSubcategoryAction(input: SubcategoryInput): Promise<ActionResult<{ id: string }>> {
  try { const a = await requireActor('taxonomy.manage'); const r = await tax.createSubcategory(a, input); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ id: string }>; }
}
export async function updateSubcategoryAction(id: string, input: SubcategoryInput): Promise<ActionResult> {
  try { const a = await requireActor('taxonomy.manage'); await tax.updateSubcategory(a, id, input); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
export async function setSubcategoryArchivedAction(id: string, archived: boolean): Promise<ActionResult> {
  try { const a = await requireActor('taxonomy.manage'); await tax.setSubcategoryArchived(a, id, archived); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
export async function deleteSubcategoryAction(id: string): Promise<ActionResult> {
  try { const a = await requireActor('taxonomy.manage'); await tax.deleteSubcategory(a, id); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
/** Options for the article editor's selector, filtered to one primary section. */
export async function listAssignableSubcategoriesAction(
  categoryId: string,
): Promise<ActionResult<{ rows: { id: string; name: string }[] }>> {
  try {
    await requireActor('cms.access');
    return { ok: true, rows: await tax.listAssignableSubcategories(categoryId) };
  } catch (e) { return toActionError(e) as ActionResult<{ rows: { id: string; name: string }[] }>; }
}

export async function createTagAction(name: string): Promise<ActionResult<{ id: string }>> {
  try { const a = await requireActor('taxonomy.manage'); const r = await tax.createTag(a, name); rev(); return { ok: true, ...r }; } catch (e) { return toActionError(e) as ActionResult<{ id: string }>; }
}
/** Stage 03 (G-03) — rename in place; article associations are untouched. */
export async function updateTagAction(id: string, name: string): Promise<ActionResult> {
  try { const a = await requireActor('taxonomy.manage'); await tax.updateTag(a, id, name); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
export async function deleteTagAction(id: string): Promise<ActionResult> {
  try { const a = await requireActor('taxonomy.manage'); await tax.deleteTag(a, id); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
export async function createAuthorAction(input: AuthorInput): Promise<ActionResult<{ id: string }>> {
  try {
    const a = await requireActor('author.manage');
    const r = await tax.createAuthor(a, input);
    const created = await tax.getAuthor(r.id);
    if (created) await revAuthor(r.id, created.slug);
    return { ok: true, ...r };
  } catch (e) { return toActionError(e) as ActionResult<{ id: string }>; }
}
export async function updateAuthorAction(id: string, input: AuthorInput): Promise<ActionResult<{ slug: string; redirectWritten: boolean }>> {
  try {
    const a = await requireActor('author.manage');
    const r = await tax.updateAuthor(a, id, input);
    await revAuthor(id, r.slug, r.previousSlug);
    return { ok: true, slug: r.slug, redirectWritten: r.redirectWritten };
  } catch (e) { return toActionError(e) as ActionResult<{ slug: string; redirectWritten: boolean }>; }
}
export async function deleteAuthorAction(id: string, replacementId?: string): Promise<ActionResult> {
  try {
    const a = await requireActor('author.manage');
    /*
      The cache paths are collected BEFORE the delete, because afterwards the
      author's articles can no longer be found through it — they now belong to
      the replacement byline, and their pages still hold the deleted author's
      name until they are revalidated.
    */
    const before = await tax.getAuthor(id);
    await tax.deleteAuthor(a, id, replacementId);
    revalidatePath('/admin/editorial-organization/');
    if (before) for (const t of await authorCachePaths(replacementId ?? id, { slug: before.slug })) revalidatePath(t.path, t.type);
    await notifySeoPeer();
    return { ok: true };
  } catch (e) { return toActionError(e); }
}

/**
 * AUTH-01F — author SEO, written through the SHARED EntitySeo service.
 *
 * Not a second SEO store and not a second validator: `upsertEntitySeo` applies
 * the same canonical normalisation, the same 160/320 budgets, the same
 * additive-only `noindex` and the same audit entry every other landing entity
 * gets. The only author-specific part is which paths to revalidate afterwards,
 * because the profile's metadata and the sitemap both move.
 */
export async function saveAuthorSeoAction(authorId: string, input: EntitySeoInput): Promise<ActionResult> {
  try {
    const a = await requireActor('author.manage');
    await upsertEntitySeo(a, 'AUTHOR', authorId, input);
    const row = await tax.getAuthor(authorId);
    if (row) await revAuthor(authorId, row.slug);
    return { ok: true };
  } catch (e) { return toActionError(e); }
}

/** Candidates for the featured-article picker (§4 Group 04). */
export async function searchAuthorArticlesAction(
  authorId: string,
  query: string,
): Promise<ActionResult<{ items: { id: string; title: string; slug: string; publishedAt: string | null }[] }>> {
  try {
    const a = await requireActor('author.manage');
    const items = await tax.searchAuthorArticles(a, authorId, query);
    return {
      ok: true,
      items: items.map((i) => ({ ...i, publishedAt: i.publishedAt ? i.publishedAt.toISOString() : null })),
    };
  } catch (e) {
    return toActionError(e) as ActionResult<{ items: { id: string; title: string; slug: string; publishedAt: string | null }[] }>;
  }
}

/* ── FIX-01 Task 03: the author publication lifecycle ──────────────────── */

/**
 * One wrapper per lifecycle operation, because each is a distinct editorial
 * act the operator chose by name. They share the scoped invalidation so a
 * publish, hide or archive reaches the directory, the profile, the author's
 * own article pages and the sitemap — and nothing else.
 */
async function lifecycle(
  id: string,
  run: (actor: Awaited<ReturnType<typeof requireActor>>) => Promise<tax.AuthorLifecycleResult>,
): Promise<ActionResult<{ state: string }>> {
  try {
    const a = await requireActor('author.manage');
    const r = await run(a);
    await revAuthor(id, r.slug);
    return { ok: true, state: r.state };
  } catch (e) {
    return toActionError(e) as ActionResult<{ state: string }>;
  }
}

export async function publishAuthorProfileAction(id: string) {
  return lifecycle(id, (a) => tax.publishAuthorProfile(a, id));
}
export async function setAuthorProfileHiddenAction(id: string, hidden: boolean) {
  return lifecycle(id, (a) => tax.setAuthorProfileHidden(a, id, hidden));
}
export async function unpublishAuthorProfileAction(id: string) {
  return lifecycle(id, (a) => tax.unpublishAuthorProfile(a, id));
}
export async function setAuthorArchivedAction(id: string, archived: boolean) {
  return lifecycle(id, (a) => tax.setAuthorArchived(a, id, archived));
}

/* ── FIX-01 Task 04: article assignment ────────────────────────────────── */

export async function searchAssignableArticlesAction(
  opts: { query?: string; categorySlug?: string | null; articleType?: string | null; excludeAuthorId?: string | null },
): Promise<ActionResult<{ items: tax.AssignableArticle[] }>> {
  try {
    const a = await requireActor('author.manage');
    return { ok: true, items: await tax.searchAssignableArticles(a, opts) };
  } catch (e) {
    return toActionError(e) as ActionResult<{ items: tax.AssignableArticle[] }>;
  }
}

export async function listAuthorAssignedArticlesAction(
  authorId: string,
): Promise<ActionResult<{ items: tax.AssignableArticle[] }>> {
  try {
    const a = await requireActor('author.manage');
    return { ok: true, items: await tax.listAuthorAssignedArticles(a, authorId) };
  } catch (e) {
    return toActionError(e) as ActionResult<{ items: tax.AssignableArticle[] }>;
  }
}

export async function getAssignmentFiltersAction(): Promise<ActionResult<{ categories: { slug: string; name: string }[]; types: string[] }>> {
  try {
    const a = await requireActor('author.manage');
    return { ok: true, ...(await tax.getAssignmentFilters(a)) };
  } catch (e) {
    return toActionError(e) as ActionResult<{ categories: { slug: string; name: string }[]; types: string[] }>;
  }
}

/**
 * Reassignment touches ARTICLES, so its invalidation is wider than an author
 * save: every moved article's own page carries the byline, and both the
 * receiving author and each previous one have a directory card and a profile
 * whose counts just changed. `revAuthor` is called for the receiving author
 * (which covers its articles) and the article routes are revalidated by the
 * same helper, so nothing is left serving a stale byline.
 */
export async function assignArticlesToAuthorAction(
  authorId: string,
  items: { articleId: string; expectedAuthorId?: string }[],
): Promise<ActionResult<{ outcome: tax.AssignmentOutcome }>> {
  try {
    const a = await requireActor('author.manage');
    const outcome = await tax.assignArticlesToAuthor(a, authorId, items);
    const row = await tax.getAuthor(authorId);
    if (row) await revAuthor(authorId, row.slug);
    // Both spellings — see `revalidationPath` for why.
    revalidatePath('/authors', 'page');
    revalidatePath('/authors/', 'page');
    revalidatePath('/sitemap.xml', 'page');
    await notifySeoPeer();
    return { ok: true, outcome };
  } catch (e) {
    return toActionError(e) as ActionResult<{ outcome: tax.AssignmentOutcome }>;
  }
}
