import React from 'react';
import Link from 'next/link';
import { ContentBlock, Article } from '../../types';
import { ImageWithCredit } from '../ImageWithCredit';
import { safeHref } from '../../lib/url';
import { InlineText } from './InlineText';
import { alignmentClass } from '../../lib/content/articleBlockStyle';
import { videoEmbedUrl, videoWatchUrl, VIDEO_PROVIDER_LABEL } from '../../lib/content/articleEmbeds';
import { completeFaqItems } from '../../lib/content/articleFaq';
import { FaqAccordionRows } from '../FaqAccordion';
import { CtaGroup } from '../ui/CtaButton';
import type { Cta, CtaAlignment } from '../../lib/content/ctaSchema';
import { GlobalBlockShell, type PublicGlobalBlock } from '../public/GlobalBlockRenderer';

interface ArticleBodyProps {
  article: Article;
  className?: string;
  /**
   * GB-02.05 — Global Blocks referenced by this body, ALREADY RESOLVED.
   *
   * The renderer never queries. The page resolves every `globalBlockRef` on it
   * in one batched lookup and hands the results down, which is what keeps a
   * page with six references at one query instead of six. An id missing from
   * the map renders nothing at all.
   */
  resolvedBlocks?: ReadonlyMap<string, PublicGlobalBlock>;
  /**
   * MON-01-PRO (mid-article) — a block to draw INSIDE the body, and the index
   * to draw it before.
   *
   * Both or neither: an index with no node and a node with no index are the two
   * states this must not have, so they arrive as one object. The index is
   * computed by `midInsertIndex` from these same blocks, and a `null` from that
   * function means "this article has no middle" — in which case the caller
   * passes nothing and the body renders exactly as it did before.
   */
  midInsert?: { index: number; node: React.ReactNode } | null;
}

export const ArticleBody: React.FC<ArticleBodyProps> = ({ article, className = '', resolvedBlocks, midInsert }) => {
  const blocks = article.structuredBody;

  // Fallback to classic content paragraphs if no structuredBody exists
  if (!blocks || blocks.length === 0) {
    return (
      <div className={`space-y-6 text-stone-800 font-sans text-base sm:text-lg leading-[1.8] ${className}`}>
        {article.content.map((p, idx) => (
          <p key={idx} className={idx === 0 ? 'drop-cap text-stone-900' : ''}>
            {p}
          </p>
        ))}
      </div>
    );
  }

  return <ArticleBlocks blocks={blocks} className={className} resolvedBlocks={resolvedBlocks} midInsert={midInsert} />;
};

/** The article column's prose rhythm — the default, and the only one before GB-02. */
export const ARTICLE_PROSE_CLASS = 'space-y-7 text-stone-800 font-sans text-base sm:text-lg leading-[1.8]';

export interface ArticleBlocksProps {
  blocks: ContentBlock[];
  className?: string;
  /**
   * REPLACES the article prose rhythm instead of adding to it.
   *
   * A promotional plate is not an article column, and appending a second
   * `space-y-*` and a second `text-*` leaves two conflicting utilities on one
   * element whose winner depends on CSS source order rather than on class
   * order — which is a coin flip, not a layout. A caller that wants a different
   * rhythm replaces the base rather than fighting it.
   */
  baseClassName?: string;
  resolvedBlocks?: ReadonlyMap<string, PublicGlobalBlock>;
  /** See `ArticleBodyProps.midInsert`. */
  midInsert?: { index: number; node: React.ReactNode } | null;
}

/**
 * GB-02 — THE block renderer, extracted so a Global Block body draws through
 * exactly the same code an article body does.
 *
 * It was the inside of `ArticleBody` and is unchanged apart from two new cases.
 * Extracting it is what let `GlobalBlockBody` exist without being a second
 * implementation of headings, lists, tables, callouts and images — a second
 * renderer is how two surfaces come to disagree about what a quote looks like,
 * and GB-01 found the project already carrying four different buttons for
 * exactly that reason.
 */
export const ArticleBlocks: React.FC<ArticleBlocksProps> = ({
  blocks, className = '', baseClassName = ARTICLE_PROSE_CLASS, resolvedBlocks, midInsert,
}) => {
  /**
   * MON-01-PRO — the mid-content block is SPLICED BETWEEN two rendered blocks.
   *
   * Splicing the rendered list rather than rendering a wrapper around each
   * block is what guarantees the requirement's "insert only at safe
   * content-block boundaries": there is no code path by which the node can end
   * up inside a paragraph, a table, a list or a figure, because it is a sibling
   * of them in the same flow container. The bounds check is belt and braces —
   * `midInsertIndex` already refuses the first and last positions — and it is
   * here as well so a caller that computes an index some other way still cannot
   * put a promotion above the first sentence.
   */
  const children: React.ReactNode[] = blocks.map((block, index) => {
        switch (block.type) {
          case 'heading': {
            /*
              h2-h4. The level is the stored one, so the published outline is
              the one the author built: promoting an h4 to an h3 to "tidy" the
              hierarchy would silently change the document outline a screen
              reader and a search engine both navigate by.
            */
            const HeadingTag = block.level === 4 ? 'h4' : block.level === 3 ? 'h3' : 'h2';
            const sizeClass =
              block.level === 2
                ? 'text-2xl sm:text-3xl font-bold mt-10 mb-4 pt-4 border-t border-stone-200'
                : block.level === 3
                  ? 'text-xl sm:text-2xl font-semibold mt-8 mb-3'
                  : 'text-lg sm:text-xl font-semibold mt-6 mb-2 text-[#8B5E3C]';

            return (
              <HeadingTag
                key={index}
                id={block.id}
                className={`font-serif text-[#0F1115] scroll-mt-24 ${sizeClass} ${alignmentClass(block.align)}`}
              >
                <InlineText text={block.text} runs={block.runs} />
              </HeadingTag>
            );
          }

          case 'paragraph': {
            return (
              <p
                key={index}
                /*
                  `alignmentClass` returns '' for the default, so an unaligned
                  paragraph's markup is exactly what it was before alignment
                  existed — no class to override the stylesheet by accident.
                */
                className={`${block.isDropCap ? 'drop-cap text-stone-950' : 'text-stone-800'} ${alignmentClass(block.align)}`}
              >
                <InlineText text={block.text} runs={block.runs} />
              </p>
            );
          }

          case 'quote': {
            return (
              <blockquote
                key={index}
                className="my-8 py-6 px-6 sm:px-10 border-y border-stone-300 bg-white/70 text-center"
              >
                <p className="font-serif italic text-xl sm:text-2xl text-[#0F1115] leading-relaxed">
                  &ldquo;<InlineText text={block.quote} runs={block.quoteRuns} />&rdquo;
                </p>
                <cite className="block mt-3 text-xs uppercase tracking-widest font-sans font-semibold text-[#8B5E3C]">
                  &mdash; {block.attribution} {block.role ? `(${block.role})` : ''}
                </cite>
              </blockquote>
            );
          }

          case 'list': {
            /*
              A CHECKLIST IS NOT A FORM.

              The published article is a static document, so the boxes are
              presentational: a disabled checkbox input would be announced as an
              interactive control a reader cannot use, and an enabled one would
              invite a click that saves nothing. Instead each item carries a
              glyph that is hidden from assistive technology and a visually
              hidden word that states the state in prose — so a screen reader
              hears "Done: book the venue" rather than "checkbox, checked".
            */
            if (block.checklist) {
              return (
                <ul key={index} className="my-4 space-y-2 list-none pl-0 text-base">
                  {block.items.map((item, i) => {
                    const done = block.checked?.[i] === true;
                    return (
                      <li key={i} className="flex items-start gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`mt-[0.35rem] shrink-0 w-4 h-4 flex items-center justify-center text-[11px] font-bold border rounded-xs ${
                            done
                              ? 'bg-[#0F1115] text-[#D4A757] border-[#0F1115]'
                              : 'bg-white text-transparent border-stone-400'
                          }`}
                        >
                          ✓
                        </span>
                        <span className={done ? 'text-stone-500' : 'text-stone-800'}>
                          <span className="sr-only">{done ? 'Done: ' : 'Not done: '}</span>
                          <InlineText text={item} runs={block.itemRuns?.[i] ?? null} />
                        </span>
                      </li>
                    );
                  })}
                </ul>
              );
            }

            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag
                key={index}
                className={`my-4 space-y-2 pl-6 text-base ${
                  block.ordered ? 'list-decimal' : 'list-disc marker:text-[#D4A757]'
                }`}
              >
                {block.items.map((item, i) => (
                  <li key={i} className="pl-1">
                    {/* `itemRuns` is positional and sparse: index i may be
                        absent or null, which means "this item has no inline
                        formatting". That keeps a list where only one item is
                        formatted from having to store runs for all of them. */}
                    <InlineText text={item} runs={block.itemRuns?.[i] ?? null} />
                  </li>
                ))}
              </ListTag>
            );
          }

          case 'table': {
            return (
              <div key={index} className="my-8 overflow-x-auto border border-stone-300 rounded-sm bg-white">
                {block.caption && (
                  <div className="p-3 bg-[#F7F3EA] text-xs font-semibold uppercase tracking-wider text-stone-700 border-b border-stone-200 font-sans">
                    {block.caption}
                  </div>
                )}
                <table className="w-full text-left text-xs sm:text-sm font-sans border-collapse">
                  <thead>
                    <tr className="bg-stone-100 border-b border-stone-200">
                      {block.headers.map((h, i) => (
                        <th key={i} style={{ textAlign: block.columnAlign?.[i] ?? 'left' }} className="py-2.5 px-4 font-bold text-stone-900 uppercase tracking-wider text-[11px]">
                          <InlineText text={h} runs={block.headerRuns?.[i] ?? null} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200">
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-stone-50/80 transition-colors">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} style={{ textAlign: block.columnAlign?.[cIdx] ?? 'left' }} className="py-2.5 px-4 text-stone-700">
                            <InlineText text={cell} runs={block.cellRuns?.[rIdx]?.[cIdx] ?? null} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }

          case 'callout': {
            const variantClasses = {
              takeaway: 'bg-white border-[#D4A757] text-stone-900',
              info: 'bg-[#F7F3EA] border-[#8B5E3C] text-stone-900',
              warning: 'bg-amber-50 border-amber-500 text-amber-950',
              curator: 'bg-stone-100 border-stone-400 text-stone-900',
            }[block.variant || 'info'];

            return (
              <aside
                key={index}
                className={`my-6 p-5 border-l-4 rounded-sm shadow-2xs font-sans text-sm sm:text-base leading-relaxed ${variantClasses}`}
              >
                {block.title && (
                  /* Full-project audit — accessibility fix (heading hierarchy).
                     A callout sits between the article's `h2` body sections, so
                     an `h4` title skipped a level (h2 -> h4). `h3` is the
                     correct level for a block nested under a body section.
                     Visual size is set by the classes, not the tag. */
                  <h3 className="text-xs uppercase tracking-widest font-bold mb-1.5 text-[#8B5E3C]">
                    {block.title}
                  </h3>
                )}
                <p><InlineText text={block.text} runs={block.runs} /></p>
              </aside>
            );
          }

          case 'image': {
            return (
              <div key={index} className="my-8">
                <ImageWithCredit
                  src={block.src}
                  alt={block.alt}
                  caption={block.caption}
                  credit={block.credit}
                />
              </div>
            );
          }

          case 'sourceLink': {
            return (
              <div key={index} className="my-4 p-3 bg-white border border-stone-200 rounded-sm text-xs font-sans flex items-center justify-between">
                <div>
                  <span className="font-semibold text-stone-900">{block.title}</span>
                  {block.publisher && <span className="text-stone-500 ml-2">&middot; {block.publisher}</span>}
                </div>
                <a
                  href={safeHref(block.url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#8B5E3C] hover:underline font-semibold"
                >
                  Verify Source &rarr;
                </a>
              </div>
            );
          }

          case 'disclosure': {
            return (
              <div
                key={index}
                className="my-6 p-3.5 bg-stone-100 border border-stone-200 rounded-sm text-xs font-sans text-stone-600 italic"
              >
                {block.text}
              </div>
            );
          }

          /**
           * GB-02.04 — a row of CTA buttons inside the article body.
           *
           * Drawn by the shared `CtaGroup`, so an article's buttons and a
           * Global Block's buttons are the same component with the same
           * focus ring, the same `rel` policy and the same URL re-check.
           *
           * `not-prose`-style isolation is unnecessary: the group is a flex
           * row of anchors and inherits nothing from the prose rhythm that
           * would move it.
           */
          case 'ctaGroup': {
            const buttons = (block as { buttons?: Cta[] }).buttons ?? [];
            if (buttons.length === 0) return null;
            return (
              <CtaGroup
                key={index}
                buttons={buttons}
                align={(block as { align?: CtaAlignment }).align ?? 'left'}
                fullWidth={(block as { fullWidth?: boolean }).fullWidth === true}
                className="my-2"
              />
            );
          }

          /**
           * GB-02.05 — a reference to a centrally managed Global Block.
           *
           * Resolution happened upstream, in one batch. An id with no entry
           * here is one that is missing, unpublished, disabled, archived or
           * outside its schedule — and in every one of those cases the right
           * public output is NOTHING. No id, no placeholder, no error: a
           * reader sees a slightly shorter article, and the administrator sees
           * the problem in the Global Blocks usage panel, which is where it can
           * actually be fixed.
           */
          case 'globalBlockRef': {
            const id = (block as { blockId?: string }).blockId;
            const resolved = id ? resolvedBlocks?.get(id) : undefined;
            if (!resolved) return null;
            return (
              <div key={index} className="my-8 -mx-4 sm:-mx-6">
                <GlobalBlockShell block={resolved} />
              </div>
            );
          }

          case 'divider': {
            return <hr key={index} className="my-8 border-t border-stone-300" />;
          }

          case 'faq': {
            /*
              COLLAPSED BY DEFAULT, SHARED WITH EVERY OTHER QUESTION SET.

              This used to be a `dl` with every question and answer permanently
              open. It was the correct markup for a published pairing and the
              wrong reading experience: an article with eight questions ended
              with a screen and a half of answers nobody had asked to read, and
              the questions themselves — the part a reader scans — were buried
              among them.

              `FaqAccordionRows` is now the one accordion the site has, shared
              with the entity pages and the Visual Builder's FAQ region. It
              keeps the browser's own disclosure semantics (so the pairing is
              still announced, and still not a heading that would appear in the
              article outline beside real sections) while collapsing the
              answers. Every answer stays in the server-rendered HTML, which is
              what lets the FAQPage markup keep describing content that is
              really there.
            */
            /*
              ONLY COMPLETE PAIRS ARE DRAWN, and `completeFaqItems` is the same
              call the FAQPage structured data uses. A question with an empty
              answer under it reads as broken to a reader AND is invalid as
              markup, so it must reach neither — and the only way to guarantee
              the page and the markup agree is for both to ask one function.
            */
            const faqItems = completeFaqItems(block);
            if (faqItems.length === 0) return null;
            return (
              <section key={index} className="my-8" aria-label={block.title || 'Questions and answers'}>
                {block.title && (
                  /*
                    h2, NOT h3.

                    A question set is a top-level section of the article, a
                    sibling of the body's own h2 headings — not something nested
                    inside one. As an h3 it skipped a level on any article whose
                    body has no h2 (h1 → h3), which is a real barrier: a screen
                    reader user navigating by heading level is told there is a
                    missing level of structure that does not exist.

                    Caught by the accessibility suite's heading-order check, and
                    only ever visible on an article that HAS a question set —
                    which is why it took a run with one seeded in to surface.
                  */
                  <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#0F1115] mb-3">
                    {block.title}
                  </h2>
                )}
                {/*
                  The group is named by the block's position in the body, so an
                  article carrying two question sets gets two independent
                  accordions — opening a question in the second does not close
                  one in the first — and the panel ids stay unique across both.
                */}
                <FaqAccordionRows
                  group={`article-${index}`}
                  rows={faqItems.map((item, i) => ({
                    key: `${i}`,
                    question: item.question,
                    answer: <InlineText text={item.answer} runs={item.answerRuns} />,
                  }))}
                />
              </section>
            );
          }

          case 'footnotes': {
            /*
              Numbered by position with an `ol`, so the browser owns the
              numbering. The author places the matching marker in the prose
              with the superscript mark; there is no automatic link between the
              two, and pretending otherwise with a guessed anchor would send a
              reader to the wrong note.
            */
            return (
              <section key={index} className="my-8 pt-4 border-t border-stone-300" aria-label={block.title || 'Notes'}>
                {/* h2 for the same reason as the question set above: the notes
                    are a section of the article, not a sub-part of one. */}
                <h2 className="font-mono text-[11px] uppercase tracking-widest text-stone-600 mb-2">
                  {block.title || 'Notes'}
                </h2>
                <ol className="list-decimal pl-5 space-y-1.5 text-sm text-stone-700">
                  {block.items.map((item, i) => (
                    <li key={i}>
                      <InlineText text={item.text} runs={item.runs} />
                    </li>
                  ))}
                </ol>
              </section>
            );
          }

          case 'gallery': {
            // Same reasoning as an unfilled video: an empty gallery is a block
            // the author has not finished, not a gallery of nothing.
            if (block.images.length === 0) return null;
            const isRow = block.layout === 'row';
            return (
              <figure key={index} className="my-8">
                <div
                  className={
                    isRow
                      // A row scrolls rather than squeezing: six photographs
                      // crushed to thumbnail width show a reader nothing.
                      ? 'flex gap-3 overflow-x-auto pb-2 snap-x'
                      : 'grid grid-cols-1 sm:grid-cols-2 gap-3'
                  }
                >
                  {block.images.map((img, i) => (
                    <div key={i} className={isRow ? 'min-w-[16rem] snap-start' : ''}>
                      {/*
                        Each image keeps its own alt text, caption and credit:
                        a reader using a screen reader meets them one at a
                        time, and a single caption for the set tells them
                        nothing about any individual photograph.
                      */}
                      <ImageWithCredit
                        src={img.src}
                        alt={img.alt}
                        caption={img.caption}
                        credit={img.credit}
                      />
                    </div>
                  ))}
                </div>
                {block.caption && (
                  <figcaption className="mt-2 text-xs font-sans text-stone-500">{block.caption}</figcaption>
                )}
              </figure>
            );
          }

          case 'video': {
            /*
              THE EMBED URL IS BUILT HERE, FROM A CLOSED PROVIDER LIST.

              `videoEmbedUrl` returns null for anything it does not recognise,
              and this is checked at RENDER time as well as on save — storage
              is validated, but a renderer that trusts its input is one bad
              import or one direct database edit away from putting an arbitrary
              origin in an iframe. An unrecognised reference costs the reader
              one video, not the page.
            */
            // An empty id means the block was inserted and not yet filled in;
            // drawing a "could not be displayed" note for the author's own
            // unfinished work would be wrong, so it renders nothing.
            if (!block.videoId) return null;
            const embed = videoEmbedUrl(block.provider, block.videoId);
            if (!embed) {
              return (
                <div key={index} className="my-6 p-3 border border-dashed border-stone-300 rounded-sm text-xs font-sans text-stone-500">
                  This video could not be displayed.
                </div>
              );
            }
            const watch = videoWatchUrl(block.provider, block.videoId);
            return (
              <figure key={index} className="my-8">
                <div className="relative w-full aspect-video bg-stone-900 rounded-sm overflow-hidden">
                  <iframe
                    src={embed}
                    // A frame with no accessible name is announced as "frame",
                    // which is why the schema requires a title.
                    title={block.title}
                    loading="lazy"
                    allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                    // The embed is third-party content: it gets no access to
                    // this page's origin beyond what playback needs.
                    sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
                    referrerPolicy="strict-origin-when-cross-origin"
                    className="absolute inset-0 w-full h-full border-0"
                  />
                </div>
                <figcaption className="mt-2 text-xs font-sans text-stone-500">
                  {block.caption || block.title}
                  {watch && (
                    <>
                      {' '}
                      <a
                        href={watch}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#8B5E3C] hover:underline"
                      >
                        Watch on {VIDEO_PROVIDER_LABEL[block.provider]}
                      </a>
                    </>
                  )}
                </figcaption>
              </figure>
            );
          }

          default:
            return null;
        }
  });

  if (midInsert && midInsert.index > 0 && midInsert.index < children.length) {
    children.splice(midInsert.index, 0, midInsert.node);
  }

  return <div className={`${baseClassName} ${className}`.trim()}>{children}</div>;
};
