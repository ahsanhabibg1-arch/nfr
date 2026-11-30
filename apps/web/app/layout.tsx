import type { Metadata } from 'next';
import './globals.css';
import { SITE_URL } from '@/lib/seo';
import { getPublishedIdentity, isSafeLogoUrl } from '@/lib/cms/branding';
import { ThemeProvider } from '@/components/ThemeProvider';
import { THEME_BOOT_SCRIPT } from '@/lib/theme/themeShared';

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
    <html lang="en" className="scroll-smooth" suppressHydrationWarning>
      <head>
        {/* Before any paint, so the first frame is already in the right theme. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,600;0,700;0,900;1,400;1,600;1,700&family=Plus+Jakarta+Sans:ital,wght@0,300;0,400;0,500;0,600;0,700;0,800;1,400&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="bg-surface text-content antialiased selection:bg-[#D4A757]/30 selection:text-[#0F1115]">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
