import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  heroInfoItemSchema, heroInfoItemsSchema, heroActionSchema, heroActionsSchema,
  readHeroInfoItems, readHeroActions, readHeroActionDrafts, heroPanelHasContent,
  MAX_HERO_INFO_ITEMS, MAX_HERO_ACTIONS,
  HERO_CONTENT_ALIGNS, HERO_PANEL_SURFACES, HERO_PANEL_ACCENT_COLORS,
} from '../lib/cms/heroPanel';
import { HOMEPAGE_SECTIONS } from '../lib/cms/sectionRegistry';
import { EditorialHero } from '../components/sections/EditorialHero';
import { HeroInfoPanel } from '../components/sections/HeroInfoPanel';
import { slotBool, slotEnum, slotHeroInfoItems, slotHeroActions } from '../components/blocks/blockProps';
import type { SectionSlot } from '../lib/cms/sectionRegistry';
import type { Article } from '../types';

/**
 * MON-02 — the Editorial Hero's information & action panel.
 *
 * Every case either parses a real schema, reads a real slot through the real
 * reader, or renders the real public component. None asserts on source text.
 *
 * The ILLUSTRATIVE values from §8 ("EVENT DATES", "Dec 3–12, 2026", the venue)
 * appear only as TEST INPUT. Nothing in the registry, the schema or the
 * renderer carries them, which is what the "must not be hardcoded" requirement
 * means and what the last describe below asserts.
 */

const article = (over: Partial<Article> = {}): Article => ({
  id: 'a1',
  slug: 'lead-story',
  title: 'Lead story headline',
  deck: 'A short editorial deck for the lead story.',
  category: 'Competition',
  subcategory: 'Bull Riding',
  readTime: '6 min read',
  heroImage: '/assets/images/hero.jpg',
  author: { name: 'Jane Doe', role: 'Senior Writer' },
  ...over,
} as unknown as Article);

const slot = (props: Record<string, unknown>): SectionSlot => ({
  id: 'hero-1', sectionType: 'editorial-hero', visible: true, order: 0, props,
});

const ITEMS = [
  { label: 'EVENT DATES', value: 'Dec 3–12, 2026' },
  { label: 'NIGHTLY START TIME', value: '5:45 PM PT / 8:45 PM ET' },
];

const renderHero = (props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(React.createElement(EditorialHero, {
    leadArticle: article(), secondaryStories: [], ...props,
  } as never));

/* ── The contract ───────────────────────────────────────────────── */

describe('MON-02 — the information panel contract', () => {
  it('requires both a label and a value on an item', () => {
    expect(heroInfoItemSchema.safeParse({ label: 'A', value: 'B' }).success).toBe(true);
    expect(heroInfoItemSchema.safeParse({ label: '', value: 'B' }).success).toBe(false);
    expect(heroInfoItemSchema.safeParse({ label: 'A', value: '' }).success).toBe(false);
  });

  it('accepts only an icon from the approved catalogue, and refuses unknown keys', () => {
    expect(heroInfoItemSchema.safeParse({ label: 'A', value: 'B', icon: 'calendar' }).success).toBe(true);
    expect(heroInfoItemSchema.safeParse({ label: 'A', value: 'B', icon: 'skull' }).success).toBe(false);
    // `.strict()`: nothing an editor supplies can smuggle in an extra field.
    expect(heroInfoItemSchema.safeParse({ label: 'A', value: 'B', className: 'x' }).success).toBe(false);
  });

  it('caps items at four and buttons at two', () => {
    const four = Array.from({ length: 4 }, (_, i) => ({ label: `L${i}`, value: `V${i}` }));
    expect(heroInfoItemsSchema.safeParse(four).success).toBe(true);
    expect(heroInfoItemsSchema.safeParse([...four, { label: 'L4', value: 'V4' }]).success).toBe(false);
    expect(MAX_HERO_INFO_ITEMS).toBe(4);

    const two = [{ label: 'A', href: '/a/' }, { label: 'B', href: '/b/' }];
    expect(heroActionsSchema.safeParse(two).success).toBe(true);
    expect(heroActionsSchema.safeParse([...two, { label: 'C', href: '/c/' }]).success).toBe(false);
    expect(MAX_HERO_ACTIONS).toBe(2);
  });

  it('inherits the shared CTA rules for a hero button', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', '//evil.example.com/x', 'http://insecure.example.com']) {
      expect(heroActionSchema.safeParse({ label: 'Go', href }).success, href).toBe(false);
    }
    expect(heroActionSchema.safeParse({ label: 'Go', href: 'https://x.example.com/' }).success).toBe(true);
    expect(heroActionSchema.safeParse({ label: 'Go', href: '/tv-schedule/' }).success).toBe(true);
    // The one addition: a per-button on/off switch.
    expect(heroActionSchema.safeParse({ label: 'Go', href: '/a/', enabled: false }).success).toBe(true);
  });
});

describe('MON-02 — the readers resolve absent and malformed data safely', () => {
  it('reads an absent property as empty, so a pre-MON-02 layout is unaffected', () => {
    expect(readHeroInfoItems(undefined)).toEqual([]);
    expect(readHeroActions(undefined)).toEqual([]);
    expect(readHeroInfoItems('')).toEqual([]);
    expect(readHeroActions(null)).toEqual([]);
  });

  it('drops one unusable item rather than failing the whole hero', () => {
    const items = readHeroInfoItems([{ label: 'Good', value: 'Yes' }, { label: 'Bad' }, 42]);
    expect(items).toEqual([{ label: 'Good', value: 'Yes' }]);
  });

  it('omits a disabled button and an unsafe destination', () => {
    const actions = readHeroActions([
      { label: 'Live', href: 'https://x.example.com/' },
      { label: 'Off', href: '/off/', enabled: false },
      { label: 'Bad', href: 'javascript:alert(1)' },
    ]);
    expect(actions.map((a) => a.label)).toEqual(['Live']);
    // `enabled` is stripped from what the renderer receives — it is editor state.
    expect(actions[0]).not.toHaveProperty('enabled');
    // The editor's own reader keeps the disabled one, so its URL is not lost.
    expect(readHeroActionDrafts([{ label: 'Off', href: '/off/', enabled: false }])).toHaveLength(1);
  });

  it('treats an absent `enabled` as on', () => {
    expect(readHeroActions([{ label: 'A', href: '/a/' }])).toHaveLength(1);
  });

  it('knows when a panel has nothing to draw', () => {
    expect(heroPanelHasContent([], '', [])).toBe(false);
    expect(heroPanelHasContent([], '   ', [])).toBe(false);
    expect(heroPanelHasContent(ITEMS, '', [])).toBe(true);
    expect(heroPanelHasContent([], 'Thomas & Mack Center', [])).toBe(true);
    expect(heroPanelHasContent([], '', [{ label: 'A', href: '/a/' }])).toBe(true);
  });
});

/* ── The registry and the slot readers ──────────────────────────── */

describe('MON-02 — the Page Builder registry', () => {
  const hero = HOMEPAGE_SECTIONS.find((s) => s.type === 'editorial-hero')!;
  const keys = hero.editableProps.map((p) => p.key);

  it('declares a control for every behaviour the renderer implements', () => {
    for (const key of [
      'infoPanelEnabled', 'infoItems', 'infoRowLabel', 'infoRowValue', 'heroActions',
      'showReadMore', 'showAuthor', 'contentAlign', 'infoPanelLayout', 'ctaAlign',
      'infoPanelSpacing', 'infoPanelSurface', 'infoPanelAccent', 'infoPanelAccentColor',
    ]) {
      expect(keys, key).toContain(key);
    }
  });

  it('declares no control the renderer ignores', () => {
    /*
      §10 — "Do not add controls that have no corresponding public-renderer
      behaviour." Each new key is asserted to change the rendered markup in the
      describes below; this case pins the list so a future key cannot be added
      here without a renderer behaviour and a test for it.
    */
    const newKeys = keys.filter((k) => ![
      'featuredIds', 'heroImageUrl', 'heroImageAlt', 'kicker', 'ctaText', 'secondaryCount',
    ].includes(k));
    expect(newKeys.sort()).toEqual([
      'contentAlign', 'ctaAlign', 'heroActions', 'infoItems', 'infoPanelAccent',
      'infoPanelAccentColor', 'infoPanelEnabled', 'infoPanelLayout', 'infoPanelSpacing',
      'infoPanelSurface', 'infoRowEnabled', 'infoRowIcon', 'infoRowLabel', 'infoRowValue',
      'showAuthor', 'showReadMore',
    ]);
  });

  it('defaults the panel OFF and both existing elements ON', () => {
    expect(hero.defaultProps.infoPanelEnabled).toBe(false);
    expect(hero.defaultProps.infoItems).toEqual([]);
    expect(hero.defaultProps.heroActions).toEqual([]);
    expect(hero.defaultProps.showReadMore).toBe(true);
    expect(hero.defaultProps.showAuthor).toBe(true);
    // Every presentation default is "not configured", so the hero keeps its own.
    for (const k of ['contentAlign', 'infoPanelLayout', 'infoPanelSurface', 'infoPanelAccent', 'infoPanelAccentColor', 'infoPanelSpacing', 'ctaAlign']) {
      expect(hero.defaultProps[k], k).toBe('');
    }
  });

  it('puts every select option in a closed, declared list', () => {
    for (const p of hero.editableProps) {
      if (p.type !== 'select') continue;
      expect(p.options?.length, p.key).toBeGreaterThan(0);
      // The empty "not configured" option must be declared, or validateOneProp
      // would reject the registry's own default.
      expect(p.options!.some((o) => o.value === ''), p.key).toBe(true);
    }
  });

  it('reads a slot through the shared readers with pre-MON-02 fallbacks', () => {
    const bare = slot({});
    expect(slotBool(bare, 'infoPanelEnabled', false)).toBe(false);
    expect(slotBool(bare, 'showReadMore', true)).toBe(true);
    expect(slotBool(bare, 'showAuthor', true)).toBe(true);
    expect(slotHeroInfoItems(bare)).toEqual([]);
    expect(slotHeroActions(bare)).toEqual([]);
    expect(slotEnum(bare, 'contentAlign', HERO_CONTENT_ALIGNS)).toBeUndefined();
    // An unrecognised stored value is "not configured", never an error.
    expect(slotEnum(slot({ contentAlign: 'sideways' }), 'contentAlign', HERO_CONTENT_ALIGNS)).toBeUndefined();
    expect(slotEnum(slot({ infoPanelSurface: 'ink' }), 'infoPanelSurface', HERO_PANEL_SURFACES)).toBe('ink');
    expect(slotHeroInfoItems(slot({ infoItems: ITEMS }))).toEqual(ITEMS);
  });
});

/* ── The renderer: the disabled default ─────────────────────────── */

describe('MON-02 — with the panel disabled the hero is unchanged', () => {
  it('renders no panel, no action row, the button and the author row', () => {
    const html = renderHero();
    expect(html).not.toContain('data-hero-info-panel');
    expect(html).not.toContain('data-hero-actions');
    expect(html).toContain('Read Full Article');
    expect(html).toContain('Jane Doe');
    // Bottom-aligned, exactly as before MON-02.
    expect(html).toContain('justify-end');
    expect(html).not.toContain('justify-start');
  });

  it('keeps the headline as text with the button carrying the only link', () => {
    const html = renderHero();
    expect(html).toContain('<h1');
    // One crawlable href for the lead article, on the CTA — the Stage 08 rule.
    expect(html.match(/href="\/articles\/lead-story\/?"/g) ?? []).toHaveLength(1);
  });

  it('renders nothing extra when the panel is on but empty', () => {
    const html = renderHero({ infoPanelEnabled: true });
    expect(html).not.toContain('data-hero-info-panel');
    expect(html).toContain('justify-end');
  });
});

/* ── The renderer: the panel enabled ───────────────────────────── */

describe('MON-02 — with the panel enabled', () => {
  const full = {
    infoPanelEnabled: true,
    infoItems: ITEMS,
    infoRowLabel: 'VENUE',
    infoRowValue: 'Thomas & Mack Center, Las Vegas, Nevada',
    heroActions: [
      { label: 'WATCH LIVE', href: 'https://partner.example.com/live?aff=xyz' },
      { label: 'TV SCHEDULE', href: '/plan-watch/' },
    ],
  };

  it('draws the items as a description list below the description', () => {
    const html = renderHero(full);
    expect(html).toContain('data-hero-info-panel');
    expect(html).toContain('<dl');
    expect(html.match(/<dt/g)).toHaveLength(2);
    expect(html).toContain('EVENT DATES');
    expect(html).toContain('5:45 PM PT / 8:45 PM ET');
    // The panel sits after the deck and before the byline.
    const deck = html.indexOf('A short editorial deck');
    const panel = html.indexOf('data-hero-info-panel');
    const byline = html.indexOf('Jane Doe');
    expect(deck).toBeLessThan(panel);
    expect(panel).toBeLessThan(byline);
  });

  it('draws the optional full-width row, and omits it when empty', () => {
    expect(renderHero(full)).toContain('Thomas &amp; Mack Center, Las Vegas, Nevada');
    const noRow = renderHero({ ...full, infoRowValue: '', infoRowLabel: '' });
    expect(noRow).toContain('data-hero-info-panel');
    expect(noRow).not.toContain('VENUE');
  });

  it('lifts the content stack by default, and honours an explicit alignment', () => {
    expect(renderHero(full)).toContain('justify-start');
    expect(renderHero({ ...full, contentAlign: 'center' })).toContain('justify-center');
    expect(renderHero({ ...full, contentAlign: 'bottom' })).toContain('justify-end');
  });

  it('sends each custom button to its exact destination', () => {
    const html = renderHero(full);
    expect(html).toContain('href="https://partner.example.com/live?aff=xyz"');
    // `next/link` normalises the trailing slash, so the assertion tolerates
    // both spellings rather than pinning the router's behaviour.
    expect(html).toMatch(/href="\/plan-watch\/?"/);
    expect(html).toContain('WATCH LIVE');
    expect(html).toContain('TV SCHEDULE');
  });

  it('places the custom buttons outside every anchor', () => {
    const html = renderHero(full);
    const row = html.indexOf('data-hero-actions');
    expect(row).toBeGreaterThan(-1);
    // No anchor is open at the point the action row starts: every `<a` before
    // it has a matching `</a` before it too.
    const before = html.slice(0, row);
    expect((before.match(/<a[\s>]/g) ?? []).length).toBe((before.match(/<\/a>/g) ?? []).length);
  });

  it('honours the surface, accent, layout, spacing and button alignment', () => {
    expect(renderHero({ ...full, infoPanelSurface: 'translucent' })).toContain('backdrop-blur-sm');
    expect(renderHero({ ...full, infoPanelSurface: 'outline' })).toContain('bg-transparent');
    expect(renderHero({ ...full, infoPanelAccent: 'top' })).toContain('border-t-[3px]');
    expect(renderHero({ ...full, infoPanelAccent: 'none' })).not.toContain('border-t-[3px]');
    expect(renderHero({ ...full, infoPanelLayout: 'stacked' })).toContain('grid-cols-1');
    expect(renderHero({ ...full, infoPanelLayout: 'two-column' })).toContain('sm:grid-cols-2');
    expect(renderHero({ ...full, infoPanelSpacing: 'compact' })).toContain('p-3');
    expect(renderHero({ ...full, ctaAlign: 'center' })).toContain('justify-center');
    expect(renderHero({ ...full, ctaAlign: 'right' })).toContain('justify-end');
  });

  it('wraps long values instead of truncating them', () => {
    const html = renderHero({
      ...full,
      infoItems: [{ label: 'L', value: 'An extremely long value that would be clipped by a truncating utility' }],
    });
    expect(html).toContain('break-words');
    expect(html).not.toContain('truncate');
    // The stage grows: min-height, never a fixed height.
    expect(html).toContain('min-h-[480px]');
  });
});

/* ── The renderer: visibility controls ──────────────────────────── */

describe('MON-02 — hiding the button and the author row', () => {
  it('keeps the lead article reachable by linking the headline instead', () => {
    const html = renderHero({ showReadMore: false });
    expect(html).not.toContain('Read Full Article');
    // The headline is now the link, and it is the only one.
    expect(html).toMatch(/<h1[^>]*>\s*<a/);
    expect(html.match(/href="\/articles\/lead-story\/?"/g) ?? []).toHaveLength(1);
  });

  it('never produces two links to the lead article', () => {
    const shown = renderHero({ showReadMore: true });
    expect(shown.match(/href="\/articles\/lead-story\/?"/g) ?? []).toHaveLength(1);
    expect(shown).not.toMatch(/<h1[^>]*>\s*<a/);
  });

  it('hides the author row on request, keeping the button', () => {
    const html = renderHero({ showAuthor: false });
    expect(html).not.toContain('Jane Doe');
    expect(html).toContain('Read Full Article');
  });

  it('omits the byline strip entirely when both halves are hidden', () => {
    const html = renderHero({ showAuthor: false, showReadMore: false });
    expect(html).not.toContain('Jane Doe');
    expect(html).not.toContain('Read Full Article');
    expect(html).not.toContain('border-t border-white/15');
    // The article is still reachable from the headline.
    expect(html).toMatch(/<h1[^>]*>\s*<a/);
  });
});

/* ── Hero preservation and non-hardcoding ───────────────────────── */

describe('MON-02 — what must not change', () => {
  it('leaves the secondary story row, its h2 level and its lazy thumbnails alone', () => {
    const secondary = [article({ id: 'b', slug: 'second-story', title: 'Second story' } as Partial<Article>)];
    const html = renderToStaticMarkup(React.createElement(EditorialHero, {
      leadArticle: article(), secondaryStories: secondary as never, infoPanelEnabled: true, infoItems: ITEMS,
    } as never));
    expect(html).toContain('Second story');
    expect(html).toContain('<h2');
    expect(html).toContain('loading="lazy"');
    expect(html).toMatch(/href="\/articles\/second-story\/?"/);
  });

  it('keeps the eager, high-priority hero image and its srcSet behaviour', () => {
    const html = renderHero({ infoPanelEnabled: true, infoItems: ITEMS });
    expect(html).toContain('loading="eager"');
    expect(html).toContain('fetchPriority="high"');
    expect(html).toContain('/assets/images/hero.jpg');
  });

  it('introduces exactly one h1, panel or no panel', () => {
    for (const props of [{}, { infoPanelEnabled: true, infoItems: ITEMS, heroActions: [{ label: 'A', href: '/a/' }] }]) {
      const html = renderHero(props);
      expect(html.match(/<h1/g) ?? []).toHaveLength(1);
    }
  });

  it('hardcodes no event, venue, broadcaster or date anywhere in the panel', () => {
    // Rendered with NO configuration: whatever text appears is the component's own.
    const empty = renderToStaticMarkup(React.createElement(HeroInfoPanel, {
      items: [], actions: [],
    } as never));
    expect(empty).toBe('');

    const text = renderHero().replace(/<[^>]*>/g, ' ').toLowerCase();
    for (const term of ['2026', 'nfr', 'thomas', 'mack', 'las vegas', 'watch live', 'tv schedule', 'pt /', 'dec ']) {
      expect(text, term).not.toContain(term);
    }
  });
});

/* ── MON-05: the panel's redesign and its accent colour ─────────── */

describe('MON-05 — accent colour, cells and the full-width plate', () => {
  const panel = (props: Record<string, unknown> = {}) =>
    renderToStaticMarkup(React.createElement(HeroInfoPanel, {
      items: ITEMS, actions: [], ...props,
    } as never));

  it('defaults to gold, so a hero stored before MON-05 is unchanged', () => {
    const html = panel();
    expect(html).toContain('#D4A757');
    expect(html).not.toContain('#B3122B');
  });

  it('paints the edge, the labels and the row label from ONE chosen colour', () => {
    const html = panel({ accent: 'top', accentColor: 'crimson', rowLabel: 'VENUE', rowValue: 'A named arena' });
    // The custom property is set once on the panel…
    expect(html).toContain('--nfr-hero-accent:#B3122B');
    // …the edge takes it…
    expect(html).toContain('border-t-[3px]');
    expect(html).toContain('border-top-color:#B3122B');
    // …and every label and the row icon read it from there.
    expect((html.match(/var\(--nfr-hero-accent/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it('accepts only the three declared colours', () => {
    for (const [name, hex] of [['gold', '#D4A757'], ['crimson', '#B3122B'], ['white', '#F5F2EC']] as const) {
      expect(panel({ accentColor: name })).toContain(hex);
    }
    // Anything else is not reachable through `slotEnum`, which resolves an
    // unknown stored value to undefined and leaves the default in place.
    expect(slotEnum(slot({ infoPanelAccentColor: 'rebeccapurple' }), 'infoPanelAccentColor', HERO_PANEL_ACCENT_COLORS))
      .toBeUndefined();
  });

  it('renders the facts as sans data, not as a second headline', () => {
    const html = panel();
    expect(html).toContain('Dec 3–12, 2026');
    // The values used to be `font-serif`; the headline above them still is.
    expect(html).not.toContain('font-serif');
  });

  it('gives the full-width row its own plate rather than a divider line', () => {
    const html = panel({ rowLabel: 'VENUE', rowValue: 'A named arena, somewhere' });
    expect(html).toContain('A named arena, somewhere');
    expect(html).toContain('bg-white/[0.07]');
    // Full width, with its own divider above it.
    expect(html).toContain('border-t border-white/12');
  });

  it('still renders nothing when nothing is configured', () => {
    expect(renderToStaticMarkup(React.createElement(HeroInfoPanel, { items: [], actions: [] } as never))).toBe('');
  });
});

describe('MON-05 — per-button colour on the hero actions', () => {
  it('carries a validated colour through to the rendered button', () => {
    const actions = readHeroActions([
      { label: 'TV Schedule', href: '/tv/', bg: '#B3122B', fg: '#FFFFFF' },
    ]);
    expect(actions).toHaveLength(1);
    expect(actions[0].bg).toBe('#B3122B');

    const html = renderToStaticMarkup(React.createElement(HeroInfoPanel, {
      items: [], actions,
    } as never));
    expect(html).toContain('--nfr-cta-bg:#B3122B');
    expect(html).toContain('--nfr-cta-fg:#FFFFFF');
  });

  it('drops an unusable colour but KEEPS the button', () => {
    const actions = readHeroActions([
      { label: 'TV Schedule', href: '/tv/', bg: 'red; background:url(x)' },
    ]);
    // The LINK survives — losing a working button to a bad presentation value
    // would be the worse failure — and the colour is discarded, so nothing an
    // operator did not legitimately choose reaches the style attribute.
    expect(actions).toHaveLength(1);
    expect(actions[0].label).toBe('TV Schedule');
    expect(actions[0].bg).toBeUndefined();
    const html = renderToStaticMarkup(React.createElement(HeroInfoPanel, {
      items: [], actions,
    } as never));
    expect(html).not.toContain('url(');
  });

  it('refuses a colour that is not six hex digits at the schema boundary', () => {
    expect(heroActionSchema.safeParse({ label: 'A', href: '/a/', bg: '#B31' }).success).toBe(false);
    expect(heroActionSchema.safeParse({ label: 'A', href: '/a/', bg: 'crimson' }).success).toBe(false);
    expect(heroActionSchema.safeParse({ label: 'A', href: '/a/', bg: '#B3122B' }).success).toBe(true);
  });

  it('keeps a half-typed colour in the DRAFT so typing is not interrupted', () => {
    const drafts = readHeroActionDrafts([{ label: 'A', href: '/a/', bg: '#B31' }]);
    expect(drafts[0].bg).toBe('#B31');
  });
});
