'use client';

import React from 'react';
import Link from 'next/link';
import { QuickLinkItem } from '../../types';
import { type SectionCopy, copyOr } from './sectionCopy';
import { sectionShell, cardGapClass, type SectionShellInput, type CardGap } from '../../lib/cms/sectionAppearance';

interface QuickAccessProps {
  items: QuickLinkItem[];
  onNavigateSection?: (sectionId: string) => void;
  /** Page Builder copy overrides. */
  copy?: SectionCopy;
  /**
   * FIX-02 — spacing and content width only.
   *
   * NO BACKGROUND CONTROL, deliberately. Every colour in this module's header
   * and cards is written for a dark surface — `text-white`, `text-stone-300`,
   * `border-white/10`, gold on charcoal. Offering a sand background here would
   * have produced white text on cream: a control that technically applies and
   * visibly breaks the section. The registry declares no `background` property
   * for this block, so `navy` remains its surface.
   */
  appearance?: SectionShellInput;
  /** FIX-02 — cards per row at desktop width. 5 is the existing value. */
  columns?: 3 | 4 | 5;
  cardGap?: CardGap;
}

export const QuickAccess: React.FC<QuickAccessProps> = ({
  items,
  onNavigateSection,
  copy = {},
  appearance = {},
  columns = 5,
  cardGap,
}) => {
  const shell = sectionShell({ spacing: appearance.spacing, width: appearance.width }, { background: 'navy', padding: 'py-12' });
  const grid = columns === 3 ? 'lg:grid-cols-3' : columns === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-5';
  return (
    <section id="quick-access" className={`w-full ${shell.sectionClass}`}>
      <div className={`${shell.containerClass} mx-auto px-4 sm:px-6 lg:px-8`}>
        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 pb-4 border-b border-white/10 gap-3">
          <div>
            <span className="text-xs font-semibold uppercase tracking-widest text-[#D4A757] font-sans block mb-1">
              {copyOr(copy.kicker, 'Quick Links')}
            </span>
            <h2 className="text-2xl sm:text-3xl font-serif font-bold text-white">
              {copyOr(copy.title, 'NFR Quick Access')}
            </h2>
          </div>
          <div className="text-xs text-stone-400 font-sans max-w-md">
            {copyOr(copy.description, 'Independent editorial reference links. NFRGuide is not a ticketing or streaming vendor.')}
          </div>
        </div>

        {/* 5-Column / Grid Quick Access Cards */}
        <div className={`grid grid-cols-1 sm:grid-cols-2 ${grid} ${cardGap ? cardGapClass(cardGap) : 'gap-4'}`}>
          {items.map((item) => {
            const cardContent = (
              <>
                <div>
                  <div className="flex items-center justify-between text-[11px] font-sans text-stone-400 mb-2">
                    <span className="text-[#D4A757] uppercase tracking-wider font-semibold">
                      {item.category}
                    </span>
                    {item.badge && (
                      <span className="text-[10px] text-stone-400 font-mono">
                        {item.badge}
                      </span>
                    )}
                  </div>

                  <h3 className="text-base font-serif font-semibold text-white group-hover:text-[#D4A757] transition-colors leading-snug">
                    {item.title}
                  </h3>

                  <p className="mt-2 text-xs text-stone-300 font-sans leading-relaxed line-clamp-3">
                    {item.description}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-white/10 flex items-center justify-between text-xs text-[#D4A757] font-sans font-medium">
                  <span>Open section</span>
                  <span className="transition-transform group-hover:translate-x-1" aria-hidden="true">&rarr;</span>
                </div>
              </>
            );

            if (item.targetRoute) {
              return (
                <Link
                  key={item.id}
                  href={item.targetRoute}
                  className="group p-5 bg-[#0F1115] hover:bg-black/60 border border-white/10 hover:border-[#D4A757]/60 rounded-sm transition-all duration-200 flex flex-col justify-between"
                >
                  {cardContent}
                </Link>
              );
            }

            /*
              SPEED-02 (BUG-01, same family) — a `<button>`, not a clickable
              `<div>`.

              This branch handles a card whose target is a SECTION on the
              current page, so it scrolls rather than navigates: an anchor would
              be the wrong element and a `href="#id"` would change the URL. But
              a bare `<div onClick>` had no role, no tab stop and no key
              handling, so it was unreachable by keyboard and appeared in the
              accessibility tree as inert text — the same defect the article
              cards had, in the branch that cannot be an anchor.

              `type="button"` matters: these cards sit inside no form today, but
              a button without it defaults to `submit`. `text-left` keeps the
              card's typography, since a button centres its content by default.
            */
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigateSection && onNavigateSection(item.targetSectionId)}
                className="group cursor-pointer text-left p-5 bg-[#0F1115] hover:bg-black/60 border border-white/10 hover:border-[#D4A757]/60 rounded-sm transition-all duration-200 flex flex-col justify-between"
              >
                {cardContent}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
};
