import React from 'react';
import { staticResponsiveSource } from '@/lib/media/staticVariants';
import { GlobalBlockBody } from '../editorial/GlobalBlockBody';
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
}

interface Props {
  blocks: PublicGlobalBlock[];
  /**
   * Ids already rendered elsewhere on this page, so the same block is never
   * drawn twice (GB-02.05 precedence rule). The caller owns the set because
   * only it knows the whole page.
   */
  skipIds?: ReadonlySet<string>;
}

/** One block, without the outer list — used for an in-article reference too. */
export const GlobalBlockShell: React.FC<{ block: PublicGlobalBlock }> = ({ block }) => {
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

export const GlobalBlockRenderer: React.FC<Props> = ({ blocks, skipIds }) => {
  const visible = skipIds ? blocks.filter((b) => !skipIds.has(b.id)) : blocks;
  if (visible.length === 0) return null;
  return (
    <div className="w-full space-y-0">
      {visible.map((b) => <GlobalBlockShell key={b.id} block={b} />)}
    </div>
  );
};
