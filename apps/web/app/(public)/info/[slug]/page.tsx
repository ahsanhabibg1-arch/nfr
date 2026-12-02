import type { Metadata } from 'next';
import { getLegalPage, LEGAL_PAGES } from '@/config/legalPages';
import { getPublishedInfoPage, listInfoPages } from '@/lib/cms/infoPageService';
import { LegalPageView, legalPageMetadata } from '@/views/LegalPageView';
import { getActiveBlocksForPlacement } from '@/lib/cms/globalBlockService';
import { GlobalBlockRenderer } from '@/components/public/GlobalBlockRenderer';

interface Props {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  const legacySlugs = LEGAL_PAGES.map((p) => ({ slug: p.slug }));
  // Live means "has a snapshot and is not archived", which is what a reader can
  // reach — not what the draft's status says.
  const dbPages = await listInfoPages();
  const dbSlugs = dbPages
    .filter((p) => p.archivedAt === null && p.publishedSnapshot !== null)
    .map((p) => ({ slug: p.slug }));
  const seen = new Set(legacySlugs.map((p) => p.slug));
  for (const s of dbSlugs) {
    if (!seen.has(s.slug)) legacySlugs.push(s);
  }
  return legacySlugs;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return legalPageMetadata(slug);
}

export default async function InfoPage({ params }: Props) {
  const { slug } = await params;
  /*
    GB-02.06 - information / policy pages.

    Targeted by SLUG rather than by a row id, because this route serves two
    kinds of page: database-backed `InfoPage` records and the compiled-in
    `LEGAL_PAGES` list. The slug is the one identifier both share and the one
    the application itself addresses them by, so it is the stable key here.
  */
  const blocks = await getActiveBlocksForPlacement('info-page-end', slug);
  return (
    <>
      <LegalPageView slug={slug} />
      <GlobalBlockRenderer blocks={blocks} />
    </>
  );
}
