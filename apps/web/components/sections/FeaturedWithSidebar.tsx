'use client';

import React, { useState, useRef, useLayoutEffect } from 'react';
import Link from 'next/link';
import { Article } from '../../types';
import { ImageWithCredit } from '../ImageWithCredit';
import { IMAGE_SIZES } from '../../lib/media/imageMeta';
import { articleUrl } from '../../config/routes';

/**
 * HOME-02.03 — the shared 7/5 featured-plus-sidebar presentation.
 *
 * WHY THIS MODULE EXISTS
 *
 * This markup was written for, and lived inside, `LatestCoverage.tsx`. HOME-01
 * found that NFR Plan & Watch needed exactly the same arrangement — one large
 * featured story beside a column of related ones — and that `LatestCoverage`
 * already contained a tuned, measured implementation of it:
 *
 *   - Stage 07 (UI-01)  `lg:items-stretch` + `lg:h-full`, so the featured card
 *                       takes the row's height instead of sitting short beside
 *                       a tall column.
 *   - Stage 06-R        a FIXED `aspect-[16/9]` on the photograph, because the
 *                       box used to absorb the leftover height and
 *                       `object-cover` cropped the difference off a 1600x900
 *                       original.
 *   - SPEED-01          `srcSet` + `sizes` on both card sizes, so the browser
 *                       takes a WebP derivative rather than the full-resolution
 *                       original.
 *   - SPEED-02 (BUG-01) one real `<Link href>` per card and no `role="link"` on
 *                       `<article>`, which is what fixed the ARIA violation and
 *                       restored middle-click, new-tab and crawlability.
 *   - `useFittedClamp`  the number of visible lead lines MEASURED against the
 *                       height flexbox actually handed the text box, because
 *                       `-webkit-line-clamp` takes a number and no stylesheet
 *                       can express "as many lines as fit".
 *
 * Copying any of that into a second section would have meant two
 * implementations of one layout, each able to lose a fix the other kept. So the
 * presentation moved here verbatim and `LatestCoverage` consumes it. Its
 * appearance, its DOM, its class names and its behaviour are unchanged; what
 * stayed behind in `LatestCoverage` is everything that is NOT this layout — the
 * section heading, the category tabs, the filtering, and the choice of which
 * article is featured.
 *
 * WHAT THIS COMPONENT DOES NOT DO, deliberately:
 *  - it never fetches. It receives resolved `Article` values and nothing else.
 *  - it owns no section chrome: no `<section>`, no heading, no CTA, no tabs.
 *    Those differ per consumer and belong to the consumer.
 *  - it never decides WHICH article is featured. The caller passes `featured`
 *    and `related` already separated, which is what guarantees the featured
 *    article cannot also appear in the sidebar.
 *
 * THEMING. Every colour here is a Tailwind utility that `app/globals.css`
 * already re-maps under `[data-nfr-theme='dark']` (TH-01's compatibility
 * layer), so the component is theme-correct in both modes for the same reason
 * the original markup was: it does not special-case the theme at all.
 */

/**
 * The featured card's lead text, longest-first, with no repetition.
 *
 * `deck` is the editorial summary and `excerpt` the concise one; measured
 * across the published set they run 166-216 and 159-173 characters and say
 * DIFFERENT things, so together they supply roughly twice the material the
 * deck alone can. That matters because the number of lines the card shows is
 * decided by the space available (see `useFittedClamp`), and a deck that runs
 * out mid-gap would leave the blank band this is here to remove.
 *
 * The article BODY is used only when the resolver supplied a bounded opening.
 * `toCardArticle` (lib/content.ts) empties `content` and `structuredBody` for
 * every card list, because the homepage was serialising 16 complete articles
 * into the client payload to render titles and decks; `toCardArticlesWithLead`
 * opts one slot back in at `CARD_LEAD_MAX_CHARS`. Where the resolver did not
 * opt in, `content` is empty and this simply contributes nothing.
 *
 * One is dropped when it merely repeats the other, which happens when an
 * editor fills both fields with the same sentence.
 */
export function featuredLeadText(article: Article): string {
  const deck = (article.deck ?? '').trim();
  const excerpt = (article.excerpt ?? '').trim();

  const summary: string[] = [];
  if (deck) summary.push(deck);
  if (excerpt) {
    const a = deck.toLowerCase();
    const b = excerpt.toLowerCase();
    // Skip an excerpt that merely restates the deck, which happens when an
    // editor fills both fields with the same sentence.
    if (!deck || !(a === b || a.includes(b))) {
      if (b.includes(a) && deck) summary[0] = excerpt;
      else summary.push(excerpt);
    }
  }

  /*
    Then the article's own opening, if the resolver supplied one.

    The paragraph is already trimmed to `CARD_LEAD_MAX_CHARS` on a word
    boundary server-side — nothing is re-cut here, because the clamp decides how
    much of it is seen.

    It goes LAST on purpose. The deck is the sentence an editor wrote to sell
    the piece, so it leads; the body is what continues once the summary runs
    out, which is the order a reader expects.
  */
  const body = (article.content ?? []).map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean);
  if (body.length) {
    const alreadySaid = summary.join(' ').toLowerCase();
    for (const paragraph of body) {
      if (!alreadySaid.includes(paragraph.toLowerCase().slice(0, 60))) summary.push(paragraph);
    }
  }

  return summary.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * How many lines of text fit the space the layout actually left, measured.
 *
 * THE PROBLEM THIS SOLVES. The featured card is as tall as the column of
 * cards beside it, and that column's height is editorial: it depends on how
 * many articles the Builder selected. The deck was clamped to a fixed
 * `lg:line-clamp-6`, so on a tall row the card ran out of text long before it
 * ran out of height and the remainder showed as a blank band under the byline.
 * A fixed clamp cannot answer a question whose answer changes with the data.
 *
 * WHY MEASUREMENT RATHER THAN CSS. `-webkit-line-clamp` takes a number, not a
 * height, so no stylesheet can express "as many lines as fit". The number is
 * computed here from two things the browser already knows: the height flexbox
 * handed the text box, and the paragraph's own resolved `line-height`.
 *
 * WHY THIS CANNOT FEED BACK ON ITSELF. The observed element is the WRAPPER,
 * whose height comes from `flex-grow` and is therefore independent of how much
 * text the clamp lets through; the clamp is applied to the paragraph INSIDE it,
 * under `overflow-hidden`. Changing the clamp cannot change what is measured,
 * so the observer settles after one pass.
 *
 * Returns `undefined` below `lg`, where the stacked card has no leftover height
 * to fill and the CSS clamp should govern unchanged. `undefined` is also the
 * server-rendered value, so the markup hydrates with the CSS clamp and the
 * measured one replaces it on the client — no mismatch, and no layout jump
 * beyond the lines that appear.
 */
function useFittedClamp(
  boxRef: React.RefObject<HTMLElement | null>,
  textRef: React.RefObject<HTMLElement | null>,
  minLines: number,
  deps: ReadonlyArray<unknown>,
): number | undefined {
  const [lines, setLines] = useState<number | undefined>(undefined);

  // Layout effect: the clamp lands in the same frame as the measurement, so the
  // reader never sees the un-clamped paragraph flash at full length.
  useLayoutEffect(() => {
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text || typeof window === 'undefined') return;

    const measure = () => {
      if (!window.matchMedia('(min-width: 1024px)').matches) {
        setLines(undefined);
        return;
      }
      const lineHeight = parseFloat(window.getComputedStyle(text).lineHeight);
      if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;

      const available = box.clientHeight;
      if (available <= 0) return;

      // A hair of tolerance: a fractional line-height can otherwise lose the
      // last line to a rounding error of a fraction of a pixel.
      const fits = Math.floor((available + 1) / lineHeight);
      setLines((previous) => {
        const next = Math.max(minLines, fits);
        return previous === next ? previous : next;
      });
    };

    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(box);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return lines;
}

export interface FeaturedWithSidebarProps {
  /** The large card. Nothing renders when this is absent. */
  featured: Article | null | undefined;
  /**
   * The sidebar column, in order.
   *
   * The CALLER is responsible for having removed `featured` from this list.
   * Keeping the two as separate props, rather than passing one list and
   * slicing here, is what makes "the featured article never repeats in the
   * sidebar" a property of the type rather than of a line of code.
   */
  related: readonly Article[];
  /**
   * Extra dependencies that change the row's height and so require the lead
   * clamp to be re-measured — a consumer's filter tab, for instance.
   */
  measureDeps?: ReadonlyArray<unknown>;
  /**
   * Shown in place of the sidebar when `related` is empty.
   *
   * Omitted renders NOTHING: the featured card then simply spans its seven
   * columns beside empty space, which is the right outcome for a section that
   * has one article and no story to tell about why. `LatestCoverage` passes a
   * note because its sidebar can empty from a filter the reader just clicked,
   * and silence there would read as a bug.
   */
  emptyRelatedNote?: React.ReactNode;
  /** Label on the featured card's read affordance. */
  featuredCtaLabel?: string;
}

export const FeaturedWithSidebar: React.FC<FeaturedWithSidebarProps> = ({
  featured,
  related,
  measureDeps = [],
  emptyRelatedNote,
  featuredCtaLabel = 'Read Full Story',
}) => {
  const deckBoxRef = useRef<HTMLDivElement | null>(null);
  const deckTextRef = useRef<HTMLParagraphElement | null>(null);
  /*
    Re-measured whenever anything that can change the row's height changes: a
    different featured story, a different NUMBER of cards in the column beside
    it, the viewport, and whatever else the consumer declares.
  */
  const deckLines = useFittedClamp(deckBoxRef, deckTextRef, 3, [
    featured?.id,
    related.length,
    ...measureDeps,
  ]);
  const lead = featured ? featuredLeadText(featured) : '';

  if (!featured) return null;

  return (
    /*
      Magazine Grid: Featured Hero Story + Standard Card List.

      Stage 07 (UI-01). The row used to be `items-start`, so the featured
      card was only ever as tall as its own content while the stacked column
      beside it grew with every card it held. The result was a short card
      next to a tall list, read as "excessive unused space" — the excerpt was
      never truncated, there was simply nothing filling the rest of the row.

      `lg:items-stretch` lets the featured card take the row's full height
      and `lg:h-full` + a column flex layout distribute that height: the
      image keeps its aspect ratio, the text block takes the slack, and the
      byline sits on the bottom edge via `mt-auto`. Both constraints are
      `lg:`-scoped so the single-column mobile layout keeps its natural
      height and inherits none of it.
    */
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start lg:items-stretch">
      {/* Featured Editorial Card (Col 1-7) */}
      {/*
        SPEED-02 (BUG-01) — `<article>` keeps the ARTICLE semantics, and
        ONE `<Link>` inside it does the navigating.

        The element carries no `role="link"`, `tabIndex` or key handler:
        `<article role="link">` is the invalid combination both PageSpeed
        reports flagged, and the accessibility tree it produced is what failed
        Agentic Browsing. The anchor is the only focusable thing in the card, so
        there is exactly one tab stop, and it is a real link, so Enter works
        natively and Ctrl/middle-click open a new tab.

        `group` sits on the <article> so every `group-hover:` rule inside still
        fires, and the visual classes sit on the anchor so the card looks and
        hovers identically. `aria-label` is on the anchor, which keeps the
        accessible name exactly the headline rather than the card's whole text.
      */}
      <article className="lg:col-span-7 lg:h-full group">
        <Link
          href={articleUrl(featured)}
          aria-label={featured.title}
          className="h-full flex flex-col bg-white p-6 sm:p-8 border border-stone-300 rounded-sm shadow-sm hover:shadow-md transition-shadow cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5E3C] focus-visible:ring-offset-2"
        >
          {/*
            THE PHOTOGRAPH IS SHOWN WHOLE. It does not absorb height.

            Stage 06-R made this box `lg:flex-1` with `lg:aspect-auto`, so it
            took the row's leftover height and the figure stretched with it. The
            `<img>` is `object-cover`, so every pixel of extra height came out
            of the picture: hero images are authored at 1600x900, the box
            drifted anywhere between 16:10 and far taller, and the difference
            was cropped off the top and bottom. Raising the bound only changed
            how MUCH was cropped.

            A fixed `aspect-[16/9]` matches the authored ratio exactly, at every
            width, so `object-cover` has nothing to trim and the frame the
            editor chose is the frame the reader sees. `shrink-0` keeps it out
            of the flex negotiation entirely.

            Leftover height is the text's to fill — see `featuredLeadText`.

            One guard carried forward: this wrapper stays a BLOCK, never `flex`.
            Making it a flex container previously let the figure establish its
            own intrinsic width and produced horizontal overflow at 360, 390,
            768 and 1024px.
          */}
          <div className="mb-4 overflow-hidden rounded-sm w-full shrink-0">
            {/*
              SPEED-01 — the candidates and the intrinsic size are both
              advertised, so the browser takes the `md` WebP for a half-row box
              instead of a multi-megabyte JPEG and has the ratio up front.

              ALT text comes from the resolved chain, not the headline —
              `lib/media/imageMeta.ts` owns that rule.
            */}
            <ImageWithCredit
              src={featured.heroImage}
              alt={featured.heroImageAlt ?? featured.imageAltText ?? featured.title}
              credit={featured.imageCredit}
              srcSet={featured.heroImageSrcSet}
              sizes={IMAGE_SIZES.feature}
              width={featured.heroImageWidth}
              height={featured.heroImageHeight}
              aspectRatioClass="aspect-[16/9]"
            />
          </div>

          {/*
            THE TEXT absorbs the row's leftover height.

            The order this arrived at matters, because the two obvious
            arrangements both fail:

              - only the photograph grows: it is `object-cover`, so every
                extra pixel of height is cropped off a 1600x900 original.
                The gap closes by damaging the picture.
              - the text grows while `deck` and `excerpt` are its only
                source: about five lines of material for a dozen lines of
                room, so the blank band simply moves above the byline. A
                clamp LIMITS text; it cannot produce any.

            So the photograph keeps its authored ratio and sits out the flex
            negotiation, and this block grows — with enough text behind it to be
            worth growing, from the bounded body lead the resolver attaches to
            the slots that use this layout. `useFittedClamp` then shows exactly
            as many lines as the height allows.

            `lg:min-h-0` is what lets the measured box inside be shorter than
            its own content; without it the paragraph would push the card taller
            instead of being clipped to fit.
          */}
          <div className="shrink-0 lg:grow lg:min-h-0 lg:flex lg:flex-col">
            <div className="flex items-center gap-2 text-xs font-sans text-ink-muted mb-2">
              <span className="font-semibold text-[#8B5E3C] uppercase tracking-wider">
                {featured.category}
              </span>
              <span aria-hidden="true">&middot;</span>
              <span>{featured.readTime}</span>
              <span aria-hidden="true">&middot;</span>
              <span>{featured.publishedAt}</span>
            </div>

            <h3 className="text-xl sm:text-2xl font-serif font-bold text-[#0F1115] group-hover:text-[#8B5E3C] transition-colors leading-snug text-balance">
              {featured.title}
            </h3>

            {/*
              The lead text fills whatever height the row leaves over.

              The wrapper is what grows and what is measured; the paragraph
              inside is what gets clipped. `line-clamp-4` is the base — it
              supplies the `-webkit-box` display, orientation and overflow
              that `-webkit-line-clamp` needs, and it is what mobile and the
              server-rendered markup use. The inline `WebkitLineClamp` then
              overrides only the NUMBER, once the client has measured.

              So a short row still reads as the design always did, and a tall
              one — five or six cards in the column beside it — simply shows
              more of the same text instead of a blank band.
            */}
            {lead && (
              <div ref={deckBoxRef} className="mt-3 lg:grow lg:min-h-0 overflow-hidden">
                <p
                  ref={deckTextRef}
                  style={deckLines ? { WebkitLineClamp: deckLines } : undefined}
                  className="text-sm sm:text-base text-stone-700 font-sans leading-relaxed line-clamp-4 lg:line-clamp-6"
                >
                  {lead}
                </p>
              </div>
            )}
          </div>

          {/*
            Pinned to the card's bottom edge. Without `mt-auto` any height
            the blocks above failed to claim collected BELOW the byline —
            which is exactly where the reported blank band sat. It is now
            claimed above, by the text; `mt-auto` guarantees that whatever
            remains in an edge case stays above this rule rather than under
            it, so the card always ends on its byline.
          */}
          <div className="mt-6 lg:mt-auto pt-4 border-t border-stone-200 flex items-center justify-between text-xs font-sans shrink-0">
            <span className="font-semibold text-stone-900">By {featured.author.name}</span>
            <span className="text-[#8B5E3C] font-semibold group-hover:translate-x-1 transition-transform inline-flex items-center gap-1">
              {featuredCtaLabel} &rarr;
            </span>
          </div>
        </Link>
      </article>

      {/* Standard Article Cards (Col 8-12) */}
      {(related.length > 0 || emptyRelatedNote) && (
        <div className="lg:col-span-5 flex flex-col gap-5">
          {related.map((story) => (
            /* Same correction as the featured card above. */
            <article key={story.id} className="group">
              <Link
                href={articleUrl(story)}
                aria-label={story.title}
                className="bg-white p-5 border border-stone-300 rounded-sm hover:border-[#8B5E3C] transition-colors cursor-pointer flex flex-col sm:flex-row lg:flex-col gap-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5E3C] focus-visible:ring-offset-2"
              >
                <div className="flex-1">
                  <div className="flex items-center gap-2 text-[11px] font-sans text-ink-muted mb-1.5">
                    <span className="font-semibold text-[#8B5E3C] uppercase tracking-wider">
                      {story.category}
                    </span>
                    <span aria-hidden="true">&middot;</span>
                    <span>{story.readTime}</span>
                    <span aria-hidden="true">&middot;</span>
                    <span>{story.publishedAt}</span>
                  </div>

                  <h4 className="text-base font-serif font-semibold text-[#0F1115] group-hover:text-[#8B5E3C] transition-colors leading-snug">
                    {story.title}
                  </h4>

                  <p className="mt-1.5 text-xs text-stone-600 font-sans line-clamp-2 leading-relaxed">
                    {story.deck}
                  </p>
                </div>

                <div className="pt-2 border-t border-stone-100 flex items-center justify-between text-[11px] font-sans text-ink-muted">
                  <span>{story.author.name}</span>
                  <span className="text-[#8B5E3C] font-medium group-hover:translate-x-1 transition-transform">
                    Read &rarr;
                  </span>
                </div>
              </Link>
            </article>
          ))}

          {related.length === 0 && emptyRelatedNote && (
            <div className="p-8 bg-white border border-stone-300 text-center text-xs text-ink-muted font-sans">
              {emptyRelatedNote}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
