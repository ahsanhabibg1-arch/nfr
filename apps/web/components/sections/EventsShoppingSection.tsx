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

interface EventsShoppingSectionProps {
  /** Published NFR Events & Shopping articles (database). */
  articles: Article[];
  /** Page Builder copy overrides. */
  copy?: SectionCopy;
  /** Why the section is empty, so the feed can say something true. */
  emptyReason?: SectionEmptyReason;
  /** FIX-02 — `grid` (the existing presentation) or featured + sidebar. */
  layout?: SectionLayout;
  /** FIX-02 — shared background / spacing / width, unset = this section's own. */
  appearance?: SectionShellInput;
  columns?: 2 | 3 | 4;
  cardGap?: CardGap;
  showFooterLink?: boolean;
}

export const EventsShoppingSection: React.FC<EventsShoppingSectionProps> = ({
  articles, copy = {}, emptyReason, layout = 'grid', appearance = {}, columns, cardGap, showFooterLink = true,
}) => {
  const shell = sectionShell(appearance, { background: 'white', padding: 'py-16' });
  const useFeatured = layout === 'featured-sidebar' && articles.length > 0;

  return (
    <section id="events-shopping" className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4 sm:px-6 lg:px-8`}>
        <SectionHeading
          dark={shell.dark}
          kicker={copyOr(copy.kicker, 'Events & Shopping')}
          title={copyOr(copy.title, 'NFR Events & Cowboy Christmas')}
          description={copyOr(copy.description, 'Guides to Cowboy Christmas, Junior NFR, Miss Rodeo America and other events and exhibitions.')}
          actionLabel={copy.ctaText?.trim() || undefined}
          actionHref={copy.ctaText?.trim() ? copyOr(copy.ctaUrl, ROUTES.EVENTS_SHOPPING) : undefined}
        />
        {useFeatured ? (
          <>
            <FeaturedWithSidebar featured={articles[0]} related={articles.slice(1)} />
            {showFooterLink && (
              <div className="mt-6 text-right">
                <Link href={ROUTES.EVENTS_SHOPPING} className={`text-xs font-semibold uppercase tracking-wider ${shell.dark ? 'text-[#D4A757]' : 'text-[#8B5E3C]'} hover:underline`}>
                  More from NFR Events &amp; Shopping &rarr;
                </Link>
              </div>
            )}
          </>
        ) : (
          <HomeArticleFeed
            articles={articles}
            emptyReason={emptyReason}
            theme={shell.tone}
            columns={columns}
            cardGap={cardGap}
            footerLink={showFooterLink}
            sectionPath={ROUTES.EVENTS_SHOPPING}
            sectionName="NFR Events & Shopping"
          />
        )}
      </div>
    </section>
  );
};
