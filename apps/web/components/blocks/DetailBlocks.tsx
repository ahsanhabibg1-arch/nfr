import React from 'react';
import Link from 'next/link';
import type { BlockProps } from './blockProps';
import { RelatedArticles } from '@/components/editorial/RelatedArticles';

interface DetailData {
  relatedArticles?: unknown[];
  /** Stage 04 Task D: optional heading override from `detail-related.title`. */
  title?: string;
  ctaText?: string;
  ctaUrl?: string;
}

function dd(data: Record<string, unknown>): DetailData {
  return data as unknown as DetailData;
}

/**
 * THESE TWO BLOCKS CARRY THEIR OWN PAGE CONTAINER.
 *
 * Appendage slots are rendered OUTSIDE the host page's article wrapper — a
 * venue, competitor, discipline, category or rodeo page closes its
 * `max-w-3xl` column and then calls `ArticleAppendageSlots`. Every SHARED
 * block already allows for that: `rich-text-block`, `image-text-block` and
 * `faq-block` each open with `max-w-screen-xl mx-auto px-4`, and
 * `cta-banner` and `stats-banner` are full-bleed on purpose, painting their
 * own background band.
 *
 * The two detail-only blocks were the exception: no container at all. So
 * "Related Coverage" ran edge to edge — measured 0px to 1600px on a venue
 * page whose own text column sat at 416–1184 — with cards touching both
 * screen edges and no padding anywhere. The same slot behaved on other page
 * types only because they happened to use the self-contained blocks instead.
 *
 * Same container as its siblings, so a detail page composes the way every
 * other page does.
 */
export function DetailRelatedBlock({ data }: BlockProps) {
  const d = dd(data);
  if (!d.relatedArticles?.length) return null;
  // `title` is omitted when unset so RelatedArticles applies its own default.
  return (
    /*
      `pb-` as well as the container: `RelatedArticles` carries `mt-14 pt-10`
      and nothing underneath, which is right for a block that ends an article
      but not for one that ends the PAGE. As an appendage slot it is the last
      thing before the footer, so the cards sat flush against the dark band
      with no gap at all.
    */
    <div className="w-full max-w-screen-xl mx-auto px-4 sm:px-6 pb-12 sm:pb-16">
      <RelatedArticles articles={d.relatedArticles as never[]} {...(d.title ? { title: d.title } : {})} />
    </div>
  );
}

export function DetailCtaBlock({ data }: BlockProps) {
  const d = dd(data);
  if (!d.ctaText) return null;
  return (
    <div className="w-full max-w-screen-xl mx-auto px-4 sm:px-6 mt-10 pt-8 pb-12 sm:pb-16 border-t border-stone-200 text-center">
      <Link
        href={d.ctaUrl || '/'}
        className="inline-block px-6 py-3 bg-[#0F1115] text-[#D4A757] font-semibold text-sm rounded-xs hover:bg-stone-800 transition-colors"
      >
        {d.ctaText}
      </Link>
    </div>
  );
}
