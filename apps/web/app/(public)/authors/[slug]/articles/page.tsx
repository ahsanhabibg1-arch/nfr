import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { buildMetadata, breadcrumbJsonLd, JsonLd } from '@/lib/seo';
import { getEntitySeo, mergeSeoMeta } from '@/lib/cms/entitySeoService';
import {
  getAuthorArchive, getAuthorArchiveFilters, getPublicAuthorBySlug,
} from '@/lib/cms/authorContent';
import { AUTHORS_DIRECTORY_PATH, authorProfilePath } from '@/lib/cms/authorProfile';
import { EditorialArticleGrid } from '@/components/editorial/EditorialArticleGrid';
import { Breadcrumbs } from '@/components/editorial/Breadcrumbs';

/**
 * RELEASE-PREP item 1 — the author's FILTERED AND PAGINATED archive, moved off
 * the profile page so the profile can return a real 404.
 *
 * WHY THIS ROUTE EXISTS AT ALL. `/authors/<slug>/` used to read `searchParams`
 * for its filters and pagination, which makes a route DYNAMIC (`ƒ`). A dynamic
 * route under this application's `(public)/loading.tsx` streams its response,
 * and this version of Next is explicit about the consequence:
 *
 *   "Before streaming starts, Next.js returns a 404 status code. After
 *    streaming starts, the status code remains 200."
 *   — node_modules/next/dist/docs/.../03-file-conventions/not-found.md
 *
 * So an unknown author slug rendered the not-found UI under HTTP 200 — a soft
 * 404. The neighbouring `/competitors/<slug>/` returns a real 404 under the
 * SAME loading boundary, and the only difference between them was that the
 * competitor route does not read `searchParams`: it is prerendered, and an
 * on-demand render of an unknown param completes before responding rather than
 * streaming.
 *
 * Moving the query-string surface here restores that property to the profile.
 * The profile keeps its first page of articles inline; this page is where
 * filtering and paging happen, and it is the only author URL that is dynamic.
 *
 * ITS OWN 404 IS STILL SOFT, and that is acceptable where the profile's was
 * not: nothing links here except a real profile, the page is `noindex, follow`
 * by construction, and it is not a guessable, indexable address the way
 * `/authors/<name>/` is.
 */

export const revalidate = 300;

type Params = { params: Promise<{ slug: string }> };
type SP = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || '';

/** The path of the view actually being served, including its filters. */
function viewPath(slug: string, sp: Record<string, string | string[] | undefined>): string {
  const page = Number(str(sp.page)) || 1;
  const category = str(sp.category);
  const type = str(sp.type);
  const q = new URLSearchParams();
  if (category) q.set('category', category);
  if (type) q.set('type', type);
  if (page > 1) q.set('page', String(page));
  const s = q.toString();
  return `${authorProfilePath(slug)}articles/${s ? `?${s}` : ''}`;
}

export async function generateMetadata({ params, searchParams }: Params & SP): Promise<Metadata> {
  const { slug } = await params;
  const sp = await searchParams;
  const author = await getPublicAuthorBySlug(slug);
  if (!author) {
    return buildMetadata({
      title: 'Author archive not found',
      description: 'This editorial author archive is not available.',
      path: `${authorProfilePath(slug)}articles/`,
      robots: { index: false, follow: true },
    });
  }

  const seo = await getEntitySeo('AUTHOR', author.id);
  /*
    §7 — SELF-CANONICAL, INCLUDING THE QUERY STRING. "Do not canonicalize every
    distinct paginated archive page to page one." `path` is the view's own path,
    so page two canonicalises to page two.

    Every view here is `noindex, follow`: it is a filtered or paged slice of
    content whose canonical home is the profile, and its article links are real
    and must stay crawlable.
  */
  return buildMetadata(
    mergeSeoMeta(seo, {
      title: `${author.name} — all articles`,
      description: `Every published article by ${author.name} on NFRGuide.`,
      path: viewPath(slug, sp),
      type: 'website',
      /*
        SEO-INT-02 — this listing is NEVER indexed, and that is a PAGE-TYPE
        DEFAULT rather than an editorial thin-content restriction, so it is
        expressed as `typeDefaultIndex: false` with promotion unavailable. An
        owner INDEX preference may lift a thin-content rule; it must not turn a
        paginated duplicate of the profile into an indexable URL.
      */
      typeDefaultIndex: false,
      overridable: false,
      derivedNoindex: false,
      derivedNoindexKeepsFollow: true,
    }),
  );
}

export default async function AuthorArchivePage({ params, searchParams }: Params & SP) {
  const { slug } = await params;
  const sp = await searchParams;
  const author = await getPublicAuthorBySlug(slug);
  if (!author) notFound();

  const page = Number(str(sp.page)) || 1;
  const category = str(sp.category) || null;
  const type = str(sp.type) || null;

  const [archive, filters] = await Promise.all([
    getAuthorArchive(author.id, { page, category, type }),
    getAuthorArchiveFilters(author.id),
  ]);

  const profile = authorProfilePath(author.slug);
  const href = (over: Record<string, string | number | null>) => {
    const q = new URLSearchParams();
    const next = { category, type, page: archive.page, ...over };
    if (next.category) q.set('category', String(next.category));
    if (next.type) q.set('type', String(next.type));
    if (next.page && Number(next.page) > 1) q.set('page', String(next.page));
    const s = q.toString();
    return `${profile}articles/${s ? `?${s}` : ''}`;
  };

  const trail = [
    { name: 'Home', path: '/' },
    { name: 'Editorial Desks', path: AUTHORS_DIRECTORY_PATH },
    { name: author.name, path: profile },
    { name: 'All articles', path: `${profile}articles/` },
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10">
      <JsonLd data={[breadcrumbJsonLd(trail)]} />

      <Breadcrumbs
        items={[
          { label: 'Editorial Desks', path: AUTHORS_DIRECTORY_PATH },
          { label: author.name, path: profile },
          { label: 'All articles' },
        ]}
      />

      <header className="mt-6">
        <h1 className="text-2xl sm:text-3xl font-serif font-bold text-content leading-tight">
          All articles by {author.name}
        </h1>
        <p className="mt-2 text-xs font-mono uppercase tracking-wider text-content-muted">
          {archive.total} {archive.total === 1 ? 'article' : 'articles'}
          {archive.pageCount > 1 && ` · page ${archive.page} of ${archive.pageCount}`}
        </p>
        <p className="mt-2 text-xs">
          <Link href={profile} className="text-[#8B5E3C] font-semibold hover:underline">
            ← Back to {author.name}
          </Link>
        </p>
      </header>

      {(filters.categories.length > 1 || filters.types.length > 1) && (
        <form
          method="get"
          action={`${profile}articles/`}
          className="mt-6 flex flex-wrap items-end gap-3 rounded-sm border border-line bg-surface-sunken p-3"
        >
          {filters.categories.length > 1 && (
            <div>
              <label htmlFor="author-archive-category" className="block text-[10px] font-mono uppercase tracking-wider text-content-muted">
                Section
              </label>
              <select
                id="author-archive-category"
                name="category"
                defaultValue={category ?? ''}
                className="mt-1 rounded border border-line bg-field p-1.5 text-xs text-content"
              >
                <option value="">All sections</option>
                {filters.categories.map((c) => (
                  <option key={c.slug} value={c.slug}>{c.name} ({c.count})</option>
                ))}
              </select>
            </div>
          )}
          {filters.types.length > 1 && (
            <div>
              <label htmlFor="author-archive-type" className="block text-[10px] font-mono uppercase tracking-wider text-content-muted">
                Article type
              </label>
              <select
                id="author-archive-type"
                name="type"
                defaultValue={type ?? ''}
                className="mt-1 rounded border border-line bg-field p-1.5 text-xs text-content"
              >
                <option value="">All types</option>
                {filters.types.map((t) => (
                  <option key={t.value} value={t.value}>{t.value} ({t.count})</option>
                ))}
              </select>
            </div>
          )}
          <button
            type="submit"
            className="rounded-xs bg-[#0F1115] px-3 py-1.5 text-xs font-semibold text-[#D4A757]"
            data-nfr-fixed-surface
          >
            Apply
          </button>
          {(category || type) && (
            <Link href={`${profile}articles/`} className="text-xs text-[#8B5E3C] hover:underline">
              Clear filters
            </Link>
          )}
        </form>
      )}

      {archive.articles.length === 0 ? (
        <p className="mt-6 rounded-sm border border-line bg-surface-sunken p-6 text-sm text-content-muted">
          {category || type
            ? 'No published articles match these filters.'
            : 'This desk has no published articles yet.'}
        </p>
      ) : (
        <>
          <EditorialArticleGrid articles={archive.articles} columns={3} className="mt-6" />

          {archive.pageCount > 1 && (
            <nav
              aria-label="Author archive pagination"
              className="mt-8 flex items-center justify-between gap-3 border-t border-line pt-4 text-xs"
            >
              {archive.page > 1 ? (
                <Link href={href({ page: archive.page - 1 })} rel="prev" aria-label={`Page ${archive.page - 1} of ${author.name}'s articles`} className="text-[#8B5E3C] font-semibold hover:underline">
                  ← Newer
                </Link>
              ) : (
                <span className="text-content-muted">← Newer</span>
              )}
              <span className="font-mono text-content-muted">
                {archive.page} / {archive.pageCount}
              </span>
              {archive.page < archive.pageCount ? (
                <Link href={href({ page: archive.page + 1 })} rel="next" aria-label={`Page ${archive.page + 1} of ${author.name}'s articles`} className="text-[#8B5E3C] font-semibold hover:underline">
                  Older →
                </Link>
              ) : (
                <span className="text-content-muted">Older →</span>
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
