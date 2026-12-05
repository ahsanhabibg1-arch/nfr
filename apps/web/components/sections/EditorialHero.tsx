import React from 'react';
import Link from 'next/link';
import { Article } from '../../types';
import { ROUTES, articleUrl } from '../../config/routes';
import { IMAGE_SIZES } from '../../lib/media/imageMeta';
import { mergeResponsive } from '../../lib/media/staticVariants';
import { HeroInfoPanel } from './HeroInfoPanel';
import { heroPanelHasContent, type HeroActionRendered, type HeroInfoItem, type HeroContentAlign, type HeroPanelLayout, type HeroPanelSurface, type HeroPanelAccent, type HeroPanelAccentColor, type HeroPanelSpacing, type HeroCtaAlign } from '../../lib/cms/heroPanel';

/**
 * STAGE 08 TASK H - accessibility and crawlability correction.
 *
 * THE DEFECT, found while investigating Stage 07's Task B and reported there.
 *
 *   - Each secondary story was `<article onClick={() => onSelectArticle(story)}>`:
 *     a div-with-a-click-handler. Not focusable, not reachable by keyboard, not
 *     announced as a link by a screen reader, and carrying NO `href` - so it was
 *     invisible to crawlers and could not be opened in a new tab or
 *     middle-clicked.
 *   - The lead story's call to action was a `<button>` performing client-side
 *     navigation, with the same crawlability and new-tab consequences.
 *
 * On the homepage's most prominent element, that was up to five internal links
 * that no crawler could follow and no keyboard user could reach.
 *
 * THE FIX. Real `next/link` anchors with real hrefs, one per article:
 *
 *   - the lead CTA is an anchor styled exactly as the button was;
 *   - each secondary card is an `<article>` containing ONE anchor that wraps the
 *     whole card, so the entire card stays clickable as before.
 *
 * Deliberate choices:
 *
 *   - ONE link per article. The directive forbids duplicating the same article
 *     link unnecessarily, so the lead headline stays text (the CTA is its link)
 *     and a secondary card has a single anchor rather than separate links on its
 *     image, title and "Read" affordance. One crawlable href per article is what
 *     crawlability needs; three would add noise and three focus stops.
 *   - NO nested interactive elements. The card anchor contains only text and an
 *     image, and the "Read" affordance is a plain span.
 *   - `onSelectArticle` is GONE. It existed only to call `router.push`, which is
 *     what an anchor does natively and better. Removing it also removes
 *     `useRouter` from `EditorialHeroBlock`, reducing the client-component
 *     surface Stage 07 measured in its Task B decision.
 *   - The component no longer needs `'use client'`: with the handler gone it has
 *     no client-side behaviour at all.
 *
 * Styling, layout, hover behaviour and markup structure are otherwise
 * unchanged. Focus-visible rings are added, which paints only where a keyboard
 * user is already focused.
 */
/**
 * MON-02 — THE INFORMATION & ACTION PANEL, added to this hero rather than
 * replacing it.
 *
 * WHAT IS UNTOUCHED, and this is the whole of §7. Lead article selection,
 * published-only eligibility, article reservation and deduplication, the
 * secondary card row, featured-image resolution, the WebP/srcSet ladder, the
 * editorial metadata and the native anchors all live where they lived before —
 * mostly in `lib/cms/homepageData.ts` and `lib/cms/articleSlots.ts`, which this
 * change does not open. The hero still receives a resolved `leadArticle` and a
 * resolved `secondaryStories` and still draws them the same way.
 *
 * WHAT IS NEW is entirely additive and entirely off by default: every new prop
 * below is optional, and with all of them absent this component renders the
 * byte-identical markup it rendered before — `justify-end`, the "Read Full
 * Article" anchor, the author row and no panel. That is the §7 requirement
 * ("current default visual appearance when the new panel is disabled") expressed
 * as defaults rather than as a promise.
 *
 * COMPOSITION, §9. The content stack is `relative z-10` in normal flow over an
 * absolutely-positioned background layer — it was already built that way, and
 * it is why the panel can be inserted into the stack without overlapping
 * anything. `min-h-*` (not `h-*`) means the stage grows when the panel and a
 * long headline need more room. When the panel is on, the stack's default
 * alignment moves from bottom to top, so the extra height is taken from the
 * empty space above the headline rather than pushing the byline off the plate.
 */
interface EditorialHeroProps {
  leadArticle: Article;
  secondaryStories: Article[];
  /** Page Builder overrides. */
  heroImageUrl?: string;
  heroImageAlt?: string;
  /**
   * SPEED-04A — derivatives for `heroImageUrl`, resolved by the server data
   * layer (`lib/cms/homepageData.ts`) because the resolver is `server-only`.
   *
   * Absent is the pre-SPEED-04A behaviour: the override serves its original.
   * That is what the measured defect was — see the note on `heroOverride` in
   * `HomeSlotData` — so a caller that CAN resolve it now does.
   */
  heroImageResponsive?: { srcSet?: string; width?: number; height?: number };
  kicker?: string;
  ctaText?: string;

  /* MON-02 — information & action panel. All optional; all off by default. */
  infoPanelEnabled?: boolean;
  infoItems?: readonly HeroInfoItem[];
  infoRowLabel?: string;
  infoRowValue?: string;
  infoRowEnabled?: boolean;
  infoRowIcon?: HeroInfoItem['icon'];
  heroActions?: readonly HeroActionRendered[];
  /** `undefined` keeps the existing anchor and the existing author row. */
  showReadMore?: boolean;
  showAuthor?: boolean;
  contentAlign?: HeroContentAlign;
  infoPanelLayout?: HeroPanelLayout;
  infoPanelSurface?: HeroPanelSurface;
  infoPanelAccent?: HeroPanelAccent;
  infoPanelAccentColor?: HeroPanelAccentColor;
  infoPanelSpacing?: HeroPanelSpacing;
  ctaAlign?: HeroCtaAlign;
}

/** Vertical placement of the whole content stack inside the hero stage. */
const ALIGN_CLASS: Record<HeroContentAlign, string> = {
  top: 'justify-start',
  center: 'justify-center',
  bottom: 'justify-end',
};

export const EditorialHero: React.FC<EditorialHeroProps> = ({
  leadArticle,
  secondaryStories,
  heroImageUrl,
  heroImageAlt,
  heroImageResponsive,
  kicker,
  ctaText,
  infoPanelEnabled = false,
  infoItems = [],
  infoRowLabel,
  infoRowValue,
  infoRowEnabled,
  infoRowIcon,
  heroActions = [],
  showReadMore = true,
  showAuthor = true,
  contentAlign,
  infoPanelLayout,
  infoPanelSurface,
  infoPanelAccent,
  infoPanelAccentColor,
  infoPanelSpacing,
  ctaAlign,
}) => {
  /**
   * MED-01B — when the Builder supplies its own hero URL it also supplies its
   * own ALT; otherwise the lead article's resolved editorial ALT applies.
   * `heroImageAlt` from `toArticle` is used in preference to the raw
   * `imageAltText` because it also honours the media-level default and an
   * explicitly empty (decorative) value, which `||` cannot express.
   */
  const usingOverride = !!heroImageUrl?.trim();
  const imageSrc = usingOverride ? heroImageUrl!.trim() : leadArticle.heroImage;
  const imageAlt = usingOverride
    ? (heroImageAlt?.trim() || leadArticle.title)
    : (leadArticle.heroImageAlt ?? leadArticle.imageAltText ?? leadArticle.title);

  /*
    SPEED-01 — DAM candidates first, generated static variants second, and the
    intrinsic size from whichever answered. A pure manifest lookup, so this is
    free on the server-rendered path that has to stay fast.
  */
  /*
    SPEED-04A — an OVERRIDE now has a DAM source too.

    `usingOverride ? undefined : …` was right about one thing and wrong about
    another: the lead article's derivatives must NOT be advertised for a
    different picture, but the override has derivatives of its OWN, and passing
    `undefined` meant the element shipped the full-resolution original at
    `fetchpriority="high"`. `heroImageResponsive` is that override's own
    resolved ladder, so each case now gets the candidates that belong to it and
    neither borrows the other's. A caller that cannot resolve it (the admin's
    client-side preview) passes nothing and keeps today's behaviour.
  */
  const hero = mergeResponsive(imageSrc, usingOverride ? heroImageResponsive : {
    srcSet: leadArticle.heroImageSrcSet,
    width: leadArticle.heroImageWidth,
    height: leadArticle.heroImageHeight,
  });

  /**
   * MON-02 — is there a panel to draw at all?
   *
   * The switch is necessary but not sufficient: a panel turned on with no
   * items, no venue row and no buttons would be an empty plate over the hero
   * image. `heroPanelHasContent` asks that one question in one place, so the
   * renderer and the Page Builder's guidance cannot disagree about it.
   */
  const panelOn = infoPanelEnabled
    && heroPanelHasContent(infoItems, infoRowValue ?? '', heroActions);

  /**
   * THE DEFAULT ALIGNMENT, and why it depends on the panel.
   *
   * With no panel, the stack stays bottom-aligned — `justify-end` is what this
   * hero has always rendered, and §7 requires that to be unchanged. With the
   * panel on, the default moves to the top: §9 asks for the content to move
   * upward enough to accommodate the panel and to avoid excessive empty space
   * above the headline, and a bottom-aligned stack that has grown by ~140px
   * does the opposite of both.
   *
   * An EXPLICIT `contentAlign` always wins, which is the "unless explicitly
   * configured otherwise" half of the same requirement.
   */
  const alignKey: HeroContentAlign = contentAlign ?? (panelOn ? 'top' : 'bottom');

  return (
    <section className="relative w-full bg-[#0F1115] text-white pt-4 pb-14 border-b border-white/10 overflow-hidden">
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8">
        {/* Editorial Context Kicker */}
        <div className="flex items-center justify-between text-xs font-sans text-stone-400 pb-3 border-b border-white/10 mb-6">
          <div className="flex items-center gap-2">
            <span className="font-semibold uppercase tracking-widest text-[#D4A757]">
              {kicker?.trim() || 'Lead Editorial Feature'}
            </span>
          </div>
        </div>

        {/* Cinematic Split/Backdrop Hero Stage */}
        <div className="relative rounded-sm overflow-hidden border border-white/10 shadow-2xl bg-[#1E293B]">
          {/* Background Image Layer */}
          <div className="absolute inset-0 z-0">
            {/* D-A3: `heroImage` is optional at publication, so render the image
                only when there is one. The stage already carries the dark
                `bg-[#1E293B]` backdrop that the gradient scrim sits on, so an
                article with no hero still gets the intended look instead of a
                broken-image icon. */}
            {imageSrc?.trim() ? (
              /* MED-01C — the homepage LCP image: eager + high fetch priority,
                 and the stored derivatives advertised when this is the lead
                 article's own hero. A Builder-supplied `heroImageUrl` override
                 is an arbitrary URL with no DAM record, so it gets no DAM
                 srcSet.

                 SPEED-01 — but "no DAM record" described EVERY image on this
                 site, override or not: the lead article's hero is one of the
                 four static `/assets/images/*.jpg` files, so `heroImageSrcSet`
                 was empty and this element — the reported LCP element — shipped
                 a ~1 MB JPEG at every viewport. `heroStatic` supplies the
                 generated WebP ladder for exactly those paths, and applies to
                 an override too, since an operator picks from the same images.
                 A DAM srcSet still wins where one exists. */
              <img
                src={imageSrc}
                srcSet={hero.srcSet}
                sizes={hero.srcSet ? IMAGE_SIZES.heroStage : undefined}
                width={hero.width}
                height={hero.height}
                alt={imageAlt}
                loading="eager"
                fetchPriority="high"
                decoding="async"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover object-right md:object-center brightness-90 transform scale-100 hover:scale-[1.01] transition-transform duration-700 ease-out"
              />
            ) : null}
            {/* Cinematic Gradient Scrim: Deep dark on left/bottom for perfect typography contrast */}
            <div 
              className="absolute inset-0 bg-gradient-to-t md:bg-gradient-to-r from-[#0F1115] via-[#0F1115]/85 to-transparent md:to-black/30"
              aria-hidden="true" 
            />
          </div>

          {/* Foreground Hero Content */}
          {/*
            `min-h-*`, never `h-*`, and `justify-*` rather than absolute
            positioning — so the stage grows with its content instead of
            clipping it (§9). The `max-w-2xl lg:max-w-3xl` measure is what keeps
            the image dominant on the right at every width, panel or no panel.
          */}
          <div className={`relative z-10 p-6 sm:p-10 md:p-14 lg:p-16 max-w-2xl lg:max-w-3xl flex flex-col ${ALIGN_CLASS[alignKey]} min-h-[480px] sm:min-h-[540px] md:min-h-[580px]`}>
            {/* Category and Subtopic kicker */}
            <div className="flex items-center gap-2 text-xs font-sans mb-3 text-stone-300">
              <span className="text-[#D4A757] font-bold uppercase tracking-wider">
                {leadArticle.category}
              </span>
              <span aria-hidden="true">&middot;</span>
              <span className="text-stone-300">{leadArticle.subcategory}</span>
              <span aria-hidden="true">&middot;</span>
              <span className="text-stone-400">{leadArticle.readTime}</span>
            </div>

            {/*
              Main Headline.

              MON-02 — THE HEADLINE BECOMES THE LINK WHEN THE BUTTON IS HIDDEN.

              Stage 08 Task H deliberately left this as text and put the single
              crawlable href on the "Read Full Article" anchor, so one article
              produced one link and one focus stop. §10 now allows that button
              to be hidden, and a hidden button with a text headline would leave
              the lead story with NO link at all — unreachable by keyboard,
              unfollowable by a crawler, on the most prominent element of the
              homepage.

              So the rule is: exactly one of the two is the link, never both and
              never neither. The anchor carries only the headline text, so it
              contains nothing interactive and the custom CTA row below sits
              outside it.
            */}
            <h1 className="text-2xl sm:text-4xl md:text-5xl font-serif font-bold text-white leading-[1.15] tracking-tight text-balance">
              {showReadMore ? leadArticle.title : (
                <Link
                  href={articleUrl(leadArticle)}
                  className="text-white no-underline hover:text-[#D4A757] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4A757] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F1115]"
                >
                  {leadArticle.title}
                </Link>
              )}
            </h1>

            {/* Deck / Summary */}
            <p className="mt-4 text-sm sm:text-base md:text-lg text-stone-200 font-sans leading-relaxed text-balance line-clamp-3 sm:line-clamp-4">
              {leadArticle.deck}
            </p>

            {/*
              MON-02 — the information & action panel, immediately below the
              description and above the author row, exactly as §8 specifies.

              It is a sibling in the flow, so it cannot overlap the headline
              above it or the byline below it, and a long value grows the hero
              rather than being clipped.
            */}
            {panelOn && (
              <HeroInfoPanel
                items={infoItems}
                rowLabel={infoRowLabel}
                rowValue={infoRowValue}
                rowEnabled={infoRowEnabled}
                rowIcon={infoRowIcon}
                actions={heroActions}
                layout={infoPanelLayout}
                surface={infoPanelSurface}
                accent={infoPanelAccent}
                accentColor={infoPanelAccentColor}
                spacing={infoPanelSpacing}
                ctaAlign={ctaAlign}
              />
            )}

            {/*
              Author Byline & CTA.

              MON-02 — the row is omitted entirely when BOTH halves are hidden,
              rather than left as an empty bordered strip. Hiding one keeps the
              divider and the remaining half, which is what the existing
              `justify-between` layout already handles.
            */}
            {(showAuthor || showReadMore) && (
            <div className="mt-6 pt-6 border-t border-white/15 flex flex-wrap items-center justify-between gap-4">
              {showAuthor && (
              <div className="flex items-center gap-3 text-xs font-sans text-stone-300">
                <div className="w-8 h-8 rounded-full bg-[#D4A757] text-[#0F1115] font-serif font-bold flex items-center justify-center">
                  {leadArticle.author.name.charAt(0)}
                </div>
                <div>
                  <span className="font-semibold text-white block">{leadArticle.author.name}</span>
                  <span className="text-stone-400 text-[11px]">{leadArticle.author.role}</span>
                </div>
              </div>
              )}

              {showReadMore && (
              <div className="flex items-center gap-4">
                {/* A real anchor, styled exactly as the button was. The
                    accessible name includes the article title, so a screen
                    reader announces "Read Full Article: <title>" instead of
                    several identical "Read Full Article" links on one page. */}
                <Link
                  href={articleUrl(leadArticle)}
                  aria-label={`${ctaText?.trim() || 'Read Full Article'}: ${leadArticle.title}`}
                  className="inline-block px-5 py-2.5 bg-[#D4A757] hover:bg-[#C59642] text-[#0F1115] font-sans font-bold text-xs uppercase tracking-wider rounded-sm shadow-md transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F1115]"
                >
                  {ctaText?.trim() || 'Read Full Article'} &rarr;
                </Link>
              </div>
              )}
            </div>
            )}

            {/* Image Credit Tag (the article's credit does not apply to an override image) */}
            {!heroImageUrl?.trim() && leadArticle.imageCredit && (
              <div className="mt-4 text-[10px] font-sans text-stone-400 italic">
                Photo: {leadArticle.imageCredit}
              </div>
            )}
          </div>
        </div>

        {/* Secondary Editorial Stories Row */}
        {secondaryStories.length > 0 && (
        <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-6">
          {secondaryStories.map((story) => {
            /* DAM candidates if the asset has any, generated static variants
               otherwise — see `mergeResponsive`. */
            const thumb = mergeResponsive(story.heroImage, {
              srcSet: story.heroImageSrcSet,
              width: story.heroImageWidth,
              height: story.heroImageHeight,
            });
            return (
            <article key={story.id} className="group">
              {/* ONE anchor wrapping the whole card. The card remains clickable
                  exactly where it was clickable before, and is now also
                  focusable, announced as a link, openable in a new tab and
                  followable by a crawler. `group` moved to the <article> so
                  every existing `group-hover:` rule still fires. */}
              <Link
                href={articleUrl(story)}
                className="flex flex-col sm:flex-row gap-4 items-start p-5 bg-[#1E293B]/60 hover:bg-[#1E293B] border border-white/10 rounded-sm transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4A757] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F1115]"
              >
              <div className="w-full sm:w-36 aspect-[16/9] shrink-0 overflow-hidden rounded-sm bg-black/40">
                {/* D-A3: see the hero stage above — the wrapper's `bg-black/40`
                    is the placeholder when a story has no hero image. */}
                {story.heroImage?.trim() ? (
                  /* MED-01B/C — a 144×112 thumbnail: editorial ALT, the smallest
                     stored derivative, lazy. It used to download the full-size
                     original for a card this size.

                     SPEED-01 — and on this site it still did, because these
                     articles' heroes are static files with no stored
                     derivatives. Two of these cards sit on the homepage, so
                     that was ~2 MB of JPEG fetched for two 144px boxes.
                     `mergeResponsive` lets the 320w WebP serve them. */
                  <img
                    src={story.heroImage}
                    srcSet={thumb.srcSet}
                    sizes={thumb.srcSet ? IMAGE_SIZES.heroSecondary : undefined}
                    width={thumb.width}
                    height={thumb.height}
                    alt={story.heroImageAlt ?? story.imageAltText ?? story.title}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                  />
                ) : null}
              </div>
              <div className="flex-1 flex flex-col justify-between">
                <div>
                  <div className="flex items-center gap-2 text-[11px] font-sans text-stone-400 mb-1">
                    <span className="text-[#D4A757] font-semibold uppercase">{story.category}</span>
                    <span aria-hidden="true">&middot;</span>
                    <span>{story.readTime}</span>
                  </div>
                  {/* Stage 09 continuation — accessibility fix.
                      This was an `h3` directly after the page's only `h1` (the
                      lead story headline), with no `h2` between them, so the
                      homepage skipped a heading level and `e2e/a11y.spec.ts`
                      failed with "h1→h3". A secondary story sits one level below
                      the page headline, so `h2` is both the correct level and
                      consistent with the sibling section headings ("Latest NFR
                      Coverage"). Visual size is set by the classes, not the tag,
                      so nothing changes on screen. */}
                  <h2 className="text-base font-serif font-semibold text-white group-hover:text-[#D4A757] transition-colors leading-snug">
                    {story.title}
                  </h2>
                  <p className="mt-1 text-xs text-stone-300 line-clamp-2 font-sans leading-normal">
                    {story.deck}
                  </p>
                </div>
                <div className="mt-3 flex items-center justify-between text-[11px] text-stone-400 font-sans">
                  <span>By {story.author.name}</span>
                  {/* A plain span. A nested anchor or button here would be
                      invalid HTML and would add a second focus stop for one
                      destination. aria-hidden because the wrapping link already
                      carries the accessible name. */}
                  <span aria-hidden="true" className="text-[#D4A757] group-hover:translate-x-0.5 transition-transform">Read &rarr;</span>
                </div>
              </div>
              </Link>
            </article>
            );
          })}
        </div>
        )}
      </div>
    </section>
  );
};
