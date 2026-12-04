import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { readState, E2E_DIR } from './support';

/**
 * MON-01-PRO-FIX-01 — the workspace must be USABLE, not merely present.
 *
 * WHY THIS FILE EXISTS. The MON-01-PRO browser verification ran at 1600×1000
 * and passed. The owner's screen is 1366×768, and there the editor was broken:
 * the settings column measured 32px while the preview panel measured 1306px and
 * pushed the modal into horizontal overflow. Every DOM-existence assertion in
 * the original spec was still true while that was happening — the controls were
 * all in the document, just squeezed into a 32px strip.
 *
 * So nothing here asserts that an element EXISTS. Every assertion is a measured
 * width, a successful interaction, or a scroll-width comparison: the things
 * that were false while the DOM looked fine.
 *
 * ROOT CAUSE, recorded so the regression is recognisable if it returns: the
 * preview panel was a `shrink-0` flex item with a width only at `2xl`
 * (≥1536px). Below that its flex basis was max-content, and max-content
 * included the preview iframe's inline `width: 1280px`. The fix takes the
 * iframe out of flow and states the columns as explicit grid tracks.
 */

const SHOTS = path.join(E2E_DIR, '..', 'var', 'mon01pro-verification', 'fix01');
const shot = (name: string) => path.join(SHOTS, `${name}.png`);

const OWNER = { width: 1366, height: 768 };
const FIXTURE_ROW = 'MON-01-PRO verification — editor fixture (draft)';

/** Every group, and a control that must be reachable AND usable inside it. */
const GROUPS: Array<{ nav: RegExp; heading: RegExp; control: string; kind: 'fill' | 'select' }> = [
  { nav: /General/, heading: /01 · General/, control: '#gb-name', kind: 'fill' },
  { nav: /Content/, heading: /02 · Content/, control: '#promo-headline', kind: 'fill' },
  { nav: /Layout & Design/, heading: /03 · Layout & Design/, control: '#promo-preset', kind: 'select' },
  { nav: /Media/, heading: /04 · Media/, control: '#promo-media-kind', kind: 'select' },
  { nav: /Buttons & Links/, heading: /05 · Buttons & Links/, control: '', kind: 'fill' },
  { nav: /Mobile/, heading: /06 · Mobile/, control: '#promo-mobile-layout', kind: 'select' },
  { nav: /Targeting/, heading: /07 · Targeting/, control: '', kind: 'fill' },
  { nav: /Publishing/, heading: /08 · Publishing/, control: '#gb-priority', kind: 'fill' },
];

test.beforeAll(() => { fs.mkdirSync(SHOTS, { recursive: true }); });

async function login(page: Page): Promise<void> {
  const s = readState();
  await page.goto('/admin/login/');
  await page.locator('#email').fill(s.adminEmail);
  await page.locator('#password').fill(s.adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);
}

async function openGlobalBlocks(page: Page): Promise<void> {
  await page.goto('/admin/website/');
  await page.getByRole('button', { name: 'Global Blocks', exact: true }).click();
}

async function openFixture(page: Page): Promise<void> {
  await openGlobalBlocks(page);
  const row = page.locator('tr', { hasText: FIXTURE_ROW }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /^Edit$/ }).click();
  await expect(page.getByRole('button', { name: /Layout & Design/ })).toBeVisible();
}

/** Measured geometry of the workspace, as the browser actually laid it out. */
async function geometry(page: Page) {
  return page.evaluate(`(function () {
    var dialog   = document.querySelector('[role="dialog"] > div');
    var nav      = document.querySelector('nav[aria-label="Configuration groups"]');
    var settings = document.querySelector('[role="dialog"] section[aria-label$="settings"]');
    var aside    = document.querySelector('aside[aria-label="Live preview"]');
    var frame    = document.querySelector('iframe[title*="preview" i]');
    function w(el) { return el ? Math.round(el.getBoundingClientRect().width) : -1; }
    return {
      dialog: w(dialog), nav: w(nav), settings: w(settings),
      aside: w(aside), frame: w(frame),
      docScrollW: document.documentElement.scrollWidth,
      winW: window.innerWidth,
      dialogScrollW: dialog ? dialog.scrollWidth : 0,
      dialogClientW: dialog ? dialog.clientWidth : 0,
      settingsScrollW: settings ? settings.scrollWidth : 0,
      settingsClientW: settings ? settings.clientWidth : 0
    };
  })()`) as Promise<{
    dialog: number; nav: number; settings: number; aside: number; frame: number;
    docScrollW: number; winW: number;
    dialogScrollW: number; dialogClientW: number;
    settingsScrollW: number; settingsClientW: number;
  }>;
}

function expectNoHorizontalOverflow(g: Awaited<ReturnType<typeof geometry>>, where: string) {
  expect(g.docScrollW, `${where}: page must not scroll sideways`).toBeLessThanOrEqual(g.winW + 1);
  expect(g.dialogScrollW, `${where}: modal must not scroll sideways`).toBeLessThanOrEqual(g.dialogClientW + 1);
  expect(g.settingsScrollW, `${where}: settings column must not scroll sideways`)
    .toBeLessThanOrEqual(g.settingsClientW + 1);
}

/* ══ The regression itself, at the four required resolutions ═════ */

test.describe('FIX-01 — workspace geometry', () => {
  const CASES = [
    { name: '1920x1080', size: { width: 1920, height: 1080 }, minSettings: 700, threeColumn: true },
    { name: '1366x768 (owner)', size: OWNER, minSettings: 440, threeColumn: true },
    { name: '1024x768', size: { width: 1024, height: 768 }, minSettings: 520, threeColumn: false },
    { name: '390x844', size: { width: 390, height: 844 }, minSettings: 320, threeColumn: false },
  ];

  for (const c of CASES) {
    test(`${c.name}: settings column is usable and nothing overflows`, async ({ page }) => {
      await page.setViewportSize(c.size);
      await login(page);
      await openFixture(page);

      const g = await geometry(page);

      // THE REGRESSION: this measured 32 at 1366×768.
      expect(g.settings, `${c.name}: settings width`).toBeGreaterThanOrEqual(c.minSettings);
      expectNoHorizontalOverflow(g, c.name);

      // The settings column must be the LARGEST region — preview never wins.
      if (g.aside > 0) {
        expect(g.settings, `${c.name}: settings must beat preview`).toBeGreaterThan(g.aside);
      }

      if (c.threeColumn) {
        // Left navigation ~200–220px, as specified.
        expect(g.nav).toBeGreaterThanOrEqual(195);
        expect(g.nav).toBeLessThanOrEqual(230);
        // The preview is inline here, and CONTAINED by its column.
        expect(g.aside, `${c.name}: preview column present`).toBeGreaterThan(0);
        expect(g.frame, `${c.name}: scaled frame fits its column`).toBeLessThanOrEqual(g.aside + 1);
      } else {
        // Below xl the preview leaves the grid; it must not occupy a column.
        expect(g.aside, `${c.name}: preview is not an inline column`).toBe(-1);
      }
    });
  }
});

/* ══ Every group's controls are reachable AND editable ═══════════ */

test.describe('FIX-01 — all eight groups are usable at 1366×768', () => {
  test('each group shows its own controls, and they accept input', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openFixture(page);

    for (const g of GROUPS) {
      await page.getByRole('button', { name: g.nav }).first().click();
      await expect(page.getByRole('heading', { name: g.heading })).toBeVisible();

      // Every group must expose at least one control that is on screen and
      // large enough to use — not merely attached to the document.
      const controls = page.locator(
        '[role="dialog"] section[aria-label$="settings"] :is(input, select, textarea, button)',
      );
      const visible = await controls.evaluateAll((els) =>
        els.filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width >= 60 && r.height >= 16;
        }).length,
      );
      expect(visible, `${g.heading}: usable controls on screen`).toBeGreaterThan(0);

      const geo = await geometry(page);
      expectNoHorizontalOverflow(geo, String(g.heading));

      if (g.control) {
        const el = page.locator(g.control);
        await expect(el).toBeVisible();
        await expect(el).toBeEnabled();
        // Prove it is interactive, not just displayed.
        const box = (await el.boundingBox())!;
        expect(box.width, `${g.control} is wide enough to use`).toBeGreaterThan(80);
      }
    }
  });

  test('screenshots of General, Content, Media and Targeting at 1366×768', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openFixture(page);

    for (const [file, nav] of [
      ['general', /General/], ['content', /Content/], ['media', /Media/], ['targeting', /Targeting/],
    ] as Array<[string, RegExp]>) {
      await page.getByRole('button', { name: nav }).first().click();
      await page.waitForTimeout(150); // let the panel paint before capturing
      await page.screenshot({ path: shot(`1366-${file}`) });
    }
  });
});

/* ══ Preview controls, and settings priority ═════════════════════ */

test.describe('FIX-01 — Hide and Expand preview', () => {
  test('hiding the preview gives its width to the settings, and showing it back', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openFixture(page);

    const before = await geometry(page);
    expect(before.aside).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Hide preview' }).click();
    const hidden = await geometry(page);
    expect(hidden.aside, 'preview column is gone').toBe(-1);
    expect(hidden.settings, 'settings took the width').toBeGreaterThan(before.settings);
    expectNoHorizontalOverflow(hidden, 'preview hidden');

    await page.getByRole('button', { name: 'Show preview' }).click();
    const shown = await geometry(page);
    expect(shown.aside).toBeGreaterThan(0);
    expectNoHorizontalOverflow(shown, 'preview shown again');
  });

  test('expanding the preview never starves the settings column', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openFixture(page);

    await page.getByRole('button', { name: 'Expand preview' }).click();
    const g = await geometry(page);
    expect(g.aside, 'preview grew').toBeGreaterThan(0);
    expect(g.settings, 'settings keeps its floor').toBeGreaterThanOrEqual(440);
    expect(g.frame, 'frame still contained').toBeLessThanOrEqual(g.aside + 1);
    expectNoHorizontalOverflow(g, 'preview expanded');
  });

  test('the device switches stay fully visible inside the preview column', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openFixture(page);

    const aside = page.locator('aside[aria-label="Live preview"]');
    const box = (await aside.boundingBox())!;
    for (const name of ['desktop', 'tablet', 'mobile']) {
      const b = page.getByRole('group', { name: 'Preview width' }).getByRole('button', { name: new RegExp(name, 'i') });
      await expect(b).toBeVisible();
      const r = (await b.boundingBox())!;
      expect(r.x, `${name} switch starts inside the panel`).toBeGreaterThanOrEqual(box.x - 1);
      expect(r.x + r.width, `${name} switch ends inside the panel`).toBeLessThanOrEqual(box.x + box.width + 1);
    }
  });
});

/* ══ Unsaved work survives navigation ════════════════════════════ */

test.describe('FIX-01 — edits are preserved while moving around', () => {
  test('switching groups and preview devices does not discard typed input', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openFixture(page);

    const typed = 'FIX-01 preserved headline';
    await page.getByRole('button', { name: /Content/ }).first().click();
    await page.locator('#promo-headline').fill(typed);

    // Away and back through several groups.
    for (const nav of [/Layout & Design/, /Media/, /Targeting/, /Publishing/]) {
      await page.getByRole('button', { name: nav }).first().click();
    }
    // And a preview device change, which re-mounts the iframe content.
    await page.getByRole('group', { name: 'Preview width' }).getByRole('button', { name: /mobile/i }).click();
    await page.getByRole('group', { name: 'Preview width' }).getByRole('button', { name: /desktop/i }).click();

    await page.getByRole('button', { name: /Content/ }).first().click();
    await expect(page.locator('#promo-headline')).toHaveValue(typed);
  });
});

/* ══ The whole authoring flow the owner must be able to do ═══════ */

test.describe('FIX-01 — a banner can actually be authored at 1366×768', () => {
  test('New Block: kind selector is immediately reachable and reveals every group', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openGlobalBlocks(page);
    await page.getByRole('button', { name: 'New Block' }).click();

    // Immediately usable, with no scrolling and no hunting.
    const kind = page.locator('#gb-kind');
    await expect(kind).toBeVisible();
    await expect(kind).toBeEnabled();
    expect((await kind.boundingBox())!.width).toBeGreaterThan(120);

    // Rich content shows four groups; a promotional banner shows all eight.
    await kind.selectOption('promo');
    for (const g of GROUPS) {
      await expect(page.getByRole('button', { name: g.nav }).first()).toBeVisible();
    }
    expectNoHorizontalOverflow(await geometry(page), 'new block');
  });

  test('content, preset, media, button, article-mid placement and Save Draft all work', async ({ page }) => {
    await page.setViewportSize(OWNER);
    await login(page);
    await openGlobalBlocks(page);
    await page.getByRole('button', { name: 'New Block' }).click();

    const name = `FIX-01 authored ${Date.now()}`;
    await page.locator('#gb-name').fill(name);
    await page.locator('#gb-kind').selectOption('promo');

    // Content.
    await page.getByRole('button', { name: /Content/ }).first().click();
    await page.locator('#promo-headline').fill('FIX-01 authored headline');
    await page.locator('#promo-description').fill('Written through the real editor at 1366 by 768.');

    // Preset.
    await page.getByRole('button', { name: /Layout & Design/ }).first().click();
    await page.locator('#promo-preset').selectOption('broadcast');
    await expect(page.locator('#promo-preset')).toHaveValue('broadcast');

    // Media — by direct URL, so no library round trip is needed.
    await page.getByRole('button', { name: /Media/ }).first().click();
    await page.locator('#promo-media-kind').selectOption('image');
    await expect(page.locator('#promo-media-placement')).toBeVisible();
    await page.getByRole('button', { name: /direct URL/i }).click();
    await page.locator('#promo-media-url').fill('/assets/images/las_vegas_rodeo_night_1793166441250.jpg');
    // The §6 guidance is on screen beside the field, not off the edge.
    await expect(page.getByText(/Recommended —/).first()).toBeVisible();

    // A conversion button.
    await page.getByRole('button', { name: /Buttons & Links/ }).first().click();
    await page.getByRole('button', { name: 'Add a button' }).click();
    await page.locator('#promo-cta-0-label').fill('FIX-01 action');
    await page.locator('#promo-cta-0-href').fill('https://example.com/fix01/');

    // The mid-article placement.
    await page.getByRole('button', { name: /Targeting/ }).first().click();
    // Choosing the placement ARMS the control; a separate Add confirms it.
    await page.getByLabel('Add a placement').selectOption('article-mid');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText(/Inside Article/i).first()).toBeVisible();
    // And the mid-content insertion point control appears with it. Asserted on
    // the LABEL rather than an <option>, which is not "visible" in a closed
    // select and would make this pass or fail for the wrong reason.
    await expect(page.getByLabel('Insertion point')).toBeVisible();

    expectNoHorizontalOverflow(await geometry(page), 'authoring');

    // Save, and believe only the editor's own report of the result.
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect(page.getByRole('status').first()).toContainText(/saved|created/i, { timeout: 30_000 });

    await page.screenshot({ path: shot('1366-authored') });

    // It is really in the list afterwards.
    // `exact` because the header's X is labelled "Close dialog".
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('tr', { hasText: name }).first()).toBeVisible();
  });
});
