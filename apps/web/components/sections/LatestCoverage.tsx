'use client';

import React, { useState, useMemo } from 'react';
import { Article } from '../../types';
import { SectionHeading } from '../SectionHeading';
import { FeaturedWithSidebar } from './FeaturedWithSidebar';
import { HomeArticleFeed } from './HomeArticleFeed';
import { type SectionCopy, copyOr } from './sectionCopy';
import { ROUTES } from '../../config/routes';
import type { SectionLayout } from '../../lib/cms/sectionRegistry';
import { sectionShell, type SectionShellInput, type CardGap } from '../../lib/cms/sectionAppearance';

interface LatestCoverageProps {
  articles: Article[];
  /**
   * SPEED-02 (BUG-01) — `onSelectArticle` is GONE, and that is the fix.
   *
   * Both cards were `<article role="link" tabIndex={0} onClick=...>`, and the
   * callback the one caller supplied was `router.push(articleUrl(a))` — plain
   * navigation to a canonical URL, re-implemented in JavaScript. PageSpeed
   * reported it as an ARIA violation (`role="link"` is not allowed on
   * `<article>`, whose implicit role is `article`) and the accessibility tree
   * showed an article that claimed to be a link, which is what cost the
   * Agentic Browsing point.
   *
   * It also meant no `href`: not crawlable, no middle-click, no
   * open-in-new-tab, no status-bar preview, and Space/Enter only worked
   * because of a hand-written key handler.
   *
   * The card now contains one real `<Link>`, so the browser supplies every one
   * of those behaviours natively and the callback has nothing left to do.
   */
  /** Page Builder copy overrides. */
  copy?: SectionCopy;
  /** DOM id — must be unique when the block is used more than once. */
  anchorId?: string;
  /**
   * FIX-02 — the category filter strip.
   *
   * Default TRUE, because the strip has always been there. It is worth turning
   * off: on a page where this block shows one curated category, a tab row with
   * a single "All" tab beside it is a control that does nothing.
   */
  showFilters?: boolean;
  /**
   * FIX-02 — `featured-sidebar` is the existing presentation and stays the
   * default, so a stored layout is unchanged. `grid` renders the equal card row
   * the other homepage modules use.
   */
  layout?: SectionLayout;
  /** FIX-02 — shared background / spacing / width, unset = this section's own. */
  appearance?: SectionShellInput;
  columns?: 2 | 3 | 4;
  cardGap?: CardGap;
}

/**
 * Stage 03 (R-4) — the filter tabs are DERIVED from the articles this block was
 * given, not from a compiled-in list.
 *
 * The list used to be the five foundational section names, so an
 * administrator-created category could never appear on the homepage filter
 * however much it published — the same hardcoding H-01 removed from the editor.
 *
 * Deriving from the data makes both failure directions impossible: a tab can
 * never be empty, and a category present in the feed can never be missing. It
 * also satisfies "do not automatically display every new Category" — a category
 * appears only once the Builder's own article selection actually contains one
 * of its articles, so the Builder keeps deciding what the homepage shows.
 *
 * Order follows the feed (most recent first), which keeps the tab strip stable
 * for the editorial mix currently published rather than reordering on a whim.
 */
function deriveCategories(articles: Article[]): string[] {
  const seen: string[] = [];
  for (const a of articles) {
    const name = a.category?.trim();
    if (name && !seen.includes(name)) seen.push(name);
  }
  return ['All', ...seen];
}

/**
 * HOME-02.03 — `leadText` and `useFittedClamp` MOVED, they were not deleted.
 *
 * Both were presentation details of the featured card, not of this section, and
 * NFR Plan & Watch now renders the same card. They live in
 * `components/sections/FeaturedWithSidebar.tsx` together with the markup they
 * were written for, so the measured clamp and the deck/excerpt/body lead cannot
 * be preserved in one section and quietly lost in the other.
 *
 * Nothing about this section's output changed: the shared component receives
 * the same featured article and the same ordered sidebar list this file used to
 * render itself, plus `selectedCategory` as an extra re-measure dependency,
 * which is the one input the clamp needs and only this section has.
 */
export const LatestCoverage: React.FC<LatestCoverageProps> = ({
  articles,
  copy = {},
  anchorId = 'latest-coverage',
  showFilters = true,
  layout = 'featured-sidebar',
  appearance = {},
  columns,
  cardGap,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const categories = useMemo(() => deriveCategories(articles), [articles]);
  const shell = sectionShell(appearance, { background: 'sand', padding: 'py-14' });

  const filteredArticles = useMemo(() => {
    if (selectedCategory === 'All') return articles;
    return articles.filter((a) => a.category === selectedCategory);
  }, [articles, selectedCategory]);

  const featuredStory = filteredArticles[0] || articles[0];
  /*
    The sidebar is the filtered list MINUS its first entry, so the featured
    story can never also appear beside itself. That rule now lives in the
    separation of the two props the shared component takes.
  */
  const standardStories = filteredArticles.slice(1);

  return (
    <section id={anchorId} className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4 sm:px-6 lg:px-8`}>
        {/*
          Stage 06-R (R-04 §9.6) — the CTA now has a destination.

          It used to fall back to `undefined`, which made `SectionHeading`
          render a <button> whose only effect was resetting this component's own
          filter: a control labelled "View All Coverage" that went nowhere.
          `/coverage/` is that archive, used only as the DEFAULT — an
          administrator's own `ctaUrl` still wins, so an intentional custom
          destination is never overridden. Clearing the LABEL still hides the
          control entirely, which is how a section turns the CTA off.
        */}
        <SectionHeading
          dark={shell.dark}
          kicker={copyOr(copy.kicker, 'Latest')}
          title={copyOr(copy.title, 'Latest NFR Coverage')}
          description={copyOr(copy.description, 'The most recently published articles.')}
          actionLabel={copyOr(copy.ctaText, 'View All Coverage')}
          actionHref={copy.ctaUrl?.trim() || ROUTES.COVERAGE}
        />

        {/* Category Filter Tabs (Interactive Filter Control - Compliant with Design Rules) */}
        {showFilters && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-4 mb-8 scrollbar-none border-b border-stone-200">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider rounded-sm transition-colors whitespace-nowrap ${
                  selectedCategory === cat
                    ? 'bg-[#0F1115] text-[#D4A757]'
                    : 'bg-white/80 text-stone-600 hover:text-stone-900 hover:bg-white border border-stone-200'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        )}

        {/*
          Magazine Grid: Featured Hero Story + Standard Card List.

          HOME-02.03 — the markup that was here is now
          `components/sections/FeaturedWithSidebar.tsx`, unchanged. Everything
          this section actually owns stays here: the heading, the CTA with its
          `/coverage/` default, the derived category tabs and the filtering that
          decides which article is featured.

          `selectedCategory` is forwarded as a re-measure dependency because
          clicking a tab changes BOTH the featured story and the number of cards
          in the column beside it, and therefore the row's height.
        */}
        {layout === 'grid' ? (
          /*
            FIX-02 — the equal card row, drawn by the SAME feed the other
            homepage modules use, so a grid here cannot drift from a grid there.
            It receives the FILTERED list (not `articles`), because the tab strip
            above must keep working in both presentations.
          */
          <HomeArticleFeed
            articles={filteredArticles}
            theme={shell.tone}
            columns={columns}
            cardGap={cardGap}
            footerLink={false}
            sectionPath={copy.ctaUrl?.trim() || ROUTES.COVERAGE}
            sectionName="NFR Coverage"
          />
        ) : (
          <FeaturedWithSidebar
            featured={featuredStory}
            related={standardStories}
            measureDeps={[selectedCategory]}
            emptyRelatedNote={`Showing single featured dispatch for ${selectedCategory}.`}
            featuredCtaLabel="Read Full Story"
          />
        )}
      </div>
    </section>
  );
};
