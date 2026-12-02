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

interface EntertainmentSectionProps {
  /** Published NFR Entertainment articles (database). */
  articles: Article[];
  /** Page Builder copy overrides. */
  copy?: SectionCopy;
  /** Why the section is empty, so the feed can say something true. */
  emptyReason?: SectionEmptyReason;
  /**
   * FIX-02 — the same presentation switch Plan & Watch has had since HOME-02.04.
   *
   * `grid` is the default and the value an absent property resolves to, so a
   * stored layout renders the four-across card row exactly as before.
   */
  layout?: SectionLayout;
  /** FIX-02 — shared background / spacing / width, unset = this section's own. */
  appearance?: SectionShellInput;
  columns?: 2 | 3 | 4;
  cardGap?: CardGap;
  /** FIX-02 — the feed's "More from …" link. Default true, as before. */
  showFooterLink?: boolean;
}

export const EntertainmentSection: React.FC<EntertainmentSectionProps> = ({
  articles, copy = {}, emptyReason, layout = 'grid', appearance = {}, columns, cardGap, showFooterLink = true,
}) => {
  const shell = sectionShell(appearance, { background: 'navy', padding: 'py-16' });
  const useFeatured = layout === 'featured-sidebar' && articles.length > 0;

  return (
    <section id="entertainment" className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4 sm:px-6 lg:px-8`}>
        <SectionHeading
          dark={shell.dark}
          kicker={copyOr(copy.kicker, 'Entertainment')}
          title={copyOr(copy.title, 'NFR Entertainment & Fan Experiences')}
          description={copyOr(copy.description, 'Coverage of concerts, watch parties, awards and other fan experiences around the NFR.')}
          actionLabel={copy.ctaText?.trim() || undefined}
          actionHref={copy.ctaText?.trim() ? copyOr(copy.ctaUrl, ROUTES.ENTERTAINMENT) : undefined}
        />
        {useFeatured ? (
          <>
            <FeaturedWithSidebar featured={articles[0]} related={articles.slice(1)} />
            {/*
              The archive route the grid feed renders for itself, kept here so
              switching layout cannot silently remove the only link from this
              module to its section — the rule Plan & Watch already follows.
            */}
            {showFooterLink && (
              <div className="mt-6 text-right">
                <Link href={ROUTES.ENTERTAINMENT} className={`text-xs font-semibold uppercase tracking-wider ${shell.dark ? 'text-[#D4A757]' : 'text-[#8B5E3C]'} hover:underline`}>
                  More from NFR Entertainment &rarr;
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
            sectionPath={ROUTES.ENTERTAINMENT}
            sectionName="NFR Entertainment"
          />
        )}
      </div>
    </section>
  );
};
