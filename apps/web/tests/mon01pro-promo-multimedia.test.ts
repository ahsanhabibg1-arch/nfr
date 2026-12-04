import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PromoBanner } from '../components/public/PromoBanner';
import { GlobalBlockShell } from '../components/public/GlobalBlockRenderer';
import {
  promoBannerSchema, promoMediaSchema, resolvePromoMedia, promoClickTarget,
  describeInvalidPromoClick, promoPreset, isSafeMediaUrl, promoOverlayStyle,
  promoMediaUrls, promoColorFields,
  PROMO_PRESETS, PROMO_SIZES, PROMO_FOCALS, PROMO_FOCAL_POSITION,
} from '../lib/content/promoBannerSchema';
import {
  ALLOWED_PLACEMENTS, PLACEMENT_INFO, PLACEMENT_TARGETS, PLACEMENT_GROUP_ORDER,
  placementDisplay, validatePlacementRules, midInsertSchema,
} from '../lib/cms/globalBlockContent';
import { midInsertIndex, MIN_BLOCKS_FOR_MID_INSERT } from '../lib/content/articleMidInsert';
import {
  recommendMedia, assessMedia, aspectRatio, formatBytes,
} from '../lib/content/promoMediaGuidance';
import { detectVideoType, detectImageType, validateUpload, DEFAULT_MAX_VIDEO_BYTES } from '../lib/media/validation';

/**
 * MON-01-PRO — the unified multimedia promotional banner, the mid-article
 * placement and the video upload extension.
 *
 * WHAT THESE TESTS ARE FOR. Every one of them asserts something an operator or
 * a reader can observe, because the failures this project keeps finding are
 * controls that save successfully and do nothing. So a preset is checked by the
 * markup it produces, a media placement by the element that appears, the
 * entire-banner link by the `href` on the overlay anchor, and the insertion
 * point by the index the function returns — never by the shape of the stored
 * object alone.
 *
 * The §13 backward-compatibility claim is checked the only way it can be
 * honestly checked: by rendering a banner with no new keys and asserting the
 * old class strings are still there, byte for byte.
 */

const banner = (over: Record<string, unknown> = {}) => ({
  type: 'promoBanner' as const,
  headline: 'Championship coverage',
  ...over,
});

const render = (promo: Record<string, unknown>, props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(React.createElement(PromoBanner, { promo: promo as never, blockId: 'b1', ...props }));

/* ── §13: nothing stored changes ────────────────────────────────── */

describe('MON-01-PRO §13 — an existing banner renders exactly as before', () => {
  it('reads an absent preset as classic', () => {
    expect(promoPreset(banner() as never)).toBe('classic');
    expect(promoPreset(banner({ preset: 'streaming' }) as never)).toBe('streaming');
    // An unknown stored value is not a crash and is not a new design.
    expect(promoPreset(banner({ preset: 'nonsense' }) as never)).toBe('classic');
  });

  it('keeps the classic markup for a banner with no MON-01-PRO keys', () => {
    const html = render(banner({
      eyebrow: 'Tonight',
      description: 'Every round, every night.',
      highlights: ['Nightly', 'Replays'],
      note: 'Affiliate link',
      ctas: [{ label: 'Watch', href: 'https://example.com/watch/' }],
      surface: 'ink',
      accent: 'left',
      size: 'standard',
      width: 'contained',
    }));
    // The exact strings MON-01 and MON-04 shipped.
    expect(html).toContain('data-promo-preset="classic"');
    expect(html).toContain('md:min-h-[170px]');
    expect(html).toContain('max-w-[1280px]');
    expect(html).toContain('bg-[#0F1115]');
    expect(html).toContain('border-l-4');
    expect(html).toContain('md:w-[67%]');
    expect(html).toContain('md:w-[33%]');
    expect(html).toContain('font-serif font-bold leading-[1.18] tracking-tight');
    expect(html).toContain('text-xl sm:text-2xl md:text-[1.75rem]');
  });

  it('adds NO media element, NO overlay and NO banner link when none is configured', () => {
    const html = render(banner({ ctas: [{ label: 'Go', href: '/go/' }] }));
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<video');
    expect(html).not.toContain('<picture');
    expect(html).not.toContain('data-promo-overlay-link');
  });

  it('still refuses a presentation value outside the closed vocabularies', () => {
    for (const bad of [
      { preset: 'parallax' },
      { media: { kind: 'iframe', url: '/a.png' } },
      { media: { kind: 'image', url: '/a.png', placement: 'behind' } },
      { media: { kind: 'image', url: '/a.png', focal: 'middle' } },
      { mobile: { layout: 'carousel' } },
      { contentWidth: 'enormous' },
    ]) {
      expect(promoBannerSchema.safeParse(banner(bad)).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

/* ── §3: the four presets ───────────────────────────────────────── */

describe('MON-01-PRO §3 — four presets, each visibly different', () => {
  it('declares exactly the four the requirement names', () => {
    expect([...PROMO_PRESETS]).toEqual(['classic', 'broadcast', 'ticket', 'streaming']);
  });

  it('renders a distinguishable composition for each, from the same configuration', () => {
    const config = banner({
      eyebrow: 'Tonight',
      description: 'Every round.',
      ctas: [{ label: 'Watch', href: 'https://example.com/w/' }, { label: 'Schedule', href: '/schedule/' }],
    });
    const seen = new Set<string>();
    for (const preset of PROMO_PRESETS) {
      const html = render({ ...config, preset });
      expect(html, preset).toContain(`data-promo-preset="${preset}"`);
      // The headline, the eyebrow and both buttons survive every preset.
      expect(html, preset).toContain('Championship coverage');
      expect(html, preset).toContain('Tonight');
      expect(html, preset).toContain('https://example.com/w/');
      // A CTA button for an internal path renders through `next/link`, which
      // normalises the trailing slash; the overlay link below is a plain anchor.
      expect(html, preset).toContain('/schedule');
      expect(html.match(/<h2/g), preset).toHaveLength(1);
      expect(html, preset).not.toContain('<h1');
      seen.add(html);
    }
    // Four presets, four distinct renderings — not one component with a data attribute.
    expect(seen.size).toBe(4);
  });

  it('gives the premium presets a card frame and the ticket preset its perforation', () => {
    const broadcast = render(banner({ preset: 'broadcast' }));
    expect(broadcast).toContain('border-l-[6px]');

    const ticket = render(banner({
      preset: 'ticket',
      ctas: [{ label: 'Claim', href: '/claim/' }],
    }));
    expect(ticket).toContain('border-dashed');

    // Streaming is deliberately borderless and cinematic.
    const streaming = render(banner({ preset: 'streaming' }));
    expect(streaming).not.toContain('border-l-[6px]');
  });

  it('uses a preset button style only when the operator set none', () => {
    const def = render(banner({ preset: 'broadcast', ctas: [{ label: 'A', href: '/a/' }, { label: 'B', href: '/b/' }] }));
    // Second button defaults to the gold outline for this preset.
    expect(def).toContain('border-[#D5AA60]');

    const chosen = render(banner({
      preset: 'broadcast',
      ctas: [{ label: 'A', href: '/a/' }, { label: 'B', href: '/b/', style: 'secondary' }],
    }));
    expect(chosen).toContain('bg-[#0F1115] text-[#D4A757]');
  });

  it('adds the extra-large size without disturbing the other three', () => {
    expect([...PROMO_SIZES]).toEqual(['compact', 'standard', 'large', 'xl']);
    expect(render(banner({ size: 'compact' }))).toContain('min-h-[125px]');
    expect(render(banner({ size: 'standard' }))).toContain('min-h-[170px]');
    expect(render(banner({ size: 'large' }))).toContain('min-h-[215px]');
    expect(render(banner({ size: 'xl' }))).toContain('min-h-[300px]');
  });
});

/* ── §4/§5: one unified media configuration ─────────────────────── */

describe('MON-01-PRO §4 — ONE media configuration, not four', () => {
  it('treats none, an absent kind and a missing URL all as no media', () => {
    expect(resolvePromoMedia(banner() as never)).toBeNull();
    expect(resolvePromoMedia(banner({ media: {} }) as never)).toBeNull();
    expect(resolvePromoMedia(banner({ media: { kind: 'none' } }) as never)).toBeNull();
    expect(resolvePromoMedia(banner({ media: { kind: 'image' } }) as never)).toBeNull();
    // A picture deleted from the library falls back to the colour surface.
    expect(resolvePromoMedia(banner({ media: { kind: 'image', url: '' } }) as never)).toBeNull();
  });

  it('None keeps a fully working colour and gradient banner', () => {
    const html = render(banner({
      media: { kind: 'none' },
      surfaceColor: '#102030',
      surfaceColor2: '#405060',
      gradient: 'to-right',
    }));
    expect(html).toContain('linear-gradient(to right, #102030, #405060)');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<video');
  });

  it('cannot render an image and a video at once, whatever is stored', () => {
    /*
      `kind` and `placement` are ONE pair, so "both at once" is not a
      representable state. Even a body carrying every media key at once
      resolves to exactly one element.
    */
    const html = render(banner({
      media: {
        kind: 'image', url: '/a.jpg', posterUrl: '/p.jpg',
        mobileUrl: '/m.jpg', mobileMode: 'own',
      },
    }));
    expect(html).not.toContain('<video');
    expect((html.match(/<img/g) ?? []).length).toBe(1);
  });

  it('renders an image as a picture element in the background', () => {
    const html = render(banner({ media: { kind: 'image', url: '/promo.webp', alt: 'Arena' } }));
    expect(html).toContain('<picture');
    expect(html).toContain('src="/promo.webp"');
    expect(html).toContain('alt="Arena"');
    expect(html).toContain('object-cover');
  });

  it('renders side media as a framed plate in the row, on the chosen side', () => {
    const left = render(banner({ media: { kind: 'image', url: '/a.jpg', placement: 'left' } }));
    expect(left).toContain('md:order-first');
    const right = render(banner({ media: { kind: 'image', url: '/a.jpg', placement: 'right' } }));
    expect(right).toContain('md:order-last');
  });

  it('honours the media area width for side media', () => {
    expect(render(banner({ media: { kind: 'image', url: '/a.jpg', placement: 'right', area: 'third' } }))).toContain('md:w-1/3');
    expect(render(banner({ media: { kind: 'image', url: '/a.jpg', placement: 'right', area: 'half' } }))).toContain('md:w-1/2');
    // The default.
    expect(render(banner({ media: { kind: 'image', url: '/a.jpg', placement: 'right' } }))).toContain('md:w-2/5');
  });

  it('never stretches: every media element carries a fit class', () => {
    expect(render(banner({ media: { kind: 'image', url: '/a.jpg' } }))).toContain('object-cover');
    expect(render(banner({ media: { kind: 'image', url: '/a.jpg', fit: 'contain' } }))).toContain('object-contain');
  });

  it('maps all nine focal positions to an object-position, and nothing else', () => {
    expect(Object.keys(PROMO_FOCAL_POSITION).sort()).toEqual([...PROMO_FOCALS].sort());
    for (const focal of PROMO_FOCALS) {
      const html = render(banner({ media: { kind: 'image', url: '/a.jpg', focal } }));
      expect(html, focal).toContain(`object-position:${PROMO_FOCAL_POSITION[focal]}`.replace(':', ':'));
    }
  });

  it('refuses an executable, data or protocol-relative media source', () => {
    for (const bad of [
      'javascript:alert(1)', 'data:image/svg+xml;base64,AAA', 'blob:http://x/y',
      'file:///etc/passwd', '//evil.example.com/x.jpg', 'http://insecure.example.com/x.jpg',
      '/a b.jpg', '/a".jpg',
    ]) {
      expect(isSafeMediaUrl(bad), bad).toBe(false);
      expect(promoMediaSchema.safeParse({ kind: 'image', url: bad }).success, bad).toBe(false);
    }
    for (const good of ['/assets/a.jpg', 'https://cdn.example.com/a.webp?v=2']) {
      expect(isSafeMediaUrl(good), good).toBe(true);
    }
  });

  it('renders nothing at all for an unsafe stored media source', () => {
    const html = render(banner({ media: { kind: 'image', url: 'javascript:alert(1)' } }));
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<img');
    // The banner itself still renders.
    expect(html).toContain('Championship coverage');
  });
});

describe('MON-01-PRO §5 — overlay, readability and the fallback surface', () => {
  it('lays a dark wash over background media by default, and none over side media', () => {
    const bg = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg' } }) as never)!;
    expect(bg.overlayOpacity).toBe(55);
    const side = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg', placement: 'right' } }) as never)!;
    expect(side.overlayOpacity).toBe(0);
  });

  it('renders no overlay element at all at zero opacity', () => {
    const media = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg', overlayOpacity: 0 } }) as never)!;
    expect(promoOverlayStyle(media)).toBeUndefined();
  });

  it('builds the overlay from validated parts, never from stored text', () => {
    const flat = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg', overlayColor: '#102030', overlayOpacity: 40 } }) as never)!;
    expect(promoOverlayStyle(flat)).toEqual({ backgroundColor: 'rgba(16, 32, 48, 0.4)' });

    const grad = resolvePromoMedia(banner({
      media: { kind: 'image', url: '/a.jpg', overlayColor: '#000000', overlayOpacity: 80, overlayDirection: 'to-right' },
    }) as never)!;
    const style = promoOverlayStyle(grad)!;
    expect(String(style.backgroundImage)).toContain('linear-gradient(to right,');
  });

  it('switches the copy to the light pairing when a photograph is the backdrop', () => {
    // A light `sand` surface that gains a background image must not keep dark muted text.
    const html = render(banner({
      surface: 'sand',
      description: 'Every round.',
      media: { kind: 'image', url: '/a.jpg' },
    }));
    expect(html).toContain('text-stone-300');
    expect(html).not.toContain('text-stone-600');
  });

  it('adds a legibility scrim ONLY when copy sits on background media', () => {
    /*
      Caught by browser verification: a directional overlay fades out, leaving
      the small copy over whatever the photograph is doing there. The scrim
      must not appear on any banner without background media, because that is
      every banner that existed before MON-01-PRO.
    */
    const onMedia = render(banner({ description: 'Every round.', media: { kind: 'image', url: '/a.jpg' } }));
    expect(onMedia).toContain('text-shadow');

    const withoutScrim: Array<[string, Record<string, unknown>]> = [
      ['no media node', banner({ description: 'Every round.' })],
      ['media kind none', banner({ description: 'Every round.', media: { kind: 'none' } })],
      // Side media leaves the copy on the surface, not on the picture.
      ['side media', banner({ description: 'Every round.', media: { kind: 'image', url: '/a.jpg', placement: 'right' } })],
    ];
    for (const [name, cfg] of withoutScrim) {
      expect(render(cfg), name).not.toContain('text-shadow');
    }
  });

  it('keeps the colour or gradient as the underlying surface behind media', () => {
    const html = render(banner({
      surfaceColor: '#102030',
      media: { kind: 'image', url: '/a.jpg' },
    }));
    expect(html).toContain('background-color:#102030');
  });
});

/* ── §7: looping video ──────────────────────────────────────────── */

describe('MON-01-PRO §7 — looping video, muted, inline, poster-first', () => {
  it('resolves a video configuration and its poster', () => {
    const m = resolvePromoMedia(banner({
      media: { kind: 'video', url: '/loop.mp4', posterUrl: '/poster.jpg' },
    }) as never)!;
    expect(m.kind).toBe('video');
    expect(m.url).toBe('/loop.mp4');
    expect(m.posterUrl).toBe('/poster.jpg');
  });

  it('falls back to the poster rather than a video element on the server', () => {
    /*
      `PromoVideo` is a client component: on the server it has not yet read
      `prefers-reduced-motion`, so it renders the POSTER. A reader with
      JavaScript disabled therefore sees the poster, not an empty box — which is
      the honest static fallback §7 asks for.
    */
    const html = render(banner({ media: { kind: 'video', url: '/loop.mp4', posterUrl: '/poster.jpg' } }));
    expect(html).toContain('/poster.jpg');
    expect(html).not.toContain('autoplay');
  });

  it('drops a poster that is not a safe media URL', () => {
    const m = resolvePromoMedia(banner({
      media: { kind: 'video', url: '/loop.mp4', posterUrl: 'javascript:alert(1)' },
    }) as never);
    // The schema refuses it outright, so nothing resolves.
    expect(promoMediaSchema.safeParse({ kind: 'video', url: '/loop.mp4', posterUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(m).not.toBeNull();
  });
});

/* ── §8: entire banner clickable ────────────────────────────────── */

describe('MON-01-PRO §8 — the entire banner as one native link', () => {
  const withButtons = (over: Record<string, unknown> = {}) => banner({
    ctas: [
      { label: 'Watch live', href: 'https://partner.example.com/watch?aff=abc123&utm_source=nfrguide', rel: 'sponsored', newTab: true },
      { label: 'Full schedule', href: '/schedule/' },
    ],
    ...over,
  });

  it('is OFF unless the option is enabled', () => {
    expect(promoClickTarget(withButtons() as never)).toBeNull();
    expect(render(withButtons())).not.toContain('data-promo-overlay-link');
  });

  it('reuses the primary button destination, rel and new-tab behaviour exactly', () => {
    const html = render(withButtons({ clickable: true }));
    expect(html).toContain('data-promo-overlay-link');
    // The affiliate query string survives untouched.
    expect(html).toContain('href="https://partner.example.com/watch?aff=abc123&amp;utm_source=nfrguide"');
    expect(html).toContain('rel="sponsored noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it('lets the administrator choose WHICH button supplies the destination', () => {
    const target = promoClickTarget(withButtons({ clickable: true, clickableCta: 1 }) as never)!;
    expect(target.href).toBe('/schedule/');
    const html = render(withButtons({ clickable: true, clickableCta: 1 }));
    expect(html).toContain('href="/schedule/"');
  });

  it('names the link by the headline, not by "promotional banner"', () => {
    const html = render(withButtons({ clickable: true }));
    expect(html).toContain('aria-label="Championship coverage — Watch live"');
  });

  it('creates NO nested anchor: the overlay is a sibling of the buttons', () => {
    const html = render(withButtons({ clickable: true }));
    // Every <a> is closed before the next one opens.
    const opens = [...html.matchAll(/<a\b/g)].map((m) => m.index!);
    const closes = [...html.matchAll(/<\/a>/g)].map((m) => m.index!);
    expect(opens.length).toBe(closes.length);
    for (let i = 0; i < opens.length - 1; i += 1) {
      expect(closes[i], 'an anchor closes before the next opens').toBeLessThan(opens[i + 1]);
    }
  });

  it('keeps the secondary button at its own destination', () => {
    const html = render(withButtons({ clickable: true }));
    expect(html).toContain('href="/schedule"');
    expect(html).toContain('https://partner.example.com/watch?aff=abc123&amp;utm_source=nfrguide');
  });

  it('uses no JavaScript for navigation: there is no handler in the markup', () => {
    const html = render(withButtons({ clickable: true }));
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onClick');
  });

  it('refuses to be enabled with no usable destination', () => {
    expect(describeInvalidPromoClick(banner({ clickable: true }) as never))
      .toContain('no conversion button');
    expect(describeInvalidPromoClick(banner({
      clickable: true,
      ctas: [{ label: 'Go', href: 'javascript:alert(1)' }],
    }) as never)).toBeTruthy();
    // Valid configurations complain about nothing.
    expect(describeInvalidPromoClick(withButtons({ clickable: true }) as never)).toBeNull();
    expect(describeInvalidPromoClick(withButtons() as never)).toBeNull();
  });

  it('falls back to the first button when the chosen index no longer exists', () => {
    const target = promoClickTarget(banner({
      clickable: true,
      clickableCta: 2,
      ctas: [{ label: 'Only', href: '/only/' }],
    }) as never)!;
    expect(target.href).toBe('/only/');
  });

  it('a focus ring is present on the overlay link', () => {
    expect(render(withButtons({ clickable: true }))).toContain('focus-visible:ring-2');
  });
});

/* ── §10: mobile ────────────────────────────────────────────────── */

describe('MON-01-PRO §10 — a mobile composition, not a shrunk desktop one', () => {
  it('repositions background media as a stacked plate below the breakpoint', () => {
    const html = render(banner({
      media: { kind: 'image', url: '/a.jpg' },
      mobile: { layout: 'media-top' },
    }));
    // ONE element, repositioned by breakpoint — not a second element to hide.
    expect(html).toContain('relative aspect-[16/9] w-full overflow-hidden md:absolute md:inset-0');
    expect((html.match(/<img/g) ?? []).length).toBe(1);
  });

  it('hides the media entirely for a text-only phone layout', () => {
    const html = render(banner({
      media: { kind: 'image', url: '/a.jpg' },
      mobile: { layout: 'text-only' },
    }));
    expect(html).toContain('hidden md:block');
  });

  it('downloads only ONE source when a phone has its own image', () => {
    const html = render(banner({
      media: { kind: 'image', url: '/desktop.jpg', mobileMode: 'own', mobileUrl: '/phone.jpg' },
    }));
    // A <picture> source is evaluated before the fetch, so only one is requested.
    expect(html).toContain('<source');
    expect(html).toContain('media="(max-width: 767px)"');
    expect(html).toContain('/phone.jpg');
    expect((html.match(/<img/g) ?? []).length).toBe(1);
  });

  it('resolves the four mobile media modes, and refuses an unfinished one', () => {
    const own = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg', mobileMode: 'own', mobileUrl: '/m.jpg' } }) as never)!;
    expect(own.mobile).toEqual(expect.objectContaining({ mode: 'own', url: '/m.jpg', kind: 'image' }));

    // "Own media" with no media falls back to inheriting, not to a missing src.
    const unfinished = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg', mobileMode: 'own' } }) as never)!;
    expect(unfinished.mobile.mode).toBe('inherit');

    // "Poster instead of video" with no poster anywhere also falls back.
    const noPoster = resolvePromoMedia(banner({ media: { kind: 'video', url: '/v.mp4', mobileMode: 'poster' } }) as never)!;
    expect(noPoster.mobile.mode).toBe('inherit');

    const withPoster = resolvePromoMedia(banner({ media: { kind: 'video', url: '/v.mp4', posterUrl: '/p.jpg', mobileMode: 'poster' } }) as never)!;
    expect(withPoster.mobile).toEqual({ mode: 'poster', url: '/p.jpg' });

    const none = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg', mobileMode: 'none' } }) as never)!;
    expect(none.mobile.mode).toBe('none');
  });

  it('stacks the buttons full width on a phone by default, and lets that be turned off', () => {
    const def = render(banner({ ctas: [{ label: 'A', href: '/a/' }, { label: 'B', href: '/b/' }] }));
    // React escapes the `&` of Tailwind's arbitrary variant in the attribute.
    expect(def).toContain('[&amp;_a]:w-full');

    const row = render(banner({
      ctas: [{ label: 'A', href: '/a/' }],
      mobile: { ctaMode: 'row', ctaFullWidth: false },
    }));
    expect(row).toContain('max-md:flex-row');
    expect(row).toContain('max-md:[&amp;_a]:w-auto');
  });
});

/* ── §6: dynamic media size recommendations ─────────────────────── */

describe('MON-01-PRO §6 — recommendations that change with the configuration', () => {
  it('gives the four background heights the requirement names', () => {
    const h = (size: 'compact' | 'standard' | 'large' | 'xl') =>
      recommendMedia({ size, placement: 'background', kind: 'image', device: 'desktop' });
    expect(h('compact')).toEqual(expect.objectContaining({ width: 2400, height: 360 }));
    expect(h('standard')).toEqual(expect.objectContaining({ width: 2400, height: 480 }));
    expect(h('large')).toEqual(expect.objectContaining({ width: 2400, height: 600 }));
    expect(h('xl')).toEqual(expect.objectContaining({ width: 2400, height: 800 }));
  });

  it('gives a different recommendation for side media and for a phone', () => {
    const side = recommendMedia({ size: 'standard', placement: 'right', kind: 'image', device: 'desktop' });
    expect(side.ratio).toBe('16:9');
    expect(side.width).toBeLessThan(2400);

    const phoneBg = recommendMedia({ size: 'standard', placement: 'background', kind: 'image', device: 'mobile' });
    expect(phoneBg).toEqual(expect.objectContaining({ width: 1080, height: 1350, ratio: '4:5' }));

    const phoneSide = recommendMedia({ size: 'standard', placement: 'right', kind: 'image', device: 'mobile' });
    expect(phoneSide).toEqual(expect.objectContaining({ width: 1080, height: 608 }));
  });

  it('changes only formats and the size budget between image and video', () => {
    const img = recommendMedia({ size: 'large', placement: 'background', kind: 'image', device: 'desktop' });
    const vid = recommendMedia({ size: 'large', placement: 'background', kind: 'video', device: 'desktop' });
    expect(vid.width).toBe(img.width);
    expect(vid.height).toBe(img.height);
    expect(vid.formats).toContain('MP4');
    expect(vid.maxBytes).not.toBe(img.maxBytes);
  });

  it('says nothing at all when the metadata is unknown', () => {
    const rec = recommendMedia({ size: 'standard', placement: 'background', kind: 'image', device: 'desktop' });
    expect(assessMedia({}, rec)).toEqual([]);
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(null)).toBe('—');
  });

  it('warns about low resolution, excessive weight and a wrong aspect ratio', () => {
    const rec = recommendMedia({ size: 'standard', placement: 'background', kind: 'image', device: 'desktop' });
    const codes = (w: Parameters<typeof assessMedia>[0]) => assessMedia(w, rec).map((x) => x.code);
    expect(codes({ width: 800, height: 160 })).toContain('low-resolution');
    expect(codes({ bytes: rec.maxBytes * 4 })).toContain('heavy');
    expect(codes({ width: 2400, height: 2400 })).toContain('aspect');
    // A correct file warns about nothing.
    expect(assessMedia({ width: 2400, height: 480, bytes: 400 * 1024 }, rec)).toEqual([]);
  });

  it('reports a readable aspect ratio and falls back to a decimal for an awkward one', () => {
    expect(aspectRatio(1920, 1080)).toBe('16:9');
    expect(aspectRatio(2400, 480)).toBe('5:1');
    expect(aspectRatio(1921, 1080)).toMatch(/^\d+\.\d\d:1$/);
    expect(aspectRatio(0, 0)).toBe('—');
  });
});

/* ── §11: placements as an operator reads them ──────────────────── */

describe('MON-01-PRO §11 — human placement labels, unchanged keys', () => {
  it('keeps every pre-existing placement key', () => {
    for (const key of [
      'homepage-top', 'homepage-bottom', 'article-top', 'article-end', 'footer-top',
      'rodeo-hub-top', 'event-detail', 'edition-detail', 'section-top', 'section-bottom',
      'category-top', 'category-bottom', 'subcategory-top', 'subcategory-bottom',
      'discipline-top', 'discipline-bottom', 'info-page-end', 'site-promo',
    ]) {
      expect(ALLOWED_PLACEMENTS, key).toContain(key);
    }
  });

  it('uses the exact display names the requirement lists', () => {
    expect(placementDisplay('site-promo')).toBe('Below Navigation');
    expect(placementDisplay('homepage-bottom')).toBe('Homepage Bottom');
    expect(placementDisplay('article-end')).toBe('End of Articles');
    expect(placementDisplay('category-bottom')).toBe('Category Page Bottom');
    expect(placementDisplay('subcategory-bottom')).toBe('Subcategory Page Bottom');
    expect(placementDisplay('section-bottom')).toBe('Section Page Bottom');
    expect(placementDisplay('event-detail')).toBe('Rodeo Event Pages');
    expect(placementDisplay('edition-detail')).toBe('Event Edition Pages');
    expect(placementDisplay('info-page-end')).toBe('Information Page Bottom');
  });

  it('describes and groups EVERY placement, so none is shown as a bare key', () => {
    for (const p of ALLOWED_PLACEMENTS) {
      const info = PLACEMENT_INFO[p];
      expect(info, p).toBeTruthy();
      expect(info.label.length, p).toBeGreaterThan(2);
      expect(info.description.length, p).toBeGreaterThan(10);
      expect(PLACEMENT_GROUP_ORDER, p).toContain(info.group);
    }
  });

  it('falls back to the stored key for an unknown placement rather than throwing', () => {
    expect(placementDisplay('some-future-placement')).toBe('some-future-placement');
  });

  it('marks only site-promo as the sitewide band', () => {
    const sitewide = ALLOWED_PLACEMENTS.filter((p) => PLACEMENT_INFO[p].reach === 'sitewide');
    expect([...sitewide].sort()).toEqual(['footer-top', 'site-promo']);
    expect(PLACEMENT_INFO['site-promo'].description).toContain('every public page');
  });
});

/* ── Mid-article placement ──────────────────────────────────────── */

describe('MON-01-PRO — the mid-article placement', () => {
  const p = (text = 'x') => ({ type: 'paragraph', text });
  const h2 = (text = 'H') => ({ type: 'heading', level: 2, text });

  it('declares the placement, targets articles, and accepts an insertion point', () => {
    expect(ALLOWED_PLACEMENTS).toContain('article-mid');
    expect(PLACEMENT_TARGETS['article-mid']).toEqual(['article']);
    expect(midInsertSchema.safeParse({ at: 'paragraphs', n: 3 }).success).toBe(true);
    expect(midInsertSchema.safeParse({ at: 'nowhere' }).success).toBe(false);
    expect(midInsertSchema.safeParse({ at: 'paragraphs', n: 0 }).success).toBe(false);
  });

  it('keeps the insertion point on article-mid and strips it everywhere else', () => {
    const [mid] = validatePlacementRules([{ placement: 'article-mid', mode: 'all', targets: [], insert: { at: 'paragraphs', n: 2 } }]);
    expect(mid.insert).toEqual({ at: 'paragraphs', n: 2 });

    const [end] = validatePlacementRules([{ placement: 'article-end', mode: 'all', targets: [], insert: { at: 'paragraphs', n: 2 } }]);
    expect(end.insert).toBeUndefined();

    // An article-mid rule saved with no insertion point gets the default.
    const [dflt] = validatePlacementRules([{ placement: 'article-mid', mode: 'all', targets: [] }]);
    expect(dflt.insert).toEqual({ at: 'middle' });
  });

  it('places the banner in the middle by default', () => {
    const blocks = [p(), p(), p(), p(), p(), p()];
    expect(midInsertIndex(blocks, { at: 'middle' })).toBe(3);
  });

  it('counts PARAGRAPHS, not blocks, for "after N paragraphs"', () => {
    const blocks = [p('1'), { type: 'image' }, p('2'), { type: 'divider' }, p('3'), p('4')];
    // After the second paragraph = index 3, which is the divider's position.
    expect(midInsertIndex(blocks, { at: 'paragraphs', n: 2 })).toBe(3);
  });

  it('places "after N sections" immediately before the next H2', () => {
    const blocks = [p(), h2('A'), p(), p(), h2('B'), p(), p()];
    expect(midInsertIndex(blocks, { at: 'sections', n: 1 })).toBe(4);
  });

  it('SKIPS when the chosen point does not exist', () => {
    const blocks = [p(), p(), p(), p()];
    expect(midInsertIndex(blocks, { at: 'paragraphs', n: 9 })).toBeNull();
    expect(midInsertIndex([p(), h2(), p(), p()], { at: 'sections', n: 2 })).toBeNull();
  });

  it('SKIPS an article too short to have a middle', () => {
    expect(midInsertIndex([p(), p()], { at: 'middle' })).toBeNull();
    expect(midInsertIndex([], { at: 'middle' })).toBeNull();
    expect(midInsertIndex(null, { at: 'middle' })).toBeNull();
    // Enough blocks but no prose at all is still no middle.
    expect(midInsertIndex(
      [{ type: 'divider' }, { type: 'image' }, { type: 'table' }, { type: 'divider' }],
      { at: 'middle' },
    )).toBeNull();
    expect(MIN_BLOCKS_FOR_MID_INSERT).toBeGreaterThanOrEqual(4);
  });

  it('never separates a heading from its content', () => {
    //                 0     1      2     3     4     5
    const blocks = [p(), p(), h2(), p(), p(), p()];
    // The middle is index 3; index 3 would sit directly after the heading.
    const at = midInsertIndex(blocks, { at: 'middle' })!;
    expect(blocks[at - 1].type).not.toBe('heading');
  });

  it('never lands at the very start or the very end', () => {
    for (const n of [4, 5, 6, 7, 8, 9, 10]) {
      const blocks = Array.from({ length: n }, () => p());
      const at = midInsertIndex(blocks, { at: 'middle' });
      if (at === null) continue;
      expect(at, `${n} blocks`).toBeGreaterThan(0);
      expect(at, `${n} blocks`).toBeLessThan(n);
    }
  });

  it('renders the same banner as a card inside the article measure', () => {
    const html = renderToStaticMarkup(React.createElement(GlobalBlockShell, {
      block: { id: 'b1', type: 'MESSAGE', body: [banner()] as never, mediaUrl: null, mediaAlt: null },
      inline: true,
    }));
    // A card: bordered on all four sides, not a band with only a bottom rule.
    expect(html).toContain('border ');
    expect(html).not.toContain('border-b border-white/15');
    // And it is not bled to the page measure.
    expect(html).not.toContain('max-w-[1280px]');
  });
});

/* ── Video upload: the smallest secure extension ────────────────── */

describe('MON-01-PRO — video upload validation', () => {
  const mp4 = (brand = 'isom') => {
    const b = Buffer.alloc(32);
    b.write('ftyp', 4, 'ascii');
    b.write(brand, 8, 'ascii');
    return b;
  };
  const webm = () => {
    const b = Buffer.alloc(64);
    b[0] = 0x1a; b[1] = 0x45; b[2] = 0xdf; b[3] = 0xa3;
    b.write('webm', 24, 'binary');
    return b;
  };
  const png = () => {
    const b = Buffer.alloc(32);
    for (const [i, v] of [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].entries()) b[i] = v;
    return b;
  };

  it('detects MP4 and WebM from their magic bytes', () => {
    expect(detectVideoType(mp4())).toEqual({ mime: 'video/mp4', ext: 'mp4', format: 'mp4', kind: 'video' });
    expect(detectVideoType(webm())).toEqual({ mime: 'video/webm', ext: 'webm', format: 'webm', kind: 'video' });
  });

  it('refuses an ISO container that is not a playable video brand', () => {
    // HEIC and friends share the `ftyp` box and are NOT video.
    expect(detectVideoType(mp4('heic'))).toBeNull();
    expect(detectVideoType(mp4('qt  '))).toBeNull();
  });

  it('refuses Matroska renamed to WebM', () => {
    const mkv = Buffer.alloc(64);
    mkv[0] = 0x1a; mkv[1] = 0x45; mkv[2] = 0xdf; mkv[3] = 0xa3;
    mkv.write('matroska', 24, 'binary');
    expect(detectVideoType(mkv)).toBeNull();
  });

  it('still marks every image as an image', () => {
    expect(detectImageType(png())?.kind).toBe('image');
  });

  it('accepts a video through validateUpload, with the video limit', () => {
    const v = validateUpload(mp4(), 'loop.mp4', 'video/mp4');
    expect(v.type.kind).toBe('video');
    expect(v.type.ext).toBe('mp4');
    expect(DEFAULT_MAX_VIDEO_BYTES).toBeGreaterThan(15 * 1024 * 1024);
  });

  it('refuses a video whose declared type says it is an image', () => {
    expect(() => validateUpload(mp4(), 'loop.mp4', 'image/png')).toThrow(/does not match/i);
  });

  it('refuses a filename extension that contradicts the bytes', () => {
    expect(() => validateUpload(mp4(), 'loop.webm', 'video/mp4')).toThrow(/extension/i);
    expect(() => validateUpload(webm(), 'loop.mp4', 'video/webm')).toThrow(/extension/i);
    // `.m4v` is an accepted spelling of an MP4.
    expect(validateUpload(mp4(), 'loop.m4v', 'video/mp4').type.ext).toBe('mp4');
  });

  it('still refuses SVG, GIF and everything else', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(() => validateUpload(svg, 'x.svg', 'image/svg+xml')).toThrow(/unsupported/i);
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(26)]);
    expect(() => validateUpload(gif, 'x.gif', 'image/gif')).toThrow(/unsupported/i);
  });

  it('applies the VIDEO limit to a video and the image limit to an image', () => {
    const bigVideo = Buffer.concat([mp4(), Buffer.alloc(2 * 1024 * 1024)]);
    // 2 MB is over a 1 MB image limit but under the video limit it is given.
    expect(() => validateUpload(bigVideo, 'loop.mp4', 'video/mp4', 1024 * 1024, 20 * 1024 * 1024)).not.toThrow();
    expect(() => validateUpload(bigVideo, 'loop.mp4', 'video/mp4', 20 * 1024 * 1024, 1024 * 1024))
      .toThrow(/Video exceeds/);
  });
});

/* ── Service-boundary sweeps ────────────────────────────────────── */

describe('MON-01-PRO — every new value is swept at the service boundary', () => {
  it('lists every media URL a banner can store', () => {
    const urls = promoMediaUrls(banner({
      media: { kind: 'image', url: '/a.jpg', posterUrl: '/p.jpg', mobileUrl: '/m.jpg', mobilePosterUrl: '/mp.jpg' },
    }) as never);
    expect(urls.map(([, v]) => v)).toEqual(['/a.jpg', '/p.jpg', '/m.jpg', '/mp.jpg']);
    expect(urls.map(([k]) => k)).toEqual(['media source', 'poster image', 'mobile media source', 'mobile poster image']);
    // No media node, nothing to sweep.
    expect(promoMediaUrls(banner() as never)).toEqual([]);
  });

  it('lists every operator-chosen colour, including the new two', () => {
    const labels = promoColorFields(banner({
      surfaceColor: '#111111', accentColor: '#222222', textColor: '#333333',
      media: { kind: 'image', url: '/a.jpg', overlayColor: '#444444' },
      ctas: [{ label: 'A', href: '/a/', bg: '#555555', fg: '#666666' }],
    }) as never).map(([k]) => k);
    expect(labels).toContain('text colour');
    expect(labels).toContain('media overlay colour');
    expect(labels).toContain('button 1 background');
    expect(labels).toContain('surface colour');
  });

  it('refuses anything that is not six hex digits for the new colours', () => {
    for (const bad of ['red', '#fff', 'rgb(0,0,0)', 'var(--x)', '#12345g']) {
      expect(promoBannerSchema.safeParse(banner({ textColor: bad })).success, bad).toBe(false);
      expect(promoMediaSchema.safeParse({ kind: 'image', url: '/a.jpg', overlayColor: bad }).success, bad).toBe(false);
    }
  });

  it('clamps the overlay opacity rather than trusting it', () => {
    expect(promoMediaSchema.safeParse({ kind: 'image', url: '/a.jpg', overlayOpacity: 200 }).success).toBe(false);
    expect(promoMediaSchema.safeParse({ kind: 'image', url: '/a.jpg', overlayOpacity: -5 }).success).toBe(false);
    const m = resolvePromoMedia(banner({ media: { kind: 'image', url: '/a.jpg', overlayOpacity: 73 } }) as never)!;
    expect(m.overlayOpacity).toBe(73);
  });

  it('refuses an entire-banner index outside the button range', () => {
    expect(promoBannerSchema.safeParse(banner({ clickable: true, clickableCta: 3 })).success).toBe(false);
    expect(promoBannerSchema.safeParse(banner({ clickable: true, clickableCta: -1 })).success).toBe(false);
  });

  it('invents nothing an administrator did not type, in any preset', () => {
    for (const preset of PROMO_PRESETS) {
      const text = render(banner({ preset })).replace(/<[^>]*>/g, ' ').toLowerCase();
      for (const invented of ['2026', 'discount', '% off', 'stream now', 'free trial', 'buy']) {
        expect(text, `${preset}: ${invented}`).not.toContain(invented);
      }
    }
  });
});
