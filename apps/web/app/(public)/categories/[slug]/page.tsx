import type { Metadata } from 'next';
import { permanentRedirect } from 'next/navigation';
import { categoryArchiveUrl, canonicalCategorySlug } from '@/config/routes';
import { CategoryArchiveView } from '@/views/CategoryArchiveView';
import {
  resolveCategoryArchive,
  getPublishedArticlesBySection,
  getPublishedArticlesByCategory,
  toCardArticles,
} from '@/lib/content';
import { buildMetadata, faqPageJsonLd, breadcrumbJsonLd, JsonLd } from '@/lib/seo';
import { getEntitySeo, mergeSeoMeta } from '@/lib/cms/entitySeoService';
import { listPublicFaqs } from '@/lib/cms/faqService';
import { getArticleTypeSnapshot } from '@/lib/cms/articleTypeRegistry';
import { FaqAccordion } from '@/components/FaqAccordion';
import { EntityIntro } from '@/components/editorial/EntityIntro';
import { isStaffDraftPreview } from '@/lib/cms/previewGuard';
import { resolveCategoryTemplateSlots } from '@/lib/cms/detailTemplateData';
import { getActiveBlocksForPlacement } from '@/lib/cms/globalBlockService';
import { GlobalBlockRenderer } from '@/components/public/GlobalBlockRenderer';
import { ArticleAppendageSlots } from '@/views/ArticleAppendageSlots';

type Params = { params: Promise<{ slug: string }> };

export const revalidate = 60;

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  // Stage 02 (H-02/H-03): one database-aware resolver for both surfaces.
  const identity = await resolveCategoryArchive(slug);
  const seo = identity.categoryId ? await getEntitySeo('CATEGORY', identity.categoryId) : null;
  /**
   * B-01 — a slug that names no category at all must not be indexable.
   *
   * This route accepts any slug, so before this check `/categories/<anything>/`
   * returned HTTP 200 with `index, follow` and a plausible title built from the
   * slug itself: an unlimited supply of thin, indexable soft-404s. Every other
   * unknown-entity route already emits `noindex` (articles, disciplines,
   * venues, competitors), and the route index in `seo/routeIndex` has always
   * modelled an unknown category slug as `not-found` — the runtime was the only
   * thing that disagreed.
   *
   * KNOWN means EITHER of two things, and both must keep working:
   *   - `meta`   — one of the five canonical sections from `config/routes.ts`;
   *   - `catRow` — a managed `Category` row, which may not be a canonical
   *                section. Those archives are legitimate and stay indexable
   *                (`tests/seo-routes.test.ts` fixes this as `other-cat`).
   *
   * Only when NEITHER resolves is the slug genuinely unknown. The HTTP status
   * is deliberately left at 200, matching the other unknown-entity routes;
   * `derivedNoindex` yields `noindex, nofollow` through `mergeSeoMeta`, and a
   * stored editor `noindex` still combines on top of it.
   */
  const unknownCategory = !identity.known;
  /**
   * SEO-01 — the canonical is built from the AUTHORITATIVE slug, not the one
   * requested. The page below 308s an alias to its canonical URL, so this is
   * belt-and-braces: should a cached or prefetched metadata response ever be
   * produced for an alias, it still points at the one indexable URL instead of
   * declaring the alias self-canonical. Idempotent for a canonical slug.
   */
  const canonicalSlug = canonicalCategorySlug(slug);
  return buildMetadata(mergeSeoMeta(seo, {
    title: `${identity.name} Archive — Editorial Dispatches`,
    description: identity.description || `Explore comprehensive articles, analysis, and spectator intelligence for ${identity.name}.`,
    path: categoryArchiveUrl(canonicalSlug),
    // SEO-INT-02 — a slug naming no category is not a route, so it is a MANDATORY
    // protection: §2 forbids a nonexistent route becoming indexable.
    protection: unknownCategory ? 'missing-route' : null,
  }));
}

export default async function CategoryPage({ params }: Params) {
  const { slug } = await params;
  const identity = await resolveCategoryArchive(slug);
  /**
   * SEO-01 — one archive, one URL.
   *
   * A primary section's archive used to answer on BOTH its section `id` and its
   * slugified `categoryKey` (`/categories/competition/` and
   * `/categories/nfr-competition/`), each self-canonical and `index, follow`:
   * five duplicate pairs with nothing to resolve them. The sitemap lists the
   * `categoryKey` form, so that form is authoritative and the alias 308s to it.
   *
   * A `Category` row may exist at the old section-id alias, but that alias is
   * not the public slug family emitted by the sitemap. The configured section
   * category slug wins for these five reserved aliases; all other CMS slugs
   * remain unchanged by `canonicalCategorySlug`.
   *
   * Cannot loop: `canonicalCategorySlug` is idempotent, and its result is a
   * slug it maps to itself.
   */
  const canonicalSlug = canonicalCategorySlug(slug);
  if (canonicalSlug !== slug) permanentRedirect(categoryArchiveUrl(canonicalSlug));
  /**
   * Stage 02 — article selection is unchanged in substance: a canonical section
   * still selects by its `categoryKey`, and everything else by the slug. The
   * resolver merely supplies the key instead of the page re-deriving it.
   */
  /**
   * Stage 09 (PERF) — `CategoryArchiveView` is a CLIENT component, so every
   * article handed to it is serialized into the page. Cards never read the
   * body, so it is dropped here rather than shipped to the browser.
   */
  const articles = toCardArticles(
    identity.sectionKey
      ? await getPublishedArticlesBySection(identity.categoryKey!)
      : await getPublishedArticlesByCategory(slug),
  );
  const categoryName = identity.name;
  const draft = await isStaffDraftPreview();
  const [seo, faqs] = identity.categoryId
    ? await Promise.all([getEntitySeo('CATEGORY', identity.categoryId), listPublicFaqs('CATEGORY', identity.categoryId)])
    : [null, []];
  const appendageSlots = await resolveCategoryTemplateSlots(slug, { draft });
  /**
   * GB-02.06 — Global Blocks for this category page.
   *
   * `identity.categoryId` is the stable managed id a `specific` placement
   * names, so an assignment survives a rename or a slug change. A category
   * with no id (a legacy alias route) matches only `all`-mode rules, which is
   * the correct, conservative reading.
   */
  const [categoryTopBlocks, categoryBottomBlocks] = await Promise.all([
    getActiveBlocksForPlacement('category-top', identity.categoryId),
    getActiveBlocksForPlacement('category-bottom', identity.categoryId),
  ]);
  // Batch 04-E — managed labels for the archive's type filter, resolved here so
  // the client view needs no database access.
  const articleTypes = await getArticleTypeSnapshot();
  const faqLd = faqPageJsonLd(faqs);
  const crumb = breadcrumbJsonLd([
    { name: 'Home', path: '/' },
    { name: categoryName, path: `/categories/${slug}/` },
  ]);

  return (
    <>
      <JsonLd data={faqLd ? [crumb, faqLd] : crumb} />
      <GlobalBlockRenderer blocks={categoryTopBlocks} />
      <CategoryArchiveView
        articles={articles}
        categoryName={categoryName}
        description={identity.description || undefined}
        sectionPath={identity.sectionKey ? `/categories/${slug}/` : undefined}
        articleTypes={articleTypes}
      />
      {(seo?.intro || faqs.length > 0) && (
        <div className="max-w-3xl mx-auto px-4 sm:px-6 pb-10">
          <EntityIntro intro={seo?.intro} />
          <FaqAccordion faqs={faqs} />
        </div>
      )}
      <GlobalBlockRenderer blocks={categoryBottomBlocks} />
      <ArticleAppendageSlots slots={appendageSlots} />
    </>
  );
}
