import React from 'react';
import { ArticleBlocks } from './ArticleBody';
import type { ContentBlock } from '../../types';
import type { ValidatedGlobalBlockBody } from '../../lib/content/articleBlockSchema';

/**
 * GB-02 — a Global Block's structured content, drawn by the ARTICLE renderer.
 *
 * This component is a wrapper and nothing more: it supplies the tone and the
 * alignment the three Global Block shells need, then hands the blocks to
 * `ArticleBlocks`. Every heading, list, table, callout, quote, image and CTA
 * group is therefore rendered by the same code an article uses, which is the
 * point — GB-01 found the project already carrying four different buttons
 * because four surfaces had each written their own, and a second body renderer
 * would have been the same mistake one level up.
 *
 * HEADING SAFETY. `articleBlockSchema` permits `level: 2 | 3 | 4` and refuses
 * `h1`, so a reusable block placed on any page CANNOT introduce a second `h1`
 * and break that page's document outline. It is a property of the schema rather
 * than a check here, which is why there is no check here.
 *
 * TONE. The dark CTA shell paints charcoal, and the prose defaults are written
 * for a light surface. Rather than give the renderer a theme prop — a second
 * styling vocabulary to keep in step — the wrapper inverts the few colours that
 * matter via a `[&_*]` descendant rule scoped to this subtree. The site's own
 * light/dark theme is unaffected: `app/globals.css` re-maps these utilities
 * under `[data-nfr-theme='dark']` exactly as it does everywhere else.
 */

export interface GlobalBlockBodyProps {
  blocks: ValidatedGlobalBlockBody[];
  /** The surface this body sits on. `dark` is the CTA shell's charcoal band. */
  tone?: 'light' | 'dark';
  align?: 'left' | 'center';
}

export const GlobalBlockBody: React.FC<GlobalBlockBodyProps> = ({ blocks, tone = 'light', align = 'left' }) => {
  if (!blocks || blocks.length === 0) return null;

  const toneClass = tone === 'dark'
    // Headings and body copy both need lifting off charcoal; the CTA buttons
    // inside carry their own colours and are deliberately not touched.
    ? 'text-stone-200 [&_h2]:text-white [&_h3]:text-white [&_h4]:text-white [&_p]:text-stone-300 [&_li]:text-stone-300'
    : '';
  const alignClass = align === 'center'
    ? 'text-center [&_[data-cta-group]]:justify-center'
    : '';

  return (
    <ArticleBlocks
      blocks={blocks as unknown as ContentBlock[]}
      /*
        REPLACES the article prose rhythm rather than adding to it. A
        promotional plate is not an article column: it wants a tighter rhythm
        and a smaller base size, and appending them would leave two conflicting
        `space-y-*` utilities on one element.
      */
      baseClassName="space-y-4 font-sans text-base leading-relaxed text-stone-800"
      className={[toneClass, alignClass].filter(Boolean).join(' ')}
    />
  );
};
