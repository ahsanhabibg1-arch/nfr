import type { Metadata } from 'next';
import { Playfair_Display, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
import { SITE_URL } from '@/lib/seo';
import { getPublishedIdentity, isSafeLogoUrl } from '@/lib/cms/branding';
import { ThemeProvider } from '@/components/ThemeProvider';
import { THEME_BOOT_SCRIPT } from '@/lib/theme/themeShared';

/**
 * SPEED-02 (PERF-03/PERF-04) — fonts are SELF-HOSTED, not fetched from Google
 * at runtime.
 *
 * WHAT WAS WRONG. `<head>` carried two `preconnect`s and a
 * `<link rel="stylesheet">` to `fonts.googleapis.com`. That stylesheet is
 * render-blocking AND it is the first link in a chain: the browser had to
 * resolve DNS for googleapis.com, open TLS, download the CSS, parse it, and
 * only then discover the `fonts.gstatic.com` WOFF2 URLs and start a SECOND
 * cross-origin fetch. That chain is the ~710 ms of render-blocking savings and
 * the critical-request-chain finding in the mobile report. No amount of
 * `display=swap` removes it, because `swap` governs text painting, not the
 * stylesheet that blocks the first paint.
 *
 * `next/font/google` resolves this at BUILD time: it downloads the font files
 * into the build output, emits `@font-face` rules into the app's own CSS, and
 * self-serves the WOFF2 from this origin. Result: no third-party origin on the
 * critical path, no render-blocking external stylesheet, one fewer DNS/TLS
 * handshake, and the font files are discovered from first-party CSS.
 *
 * WHY VARIABLE FONTS AND NO `weight` LIST. Both families are variable on
 * Google Fonts, so one file per style covers the entire weight range. The old
 * URL enumerated seven Playfair weights and six Jakarta weights, which is how
 * you end up downloading variants nothing uses; a variable axis makes the
 * question moot while still rendering 300-900 exactly as before.
 *
 * `display: 'swap'` is preserved from the old URL, so first paint still shows
 * fallback text rather than nothing. `next/font` additionally computes
 * `size-adjust` and the other metric overrides for the declared `fallback`
 * families, which is what keeps the swap from shifting layout — the old
 * external stylesheet provided no such metrics.
 */
const playfair = Playfair_Display({
  subsets: ['latin'],
  // Both roman and italic: the editorial type uses italic for decks and pull
  // quotes, and an omitted italic would be synthesised (slanted roman).
  style: ['normal', 'italic'],
  display: 'swap',
  variable: '--font-playfair',
  /**
   * NOT PRELOADED, deliberately — §3 "preload only genuinely critical fonts".
   *
   * Declaring both families with `preload` emits four `<link rel="preload">`
   * tags totalling ~134 KB at the highest fetch priority, which would then be
   * the heaviest thing on the critical path and would compete with the hero
   * image for the first connections — the exact failure SPEED-01 §5/§6 set out
   * to avoid, reintroduced through fonts. Measured: the hero is now 58 KB, so
   * preloaded fonts would outweigh it more than twofold.
   *
   * Dropping the preload does NOT push this to a late round trip: the
   * `@font-face` lives in the app's own first-party stylesheet, so the browser
   * discovers it while parsing CSS it has already fetched, over a connection
   * that is already open. Combined with `display: 'swap'` and the `size-adjust`
   * overrides computed against Georgia, the headline paints immediately in the
   * fallback and settles without a layout shift.
   */
  preload: false,
  // Georgia first, matching the old `--font-serif` stack, so the `size-adjust`
  // overrides next/font generates are computed against the family that
  // actually paints first.
  fallback: ['Georgia', 'Cambria', 'Times New Roman', 'Times', 'serif'],
});

/**
 * The SANS face IS preloaded: it paints the header, navigation, kickers, decks,
 * bylines and every CTA, so it is on screen in the first frame of every route.
 * One family's two styles is ~67 KB, which the hero can absorb.
 */
const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  style: ['normal', 'italic'],
  display: 'swap',
  variable: '--font-jakarta',
  preload: true,
  fallback: ['-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
});

const baseMetadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: 'NFRGuide — Independent Rodeo Editorial & Championship Coverage',
  description:
    'Independent rodeo editorial publication covering the National Finals Rodeo, championship competition, entertainment, and spectator guides.',
  openGraph: {
    type: 'website',
    siteName: 'NFRGuide',
  },
  twitter: { card: 'summary_large_image' },
};

export async function generateMetadata(): Promise<Metadata> {
  const { faviconUrl } = await getPublishedIdentity();
  return isSafeLogoUrl(faviconUrl)
    ? { ...baseMetadata, icons: { icon: faviconUrl } }
    : baseMetadata;
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    /* `suppressHydrationWarning`: the boot script below sets the theme
       attribute on <html> before React hydrates, so the client markup
       legitimately differs from the server's. Scoped to this one element. */
    <html
      lang="en"
      /*
        The two font variables are declared on <html> so `globals.css` can read
        them from `@theme`. The `preconnect`s and the Google stylesheet that
        used to sit in <head> are gone with the dependency they served — leaving
        a `preconnect` to an origin nothing contacts is a wasted handshake, not
        a free optimisation.
      */
      className={`scroll-smooth ${playfair.variable} ${jakarta.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Before any paint, so the first frame is already in the right theme. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="bg-surface text-content antialiased selection:bg-[#D4A757]/30 selection:text-[#0F1115]">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
