import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ctaSchema, ctaGroupSchema, isSafeCtaHref, isExternalHref,
  legacyCtaToGroup, MAX_CTAS_PER_GROUP, CTA_ICONS,
} from '../lib/content/ctaSchema';
import { articleBlockSchema, globalBlockBodySchema } from '../lib/content/articleBlockSchema';
import { INSERTABLE_BLOCKS, insertableBlock, matchSlashCommand } from '../lib/content/articleBlockTemplates';
import {
  validatePlacementRules, ruleMatches, placementAcceptsTargets,
  publishedView, auditLegacyCtaUrl, ALLOWED_PLACEMENTS,
} from '../lib/cms/globalBlockContent';
import { collectGlobalBlockRefIds } from '../lib/cms/globalBlockRefs';
import { CtaGroup, CtaButton } from '../components/ui/CtaButton';
import type { Cta } from '../lib/content/ctaSchema';

/**
 * GB-02 — the CTA schema, the shared button, the reusable-block content rules
 * and the editor integration.
 *
 * Pure-unit throughout: no database, no mocks beyond React's own server
 * renderer. The database-backed behaviour (draft/publish isolation, targeting,
 * usage, safe deletion) is in `gb02-global-blocks.test.ts`.
 */

const render = (el: React.ReactElement) => renderToStaticMarkup(el);
const cta = (over: Partial<Cta> = {}): Cta => ({ label: 'Watch Now', href: 'https://example.com/live', ...over });

/* ── URL safety (GB-02.03 / owner decision D04) ─────────────────── */

describe('CTA URL safety', () => {
  it('accepts https, internal paths and fragments', () => {
    for (const href of ['https://example.com/live', 'https://example.com', '/plan-watch/', '/', '#watch']) {
      expect(isSafeCtaHref(href), href).toBe(true);
    }
  });

  it('REJECTS executable and malformed protocols', () => {
    for (const href of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'not a url',
      '',
      '   ',
    ]) {
      expect(isSafeCtaHref(href), href).toBe(false);
    }
  });

  it('REJECTS insecure http:// for new values (D04)', () => {
    expect(isSafeCtaHref('http://example.com/live')).toBe(false);
    expect(isSafeCtaHref('https://example.com/live')).toBe(true);
  });

  it('REJECTS a protocol-relative URL, which reads internal but behaves external', () => {
    // `//evil.example/x` starts with `/`, so a naive internal check admits it
    // while the browser resolves it off-site. This is the case that check misses.
    expect(isSafeCtaHref('//evil.example/x')).toBe(false);
  });

  it('classifies internal and external destinations correctly', () => {
    expect(isExternalHref('https://example.com')).toBe(true);
    expect(isExternalHref('mailto:a@b.com')).toBe(true);
    expect(isExternalHref('/plan-watch/')).toBe(false);
    expect(isExternalHref('#watch')).toBe(false);
  });

  it('refuses an unsafe href at the SCHEMA boundary, not only in the helper', () => {
    expect(ctaSchema.safeParse(cta({ href: 'javascript:alert(1)' })).success).toBe(false);
    expect(ctaSchema.safeParse(cta({ href: 'http://example.com' })).success).toBe(false);
    expect(ctaSchema.safeParse(cta()).success).toBe(true);
  });
});

/* ── CTA schema ─────────────────────────────────────────────────── */

describe('CTA schema', () => {
  it('requires a label and a destination', () => {
    expect(ctaSchema.safeParse({ href: 'https://example.com' }).success).toBe(false);
    expect(ctaSchema.safeParse({ label: '', href: 'https://example.com' }).success).toBe(false);
    expect(ctaSchema.safeParse({ label: 'Go' }).success).toBe(false);
  });

  it('rejects an unknown property rather than storing it', () => {
    // `.strict()`, unlike the article blocks around it — a CTA has no legacy
    // shape to preserve, so an unknown key is a mistake, not history.
    expect(ctaSchema.safeParse({ ...cta(), onClick: 'doSomething()' }).success).toBe(false);
  });

  it('rejects values outside the closed vocabularies', () => {
    expect(ctaSchema.safeParse(cta({ style: 'danger' as never })).success).toBe(false);
    expect(ctaSchema.safeParse(cta({ size: 'xl' as never })).success).toBe(false);
    expect(ctaSchema.safeParse(cta({ icon: '<svg>' as never })).success).toBe(false);
    expect(ctaSchema.safeParse(cta({ rel: 'dofollow' as never })).success).toBe(false);
    for (const icon of CTA_ICONS) expect(ctaSchema.safeParse(cta({ icon })).success, icon).toBe(true);
  });

  it(`caps a group at ${MAX_CTAS_PER_GROUP} buttons and requires at least one`, () => {
    const make = (n: number) => ({ type: 'ctaGroup', buttons: Array.from({ length: n }, () => cta()) });
    expect(ctaGroupSchema.safeParse(make(0)).success).toBe(false);
    expect(ctaGroupSchema.safeParse(make(MAX_CTAS_PER_GROUP)).success).toBe(true);
    expect(ctaGroupSchema.safeParse(make(MAX_CTAS_PER_GROUP + 1)).success).toBe(false);
  });
});

/* ── Shared component (GB-02.03) ────────────────────────────────── */

describe('CtaButton rendering', () => {
  it('renders an external destination as a plain anchor with a real href', () => {
    const html = render(React.createElement(CtaButton, { cta: cta() }));
    expect(html).toContain('href="https://example.com/live"');
    expect(html).toContain('Watch Now');
    expect(html).not.toContain('role="button"');
  });

  it('renders an internal destination through next/link', () => {
    const html = render(React.createElement(CtaButton, { cta: cta({ href: '/plan-watch/' }) }));
    // next/link normalises the trailing slash in this harness, so the href is
    // asserted without it rather than against the stored form.
    expect(html).toContain('href="/plan-watch"');
    expect(html).toContain('<a ');
  });

  it('adds opener protection ONLY when the link opens a new tab', () => {
    const newTab = render(React.createElement(CtaButton, { cta: cta({ newTab: true }) }));
    expect(newTab).toContain('target="_blank"');
    expect(newTab).toContain('rel="noopener noreferrer"');

    // D01: same-tab is honoured, and nothing is forced.
    const sameTab = render(React.createElement(CtaButton, { cta: cta() }));
    expect(sameTab).not.toContain('target="_blank"');
    expect(sameTab).not.toContain('rel=');
  });

  it('does NOT apply sponsored or nofollow to an ordinary editorial link (D01)', () => {
    const html = render(React.createElement(CtaButton, { cta: cta({ rel: 'normal', newTab: true }) }));
    expect(html).not.toContain('sponsored');
    expect(html).not.toContain('nofollow');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('applies paid-link attributes when the administrator chose one', () => {
    const sponsored = render(React.createElement(CtaButton, { cta: cta({ rel: 'sponsored', newTab: true }) }));
    expect(sponsored).toContain('sponsored');
    expect(sponsored).toContain('noopener');

    const both = render(React.createElement(CtaButton, { cta: cta({ rel: 'sponsored-nofollow' }) }));
    expect(both).toContain('sponsored');
    expect(both).toContain('nofollow');
  });

  it('keeps a visible focus ring, so the button stays keyboard-usable', () => {
    const html = render(React.createElement(CtaButton, { cta: cta() }));
    expect(html).toContain('focus-visible:ring-2');
  });

  it('uses the accessible label when one is supplied', () => {
    const html = render(React.createElement(CtaButton, { cta: cta({ ariaLabel: 'Watch the 2026 final round live' }) }));
    expect(html).toContain('aria-label="Watch the 2026 final round live"');
  });

  it('renders NOTHING for an unsafe href, even if one reached storage', () => {
    // Re-validated at render time: storage is not the only way data arrives.
    expect(render(React.createElement(CtaButton, { cta: { label: 'X', href: 'javascript:alert(1)' } as Cta }))).toBe('');
  });

  it('renders an icon from the closed catalogue as inline SVG, never as markup', () => {
    const html = render(React.createElement(CtaButton, { cta: cta({ icon: 'play' }) }));
    expect(html).toContain('<svg');
    expect(html).toContain('aria-hidden="true"');
  });

  it('wraps a group and respects alignment and full width', () => {
    const buttons = [cta(), cta({ label: 'Guide', href: '/guide/' })];
    const row = render(React.createElement(CtaGroup, { buttons, align: 'center' }));
    expect(row).toContain('flex-wrap');
    expect(row).toContain('justify-center');
    expect(row).toContain('Watch Now');
    expect(row).toContain('Guide');

    const full = render(React.createElement(CtaGroup, { buttons, fullWidth: true }));
    expect(full).toContain('flex-col');
    expect(full).toContain('w-full');
  });

  it('drops unsafe buttons from a group but keeps the safe ones', () => {
    const html = render(React.createElement(CtaGroup, {
      buttons: [cta(), { label: 'Bad', href: 'javascript:alert(1)' } as Cta],
    }));
    expect(html).toContain('Watch Now');
    expect(html).not.toContain('Bad');
  });

  it('renders no group at all when nothing in it is usable', () => {
    expect(render(React.createElement(CtaGroup, { buttons: [{ label: 'Bad', href: 'data:x' } as Cta] }))).toBe('');
  });

  it('contains no nested interactive elements', () => {
    const html = render(React.createElement(CtaGroup, { buttons: [cta(), cta({ href: '/x/' })] }));
    let depth = 0; let max = 0;
    for (const tok of html.split(/(<a\b|<\/a>|<button\b|<\/button>)/)) {
      if (tok === '<a' || tok === '<button') { depth += 1; max = Math.max(max, depth); }
      else if (tok === '</a>' || tok === '</button>') depth -= 1;
    }
    expect(max).toBeLessThanOrEqual(1);
  });
});

/* ── Article schema integration (GB-02.04 / GB-02.05) ───────────── */

describe('article block schema accepts the new members', () => {
  it('accepts a ctaGroup', () => {
    expect(articleBlockSchema.safeParse({ type: 'ctaGroup', buttons: [cta()] }).success).toBe(true);
  });

  it('accepts a globalBlockRef with a uuid and refuses a non-uuid', () => {
    const id = '11111111-2222-4333-8444-555555555555';
    expect(articleBlockSchema.safeParse({ type: 'globalBlockRef', blockId: id }).success).toBe(true);
    // The insert template's placeholder is deliberately invalid, so an insert
    // abandoned before the picker ran is refused rather than stored.
    expect(articleBlockSchema.safeParse({ type: 'globalBlockRef', blockId: '' }).success).toBe(false);
    expect(articleBlockSchema.safeParse({ type: 'globalBlockRef', blockId: 'not-a-uuid' }).success).toBe(false);
  });

  it('still accepts every pre-GB-02 block type unchanged', () => {
    for (const block of [
      { type: 'heading', level: 2, text: 'H' },
      { type: 'paragraph', text: 'P' },
      { type: 'divider' },
      { type: 'list', items: ['a'] },
      { type: 'callout', text: 'C' },
    ]) {
      expect(articleBlockSchema.safeParse(block).success, block.type).toBe(true);
    }
  });

  it('refuses h1 in a body, so no reusable block can add a second one', () => {
    expect(articleBlockSchema.safeParse({ type: 'heading', level: 1, text: 'X' }).success).toBe(false);
  });
});

/* ── Recursion is structurally impossible (GB-02.05) ────────────── */

describe('depth-one guarantee', () => {
  it('a GLOBAL BLOCK body accepts a ctaGroup but REFUSES a globalBlockRef', () => {
    expect(globalBlockBodySchema.safeParse({ type: 'ctaGroup', buttons: [cta()] }).success).toBe(true);
    expect(globalBlockBodySchema.safeParse({
      type: 'globalBlockRef',
      blockId: '11111111-2222-4333-8444-555555555555',
    }).success).toBe(false);
  });

  it('an ARTICLE body accepts both — the asymmetry IS the guard', () => {
    const ref = { type: 'globalBlockRef', blockId: '11111111-2222-4333-8444-555555555555' };
    expect(articleBlockSchema.safeParse(ref).success).toBe(true);
    expect(globalBlockBodySchema.safeParse(ref).success).toBe(false);
  });
});

/* ── Batched reference collection (GB-02.11) ────────────────────── */

describe('collectGlobalBlockRefIds', () => {
  const A = '11111111-2222-4333-8444-555555555555';
  const B = '66666666-7777-4888-8999-000000000000';

  it('collects every referenced id exactly once', () => {
    const ids = collectGlobalBlockRefIds([
      { type: 'paragraph', text: 'x' },
      { type: 'globalBlockRef', blockId: A },
      { type: 'paragraph', text: 'y' },
      { type: 'globalBlockRef', blockId: B },
      // The same block twice in one article is one lookup, not two.
      { type: 'globalBlockRef', blockId: A },
    ] as never);
    expect(ids.sort()).toEqual([A, B].sort());
  });

  it('returns an empty list for a body with no references', () => {
    expect(collectGlobalBlockRefIds([{ type: 'paragraph', text: 'x' }] as never)).toEqual([]);
    expect(collectGlobalBlockRefIds(null)).toEqual([]);
    expect(collectGlobalBlockRefIds(undefined)).toEqual([]);
  });

  it('ignores a reference with no id', () => {
    expect(collectGlobalBlockRefIds([{ type: 'globalBlockRef', blockId: '' }] as never)).toEqual([]);
  });
});

/* ── Editor integration (GB-02.02 / GB-02.04) ───────────────────── */

describe('editor insert integration', () => {
  it('offers both new blocks in the insert menu', () => {
    const keys = INSERTABLE_BLOCKS.map((d) => d.key);
    expect(keys).toContain('ctaGroup');
    expect(keys).toContain('globalBlockRef');
  });

  it('reaches them by slash command', () => {
    expect(matchSlashCommand('cta').map((d) => d.key)).toContain('ctaGroup');
    expect(matchSlashCommand('button').map((d) => d.key)).toContain('ctaGroup');
    expect(matchSlashCommand('globalblock').map((d) => d.key)).toContain('globalBlockRef');
  });

  it('builds a ctaGroup that is immediately VALID, so an insert cannot corrupt a body', () => {
    const built = insertableBlock('ctaGroup')!.build();
    expect(articleBlockSchema.safeParse(built).success).toBe(true);
  });

  it('routes the reference insert through a picker rather than inserting blind', () => {
    expect(insertableBlock('globalBlockRef')!.requiresSetup).toBe('globalBlock');
  });

  it('carries no campaign text in any template — labels are the editor\'s to write', () => {
    const built = JSON.stringify(insertableBlock('ctaGroup')!.build()).toLowerCase();
    for (const banned of ['watch now', 'buy tickets', 'nfr', '2026', 'stream']) {
      expect(built, banned).not.toContain(banned);
    }
  });
});

/* ── Placement rules and targeting (GB-02.06 / D02) ─────────────── */

describe('placement rules', () => {
  it('keeps every pre-GB-02 placement key', () => {
    for (const p of ['homepage-top', 'homepage-bottom', 'article-end', 'rodeo-hub-top', 'event-detail', 'edition-detail', 'footer-top']) {
      expect(ALLOWED_PLACEMENTS as readonly string[], p).toContain(p);
    }
  });

  it('defaults a rule to all-pages mode', () => {
    const [rule] = validatePlacementRules([{ placement: 'category-top' }]);
    expect(rule.mode).toBe('all');
    expect(rule.targets).toEqual([]);
  });

  it('refuses an unknown placement', () => {
    expect(() => validatePlacementRules([{ placement: 'nowhere-at-all' }])).toThrow();
  });

  it('refuses the same placement twice', () => {
    expect(() => validatePlacementRules([
      { placement: 'category-top' }, { placement: 'category-top' },
    ])).toThrow(/more than once/i);
  });

  it('refuses a target type the placement cannot accept', () => {
    expect(() => validatePlacementRules([{
      placement: 'category-top',
      mode: 'specific',
      targets: [{ entityType: 'article', entityId: 'x' }],
    }])).toThrow(/cannot target/i);
  });

  it('accepts a compatible target', () => {
    const [rule] = validatePlacementRules([{
      placement: 'subcategory-top',
      mode: 'specific',
      targets: [{ entityType: 'subcategory', entityId: 'sub-1', label: 'TV & Streaming' }],
    }]);
    expect(rule.targets).toHaveLength(1);
    expect(rule.targets[0].label).toBe('TV & Streaming');
  });

  it('normalises a single-page placement to all-mode with no targets', () => {
    // The homepage and the footer are one page each, so targeting is meaningless
    // and is stripped rather than stored as something the renderer would ignore.
    expect(placementAcceptsTargets('homepage-top')).toBe(false);
    const [rule] = validatePlacementRules([{
      placement: 'homepage-top',
      mode: 'specific',
      targets: [{ entityType: 'category', entityId: 'x' }],
    }]);
    expect(rule.mode).toBe('all');
    expect(rule.targets).toEqual([]);
  });

  it('matches all-mode on every page and specific-mode only on named ones', () => {
    const all = { placement: 'category-top' as const, mode: 'all' as const, targets: [] };
    expect(ruleMatches(all, 'anything')).toBe(true);
    expect(ruleMatches(all, null)).toBe(true);

    const specific = {
      placement: 'category-top' as const,
      mode: 'specific' as const,
      targets: [{ entityType: 'category' as const, entityId: 'cat-plan-watch' }],
    };
    expect(ruleMatches(specific, 'cat-plan-watch')).toBe(true);
    expect(ruleMatches(specific, 'cat-entertainment')).toBe(false);
    expect(ruleMatches(specific, null)).toBe(false);
  });

  it('matches NOTHING when specific mode has no targets', () => {
    // An unfinished assignment must not silently become site-wide.
    const empty = { placement: 'category-top' as const, mode: 'specific' as const, targets: [] };
    expect(ruleMatches(empty, 'cat-plan-watch')).toBe(false);
  });
});

/* ── Legacy compatibility (GB-02.01 / Scenario I) ───────────────── */

describe('legacy compatibility', () => {
  const legacyRow = {
    content: 'Watch every round of the finals.',
    ctaLabel: 'Learn more',
    ctaUrl: 'https://example.com/watch',
    placements: ['homepage-top', 'footer-top'],
    publishedBody: null,
    publishedPlacements: null,
    publishedAt: null,
  };

  it('treats a row with no publishedBody as PUBLISHED legacy content, not an empty draft', () => {
    const view = publishedView(legacyRow);
    expect(view.isLegacy).toBe(true);
    expect(view.hasPublished).toBe(true);
    // The string became a paragraph and the CTA pair became a one-button group,
    // so one renderer draws both the old and the new shape.
    expect(view.body[0]).toEqual({ type: 'paragraph', text: 'Watch every round of the finals.' });
    expect(view.body[1]).toMatchObject({ type: 'ctaGroup' });
  });

  it('promotes legacy placement keys to all-mode rules, preserving their meaning', () => {
    const view = publishedView(legacyRow);
    expect(view.rules.map((r) => r.placement).sort()).toEqual(['footer-top', 'homepage-top']);
    for (const r of view.rules) expect(r.mode).toBe('all');
  });

  it('drops a legacy placement key that is no longer in the allowlist', () => {
    const view = publishedView({ ...legacyRow, placements: ['homepage-top', 'retired-slot'] });
    expect(view.rules.map((r) => r.placement)).toEqual(['homepage-top']);
  });

  it('reports an empty legacy block as having nothing published', () => {
    const view = publishedView({ ...legacyRow, content: '', ctaLabel: null, ctaUrl: null });
    expect(view.hasPublished).toBe(false);
    expect(view.body).toEqual([]);
  });

  it('reads a MANAGED row from the new columns and requires a publication', () => {
    const managed = {
      ...legacyRow,
      publishedBody: [{ type: 'paragraph', text: 'New' }],
      publishedPlacements: [{ placement: 'category-top', mode: 'all', targets: [] }],
      publishedAt: null,
    };
    expect(publishedView(managed).isLegacy).toBe(false);
    expect(publishedView(managed).hasPublished).toBe(false);
    expect(publishedView({ ...managed, publishedAt: new Date() }).hasPublished).toBe(true);
  });

  it('converts a legacy CTA with no label to a sensible default', () => {
    expect(legacyCtaToGroup(null, 'https://example.com')?.buttons[0].label).toBe('Learn more');
    expect(legacyCtaToGroup('', 'https://example.com', 'Read more')?.buttons[0].label).toBe('Read more');
  });

  it('returns no group when a legacy row has no destination', () => {
    expect(legacyCtaToGroup('Click', null)).toBeNull();
    expect(legacyCtaToGroup('Click', '   ')).toBeNull();
  });

  it('REPORTS an insecure legacy URL rather than rewriting or dropping it', () => {
    // Rewriting could point a live button at a host with no TLS; dropping it
    // would delete an editor's link. Telling them is the honest third option.
    expect(auditLegacyCtaUrl('http://example.com/live')).toMatch(/insecure http/i);
    expect(auditLegacyCtaUrl('//example.com/live')).toMatch(/protocol-relative/i);
    expect(auditLegacyCtaUrl('https://example.com/live')).toBeNull();
    expect(auditLegacyCtaUrl(null)).toBeNull();

    // And it still RENDERS, unchanged, exactly as it does today.
    const view = publishedView({ ...legacyRow, ctaUrl: 'http://example.com/live' });
    expect(view.body[1]).toMatchObject({ type: 'ctaGroup' });
  });
});
