import { expect, test } from '@playwright/test';
import { readState, testDb } from './support';

/**
 * "Part of:" on a public event page comes from `RodeoHubEvent`, and nothing in
 * the admin could write that join — the control simply did not exist. This
 * drives the new one the way an editor does: pick a hub from the dropdown,
 * save, and check the association actually landed.
 */
test('an editor can put a recurring event in a hub, and it sticks', async ({ page }) => {
  const { runId, adminEmail, adminPassword } = readState();
  const db = testDb();
  const hubTitle = `E2E Hub ${runId}`;
  const eventName = `E2E Event ${runId}`;

  try {
    await page.goto('/admin/login/');
    await page.locator('#email').fill(adminEmail);
    await page.locator('#password').fill(adminPassword);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/\/admin\/$/);

    await page.goto('/admin/rodeo-coverage/');

    // A hub to associate with.
    await page.getByRole('button', { name: '+ Add Hub' }).click();
    await page.getByLabel('Title').fill(hubTitle);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(hubTitle).first()).toBeVisible();

    // The event, placed in that hub from the dropdown.
    await page.getByRole('button', { name: /Recurring Events/ }).click();
    await page.getByRole('button', { name: '+ Add Recurring Event' }).click();
    await page.getByLabel('Name').fill(eventName);

    const hubSelect = page.getByLabel('Part of (hubs)');
    await expect(hubSelect).toBeVisible();
    await hubSelect.selectOption({ label: hubTitle });
    // Chosen hubs show as removable chips, because the join is many-to-many.
    await expect(page.getByRole('button', { name: `Remove ${hubTitle}` })).toBeVisible();

    await page.getByRole('button', { name: 'Save' }).click();

    // The row that the public "Part of:" line reads.
    await expect.poll(async () => {
      const ev = await db.rodeoEvent.findFirst({ where: { name: eventName }, select: { id: true } });
      if (!ev) return -1;
      return db.rodeoHubEvent.count({ where: { eventId: ev.id } });
    }, { timeout: 15000 }).toBe(1);

    // Re-opening the event shows the association it already has.
    await page.reload();
    await page.getByRole('button', { name: /Recurring Events/ }).click();
    await page.getByRole('row', { name: new RegExp(eventName) }).getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByRole('button', { name: `Remove ${hubTitle}` })).toBeVisible();
  } finally {
    const ev = await db.rodeoEvent.findFirst({ where: { name: eventName }, select: { id: true } });
    if (ev) {
      await db.rodeoHubEvent.deleteMany({ where: { eventId: ev.id } });
      await db.rodeoEvent.delete({ where: { id: ev.id } });
    }
    await db.rodeoHub.deleteMany({ where: { title: hubTitle } });
    await db.$disconnect();
  }
});
