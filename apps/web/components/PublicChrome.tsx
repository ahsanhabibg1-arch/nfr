'use client';

import React, { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { SiteHeader } from './SiteHeader';
import { SiteFooter } from './SiteFooter';
import { Discipline, SearchIndexItem } from '../types';
import { ROUTES, articleUrl } from '../config/routes';
import type { PublicNavigation } from '../lib/cms/navTypes';
import type { FooterConfig } from '../lib/cms/siteConfigService';
import type { Branding } from '../lib/cms/brandingShared';
import { AnnouncementBanner, type PublicAnnouncement } from './public/AnnouncementBanner';
import { GlobalBlockRenderer, type PublicGlobalBlock } from './public/GlobalBlockRenderer';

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
  nav?: PublicNavigation;
  /** Published Site Experience → Footer config. */
  footer?: FooterConfig;
  /** Active announcements, shown under the header on every public page. */
  announcements?: PublicAnnouncement[];
  /** Resolved Site Identity branding, resolved once by the server layout. */
  branding?: Branding | null;
  /** Global blocks placed "above the footer (all pages)". */
  footerTopBlocks?: PublicGlobalBlock[];
}

export const PublicChrome: React.FC<PublicChromeProps> = ({
  children,
  searchArticles = [],
  searchDisciplines = [],
  nav,
  footer,
  announcements = [],
  branding,
  footerTopBlocks = [],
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
      <main className="flex-1">{children}</main>
      {footerTopBlocks.length > 0 && <GlobalBlockRenderer blocks={footerTopBlocks} />}
      <SiteFooter sections={nav?.footerSections} academy={nav?.footerAcademy} config={footer} branding={branding} />
      {searchEverOpened && (
      <SearchModal
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
        searchArticles={searchArticles}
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
