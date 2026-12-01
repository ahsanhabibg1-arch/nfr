import React from 'react';
import Link from 'next/link';
import { Breadcrumbs } from './Breadcrumbs';
import { IMAGE_SIZES } from '../../lib/media/imageMeta';
import { mergeResponsive } from '../../lib/media/staticVariants';

interface SectionLandingHeroProps {
  sectionTitle: string;
  tagline: string;
  description: string;
  kicker?: string;
  breadcrumbs?: { label: string; path?: string }[];
  statPills?: { label: string; value: string }[];
  /**
   * The section's subcategories, shown beside the stats as links into each
   * archive. Rendered for every primary section with no operator setup: a
   * subcategory created under a section appears here automatically, which is
   * the only way a reader can discover these archives exist.
   *
   * Empty or absent renders nothing, so a section with no subcategories (NFR
   * Competition, today) looks exactly as it does now.
   */
  subcategories?: { id: string; slug: string; name: string; articleCount: number }[];
  /**
   * Stage 04 Task D: optional background image, from the Page Builder's
   * `landing-hero.heroImageUrl` property. That property was declared in the
   * registry but STRUCTURALLY unconsumable — this component had no image field
   * at all, so an admin could set it and nothing could ever use it.
   *
   * When unset the hero renders exactly as before, so existing section-landing
   * pages are visually unchanged.
   */
  backgroundImageUrl?: string;
  /** Decorative by default; supply alt text only if the image carries meaning. */
  backgroundImageAlt?: string;
  backgroundImageSrcSet?: string;
  backgroundImageWidth?: number;
  backgroundImageHeight?: number;
  className?: string;
}

export const SectionLandingHero: React.FC<SectionLandingHeroProps> = ({
  sectionTitle,
  tagline,
  description,
  kicker = 'Editorial Section',
  breadcrumbs,
  statPills,
  subcategories,
  backgroundImageUrl,
  backgroundImageAlt,
  backgroundImageSrcSet,
  backgroundImageWidth,
  backgroundImageHeight,
  className = '',
}) => {
  const hasBackground = Boolean(backgroundImageUrl && backgroundImageUrl.trim());
  /*
    SPEED-01 — a category hero is a `Category.heroMedia` asset when an editor
    linked one, and otherwise one of the static `/assets/images` files. Both
    now resolve to a variant ladder through the one shared rule.
  */
  const background = mergeResponsive(backgroundImageUrl, {
    srcSet: backgroundImageSrcSet,
    width: backgroundImageWidth,
    height: backgroundImageHeight,
  });
  return (
    /* Cinematic band: dark in both themes, and its photograph must never invert. */
    <div data-nfr-fixed-surface className={`relative w-full bg-[#0F1115] text-white border-b border-white/10 overflow-hidden ${className}`}>
      {hasBackground && (
        <>
          {/*
            THE HERO PHOTOGRAPH IS SHOWN WHOLE, AT ITS AUTHORED RATIO.

            It used to be `absolute inset-0 w-full h-full object-cover`: a
            full-bleed backdrop stretched across the whole viewport, while the
            band's HEIGHT came from the text inside it (~500px). That made the
            box 2.6:1 at 1280px and about 3.7:1 at 1920px, so a 16:9 hero lost
            31% of its height on a laptop and over half of it on a wide
            monitor — and the loss GREW with the screen, which is why riders'
            heads were sliced off at the top. No object-position fixes that;
            the geometry simply has no room for the picture.

            Two frames now, neither of which crops:

              - lg and up: the image keeps its own ratio (`h-full w-auto`),
                anchored to the RIGHT edge, so it bleeds in from the right
                behind the scrim exactly as the design intends. `max-w-[72%]`
                with `object-contain` is the safety net — on a short, wide
                band the picture would otherwise be wider than the band and be
                clipped on its left, so instead it scales down and the band's
                own #0F1115 shows through. That is invisible, being the colour
                the scrim paints over it anyway.
              - below lg: the band is too narrow to seat a 16:9 picture beside
                the headline at all, so the image becomes a full-width strip
                above the text at its natural ratio. Still nothing cropped.

            `overflow-hidden` on the band is what makes the bound enforceable.
            The vertical padding moved to the content wrapper so that strip
            sits flush at the top on small screens.
          */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={backgroundImageUrl}
            srcSet={background.srcSet}
            sizes={background.srcSet ? IMAGE_SIZES.lead : undefined}
            width={background.width}
            height={background.height}
            alt={backgroundImageAlt ?? ''}
            aria-hidden={backgroundImageAlt ? undefined : true}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            /*
              The mask dissolves the picture's LEFT edge into the band. Without
              it the frame begins on a hard vertical line: the scrim is ~0.9
              opaque there, so the seam is faint rather than loud, but it reads
              as a panel boundary and the full-bleed illusion breaks. Masking
              only the leftmost fifth costs nothing — that strip is nearly
              black under the scrim already — and it is a no-op below lg, where
              the image is a strip of its own and has no edge to hide.
            */
            className="absolute inset-x-0 top-0 w-full h-auto opacity-75 [-webkit-mask-image:linear-gradient(to_bottom,#000_60%,transparent_100%)] [mask-image:linear-gradient(to_bottom,#000_60%,transparent_100%)] lg:inset-x-auto lg:inset-y-0 lg:right-0 lg:left-auto lg:h-full lg:w-auto lg:max-w-[72%] lg:object-contain lg:object-right lg:opacity-100 lg:[-webkit-mask-image:linear-gradient(to_right,transparent_0%,#000_20%)] lg:[mask-image:linear-gradient(to_right,transparent_0%,#000_20%)]"
          />
          {/* Keeps headline contrast on top of an arbitrary editor-chosen image.
              Only needed where the text sits ON the picture, which is lg and up. */}
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[linear-gradient(180deg,#0f111566_0%,#0f1115b3_42%,#0f1115_80%)] lg:bg-[linear-gradient(90deg,#0f1115eb_0%,#0f1115c7_55%,#0f1115ba_100%)] xl:bg-[linear-gradient(90deg,#0f1115_0%,#0f1115dc_54%,#0f111570_73%,#0f11151a_100%)]"
          />
        </>
      )}
      <div className="relative max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-12 md:py-16">
        {breadcrumbs && (
          <div className="mb-4">
            <Breadcrumbs items={breadcrumbs} tone="dark" />
          </div>
        )}

        <div className="max-w-3xl">
          <div className="text-xs font-semibold uppercase tracking-widest text-[#D4A757] font-sans mb-2">
            {kicker}
          </div>
          <h1 className="text-3xl sm:text-4xl md:text-5xl font-serif font-bold text-white tracking-tight leading-[1.15]">
            {sectionTitle}
          </h1>
          <p className="mt-3 text-base sm:text-lg font-serif italic text-stone-300">
            &ldquo;{tagline}&rdquo;
          </p>
          <p className={`mt-3 text-sm sm:text-base font-sans leading-relaxed ${hasBackground ? 'text-stone-300' : 'text-stone-400'}`}>
            {description}
          </p>

          {((statPills && statPills.length > 0) || (subcategories && subcategories.length > 0)) && (
            <div className="mt-6 pt-6 border-t border-white/10 flex flex-wrap items-start gap-x-6 gap-y-4 text-xs font-sans">
              {statPills?.map((stat, i) => (
                <div key={i} className="flex flex-col">
                  <span className="text-stone-400 text-[10px] uppercase tracking-wider">{stat.label}</span>
                  <span className="text-sm font-bold text-[#D4A757] mt-0.5">{stat.value}</span>
                </div>
              ))}

              {subcategories && subcategories.length > 0 && (
                <div className="flex flex-col min-w-0">
                  <span className="text-stone-400 text-[10px] uppercase tracking-wider">In this section</span>
                  <nav aria-label="Subcategories in this section" className="mt-1.5 flex flex-wrap gap-2">
                    {subcategories.map((sub) => (
                      <Link
                        key={sub.id}
                        href={`/${sub.slug}/`}
                        className="group inline-flex items-center gap-1.5 rounded-xs border border-white/20 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-stone-200 transition-colors hover:border-[#D4A757] hover:bg-white/10 hover:text-white"
                      >
                        {sub.name}
                        {/*
                          The count is the reader's only signal that an archive
                          is worth opening. A subcategory with nothing published
                          still shows — it is part of the section's structure —
                          but it says so rather than promising coverage.
                        */}
                        <span className="text-[10px] font-mono text-stone-400 group-hover:text-[#D4A757]">
                          {sub.articleCount}
                        </span>
                      </Link>
                    ))}
                  </nav>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
