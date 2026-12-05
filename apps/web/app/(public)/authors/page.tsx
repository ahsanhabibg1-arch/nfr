import type { Metadata } from 'next';
import Link from 'next/link';
import {
  buildMetadata, breadcrumbJsonLd, authorsDirectoryJsonLd, JsonLd,
} from '@/lib/seo';
import { getAuthorCoverage, listPublicAuthors, type AuthorIdentity } from '@/lib/cms/authorContent';
import { AuthorIdentityCard } from '@/components/editorial/AuthorIdentityCard';
import { Breadcrumbs } from '@/components/editorial/Breadcrumbs';
import { AUTHORS_DIRECTORY_PATH } from '@/lib/cms/authorProfile';
import type { Author } from '@/types';

/**
 * AUTH-01E — the public editorial authors directory at `/authors/`.
 *
 * FIX-01 — RENDERED PER REQUEST, after measuring that the ISR version was not
 * reliably refreshed by its own publish.
 *
 * It was `export const revalidate = 300` and prerendered (`○ /authors`), on
 * the assumption that `revalidatePath('/authors')` from the publish action
 * would refresh it and the interval would only ever be a backstop. The FIX-01
 * UAT measured that assumption and it does not hold: across repeated runs,
 * publishing a new author made it findable in search and at its own URL
 * IMMEDIATELY, while the directory kept serving its prerendered copy — once
 * for about six seconds, and on another run for the full sixteen seconds the
 * test was willing to wait. The owner's report was "the author exists but I
 * cannot see it", and this was half of it.
 *
 * `force-dynamic` is the honest fix rather than a shorter interval, which
 * would only have made the stale window smaller and the bug harder to
 * reproduce. The cost is bounded and small: this page is a publication's
 * editorial roster, not an archive — two queries for the authors and their
 * counts, plus one coverage rollup per author, over a handful of rows. The
 * profile page at `/authors/[slug]/` is already dynamic for its filters, so
 * the two author surfaces now behave the same way.
 */
export const dynamic = 'force-dynamic';

const TITLE = 'NFRGuide Editorial Desks';
const DESCRIPTION =
  'The editorial desks and contributors behind NFRGuide’s independent rodeo reporting — who covers what, and where to read their work.';

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    title: 'Editorial Desks & Authors',
    description: DESCRIPTION,
    path: AUTHORS_DIRECTORY_PATH,
  });
}

/** The identity shape the shared components and the JSON-LD builders consume. */
function toAuthor(a: AuthorIdentity): Author {
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    role: a.role,
    avatar: a.avatar ?? undefined,
    avatarAlt: a.avatarAlt ?? undefined,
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

export default async function AuthorsDirectoryPage() {
  const authors = await listPublicAuthors();

  /*
    COVERAGE, ONE QUERY PER AUTHOR, BOUNDED BY THE ROSTER.

    This is the one place a per-author query is acceptable: the roster is the
    publication's editorial desks — six today, a handful ever — and the
    alternative is a single query returning every published article's taxonomy
    so it can be grouped in memory. `Promise.all` issues them concurrently, and
    the page is statically regenerated every five minutes, so this runs once
    per revalidation rather than once per reader.
  */
  const coverage = await Promise.all(authors.map((a) => getAuthorCoverage(a.id)));

  const trail = [
    { name: 'Home', path: '/' },
    { name: 'Editorial Desks', path: AUTHORS_DIRECTORY_PATH },
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10">
      <JsonLd
        data={[
          breadcrumbJsonLd(trail),
          authorsDirectoryJsonLd({
            authors: authors.map(toAuthor),
            name: TITLE,
            description: DESCRIPTION,
            path: AUTHORS_DIRECTORY_PATH,
          }),
        ]}
      />

      {/*
        `Breadcrumbs` renders the NFRGuide home crumb itself, so it receives the
        trail WITHOUT Home. The JSON-LD trail above keeps Home, because
        BreadcrumbList describes the full path from the site root.
      */}
      <Breadcrumbs items={[{ label: 'Editorial Desks', path: AUTHORS_DIRECTORY_PATH }]} />

      <header className="mt-6 max-w-3xl">
        <h1 className="text-2xl sm:text-3xl lg:text-4xl font-serif font-bold text-content leading-tight">
          {TITLE}
        </h1>
        <p className="mt-3 text-sm sm:text-base text-content-muted leading-relaxed">
          NFRGuide is an independent rodeo publication. Reporting is produced by named
          editorial desks, each responsible for a defined area of coverage, so every
          article can be traced to the desk accountable for it.
        </p>
        <p className="mt-3 text-xs text-content-muted">
          <Link href="/editorial-policy/" className="text-[#8B5E3C] font-medium hover:underline">
            Editorial Policy
          </Link>
          <span aria-hidden="true" className="mx-2">
            &middot;
          </span>
          <Link href="/corrections/" className="text-[#8B5E3C] font-medium hover:underline">
            Corrections Policy
          </Link>
        </p>
      </header>

      {authors.length === 0 ? (
        /*
          A CLEAR EMPTY STATE, not a blank page. Reached only when no profile is
          published — which is the state of a database the AUTH-01A data update
          has not been run with `--publish` against.
        */
        <p className="mt-10 rounded-sm border border-line bg-surface-sunken p-6 text-sm text-content-muted">
          No editorial desk profiles are published yet.
        </p>
      ) : (
        <div className="mt-8 grid gap-5 sm:grid-cols-2">
          {authors.map((a, i) => (
            <AuthorIdentityCard
              key={a.id}
              author={toAuthor(a)}
              publishedArticleCount={a.publishedArticleCount}
              coverage={coverage[i].categories.slice(0, 3).map((c) => ({ name: c.name, path: c.path }))}
              /*
                H2, because these cards sit directly under this page's H1 with
                no section heading between. The default H3 would skip a level —
                measured as `H1 H3 H3 H3 H3 H3 H3` before this prop existed.
              */
              headingLevel={2}
            />
          ))}
        </div>
      )}
    </div>
  );
}
