'use client';

import React, { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { SiteHeader } from './SiteHeader';
import { SiteFooter } from './SiteFooter';
import { Discipline, SearchIndexItem, AuthorIndexItem } from '../types';
import { ROUTES, articleUrl } from '../config/routes';
import type { PublicNavigation } from '../lib/cms/navTypes';
import type { FooterConfig } from '../lib/cms/siteConfigService';
import type { Branding } from '../lib/cms/brandingShared';
import { AnnouncementBanner, type PublicAnnouncement } from './public/AnnouncementBanner';
import { GlobalBlockRenderer, type PublicGlobalBlock } from './public/GlobalBlockRenderer';
import { PromoBannerSlot } from './public/PromoBannerSlot';
import type { PublicPromoBanner } from '../lib/cms/globalBlockService';

/**
 * SPEED-02 (PERF-05) — the search modal is loaded ON FIRST OPEN, not with the
 * page.
 *
 * It was a static import rendered unconditionally with `isOpen={false}`, so its
 * code was parsed and hydrated on every public page view for a dialog most
 * visitors never open. It is also the single heaviest non-chrome client
 * component on the public side.
 *
 * `ssr: false` is correct rather than merely convenient: the modal renders
 * nothing until opened, so there is no server markup to match and nothing for
 * a crawler to miss. The ⌘K / Ctrl+K handler stays in this component, so the
 * shortcut keeps working and is what triggers the load.
 */
const SearchModal = dynamic(() => import('./SearchModal').then((m) => m.SearchModal), {
  ssr: false,
});

/**
 * Client chrome for the public site: owns the search-modal state and the global
 * ⌘K / Ctrl+K shortcut. The search index, disciplines and navigation menus are
 * fetched server-side (DB-backed, with a static fallback) and passed in as props.
 */
export interface PublicChromeProps {
  children: React.ReactNode;
  searchArticles?: SearchIndexItem[];
  searchDisciplines?: Discipline[];
  /** FIX-01 Task 01 — public author profiles for the navbar search modal. */
  searchAuthors?: AuthorIndexItem[];
  nav?: PublicNavigation;
  /** Published Site Experience → Footer config. */
  footer?: FooterConfig;
  /** Active announcements, shown under the header on every public page. */
  announcements?: PublicAnnouncement[];
  /** Resolved Site Identity branding, resolved once by the server layout. */
  branding?: Branding | null;
  /** Global blocks placed "above the footer (all pages)". */
  footerTopBlocks?: PublicGlobalBlock[];
  /**
   * MON-01 — published promotional banners placed at `site-promo`, already
   * filtered to those that are live right now. Which one (if any) this page
   * shows is decided by `PromoBannerSlot` from the pathname.
   */
  promoBanners?: PublicPromoBanner[];
}

export const PublicChrome: React.FC<PublicChromeProps> = ({
  children,
  searchArticles = [],
  searchDisciplines = [],
  searchAuthors = [],
  nav,
  footer,
  announcements = [],
  branding,
  footerTopBlocks = [],
  promoBanners = [],
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  /**
   * Sticky: set once and never cleared. Mounting the modal only while
   * `searchOpen` is what defers its chunk, but unmounting it on close would
   * throw away the query the reader typed, so a reopen would start blank. This
   * flag keeps the component mounted after the first open, so behaviour after
   * that point is identical to the old always-mounted version.
   */
  const [searchEverOpened, setSearchEverOpened] = useState(false);
  const openSearch = React.useCallback(() => {
    setSearchEverOpened(true);
    setSearchOpen(true);
  }, []);
  const router = useRouter();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F3EA]">
      <SiteHeader onOpenSearch={openSearch} navItems={nav?.header} branding={branding} />
      {announcements.length > 0 && <AnnouncementBanner announcements={announcements} />}
      {/*
        MON-01 — the promotional slot: below the masthead, below the
        announcement strip, and ABOVE `<main>`.

        Above `main` rather than inside it because the banner is complementary
        site furniture rather than this page's content — the same reason it
        renders as an `aside`. On the homepage that places it above the "Lead
        Editorial Feature" kicker, which is what §3 requires, and it does so
        without the homepage having to know the banner exists.

        It is NOT inside the navigation and it is NOT sticky: `SiteHeader` is
        untouched and nothing here is positioned.
      */}
      <PromoBannerSlot banners={promoBanners} />
      <main className="flex-1">{children}</main>
      {/*
        SPEED-04A — `footer-top` sits immediately above the footer, so it is
        below the fold on every page and on every viewport. It was nonetheless
        rendering its banner media eagerly at high priority (see the note in
        `HomeView` for the full reasoning).
      */}
      {footerTopBlocks.length > 0 && <GlobalBlockRenderer blocks={footerTopBlocks} eager={false} />}
      <SiteFooter sections={nav?.footerSections} academy={nav?.footerAcademy} config={footer} branding={branding} />
      {searchEverOpened && (
      <SearchModal
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
        searchArticles={searchArticles}
        searchAuthors={searchAuthors}
        searchDisciplines={searchDisciplines}
        onSelectArticle={(a) => {
          setSearchOpen(false);
          router.push(articleUrl(a));
        }}
        onSelectDiscipline={(d) => {
          setSearchOpen(false);
          router.push(ROUTES.DISCIPLINE(d.slug));
        }}
        onSubmitQuery={(q) => {
          setSearchOpen(false);
          router.push(`/search/?q=${encodeURIComponent(q)}`);
        }}
      />
      )}
    </div>
  );
};

export default PublicChrome;
