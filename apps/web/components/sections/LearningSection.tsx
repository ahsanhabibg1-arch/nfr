import React from 'react';
import Link from 'next/link';
import { Article } from '../../types';
import { SectionHeading } from '../SectionHeading';
import { HomeArticleFeed } from './HomeArticleFeed';
import { ROUTES } from '../../config/routes';
import { type SectionCopy, copyOr } from './sectionCopy';
import type { SectionEmptyReason, SectionLayout } from '../../lib/cms/sectionRegistry';
import { sectionShell, type SectionShellInput, type CardGap } from '../../lib/cms/sectionAppearance';
import { FeaturedWithSidebar } from './FeaturedWithSidebar';

interface LearningSectionProps {
  /** Published evergreen or explicitly filtered educational articles (database). */
  articles: Article[];
  /** Page Builder copy overrides. */
  copy?: SectionCopy;
  /**
   * HOME-02.08 — why the section is empty, when an editor has configured it.
   *
   * Left on automatic this stays undefined and the section hides itself exactly
   * as it always has (see the render guard below). It is supplied only once the
   * module carries explicit filters or pins, because then an empty result is
   * something an editor did and needs to see, not the normal state of an
   * optional module whose pool ran dry.
   */
  emptyReason?: SectionEmptyReason;
  /**
   * HOME-02.07 — what this module's content source is actually called, and
   * where its archive lives, resolved server-side from the configured filters.
   *
   * The section used to render "More from NFR Competition →" to `/competition/`
   * unconditionally, while drawing evergreen articles from EVERY category: the
   * label named a section most of the articles were not from, and the link went
   * somewhere the reader had no reason to expect. The resolver knows which
   * category or subcategory (if any) was configured, so it says.
   */
  sourceLabel?: string;
  sourceHref?: string;
  /** FIX-02 — `grid` (the existing presentation) or featured + sidebar. */
  layout?: SectionLayout;
  /** FIX-02 — shared background / spacing / width, unset = this section's own. */
  appearance?: SectionShellInput;
  columns?: 2 | 3 | 4;
  cardGap?: CardGap;
}

/**
 * Rodeo 101 — the educational module (§3.1).
 *
 * Hidden entirely when it has nothing to show AND no reason to give, which is
 * the pre-existing behaviour for an optional module on automatic.
 */
export const LearningSection: React.FC<LearningSectionProps> = ({
  articles,
  copy = {},
  emptyReason,
  sourceLabel,
  sourceHref,
  layout = 'grid',
  appearance = {},
  columns,
  cardGap,
}) => {
  if (articles.length === 0 && !emptyReason) return null;

  /**
   * HOME-02.07 — ONE destination, decided once, used by both links.
   *
   * Precedence, most specific first:
   *   1. the administrator's own `ctaUrl` — explicit configuration always wins;
   *   2. the configured content source's canonical archive, from the resolver
   *      (a category or subcategory URL built by the route helpers, never a
   *      hand-written path);
   *   3. `/coverage/`, the site-wide editorial archive — the honest default for
   *      a feed that genuinely spans categories.
   *
   * `/competition/` is gone from this file. It was only ever right for one of
   * the three cases.
   */
  const hasCta = Boolean(copy.ctaText?.trim());
  const sourcePath = sourceHref?.trim() || ROUTES.COVERAGE;
  const destination = copy.ctaUrl?.trim() || sourcePath;
  const sectionName = sourceLabel?.trim() || 'NFR Coverage';
  const shell = sectionShell(appearance, { background: 'white', padding: 'py-16' });
  const useFeatured = layout === 'featured-sidebar' && articles.length > 0;

  return (
    <section id="learning" className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4 sm:px-6 lg:px-8`}>
        <SectionHeading
          dark={shell.dark}
          kicker={copyOr(copy.kicker, 'Rodeo 101')}
          title={copyOr(copy.title, 'Rules, Formats & Rodeo History')}
          description={copyOr(copy.description, 'Evergreen explainers on how rodeo competition works.')}
          actionLabel={hasCta ? copy.ctaText?.trim() : undefined}
          actionHref={hasCta ? destination : undefined}
        />
        {/*
          The feed's own footer link is suppressed when the heading already
          carries a CTA, because both would point at `destination` and a second
          link to the same place adds nothing but noise.
        */}
        {useFeatured ? (
          <>
            <FeaturedWithSidebar featured={articles[0]} related={articles.slice(1)} />
            {!hasCta && (
              <div className="mt-6 text-right">
                <Link href={destination} className={`text-xs font-semibold uppercase tracking-wider ${shell.dark ? 'text-[#D4A757]' : 'text-[#8B5E3C]'} hover:underline`}>
                  More from {sectionName} &rarr;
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
            sectionPath={destination}
            sectionName={sectionName}
            footerLink={!hasCta}
          />
        )}
      </div>
    </section>
  );
};
