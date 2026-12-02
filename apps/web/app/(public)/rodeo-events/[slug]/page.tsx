import type { Metadata } from 'next';
import { notFound, redirect, permanentRedirect } from 'next/navigation';
import { buildMetadata, breadcrumbJsonLd, faqPageJsonLd, JsonLd } from '@/lib/seo';
import { ROUTES, PRIMARY_SECTIONS } from '@/config/routes';
import { resolveRodeoEntity, getPublicHubBySlug, getPublicEventBySlug, getAllRodeoSlugs } from '@/lib/rodeoContent';
import { getEntityCommercialAssociations } from '@/lib/monetization/publicMonetization';
import { getEntitySeo, mergeSeoMeta } from '@/lib/cms/entitySeoService';
import { listPublicFaqs } from '@/lib/cms/faqService';
import { RodeoHubView, RodeoEventView } from '@/views/RodeoViews';
import { ViewBeacon } from '@/components/analytics/ViewBeacon';
import { isStaffDraftPreview } from '@/lib/cms/previewGuard';
import { resolveRodeoHubTemplateSlots } from '@/lib/cms/detailTemplateData';
import { getActiveBlocksForPlacement } from '@/lib/cms/globalBlockService';
import { GlobalBlockRenderer } from '@/components/public/GlobalBlockRenderer';
import { ArticleAppendageSlots } from '@/views/ArticleAppendageSlots';
import { resolveRodeoRedirect } from '@/lib/cms/rodeoSlugs';

/**
 * QA fix: the breadcrumb name for `/rodeo-events/` is taken from the section
 * config instead of a local literal.
 *
 * Three breadcrumb trails hardcoded `'Rodeo Events'` for `ROUTES.MORE_RODEO`,
 * while the page that actually lives at that URL renders its own h1, title and
 * breadcrumb as "More Rodeo" from `PRIMARY_SECTIONS['rodeo-events'].name`. So
 * one URL was published under two different names in BreadcrumbList structured
 * data, and neither matched what the visitor saw on the destination page.
 * `config/routes.ts` is the single source for a section's name.
 */
const MORE_RODEO_NAME = PRIMARY_SECTIONS['rodeo-events'].name;


type Params = { params: Promise<{ slug: string }> };

export const revalidate = 300;

export async function generateStaticParams() {
  const { hubs, events } = await getAllRodeoSlugs();
  return Array.from(new Set([...hubs, ...events])).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const r = await resolveRodeoEntity(slug);
  if (!r) return buildMetadata({ title: 'Rodeo Page Unavailable', description: 'This rodeo page is unavailable.', path: `/rodeo-events/${slug}/`, noindex: true });
  if (r.kind === 'event') {
    const e = await getPublicEventBySlug(slug);
    if (!e) return buildMetadata({ title: 'Rodeo Event Unavailable', description: '', path: `/rodeo-events/${slug}/`, noindex: true });
    const seo = await getEntitySeo('RODEO_EVENT', e.id);
    return buildMetadata(mergeSeoMeta(seo, { title: `${e.name}${e.location ? ` — ${e.location}` : ''}`, description: e.description || `${e.name}: recurring rodeo event coverage, editions and verified details from NFRGuide.`, path: ROUTES.RODEO_EVENT(e.slug), derivedNoindex: !e.indexable }));
  }
  const h = await getPublicHubBySlug(slug);
  if (!h) return buildMetadata({ title: 'Rodeo Hub Unavailable', description: '', path: `/rodeo-events/${slug}/`, noindex: true });
  const seo = await getEntitySeo('RODEO_HUB', h.id);
  return buildMetadata(mergeSeoMeta(seo, { title: `${h.title}${h.region ? ` — ${h.region}` : ''}`, description: h.description || `${h.title}: rodeo hub coverage and associated events from NFRGuide.`, path: ROUTES.RODEO_HUB(h.slug), derivedNoindex: !h.indexable }));
}

export default async function Page({ params }: Params) {
  const { slug } = await params;
  const r = await resolveRodeoEntity(slug);
  // Slug changes leave a permanent redirect (lib/cms/rodeoSlugs.ts), so an old
  // URL reaches the renamed entity in one hop instead of 404ing.
  if (!r) {
    const moved = await resolveRodeoRedirect(`/rodeo-events/${slug}/`);
    if (moved) (moved.permanent ? permanentRedirect : redirect)(moved.destination);
    notFound();
  }

  const draft = await isStaffDraftPreview();

  if (r.kind === 'event') {
    const e = await getPublicEventBySlug(slug);
    if (!e) notFound();
    /*
      GB-02.06 / D03 — `event-detail` was offered in the admin UI and fetched by
      NOTHING: an administrator could tick it, save successfully, and the block
      rendered nowhere. This is the call site that was missing.
    */
    const [associations, seo, faqs, appendageSlots, eventBlocks] = await Promise.all([
      getEntityCommercialAssociations('RODEO_EVENT', e.id),
      getEntitySeo('RODEO_EVENT', e.id),
      listPublicFaqs('RODEO_EVENT', e.id),
      resolveRodeoHubTemplateSlots(e.id, { draft }),
      getActiveBlocksForPlacement('event-detail', e.id),
    ]);
    const crumb = breadcrumbJsonLd([{ name: 'Home', path: '/' }, { name: MORE_RODEO_NAME, path: ROUTES.MORE_RODEO }, { name: e.name, path: ROUTES.RODEO_EVENT(e.slug) }]);
    const faqLd = faqPageJsonLd(faqs);
    return (
      <>
        <JsonLd data={faqLd ? [crumb, faqLd] : crumb} />
        <RodeoEventView event={e} associations={associations} extras={{ intro: seo?.intro, faqs }} />
        <GlobalBlockRenderer blocks={eventBlocks} />
        <ArticleAppendageSlots slots={appendageSlots} />
        <ViewBeacon entityType="RODEO_EVENT" entityId={e.id} path={ROUTES.RODEO_EVENT(e.slug)} />
      </>
    );
  }

  const h = await getPublicHubBySlug(slug);
  if (!h) notFound();
  // GB-02.06 / D03 — `rodeo-hub-top`, the second of the three dead placements.
  const [seo, faqs, appendageSlots, hubBlocks] = await Promise.all([
    getEntitySeo('RODEO_HUB', h.id),
    listPublicFaqs('RODEO_HUB', h.id),
    resolveRodeoHubTemplateSlots(h.id, { draft }),
    getActiveBlocksForPlacement('rodeo-hub-top', h.id),
  ]);
  const crumb = breadcrumbJsonLd([{ name: 'Home', path: '/' }, { name: MORE_RODEO_NAME, path: ROUTES.MORE_RODEO }, { name: h.title, path: ROUTES.RODEO_HUB(h.slug) }]);
  const faqLd = faqPageJsonLd(faqs);
  return (
    <>
      <JsonLd data={faqLd ? [crumb, faqLd] : crumb} />
      {/* `rodeo-hub-top`: above the hub content, as the key says. */}
      <GlobalBlockRenderer blocks={hubBlocks} />
      <RodeoHubView hub={h} extras={{ intro: seo?.intro, faqs }} />
      <ArticleAppendageSlots slots={appendageSlots} />
      <ViewBeacon entityType="RODEO_HUB" entityId={h.id} path={ROUTES.RODEO_HUB(h.slug)} />
    </>
  );
}
