import React from 'react';
import { resolveBranding } from '@/lib/cms/branding';
import { PublicChrome } from '@/components/PublicChrome';
import { getPublishedSearchIndex, getAllDisciplines, getPublicAuthorIndex } from '@/lib/content';
import { getPublicNavigation } from '@/lib/cms/navigationService';
import { getPublished, type FooterConfig } from '@/lib/cms/siteConfigService';
import { getActiveAnnouncements } from '@/lib/cms/announcementService';
import { getActiveBlocksForPlacement, getActivePromoBanners } from '@/lib/cms/globalBlockService';
import { isStaffDraftPreview } from '@/lib/cms/previewGuard';
import { BuilderEditorModeProvider } from '@/components/blocks/BuilderEditorMode';
import dynamic from 'next/dynamic';
import type { Metadata } from 'next';
import { unstable_cache } from 'next/cache';
import { getPublicVerificationTags, getPublicTracking, SEARCH_META_TAG } from '@/lib/cms/searchEngineService';
import { SiteTracking } from '@/components/analytics/SiteTracking';

/**
 * SPEED-02 (PERF-05) — the Page Builder canvas bridge is loaded only in editor
 * mode.
 *
 * It was already rendered conditionally (`{editorMode && ...}`), but a STATIC
 * import puts the module in the public route's client bundle regardless: every
 * reader downloaded and parsed the admin canvas bridge so that an
 * administrator previewing a draft inside the Builder iframe could use it.
 * Deferring it moves that code out of the reader's critical path entirely
 * while the editor path is unchanged.
 *
 * No `ssr: false` here: this layout is a Server Component, where that option is
 * rejected outright. It is also unnecessary — the bridge is a client component,
 * so `dynamic` puts it in its own chunk that is requested only when the
 * `editorMode` branch actually renders it.
 */
const BuilderCanvasBridge = dynamic(
  () => import('@/components/builder/BuilderCanvasBridge').then((m) => m.BuilderCanvasBridge),
);

export const revalidate = 300; // Refresh the client search index periodically.
/**
 * The cached reads for the public head.
 *
 * Cached HERE rather than inside the service, because `unstable_cache` needs
 * Next's per-request incremental cache: a service function wrapped in it
 * cannot be called from a test, a script or a job, which is a high price for a
 * caching detail. Tagging both means one `updateTag` in the admin action makes
 * a saved verification tag appear on the public site immediately instead of
 * when the ISR window happens to elapse.
 */
const cachedVerificationTags = unstable_cache(
  () => getPublicVerificationTags(),
  ['public-verification-tags'],
  { tags: [SEARCH_META_TAG] },
);
const cachedTracking = unstable_cache(
  () => getPublicTracking(),
  ['public-tracking-ids'],
  { tags: [SEARCH_META_TAG] },
);

/**
 * Search engine OWNERSHIP VERIFICATION tags, from the admin settings.
 *
 * WHY HERE AND NOT IN THE ROOT LAYOUT. These tags only need to be on the
 * public site — a verification service fetches the home page — and the root
 * layout also wraps `/admin`, which has no business carrying them. This layout
 * already reads the database and already revalidates, so the tags cost nothing
 * extra and refresh on the same schedule as everything else on the page.
 *
 * `getPublicVerificationTags` re-checks the allowlist and the token shape at
 * render time, so even a hand-edited database row cannot put an arbitrary meta
 * tag into the head.
 *
 * It returns only ENABLED records, which is what makes "disable" in the admin
 * actually remove the tag rather than merely grey out a row.
 */
export async function generateMetadata(): Promise<Metadata> {
  const tags = await cachedVerificationTags();
  if (tags.length === 0) return {};
  return {
    other: Object.fromEntries(tags.map((t) => [t.name, t.content])),
  };
}

export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  /**
   * Builder editor mode is established here, once, for every public route
   * (Stage 06 Task 4).
   *
   * `isStaffDraftPreview()` requires BOTH Next.js draft mode and the
   * `system.config` permission, so a visitor is never in editor mode and never
   * receives the canvas bridge. Doing it in the layout rather than in each page
   * means a route added by a later stage inherits the behaviour instead of
   * silently losing it.
   */
  const editorMode = await isStaffDraftPreview();

  const [searchArticles, searchDisciplines, searchAuthors, nav, footer, announcements, footerTopBlocks, promoBanners, branding] = await Promise.all([
    getPublishedSearchIndex(),
    getAllDisciplines(),
    // FIX-01 Task 01 — the author roster for the navbar search modal, in the
    // SAME parallel batch, so it costs no extra round trip per page.
    getPublicAuthorIndex(),
    getPublicNavigation(),
    getPublished<FooterConfig>('footer'),
    getActiveAnnouncements(2), // "two highest-priority announcements" — shown on every public page
    getActiveBlocksForPlacement('footer-top'),
    /**
     * MON-01 — the promotional slot's candidates.
     *
     * In the SAME parallel batch as everything else this layout already reads,
     * so the banner costs no extra round trip and adds no per-page query: one
     * query serves every public route, exactly as `footer-top` does. The
     * pathname match happens in `PromoBannerSlot`.
     */
    getActivePromoBanners(),
    // The chrome this feeds is two DARK bands — the header is #0F1115/95 and
    // the footer #0F1115 — so it takes the dark-surface override. It asked for
    // 'light' before, which meant an editor who uploaded a genuine
    // light-surface logo (dark ink, for pale backgrounds) got it rendered on
    // near-black and invisible. The cream page between the two bands never
    // shows the logo at all.
    resolveBranding('dark'),
  ]);

  return (
    <BuilderEditorModeProvider enabled={editorMode}>
      <PublicChrome
        searchArticles={searchArticles}
        searchDisciplines={searchDisciplines}
        searchAuthors={searchAuthors}
        nav={nav}
        footer={footer}
        announcements={announcements}
        footerTopBlocks={footerTopBlocks}
        promoBanners={promoBanners}
        branding={branding}
      >
        {children}
      </PublicChrome>
      {editorMode && <BuilderCanvasBridge />}
      {/*
        Third-party tracking, and ONLY when an administrator has switched it
        on with a valid id. Saving an id is configuration; enabling it loads
        script into every reader's browser, which is a different decision —
        so the two are separate and this renders nothing by default.
      */}
      <SiteTracking {...(await cachedTracking())} />
    </BuilderEditorModeProvider>
  );
}
