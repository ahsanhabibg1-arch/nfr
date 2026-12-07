import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { HOMEPAGE_SECTIONS } from '../lib/cms/sectionRegistry';
import type { SectionDef } from '../lib/cms/sectionRegistry';

/**
 * "Where do I set the link?"
 *
 * Several blocks draw their content from outside the Page Builder — Quick
 * Access from the navigation table, More Rodeo from the hub and event
 * directories, Competition from the discipline records. Their properties
 * panels therefore show copy fields and nothing else.
 *
 * Both of the things that were supposed to explain that were PROSE: the
 * block's `description`, and a `helpText` on the Kicker field. An
 * administrator opened the Quick Access panel, saw Kicker, Title and
 * Description, and concluded the CMS could not set the links at all. The
 * sentence naming the screen was there and was not a way to reach it.
 *
 * `SectionDef.managedAt` turns it into a control. The assertions below cover
 * the declaration, the delivery and the rendering, because this feature has
 * four hand-maintained copies of one shape between the registry and the panel
 * and any one of them can drop it silently.
 */

const src = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const def = (type: string) => HOMEPAGE_SECTIONS.find((d) => d.type === type) as SectionDef;

/** Blocks whose content is NOT edited in the properties panel. */
const MANAGED_ELSEWHERE = ['quick-access', 'competition', 'more-rodeo'] as const;

describe('blocks whose content lives elsewhere say where, as a control', () => {
  it.each(MANAGED_ELSEWHERE)('%s declares a destination', (type) => {
    const d = def(type);
    expect(d, `${type} is missing from HOMEPAGE_SECTIONS`).toBeTruthy();
    expect(d.managedAt, `${type} offers no way to reach its content`).toBeTruthy();
    expect(d.managedAt!.label, 'the control needs a label').toBeTruthy();
    expect(
      Boolean(d.managedAt!.tab) || Boolean(d.managedAt!.href),
      'a destination must be either a tab on this screen or an admin href',
    ).toBe(true);
  });

  it('quick-access points at the navigation tab, in place', () => {
    const m = def('quick-access').managedAt!;
    // A tab and NOT an href: navigating away would discard unsaved layout work.
    expect(m.tab).toBe('nav');
    expect(m.href).toBeUndefined();
    // And at the right menu within it, so the jump does not land on a wall of
    // four tables with no indication which one was meant.
    expect(m.focus).toBe('quick-access');
  });

  it('the cross-page destinations are real admin routes', () => {
    for (const type of ['competition', 'more-rodeo'] as const) {
      const m = def(type).managedAt!;
      expect(m.href, `${type} should leave the Site Experience screen`).toMatch(/^\/admin\/[a-z-]+\/$/);
    }
  });

  it('a block edited in its own panel declares nothing — this is not decoration', () => {
    // If every block carried a destination the control would stop meaning
    // "your content is not here".
    expect(def('rich-text-block')?.managedAt).toBeUndefined();
    expect(def('editorial-hero')?.managedAt).toBeUndefined();
  });
});

/* ── Delivery: the field has to survive the server payload ─────────── */

describe('the destination reaches the editor [structural]', () => {
  it('the website page passes managedAt through to the client [structural]', () => {
    /*
      `toReg` is a hand-written field-by-field copy, so declaring a field on
      SectionDef does NOT deliver it. Its own comments record `retired` and
      `familyLimits` being forgotten here before, each time looking exactly
      like a feature that was never built.
    */
    const page = src('app/admin/(dashboard)/website/page.tsx');
    expect(page).toMatch(/managedAt: s\.managedAt/);
  });

  it('both editor-side copies of SectionDef declare the field [structural]', () => {
    expect(src('views/admin/AdminPageLayoutEditor.tsx')).toMatch(/managedAt\?:/);
    expect(src('views/admin/AdminWebsitePage.tsx')).toMatch(/managedAt\?:/);
  });
});

/* ── Rendering and behaviour ───────────────────────────────────────── */

describe('the control behaves like a way out, not a sentence [structural]', () => {
  it('the panel shows a button for a block with a destination [structural]', () => {
    const editor = src('views/admin/AdminPageLayoutEditor.tsx');
    expect(editor).toContain('data-testid="managed-at"');
    expect(editor).toMatch(/selectedDef\.managedAt && \(/);
    expect(editor).toMatch(/onClick=\{\(\) => openManagedAt\(selectedDef\.managedAt!\)\}/);
  });

  it('a tab destination switches in place and never navigates [structural]', () => {
    const editor = src('views/admin/AdminPageLayoutEditor.tsx');
    const fn = editor.slice(editor.indexOf('const openManagedAt'));
    const body = fn.slice(0, fn.indexOf('\n  };'));
    // The tab branch returns before any router call.
    expect(body.indexOf('onOpenTab?.(target.tab, target.focus)'))
      .toBeLessThan(body.indexOf('router.push'));
  });

  it('leaving the page with unsaved work asks first [structural]', () => {
    const editor = src('views/admin/AdminPageLayoutEditor.tsx');
    const fn = editor.slice(editor.indexOf('const openManagedAt'));
    const body = fn.slice(0, fn.indexOf('\n  };'));
    expect(body).toMatch(/if \(dirty && !window\.confirm\(/);
    expect(body.indexOf('window.confirm')).toBeLessThan(body.indexOf('router.push'));
  });

  it('the destination tab is validated before it is used [structural]', () => {
    // `managedAt.tab` is a plain string in the registry; an unknown value must
    // leave the screen where it is rather than blank it.
    const shell = src('views/admin/AdminWebsitePage.tsx');
    expect(shell).toMatch(/if \(!TABS\.some\(\(t\) => t\.id === next\)\) return;/);
  });

  it('the navigation screen scrolls to and marks the menu it was sent to [structural]', () => {
    const nav = src('views/admin/AdminWebsiteNavPage.tsx');
    expect(nav).toContain('focusLocation');
    expect(nav).toMatch(/scrollIntoView/);
    expect(nav).toMatch(/focusLocation === loc/);
  });
});
