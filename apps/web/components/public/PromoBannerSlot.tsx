'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { PromoBanner } from './PromoBanner';
import { findPromoBanner } from '../../lib/content/promoBannerSchema';
import { normalizePagePath } from '../../lib/cms/globalBlockContent';
import type { PublicPromoBanner } from '../../lib/cms/globalBlockService';

/**
 * MON-01 — which promotional banner this page gets, and whether it gets one.
 *
 * WHY THIS IS A CLIENT COMPONENT WHEN THE BANNER ITSELF IS NOT.
 *
 * The slot sits in the shared public layout, below the masthead and above the
 * page's own content. A layout has no pathname: `usePathname` is the only way
 * to learn one without reading a request header, and reading a header would opt
 * every public route out of static rendering — trading the site's ISR for a
 * targeting rule.
 *
 * So the SERVER does the database work and the visibility filtering (enabled,
 * published, archived, inside its schedule window — all in
 * `getActivePromoBanners`), and this component does the one thing only the
 * route knows: match the path. `usePathname` resolves during server-side
 * rendering too, so the banner is in the initial HTML at its final size. There
 * is no second pass, no fetch, no animation and therefore no layout shift.
 *
 * WHAT NEVER REACHES THE BROWSER: an unpublished draft, a disabled block, an
 * archived block, an expired block, or a raw placement rule. The server has
 * already reduced targeting to `paths: string[] | null`, so the only
 * promotional data in the payload is a banner that is live right now.
 */

/**
 * Public route prefixes that must never carry a promotion.
 *
 * `/admin`, `/api`, the health check and the static asset routes are outside
 * the `(public)` route group entirely, so this layout never renders for them
 * and they need no entry here. What DOES live inside the group, and must still
 * be excluded, is the account and authentication area: a promotional band above
 * a sign-in form is both a conversion distraction and a credibility problem on
 * the one screen where a visitor is typing a password.
 *
 * Matched as normalised path prefixes, so `/login/` and `/login/whatever/` are
 * both covered and a hypothetical public `/accounts-payable/` page is not.
 */
const EXCLUDED_PREFIXES = [
  '/login/', '/register/', '/forgot-password/', '/reset-password/', '/account/',
] as const;

function isExcluded(path: string): boolean {
  return EXCLUDED_PREFIXES.some((p) => path === p || path.startsWith(p));
}

/** Whether a banner's targeting admits this path. `null` paths = every page. */
function targets(banner: PublicPromoBanner, path: string): boolean {
  if (banner.paths === null) return true;
  return banner.paths.includes(path);
}

export const PromoBannerSlot: React.FC<{ banners: PublicPromoBanner[] }> = ({ banners }) => {
  const pathname = usePathname();
  if (!banners || banners.length === 0) return null;

  const path = normalizePagePath(pathname);
  if (isExcluded(path)) return null;

  /**
   * THE FIRST MATCH ONLY — the no-duplicates rule, in one line.
   *
   * The server ordered the candidates by priority then creation date, so a
   * sitewide banner and a homepage-specific one both matching `/` resolve to
   * the higher-priority of the two rather than stacking two promotional bands
   * above the lead story.
   */
  const chosen = banners.find((b) => targets(b, path));
  if (!chosen) return null;

  const promo = findPromoBanner(chosen.body);
  /**
   * A block placed at `site-promo` whose body is rich content rather than a
   * banner renders NOTHING here.
   *
   * That is deliberate rather than a fallback to the message-strip shell: this
   * placement is a promotional slot with its own layout contract, and quietly
   * drawing an unrelated reusable block below the navigation on every page of
   * the site would be a surprise of exactly the kind §11 forbids.
   */
  if (!promo) return null;

  return <PromoBanner promo={promo} blockId={chosen.id} responsive={chosen.responsive} />;
};
