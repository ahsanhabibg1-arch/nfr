import React from 'react';
import Link from 'next/link';
import { Article, ContentBlock } from '../types';
import { ArticleHeader } from '../components/editorial/ArticleHeader';
import { ArticleBody } from '../components/editorial/ArticleBody';
import { TableOfContents, TOCItem } from '../components/editorial/TableOfContents';
import { AuthorBio } from '../components/editorial/AuthorBio';
import { SourceList } from '../components/editorial/SourceList';
import { DisclosureBanner } from '../components/editorial/DisclosureBanner';
import { categoryArchiveSlug, categoryArchiveUrl } from '../config/routes';
import { getActiveBlocksForPlacement, getActiveMidArticleBlock, resolveGlobalBlockRefs } from '../lib/cms/globalBlockService';
import { GlobalBlockRenderer, GlobalBlockShell } from '../components/public/GlobalBlockRenderer';
import { midInsertIndex } from '../lib/content/articleMidInsert';
import { collectGlobalBlockRefIds } from '../lib/cms/globalBlockRefs';
import { resolveArticleTemplateSlots } from '../lib/cms/detailTemplateData';
import { ArticleAppendageSlots } from './ArticleAppendageSlots';

export async function ArticleView({ article, draft }: { article: Article; draft?: boolean }) {
  /**
   * GB-02 — everything this page needs from the Global Blocks module, fetched
   * in ONE parallel batch.
   *
   * `resolveGlobalBlockRefs` takes every id the body references and returns
   * them in a single query, so an article with six references costs one lookup
   * rather than six. The renderer is then handed the resolved map and never
   * touches the database itself (GB-02.11).
   */
  const [appendageSlots, articleTopBlocks, articleEndBlocks, resolvedBlocks, midBlock] = await Promise.all([
    resolveArticleTemplateSlots(article.id, { draft }),
    getActiveBlocksForPlacement('article-top', article.id),
    getActiveBlocksForPlacement('article-end', article.id),
    resolveGlobalBlockRefs(collectGlobalBlockRefIds(article.structuredBody)),
    /*
      MON-01-PRO (mid-article) — ONE block for the middle of the text, fetched
      in the SAME parallel batch as the other three placements. It is a fifth
      member of an existing `Promise.all`, so an article with a mid-content
      promotion costs no extra round trip.
    */
    getActiveMidArticleBlock(article.id),
  ]);

  /**
   * GB-02.05 — THE DUPLICATE PRECEDENCE RULE, applied here.
   *
   * A block can reach one article two ways: inserted explicitly in the body,
   * and assigned to this article through a placement. Rendering both would show
   * the same promotional plate twice on one page.
   *
   * THE EXPLICIT IN-BODY POSITION WINS. An author who placed a block between
   * two paragraphs chose that position deliberately; a placement is a standing
   * instruction about a page family. So any block already drawn inside the body
   * is suppressed in the before/after placements, never the other way round.
   */
  const inBodyIds = new Set([...resolvedBlocks.keys()]);

  /**
   * MON-01-PRO (mid-article) — resolve the operator's instruction to a position
   * in THIS article, and accept that there may not be one.
   *
   * `midInsertIndex` returns null for an article too short to have a middle, for
   * a paragraph count the article does not reach, and for a section count past
   * its last heading. Null means the placement is skipped silently, which is
   * the required behaviour: a promotion that cannot be placed safely is not
   * placed at all, and a reader sees an ordinary article.
   *
   * THE PRECEDENCE RULE APPLIES HERE TOO. A block the author inserted into the
   * body by reference wins over the standing placement, exactly as it does for
   * the before/after slots, so the same promotional card cannot appear twice in
   * one piece.
   */
  const midIndex = midBlock && !inBodyIds.has(midBlock.id)
    ? midInsertIndex(article.structuredBody ?? [], midBlock.insert)
    : null;
  const midInsert = midBlock && midIndex !== null
    ? {
      index: midIndex,
      node: (
        <div key={`mid-${midBlock.id}`} className="my-9 not-prose">
          <GlobalBlockShell block={midBlock} inline />
        </div>
      ),
    }
    : null;

  /*
    THE CONTENTS LIST IS h2 AND h3 ONLY.

    Body headings can now go to h4. An h4 is a sub-point inside an h3 section,
    and listing every one of them turns a navigation aid into a second copy of
    the article — so h4 headings are rendered (and remain anchor targets) but
    are not listed. The narrowing is checked rather than asserted: an earlier
    version claimed `level: 2 | 3` in the predicate, which stopped being true
    the moment h4 existed.
  */
  const tocItems: TOCItem[] = (article.structuredBody || [])
    .filter(
      (block): block is Extract<ContentBlock, { type: 'heading' }> =>
        block.type === 'heading',
    )
    .filter((block) => block.level === 2 || block.level === 3)
    .map((block) => ({
      id: block.id || block.text.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      text: block.text,
      level: block.level === 3 ? 3 : 2,
    }));

  return (
    <div className="w-full bg-[#F7F3EA] text-[#0F1115] py-8 sm:py-12">
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
        {/*
          GB-02.06 — blocks placed BEFORE the article content.
          `skipIds` enforces the precedence rule: a block the author inserted
          inside the body is not repeated here.
        */}
        {articleTopBlocks.length > 0 && (
          <div className="mb-8">
            <GlobalBlockRenderer blocks={articleTopBlocks} skipIds={inBodyIds} />
          </div>
        )}

        {/* Main Article Grid: Desktop Asymmetric Reading Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 xl:gap-12 items-start">
          {/* Main Reading Column */}
          <article className="lg:col-span-8 max-w-[740px]">
            <ArticleHeader article={article} />

            {/* Key Takeaways Callout (if present) */}
            {article.takeaways && article.takeaways.length > 0 && (
              <div className="my-8 p-6 bg-white border border-stone-300 rounded-sm shadow-2xs">
                <h2 className="text-xs uppercase tracking-widest font-sans font-bold text-[#8B5E3C] mb-3 flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#8B5E3C]" aria-hidden="true" />
                  Key Editorial Takeaways
                </h2>
                <ul className="space-y-2 text-sm text-stone-700 font-sans list-none p-0 m-0">
                  {article.takeaways.map((takeaway, idx) => (
                    <li key={idx} className="flex items-start gap-2.5">
                      <span className="text-[#D4A757] font-bold mt-0.5" aria-hidden="true">&bull;</span>
                      <span>{takeaway}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Mobile/Tablet Inline Table of Contents */}
            {tocItems.length > 0 && (
              <div className="lg:hidden my-6">
                <TableOfContents items={tocItems} />
              </div>
            )}

            {/* Article Body (Safe Structured Blocks) */}
            <ArticleBody article={article} className="mt-8" resolvedBlocks={resolvedBlocks} midInsert={midInsert} />

            {/* Disclosure Notice */}
            <div className="mt-10">
              <DisclosureBanner
                type={article.disclosure || 'editorial-independent'}
                customNote={article.disclosureNote}
              />
            </div>

            {/* Author Biography */}
            <div className="mt-8">
              <AuthorBio author={article.author} />
            </div>

            {/* Fact-Checked Sources & References */}
            {article.sources && article.sources.length > 0 && (
              <div className="mt-8">
                <SourceList sources={article.sources} />
              </div>
            )}
          </article>

          {/* Desktop Sidebar Rail */}
          <aside className="hidden lg:block lg:col-span-4 space-y-6">
            {tocItems.length > 0 && <TableOfContents items={tocItems} isSticky />}

            {/* Quick Department Link */}
            <div className="p-5 bg-white border border-stone-200 rounded-sm">
              <span className="text-[10px] uppercase font-mono tracking-wider text-ink-muted block mb-1">
                Department
              </span>
              <h3 className="text-sm font-serif font-bold text-stone-900 mb-1">
                {article.category}
              </h3>
              <p className="text-xs text-stone-600 font-sans mb-3 leading-relaxed">
                Explore complete championship analysis and reporting for this category.
              </p>
              <Link
                href={categoryArchiveUrl(article.categorySlug?.trim() || categoryArchiveSlug(article.category))}
                className="text-xs font-semibold text-[#8B5E3C] hover:text-stone-950 transition-colors inline-flex items-center gap-1"
              >
                View Category Archive &rarr;
              </Link>
            </div>

            {/* Editorial Advisory Box */}
            <div className="p-5 bg-[#EDE6D6]/50 border border-stone-300 rounded-sm text-xs font-sans text-stone-700">
              <strong className="block text-stone-900 font-semibold mb-1">
                Independent Editorial Standards
              </strong>
              <p className="text-[11px] leading-relaxed text-stone-600">
                NFRGuide maintains full editorial control over all championship analysis, livestock evaluations, and spectator guides.
              </p>
            </div>
          </aside>
        </div>

        {/* Global blocks placed at "End of every article" */}
        {articleEndBlocks.length > 0 && (
          <div className="mt-10">
            <GlobalBlockRenderer blocks={articleEndBlocks} skipIds={inBodyIds} />
          </div>
        )}

        {/* Configurable appendage slots (related articles, CTA) from template:article layout */}
        <ArticleAppendageSlots slots={appendageSlots} />
      </div>
    </div>
  );
}

export default ArticleView;
