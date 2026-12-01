import 'server-only';
import { cache } from 'react';
import { getPublished, type SiteIdentityConfig } from './siteConfigService';
import { selectLogo, selectPrimaryLogo, type Branding, type BrandingTheme } from './brandingShared';
import { resolveResponsiveImage } from '../media/responsiveUrls';

/**
 * Site Identity & Branding resolver — the SERVER half (Stage 06-R, R-06).
 *
 * The selection rule itself lives in `./brandingShared`, which carries no
 * `server-only` marker so `components/SiteLogo.tsx` and the client chrome can
 * share the exact same implementation. This file adds only the part that needs
 * the database.
 *
 * THE RULE THIS FILE ENFORCES: branding must never be able to take the site —
 * or the admin login — down. Every failure mode (settings row absent, database
 * unreachable, JSON malformed, media deleted, URL invalid) lands on the same
 * safe answer: the built-in NFRGuide wordmark. It never throws and never
 * rejects.
 *
 * `cache()` is React's per-request memo, so a page rendering the header, the
 * footer and the Organization JSON-LD resolves branding ONCE per request.
 */

export type { Branding, BrandingTheme } from './brandingShared';
export { selectLogo, selectPrimaryLogo, isSafeLogoUrl, DEFAULT_LOGO_MAX_HEIGHT } from './brandingShared';

/** The published identity config, or `{}` if it cannot be read. Never throws. */
export const getPublishedIdentity = cache(async (): Promise<SiteIdentityConfig> => {
  try {
    return (await getPublished<SiteIdentityConfig>('identity')) ?? {};
  } catch {
    // Settings being unavailable is not an error a visitor should ever see.
    return {};
  }
});

/**
 * Branding for a SURFACE — `theme` is the colour of the band the logo will
 * sit on, not the colour of the page around it. The public header and
 * footer are both #0F1115, so they ask for `'dark'` even though the page
 * between them is cream.
 */
export async function resolveBranding(theme: BrandingTheme = 'light'): Promise<Branding> {
  const branding = selectLogo(await getPublishedIdentity(), theme);
  if (!branding.logoUrl) return branding;

  /**
   * SPEED-01 — the configured logo is a URL string, not a relation, so the
   * stored WebP variants and intrinsic dimensions are resolved through the one
   * shared URL resolver. A logo that is not a Media Library asset (an external
   * URL, a static file) resolves to nothing and renders exactly as before.
   *
   * Width/height are the ORIGINAL's intrinsic pixels, which is what the
   * `width`/`height` attributes are for: they give the browser the aspect ratio
   * so the header reserves the right box before the bytes arrive. `maxHeight`
   * continues to bound the rendered size in CSS, so the surface-aware selection
   * and the light/dark variants are untouched.
   */
  const responsive = await resolveResponsiveImage(branding.logoUrl);
  if (!responsive.srcSet && !responsive.width) return branding;
  return {
    ...branding,
    width: responsive.width,
    height: responsive.height,
    srcSet: responsive.srcSet,
  };
}

/**
 * The primary logo's URL for structured data, or null for none.
 *
 * Deliberately not `resolveBranding(...).logoUrl`: a publisher logo in
 * JSON-LD has no surface to match, so it must not change depending on which
 * theme override an editor has filled in.
 */
export async function resolvePublisherLogo(): Promise<string | null> {
  return selectPrimaryLogo(await getPublishedIdentity());
}
