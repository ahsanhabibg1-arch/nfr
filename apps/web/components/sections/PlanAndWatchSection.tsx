import React from 'react';
import Link from 'next/link';
import { Article } from '../../types';
import { SectionHeading } from '../SectionHeading';
import { HomeArticleFeed } from './HomeArticleFeed';
import { FeaturedWithSidebar } from './FeaturedWithSidebar';
import { ROUTES } from '../../config/routes';
import { type SectionCopy, copyOr } from './sectionCopy';
import type { SectionEmptyReason, SectionLayout } from '../../lib/cms/sectionRegistry';
import { sectionShell, type SectionShellInput, type CardGap } from '../../lib/cms/sectionAppearance';

interface PlanAndWatchSectionProps {
  /** Published NFR Plan & Watch articles (database). */
  articles: Article[];
  /** Page Builder copy overrides. */
  copy?: SectionCopy;
  /** Why the section is empty, so the feed can say something true. */
  emptyReason?: SectionEmptyReason;
  /**
   * HOME-02.04 — presentation mode, resolved from the slot's `layout` property.
   *
   * Absent means `grid`, which is the pre-existing four-across card row, so
   * every layout stored before this shipped renders exactly as it did.
   */
  layout?: SectionLayout;
  /** FIX-02 — shared background / spacing / width, unset = this section's own. */
  appearance?: SectionShellInput;
  columns?: 2 | 3 | 4;
  cardGap?: CardGap;
  /** FIX-02 — the archive link below the feed. Default true, as before. */
  showFooterLink?: boolean;
}

export const PlanAndWatchSection: React.FC<PlanAndWatchSectionProps> = ({
  articles, copy = {}, emptyReason, layout = 'grid', appearance = {}, columns = 4, cardGap, showFooterLink = true,
}) => {
  const shell = sectionShell(appearance, { background: 'sand', padding: 'py-16' });
  /**
   * HOME-02.04 — featured + sidebar.
   *
   * The split is a plain `[0]` / `slice(1)` over the list the resolver already
   * ordered, and the two halves go to the shared component as separate props.
   * That is what makes "the featured article never appears in the sidebar" a
   * structural fact rather than a rule someone has to remember: there is no
   * code path that can put the same article in both.
   *
   * ONE article renders as a featured card with no sidebar column at all —
   * `FeaturedWithSidebar` omits the column when there is nothing to put in it
   * and no note to show, so there is no empty container and no blank card.
   * ZERO articles falls through to the grid branch below, which owns the honest
   * empty state and is the only place that should be describing emptiness.
   */
  const useFeatured = layout === 'featured-sidebar' && articles.length > 0;

  return (
    <section id="plan-watch" className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4 sm:px-6 lg:px-8`}>
        <SectionHeading
          dark={shell.dark}
          kicker={copyOr(copy.kicker, 'Plan & Watch')}
          title={copyOr(copy.title, 'NFR Plan & Watch')}
          description={copyOr(copy.description, 'Guides to authorized TV and streaming options, tickets, hotels, travel and the venue. Confirm time-sensitive details with official sources.')}
          actionLabel={copy.ctaText?.trim() || undefined}
          actionHref={copy.ctaText?.trim() ? copyOr(copy.ctaUrl, ROUTES.PLAN_WATCH) : undefined}
        />
        {useFeatured ? (
          <>
            <FeaturedWithSidebar featured={articles[0]} related={articles.slice(1)} />
            {/*
              The archive link the grid feed renders for itself. Kept here so
              switching layout does not silently remove the one route from this
              module to the full section.
            */}
            {showFooterLink && (
              <div className="mt-6 text-right">
                <Link
                  href={ROUTES.PLAN_WATCH}
                  className={`text-xs font-semibold uppercase tracking-wider ${shell.dark ? 'text-[#D4A757]' : 'text-[#8B5E3C]'} hover:underline`}
                >
                  More from NFR Plan &amp; Watch &rarr;
                </Link>
              </div>
            )}
          </>
        ) : (
          <HomeArticleFeed
            articles={articles}
            emptyReason={emptyReason}
            theme={shell.tone}
            sectionPath={ROUTES.PLAN_WATCH}
            sectionName="NFR Plan & Watch"
            columns={columns}
            cardGap={cardGap}
            footerLink={showFooterLink}
          />
        )}
      </div>
    </section>
  );
};
