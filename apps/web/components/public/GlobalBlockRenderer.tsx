import React from 'react';
import { staticResponsiveSource } from '@/lib/media/staticVariants';
import { GlobalBlockBody } from '../editorial/GlobalBlockBody';
import { PromoBanner } from './PromoBanner';
import { findPromoBanner, type PromoResponsiveSources } from '@/lib/content/promoBannerSchema';
import type { ValidatedGlobalBlockBody } from '@/lib/content/articleBlockSchema';

/**
 * GB-02 — the public presentation of a reusable Global Block.
 *
 * WHAT CHANGED AND WHAT DID NOT. The three visual shells — the light MESSAGE
 * strip, the dark CTA band, the FEATURED_STORY plate with its image — are
 * exactly as they were, down to the colours and the padding, so an existing
 * block looks identical after the migration. What changed is what goes INSIDE
 * them: a plain `content` string and one hand-written anchor became a
 * structured body rendered by `GlobalBlockBody`, which is the article
 * renderer's own switch.
 *
 * A LEGACY ROW TAKES THE SAME PATH. `publishedView` converts its `content`
 * string into a single `paragraph` block and its `ctaLabel`/`ctaUrl` pair into
 * a one-button `ctaGroup`, so there is no second rendering path to keep in step
 * — the old shape is simply the new shape with two blocks in it.
 *
 * A SERVER COMPONENT, as before: no `'use client'`, no handlers, nothing
 * shipped to the browser.
 */

export interface PublicGlobalBlock {
  id: string;
  type: 'MESSAGE' | 'CTA' | 'FEATURED_STORY';
  body: ValidatedGlobalBlockBody[];
  mediaUrl?: string | null;
  mediaAlt?: string | null;
  /**
   * MON-01-PRO — responsive sources for a promotional banner's media, when the
   * server data layer was able to resolve them. Absent serves the original,
   * which is what every caller did before this field existed.
   */
  responsive?: PromoResponsiveSources;
}

interface Props {
  blocks: PublicGlobalBlock[];
  /**
   * Ids already rendered elsewhere on this page, so the same block is never
   * drawn twice (GB-02.05 precedence rule). The caller owns the set because
   * only it knows the whole page.
   */
  skipIds?: ReadonlySet<string>;
  /**
   * SPEED-04A — above the fold? Only a promotional banner reads it, and only to
   * decide `loading`/`fetchPriority` on its media. Absent keeps the previous
   * behaviour (eager + high priority for a band), so a caller that has not been
   * told where it sits renders exactly as before.
   */
  eager?: boolean;
}

/** One block, without the outer list — used for an in-article reference too. */
export const GlobalBlockShell: React.FC<{
  block: PublicGlobalBlock;
  /**
   * MON-01-PRO — draw a promotional banner as a card inside the article
   * measure rather than as a band across the page. Only a promotional body
   * reads it; every other block is laid out by its own shell as before.
   */
  inline?: boolean;
  /**
   * SPEED-04A — whether this region is above the fold. Forwarded to a
   * promotional banner's media; see `PromoBanner`'s `eager` prop for why the
   * `!inline` inference was not enough. Absent keeps that inference, so every
   * existing caller is unchanged.
   */
  eager?: boolean;
}> = ({ block, inline = false, eager }) => {
  /**
   * MON-01 — a PROMOTIONAL BANNER is drawn before the three shells, not inside
   * one of them.
   *
   * A banner paints its own surface, its own accent border and its own size
   * preset, and it lays its content out as a two-column conversion row. Putting
   * that inside the MESSAGE strip's `bg-stone-50 border-y px-4 py-6` would give
   * it two competing surfaces and two sets of padding. So the body decides the
   * presentation here, and `type` — which cannot express a banner without a
   * Postgres enum migration — is simply not consulted for one.
   *
   * NOTHING EXISTING CHANGES. No block stored before MON-01 can contain a
   * `promoBanner` node, so every one of them falls straight through to the
   * switch below and renders byte-identically. This is also what makes the
   * admin preview correct for free: it already renders this component.
   */
  const promo = findPromoBanner(block.body);
  if (promo) {
    return (
      <PromoBanner
        promo={promo}
        blockId={block.id}
        inline={inline}
        responsive={block.responsive}
        eager={eager}
      />
    );
  }

  switch (block.type) {
    case 'MESSAGE':
      return (
        <div className="w-full bg-stone-50 border-y border-stone-200 px-4 py-6" data-global-block={block.id}>
          <div className="max-w-screen-xl mx-auto text-center">
            <GlobalBlockBody blocks={block.body} tone="light" align="center" />
          </div>
        </div>
      );
    case 'CTA':
      return (
        <div className="w-full bg-[#0F1115] px-4 py-8" data-global-block={block.id}>
          <div className="max-w-screen-xl mx-auto text-center">
            <GlobalBlockBody blocks={block.body} tone="dark" align="center" />
          </div>
        </div>
      );
    case 'FEATURED_STORY':
      return (
        <div className="w-full bg-stone-50 border-y border-stone-200 px-4 py-8" data-global-block={block.id}>
          <div className="max-w-screen-xl mx-auto flex flex-col md:flex-row gap-6 items-center">
            {block.mediaUrl && (
              <div className="w-full md:w-1/3 aspect-[16/9] rounded-lg overflow-hidden shrink-0">
                {/* SPEED-01 — a global featured-story plate is always below the fold. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={block.mediaUrl}
                  srcSet={staticResponsiveSource(block.mediaUrl).srcSet}
                  sizes="(min-width: 768px) 33vw, 100vw"
                  alt={block.mediaAlt ?? ''}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              </div>
            )}
            <div className="flex-1 text-center md:text-left">
              <GlobalBlockBody blocks={block.body} tone="light" />
            </div>
          </div>
        </div>
      );
    default:
      return null;
  }
};

export const GlobalBlockRenderer: React.FC<Props> = ({ blocks, skipIds, eager }) => {
  const visible = skipIds ? blocks.filter((b) => !skipIds.has(b.id)) : blocks;
  if (visible.length === 0) return null;
  return (
    <div className="w-full space-y-0">
      {visible.map((b) => <GlobalBlockShell key={b.id} block={b} eager={eager} />)}
    </div>
  );
};
