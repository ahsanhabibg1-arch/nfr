'use client';

import React, { useState, useRef } from 'react';
import { SiteLogo } from './SiteLogo';
import type { Branding } from '../lib/cms/brandingShared';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ROUTES } from '../config/routes';
import type { NavLink } from '../lib/cms/navTypes';
import { ThemeSwitcher } from './ThemeSwitcher';
import { BullThemeControl } from './BullThemeControl';
import { AccountMenu } from './account/AccountMenu';

interface SiteHeaderProps {
  /** Resolved Site Identity branding; omitted renders the wordmark. */
  branding?: Branding | null;
  onOpenSearch: () => void;
  navItems?: NavLink[];
}

// Static fallback mirrors the five canonical primary sections; used when the
// DB-backed navigation is empty or unavailable.
const NAV_FALLBACK: NavLink[] = [
  { name: 'NFR Competition', path: ROUTES.COMPETITION },
  { name: 'NFR Entertainment', path: ROUTES.ENTERTAINMENT },
  { name: 'NFR Events & Shopping', path: ROUTES.EVENTS_SHOPPING },
  { name: 'NFR Plan & Watch', path: ROUTES.PLAN_WATCH },
  { name: 'More Rodeo', path: ROUTES.MORE_RODEO },
].map((r) => ({ label: r.name, url: r.path, isExternal: false }));

/*
  Short enough to READ in the field it sits in. The old copy — "Search NFR
  events, rodeo, competitors..." — was written for an input that expanded to
  its own width on demand; in the permanent header field it is clipped
  mid-word at every breakpoint, which tells a reader less than nothing. The
  full phrasing still greets anyone who opens the search modal.
*/
const SEARCH_PLACEHOLDER = 'Search NFRGuide';

export const SiteHeader: React.FC<SiteHeaderProps> = ({ branding, onOpenSearch, navItems }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  /**
   * Whether the search field HAS FOCUS — not whether it exists.
   *
   * It used to mean "expanded": the input was collapsed to zero width behind
   * a trigger, so the only thing on the header was a word, and a reader
   * looking for a search box could not see one. It is permanent now, and this
   * flag only widens it and lifts its border while someone is typing.
   */
  const [searchFocused, setSearchFocused] = useState(false);
  const [query, setQuery] = useState('');
  const pathname = usePathname();
  const router = useRouter();
  const navLinks = navItems && navItems.length > 0 ? navItems : NAV_FALLBACK;

  const searchFormRef = useRef<HTMLFormElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const doSearch = () => {
    const q = query.trim();
    if (q) router.push(`/search/?q=${encodeURIComponent(q)}`); // existing route + query contract
    setQuery('');
    searchInputRef.current?.blur();
  };
  const submitSearch = (e: React.FormEvent) => { e.preventDefault(); doSearch(); };

  // Escape clears a half-typed query first and only gives up focus when there
  // is nothing left to clear, which is how a browser's own search field behaves.
  const onSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    if (query) setQuery(''); else searchInputRef.current?.blur();
  };

  return (
    <>
      {/* Sticky Editorial Header */}
      {/* `data-nfr-fixed-surface`: the masthead is charcoal in BOTH themes — it
          is part of the identity, not a light surface waiting to be inverted. */}
      <header data-nfr-fixed-surface className="sticky top-0 z-40 w-full bg-[#0F1115]/95 backdrop-blur-md border-b border-white/10 transition-colors">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 h-18 flex items-center justify-between gap-4">
          {/* Zone 1: Brand Wordmark */}
          <Link
            href="/"
            className="max-w-[52%] shrink-0 group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D4A757] rounded-sm py-1 xl:max-w-48"
          >
            <span className="font-serif text-2xl sm:text-3xl font-extrabold tracking-tight text-white uppercase group-hover:text-[#D4A757] transition-colors">
              <SiteLogo branding={branding} wordmarkLead="NFR" wordmarkAccent="Guide" />
            </span>
          </Link>

          {/* Zone 2: Five Primary Navigation Links (centered) */}
          <nav
            /* No `min-w-0` here: every link is `whitespace-nowrap shrink-0`,
               so a nav allowed to shrink below its content does not reflow —
               its links simply overlap the wordmark and the search field. */
            className="hidden xl:flex flex-1 items-center justify-center gap-3 2xl:gap-5 text-xs font-semibold tracking-wider uppercase font-sans text-stone-300"
            aria-label="Primary Navigation"
          >
            {navLinks.map((item) => {
              const isActive = !item.isExternal && (pathname === item.url || pathname.startsWith(item.url));
              return (
                <Link
                  key={item.url}
                  href={item.url}
                  target={item.isExternal ? '_blank' : undefined}
                  rel={item.isExternal ? 'noopener noreferrer' : undefined}
                  className={`whitespace-nowrap shrink-0 py-2 transition-colors relative hover:text-white ${
                    isActive ? 'text-[#D4A757] font-bold' : 'text-stone-300'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span className="absolute bottom-0 left-0 w-full h-[2px] bg-[#D4A757]" aria-hidden="true" />
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Zone 3: Actions (animated desktop search + mobile toggle) */}
          {/*
            `min-w-0` instead of `shrink-0`: the search field made this zone
            wide enough to push the bar past its own 1280px container, and at
            ~1300px that spilled off-screen and produced a horizontal
            scrollbar. Letting the zone give ground means a tight header
            narrows the field rather than overflowing the page.
          */}
          <div className="flex items-center gap-2 min-w-0">
            {/* Animated expandable search (desktop/tablet-wide). Submits to the existing
                /search/ route; ⌘K global modal (PublicChrome) still works for power users. */}
            {/*
              A SEARCH FIELD THE READER CAN SEE.

              This was a word that opened an input: the field was held at zero
              width and zero opacity until the trigger was clicked, so nothing
              on the header looked like a place to type. It is now always
              present from xl up, and focus
              only widens it — the magnifier is the submit control, a clear
              button appears once there is something to clear, and the whole
              thing keeps the gold focus treatment the rest of the site uses.

              Narrower than xl the header has no room for it; those widths
              reach search through the drawer and the global modal instead.
            */}
            <form
              ref={searchFormRef}
              role="search"
              onSubmit={submitSearch}
              className="hidden xl:flex items-center min-w-0"
            >
              <div
                /* `min-w-[118px]`: the actions row may give ground, but not to
                   the point where the field is a 40px stub with no visible
                   placeholder — which is what adding the bull to this row did. */
                className={`relative flex items-center min-w-[118px] rounded-sm border transition-[width,background-color,border-color] duration-200 ease-out motion-reduce:transition-none ${
                  searchFocused
                    ? 'w-48 2xl:w-64 bg-white/10 border-[#D4A757]'
                    : 'w-36 2xl:w-52 bg-white/5 border-white/15 hover:border-white/30'
                }`}
              >
                <button
                  type="submit"
                  aria-label="Search"
                  className="absolute left-0 inset-y-0 flex items-center px-2 text-[#D4A757] hover:text-white transition-colors cursor-pointer"
                >
                  <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                </button>
                <input
                  ref={searchInputRef}
                  type="search"
                  name="q"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onSearchKeyDown}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => setSearchFocused(false)}
                  placeholder={SEARCH_PLACEHOLDER}
                  aria-label="Search NFRGuide"
                  /*
                    The right padding is only reserved when the clear button is
                    actually there. Five long nav items leave this field about
                    160px, and a permanent 32px gutter ate enough of that to
                    clip the placeholder mid-word — the very thing the visible
                    field was meant to fix.
                  */
                  className={`w-full bg-transparent pl-8 py-1.5 text-xs text-white placeholder:text-stone-400 focus:outline-none [&::-webkit-search-cancel-button]:appearance-none ${query ? 'pr-7' : 'pr-2'}`}
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => { setQuery(''); searchInputRef.current?.focus(); }}
                    className="absolute right-0 inset-y-0 flex items-center px-2 text-stone-400 hover:text-white transition-colors cursor-pointer"
                  >
                    <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
            </form>

            {/*
              THE LIVING NAVBAR (TH-02).

              `self-stretch` is what makes this work: the actions row is
              `items-center`, so a `h-full` child would measure against the
              row's content height and leave the animal floating mid-bar.
              Stretching it to the masthead's own height puts the grass on the
              bar's bottom edge — which is the ground — and lets the tail hang
              past it into the page.

              The sun/moon button that used to sit here is gone: two controls
              for one setting in the same bar is one too many, and the bull is
              the one the design is built around. System stays reachable from
              the mobile drawer's Appearance section.
            */}
            <BullThemeControl className="hidden lg:flex self-stretch" />

            {/* Phones get a recognisable, tappable bull of its own. */}
            <BullThemeControl size="compact" className="lg:hidden self-stretch" />

            {/* Profile last, so it reads first from the right. */}
            <AccountMenu variant="desktop" />

            {/* Mobile Menu Hamburger */}
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="xl:hidden p-2 text-stone-300 hover:text-white transition-colors"
              aria-label="Open mobile navigation menu"
              aria-expanded={mobileMenuOpen}
            >
              <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      {/* Accessible Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div 
          className="fixed inset-0 z-50 xl:hidden flex justify-end bg-black/75 backdrop-blur-sm animate-fade-in"
          role="dialog"
          aria-modal="true"
        >
          <div 
            className="w-full max-w-xs sm:max-w-sm h-full bg-[#0F1115] border-l border-white/10 text-white flex flex-col p-6 shadow-2xl overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Top */}
            <div className="flex items-center justify-between pb-4 border-b border-white/10">
              <Link
                href="/"
                onClick={() => setMobileMenuOpen(false)}
                className="font-serif text-xl font-bold uppercase text-white"
              >
                <SiteLogo branding={branding} wordmarkLead="NFR" wordmarkAccent="Guide" />
              </Link>
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-stone-400 hover:text-white"
                aria-label="Close mobile menu"
              >
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Mobile Search Button */}
            <div className="my-5">
              <button
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenSearch();
                }}
                className="w-full flex items-center gap-2 px-3.5 py-2.5 bg-white/5 border border-white/10 rounded-sm text-xs font-sans text-stone-300"
              >
                <svg className="w-4 h-4 text-[#D4A757]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                Search editorial archive...
              </button>
            </div>

            {/* Primary Section Links */}
            <div className="space-y-1">
              <div className="text-[10px] font-mono uppercase tracking-widest text-stone-500 mb-2">
                Primary Sections
              </div>
              {navLinks.map((item) => {
                const isActive = !item.isExternal && pathname === item.url;
                return (
                  <Link
                    key={item.url}
                    href={item.url}
                    target={item.isExternal ? '_blank' : undefined}
                    rel={item.isExternal ? 'noopener noreferrer' : undefined}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`w-full py-3 px-3 text-sm font-sans tracking-wide uppercase rounded transition-colors flex items-center justify-between ${
                      isActive
                        ? 'bg-white/10 text-[#D4A757] font-bold'
                        : 'text-stone-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span className="text-stone-600">&rarr;</span>
                  </Link>
                );
              })}
            </div>

            {/* Reader/Staff account menu (mobile) */}
            {/* The drawer is where a phone reaches the switcher: the masthead
                has no room for it below xl. */}
            <div className="mt-6 pt-6 border-t border-white/10">
              <div className="text-[10px] font-mono uppercase tracking-widest text-stone-500 mb-2">Appearance</div>
              <ThemeSwitcher className="!px-3 !h-9 border border-white/15" />
            </div>

            <AccountMenu variant="mobile" />

            {/* Spectator Hubs — quick internal links inside the mobile drawer */}
            <div className="mt-6 pt-6 border-t border-white/10 space-y-2">
              <div className="text-[10px] font-mono uppercase tracking-widest text-stone-500 mb-2">
                Quick Spectator Hubs
              </div>
              <Link
                href="/competition/"
                onClick={() => setMobileMenuOpen(false)}
                className="block w-full py-2.5 px-3 text-left text-xs text-stone-300 hover:text-white hover:bg-white/5 rounded"
              >
                &bull; The Seven Championship Disciplines
              </Link>
              <Link
                href="/plan-watch/"
                onClick={() => setMobileMenuOpen(false)}
                className="block w-full py-2.5 px-3 text-left text-xs text-stone-300 hover:text-white hover:bg-white/5 rounded"
              >
                &bull; How to Watch
              </Link>
              <Link
                href="/rodeo-events/"
                onClick={() => setMobileMenuOpen(false)}
                className="block w-full py-2.5 px-3 text-left text-xs text-stone-300 hover:text-white hover:bg-white/5 rounded"
              >
                &bull; Rodeo Events Directory
              </Link>
            </div>

            {/* Footer inside mobile menu */}
            <div className="mt-auto pt-6 border-t border-white/10 text-[11px] text-stone-500 font-sans">
              <p>Independent rodeo editorial publication.</p>
              <p className="mt-1 text-stone-600">Not affiliated with PRCA or Las Vegas Events.</p>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
