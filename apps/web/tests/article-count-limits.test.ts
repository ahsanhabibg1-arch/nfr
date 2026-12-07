import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * The "Publish করলাম কিন্তু বদলায়নি" defect, pinned from both ends.
 *
 * WHAT HAPPENED. An editor set Plan & Watch to 10 articles. The registry
 * declared `max: 8` for that property, so `saveDraft` rejected the WHOLE
 * layout server-side. The Builder showed the refusal in a toast that cleared
 * itself after six seconds, the draft kept its old count of 6, and Publish —
 * which puts the STORED draft live — then reported success while putting that
 * stale 6 back on the public site. Three publishes in four minutes went that
 * way and the live page never changed.
 *
 * Three separate faults made it possible, and this file covers all three:
 *
 *   1. the declared maxima disagreed with each other AND with the resolvers
 *      that read them (registry 8 and 12, readers 12, 20 and 6 — five numbers
 *      for one idea);
 *   2. the editor's number input let an out-of-range value reach the slot,
 *      because `max` on an `<input type="number">` is advisory;
 *   3. the only report of the refusal was transient.
 *
 * Fault 3 lives in `AdminPageLayoutEditor` state and is covered by
 * `tests/stage04-property-validation.test.ts` at the service boundary and by
 * the persistent-banner markup; faults 1 and 2 are proven here.
 */

const { MAX_SECTION_ARTICLES, numProp, limitList } = await import('../lib/cms/slotProps');
const { clampPropNumber, numberRangeNote, numberBounds, SimplePropField } =
  await import('../views/admin/PropField');
const { HOMEPAGE_SECTIONS, SECTION_LANDING_SECTIONS, DETAIL_TEMPLATE_SECTIONS } =
  await import('../lib/cms/sectionRegistry');
const { relatedCount } = await import('../lib/cms/detailTemplateData');
import type { PropDef, SectionSlot } from '../lib/cms/sectionRegistry';

const ALL_DEFS = [...HOMEPAGE_SECTIONS, ...SECTION_LANDING_SECTIONS, ...DETAIL_TEMPLATE_SECTIONS];

/** Every block that exposes an article count, wherever it lives. */
const COUNT_PROPS = ALL_DEFS
  .map((d) => ({ type: d.type, prop: d.editableProps.find((p) => p.key === 'articleCount') }))
  .filter((x): x is { type: string; prop: PropDef } => Boolean(x.prop));

/* ── Fault 1 — one number, declared once ───────────────────────────── */

describe('article count limits — the registry and the readers agree', () => {
  it('covers every block that has an article count (guards against a new one drifting)', () => {
    expect(COUNT_PROPS.map((c) => c.type).sort()).toEqual([
      'detail-related',
      'entertainment',
      'events-shopping',
      'landing-grid',
      'latest-coverage',
      'learning',
      'plan-and-watch',
    ]);
  });

  it('declares the SAME maximum for all of them', () => {
    for (const { type, prop } of COUNT_PROPS) {
      expect(prop.max, `${type} declares a maximum of its own`).toBe(MAX_SECTION_ARTICLES);
    }
  });

  it('the maximum is large enough to be no practical limit, but still a limit', () => {
    expect(MAX_SECTION_ARTICLES).toBeGreaterThanOrEqual(20);
    expect(Number.isInteger(MAX_SECTION_ARTICLES)).toBe(true);
    // A mistyped count must never reach a query.
    expect(numProp({ articleCount: 5000 }, 'articleCount', 4, 0, MAX_SECTION_ARTICLES))
      .toBe(MAX_SECTION_ARTICLES);
  });

  it('a count an editor can type is a count the resolver honours', () => {
    // The reported case, and the whole point: 10 asked for, 10 read back.
    expect(numProp({ articleCount: 10 }, 'articleCount', 4, 0, MAX_SECTION_ARTICLES)).toBe(10);
    expect(numProp({ articleCount: MAX_SECTION_ARTICLES }, 'articleCount', 4, 0, MAX_SECTION_ARTICLES))
      .toBe(MAX_SECTION_ARTICLES);
  });

  it('asking for more than exists yields what exists, not an error', () => {
    const three = ['a', 'b', 'c'];
    expect(limitList(three, { articleCount: MAX_SECTION_ARTICLES }, 'articleCount', MAX_SECTION_ARTICLES))
      .toEqual(three);
  });
});

/* ── Fault 2 — the editor cannot store an unsaveable value ─────────── */

describe('article count limits — the number input clamps before it stores', () => {
  const prop: PropDef = { key: 'articleCount', label: 'Article count', type: 'number', max: MAX_SECTION_ARTICLES };

  it('stores a value inside the range unchanged', () => {
    expect(clampPropNumber(prop, '10')).toBe(10);
    expect(clampPropNumber(prop, '0')).toBe(0);
    expect(clampPropNumber(prop, String(MAX_SECTION_ARTICLES))).toBe(MAX_SECTION_ARTICLES);
  });

  it('CLAMPS a value above the range instead of storing it — the save can no longer be refused', () => {
    expect(clampPropNumber(prop, String(MAX_SECTION_ARTICLES + 1))).toBe(MAX_SECTION_ARTICLES);
    expect(clampPropNumber(prop, '5000')).toBe(MAX_SECTION_ARTICLES);
  });

  it('clamps a negative value to the minimum', () => {
    expect(clampPropNumber(prop, '-7')).toBe(numberBounds(prop).min);
  });

  it('treats an EMPTY field as mid-edit, not as zero', () => {
    // It used to store `Number('') === 0`, silently turning "I am retyping
    // this" into "show no articles".
    expect(clampPropNumber(prop, '')).toBeNull();
    expect(clampPropNumber(prop, '   ')).toBeNull();
    expect(clampPropNumber(prop, 'lots')).toBeNull();
  });

  it('says what will be stored while the typed value is out of range', () => {
    const note = numberRangeNote(prop, '5000');
    expect(note).toContain(String(MAX_SECTION_ARTICLES));
    expect(numberRangeNote(prop, '10'), 'an in-range value needs no warning').toBeNull();
    expect(numberRangeNote(prop, ''), 'an empty field is not an error').toBeNull();
  });

  it('respects a tighter declared maximum', () => {
    const tight: PropDef = { key: 'articleCount', label: 'Article count', type: 'number', max: 3 };
    expect(clampPropNumber(tight, '99')).toBe(3);
  });

  it('marks the control invalid and shows the range in the DOM', () => {
    const tight: PropDef = { key: 'articleCount', label: 'Article count', type: 'number', max: 3 };
    const slot = { id: 's1', sectionType: 'plan-and-watch', visible: true, order: 0, props: { articleCount: 99 } } as SectionSlot;
    const html = renderToStaticMarkup(
      React.createElement(SimplePropField, { blockId: 's1', slot, prop: tight, onChange: () => {} }),
    );
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('Allowed range is 0');
    expect(html).toContain('aria-describedby');
  });

  it('the detail-related rail honours the same raised bound', () => {
    // It clamped to 6 while its registry entry declared 6 — the same
    // two-copies-of-one-number shape as the homepage feeds.
    expect(relatedCount(10)).toBe(10);
    expect(relatedCount(MAX_SECTION_ARTICLES)).toBe(MAX_SECTION_ARTICLES);
    expect(relatedCount(MAX_SECTION_ARTICLES + 1)).toBe(MAX_SECTION_ARTICLES);
    // Unchanged behaviour: absent/zero means the default, never an empty rail.
    expect(relatedCount(0)).toBe(3);
    expect(relatedCount(undefined)).toBe(3);
    expect(relatedCount('nonsense')).toBe(3);
  });

  it('a value inside the range is NOT flagged', () => {
    const slot = { id: 's1', sectionType: 'plan-and-watch', visible: true, order: 0, props: { articleCount: 10 } } as SectionSlot;
    const html = renderToStaticMarkup(
      React.createElement(SimplePropField, { blockId: 's1', slot, prop, onChange: () => {} }),
    );
    expect(html).not.toContain('aria-invalid');
    expect(html).not.toContain('Allowed range');
  });
});
