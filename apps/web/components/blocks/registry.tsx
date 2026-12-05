'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import type { BlockProps } from './blockProps';
import { slotStr, slotBool, slotAppearance, slotCardGap, slotEnum, slotHeroInfoItems, slotHeroActions } from './blockProps';
import {
  HERO_CONTENT_ALIGNS, HERO_PANEL_LAYOUTS, HERO_PANEL_SURFACES,
  HERO_PANEL_ACCENTS, HERO_PANEL_ACCENT_COLORS, HERO_INFO_ICONS, HERO_PANEL_SPACINGS, HERO_CTA_ALIGNS,
} from '@/lib/cms/heroPanel';
import { numProp } from '@/lib/cms/slotProps';
import { SECTION_LAYOUTS, type SectionLayout } from '@/lib/cms/sectionRegistry';
import { copyFromProps } from '@/components/sections/sectionCopy';
import { ROUTES, articleUrl } from '@/config/routes';
import type { Article, Discipline } from '@/types';
import type { HomeSlotData } from '@/lib/cms/homepageData';

import { EditorialHero } from '@/components/sections/EditorialHero';
import { LatestCoverage } from '@/components/sections/LatestCoverage';
import { QuickAccess } from '@/components/sections/QuickAccess';
import { CompetitionSection } from '@/components/sections/CompetitionSection';
import { PlanAndWatchSection } from '@/components/sections/PlanAndWatchSection';
import { EntertainmentSection } from '@/components/sections/EntertainmentSection';
import { EventsShoppingSection } from '@/components/sections/EventsShoppingSection';
import { MoreRodeoSection, type MoreRodeoHubCard, type MoreRodeoEventCard } from '@/components/sections/MoreRodeoSection';
import { LearningSection } from '@/components/sections/LearningSection';

import { RichTextBlock, ImageTextBlock, StatsBanner, CtaBanner, FaqBlock } from './PremiumBlocks';
import { LandingHeroBlock, LandingFeaturedBlock, LandingEmptyState, LandingGridBlock, CompetitionDisciplinesBlock } from './LandingBlocks';
import { DetailRelatedBlock, DetailCtaBlock } from './DetailBlocks';
import { DirectoryHeroBlock, DirectoryGridBlock, DirectoryCtaBlock } from './DirectoryBlocks';

type BlockComponent = React.FC<BlockProps>;

function hd(data: Record<string, unknown>): HomeSlotData {
  return data as unknown as HomeSlotData;
}

/**
 * FIX-02 — the three readers every article-driven band now shares.
 *
 * They live here, beside the one place that turns a stored slot into component
 * props, so the four sections cannot disagree about what `columns: "3"` means.
 * Each returns `undefined` when the property is unset, and each section keeps
 * its own default — which is what makes a layout saved before FIX-02 render
 * unchanged.
 */
function slotColumns(slot: BlockProps['slot']): 2 | 3 | 4 | undefined {
  if (slot.props.columns === undefined || slot.props.columns === null || slot.props.columns === '') return undefined;
  return numProp(slot.props, 'columns', 3, 2, 4) as 2 | 3 | 4;
}

function slotLayout(slot: BlockProps['slot'], fallback: SectionLayout): SectionLayout {
  const raw = slot.props.layout;
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim() as SectionLayout;
  return SECTION_LAYOUTS.includes(v) ? v : fallback;
}

/** The shared appearance / grid / footer-link bundle, ready to spread. */
function feedProps(slot: BlockProps['slot']) {
  return {
    appearance: slotAppearance(slot),
    columns: slotColumns(slot),
    cardGap: slotCardGap(slot),
  };
}

/**
 * Stage 08 Task H: no `useRouter` here any more. `EditorialHero` now renders
 * real `next/link` anchors, so the click handler that existed only to call
 * `router.push` is gone — along with one of the four `useRouter` dependencies
 * Stage 07 measured when it declined the server-component conversion.
 */
function EditorialHeroBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  const d = hd(data);
  if (!d.lead) return null;
  return (
    <EditorialHero
      leadArticle={d.lead}
      secondaryStories={d.secondary ?? []}
      heroImageUrl={slotStr(slot, 'heroImageUrl')}
      heroImageAlt={slotStr(slot, 'heroImageAlt')}
      /* SPEED-04A — the override's own derivatives, resolved server-side. */
      heroImageResponsive={d.heroOverride}
      kicker={copy.kicker}
      ctaText={copy.ctaText}
      /*
        MON-02 — the information & action panel.

        Every reader resolves an ABSENT property to the hero's pre-MON-02
        behaviour: the panel off, the button and the author row shown, and
        `undefined` for each presentation vocabulary so the component keeps its
        own default. A layout stored before MON-02 therefore produces identical
        markup, which is the §7 and §11 requirement rather than a hope.

        `slotBool`'s fallback is REQUIRED by its signature precisely so that
        this cannot be forgotten — see the comment on it in `blockProps.ts`.
      */
      infoPanelEnabled={slotBool(slot, 'infoPanelEnabled', false)}
      infoItems={slotHeroInfoItems(slot)}
      infoRowLabel={slotStr(slot, 'infoRowLabel')}
      infoRowValue={slotStr(slot, 'infoRowValue')}
      infoRowEnabled={slotBool(slot, 'infoRowEnabled', true)}
      infoRowIcon={slotEnum(slot, 'infoRowIcon', HERO_INFO_ICONS)}
      heroActions={slotHeroActions(slot)}
      showReadMore={slotBool(slot, 'showReadMore', true)}
      showAuthor={slotBool(slot, 'showAuthor', true)}
      contentAlign={slotEnum(slot, 'contentAlign', HERO_CONTENT_ALIGNS)}
      infoPanelLayout={slotEnum(slot, 'infoPanelLayout', HERO_PANEL_LAYOUTS)}
      infoPanelSurface={slotEnum(slot, 'infoPanelSurface', HERO_PANEL_SURFACES)}
      infoPanelAccent={slotEnum(slot, 'infoPanelAccent', HERO_PANEL_ACCENTS)}
      infoPanelAccentColor={slotEnum(slot, 'infoPanelAccentColor', HERO_PANEL_ACCENT_COLORS)}
      infoPanelSpacing={slotEnum(slot, 'infoPanelSpacing', HERO_PANEL_SPACINGS)}
      ctaAlign={slotEnum(slot, 'ctaAlign', HERO_CTA_ALIGNS)}
    />
  );
}

function LatestCoverageBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  const d = hd(data);
  if (!d.articles?.length) return null;
  /*
    SPEED-02 (BUG-01) — no `onSelectArticle` and no `useRouter`. The cards
    carry real `<Link href>`s now, so this block has no navigation to inject;
    the router hook here existed only to re-implement what an anchor does.
  */
  return (
    <LatestCoverage
      articles={d.articles}
      copy={copy}
      anchorId={`latest-coverage-${slot.id}`}
      /*
        FIX-02 — `featured-sidebar` is this block's existing presentation, so it
        is the fallback an absent or unrecognised `layout` resolves to.
      */
      layout={slotLayout(slot, 'featured-sidebar')}
      showFilters={slotBool(slot, 'showFilters', true)}
      {...feedProps(slot)}
    />
  );
}

function QuickAccessBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  const d = hd(data);
  const appearance = slotAppearance(slot);
  return (
    <QuickAccess
      copy={copy}
      /* Spacing and width only — see `QuickAccessProps.appearance`. */
      appearance={{ spacing: appearance.spacing, width: appearance.width }}
      columns={numProp(slot.props, 'columns', 5, 3, 5) as 3 | 4 | 5}
      cardGap={slotCardGap(slot)}
      items={(d.quickAccessLinks ?? []).map((qa) => ({
        id: qa.id,
        title: qa.label,
        description: qa.description,
        category: '',
        targetSectionId: '',
        targetRoute: qa.url,
      }))}
      onNavigateSection={(sectionId: string) => {
        document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth' });
      }}
    />
  );
}

function CompetitionBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  const d = hd(data);
  // SPEED-02 (BUG-01): the discipline cards render real `<Link href>`s.
  return (
    <CompetitionSection
      disciplines={d.disciplines ?? []}
      copy={copy}
      appearance={slotAppearance(slot)}
      showFilters={slotBool(slot, 'showFilters', true)}
    />
  );
}

function PlanAndWatchBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  const d = hd(data);
  /*
    HOME-02.04 - `layout` comes from the RESOLVED data, not from `slot.props`.
    The resolver reads it with `enumProp`, so an absent or hand-edited value
    becomes `grid` in exactly one place and the Builder preview, the published
    page and any test cannot disagree about what a stored value means.
  */
  return (
    <PlanAndWatchSection
      articles={d.articles ?? []}
      copy={copy}
      emptyReason={d.emptyReason}
      layout={d.layout}
      showFooterLink={slotBool(slot, 'showFooterLink', true)}
      {...feedProps(slot)}
      /* This block's grid has always been four across, unlike the default 3. */
      columns={slotColumns(slot) ?? 4}
    />
  );
}

function EntertainmentBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  return (
    <EntertainmentSection
      articles={hd(data).articles ?? []}
      copy={copy}
      emptyReason={hd(data).emptyReason}
      layout={slotLayout(slot, 'grid')}
      showFooterLink={slotBool(slot, 'showFooterLink', true)}
      {...feedProps(slot)}
    />
  );
}

function EventsShoppingBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  return (
    <EventsShoppingSection
      articles={hd(data).articles ?? []}
      copy={copy}
      emptyReason={hd(data).emptyReason}
      layout={slotLayout(slot, 'grid')}
      showFooterLink={slotBool(slot, 'showFooterLink', true)}
      {...feedProps(slot)}
    />
  );
}

function MoreRodeoBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  const d = hd(data);
  return (
    <MoreRodeoSection
      hubs={(d.hubs ?? []) as MoreRodeoHubCard[]}
      recurringEvents={(d.recurringEvents ?? []) as MoreRodeoEventCard[]}
      copy={copy}
      appearance={slotAppearance(slot)}
      defaultTab={slotStr(slot, 'defaultTab') === 'hubs' ? 'hubs' : 'events'}
    />
  );
}

function LearningBlock({ slot, data }: BlockProps) {
  const copy = copyFromProps(slot.props);
  const d = hd(data);
  /*
    HOME-02.07/.08 - the resolved content source travels with the data, so the
    section's link label and destination describe what it is actually showing
    instead of the compiled-in `/competition/` it used to assert.
  */
  return (
    <LearningSection
      articles={d.articles ?? []}
      copy={copy}
      emptyReason={d.emptyReason}
      sourceLabel={d.sourceLabel}
      sourceHref={d.sourceHref}
      layout={slotLayout(slot, 'grid')}
      {...feedProps(slot)}
    />
  );
}

export const blockRegistry: Record<string, BlockComponent> = {
  'editorial-hero': EditorialHeroBlock,
  'latest-coverage': LatestCoverageBlock,
  'quick-access': QuickAccessBlock,
  'competition': CompetitionBlock,
  'plan-and-watch': PlanAndWatchBlock,
  'entertainment': EntertainmentBlock,
  'events-shopping': EventsShoppingBlock,
  'more-rodeo': MoreRodeoBlock,
  'learning': LearningBlock,

  'rich-text-block': RichTextBlock,
  'image-text-block': ImageTextBlock,
  'stats-banner': StatsBanner,
  'cta-banner': CtaBanner,
  'faq-block': FaqBlock,
  // 'newsletter-signup' is RETIRED (Stage 05, owner decision D-11). With no
  // registry entry, PageRenderer skips a legacy slot: no form is rendered, no
  // input is presented, and no visitor data can be collected. The definition
  // remains in sectionRegistry marked `retired` so a layout stored before the
  // retirement stays valid and editable.

  'landing-hero': LandingHeroBlock,
  'landing-featured': LandingFeaturedBlock,
  'landing-empty': LandingEmptyState,
  'landing-grid': LandingGridBlock,
  'landing-competition-disciplines': CompetitionDisciplinesBlock,

  'detail-related': DetailRelatedBlock,
  'detail-cta': DetailCtaBlock,

  /**
   * Stage 07 Task F gave the directory hero and listing real renderers.
   *
   * `directory-hero` previously had its text read straight out of the resolved
   * slot by each route, so it produced no element and could not be selected on
   * the canvas, and its `heroImageUrl` was dropped. `directory-grid` was
   * `required: true` with no renderer at all — unremovable and invisible.
   * Both now render, which is what makes the Admin's "Editable" label true.
   */
  'directory-hero': DirectoryHeroBlock,
  'directory-grid': DirectoryGridBlock,
  'directory-cta': DirectoryCtaBlock,
};
