import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import {
  buildMetadata, breadcrumbJsonLd, authorProfileJsonLd, JsonLd,
} from '@/lib/seo';
import { getEntitySeo, mergeSeoMeta } from '@/lib/cms/entitySeoService';
import {
  getAuthorArchive, getAuthorArchiveFilters, getAuthorCoverage,
  getAuthorFeaturedArticles, getPublicAuthorBySlug, getPublicAuthorSlugs,
  listRelatedPublicAuthors, type AuthorIdentity,
} from '@/lib/cms/authorContent';
import {
  AUTHORS_DIRECTORY_PATH, authorProfilePath, authorVocabulary,
} from '@/lib/cms/authorProfile';
import { AuthorProfileHeader } from '@/components/editorial/AuthorProfileHeader';
import { AuthorIdentityCard } from '@/components/editorial/AuthorIdentityCard';
import { EditorialArticleGrid } from '@/components/editorial/EditorialArticleGrid';
import { Breadcrumbs } from '@/components/editorial/Breadcrumbs';
import type { Author } from '@/types';

/**
 * AUTH-01D — the public author profile page.
 *
 * ONE ROUTE, SERVER-RENDERED. No `'use client'` anywhere in this subtree: the
 * filters are a GET form, the pagination is two anchors, and the archive is
 * rendered on the server. §6 asks for "server-rendered primary content" and "no
 * unnecessary client-side JavaScript", and an author archive is the kind of
 * page where a client-side filter would cost hydration for something a query
 * string already does.
 *
 * RELEASE-PREP item 1 — THIS PAGE NO LONGER READS `searchParams`, and that is
 * what makes an unknown author slug a real 404 instead of a soft one.
 *
 * Reading `searchParams` marks a route DYNAMIC, and a dynamic route under this
 * group's `loading.tsx` streams — after which, per this version's own docs,
 * "the status code remains 200" however the render ends. `/competitors/<slug>/`
 * returns a real 404 under the same boundary purely because it is prerendered.
 * Filtering and pagination therefore moved to `./articles/`, which is the only
 * dynamic author route, and this one went back to being prerenderable: it has
 * `generateStaticParams`, keeps `dynamicParams` on so a newly published author
 * works without a rebuild, and renders an unknown slug to completion — which is
 * a 404 with a 404 status.
 *
 * It still shows the first page of the archive inline, so the common case is
 * unchanged for a reader; only "page 2" and "filter by section" are a click
 * away now.
 *
 * INDEXING STRATEGY FOR FILTERED AND PAGINATED VIEWS (§7), stated once:
 *
 *   - this page (profile + first page) → indexable, self-canonical;
 *   - every view under `./articles/`   → noindex, FOLLOW, and STILL
 *                                        SELF-CANONICAL, query string included.
 *
 * The self-canonical on page 2 is the part that differs from this application's
 * older directories, and it is deliberate: §7 forbids canonicalising "every
 * distinct paginated archive page to page one". `noindex, follow` keeps the
 * duplicate out of the index while leaving every article link crawlable, so
 * nothing in the archive becomes unreachable at page 2.
 *
 * A THIN PROFILE IS NOINDEXED BY CONTENT, NOT BY HAND. `AuthorIdentity.
 * substantive` is false for a profile with no prose, no attributes and no
 * published article; `mergeSeoMeta` then combines that with the editor's own
 * `noindex` most-restrictively, so an owner can suppress a rich profile but
 * cannot force a thin one into the index (§8, and the existing Safeguard 2).
 */

export const revalidate = 300;

type Params = { params: Promise<{ slug: string }> };

/**
 * Pre-render the published profiles, and keep the route dynamic for the rest.
 *
 * `dynamicParams` stays on so publishing a profile does not require a rebuild
 * to become reachable — the same choice `app/(public)/[section]` made.
 */
export const dynamicParams = true;
export async function generateStaticParams() {
  const slugs = await getPublicAuthorSlugs();
  return slugs.map((slug) => ({ slug }));
}

/** The identity shape the shared components and JSON-LD builders consume. */
function toAuthor(a: AuthorIdentity): Author {
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    role: a.role,
    avatar: a.avatar ?? undefined,
    avatarAlt: a.avatarAlt ?? undefined,
    coverImage: a.coverImage ?? undefined,
    coverImageAlt: a.coverImageAlt ?? undefined,
    bio: a.bio ?? undefined,
    credentials: a.credentials ?? undefined,
    editorialBeat: a.editorialBeat ?? undefined,
    entityType: a.entityType,
    monogram: a.monogram,
    profileIntro: a.profileIntro ?? undefined,
    profilePath: a.profilePath ?? undefined,
    sameAs: a.sameAs,
    presentation: a.presentation,
  };
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const author = await getPublicAuthorBySlug(slug);
  /*
    THE 404 IS DECIDED HERE, NOT IN THE PAGE BODY — and this Next version is
    specific about why.

    `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/loading.md`:
    "The response body starts streaming when a Suspense fallback renders (for
    example, a `loading.tsx`) … Calling `notFound()` … before this point
    preserves its `404` status." `app/(public)/loading.tsx` exists, so every
    page in this group streams, and a `notFound()` raised from the page body
    arrives AFTER the headers have been sent: Next renders the not-found UI but
    the status stays 200. That is a soft 404 — a page that says "not found"
    under a header that says OK — and it was measured on this route before this
    comment existed (`/authors/x/` → 200, while the prerendered
    `/competitors/x/` → 404).

    `generateMetadata` runs BEFORE the page renders and therefore before the
    stream opens, so raising it here is what makes the status real. The page
    body keeps its own `notFound()` as a second guard; by then it is
    unreachable for this case, and it costs nothing.
  */
  if (!author) notFound();

  const path = authorProfilePath(slug);
  const seo = await getEntitySeo('AUTHOR', author.id);
  const v = authorVocabulary(author.entityType);

  const derivedDescription =
    author.profileIntro?.trim()
    || author.bio?.trim()
    || `${author.name} — ${author.role}. ${v.identityDescriptor}, covering ${author.publishedArticleCount} published ${author.publishedArticleCount === 1 ? 'article' : 'articles'} on NFRGuide.`;

  const merged = mergeSeoMeta(seo, {
    title: `${author.name}${author.role ? ` — ${author.role}` : ''}`,
    description: derivedDescription.slice(0, 300),
    path,
    image: author.coverImage ?? author.avatar ?? undefined,
    type: 'website',
    // A thin profile is out of the index, with its links still followed.
    derivedNoindex: !author.substantive,
    derivedNoindexKeepsFollow: true,
  });

  /*
    SELF-REFERENCING CANONICAL. `mergeSeoMeta` passes through an EDITOR
    canonical override when one is set and otherwise leaves `canonical`
    undefined, so `buildMetadata` derives it from `path`.
  */
  return buildMetadata({
    ...merged,
    // Group 06's Open Graph overrides. Absent values fall back to the search
    // title and description inside `buildMetadata`, so a profile with no OG
    // text is unchanged rather than blank.
    ogTitle: seo?.ogTitle?.trim() || undefined,
    ogDescription: seo?.ogDescription?.trim() || undefined,
  });
}

export default async function AuthorProfilePage({ params }: Params) {
  const { slug } = await params;
  const author = await getPublicAuthorBySlug(slug);

  /*
    404 FOR AN UNKNOWN **OR** NON-PUBLIC PROFILE, identically.

    §6 asks for "correct not-found behavior for invalid or non-public
    profiles", and the two must be indistinguishable: a different response for
    a withdrawn profile would confirm that an unpublished editorial record
    exists at that slug.
  */
  if (!author) notFound();

  const [archive, coverage, featured, related] = await Promise.all([
    // The FIRST page, unfiltered. Everything else lives at ./articles/.
    getAuthorArchive(author.id, { page: 1 }),
    getAuthorCoverage(author.id),
    author.presentation.showFeaturedArticles ? getAuthorFeaturedArticles(author.id) : Promise.resolve([]),
    listRelatedPublicAuthors(author.id, 3),
  ]);

  const a = toAuthor(author);
  const v = authorVocabulary(author.entityType);
  const profileBody = author.profileBody?.trim();
  const bio = author.bio?.trim();
  const showExpertise = author.presentation.showExpertise && !!author.credentials?.trim();
  const showBeat = author.presentation.showEditorialBeat && !!author.editorialBeat?.trim();
  const hasCoverage = coverage.categories.length + coverage.subcategories.length + coverage.disciplines.length > 0;
  const showCommitment = author.presentation.showEditorialCommitment;

  const trail = [
    { name: 'Home', path: '/' },
    { name: 'Editorial Desks', path: AUTHORS_DIRECTORY_PATH },
    { name: author.name, path: authorProfilePath(author.slug) },
  ];

  const sectionHeading = 'text-sm font-mono uppercase tracking-[0.12em] text-content-muted';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10">
      <JsonLd
        data={[
          breadcrumbJsonLd(trail),
          ...(() => {
            const ld = authorProfileJsonLd({
              author: a,
              description: author.profileIntro?.trim() || bio || null,
              publishedArticleCount: author.publishedArticleCount,
            });
            return ld ? [ld] : [];
          })(),
        ]}
      />

      {/* A — Breadcrumb (the component supplies the home crumb). */}
      <Breadcrumbs
        items={[
          { label: 'Editorial Desks', path: AUTHORS_DIRECTORY_PATH },
          { label: author.name },
        ]}
      />

      {/* B — Editorial identity hero. The page's only <h1>. */}
      <div className="mt-6">
        <AuthorProfileHeader
          author={a}
          publishedArticleCount={author.publishedArticleCount}
          identityDescriptor={v.identityDescriptor}
        />
      </div>

      {/* C — About. Comfortable reading width, never truncated. */}
      {(bio || profileBody) && (
        <section className="mt-10" aria-labelledby="author-about">
          <h2 id="author-about" className={sectionHeading}>
            {v.aboutHeading}
          </h2>
          <div className="mt-3 max-w-2xl space-y-4 text-sm sm:text-base text-content leading-relaxed">
            {bio && <p className="whitespace-pre-line">{bio}</p>}
            {profileBody && profileBody !== bio && (
              <p className="whitespace-pre-line text-content-muted">{profileBody}</p>
            )}
          </div>
        </section>
      )}

      {/* D — Expertise & beat. Side by side only when both are present. */}
      {(showExpertise || showBeat) && (
        <section className="mt-10" aria-labelledby="author-attributes">
          <h2 id="author-attributes" className={sectionHeading}>
            Editorial Expertise &amp; Beat
          </h2>
          <dl className={`mt-3 ${showExpertise && showBeat ? 'grid gap-5 sm:grid-cols-2' : 'space-y-4'}`}>
            {showExpertise && (
              <div className="rounded-sm border border-line bg-surface-raised p-4">
                <dt className="text-[10px] font-mono uppercase tracking-wider text-content-muted">
                  Editorial Expertise
                </dt>
                <dd className="mt-1 text-sm text-content leading-relaxed break-words">
                  {author.credentials!.trim()}
                </dd>
              </div>
            )}
            {showBeat && (
              <div className="rounded-sm border border-line bg-surface-raised p-4">
                <dt className="text-[10px] font-mono uppercase tracking-wider text-content-muted">
                  Editorial Beat
                </dt>
                <dd className="mt-1 text-sm text-content leading-relaxed break-words">
                  {author.editorialBeat!.trim()}
                </dd>
              </div>
            )}
          </dl>
        </section>
      )}

      {/* E — Coverage areas, derived from real published work. */}
      {hasCoverage && (
        <section className="mt-10" aria-labelledby="author-coverage">
          <h2 id="author-coverage" className={sectionHeading}>
            Coverage Areas
          </h2>
          <div className="mt-3 space-y-3">
            {([
              ['Sections', coverage.categories],
              ['Subcategories', coverage.subcategories],
              ['Disciplines', coverage.disciplines],
            ] as const).map(([label, items]) =>
              items.length === 0 ? null : (
                <div key={label}>
                  <p className="text-[10px] font-mono uppercase tracking-wider text-content-muted">{label}</p>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {items.map((item) => (
                      <Link
                        key={item.path}
                        href={item.path}
                        className="rounded-sm border border-line bg-surface-raised px-2.5 py-1 text-xs text-content hover:border-[#8B5E3C] hover:text-[#8B5E3C] transition-colors"
                      >
                        {item.name}
                        <span className="ml-1.5 text-[10px] font-mono text-content-muted">{item.count}</span>
                      </Link>
                    ))}
                  </div>
                </div>
              ),
            )}
          </div>
        </section>
      )}

      {/* F — Featured articles. Hidden entirely when nothing eligible is pinned. */}
      {featured.length > 0 && (
        <section className="mt-12" aria-labelledby="author-featured">
          <h2 id="author-featured" className={sectionHeading}>
            Featured Work
          </h2>
          <EditorialArticleGrid articles={featured} columns={3} className="mt-4" />
        </section>
      )}

      {/* G — Latest articles: the first page, inline. */}
      <section className="mt-12" aria-labelledby="author-archive">
        <h2 id="author-archive" className={sectionHeading}>
          Latest Articles
        </h2>

        {archive.articles.length === 0 ? (
          <p className="mt-6 rounded-sm border border-line bg-surface-sunken p-6 text-sm text-content-muted">
            This desk has no published articles yet.
          </p>
        ) : (
          <>
            <p className="mt-3 text-[11px] font-mono uppercase tracking-wider text-content-muted">
              {archive.total} {archive.total === 1 ? 'article' : 'articles'}
              {archive.pageCount > 1 && ` · showing the ${archive.articles.length} most recent`}
            </p>
            <EditorialArticleGrid articles={archive.articles} columns={3} className="mt-4" />

            {/*
              RELEASE-PREP item 1 — filtering and paging live at `./articles/`.

              They are the only reason this page would need `searchParams`, and
              reading it would make the route dynamic — which is what turned an
              unknown author slug into a soft 404. The link appears only when
              there is more than one page, so a desk whose work fits on this
              page shows no extra navigation at all.
            */}
            {archive.pageCount > 1 && (
              <p className="mt-6 border-t border-line pt-4 text-xs">
                <Link
                  href={`${authorProfilePath(author.slug)}articles/`}
                  className="text-[#8B5E3C] font-semibold hover:underline"
                >
                  View all {archive.total} articles, with filters →
                </Link>
              </p>
            )}
          </>
        )}
      </section>

      {/* H — Editorial commitment. The policy links are never suppressible. */}
      <section className="mt-12 rounded-sm border border-line bg-surface-raised p-6" aria-labelledby="author-commitment">
        <h2 id="author-commitment" className={sectionHeading}>
          Editorial Commitment
        </h2>
        {showCommitment && (
          <ul className="mt-3 space-y-2 text-sm text-content-muted leading-relaxed list-none p-0">
            <li>
              <strong className="text-content">Independent coverage.</strong> NFRGuide is not
              affiliated with the events, venues or organisations it reports on.
            </li>
            <li>
              <strong className="text-content">Responsible sourcing.</strong> Reporting cites
              its sources, and unverified information is identified as unverified.
            </li>
            <li>
              <strong className="text-content">Transparent corrections.</strong> Errors are
              corrected on the record rather than quietly amended.
            </li>
          </ul>
        )}
        <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <Link href="/editorial-policy/" className="text-[#8B5E3C] font-medium hover:underline">
            Editorial Policy
          </Link>
          <Link href="/corrections/" className="text-[#8B5E3C] font-medium hover:underline">
            Corrections Policy
          </Link>
        </p>
      </section>

      {/* I — Related editorial desks. Omitted when this is the only one. */}
      {related.length > 0 && (
        <section className="mt-12" aria-labelledby="author-related">
          <h2 id="author-related" className={sectionHeading}>
            Other Editorial Desks
          </h2>
          <div className="mt-4 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {related.map((r) => (
              <AuthorIdentityCard
                key={r.id}
                author={toAuthor(r)}
                publishedArticleCount={r.publishedArticleCount}
              />
            ))}
          </div>
          <p className="mt-4 text-xs">
            <Link
              href={AUTHORS_DIRECTORY_PATH}
              className="text-[#8B5E3C] font-semibold hover:underline"
            >
              All editorial desks →
            </Link>
          </p>
        </section>
      )}
    </div>
  );
}
