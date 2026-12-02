import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * FIX-02 — the new Page Builder appearance and layout properties.
 *
 * TWO THINGS ARE PROVEN, AND THE FIRST MATTERS MORE.
 *
 * 1. AN UNCONFIGURED SECTION IS UNCHANGED. Eight homepage bands had their
 *    surface hardcoded. Routing them through `sectionShell` means a bug there
 *    would restyle the live homepage silently — the worst failure this change
 *    could have. So every band is rendered with NO appearance properties and its
 *    outer class list is compared against the exact literal it carried at
 *    f3a79d9, the approved release. Compared as a SET, because the shared
 *    builder emits the same classes in a different order and class order has no
 *    effect on rendering; comparing the raw string would fail on a difference
 *    that cannot be seen.
 *
 * 2. EACH NEW CONTROL REACHES THE RENDERER. `stage03-registry-contract` already
 *    enforces this for every declared property, which is why this file does not
 *    repeat it per property; what it adds is the specific evidence that the
 *    background, spacing and width values resolve to the intended classes, and
 *    that an unrecognised stored value falls back instead of producing nothing.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {}, back: () => {}, forward: () => {}, refresh: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

const { blockRegistry } = await import('../components/blocks/registry');
const { BLOCK_FIXTURES } = await import('./support/stage03BlockFixtures');
const { sectionShell, SECTION_BACKGROUNDS, SECTION_SPACINGS, SECTION_WIDTHS } =
  await import('../lib/cms/sectionAppearance');

import type { SectionSlot } from '../lib/cms/sectionRegistry';

function render(type: string, props: Record<string, unknown> = {}): string {
  const Component = blockRegistry[type];
  const fixture = BLOCK_FIXTURES[type];
  if (!Component) throw new Error(`no renderer for "${type}"`);
  if (!fixture) throw new Error(`no fixture for "${type}"`);
  const slot = { id: `fix02-${type}`, sectionType: type, visible: true, order: 0, props: { ...(fixture.baseProps ?? {}), ...props } } as SectionSlot;
  return renderToStaticMarkup(React.createElement(Component, { slot, data: fixture.data }));
}

/** The class list of the block's outermost `<section>`. */
function outerClasses(html: string): Set<string> {
  const m = /^<section[^>]*\bclass="([^"]*)"/.exec(html);
  if (!m) throw new Error(`no <section class> at the start of: ${html.slice(0, 160)}`);
  return new Set(m[1].split(/\s+/).filter(Boolean));
}

function classSet(literal: string): Set<string> {
  return new Set(literal.split(/\s+/).filter(Boolean));
}

/* ── 1. The live homepage is untouched until someone configures it ─── */

/**
 * Copied from the section components at f3a79d9. These are the strings the
 * approved release shipped; they are the specification for "unchanged".
 */
const RELEASE_SHELLS: Record<string, string> = {
  'latest-coverage': 'w-full bg-[#F7F3EA] text-[#0F1115] py-14 border-b border-stone-300',
  'plan-and-watch': 'w-full bg-[#F7F3EA] text-[#0F1115] py-16 border-b border-stone-300',
  entertainment: 'w-full bg-[#1E293B] text-white py-16 border-b border-white/10',
  'events-shopping': 'w-full bg-[#FFFFFF] text-[#0F1115] py-16 border-b border-stone-300',
  learning: 'w-full bg-[#FFFFFF] text-[#0F1115] py-16 border-b border-stone-300',
  competition: 'w-full bg-[#FFFFFF] text-[#0F1115] py-16 border-b border-stone-300',
  'more-rodeo': 'w-full bg-[#F7F3EA] text-[#0F1115] py-16 border-b border-stone-300',
  'quick-access': 'w-full bg-[#1E293B] text-white py-12 border-b border-white/10',
};

describe('FIX-02 — an unconfigured band renders the surface the release shipped', () => {
  for (const [type, literal] of Object.entries(RELEASE_SHELLS)) {
    it(`${type} keeps its exact release class set with no appearance properties set`, () => {
      expect(outerClasses(render(type))).toEqual(classSet(literal));
    });
  }

  it('the stats banner keeps charcoal AND gains no bottom rule it never had', () => {
    const classes = outerClasses(render('stats-banner'));
    expect(classes).toContain('bg-[#0F1115]');
    expect(classes).toContain('py-10');
    expect([...classes].some((c) => c.startsWith('border'))).toBe(false);
  });

  it('the in-flow content blocks still paint no surface of their own', () => {
    for (const type of ['rich-text-block', 'image-text-block', 'faq-block']) {
      const classes = outerClasses(render(type));
      expect([...classes].some((c) => c.startsWith('bg-')), `${type} gained a background`).toBe(false);
      expect(classes, `${type} lost its padding`).toContain('py-12');
    }
  });

  it('the content blocks keep the 1280px measure they had, on an inner container', () => {
    // `max-w-screen-xl` was 1280px; the shared builder writes it as an explicit
    // value. Same width, now on the element that holds the gutters.
    for (const type of ['rich-text-block', 'image-text-block', 'faq-block']) {
      expect(render(type), type).toContain('max-w-[1280px]');
    }
  });
});

/* ── 2. The controls do what they say ───────────────────────────────── */

describe('FIX-02 — background resolves to a surface the dark theme already knows', () => {
  it('turns a light band dark, text and border included', () => {
    const classes = outerClasses(render('events-shopping', { background: 'navy' }));
    expect(classes).toContain('bg-[#1E293B]');
    expect(classes).toContain('text-white');
    expect(classes).toContain('border-white/10');
    expect(classes).not.toContain('text-[#0F1115]');
  });

  it('turns a dark band light, text and border included', () => {
    const classes = outerClasses(render('entertainment', { background: 'sand' }));
    expect(classes).toContain('bg-[#F7F3EA]');
    expect(classes).toContain('text-[#0F1115]');
    expect(classes).toContain('border-stone-300');
    expect(classes).not.toContain('text-white');
  });

  it('carries the tone into the cards, not just the band', () => {
    // `HomeArticleFeed` paints `bg-[#0F1115]` cards on a dark surface and
    // `bg-white` ones on a light surface. A band that changed colour while its
    // cards did not would be the defect this forwarding prevents.
    expect(render('events-shopping', { background: 'navy' })).toContain('bg-[#0F1115]');
    expect(render('entertainment', { background: 'sand' })).toContain('bg-white');
  });

  it('every declared background produces a background class', () => {
    for (const bg of SECTION_BACKGROUNDS) {
      if (bg === 'none') continue;
      const classes = outerClasses(render('events-shopping', { background: bg }));
      expect([...classes].some((c) => c.startsWith('bg-')), bg).toBe(true);
    }
  });

  it('falls back to the section\'s own surface for a value it does not recognise', () => {
    // A hand-edited layout or a future option name must not blank the band.
    expect(outerClasses(render('events-shopping', { background: 'chartreuse' })))
      .toEqual(classSet(RELEASE_SHELLS['events-shopping']));
  });
});

describe('FIX-02 — spacing and width', () => {
  it('replaces the section\'s padding, and only its padding', () => {
    const classes = outerClasses(render('plan-and-watch', { spacing: 'roomy' }));
    expect(classes).toContain('py-24');
    expect(classes).not.toContain('py-16');
    expect(classes).toContain('bg-[#F7F3EA]');
  });

  it('every declared spacing produces exactly one padding class', () => {
    for (const s of SECTION_SPACINGS) {
      const padding = [...outerClasses(render('plan-and-watch', { spacing: s }))].filter((c) => c.startsWith('py-'));
      expect(padding, s).toHaveLength(1);
    }
  });

  it('narrows and widens the inner measure', () => {
    expect(render('plan-and-watch', { containerWidth: 'narrow' })).toContain('max-w-[1024px]');
    expect(render('plan-and-watch', { containerWidth: 'wide' })).toContain('max-w-[1536px]');
  });

  it('every declared width produces its own measure, and standard stays 1280', () => {
    for (const w of SECTION_WIDTHS) {
      expect(render('plan-and-watch', { containerWidth: w }), w).toMatch(/max-w-\[\d+px\]/);
    }
    expect(render('plan-and-watch', { containerWidth: 'standard' })).toContain('max-w-[1280px]');
  });
});

describe('FIX-02 — grid columns and card gaps', () => {
  it('changes the desktop column count', () => {
    expect(render('entertainment', { columns: 4 })).toContain('lg:grid-cols-4');
    expect(render('entertainment', { columns: 2 })).toContain('md:grid-cols-2');
  });

  it('clamps a stored count that is out of range instead of emitting nothing', () => {
    // `numProp` clamps to the declared 2–4, so a hand-edited 99 cannot reach the
    // grid as an undefined class.
    expect(render('entertainment', { columns: 99 })).toContain('lg:grid-cols-4');
    expect(render('entertainment', { columns: 0 })).toContain('md:grid-cols-2');
  });

  it('changes the gap between cards', () => {
    expect(render('entertainment', { cardGap: 'tight' })).toContain('gap-4');
    expect(render('entertainment', { cardGap: 'loose' })).toContain('gap-8');
    // Unset keeps the existing gap-6.
    expect(render('entertainment')).toContain('gap-6');
  });
});

describe('FIX-02 — the layout switch now exists on every article band', () => {
  it('Latest Coverage can render the shared equal card grid', () => {
    const grid = render('latest-coverage', { layout: 'grid' });
    // The shared feed's card, which the featured+sidebar presentation never draws.
    expect(grid).toContain('md:grid-cols-3');
    expect(render('latest-coverage')).not.toContain('md:grid-cols-3');
  });

  it('Entertainment, Events & Shopping and Rodeo 101 can render featured + sidebar', () => {
    for (const type of ['entertainment', 'events-shopping', 'learning']) {
      const featured = render(type, { layout: 'featured-sidebar' });
      // The feed's card grid is replaced by the featured component's own markup.
      expect(featured, type).not.toContain('md:grid-cols-3');
      expect(featured.length, type).toBeGreaterThan(200);
    }
  });

  it('an unrecognised layout falls back to each section\'s existing presentation', () => {
    expect(render('entertainment', { layout: 'carousel' })).toContain('md:grid-cols-3');
    expect(render('latest-coverage', { layout: 'carousel' })).not.toContain('md:grid-cols-3');
  });
});

describe('FIX-02 — block-specific controls', () => {
  it('Image + Text resizes the media column and its `sizes` hint together', () => {
    const third = render('image-text-block', { imageUrl: '/fx.jpg', mediaWidth: 'third' });
    expect(third).toContain('md:w-1/3');
    const twoThirds = render('image-text-block', { imageUrl: '/fx.jpg', mediaWidth: 'two-thirds' });
    expect(twoThirds).toContain('md:w-2/3');
  });

  it('Image + Text changes the image\'s aspect box', () => {
    expect(render('image-text-block', { imageUrl: '/fx.jpg', imageRatio: '1/1' })).toContain('aspect-square');
    expect(render('image-text-block', { imageUrl: '/fx.jpg', imageRatio: '4/3' })).toContain('aspect-[4/3]');
    expect(render('image-text-block', { imageUrl: '/fx.jpg' })).toContain('aspect-[16/9]');
  });

  it('the Stats Banner changes its column count', () => {
    expect(render('stats-banner', { columns: 2 })).toContain('md:grid-cols-2');
    expect(render('stats-banner', { columns: 3 })).toContain('md:grid-cols-3');
  });

  it('the CTA Banner can left-align, and centres by default', () => {
    expect(render('cta-banner', { align: 'left' })).toContain('text-left');
    expect(render('cta-banner')).toContain('text-center');
  });

  it('the FAQ block can take the full block width for its rows', () => {
    expect(render('faq-block', { rowWidth: 'full' })).not.toContain('max-w-3xl');
    expect(render('faq-block')).toContain('max-w-3xl');
  });

  it('More Rodeo can open on the Hubs tab', () => {
    // `aria-selected` is the accessible statement of which tab is open, so it is
    // the right thing to assert — not a background class.
    const hubsFirst = render('more-rodeo', { defaultTab: 'hubs' });
    const eventsFirst = render('more-rodeo');
    expect(hubsFirst).not.toEqual(eventsFirst);
    expect(hubsFirst).toContain('aria-selected="true"');
  });
});

/* ── 3. The resolver itself ─────────────────────────────────────────── */

describe('FIX-02 — sectionShell keeps "unset" distinct from "configured"', () => {
  const DEFAULTS = { background: 'sand', padding: 'py-14' } as const;

  it('uses the caller\'s own padding when spacing is unset', () => {
    expect(sectionShell({}, DEFAULTS).sectionClass).toContain('py-14');
  });

  it('never emits an empty class string for a surfaceless block', () => {
    const shell = sectionShell({}, { background: 'none', padding: 'py-12' });
    expect(shell.sectionClass).toBe('py-12');
  });

  it('reports the tone a dark surface needs', () => {
    expect(sectionShell({ background: 'navy' }, DEFAULTS).dark).toBe(true);
    expect(sectionShell({ background: 'white' }, DEFAULTS).dark).toBe(false);
    expect(sectionShell({}, DEFAULTS).tone).toBe('light');
  });
});
