import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { HOMEPAGE_SECTIONS } from '../lib/cms/sectionRegistry';

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

// ── Quick Access block helpText ─────────────────────────────────────

describe('Task 4 — Quick Access helpText polish', () => {
  const quickAccess = HOMEPAGE_SECTIONS.find((s) => s.type === 'quick-access')!;

  it('quick-access block exists in HOMEPAGE_SECTIONS', () => {
    expect(quickAccess).toBeDefined();
  });

  it('quick-access description mentions Header & Nav', () => {
    expect(quickAccess.description).toContain('Header & Nav');
  });

  it('kicker prop has helpText explaining item management location', () => {
    const kicker = quickAccess.editableProps.find((p) => p.key === 'kicker');
    expect(kicker).toBeDefined();
    expect(kicker!.helpText).toBeTruthy();
    expect(kicker!.helpText).toContain('Header & Nav');
  });

  it('helpText mentions "Homepage — Quick Access" location', () => {
    const kicker = quickAccess.editableProps.find((p) => p.key === 'kicker');
    expect(kicker!.helpText).toContain('Homepage — Quick Access');
  });

  it('title and description props remain without helpText (no unnecessary noise)', () => {
    const title = quickAccess.editableProps.find((p) => p.key === 'title');
    const desc = quickAccess.editableProps.find((p) => p.key === 'description');
    expect(title?.helpText).toBeFalsy();
    expect(desc?.helpText).toBeFalsy();
  });

  /**
   * FIX-02 — these two assertions used to pin the block to EXACTLY three
   * properties and EXACTLY three defaults.
   *
   * That was a faithful record of Task 4's scope: Task 4 only polished help
   * text, so "nothing else moved" was the thing worth proving. It is not a
   * statement that the block may never gain a control, and read as one it
   * forbids the layout and appearance properties FIX-02 adds to every homepage
   * band — the block would have been the one section an editor could not size
   * or space, for no reason but the shape of an old test.
   *
   * What Task 4 actually cared about is preserved exactly, and now stated
   * directly: the three copy properties are still there, still in order, still
   * the same types, and their defaults are untouched. Additions are allowed;
   * changes to those three are not.
   */
  it('quick-access keeps its three copy props, unchanged and first', () => {
    expect(quickAccess.editableProps.slice(0, 3).map((p) => [p.key, p.type]))
      .toEqual([['kicker', 'text'], ['title', 'text'], ['description', 'textarea']]);
  });

  it('quick-access copy defaults are unchanged', () => {
    expect(quickAccess.defaultProps).toMatchObject({
      kicker: 'Quick Links',
      title: 'NFR Quick Access',
      description: '',
    });
  });

  it('quick-access gains no background control — its colours are dark-only', () => {
    expect(quickAccess.editableProps.some((p) => p.key === 'background')).toBe(false);
  });

  it('quick-access maxInstances is still 1', () => {
    expect(quickAccess.maxInstances).toBe(1);
  });
});

// ── Builder helpText rendering infrastructure ───────────────────────

describe('Task 4 — Builder helpText rendering', () => {
  const editorSrc = read('views/admin/AdminPageLayoutEditor.tsx');

  it('editor renders helpText for text props', () => {
    expect(editorSrc).toContain('helpText');
  });

  it('editor renders helpText in small/muted styling', () => {
    expect(editorSrc).toContain('prop.helpText');
  });
});

// ── Navigation admin page preserved ─────────────────────────────────

describe('Task 4 — AdminWebsiteNavPage preserved', () => {
  const navSrc = read('views/admin/AdminWebsiteNavPage.tsx');

  it('nav page still has quick-access location', () => {
    expect(navSrc).toContain("'quick-access'");
    expect(navSrc).toContain('Homepage — Quick Access');
  });

  it('nav page still has all locations', () => {
    expect(navSrc).toContain("'header'");
    expect(navSrc).toContain("'footer-sections'");
    expect(navSrc).toContain("'footer-academy'");
    expect(navSrc).toContain("'quick-access'");
  });
});

// ── Regressions ─────────────────────────────────────────────────────

describe('Task 4 — Regressions', () => {
  it('other homepage blocks are unaffected', () => {
    const hero = HOMEPAGE_SECTIONS.find((s) => s.type === 'editorial-hero');
    expect(hero).toBeDefined();
    expect(hero!.editableProps.length).toBeGreaterThan(0);
  });

  it('quick-access block category unchanged', () => {
    const qa = HOMEPAGE_SECTIONS.find((s) => s.type === 'quick-access');
    expect(qa!.category).toBe('info');
  });

  it('quick-access block icon unchanged', () => {
    const qa = HOMEPAGE_SECTIONS.find((s) => s.type === 'quick-access');
    expect(qa!.icon).toBe('Zap');
  });

  it('no new block types were introduced', () => {
    expect(HOMEPAGE_SECTIONS.length).toBe(15);
  });
});
