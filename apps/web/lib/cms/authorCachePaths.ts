import 'server-only';
import { prisma } from '../db';
import { publicArticleWhere } from '../fixturePolicy';
import { AUTHORS_DIRECTORY_PATH, authorProfilePath } from './authorProfile';

/**
 * AUTH-01G — which public paths an author change actually affects.
 *
 * WHAT THIS REPLACES. The author mutations shared one helper with the rest of
 * the taxonomy actions:
 *
 *     const rev = () => { revalidatePath('/admin/editorial-organization/'); revalidatePath('/', 'layout'); };
 *
 * `revalidatePath('/', 'layout')` invalidates the root layout and therefore
 * EVERY page on the site. Stage 08's owner decision D-08 already recorded that
 * pattern as a defect for page layouts and replaced it with a scoped map;
 * §9 asks for the same here ("use targeted invalidation rather than globally
 * disabling caches", "avoid global cache invalidation on unrelated changes").
 * Editing one desk's biography should not flush the homepage, every section
 * landing page and every unrelated article.
 *
 * WHAT AN AUTHOR CHANGE REACHES, and why each entry is needed:
 *
 *   - `/authors/`              the directory card: name, title, intro, count.
 *   - `/authors/<slug>/`       the profile itself. BOTH the old and the new
 *                              slug on a rename, because the old path has a
 *                              cached 200 that must become a redirect.
 *   - each article's own path  the compact byline and the author card are
 *                              rendered INTO the article page, so an author's
 *                              articles hold a copy of their name, title and
 *                              monogram, and their JSON-LD holds the author
 *                              entity node. These are CONCRETE paths from the
 *                              author's own articles, not the
 *                              `/articles/[slug]` route pattern — the pattern
 *                              would invalidate every article on the site,
 *                              which is the fan-out this module exists to
 *                              avoid.
 *   - `/sitemap.xml`           profile eligibility and `lastModified` move.
 *
 * WHAT IT DELIBERATELY OMITS. The homepage and the section landings show
 * article cards, and an article card carries no author identity — it shows
 * category, title, deck and date. Nothing an author edit can change is cached
 * there, so they are not invalidated.
 *
 * THE REMAINING LIMITATION, stated rather than engineered around. Production
 * serves from two origins (Contabo primary, Render backup) that share the cloud
 * database but keep SEPARATE application caches, and `revalidatePath` only
 * affects the process that calls it. The one cross-origin hook that exists
 * (`POST /api/internal/revalidate`) is called by `scheduledPublishRunner`
 * against `http://localhost:${PORT}` and accepts only `/` — so it is a
 * same-origin, whole-site hook, not a fan-out. An author edit therefore
 * propagates immediately on the origin that served the admin request and
 * within each route's `revalidate` window (300s for the author pages) on the
 * other. §9 asks for this to be REPORTED rather than replaced with a
 * distributed cache, so it is reported here and in the AUTH-01 report.
 */

export interface AuthorCacheTarget {
  path: string;
  type: 'page' | 'layout';
}

/**
 * A LINK path is not a REVALIDATION path, and the difference cost a day.
 *
 * `next.config.mjs` sets `trailingSlash: true`, so every public URL this
 * application builds ends in `/` — `authorProfilePath` and
 * `AUTHORS_DIRECTORY_PATH` both do, correctly, because they produce hrefs.
 * `revalidatePath` does not take an href. It takes the ROUTE, which the build
 * manifest spells WITHOUT the trailing slash (`○ /authors`), and a path that
 * does not match a route is silently ignored — no error, no warning, and no
 * invalidation.
 *
 * MEASURED: publishing a new author left `/authors/` serving its prerendered
 * copy, so the author was immediately findable in search and on their own
 * profile and absent from the directory for up to the 300-second revalidate
 * window. `lib/cms/layoutCachePaths.ts` already had this right —
 * `{ path: '/competition' }`, no slash — which is where the convention comes
 * from.
 *
 * The root path stays `/`, because stripping that would leave an empty string.
 */
export function revalidationPath(href: string): string {
  return href.length > 1 && href.endsWith('/') ? href.slice(0, -1) : href;
}

/**
 * Every path to revalidate for one author.
 *
 * `previousSlug` must be supplied whenever the slug changed, so the stale
 * profile URL is invalidated as well as the new one. Passing the same value
 * twice is harmless — the result is de-duplicated.
 *
 * ONE QUERY. The article paths come from a single `findMany` over the author's
 * publicly eligible articles, selecting only what the URL builder needs.
 */
export async function authorCachePaths(
  authorId: string,
  opts: { slug: string; previousSlug?: string | null } ,
): Promise<AuthorCacheTarget[]> {
  const articles = await prisma.article.findMany({
    where: { ...publicArticleWhere(), authorId },
    select: { slug: true, subcategoryTaxon: { select: { slug: true } } },
  });

  const paths = new Set<string>([
    AUTHORS_DIRECTORY_PATH,
    authorProfilePath(opts.slug),
    '/sitemap.xml',
  ]);
  if (opts.previousSlug && opts.previousSlug !== opts.slug) {
    paths.add(authorProfilePath(opts.previousSlug));
  }
  for (const a of articles) {
    paths.add(a.subcategoryTaxon ? `/${a.subcategoryTaxon.slug}/${a.slug}/` : `/articles/${a.slug}/`);
  }

  /*
    BOTH SPELLINGS, deliberately.

    `trailingSlash: true` means every href this application builds ends in `/`,
    while the route manifest lists `/authors`. Which of the two
    `revalidatePath` matches is a function of how Next keys the prerendered
    artefact, and it is not worth deducing: an unmatched path is a silent
    no-op, so the cost of passing both is one extra ignored call and the cost
    of guessing wrong is a directory that serves stale content for five
    minutes after every publish. `layoutCachePaths` only ever needed the
    slashless form because its paths are route keys rather than hrefs.
  */
  const out: AuthorCacheTarget[] = [];
  for (const href of paths) {
    const bare = revalidationPath(href);
    out.push({ path: bare, type: 'page' });
    if (bare !== href) out.push({ path: href, type: 'page' });
  }
  return out;
}
