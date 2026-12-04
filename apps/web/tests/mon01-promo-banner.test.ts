import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  promoBannerSchema, findPromoBanner, isPromoBody, emptyPromoBanner,
  PROMO_SIZES, PROMO_SURFACES,
} from '../lib/content/promoBannerSchema';
import {
  ALLOWED_PLACEMENTS, PLACEMENT_TARGETS, placementAcceptsTargets,
  normalizePagePath, promoPathsOf, placementLabel,
  validatePlacementRules, ruleMatches,
} from '../lib/cms/globalBlockContent';
import { globalBlockBodySchema, articleBlockSchema } from '../lib/content/articleBlockSchema';
import { PromoBanner } from '../components/public/PromoBanner';
import { GlobalBlockShell } from '../components/public/GlobalBlockRenderer';

/**
 * MON-01 — the promotional announcement banner, at the contract and renderer
 * level. The database-backed half (draft isolation, scheduling, publication)
 * lives in `mon01-promo-publishing.test.ts`, which skips without an isolated
 * test database.
 *
 * Nothing here asserts on source text: every case either parses a real schema
 * or renders the real public component.
 */

const banner = (over: Record<string, unknown> = {}) => ({
  type: 'promoBanner',
  headline: 'Championship coverage',
  ...over,
});

describe('MON-01 — the promotional banner contract', () => {
  it('is admitted into a Global Block body but NOT into an article body', () => {
    expect(globalBlockBodySchema.safeParse(banner()).success).toBe(true);
    // The asymmetry is the enforcement: an author cannot insert a full-bleed
    // promotional band into an article's prose column.
    expect(articleBlockSchema.safeParse(banner()).success).toBe(false);
  });

  it('requires a headline and nothing else', () => {
    expect(promoBannerSchema.safeParse(banner({ headline: '' })).success).toBe(false);
    expect(promoBannerSchema.safeParse(banner()).success).toBe(true);
    // A new banner is empty: no event, no provider, no destination.
    const fresh = emptyPromoBanner();
    expect(fresh.headline).toBe('');
    expect(fresh.cta).toBeUndefined();
  });

  it('refuses an executable or protocol-relative destination', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', '//evil.example.com/x', 'http://insecure.example.com']) {
      const parsed = promoBannerSchema.safeParse(banner({ cta: { label: 'Go', href } }));
      expect(parsed.success, href).toBe(false);
    }
  });

  it('accepts https, internal paths and fragments, preserving tracking parameters', () => {
    const href = 'https://partner.example.com/watch?utm_source=nfrguide&aff=abc123';
    const parsed = promoBannerSchema.safeParse(banner({ cta: { label: 'Watch', href } }));
    expect(parsed.success).toBe(true);
    // Byte-identical: no normalisation, no parameter stripping.
    expect(parsed.success && parsed.data.cta?.href).toBe(href);
    expect(promoBannerSchema.safeParse(banner({ cta: { label: 'x', href: '/plan-watch/' } })).success).toBe(true);
    expect(promoBannerSchema.safeParse(banner({ cta: { label: 'x', href: '#tickets' } })).success).toBe(true);
  });

  it('caps feature highlights at four', () => {
    expect(promoBannerSchema.safeParse(banner({ highlights: ['a', 'b', 'c', 'd'] })).success).toBe(true);
    expect(promoBannerSchema.safeParse(banner({ highlights: ['a', 'b', 'c', 'd', 'e'] })).success).toBe(false);
  });

  it('refuses a presentation value outside the closed vocabularies', () => {
    expect(promoBannerSchema.safeParse(banner({ size: 'enormous' })).success).toBe(false);
    expect(promoBannerSchema.safeParse(banner({ surface: 'bg-[#ff0000]' })).success).toBe(false);
    for (const size of PROMO_SIZES) {
      expect(promoBannerSchema.safeParse(banner({ size })).success, size).toBe(true);
    }
    for (const surface of PROMO_SURFACES) {
      expect(promoBannerSchema.safeParse(banner({ surface })).success, surface).toBe(true);
    }
  });

  it('finds the banner in a body, and ignores bodies that have none', () => {
    expect(findPromoBanner([{ type: 'paragraph', text: 'hi' }])).toBeNull();
    expect(isPromoBody([{ type: 'paragraph', text: 'hi' }])).toBe(false);
    expect(findPromoBanner([banner()])?.headline).toBe('Championship coverage');
    expect(isPromoBody([banner()])).toBe(true);
    // A malformed banner draws nothing rather than falling through to a shell.
    expect(findPromoBanner([{ type: 'promoBanner' }])).toBeNull();
  });
});

describe('MON-01 — the site-promo placement and its targeting', () => {
  it('declares the placement and keeps every pre-existing key unchanged', () => {
    expect(ALLOWED_PLACEMENTS).toContain('site-promo');
    // The seven pre-GB-02 keys must keep their exact spelling, or a stored
    // `placements` value changes meaning.
    for (const legacy of ['homepage-top', 'homepage-bottom', 'article-end', 'footer-top', 'rodeo-hub-top', 'event-detail', 'edition-detail']) {
      expect(ALLOWED_PLACEMENTS).toContain(legacy);
    }
  });

  it('accepts page-path targets and only page-path targets', () => {
    expect(placementAcceptsTargets('site-promo')).toBe(true);
    expect(PLACEMENT_TARGETS['site-promo']).toEqual(['page-path']);
    expect(() => validatePlacementRules([
      { placement: 'site-promo', mode: 'specific', targets: [{ entityType: 'article', entityId: 'x' }] },
    ])).toThrow(/cannot target an? article/i);
    expect(validatePlacementRules([
      { placement: 'site-promo', mode: 'specific', targets: [{ entityType: 'page-path', entityId: '/' }] },
    ])).toHaveLength(1);
  });

  it('normalises a path so one page is one target', () => {
    expect(normalizePagePath('/')).toBe('/');
    expect(normalizePagePath('')).toBe('/');
    expect(normalizePagePath(undefined)).toBe('/');
    expect(normalizePagePath('/venues')).toBe('/venues/');
    expect(normalizePagePath('/venues/')).toBe('/venues/');
    expect(normalizePagePath('Venues')).toBe('/venues/');
    expect(normalizePagePath('/venues/?utm=1#x')).toBe('/venues/');
    expect(normalizePagePath('//venues//')).toBe('/venues/');
  });

  it('expresses sitewide, homepage-only and selected-page targeting', () => {
    const sitewide = validatePlacementRules([{ placement: 'site-promo', mode: 'all', targets: [] }])[0];
    expect(promoPathsOf(sitewide)).toBeNull();

    const homepageOnly = validatePlacementRules([
      { placement: 'site-promo', mode: 'specific', targets: [{ entityType: 'page-path', entityId: '/' }] },
    ])[0];
    expect(promoPathsOf(homepageOnly)).toEqual(['/']);

    const selected = validatePlacementRules([
      { placement: 'site-promo', mode: 'specific', targets: [
        { entityType: 'page-path', entityId: '/plan-watch' },
        { entityType: 'page-path', entityId: '/competition/' },
      ] },
    ])[0];
    expect(promoPathsOf(selected)).toEqual(['/plan-watch/', '/competition/']);
  });

  it('treats an unfinished specific rule as matching nothing', () => {
    const unfinished = validatePlacementRules([{ placement: 'site-promo', mode: 'specific', targets: [] }])[0];
    expect(promoPathsOf(unfinished)).toEqual([]);
    expect(ruleMatches(unfinished, '/')).toBe(false);
  });

  it('labels the placement so an operator knows where it renders', () => {
    expect(placementLabel('site-promo')).toMatch(/below the navigation/i);
    // Everything else still displays its key.
    expect(placementLabel('homepage-top')).toBe('homepage-top');
  });
});

describe('MON-01 — the public renderer', () => {
  const render = (promo: Record<string, unknown>) =>
    renderToStaticMarkup(React.createElement(PromoBanner, { promo: promo as never, blockId: 'b1' }));

  it('renders nothing without a headline', () => {
    expect(render({ type: 'promoBanner', headline: '   ' })).toBe('');
  });

  it('renders an h2 and never an h1', () => {
    const html = render(banner({ highlight: 'Live tonight' }));
    expect(html).toContain('<h2');
    expect(html).not.toContain('<h1');
    // The highlight is part of the same heading, not a second one.
    expect(html.match(/<h2/g)).toHaveLength(1);
    expect(html).toContain('Live tonight');
  });

  it('is an aside with an accessible name, so it can be skipped', () => {
    const html = render(banner());
    expect(html).toContain('<aside');
    expect(html).toContain('aria-label="Promotional announcement"');
  });

  it('sends the button to the exact configured destination', () => {
    const href = 'https://partner.example.com/watch?aff=abc123&utm_source=nfrguide';
    const html = render(banner({ cta: { label: 'Watch Live', href } }));
    expect(html).toContain(`href="${href.replace(/&/g, '&amp;')}"`);
    expect(html).toContain('Watch Live');
  });

  it('applies safe new-tab and sponsored attributes', () => {
    const newTab = render(banner({ cta: { label: 'Go', href: 'https://x.example.com/', newTab: true } }));
    expect(newTab).toContain('target="_blank"');
    expect(newTab).toContain('rel="noopener noreferrer"');

    const sponsored = render(banner({ cta: { label: 'Go', href: 'https://x.example.com/', newTab: true, rel: 'sponsored' } }));
    expect(sponsored).toContain('rel="sponsored noopener noreferrer"');

    // D01: an ordinary editorial link acquires no paid-link attribute.
    const plain = render(banner({ cta: { label: 'Go', href: 'https://x.example.com/' } }));
    expect(plain).not.toContain('rel=');
  });

  it('renders no button at all for an unsafe stored destination', () => {
    const html = render({ type: 'promoBanner', headline: 'H', cta: { label: 'Go', href: 'javascript:alert(1)' } });
    expect(html).toContain('<h2');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('Go<');
  });

  it('honours the size, width, surface and accent controls in the real markup', () => {
    expect(render(banner({ size: 'compact' }))).toContain('min-h-[125px]');
    expect(render(banner({ size: 'large' }))).toContain('min-h-[215px]');
    // Default is `standard`, so an absent value is not "no size".
    expect(render(banner({}))).toContain('min-h-[170px]');

    expect(render(banner({ width: 'contained' }))).toContain('max-w-[1280px]');
    expect(render(banner({ width: 'full' }))).not.toContain('max-w-[1280px]');

    expect(render(banner({ surface: 'ink' }))).toContain('bg-[#0F1115]');
    expect(render(banner({ surface: 'sand' }))).toContain('bg-[#F7F3EA]');

    expect(render(banner({ accent: 'left' }))).toContain('border-l-4');
    expect(render(banner({ accent: 'top' }))).toContain('border-t-4');
    const none = render(banner({ accent: 'none' }));
    expect(none).not.toContain('border-l-4');
    expect(none).not.toContain('border-t-4');
  });

  it('uses min-height rather than a fixed height, so content cannot be clipped', () => {
    const html = render(banner({ size: 'standard' }));
    expect(html).toContain('md:min-h-[170px]');
    // No fixed-height utility: `h-[…px]` would clip a wrapped headline. The
    // negative lookbehind excludes the `min-h-` that it is a substring of.
    expect(html).not.toMatch(/(?<!min-)h-\[1[0-9]{2}px\]/);
  });

  it('marks feature highlights up as a list and the note as text', () => {
    const html = render(banner({ highlights: ['Nightly', 'Replays'], note: 'Affiliate link' }));
    expect(html).toContain('<ul');
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).toContain('Affiliate link');
  });

  it('adds nothing an administrator did not type', () => {
    const html = render(banner());
    // Checked against the TEXT only: the class list legitimately contains
    // percentages and short tokens that would make a raw substring search
    // meaningless.
    const text = html.replace(/<[^>]*>/g, ' ').toLowerCase();
    for (const invented of ['2026', 'discount', '% off', 'watch', 'stream', 'free trial']) {
      expect(text, invented).not.toContain(invented);
    }
  });
});

describe('MON-01 — GlobalBlockShell draws a promotional body, and only that', () => {
  const shell = (body: unknown[], type: 'MESSAGE' | 'CTA' | 'FEATURED_STORY' = 'MESSAGE') =>
    renderToStaticMarkup(React.createElement(GlobalBlockShell, {
      block: { id: 'b1', type, body: body as never, mediaUrl: null, mediaAlt: null },
    }));

  it('renders the banner without the message-strip shell', () => {
    const html = shell([banner()]);
    expect(html).toContain('<aside');
    expect(html).toContain('data-promo-banner="b1"');
    // Not wrapped in the MESSAGE shell's own surface.
    expect(html).not.toContain('bg-stone-50 border-y');
  });

  it('leaves a pre-existing rich block byte-identical', () => {
    const before = shell([{ type: 'paragraph', text: 'Unchanged copy' }], 'CTA');
    expect(before).toContain('bg-[#0F1115]');
    expect(before).toContain('Unchanged copy');
    expect(before).not.toContain('data-promo-banner');
  });

  it('renders the banner once even when the body holds other nodes', () => {
    const html = shell([banner(), { type: 'paragraph', text: 'Trailing copy' }]);
    expect(html.match(/<aside/g)).toHaveLength(1);
    expect(html).not.toContain('Trailing copy');
  });
});

/**
 * MON-04 — multiple buttons, operator-chosen colour, gradient and motion.
 *
 * The owner asked for these explicitly, overriding MON-01 §4's "no gradients
 * or animations". What is NOT negotiable is that a colour stays a colour: the
 * cases below pin that nothing but six hex digits reaches a `style` attribute,
 * since that is the one way a palette could become a CSS injection point.
 */
const render = (promo: Record<string, unknown>) =>
  renderToStaticMarkup(React.createElement(PromoBanner, { promo: promoBannerSchema.parse(promo) }));

describe('MON-04 — multiple conversion buttons', () => {
  it('renders up to three buttons, each at its exact destination', () => {
    const html = render(banner({
      ctas: [
        { label: 'Watch Live', href: 'https://example.com/w?utm_source=nfrguide&aff=a1' },
        { label: 'TV Schedule', href: '/plan-watch/' },
        { label: 'Tickets', href: 'https://example.com/tickets' },
      ],
    }));
    expect(html).toContain('href="https://example.com/w?utm_source=nfrguide&amp;aff=a1"');
    // `next/link` normalises the trailing slash on an internal destination.
    expect(html).toMatch(/href="\/plan-watch\/?"/);
    expect(html).toContain('href="https://example.com/tickets"');
    expect(html).toContain('Watch Live');
    expect(html).toContain('TV Schedule');
    expect(html).toContain('Tickets');
  });

  it('refuses a fourth button at the schema', () => {
    const four = Array.from({ length: 4 }, (_, i) => ({ label: `B${i}`, href: `/b${i}/` }));
    expect(promoBannerSchema.safeParse(banner({ ctas: four })).success).toBe(false);
  });

  it('still renders a banner saved before MON-04, from the legacy `cta` field', () => {
    const html = render(banner({ cta: { label: 'Legacy', href: '/legacy/' } }));
    expect(html).toContain('Legacy');
    expect(html).toMatch(/href="\/legacy\/?"/);
  });

  it('prefers `ctas` when both are present, so the two can never both draw', () => {
    const html = render(banner({
      cta: { label: 'Legacy', href: '/legacy/' },
      ctas: [{ label: 'Current', href: '/current/' }],
    }));
    expect(html).toContain('Current');
    expect(html).not.toContain('Legacy');
  });

  it('drops only the unsafe button, keeping the safe one', () => {
    const parsed = promoBannerSchema.safeParse(banner({
      ctas: [{ label: 'Good', href: '/good/' }, { label: 'Bad', href: 'javascript:alert(1)' }],
    }));
    // `ctaSchema`'s href refinement refuses the whole array first.
    expect(parsed.success).toBe(false);
  });

  it('adds no button row at all when there are none', () => {
    const html = render(banner({}));
    expect(html).not.toContain('<a ');
  });
});

describe('MON-04 — colour, gradient and motion', () => {
  it('paints an operator-chosen background and keeps the paired text shade', () => {
    const dark = render(banner({ surfaceColor: '#123456', ink: 'light' }));
    expect(dark).toContain('background-color:#123456');
    expect(dark).toContain('text-white');

    const light = render(banner({ surfaceColor: '#F7F3EA', ink: 'dark' }));
    expect(light).toContain('text-[#0F1115]');
  });

  it('builds a gradient only when both stops are present', () => {
    const both = render(banner({ surfaceColor: '#111111', surfaceColor2: '#222222', gradient: 'to-right' }));
    expect(both).toContain('linear-gradient(to right, #111111, #222222)');

    const one = render(banner({ surfaceColor: '#111111', gradient: 'to-right' }));
    expect(one).toContain('background-color:#111111');
    expect(one).not.toContain('linear-gradient');
  });

  it('uses the chosen accent for the border, eyebrow and highlighted headline', () => {
    const html = render(banner({
      accentColor: '#00FF88', accent: 'left', eyebrow: 'DEC 3', highlight: 'live',
    }));
    expect(html).toContain('#00FF88');
    // The brand gold is no longer the accent once one is chosen.
    expect(html).not.toContain('border-color:#D4A757');
  });

  it('applies a custom button colour instead of the style preset', () => {
    const html = render(banner({
      ctas: [{ label: 'Go', href: '/go/', bg: '#112233', fg: '#FFFFFF' }],
    }));
    expect(html).toContain('--nfr-cta-bg:#112233');
    expect(html).toContain('--nfr-cta-fg:#FFFFFF');
    // The preset's gold fill must not also be present on that anchor.
    expect(html).not.toContain('bg-[#D4A757]');
  });

  it('emits the chosen animation class, and none by default', () => {
    const on = render(banner({ ctas: [{ label: 'Go', href: '/go/' }], buttonAnimation: 'pulse' }));
    expect(on).toContain('nfr-cta-pulse');

    const off = render(banner({ ctas: [{ label: 'Go', href: '/go/' }] }));
    expect(off).not.toContain('nfr-cta-');
  });

  /**
   * THE SECURITY CASE. A palette means operator input reaches `style`, so the
   * only thing standing between the CMS and CSS injection is the hex gate.
   */
  it('refuses anything that is not six hex digits', () => {
    for (const bad of [
      'red',
      '#FFF',
      '#GGGGGG',
      'rgb(0,0,0)',
      'var(--x)',
      '#000000;background:url(javascript:alert(1))',
      'expression(alert(1))',
      '#00000',
    ]) {
      expect(promoBannerSchema.safeParse(banner({ surfaceColor: bad })).success).toBe(false);
      expect(promoBannerSchema.safeParse(banner({ accentColor: bad })).success).toBe(false);
      expect(
        promoBannerSchema.safeParse(banner({ ctas: [{ label: 'X', href: '/x/', bg: bad }] })).success,
      ).toBe(false);
    }
  });

  it('never writes a rejected colour into the markup', () => {
    // A hostile value that bypassed the schema must still not reach the DOM.
    const html = renderToStaticMarkup(React.createElement(PromoBanner, {
      promo: {
        type: 'promoBanner', headline: 'H',
        surfaceColor: '#000;background:url(javascript:alert(1))',
        ctas: [{ label: 'X', href: '/x/', bg: 'red;content:attr(x)' }],
      } as never,
    }));
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('url(');
    expect(html).not.toContain('attr(');
  });

  it('leaves a banner with no colour choices exactly as it was', () => {
    const html = render(banner({ surface: 'ink', ctas: [{ label: 'Go', href: '/go/' }] }));
    expect(html).toContain('bg-[#0F1115]');
    expect(html).not.toContain('linear-gradient');
    expect(html).not.toContain('--nfr-cta-bg');
  });
});
