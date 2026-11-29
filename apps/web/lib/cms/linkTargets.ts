import 'server-only';
import { prisma } from '@/lib/db';
import { ROUTES, PRIMARY_SECTIONS, articleUrl } from '@/config/routes';

/**
 * Every page on the site that a navigation link can point at.
 *
 * WHY THIS EXISTS. The nav editor's URL field was free text — "internal path
 * like /plan-watch/ or full https:// link". A path typed one character wrong
 * is a menu item that 404s, and nothing in the form could tell the difference
 * between a real page and a plausible-looking one. The admin had to know every
 * route by heart, including the flat subcategory URLs, which are exactly the
 * ones easiest to get wrong.
 *
 * So the editor picks from what actually exists instead. The free-text field
 * stays for external links and anything not listed here; the picker just fills
 * it in correctly.
 *
 * Grouped rather than flat because a single list of ~80 entries is a wall of
 * text, and the group tells the editor what KIND of page a URL is — the same
 * slug can read very differently as a subcategory and as an info page.
 */

export interface LinkTarget {
  /** The path to store, exactly as the public site serves it. */
  url: string;
  /** What the editor reads. */
  label: string;
}

export interface LinkTargetGroup {
  group: string;
  targets: LinkTarget[];
}

/**
 * Standing routes that are not rows in any table — the home page, the primary
 * sections and the directory indexes. They cannot be derived from the database
 * because nothing in it represents them.
 */
function staticTargets(): LinkTargetGroup[] {
  return [
    {
      group: 'Main pages',
      targets: [
        { url: ROUTES.HOME, label: 'Home' },
        { url: ROUTES.COVERAGE, label: 'All Coverage' },
        ...Object.values(PRIMARY_SECTIONS).map((s) => ({ url: s.path, label: s.name })),
      ],
    },
    {
      group: 'Directories',
      targets: [
        { url: '/venues/', label: 'Venues directory' },
        { url: '/competitors/', label: 'Competitors directory' },
        { url: '/disciplines/', label: 'Disciplines index' },
        { url: '/search/', label: 'Search' },
      ],
    },
  ];
}

export async function listLinkTargets(): Promise<LinkTargetGroup[]> {
  const [subcategories, infoPages, disciplines, hubs, events, venues, articles] = await Promise.all([
    prisma.subcategory.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
      select: { slug: true, name: true },
    }),
    prisma.infoPage.findMany({ orderBy: { slug: 'asc' }, select: { slug: true, title: true } }),
    prisma.discipline.findMany({ orderBy: { name: 'asc' }, select: { slug: true, name: true } }),
    prisma.rodeoHub.findMany({ orderBy: { title: 'asc' }, select: { slug: true, title: true } }),
    prisma.rodeoEvent.findMany({ orderBy: { name: 'asc' }, select: { slug: true, name: true } }),
    prisma.venue.findMany({ orderBy: { name: 'asc' }, select: { slug: true, name: true } }),
    /**
     * Articles are the one unbounded set here, so they are capped and ordered
     * by recency: a menu that links to an article almost always links to a
     * current one, and an uncapped list would grow until the control was
     * unusable. Anything older is still reachable by typing its path.
     */
    prisma.article.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 100,
      // `subcategoryTaxon` is the relation on Article; `articleUrl` reads the
      // shape as `subcategoryRef`, so it is mapped below rather than aliased
      // here — the URL must be built by that one helper, because an article
      // inside a subcategory lives at /<subcategory>/<slug>/ and not
      // /articles/<slug>/, and duplicating that rule is how the two drift.
      select: { slug: true, title: true, subcategoryTaxon: { select: { slug: true } } },
    }),
  ]);

  const groups: LinkTargetGroup[] = [
    ...staticTargets(),
    {
      group: 'Subcategories',
      targets: subcategories.map((s) => ({ url: ROUTES.SUBCATEGORY(s.slug), label: s.name })),
    },
    {
      group: 'Info & Legal pages',
      // Title can be empty on a page created but not yet written; the slug is
      // what the editor recognises either way, so it is never dropped.
      targets: infoPages.map((p) => ({ url: `/${p.slug}/`, label: p.title?.trim() || `/${p.slug}/` })),
    },
    {
      group: 'Disciplines',
      targets: disciplines.map((d) => ({ url: ROUTES.DISCIPLINE(d.slug), label: d.name })),
    },
    {
      group: 'Rodeo hubs',
      targets: hubs.map((h) => ({ url: ROUTES.RODEO_HUB(h.slug), label: h.title })),
    },
    {
      group: 'Rodeo events',
      targets: events.map((e) => ({ url: ROUTES.RODEO_EVENT(e.slug), label: e.name })),
    },
    {
      group: 'Venues',
      targets: venues.map((v) => ({ url: ROUTES.VENUE(v.slug), label: v.name })),
    },
    {
      group: 'Articles',
      targets: articles.map((a) => ({
        url: articleUrl({ slug: a.slug, subcategoryRef: a.subcategoryTaxon }),
        label: a.title,
      })),
    },
  ];

  // An empty group would render as a heading with nothing under it.
  return groups.filter((g) => g.targets.length > 0);
}
