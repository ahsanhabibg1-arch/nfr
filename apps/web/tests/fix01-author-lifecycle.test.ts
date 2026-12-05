import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import type { Actor } from '@/lib/cms/guard';
import {
  AUTHOR_SNAPSHOT_KEYS, authorDraftDiffers, authorSnapshotFromDraft, readAuthorSnapshot,
} from '@/lib/cms/authorSnapshot';
import { authorPublicationState, isProfilePublic } from '@/lib/cms/authorProfile';

/**
 * AUTH-01-FIX-01 — the owner's UAT findings, pinned.
 *
 * Each block names the defect it prevents coming back, because every one of
 * them was found by a person using the CMS rather than by a test.
 */

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const code = (p: string) =>
  read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/* ════════════════ Task 01 — author search ════════════════ */

describe('FIX-01 Task 01 — authors are a public search type', () => {
  /**
   * THE DEFECT: searching an author's name returned nothing. The profile
   * existed, was PUBLISHED and served a 200 at its own URL; the search engine
   * simply had four result types and `author` was not one of them.
   */
  it('the engine declares and returns an author branch', () => {
    const src = code('lib/search/publicSearch.ts');
    expect(src, 'the type filter must accept it').toContain("t === 'author'");
    expect(src).toContain("type: 'author' as const");
    expect(src).toContain('authors.length');
    expect(read('lib/search/types.ts')).toContain("| 'author'");
    expect(read('lib/search/types.ts')).toContain('authors: PublicSearchResult[]');
  });

  it('[structural] scores name, slug, title, expertise, beat and introduction', () => {
    const src = code('lib/search/publicSearch.ts');
    expect(src).toMatch(/scoreText\(\[row\.name, a\.slug, row\.role, row\.credentials, row\.editorialBeat, row\.profileIntro\]/);
  });

  it('[structural] offers Authors in the Type filter and wires a dedicated card', () => {
    expect(read('components/search/SearchControls.tsx')).toContain('<option value="author">Authors</option>');
    const page = read('app/(public)/search/page.tsx');
    expect(page).toContain('AuthorResultCard');
    expect(page).toMatch(/r\.monogram/);
    expect(page).toMatch(/r\.imageUrl \? \(/);
  });

  it('reaches the navbar search experience too', () => {
    const modal = read('components/SearchModal.tsx');
    expect(modal).toContain('searchAuthors');
    expect(modal).toContain("'authors'");
    expect(read('app/(public)/layout.tsx')).toContain('getPublicAuthorIndex()');
  });

  /**
   * §1 — "Keep search-engine indexing eligibility separate from internal
   * website search eligibility", and an author with zero articles must still
   * be discoverable internally.
   */
  it('internal search eligibility is NOT the sitemap rule', () => {
    const content = code('lib/cms/authorContent.ts');
    const whereBlock = content.slice(content.indexOf('export function publicAuthorWhere'));
    expect(whereBlock, 'the public predicate must not test thinness')
      .not.toContain('substantive');
    // The sitemap, by contrast, does.
    expect(code('lib/seo/sitemapEntries.ts')).toContain('substantive');
  });
});

/* ════════════════ one predicate ════════════════ */

describe('FIX-01 — one definition of "this author is public"', () => {
  /**
   * THE DEFECT: hiding a profile removed it from the directory and the sitemap
   * and left it in public search, because `publicSearch.ts` and `lib/content.ts`
   * each carried their own copy of the predicate, written before
   * `profileHidden` and `publishedSnapshot` existed.
   */
  it('every public reader imports the shared `where`', () => {
    for (const f of ['lib/search/publicSearch.ts', 'lib/content.ts']) {
      expect(code(f), `${f} must use the shared predicate`).toContain('publicAuthorWhere()');
      expect(code(f), `${f} must not carry its own copy`)
        .not.toMatch(/where:\s*\{\s*profileStatus:\s*'PUBLISHED',\s*archivedAt:\s*null\s*\}/);
    }
  });

  it('the in-memory gate agrees with the database filter', () => {
    const live = { profileStatus: 'PUBLISHED', archivedAt: null, profileHidden: false, publishedSnapshot: { name: 'x' } };
    expect(isProfilePublic(live)).toBe(true);
    expect(isProfilePublic({ ...live, profileHidden: true }), 'hidden').toBe(false);
    expect(isProfilePublic({ ...live, publishedSnapshot: null }), 'no published version').toBe(false);
    expect(isProfilePublic({ ...live, archivedAt: new Date() }), 'archived').toBe(false);
    expect(isProfilePublic({ ...live, profileStatus: 'DRAFT' }), 'draft').toBe(false);
  });

  /**
   * A row shape that does not SELECT the snapshot must keep its pre-FIX-01
   * answer rather than reporting every author as unpublished — the mapper's
   * article author is one such caller.
   */
  it('an unselected snapshot column is permissive, an explicit null is not', () => {
    expect(isProfilePublic({ profileStatus: 'PUBLISHED', archivedAt: null })).toBe(true);
    expect(isProfilePublic({ profileStatus: 'PUBLISHED', archivedAt: null, publishedSnapshot: null })).toBe(false);
  });

  it('names the five states an operator sees', () => {
    const snap = { name: 'x' };
    expect(authorPublicationState({ profileStatus: 'DRAFT', publishedSnapshot: null })).toBe('draft');
    expect(authorPublicationState({ profileStatus: 'PUBLISHED', publishedSnapshot: snap })).toBe('live');
    expect(authorPublicationState({ profileStatus: 'PUBLISHED', publishedSnapshot: snap, profileHidden: true })).toBe('hidden');
    expect(authorPublicationState({ profileStatus: 'DRAFT', publishedSnapshot: null, profilePublishedAt: new Date() })).toBe('unpublished');
    expect(authorPublicationState({ profileStatus: 'PUBLISHED', publishedSnapshot: snap, archivedAt: new Date() })).toBe('archived');
  });
});

/* ════════════════ Task 03 — draft / published ════════════════ */

describe('FIX-01 Task 03 — the snapshot', () => {
  const draft = {
    name: 'Desk', role: 'Title', entityType: 'ORGANIZATION' as const, monogram: 'DK',
    avatar: null, avatarAlt: null, coverImage: null, coverImageAlt: null,
    profileIntro: 'intro', bio: 'bio', profileBody: null, credentials: null,
    editorialBeat: null, sameAs: [], presentation: null,
  };

  /**
   * The migration's `jsonb_build_object` backfill and this function must write
   * the same keys, or an author published before FIX-01 and one published
   * after it would be read differently.
   */
  it('agrees with the migration backfill, key for key', () => {
    const sql = read('prisma/migrations/20261205180000_fix01_author_draft_publishing/migration.sql');
    const built = [...sql.matchAll(/^\s*'(\w+)',/gm)].map((m) => m[1]);
    expect(new Set(built)).toEqual(new Set(AUTHOR_SNAPSHOT_KEYS));
    expect(new Set(Object.keys(authorSnapshotFromDraft(draft)))).toEqual(new Set(AUTHOR_SNAPSHOT_KEYS));
  });

  it('never carries the slug, because the slug is an address', () => {
    expect(AUTHOR_SNAPSHOT_KEYS).not.toContain('slug' as never);
    expect(authorSnapshotFromDraft(draft)).not.toHaveProperty('slug');
  });

  it('treats an unreadable snapshot as ABSENT, never as half a version', () => {
    for (const junk of [null, undefined, 42, 'nope', [], {}, { role: 'x' }]) {
      expect(readAuthorSnapshot(junk), String(junk)).toBeNull();
    }
    expect(readAuthorSnapshot(authorSnapshotFromDraft(draft))).not.toBeNull();
  });

  it('tolerates a snapshot written by an older release', () => {
    const partial = { name: 'Desk', role: 'Title', entityType: 'PERSON' };
    const out = readAuthorSnapshot(partial);
    expect(out).not.toBeNull();
    expect(out!.sameAs).toEqual([]);
    expect(out!.presentation.showExpertise).toBe(true);
  });

  it('reports a diverged draft, and only over snapshot fields', () => {
    const snap = authorSnapshotFromDraft(draft);
    expect(authorDraftDiffers(draft, snap)).toBe(false);
    expect(authorDraftDiffers({ ...draft, bio: 'changed' }, snap)).toBe(true);
    expect(authorDraftDiffers(draft, null), 'never published').toBe(true);
  });
});

describe('FIX-01 Task 03 — the lifecycle is five named operations', () => {
  it('a plain save can no longer publish', () => {
    const src = code('lib/cms/taxonomyService.ts');
    const update = src.slice(src.indexOf('export async function updateAuthor'), src.indexOf('export async function searchAuthorArticles'));
    expect(update, 'updateAuthor must not set the publication status')
      .not.toMatch(/data\.profileStatus\s*=/);
    expect(update).not.toMatch(/publishedSnapshot/);
  });

  it('publishing copies the draft and clears hidden and archived', () => {
    const src = code('lib/cms/taxonomyService.ts');
    const fn = src.slice(src.indexOf('export async function publishAuthorProfile'), src.indexOf('export async function setAuthorProfileHidden'));
    expect(fn).toContain('authorSnapshotFromDraft');
    expect(fn).toContain('profileHidden: false');
    expect(fn).toContain('archivedAt: null');
  });

  it('hiding keeps the published version, unpublishing discards it', () => {
    const src = code('lib/cms/taxonomyService.ts');
    const hide = src.slice(src.indexOf('export async function setAuthorProfileHidden'), src.indexOf('export async function unpublishAuthorProfile'));
    expect(hide, 'hide must not touch the snapshot').not.toContain('publishedSnapshot:');
    const unpublish = src.slice(src.indexOf('export async function unpublishAuthorProfile'), src.indexOf('export async function setAuthorArchived'));
    expect(unpublish).toContain('publishedSnapshot: Prisma.DbNull');
  });

  /** §2/§3 — neither may remove the author from existing articles. */
  it('no lifecycle operation writes an article', () => {
    const src = code('lib/cms/taxonomyService.ts');
    const block = src.slice(src.indexOf('export async function publishAuthorProfile'), src.indexOf('export async function deleteAuthor'));
    expect(block).not.toMatch(/\.article\.(update|updateMany|delete|deleteMany)/);
  });
});

/* ════════════════ Task 04 — assignment ════════════════ */

describe('FIX-01 Task 04 — article assignment', () => {
  /**
   * THE DEFECT: the only article control was the Featured picker, which
   * searches published articles ALREADY ASSIGNED to this author — an empty set
   * for a new author, returned with no explanation and no way to assign
   * anything.
   */
  it('the assignment picker is wider than the featured picker', () => {
    const src = code('lib/cms/taxonomyService.ts');
    const assignable = src.slice(src.indexOf('export async function searchAssignableArticles'), src.indexOf('export async function listAuthorAssignedArticles'));
    expect(assignable, 'must not restrict to this author').not.toContain('authorId,\n');
    expect(assignable, 'must report who owns it now').toContain('currentAuthorName');

    const featured = src.slice(src.indexOf('export async function searchAuthorArticles'));
    expect(featured.slice(0, 900), 'featured stays restricted').toContain('authorId,');
    expect(featured.slice(0, 900)).toContain('publicArticleWhere()');
  });

  it('never silently overwrites an author', () => {
    const src = code('lib/cms/taxonomyService.ts');
    const fn = src.slice(src.indexOf('export async function assignArticlesToAuthor'), src.indexOf('export async function getAssignmentFilters'));
    expect(fn, 'the author the operator was shown must be re-checked').toContain('expectedAuthorId');
    expect(fn).toContain('out.skipped.push');
    // §4 — eligibility revalidation after reassignment.
    expect(fn).toContain('authorFeaturedArticle.deleteMany');
  });

  it('reuses the existing relationship and version bump', () => {
    const src = code('lib/cms/taxonomyService.ts');
    expect(src).toContain('data: { authorId, version: { increment: 1 } }');
  });

  it('the empty featured state explains itself and offers a way out', () => {
    const ws = read('views/admin/AuthorWorkspace.tsx');
    expect(ws).toContain('Nothing is eligible to feature yet.');
    expect(ws).toContain('Go to Search &amp; assign articles');
  });

  it('assignment is not a side effect of saving the profile', () => {
    const page = code('views/admin/AdminEditorialOrgPage.tsx');
    const save = page.slice(page.indexOf('const saveAuthInner'), page.indexOf('const saveAuth ='));
    expect(save, 'the profile save must not reassign articles').not.toContain('assignArticlesToAuthor');
  });
});

/* ════════════════ Task 02 — the table ════════════════ */

describe('FIX-01 Task 02 — the author management table', () => {
  const src = () => read('views/admin/AdminEditorialOrgPage.tsx');

  it('shows every column §2 lists', () => {
    const s = src();
    for (const needle of ['effectiveMonogram', 'a.slug', 'a.role', 'entityType', 'publicationState', 'publishedArticleCount', 'articleCount']) {
      expect(s, `missing ${needle}`).toContain(needle);
    }
    expect(s).toContain('Search author bylines');
    expect(s).toContain('Filter by publication state');
  });

  it('offers only the actions valid for the current state', () => {
    const s = src();
    expect(s).toMatch(/a\.publicationState === 'live' && \(/);       // Hide
    expect(s).toMatch(/a\.publicationState === 'hidden' && \(/);     // Show
    expect(s).toMatch(/a\.hasPublishedVersion && a\.publicationState !== 'archived'/); // Unpublish
    expect(s).toMatch(/a\.publicationState === 'archived' \? \(/);   // Restore vs Archive
  });

  it('confirms the consequential ones', () => {
    const s = src();
    for (const label of ['Hide', 'Unpublish', 'Archive']) {
      expect(s, `${label} must confirm`).toMatch(new RegExp(`runLifecycle\\('${label}'[^)]*\``));
    }
    // Show and Restore restore a previous state, so they pass `null` instead.
    expect(s).toMatch(/runLifecycle\('Show', null/);
    expect(s).toMatch(/runLifecycle\('Restore', null/);
  });

  it('names the reassignment requirement on the delete action', () => {
    expect(src()).toContain('Delete (reassign ${a.articleCount})…');
  });
});

/* ════════════════ the workspace shell ════════════════ */

describe('FIX-01 — the workspace opens as a dialog', () => {
  it('uses the shared AdminModal rather than a full-bleed page', () => {
    const src = read('views/admin/AuthorWorkspace.tsx');
    expect(src).toContain('<AdminModal');
    expect(src).toContain('maxWidth="workspace"');
    expect(code('views/admin/AuthorWorkspace.tsx'), 'the old full-screen shell is gone')
      .not.toContain('fixed inset-0 z-50 flex flex-col bg-stone-100');
  });

  it('exposes the five lifecycle affordances §3 names', () => {
    const src = read('views/admin/AuthorWorkspace.tsx');
    expect(src).toContain('Save Draft');
    expect(src).toContain("'Publish Changes' : 'Publish Profile'");
    expect(src).toContain('Preview draft ↗');
    expect(src).toContain('View public profile ↗');
    // The Close button and its handler, asserted separately: the className
    // between them is longer than any sensible proximity window.
    expect(src).toContain('onClick={close}');
    expect(src).toMatch(/>\s*Close\s*</);
  });

  it('reports state instead of letting a form field change it', () => {
    const src = code('views/admin/AuthorWorkspace.tsx');
    const panel = src.slice(src.indexOf('const PublishingPanel'));
    expect(panel, 'no status dropdown').not.toMatch(/Object\.values\(WorkflowStatus\)/);
    expect(read('views/admin/AuthorWorkspace.tsx')).toContain('Publication state');
  });
});

/* ════════════════ cache ════════════════ */

describe('FIX-01 — revalidation paths are route keys, not hrefs', () => {
  /**
   * THE DEFECT: `revalidatePath` silently ignores a path that matches no route,
   * and every href this application builds carries a trailing slash while the
   * route manifest does not.
   */
  it('strips the trailing slash, and keeps the root', async () => {
    const { revalidationPath } = await import('@/lib/cms/authorCachePaths');
    expect(revalidationPath('/authors/')).toBe('/authors');
    expect(revalidationPath('/authors/competition-desk/')).toBe('/authors/competition-desk');
    expect(revalidationPath('/sitemap.xml')).toBe('/sitemap.xml');
    expect(revalidationPath('/')).toBe('/');
  });

  /**
   * The directory is rendered per request after the ISR version was measured
   * not to refresh reliably on its own publish.
   */
  it('[structural] the directory is dynamic, so a publish shows immediately', () => {
    const src = read('app/(public)/authors/page.tsx');
    expect(src).toContain("export const dynamic = 'force-dynamic'");
    expect(code('app/(public)/authors/page.tsx')).not.toMatch(/export const revalidate/);
  });
});

/* ════════════════ error reporting ════════════════ */

describe('FIX-01 — a refused input reads as one', () => {
  it('a zod failure is a validation message, not "unexpected"', async () => {
    const { toActionError } = await import('@/lib/cms/guard');
    const zodish = { issues: [{ path: ['role'], message: 'Too small: expected string to have >=1 characters' }] };
    const r = toActionError(zodish);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('validation');
    expect(r.error, 'the field is named in the operator’s vocabulary').toContain('Editorial title');
    expect(r.error).not.toContain('Unexpected');
  });

  it('a genuinely unknown error still reports as unexpected', async () => {
    const { toActionError } = await import('@/lib/cms/guard');
    expect(toActionError(new Error('boom')).error).toBe('Unexpected server error.');
  });
});

/* ════════════════ DB-backed ════════════════ */

const prisma = new PrismaClient();
const RID = `fix01-${Date.now()}`;
let hasDb = true;
let actor: Actor = { id: '', roles: ['super_admin'] };
const authors: string[] = [];
const articles: string[] = [];
let categoryId = '';

beforeAll(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch { hasDb = false; return; }
  const user = await prisma.user.create({ data: { email: `${RID}@example.com`, name: 'FIX-01 fixture', status: 'ACTIVE' }, select: { id: true } });
  actor = { id: user.id, roles: ['super_admin'] };
  categoryId = (await prisma.category.findFirst({ select: { id: true } }))?.id ?? '';
});

afterAll(async () => {
  if (hasDb) {
    await prisma.authorFeaturedArticle.deleteMany({ where: { authorId: { in: authors } } });
    await prisma.articleBlock.deleteMany({ where: { articleId: { in: articles } } });
    await prisma.article.deleteMany({ where: { id: { in: articles } } });
    await prisma.entitySeo.deleteMany({ where: { entityType: 'AUTHOR', entityId: { in: authors } } });
    await prisma.author.deleteMany({ where: { id: { in: authors } } });
    if (actor.id) {
      await prisma.auditLog.deleteMany({ where: { actorId: actor.id } });
      await prisma.user.deleteMany({ where: { id: actor.id } });
    }
  }
  await prisma.$disconnect();
});

describe('FIX-01 (db) — a draft never reaches the public', () => {
  it('a save leaves the published version alone; publish moves it', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const content = await import('@/lib/cms/authorContent');

    const a = await tax.createAuthor(actor, { name: `${RID} Desk`, role: 'Desk', profileIntro: 'FIRST' });
    authors.push(a.id);
    const slug = (await tax.getAuthor(a.id))!.slug;

    // New authors start as drafts — §3.
    expect((await tax.getAuthor(a.id))!.publicationState).toBe('draft');
    expect(await content.getPublicAuthorBySlug(slug), 'a draft has no public page').toBeNull();

    await tax.publishAuthorProfile(actor, a.id);
    expect((await content.getPublicAuthorBySlug(slug))!.profileIntro).toBe('FIRST');

    // A draft save must not change what the public reads.
    await tax.updateAuthor(actor, a.id, { name: `${RID} Desk`, role: 'Desk', profileIntro: 'SECOND' });
    expect((await content.getPublicAuthorBySlug(slug))!.profileIntro, 'the draft leaked').toBe('FIRST');
    expect((await tax.getAuthor(a.id))!.hasUnpublishedChanges).toBe(true);

    await tax.publishAuthorProfile(actor, a.id);
    expect((await content.getPublicAuthorBySlug(slug))!.profileIntro).toBe('SECOND');
    expect((await tax.getAuthor(a.id))!.hasUnpublishedChanges).toBe(false);
  });

  it('hiding withdraws the page and keeps the version; showing restores it', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const content = await import('@/lib/cms/authorContent');

    const a = await tax.createAuthor(actor, { name: `${RID} Hide`, role: 'Desk', profileIntro: 'LIVE TEXT' });
    authors.push(a.id);
    const slug = (await tax.getAuthor(a.id))!.slug;
    await tax.publishAuthorProfile(actor, a.id);

    await tax.setAuthorProfileHidden(actor, a.id, true);
    expect(await content.getPublicAuthorBySlug(slug)).toBeNull();
    expect((await tax.getAuthor(a.id))!.publicationState).toBe('hidden');
    expect((await tax.getAuthor(a.id))!.hasPublishedVersion, 'the version is kept').toBe(true);

    await tax.setAuthorProfileHidden(actor, a.id, false);
    expect((await content.getPublicAuthorBySlug(slug))!.profileIntro).toBe('LIVE TEXT');
  });

  it('unpublishing discards the version and keeps the draft', async () => {
    if (!hasDb) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const content = await import('@/lib/cms/authorContent');

    const a = await tax.createAuthor(actor, { name: `${RID} Unpub`, role: 'Desk', profileIntro: 'TEXT' });
    authors.push(a.id);
    const slug = (await tax.getAuthor(a.id))!.slug;
    await tax.publishAuthorProfile(actor, a.id);
    await tax.unpublishAuthorProfile(actor, a.id);

    expect(await content.getPublicAuthorBySlug(slug)).toBeNull();
    const row = (await tax.getAuthor(a.id))!;
    expect(row.publicationState).toBe('unpublished');
    expect(row.hasPublishedVersion).toBe(false);
    expect(row.profileIntro, 'the draft survives').toBe('TEXT');
  });

  /** §2/§3 — the byline identity must survive every one of these. */
  it('no lifecycle change removes the author from an article', async () => {
    if (!hasDb || !categoryId) return;
    const tax = await import('@/lib/cms/taxonomyService');

    const a = await tax.createAuthor(actor, { name: `${RID} Byline`, role: 'Desk' });
    authors.push(a.id);
    const art = await prisma.article.create({
      data: {
        slug: `${RID}-byline`, title: 'Bylined', excerpt: 'An excerpt.',
        articleType: 'General Information', workflowStatus: 'PUBLISHED',
        publishedAt: new Date(), authorId: a.id, categoryId,
      },
      select: { id: true },
    });
    articles.push(art.id);

    for (const op of [
      () => tax.publishAuthorProfile(actor, a.id),
      () => tax.setAuthorProfileHidden(actor, a.id, true),
      () => tax.setAuthorProfileHidden(actor, a.id, false),
      () => tax.unpublishAuthorProfile(actor, a.id),
      () => tax.setAuthorArchived(actor, a.id, true),
      () => tax.setAuthorArchived(actor, a.id, false),
    ]) {
      await op();
      const row = await prisma.article.findUniqueOrThrow({ where: { id: art.id }, select: { authorId: true } });
      expect(row.authorId, 'the article lost its author').toBe(a.id);
    }
  });
});

describe('FIX-01 (db) — assignment', () => {
  it('moves an article explicitly, and refuses a stale expectation', async () => {
    if (!hasDb || !categoryId) return;
    const tax = await import('@/lib/cms/taxonomyService');

    const from = await tax.createAuthor(actor, { name: `${RID} From`, role: 'Desk' });
    const to = await tax.createAuthor(actor, { name: `${RID} To`, role: 'Desk' });
    authors.push(from.id, to.id);

    const art = await prisma.article.create({
      data: {
        slug: `${RID}-move`, title: 'Movable', excerpt: 'An excerpt.',
        articleType: 'General Information', workflowStatus: 'PUBLISHED',
        publishedAt: new Date(), authorId: from.id, categoryId,
      },
      select: { id: true, version: true },
    });
    articles.push(art.id);

    // A stale expectation is skipped, not overwritten.
    const stale = await tax.assignArticlesToAuthor(actor, to.id, [{ articleId: art.id, expectedAuthorId: 'someone-else' }]);
    expect(stale.assigned).toHaveLength(0);
    expect(stale.skipped[0].reason).toMatch(/reassigned/i);
    expect((await prisma.article.findUniqueOrThrow({ where: { id: art.id }, select: { authorId: true } })).authorId).toBe(from.id);

    // The honest one moves it, and bumps the version.
    const ok = await tax.assignArticlesToAuthor(actor, to.id, [{ articleId: art.id, expectedAuthorId: from.id }]);
    expect(ok.assigned).toHaveLength(1);
    const after = await prisma.article.findUniqueOrThrow({ where: { id: art.id }, select: { authorId: true, version: true } });
    expect(after.authorId).toBe(to.id);
    expect(after.version).toBeGreaterThan(art.version);
  });

  it('clears a featured pin when the article changes hands', async () => {
    if (!hasDb || !categoryId) return;
    const tax = await import('@/lib/cms/taxonomyService');

    const from = await tax.createAuthor(actor, { name: `${RID} PinFrom`, role: 'Desk' });
    const to = await tax.createAuthor(actor, { name: `${RID} PinTo`, role: 'Desk' });
    authors.push(from.id, to.id);
    const art = await prisma.article.create({
      data: {
        slug: `${RID}-pin`, title: 'Pinned', excerpt: 'An excerpt.',
        articleType: 'General Information', workflowStatus: 'PUBLISHED',
        publishedAt: new Date(), authorId: from.id, categoryId,
      },
      select: { id: true },
    });
    articles.push(art.id);

    await tax.updateAuthor(actor, from.id, { name: `${RID} PinFrom`, role: 'Desk', featuredArticleIds: [art.id] });
    expect((await tax.getAuthor(from.id))!.featuredArticleIds).toEqual([art.id]);

    const out = await tax.assignArticlesToAuthor(actor, to.id, [{ articleId: art.id }]);
    expect(out.unpinned).toBe(1);
    expect((await tax.getAuthor(from.id))!.featuredArticleIds, 'a stale pin survived').toEqual([]);
  });

  it('the assignable search finds articles belonging to someone else', async () => {
    if (!hasDb || !categoryId) return;
    const tax = await import('@/lib/cms/taxonomyService');
    const owner = await tax.createAuthor(actor, { name: `${RID} Owner`, role: 'Desk' });
    const seeker = await tax.createAuthor(actor, { name: `${RID} Seeker`, role: 'Desk' });
    authors.push(owner.id, seeker.id);
    const art = await prisma.article.create({
      data: {
        slug: `${RID}-findable`, title: `${RID} Findable Headline`, excerpt: 'An excerpt.',
        articleType: 'General Information', workflowStatus: 'PUBLISHED',
        publishedAt: new Date(), authorId: owner.id, categoryId,
      },
      select: { id: true },
    });
    articles.push(art.id);

    const found = await tax.searchAssignableArticles(actor, { query: `${RID} Findable` });
    expect(found.map((f) => f.id)).toContain(art.id);
    expect(found.find((f) => f.id === art.id)!.currentAuthorId).toBe(owner.id);

    // The FEATURED picker, by contrast, sees nothing for the seeker.
    expect(await tax.searchAuthorArticles(actor, seeker.id, `${RID} Findable`)).toHaveLength(0);
  });
});
