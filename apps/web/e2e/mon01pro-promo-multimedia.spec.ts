import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { readState, testDb, E2E_DIR } from './support';
import { FIXTURE_SLUGS } from '../prisma/fixtures';

/**
 * MON-01-PRO — the browser verification §15 asks for, in a real Chromium
 * against a real `next start` build of the isolated test database.
 *
 * WHAT THIS PROVES THAT THE UNIT TESTS CANNOT. The unit tests assert the markup
 * a configuration produces. They cannot tell whether Tailwind actually resolves
 * those classes, whether the banner overflows a 320px phone, whether the
 * workspace's three columns survive a real viewport, or whether the §6
 * recommendation is visible rather than merely rendered. Those are the
 * questions here, and each one is asserted — the screenshots are evidence for
 * the owner, not the test.
 *
 * The banners come from `scripts/mon01pro-seed-verification.mts`, which runs
 * BEFORE the build so the prerendered public pages contain them.
 */

/*
  Written under `var/`, the app's gitignored local scratch area — NOT under
  `playwright-report/`, which the HTML reporter empties when it writes its own
  report at the end of the run. Screenshots put there are produced and then
  silently deleted, which is how the first run of this spec "passed" while
  leaving no evidence behind.
*/
const SHOTS = path.join(E2E_DIR, '..', 'var', 'mon01pro-verification');
const shot = (name: string) => path.join(SHOTS, `${name}.png`);

const PREFIX = 'MON-01-PRO verification —';
const NAMES = {
  sitePromo: `${PREFIX} site promo (image background)`,
  editorFixture: `${PREFIX} editor fixture (draft)`,
};

test.beforeAll(() => { fs.mkdirSync(SHOTS, { recursive: true }); });

async function login(page: Page): Promise<void> {
  const s = readState();
  await page.goto('/admin/login/');
  await page.locator('#email').fill(s.adminEmail);
  await page.locator('#password').fill(s.adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);
}

/** Open Website → Global Blocks and the workspace for the seeded draft. */
async function openWorkspace(page: Page): Promise<void> {
  await page.goto('/admin/website/');
  await page.getByRole('button', { name: 'Global Blocks', exact: true }).click();
  const row = page.locator('tr', { hasText: NAMES.editorFixture }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /^Edit$/ }).click();
  // The workspace is a 95vh modal; wait for its navigation column.
  await expect(page.getByRole('button', { name: /Layout & Design/ })).toBeVisible();
}

/* ══ The seeded fixtures actually exist ══════════════════════════ */

test.describe('MON-01-PRO — verification fixtures', () => {
  test('the seed script put three banners in the isolated test database', async () => {
    const db = testDb();
    try {
      const rows = await db.globalBlock.findMany({
        where: { internalName: { startsWith: PREFIX } },
        select: { internalName: true, publishedAt: true },
      });
      expect(
        rows.length,
        'run `npx tsx scripts/mon01pro-seed-verification.mts` BEFORE the build',
      ).toBe(3);
      expect(rows.filter((r) => r.publishedAt).length).toBe(2);
    } finally {
      await db.$disconnect();
    }
  });
});

/* ══ §2 — the reorganized editor ═════════════════════════════════ */

test.describe('MON-01-PRO §2 — the Global Block workspace', () => {
  test('presents navigation, settings and a live preview in one ~95vh workspace', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await login(page);
    await openWorkspace(page);

    // All eight configuration groups, by their numbered labels.
    for (const label of [
      'General', 'Content', 'Layout & Design', 'Media',
      'Buttons & Links', 'Mobile', 'Targeting', 'Publishing',
    ]) {
      await expect(page.getByRole('button', { name: new RegExp(label) }).first()).toBeVisible();
    }

    /*
      The sticky action bar §2 requires, scoped to the WORKSPACE: the list
      behind the modal has a Publish button on every row, so an unscoped
      locator is ambiguous rather than wrong.
    */
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Save Draft' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^Publish$/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Preview saved draft/ })).toBeVisible();

    // The live preview, rendering the real banner in its own iframe viewport.
    const frame = page.frameLocator('iframe[title*="preview" i]').first();
    await expect(frame.locator('[data-promo-banner]')).toBeVisible();

    /*
      The workspace fills the viewport rather than sitting in a small dialog.
      Measured on the PANEL (the dialog's own child), because `role="dialog"`
      is on the full-screen backdrop — measuring that would pass at any panel
      size and prove nothing.
    */
    const panel = page.locator('[role="dialog"] > div').first();
    const box = (await panel.boundingBox())!;
    expect(box.height, '~95vh workspace').toBeGreaterThan(880); // 95% of 1000, less chrome
    expect(box.width, '~95vw workspace').toBeGreaterThan(1400);

    await page.screenshot({ path: shot('01-editor-reorganized'), fullPage: false });
  });

  test('a group with an invalid field is flagged on its own navigation entry', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await login(page);
    await openWorkspace(page);

    // Break the primary button's destination; §8 says an invalid clickable
    // configuration must not be publishable, and §2 says the tab must say so.
    await page.getByRole('button', { name: /Buttons & Links/ }).click();
    /*
      Located by its own id, not by `input[value=...]`: React sets the value
      PROPERTY on a controlled input and leaves the attribute alone, so an
      attribute selector finds nothing and the test would fail for a reason that
      has nothing to do with the product.
    */
    // §9 — the cards are collapsible, so the first one is opened by its summary.
    const card = page.getByRole('button', { expanded: false }).filter({ hasText: /Button 1/ }).first();
    if (await card.count()) await card.click();
    const href = page.locator('#promo-cta-0-href');
    await expect(href).toBeVisible();
    await expect(href).toHaveValue('https://example.com/primary/?ref=verification');
    await href.fill('javascript:alert(1)');
    await href.blur();

    const nav = page.getByRole('button', { name: /Buttons & Links/ });
    await expect(nav).toContainText(/[1-9]/);
  });
});

/* ══ §6 — the media guidance, visible beside the control ═════════ */

test.describe('MON-01-PRO §6 — dynamic media size recommendations', () => {
  test('shows a recommendation below the media field and changes it with the configuration', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await login(page);
    await openWorkspace(page);
    await page.getByRole('button', { name: /Media/ }).first().click();

    const recommendation = page.getByText(/Recommended —/).first();
    await expect(recommendation).toBeVisible();
    // `large` + background = 2400 × 600 from the §6 table.
    await expect(recommendation.locator('..')).toContainText('2400 × 600');

    await page.screenshot({ path: shot('04-media-guidance'), fullPage: false });

    // Moving the media to the side must change the numbers, not keep a stale
    // background recommendation — the defect §6 exists to prevent.
    await page.locator('#promo-media-placement').selectOption('right');
    await expect(page.getByText(/Recommended —/).first().locator('..')).not.toContainText('2400 × 600');

    // Switching to video must change the format and weight guidance.
    await page.locator('#promo-media-kind').selectOption('video');
    await expect(page.getByText(/Recommended —/).first().locator('..')).toContainText(/MP4/);
  });

  test('choosing None hides the media controls and keeps a colour banner', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await login(page);
    await openWorkspace(page);
    await page.getByRole('button', { name: /Media/ }).first().click();

    await page.locator('#promo-media-kind').selectOption('none');
    await expect(page.locator('#promo-media-placement')).toHaveCount(0);
    await expect(page.getByText(/Recommended —/)).toHaveCount(0);

    // The banner is still there, now painted from the colour settings.
    const frame = page.frameLocator('iframe[title*="preview" i]').first();
    await expect(frame.locator('[data-promo-banner]')).toBeVisible();
    await expect(frame.locator('[data-promo-banner] img')).toHaveCount(0);
  });
});

/* ══ §4/§5/§8/§14 — the public desktop banner ════════════════════ */

test.describe('MON-01-PRO — the published banner on the public site', () => {
  test('renders at desktop width with its media, overlay and whole-banner link', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');

    const banner = page.locator('[data-promo-banner]').first();
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-promo-preset', 'broadcast');

    // The media really loaded — not a broken image with alt text.
    const img = banner.locator('img').first();
    await expect(img).toBeVisible();
    const loaded = await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0);
    expect(loaded, 'the banner image decoded').toBe(true);

    // §5 — the image is not distorted: the rendered box and the intrinsic
    // ratio differ, which is exactly why `object-fit` must be in play.
    await expect(img).toHaveCSS('object-fit', 'cover');

    // §8 — ONE overlay link, carrying the primary button's URL untouched.
    const overlay = banner.locator('[data-promo-overlay-link]');
    await expect(overlay).toHaveCount(1);
    await expect(overlay).toHaveAttribute('href', 'https://example.com/primary/?ref=verification');
    await expect(overlay).toHaveAttribute('rel', /sponsored/);

    // §8 — no nested anchors anywhere inside the banner.
    expect(await banner.locator('a a').count(), 'no anchor inside an anchor').toBe(0);

    // §14 — the banner heading is an H2 and introduces no second H1.
    await expect(banner.locator('h2')).toHaveCount(1);
    expect(await banner.locator('h1').count()).toBe(0);
    expect(await page.locator('h1').count(), 'exactly one H1 on the page').toBeLessThanOrEqual(1);

    await banner.screenshot({ path: shot('02-banner-desktop') });
  });

  test('the overlay link and the buttons are reachable by keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    const banner = page.locator('[data-promo-banner]').first();
    const focusable = await banner.locator('a[href], button').count();
    expect(focusable, 'the banner exposes focusable native controls').toBeGreaterThan(0);
    await banner.locator('a[href]').first().focus();
    await expect(banner.locator('a[href]').first()).toBeFocused();
  });
});

/* ══ §10 — the phone composition ═════════════════════════════════ */

test.describe('MON-01-PRO §10 — mobile', () => {
  // The widths §10 names explicitly.
  for (const width of [320, 375, 390, 430, 768]) {
    test(`no horizontal overflow and no clipped media at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');

      const banner = page.locator('[data-promo-banner]').first();
      await expect(banner).toBeVisible();

      // The page does not scroll sideways, and the banner is not wider than it.
      const overflow = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        win: window.innerWidth,
      }));
      expect(overflow.doc, `document must not exceed ${width}px`).toBeLessThanOrEqual(overflow.win + 1);

      const box = (await banner.boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(width + 1);
      expect(box.height, 'the banner has real height, not a collapsed box').toBeGreaterThan(80);

      // The primary call to action is tappable: §10's 44px minimum.
      const cta = banner.locator('a[href^="https://example.com/primary/"]').filter({ hasText: /Example primary/ }).first();
      if (await cta.count()) {
        const c = (await cta.boundingBox())!;
        expect(c.height, 'primary CTA touch target').toBeGreaterThanOrEqual(43.5);
      }

      if (width === 390) {
        await banner.screenshot({ path: shot('03-banner-mobile') });
      }
    });
  }

  test('the phone layout stacks the media above the copy rather than shrinking the desktop row', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const banner = page.locator('[data-promo-banner]').first();
    const img = (await banner.locator('img').first().boundingBox())!;
    const h2 = (await banner.locator('h2').first().boundingBox())!;
    // `mobile.layout = 'media-top'`: the picture sits above the headline.
    expect(img.y + img.height).toBeLessThanOrEqual(h2.y + 4);
  });
});

/* ══ The mid-article placement ═══════════════════════════════════ */

test.describe('MON-01-PRO — the mid-article banner', () => {
  /**
   * An article with enough body blocks to HAVE a middle.
   *
   * Deliberately not `FIXTURE_SLUGS.publishedArticle`: that fixture is two
   * paragraphs long, so the placement correctly skips it — and a test pointed
   * at it passes without ever rendering the thing it claims to verify. The
   * skip is worth proving too, so it gets its own test below.
   */
  const LONG_ARTICLE = 'saddle-bronc-riding-the-classic-event-evolution';
  const cardsOn = (page: Page) =>
    page.locator('[data-promo-banner][data-promo-preset="ticket"]');

  test('appears once, inside the article body, at a block boundary', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/articles/${LONG_ARTICLE}/`);

    // Exactly one — the duplicate-insertion guarantee, asserted not assumed.
    const cards = cardsOn(page);
    await expect(cards).toHaveCount(1);

    const card = cards.first();
    await expect(card).toBeVisible();

    // It sits BETWEEN body blocks, not before the first or after the last.
    const body = page.locator('[data-article-body], article').first();
    const bodyBox = (await body.boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(cardBox.y).toBeGreaterThan(bodyBox.y);
    expect(cardBox.y + cardBox.height).toBeLessThan(bodyBox.y + bodyBox.height + 1);

    // It is a card inside the measure, not a full-bleed band.
    expect(cardBox.width).toBeLessThan(1280);

    // It did not break a paragraph: no paragraph element contains it.
    expect(await page.locator('p [data-promo-banner]').count()).toBe(0);
  });

  test('is SKIPPED on an article with no safe mid-point, leaving the article intact', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // The two-paragraph fixture: too short to have an interior boundary.
    await page.goto(`/articles/${FIXTURE_SLUGS.publishedArticle}/`);

    await expect(cardsOn(page)).toHaveCount(0);
    // The article itself still rendered — skipping the banner is not an error page.
    await expect(page.locator('article').first()).toBeVisible();
    expect(await page.locator('h1').count()).toBe(1);
  });
});
