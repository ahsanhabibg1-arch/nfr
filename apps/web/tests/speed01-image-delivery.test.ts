import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PrismaClient } from '@prisma/client';
import {
  mediaStorageKeyFromUrl,
  resolveResponsiveImages,
  resolveResponsiveImage,
} from '../lib/media/responsiveUrls';
import { IMAGE_SIZES } from '../lib/media/imageMeta';
import {
  staticResponsiveSource,
  mergeResponsive,
  staticVariantPaths,
} from '../lib/media/staticVariants';
import { DirectoryHeroBlock } from '../components/blocks/DirectoryBlocks';

/**
 * SPEED-01 — universal responsive image delivery.
 *
 * WHAT THESE TESTS ARE FOR. The derivatives have existed since Batch 05 and the
 * `srcset` builder since MED-01C; what was broken was the WIRING. Several
 * surfaces held only an image URL and therefore served the full-resolution
 * original, and several that did have the metadata dropped it at the call site.
 * A test of `buildResponsiveSources` cannot catch either failure — it passed
 * throughout — so these tests assert on the resolver that maps a URL back to
 * its asset, and on the RENDERED HTML of the call sites.
 */

// ---------------------------------------------------------------- pure

describe('mediaStorageKeyFromUrl', () => {
  it('maps a public media URL to the asset storage key', () => {
    expect(mediaStorageKeyFromUrl('/api/media/2026/12/abc.jpg')).toBe('2026/12/abc.jpg');
  });

  it('discards a query string and hash so a cache-busted URL still resolves', () => {
    expect(mediaStorageKeyFromUrl('/api/media/2026/12/abc.jpg?v=2#top')).toBe('2026/12/abc.jpg');
  });

  it('returns null for anything that is not a managed media URL', () => {
    for (const url of [
      '',
      null,
      undefined,
      '/images/static-hero.jpg',
      'https://cdn.example.com/a.jpg',
      'data:image/gif;base64,R0lGOD',
    ]) {
      expect(mediaStorageKeyFromUrl(url)).toBeNull();
    }
  });

  it('refuses a traversal attempt instead of probing keys outside the namespace', () => {
    expect(mediaStorageKeyFromUrl('/api/media/../../etc/passwd')).toBeNull();
    expect(mediaStorageKeyFromUrl('/api/media/%2e%2e/secret.jpg')).toBeNull();
  });
});

// ---------------------------------------------------------------- render

describe('DirectoryHeroBlock image delivery', () => {
  const slot = {
    id: 's1', sectionType: 'directory-hero', position: 1, isVisible: true,
    props: { heroImageUrl: '/api/media/2026/12/hub.jpg' },
  } as never;

  it('advertises the resolved variants, intrinsic size and hero priority', () => {
    const html = renderToStaticMarkup(React.createElement(DirectoryHeroBlock, {
      slot,
      data: {
        heroTitle: 'Rodeo Events',
        heroImageUrl: '/api/media/2026/12/hub.jpg',
        heroImageSrcSet: '/api/media/2026/12/hub__thumb.webp 320w, /api/media/2026/12/hub__md.webp 768w',
        heroImageWidth: 2000,
        heroImageHeight: 1125,
      },
    } as never));
    expect(html).toMatch(/srcset="[^"]*hub__md\.webp 768w"/i);
    expect(html).toContain(`sizes="${IMAGE_SIZES.lead}"`);
    expect(html).toContain('width="2000"');
    expect(html).toContain('height="1125"');
    expect(html).toContain('loading="eager"');
    expect(html).toContain('fetchPriority="high"');
    // Decoding must never be synchronous, even on the LCP candidate.
    expect(html).not.toContain('decoding="sync"');
    /*
      Early discovery: the preload carries the SAME `imageSrcSet` and
      `imageSizes` as the `<img>`, so the browser resolves both to one
      candidate and issues ONE request. A preload that disagreed with the
      element — the usual way this goes wrong — would fetch twice.
    */
    expect(html).toContain('<link rel="preload" as="image"');
    const preloadSrcSet = /imageSrcSet="([^"]+)"/.exec(html)?.[1];
    const imgSrcSet = /<img[^>]*\ssrcSet="([^"]+)"/.exec(html)?.[1];
    expect(preloadSrcSet).toBe(imgSrcSet);
    expect(/imageSizes="([^"]+)"/.exec(html)?.[1]).toBe(IMAGE_SIZES.lead);
  });

  it('serves the original unchanged when the URL is not a Media Library asset', () => {
    const html = renderToStaticMarkup(React.createElement(DirectoryHeroBlock, {
      slot,
      data: { heroTitle: 'Venues', heroImageUrl: 'https://cdn.example.com/a.jpg' },
    } as never));
    expect(html).toContain('https://cdn.example.com/a.jpg');
    expect(html).not.toContain('srcset');
  });
});

// ---------------------------------------------------------------- DB-gated

let dbAvailable = false;
let prisma: PrismaClient;

if (process.env.DATABASE_URL) {
  try {
    const dbmod = await import('../lib/db');
    prisma = dbmod.prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbAvailable = false;
  }
}

const dbSuite = dbAvailable ? describe : describe.skip;
const rid = () => Math.random().toString(36).slice(2, 8);

dbSuite('resolveResponsiveImages against stored assets', () => {
  const ids: string[] = [];
  let key: string;
  let url: string;
  let hugeUrl: string;

  beforeAll(async () => {
    key = `tests/speed01/${rid()}/original.jpg`;
    url = `/api/media/${key}`;
    const asset = await prisma.mediaAsset.create({
      data: {
        storageKey: key,
        url,
        filename: 'original.jpg',
        mimeType: 'image/jpeg',
        width: 2400,
        height: 1350,
        storageProvider: 'local',
        derivatives: {
          thumb: { key: `${key}__thumb.webp`, width: 320, height: 180, bytes: 25732 },
          md: { key: `${key}__md.webp`, width: 768, height: 432, bytes: 88726 },
          lg: { key: `${key}__lg.webp`, width: 1600, height: 900, bytes: 243118 },
        },
      },
    });
    ids.push(asset.id);

    // A SECOND asset whose original is far beyond 2x the largest derivative —
    // the realistic case for a 48 MP upload. It must not reach a visitor.
    const hugeKey = `tests/speed01/${rid()}/huge.jpg`;
    hugeUrl = `/api/media/${hugeKey}`;
    const huge = await prisma.mediaAsset.create({
      data: {
        storageKey: hugeKey,
        url: hugeUrl,
        filename: 'huge.jpg',
        mimeType: 'image/jpeg',
        width: 6000,
        height: 3375,
        storageProvider: 'local',
        derivatives: {
          thumb: { key: `${hugeKey}__thumb.webp`, width: 320, height: 180, bytes: 25732 },
          md: { key: `${hugeKey}__md.webp`, width: 768, height: 432, bytes: 88726 },
          lg: { key: `${hugeKey}__lg.webp`, width: 1600, height: 900, bytes: 243118 },
        },
      },
    });
    ids.push(huge.id);
  });

  afterAll(async () => {
    if (ids.length) await prisma.mediaAsset.deleteMany({ where: { id: { in: ids } } });
  });

  it('turns a bare URL into a srcset of the stored WebP variants plus intrinsic size', async () => {
    const got = await resolveResponsiveImage(url);
    expect(got.width).toBe(2400);
    expect(got.height).toBe(1350);
    expect(got.srcSet).toBeTruthy();
    // Ascending, and every candidate behind the SAME gated proxy as the original.
    // The 2400px original is within 2x the 1600px `lg`, so it is offered as the
    // top candidate — a 2x display asking for a full-width hero still has
    // something sharp to take, and everything smaller takes a WebP variant.
    expect(got.srcSet).toBe(
      `/api/media/${key}__thumb.webp 320w, /api/media/${key}__md.webp 768w, `
      + `/api/media/${key}__lg.webp 1600w, /api/media/${key} 2400w`,
    );
    for (const candidate of got.srcSet!.split(', ')) {
      expect(candidate.startsWith('/api/media/')).toBe(true);
    }
  });

  it('does not offer an original that is far larger than any derivative', async () => {
    const got = await resolveResponsiveImage(hugeUrl);
    // 6000px is well past 2x the 1600px `lg`. Were it advertised, a high-density
    // display with a generous `sizes` would dutifully download the whole thing —
    // which is precisely the oversized delivery SPEED-01 exists to stop.
    expect(got.srcSet).not.toContain(' 6000w');
    expect(got.srcSet!.endsWith('__lg.webp 1600w')).toBe(true);
    // The intrinsic attributes still describe the real original, so the box is
    // reserved at the correct aspect ratio.
    expect(got.width).toBe(6000);
    expect(got.height).toBe(3375);
  });

  it('resolves a batch in one pass and reports nothing for unknown URLs', async () => {
    const map = await resolveResponsiveImages([
      url,
      url, // duplicate — must not produce a second entry or a second query
      '/api/media/tests/speed01/does-not-exist.jpg',
      'https://cdn.example.com/external.jpg',
      null,
    ]);
    expect(map.size).toBe(1);
    expect(map.get(url)?.width).toBe(2400);
  });

  it('is a read: it does not alter the asset, its metadata or its derivatives', async () => {
    const before = await prisma.mediaAsset.findUniqueOrThrow({ where: { storageKey: key } });
    await resolveResponsiveImage(url);
    const after = await prisma.mediaAsset.findUniqueOrThrow({ where: { storageKey: key } });
    expect(after).toEqual(before);
  });
});

// ---------------------------------------------------------------- static ladder

describe('static editorial image delivery', () => {
  const HERO = '/assets/images/hero_bull_riding_1793166440262.jpg';

  it('offers an ascending WebP ladder for a committed static image', () => {
    const got = staticResponsiveSource(HERO);
    expect(got.srcSet).toBeTruthy();
    const candidates = got.srcSet!.split(', ').map((c) => {
      const [file, w] = c.split(' ');
      return { file, width: Number(w.replace('w', '')) };
    });
    expect(candidates.length).toBeGreaterThanOrEqual(3);
    expect(candidates.every((c) => c.file.endsWith('.webp'))).toBe(true);
    /*
      CONTENT-ADDRESSED FILENAMES. The 8-hex segment is the source image's
      hash, and it is what makes the one-year immutable `Cache-Control` in
      `next.config.mjs` safe: replacing a source yields new filenames rather
      than new bytes behind a cached URL.
    */
    expect(candidates.every((c) => /\.\d+\.[0-9a-f]{8}\.webp$/.test(c.file))).toBe(true);
    // They live in their own directory, which is what that header rule matches.
    expect(candidates.every((c) => c.file.startsWith('/assets/images/responsive/'))).toBe(true);
    for (let i = 1; i < candidates.length; i++) {
      expect(candidates[i].width).toBeGreaterThan(candidates[i - 1].width);
    }
    /*
      THE ORIGINAL IS NOT A CANDIDATE. This is the whole point: the JPEG is
      ~1 MB and the widest WebP is the same picture at a fraction of that, so
      advertising the JPEG would let a wide viewport step back up to it and
      undo the saving.
    */
    expect(got.srcSet).not.toContain('.jpg');
  });

  it('reports the ORIGINAL intrinsic size, so the box is reserved correctly', () => {
    const got = staticResponsiveSource(HERO);
    expect(got.width).toBe(1376);
    expect(got.height).toBe(768);
  });

  it('tolerates a query string and ignores paths it does not manage', () => {
    expect(staticResponsiveSource(`${HERO}?v=2`).srcSet).toBe(staticResponsiveSource(HERO).srcSet);
    for (const other of [null, undefined, '', '/api/media/2026/12/a.jpg', 'https://cdn.example.com/a.jpg']) {
      expect(staticResponsiveSource(other).srcSet).toBeUndefined();
    }
  });

  it('prefers Media Library candidates over the static ladder', () => {
    const dam = { srcSet: '/api/media/a__md.webp 768w', width: 2000, height: 1125 };
    expect(mergeResponsive(HERO, dam)).toEqual(dam);
    // With no DAM candidates the static ladder fills in.
    expect(mergeResponsive(HERO, { width: undefined }).srcSet)
      .toBe(staticResponsiveSource(HERO).srcSet);
  });

  it('keeps the manifest and the generated files in step', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const dir = path.join(process.cwd(), 'public', 'assets', 'images');
    const names = await fs.readdir(dir);

    // Every raster source the generator accepts must be in the manifest. A new
    // image committed without running the generator fails HERE rather than
    // silently shipping a 1 MB original.
    const sources = names.filter((n) => /\.(jpe?g|png)$/i.test(n)).sort();
    expect(staticVariantPaths()).toEqual(sources.map((n) => `/assets/images/${n}`));

    // And every file the manifest advertises must actually exist, or the
    // browser would pick a 404 candidate.
    for (const src of staticVariantPaths()) {
      const srcSet = staticResponsiveSource(src).srcSet;
      expect(srcSet, src).toBeTruthy();
      for (const candidate of srcSet!.split(', ')) {
        const file = candidate.split(' ')[0];
        await expect(fs.access(path.join(process.cwd(), 'public', file.replace(/^\//, ''))))
          .resolves.toBeUndefined();
      }
    }
  });

  it('keeps every generated variant well under its delivery budget', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    for (const src of staticVariantPaths()) {
      for (const candidate of staticResponsiveSource(src).srcSet!.split(', ')) {
        const [file, w] = candidate.split(' ');
        const { size } = await fs.stat(path.join(process.cwd(), 'public', file.replace(/^\//, '')));
        const width = Number(w.replace('w', ''));
        // SPEED-01 §7: card thumbnails 10-60 KB, heroes 80-250 KB. The upper
        // bound is what matters here — a regression in the encoder settings or
        // a swapped-in source would show up as a blown budget.
        const budget = width <= 320 ? 60 * 1024 : width <= 768 ? 150 * 1024 : 300 * 1024;
        expect(size, `${file} (${width}w)`).toBeLessThan(budget);
      }
    }
  });
});

// ------------------------------------------------- the real production surfaces

/**
 * The two surfaces PageSpeed named. Every public photograph on this site is one
 * of the four static JPEGs, so these tests render the ACTUAL components with
 * the ACTUAL image paths production uses. A test built on a DAM fixture would
 * have passed throughout the regression.
 */
describe('the reported LCP surfaces, with the images production actually uses', () => {
  const HERO = '/assets/images/hero_bull_riding_1793166440262.jpg';
  const SADDLE = '/assets/images/saddle_bronc_action_1793166440982.jpg';

  it('the homepage hero ships the WebP ladder, not the 1 MB JPEG', async () => {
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

    const html = renderToStaticMarkup(React.createElement(EditorialHero, {
      leadArticle: article('lead', HERO),
      secondaryStories: [article('sec1', SADDLE)],
    } as never));

    // The LCP element: eager, high priority, async decode, and a real ladder.
    expect(html).toMatch(/srcSet="[^"]*hero_bull_riding_1793166440262\.320\.[0-9a-f]{8}\.webp 320w/);
    expect(html).toMatch(/hero_bull_riding_1793166440262\.1376\.[0-9a-f]{8}\.webp 1376w/);
    /*
      `heroStage`, not `lead`. Measured in a 1350px browser the stage is 1214px
      wide, while `lead` claims 760px — the browser believed it and painted a
      768w variant into a box 1.6x wider, leaving the LCP element soft.
    */
    expect(html).toContain(`sizes="${IMAGE_SIZES.heroStage}"`);
    expect(html).not.toContain(`sizes="${IMAGE_SIZES.lead}"`);
    expect(html).toContain('width="1376"');
    expect(html).toContain('height="768"');
    expect(html).toContain('loading="eager"');
    expect(html).toContain('fetchPriority="high"');
    expect(html).not.toContain('decoding="sync"');

    // The 144px secondary thumbnail must advertise the ladder too and stay lazy,
    // so it cannot compete with the hero for the first connections.
    expect(html).toMatch(/saddle_bronc_action_1793166440982\.320\.[0-9a-f]{8}\.webp 320w/);
    expect(html).toContain(`sizes="${IMAGE_SIZES.heroSecondary}"`);
    expect(html).toContain('loading="lazy"');
  });

  it('a discipline card takes the 320w variant, not the original', async () => {
    const { ImageWithCredit } = await import('../components/ImageWithCredit');
    const html = renderToStaticMarkup(React.createElement(ImageWithCredit, {
      src: HERO,
      alt: 'Bull rider leaving the chute',
      sizes: IMAGE_SIZES.card,
    }));
    expect(html).toMatch(/srcSet="[^"]*hero_bull_riding_1793166440262\.320\.[0-9a-f]{8}\.webp 320w/);
    expect(html).toContain(`sizes="${IMAGE_SIZES.card}"`);
    // Intrinsic size is filled in from the manifest when the caller has none.
    expect(html).toContain('width="1376"');
    expect(html).toContain('height="768"');
    expect(html).toContain('loading="lazy"');
  });

  it('a caller-supplied srcSet is never overridden by the static ladder', async () => {
    const { ImageWithCredit } = await import('../components/ImageWithCredit');
    const html = renderToStaticMarkup(React.createElement(ImageWithCredit, {
      src: HERO,
      alt: 'x',
      srcSet: '/api/media/a__md.webp 768w',
      sizes: IMAGE_SIZES.card,
      width: 2000,
      height: 1125,
    }));
    expect(html).toContain('srcSet="/api/media/a__md.webp 768w"');
    expect(html).not.toMatch(/\.320\.[0-9a-f]{8}\.webp/);
    expect(html).toContain('width="2000"');
  });

  it('an image outside the manifest renders exactly as it did before', async () => {
    const { ImageWithCredit } = await import('../components/ImageWithCredit');
    const html = renderToStaticMarkup(React.createElement(ImageWithCredit, {
      src: 'https://cdn.example.com/unmanaged.jpg',
      alt: 'x',
    }));
    expect(html).toContain('src="https://cdn.example.com/unmanaged.jpg"');
    expect(html).not.toContain('srcSet');
    expect(html).not.toContain('sizes=');
  });
});

describe('the immutable cache rule for generated variants', () => {
  /**
   * This rule is asserted because a WRONG one is silently ignored rather than
   * rejected. Two earlier spellings — a filename-pattern param with a custom
   * regex — built and served without complaint while every variant kept
   * Next's `public/` default of `max-age=0`. Only an HTTP check caught it, so
   * the shape that works is pinned here.
   */
  it('matches the directory the generator writes into, and nothing else', async () => {
    const mod = await import('../next.config.mjs');
    const config = (mod.default ?? mod) as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
    const rules = await config.headers();

    const immutable = rules.filter((r) =>
      r.headers.some((h) => h.key.toLowerCase() === 'cache-control' && h.value.includes('immutable')));
    expect(immutable).toHaveLength(1);
    expect(immutable[0].source).toBe('/assets/images/responsive/:path*');
    expect(immutable[0].headers[0].value).toContain('max-age=31536000');

    // A custom regex inside a `source` param does not match in this Next
    // version — if one ever reappears here it is dead configuration.
    for (const rule of rules) {
      expect(rule.source, rule.source).not.toMatch(/\([^)]*\[dw]/);
    }

    // Every generated variant must fall under that rule, and no original may.
    for (const src of staticVariantPaths()) {
      expect(src.startsWith('/assets/images/responsive/')).toBe(false);
      for (const candidate of staticResponsiveSource(src).srcSet!.split(', ')) {
        expect(candidate.split(' ')[0].startsWith('/assets/images/responsive/')).toBe(true);
      }
    }
  });
});
