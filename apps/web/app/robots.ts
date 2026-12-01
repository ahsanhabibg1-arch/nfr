import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/seo';

// Server-generated robots policy (Batch 01 §12). Mirrors Phase 0 public/robots.txt
// and keeps /admin/ disallowed.
//
// No `host:` directive. It is NOT part of the robots.txt standard — only Yandex
// ever read it — and Google and Bing report it as an unrecognised line. Next's
// serializer also emits it verbatim, so `SITE_URL` produced
// `Host: https://nfrguide.com`, which is invalid even by Yandex's own rule that
// the value is a bare hostname with no scheme. The canonical host is already
// declared where crawlers actually look: the `rel=canonical` on every page, the
// absolute `Sitemap:` URL below, and the www -> apex 301.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: '/admin/' }],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
