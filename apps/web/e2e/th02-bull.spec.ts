import { expect, test } from '@playwright/test';

const ATTR = 'data-nfr-theme';
const theme = (p: import('@playwright/test').Page) =>
  p.evaluate((a) => document.documentElement.getAttribute(a), ATTR);

/** The visible one: the desktop bull is `hidden lg:flex`, the compact one `lg:hidden`. */
const bull = (p: import('@playwright/test').Page) =>
  p.locator('button.nfr-bull:visible').first();

test('clicking the bull beds it down and switches the theme', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/');
  await expect.poll(() => theme(page)).toBe('light');

  const b = bull(page);
  await expect(b).toHaveAttribute('data-bull-state', 'day');

  await b.click();
  await expect.poll(() => theme(page)).toBe('dark');
  await expect(b).toHaveAttribute('data-bull-state', 'night');

  await b.click();
  await expect.poll(() => theme(page)).toBe('light');
});

test('pulling the tail switches the theme exactly once', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/');
  await expect.poll(() => theme(page)).toBe('light');

  // Grab the tail itself — the drag only arms when the gesture starts there.
  const tail = bull(page).locator('[data-nfr-tail]');
  const box = await tail.boundingBox();
  expect(box, 'the tail must be hit-testable, including below the masthead').not.toBeNull();

  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height * 0.75;   // the hanging length
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 34, y + 14, { steps: 8 });
  await page.mouse.up();

  // A drag toggles once. If the click that follows a drag were not suppressed,
  // this would land back on light and the test would catch it.
  await expect.poll(() => theme(page)).toBe('dark');
  await page.waitForTimeout(400);
  expect(await theme(page)).toBe('dark');
});

test('the bull is keyboard operable and announces its state', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/');
  const b = bull(page);
  await expect(b).toHaveAttribute('aria-pressed', 'false');
  await b.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => theme(page)).toBe('dark');
  await expect(b).toHaveAttribute('aria-pressed', 'true');
});

test('the navbar still fits, and the tail hangs past it without scrolling the page', async ({ page }) => {
  for (const w of [1280, 1440, 1536, 1920]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/');
    await page.waitForTimeout(900);
    const m = await page.evaluate(() => {
      const bar = document.querySelector('header')!.firstElementChild as HTMLElement;
      const input = document.querySelector('header input[type=search]') as HTMLElement | null;
      const btn = [...document.querySelectorAll('button.nfr-bull')]
        .find((el) => el.getBoundingClientRect().width > 10) as HTMLElement | undefined;
      const svg = btn?.querySelector('svg');
      const searchRect = input?.getBoundingClientRect();
      const bullRect = btn?.getBoundingClientRect();
      const header = document.querySelector('header')!;
      return {
        barOverflow: bar.scrollWidth > bar.clientWidth,
        pageOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        inputW: input ? Math.round(input.getBoundingClientRect().width) : 0,
        searchBullOverlap: searchRect && bullRect
          ? Math.max(0, Math.min(searchRect.right, bullRect.right) - Math.max(searchRect.left, bullRect.left))
          : 0,
        tailBelowHeader: svg
          ? Math.round(svg.getBoundingClientRect().bottom - header.getBoundingClientRect().bottom)
          : 0,
      };
    });
    expect(m.barOverflow, `bar overflows at ${w}`).toBe(false);
    expect(m.pageOverflowX, `page scrolls sideways at ${w}`).toBe(false);
    expect(m.inputW, `search collapsed at ${w}`).toBeGreaterThan(90);
    expect(m.searchBullOverlap, `bull overlaps search at ${w}`).toBe(0);
    expect(m.tailBelowHeader, `the tail must hang past the masthead at ${w}`).toBeGreaterThan(8);
  }
});

test('a phone gets a tappable bull of its own', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/');
  const b = bull(page);
  await expect(b).toBeVisible();
  await b.click();
  await expect.poll(() => theme(page)).toBe('dark');
  const over = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(over, 'no horizontal overflow on a phone').toBe(false);
});
