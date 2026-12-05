import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IMAGE_SIZES, buildResponsiveSources } from '../lib/media/imageMeta';

/**
 * SPEED-04 — focused regressions for the three defects this mission confirmed
 * on the production homepage.
 *
 * WHAT MAKES THESE DIFFERENT FROM THE SPEED-01 TESTS. Those assert that the
 * responsive machinery works, and they passed throughout — because the
 * machinery was never broken. What was broken, in all three cases below, was a
 * SURFACE THAT NEVER CALLED IT:
 *
 *   A. the editorial hero dropped responsive delivery whenever an operator
 *      overrode its image from the Media Library (the LCP element, 132.6 KiB
 *      instead of 37.7 KiB, preloaded at high priority),
 *   B. `getActiveBlocksForPlacement` resolved no derivatives at all, so the
 *      same promotional banner got a `srcset` in one slot and not in another,
 *   C. a blanket `/api/:path*` header rule overrode the media route's own
 *      one-year immutable policy with `no-store`, for every CMS image.
 *
 * So each test here renders or inspects the CALL SITE, not the helper.
 */

/* ───────────────────────── SPEED-04A: the hero override ──────────────── */

const MEDIA = '/api/media/2026/12/2b145686-378f-4258-b912-a9f02f5e9c78.webp';
const OVERRIDE_SRCSET =
  '/api/media/2026/12/2b145686-378f-4258-b912-a9f02f5e9c78__thumb.webp 320w, '
  + '/api/media/2026/12/2b145686-378f-4258-b912-a9f02f5e9c78__md.webp 768w';

async function heroHtml(props: Record<string, unknown>): Promise<string> {
  vi.doMock('next/navigation', () => ({
    useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} }),
    usePathname: () => '/',
    useSearchParams: () => new URLSearchParams(),
  }));
  const { EditorialHero } = await import('../components/sections/EditorialHero');
  const article = (id: string, image: string) => ({
    id, slug: `s-${id}`, title: `Story ${id}`, deck: 'deck', category: 'Competition',
    subcategory: 'Bull Riding', readTime: '6 min read', heroImage: image,
    author: { name: 'Reporter', role: 'Staff' },
  } as never);
  return renderToStaticMarkup(React.createElement(EditorialHero, {
    leadArticle: article('lead', '/assets/images/hero_bull_riding_1793166440262.jpg'),
    secondaryStories: [],
    ...props,
  } as never));
}

describe('SPEED-04A — a Page Builder hero image override is delivered responsively', () => {
  it('advertises the override\'s OWN derivatives, sized for the hero stage', async () => {
    const html = await heroHtml({
      heroImageUrl: MEDIA,
      heroImageAlt: 'Bull rider leaving the chute',
      heroImageResponsive: { srcSet: OVERRIDE_SRCSET, width: 1600, height: 900 },
    });

    expect(html).toContain(`srcSet="${OVERRIDE_SRCSET}"`);
    /*
      `heroStage`, the measured container arithmetic — not `lead`, which claims
      760px and would make a 1216px stage pick a 768w candidate and paint it
      soft. Pinned because this is the LCP element.
    */
    expect(html).toContain(`sizes="${IMAGE_SIZES.heroStage}"`);
    expect(html).toContain('width="1600"');
    expect(html).toContain('height="900"');
    // Still the LCP candidate: eager, high priority, never a sync decode.
    expect(html).toContain('loading="eager"');
    expect(html).toContain('fetchPriority="high"');
    expect(html).not.toContain('decoding="sync"');

    /*
      THE PRELOAD AND THE ELEMENT MUST AGREE. React hoists a
      `<link rel="preload" as="image">` from an eager high-priority image and
      copies `imageSrcSet`/`imageSizes` from it. Before this fix the element
      had neither, so the preload named the bare 1600px original and fetched it
      FIRST — the single worst version of this bug. If the two ever disagree
      the browser resolves two different candidates and downloads twice.
    */
    expect(html).toContain('<link rel="preload" as="image"');
    expect(/imageSrcSet="([^"]+)"/.exec(html)?.[1]).toBe(OVERRIDE_SRCSET);
    expect(/imageSizes="([^"]+)"/.exec(html)?.[1]).toBe(IMAGE_SIZES.heroStage);
  });

  it('never advertises the LEAD ARTICLE\'s derivatives for a different picture', async () => {
    const html = await heroHtml({
      heroImageUrl: MEDIA,
      heroImageResponsive: { srcSet: OVERRIDE_SRCSET, width: 1600, height: 900 },
    });
    // The lead article's own static ladder must not leak into the override's
    // srcset: they are two different photographs.
    expect(html).not.toMatch(/hero_bull_riding_1793166440262\.\d+\.[0-9a-f]{8}\.webp/);
    expect(html).toContain(MEDIA);
  });

  it('renders exactly as before when the override cannot be resolved', async () => {
    /*
      The admin's client-side preview cannot call a `server-only` resolver, and
      a hand-typed or external URL has no asset behind it. Both must keep
      today's behaviour — the original, no srcset, no sizes — rather than fail.
    */
    const html = await heroHtml({ heroImageUrl: 'https://cdn.example.com/promo.jpg' });
    expect(html).toContain('https://cdn.example.com/promo.jpg');
    expect(html).not.toContain('srcSet');
    expect(html).not.toContain('sizes=');
  });

  it('leaves the no-override path untouched: the lead article\'s own ladder', async () => {
    const html = await heroHtml({});
    expect(html).toMatch(/hero_bull_riding_1793166440262\.320\.[0-9a-f]{8}\.webp 320w/);
    expect(html).toContain(`sizes="${IMAGE_SIZES.heroStage}"`);
  });
});

/* ───────── SPEED-04A: a below-the-fold banner is not a hero ──────────── */

describe('SPEED-04A — promotional banner loading priority follows the region', () => {
  const banner = {
    type: 'promoBanner' as const,
    headline: 'Championship coverage',
    media: { kind: 'image', url: MEDIA, alt: 'Arena' },
  };
  const shell = async (props: Record<string, unknown>) => {
    const { GlobalBlockShell } = await import('../components/public/GlobalBlockRenderer');
    return renderToStaticMarkup(React.createElement(GlobalBlockShell, {
      block: { id: 'b1', type: 'MESSAGE', body: [banner] },
      ...props,
    } as never));
  };

  it('keeps a band eager and high-priority when the caller says nothing', async () => {
    /*
      THE BACKWARD-COMPATIBILITY CASE, and the reason `eager` defaults to
      `undefined` rather than to `false`: every call site that has not been
      told where it sits — section pages, category pages, article regions —
      must render byte-identically to before SPEED-04A.
    */
    const html = await shell({});
    expect(html).toContain('loading="eager"');
    expect(html).toContain('fetchPriority="high"');
  });

  it('makes a below-the-fold region lazy and drops its high priority', async () => {
    /*
      `homepage-bottom` is the last thing on the page and `footer-top` sits
      above the footer, yet both were fetching banner media eagerly at HIGH
      priority — and React hoists a preload from such an element, so an
      end-of-page banner was contending with the hero for the first
      connections. Nothing about the banner's appearance changes.
    */
    const html = await shell({ eager: false });
    expect(html).toContain('loading="lazy"');
    expect(html).not.toContain('fetchPriority="high"');
    // Still the same picture, still responsive-ready, still decoded async.
    expect(html).toContain(MEDIA);
    expect(html).toContain('decoding="async"');
  });

  it('leaves a mid-article card lazy, as it already was', async () => {
    const html = await shell({ inline: true });
    expect(html).toContain('loading="lazy"');
    expect(html).not.toContain('fetchPriority="high"');
  });
});

/* ──────────────── SPEED-04B: the media cache-header rules ────────────── */

interface HeaderRule { source: string; headers: { key: string; value: string }[] }

async function headerRules(): Promise<HeaderRule[]> {
  const mod = await import('../next.config.mjs');
  const config = (mod.default ?? mod) as { headers: () => Promise<HeaderRule[]> };
  return config.headers();
}

const ccOf = (r: HeaderRule) =>
  r.headers.find((h) => h.key.toLowerCase() === 'cache-control')?.value;

describe('SPEED-04B — the cache rules, and the route they must not reach', () => {
  it('excludes /api/media from the blanket no-store rule', async () => {
    const rules = await headerRules();
    const api = rules.filter((r) => r.source.startsWith('/api/'));
    expect(api).toHaveLength(1);

    /*
      THE ONE THING THAT MATTERS, and it is a negation: media must NOT match.

      A `source` that fails to match is silently ignored rather than rejected
      — the trap the SPEED-01 variant rule fell into twice — so the pattern is
      pinned here AND verified over HTTP (see the mission report). Measured on
      production before this change, every CMS image came back `no-store` with
      `cf-cache-status: BYPASS`, because this rule overrode the handler's own
      `public, max-age=31536000, immutable`.
    */
    expect(api[0].source).toBe('/api/:path((?!media/).*)');
    expect(ccOf(api[0])).toBe('no-store');

    /*
      AND NO RULE MAY RE-ADD A STATIC POLICY FOR MEDIA. That would be the
      obvious fix and it would be a LEAK: the same route serves DRAFT and
      ARCHIVED assets with `private, no-store`, and a config rule cannot tell
      a draft from a published asset. The per-asset decision has to stay in the
      handler, where the visibility check already is.
    */
    for (const r of rules) {
      expect(r.source, r.source).not.toMatch(/^\/api\/media/);
    }
  });

  it('keeps immutable caching for content-addressed variants only', async () => {
    const rules = await headerRules();
    const immutable = rules.filter((r) => ccOf(r)?.includes('immutable'));
    expect(immutable).toHaveLength(1);
    expect(immutable[0].source).toBe('/assets/images/responsive/:path*');
    expect(ccOf(immutable[0])).toContain('max-age=31536000');
  });

  it('gives the non-content-addressed originals a bounded, revalidating TTL', async () => {
    const rules = await headerRules();
    const originals = rules.filter((r) => r.source === '/assets/images/:path*');
    expect(originals).toHaveLength(1);
    const cc = ccOf(originals[0])!;
    /*
      A day, not a year, and explicitly NOT `immutable`: these filenames carry
      no content hash, so a replaced image must be able to supersede a cached
      copy. `stale-while-revalidate` keeps the repeat visit instant anyway.
    */
    expect(cc).toContain('max-age=86400');
    expect(cc).toContain('stale-while-revalidate=');
    expect(cc).not.toContain('immutable');
  });

  it('orders the two /assets/images rules so the variant rule wins', async () => {
    const rules = await headerRules();
    const broad = rules.findIndex((r) => r.source === '/assets/images/:path*');
    const variants = rules.findIndex((r) => r.source === '/assets/images/responsive/:path*');
    expect(broad).toBeGreaterThanOrEqual(0);
    expect(variants).toBeGreaterThanOrEqual(0);
    /*
      `/assets/images/responsive/x.webp` matches BOTH sources. For one header
      key the last matching rule wins, so reversing these two would silently
      drop every generated variant from a year to a day. Verified over HTTP as
      well as here.
    */
    expect(variants).toBeGreaterThan(broad);
  });

  it('still forbids caching for admin pages and the rest of the API', async () => {
    const rules = await headerRules();
    const admin = rules.find((r) => r.source === '/admin/:path*');
    expect(ccOf(admin!)).toContain('no-store');
    const api = rules.find((r) => r.source.startsWith('/api/'));
    expect(ccOf(api!)).toBe('no-store');
  });
});

/* ─────────── SPEED-04B: the media route's own per-asset policy ────────── */

describe('SPEED-04B — the media route decides per asset, not per path', () => {
  it('states immutable for a public asset and no-store for everything else', async () => {
    /*
      Read as source rather than invoked, because invoking it needs Prisma, the
      storage adapter and a request. What this guards is narrow and exact: the
      header must remain a CONDITIONAL on the resolved visibility. The HTTP
      proof that both branches are now reachable (a PUBLIC asset returning
      `immutable`, a DRAFT asset returning 404 to an anonymous visitor) is in
      the mission report; this stops the conditional being flattened later.
    */
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const src = await fs.readFile(
      path.join(process.cwd(), 'app', 'api', 'media', '[...key]', 'route.ts'),
      'utf8',
    );
    expect(src).toContain('isPublic');
    expect(src).toContain("'public, max-age=31536000, s-maxage=3600, immutable'");
    expect(src).toContain("'private, no-store'");
    // The gate that decides `isPublic` must keep BOTH conditions.
    expect(src).toContain("asset.visibility === 'PUBLIC'");
    expect(src).toContain("asset.processingStatus === 'READY'");
  });

  /*
    SPEED-04-FIX-01, Task 02 — the shared-cache lifetime is the whole point.

    Identity behind a media key is immutable (a new upload is a new uuid, so
    nothing overwrites existing bytes) but VISIBILITY is revocable:
    `setVisibility` can return a PUBLIC asset to DRAFT/ARCHIVED and the app
    cannot purge Cloudflare. A year of `s-maxage` would therefore keep serving a
    withdrawn image to every visitor from the edge — a revocation the
    application is unable to perform. This test exists so that number cannot
    drift back up without someone deciding to.
  */
  it('bounds the SHARED-cache lifetime, because visibility is revocable', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const src = await fs.readFile(
      path.join(process.cwd(), 'app', 'api', 'media', '[...key]', 'route.ts'),
      'utf8',
    );
    const m = src.match(/'public, max-age=(\d+), s-maxage=(\d+), immutable'/);
    expect(m, 'the public media policy must stay a single recognisable literal').toBeTruthy();
    const [, maxAge, sMaxAge] = m!;
    expect(Number(maxAge)).toBe(31536000); // the browser keeps what it fetched
    expect(Number(sMaxAge)).toBeLessThanOrEqual(3600); // the edge re-asks hourly
  });

  /*
    And the other half of revocability: a non-public asset must never be
    storable by a shared cache, or the visibility gate could be bypassed by one.
  */
  it('never lets a shared cache store a non-public asset', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const src = await fs.readFile(
      path.join(process.cwd(), 'app', 'api', 'media', '[...key]', 'route.ts'),
      'utf8',
    );
    // The gate returns 404 before any body is read for an unauthorized actor.
    expect(src).toContain("roleHasPermission(actor.roles, 'media.view')");
    // The only non-public policy is private + no-store; no `public` fallback.
    expect(src).not.toMatch(/isPublic\s*\?\s*'private/);
  });

  /*
    SPEED-04-FIX-01, Task 02 — a REFUSAL must not be cacheable either.

    Excluding `/api/media/` from the blanket `/api/:path*` → `no-store` rule
    (so the handler's per-asset policy could reach the client) also stripped
    that `no-store` from this route's 400/404s, leaving them header-less and
    heuristically cacheable. Measured over HTTP: a DRAFT asset 404s with no
    `Cache-Control` at all. The editorial flow makes that bite — an upload
    starts DRAFT and 404s until it is published — so every refusal is now
    explicitly unstorable, and no `new NextResponse(..., { status })` may
    bypass the helper that says so.
  */
  it('makes every refusal explicitly unstorable', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const src = await fs.readFile(
      path.join(process.cwd(), 'app', 'api', 'media', '[...key]', 'route.ts'),
      'utf8',
    );
    expect(src).toMatch(/function refuse\([\s\S]*?'Cache-Control': 'private, no-store'/);
    // No error response may be constructed directly, bypassing `refuse`.
    expect(src).not.toMatch(/new NextResponse\([^)]*status:\s*(400|401|403|404)/);
    const refusals = src.match(/\brefuse\(/g) ?? [];
    expect(refusals.length).toBeGreaterThanOrEqual(6); // 1 definition + 5 call sites
  });
});

/* ──── SPEED-04-FIX-01 Task 01: the 1600px house standard is deliverable ─── */

/**
 * THE DEFECT. `processImage` skips a variant that would not downscale, so an
 * asset uploaded at exactly 1600px — this publication's editorial standard —
 * has `thumb` (320) and `md` (768) and NO `lg`. The candidate cap was purely
 * relative (2× the largest derivative = 1536), so a 1600px original missed it
 * by 64px, the srcset stopped at 768w, and the 1216px desktop hero stage
 * upscaled a 768px image by 1.58×. SPEED-04 shipped that as a known
 * regression; this is the correction.
 *
 * These tests work in CANDIDATE WIDTHS rather than bytes on the wire, because
 * that is what the fix controls: which widths the browser is allowed to choose
 * from. `pick` models the width-descriptor rule a browser applies — the
 * smallest candidate that is at least the required device-pixel width, or the
 * largest available when none is.
 */
const toUrl = (k: string) => `/api/media/${k}`;

/** thumb + md only — what the pipeline produces for a 1600px upload. */
const standardDerivatives = () => ({
  thumb: { key: '2026/12/hero__thumb.webp', width: 320, height: 180, bytes: 11_000 },
  md: { key: '2026/12/hero__md.webp', width: 768, height: 432, bytes: 38_600 },
});

function pick(srcSet: string | undefined, cssWidth: number, dpr: number): number {
  const cands = (srcSet ?? '')
    .split(', ')
    .map((p) => Number(p.trim().split(' ')[1].replace('w', '')))
    .sort((a, b) => a - b);
  const need = cssWidth * dpr;
  return cands.find((w) => w >= need) ?? cands[cands.length - 1];
}

describe('SPEED-04-FIX-01 (01) a 1600px asset serves both viewports', () => {
  /*
    The rendered widths are read off IMAGE_SIZES.heroStage rather than guessed:
    `(min-width: 1280px) 1216px` for a 1366px desktop, and the final
    `calc(100vw - 32px)` — 358px — for a 390px phone.
  */
  const DESKTOP_CSS = 1216;
  const MOBILE_CSS = 390 - 32;

  it('offers the original at 1600w even though no lg derivative exists', () => {
    const r = buildResponsiveSources(
      standardDerivatives(),
      { key: '2026/12/hero.webp', width: 1600, bytes: 132_600 },
      toUrl,
    );
    expect(r.widths).toEqual([320, 768, 1600]);
    expect(r.srcSet).toContain('/api/media/2026/12/hero.webp 1600w');
  });

  it('never advertises a derivative that was not generated', () => {
    const r = buildResponsiveSources(
      standardDerivatives(),
      { key: '2026/12/hero.webp', width: 1600, bytes: 132_600 },
      toUrl,
    );
    /*
      The 404 that started this: `__lg` does not exist for a 1600px upload, and
      fabricating its key would make the hero request a missing file.
    */
    expect(r.srcSet).not.toContain('__lg');
    const keys = (r.srcSet ?? '').split(', ').map((p) => p.split(' ')[0]);
    const allowed = ['/api/media/2026/12/hero__thumb.webp', '/api/media/2026/12/hero__md.webp', '/api/media/2026/12/hero.webp'];
    for (const k of keys) expect(allowed, k).toContain(k);
  });

  it('DESKTOP picks a candidate at least as wide as the 1216px stage', () => {
    const r = buildResponsiveSources(
      standardDerivatives(),
      { key: '2026/12/hero.webp', width: 1600, bytes: 132_600 },
      toUrl,
    );
    expect(pick(r.srcSet, DESKTOP_CSS, 1)).toBe(1600);
    // The regression being fixed, stated as a negation.
    expect(pick(r.srcSet, DESKTOP_CSS, 1)).not.toBe(768);
  });

  it('MOBILE still picks 768w, so the transfer saving is kept', () => {
    const r = buildResponsiveSources(
      standardDerivatives(),
      { key: '2026/12/hero.webp', width: 1600, bytes: 132_600 },
      toUrl,
    );
    // A 390px phone at DPR 2, and Lighthouse's 412px emulation at DPR 1.75.
    expect(pick(r.srcSet, MOBILE_CSS, 2)).toBe(768);
    expect(pick(r.srcSet, 412 - 32, 1.75)).toBe(768);
  });

  it('refuses a byte-disproportionate original of the same width', () => {
    /*
      Sharpness must not be bought with a legacy JPEG. 980 KiB for 4.3× the
      pixels of a 38.6 KiB WebP is far past proportional, so the ladder stays
      the ceiling rather than handing desktop a 980 KiB hero.
    */
    const r = buildResponsiveSources(
      standardDerivatives(),
      { key: '2026/12/legacy.jpg', width: 1600, bytes: 980_000 },
      toUrl,
    );
    expect(r.widths).toEqual([320, 768]);
    expect(r.srcSet).not.toContain('1600w');
  });

  it('still refuses an original far beyond any rendered size', () => {
    const r = buildResponsiveSources(
      standardDerivatives(),
      { key: '2026/12/huge.jpg', width: 8000, bytes: 120_000 },
      toUrl,
    );
    // Byte-efficient at 8000px and still refused: the ceiling is about pixels.
    expect(r.widths).toEqual([320, 768]);
  });

  it('leaves the small-original fallback exactly as it was', () => {
    /*
      A 600px upload produces only a thumb, and the original must stay a
      candidate or a full-width hero would be filled at 320px. The byte guard
      deliberately does NOT apply here — a 600px JPEG beside a 320px WebP is
      byte-disproportionate and is still the only usable candidate.
    */
    const r = buildResponsiveSources(
      { thumb: { key: '2026/12/s__thumb.webp', width: 320, height: 180, bytes: 9_000 } },
      { key: '2026/12/s.jpg', width: 600, bytes: 240_000 },
      toUrl,
    );
    expect(r.widths).toEqual([320, 600]);
  });

  it('treats unknown bytes as acceptable rather than withholding sharpness', () => {
    const r = buildResponsiveSources(
      standardDerivatives(),
      { key: '2026/12/hero.webp', width: 1600, bytes: null },
      toUrl,
    );
    expect(r.widths).toEqual([320, 768, 1600]);
  });
});
