import { expect, test } from '@playwright/test';
import { readState } from './support';

/**
 * The venue map is built from tiles this origin serves, so that `frame-src`
 * stays `'self'` and no visitor's IP reaches OpenStreetMap. That makes the
 * tile route part of the page's contract, not an implementation detail —
 * if it stops serving images, the map is blank squares.
 *
 * Deliberately no geocoding here: "Find on map" calls Nominatim, a donated
 * service with a no-automation policy, so a browser suite must not hammer it.
 * Its query composition and fallback are unit-tested instead.
 */
test('the admin venue form previews a map from typed coordinates', async ({ page }) => {
  const { adminEmail, adminPassword } = readState();

  await page.goto('/admin/login/');
  await page.locator('#email').fill(adminEmail);
  await page.locator('#password').fill(adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);

  await page.goto('/admin/venues/');
  await page.getByRole('button', { name: 'New venue' }).click();

  // No coordinates yet — no empty grey box.
  await expect(page.locator('img[src^="/api/map-tile/"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /find on map/i })).toBeVisible();

  await page.getByLabel('Latitude').fill('41.1554735');
  await page.getByLabel('Longitude').fill('-104.8357286');

  const tiles = page.locator('img[src^="/api/map-tile/"]');
  await expect.poll(async () => tiles.count(), { timeout: 15000 }).toBeGreaterThan(0);

  // Every tile must be a real image, not a broken one.
  await expect.poll(async () =>
    tiles.evaluateAll((els) => els.every((e) => (e as HTMLImageElement).naturalWidth > 1)),
    { timeout: 20000 },
  ).toBe(true);

  await expect(page.getByRole('link', { name: /openstreetmap/i }).first()).toBeVisible();
});

test('the tile route serves real tiles and refuses anything that is not one', async ({ request }) => {
  const good = await request.get('/api/map-tile/15/6287/12248.png');
  expect(good.status()).toBe(200);
  expect(good.headers()['content-type']).toContain('image/png');
  expect((await good.body()).byteLength).toBeGreaterThan(500);

  for (const bad of ['/api/map-tile/99/0/0.png', '/api/map-tile/15/999999/0.png', '/api/map-tile/abc/0/0.png']) {
    const res = await request.get(bad);
    expect(res.status(), bad).toBe(400);
  }
});
