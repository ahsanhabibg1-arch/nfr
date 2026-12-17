import { test, expect, type Page } from '@playwright/test';
import { readState, testDb } from './support';

/**
 * SEO-SYNC-FIX-02-R / RV-03 — the Search Engines workspace, in a real browser.
 *
 * WHY THIS SPEC EXISTS. The SEO-SYNC-FIX-02 workspace work was verified by
 * SOURCE-LEVEL GUARDRAILS only (`tests/seo-sync-fix-02-workspace.test.ts`),
 * because this repository has no React rendering library installed. A guardrail
 * that greps the component proves the markup was written; it cannot prove the
 * page renders, that the two providers' controls are actually independent, or
 * that a provider failure leaves the workspace standing. This spec closes that
 * gap using the e2e infrastructure that already exists — Playwright, the
 * fixture admin from `global-setup`, and the guarded isolated test database —
 * rather than introducing a second testing framework.
 *
 * NO PROVIDER REQUEST IS EVER MADE. Every outcome under test (completed,
 * partial, failed, never-run, empty-but-complete) is seeded as
 * `AnalyticsSyncRun` rows in the isolated test database, which is exactly the
 * state the server component reads. The provider itself is never contacted, no
 * credential is created, and nothing reaches Google or Bing.
 *
 * HONEST SCOPE — the test environment deliberately has no `SEARCH_*` OAuth
 * configuration, so `configReady()` is false and both Synchronize buttons
 * render DISABLED. This spec therefore asserts that each provider has its OWN
 * control with its own provider-appropriate affordances and its own gating
 * reason; it does not assert that clicking one starts a run. Driving an actual
 * run is covered by the Vitest suites, which call the service directly.
 */

const G = 'GOOGLE_SEARCH_CONSOLE' as const;
const B = 'BING_WEBMASTER' as const;
const G_PROPERTY = 'https://rv03.example.com/';
const B_PROPERTY = 'https://rv03.example.com';
const ERROR_BOUNDARY = "This screen couldn't be loaded";

async function login(page: Page) {
  const s = readState();
  await page.goto('/admin/login/');
  await page.locator('#email').fill(s.adminEmail);
  await page.locator('#password').fill(s.adminPassword);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/admin\/$/);
}

/**
 * The provider's SYNC card.
 *
 * This workspace renders TWO articles per provider — the connection card near
 * the top (Connect / property selection) and the synchronization card below —
 * and both carry the same `h3` provider label. Matching the heading alone and
 * taking `.first()` silently selects the connection card, which has no
 * synchronize control at all. The sync card is identified by the "Last attempt"
 * row, which only it renders.
 */
const card = (page: Page, label: string) =>
  page.locator('article')
    .filter({ has: page.getByRole('heading', { name: label, exact: true }) })
    .filter({ hasText: 'Last attempt' })
    .first();

type RunSeed = {
  status: string;
  partial: boolean;
  rows: number;
  errorCategory?: string | null;
  summary?: unknown;
  minutesAgo: number;
};

async function seed(runs: { google: RunSeed[]; bing: RunSeed[] }) {
  const db = testDb();
  try {
    const ids: Record<string, string> = {};
    for (const [provider, property, name] of [[G, G_PROPERTY, 'RV03 Google'], [B, B_PROPERTY, 'RV03 Bing']] as const) {
      const row = await db.analyticsProviderConnection.upsert({
        where: { provider },
        create: { provider, displayName: name, status: 'CONNECTED', propertyRef: property },
        update: { status: 'CONNECTED', propertyRef: property, lastSyncAt: null, lastSuccessAt: null, lastError: null, authErrorCode: null },
      });
      ids[provider] = row.id;
    }
    await db.analyticsSyncRun.deleteMany({ where: { provider: { in: [G, B] } } });
    for (const [provider, list] of [[G, runs.google], [B, runs.bing]] as const) {
      for (const r of list) {
        const startedAt = new Date(Date.now() - r.minutesAgo * 60_000);
        await db.analyticsSyncRun.create({
          data: {
            connectionId: ids[provider], provider, syncKind: 'search-intelligence',
            status: r.status, partial: r.partial, rowsIngested: r.rows, requestsMade: 1,
            startedAt, completedAt: r.status === 'running' ? null : new Date(startedAt.getTime() + 1_000),
            errorCategory: r.errorCategory ?? null,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            summary: (r.summary ?? undefined) as any,
          },
        });
      }
    }
  } finally {
    await db.$disconnect();
  }
}

async function cleanup() {
  const db = testDb();
  try {
    await db.analyticsSyncRun.deleteMany({ where: { provider: { in: [G, B] } } });
    await db.analyticsProviderConnection.deleteMany({ where: { provider: { in: [G, B] } } });
  } finally {
    await db.$disconnect();
  }
}

test.describe.configure({ mode: 'serial' });

test.describe('SEO-SYNC-FIX-02-R / RV-03 search engines workspace', () => {
  test.afterAll(cleanup);

  test('each provider has its own synchronization control, with Google alone offering a date range', async ({ page }) => {
    await seed({
      google: [{ status: 'completed', partial: false, rows: 120, minutesAgo: 10, summary: { window: 'range', requested: { from: '2026-12-01', to: '2026-12-07' }, coverage: [{ grain: 'DATE', rows: 7, firstDay: '2026-12-01', lastDay: '2026-12-07', truncated: false, duplicates: 0 }] } }],
      bing: [{ status: 'completed', partial: false, rows: 40, minutesAgo: 12, summary: { window: 'provider', providerDefinedWindow: true, coverage: [{ grain: 'QUERY', rows: 40, firstDay: '2026-11-20', lastDay: '2026-12-15', truncated: false, duplicates: 0 }] } }],
    });
    await login(page);
    await page.goto('/admin/seo/?tab=engines');

    const google = card(page, 'Google Search Console');
    const bing = card(page, 'Bing Webmaster Tools');
    await expect(google).toBeVisible();
    await expect(bing).toBeVisible();

    // RV-03 — INDEPENDENT controls: one synchronize button inside each card.
    await expect(google.getByRole('button', { name: /synchronize selected range/i })).toHaveCount(1);
    await expect(bing.getByRole('button', { name: /sync available data/i })).toHaveCount(1);

    // RV-03 — the date range exists ONLY where the provider accepts one. This is
    // the assertion the source-level guardrail could not make: Bing's card must
    // carry no date input at all, because Bing's contract has no date parameter.
    await expect(google.locator('input[type="date"]')).toHaveCount(2);
    await expect(bing.locator('input[type="date"]')).toHaveCount(0);

    // RV-03 — and Bing says whose window it is, rather than implying a range.
    await expect(bing.getByText(/defines its own reporting window/i)).toBeVisible();
    await expect(google.getByText(/defines its own reporting window/i)).toHaveCount(0);

    // Observed coverage is rendered per provider, from that provider's own run.
    // `.first()` because Google's card prints the same span twice by design: once
    // as observed coverage in the table, once in the "Requested … → …" line that
    // states what was asked for — the two being equal is the point.
    await expect(google.getByText('2026-12-01 → 2026-12-07').first()).toBeVisible();
    await expect(bing.getByText('2026-11-20 → 2026-12-15').first()).toBeVisible();
    // Bing has no requested range at all, so it prints that span only once.
    await expect(bing.getByText(/Requested/)).toHaveCount(0);
  });

  test('completed, partial, failed and never-run outcomes are each labelled distinctly and per provider', async ({ page }) => {
    // Google: a PARTIAL most recent attempt that still stored rows — the exact
    // case RV-01 is about. Bing: a FAILED attempt carrying the HTTP 405 category.
    await seed({
      google: [
        { status: 'completed', partial: true, rows: 5_000, minutesAgo: 5, summary: { window: 'range', coverage: [{ grain: 'QUERY', rows: 5_000, firstDay: '2026-12-01', lastDay: '2026-12-03', truncated: true, duplicates: 4 }] } },
        { status: 'completed', partial: false, rows: 10, minutesAgo: 600 },
      ],
      bing: [{ status: 'failed', partial: false, rows: 0, errorCategory: 'provider_405', minutesAgo: 6 }],
    });
    await login(page);
    await page.goto('/admin/seo/?tab=engines');

    const google = card(page, 'Google Search Console');
    const bing = card(page, 'Bing Webmaster Tools');

    // RV-01 — a partial run is labelled Partial, never Completed.
    await expect(google.getByText('Partial', { exact: true }).first()).toBeVisible();
    await expect(google.getByText(/stored evidence but did not finish/i)).toBeVisible();
    // RV-02 — truncation and duplicates are both disclosed, not hidden.
    await expect(google.getByText('truncated', { exact: true }).first()).toBeVisible();
    await expect(google.getByText(/\+4 dup/)).toBeVisible();

    // RV-01 — "stored data" and "complete sync" are separate facts on the card:
    // the partial run stored 5,000 rows, while the last COMPLETE sync is older.
    await expect(google.getByText('Last stored data')).toBeVisible();
    await expect(google.getByText('Last complete sync')).toBeVisible();

    // Provider-specific failure: the sanitized 405 reason appears on Bing's card
    // and NOT on Google's.
    await expect(bing.getByText('Failed', { exact: true }).first()).toBeVisible();
    await expect(bing.getByText(/Last attempt failed/i)).toBeVisible();
    await expect(google.getByText(/Last attempt failed/i)).toHaveCount(0);

    // A failing Bing does not take Google's status with it.
    await expect(google.getByText('Failed', { exact: true })).toHaveCount(0);
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
  });

  test('a complete run that found no rows reads as a valid empty answer, not a storage failure', async ({ page }) => {
    await seed({
      google: [{ status: 'completed', partial: false, rows: 0, minutesAgo: 4, summary: { window: 'range', coverage: [{ grain: 'DATE', rows: 0, firstDay: null, lastDay: null, truncated: false, duplicates: 0 }] } }],
      bing: [],
    });
    await login(page);
    await page.goto('/admin/seo/?tab=engines');

    const google = card(page, 'Google Search Console');
    // RV-01 — completed, and explicitly described as an answer.
    await expect(google.getByText('Completed', { exact: true }).first()).toBeVisible();
    await expect(google.getByText(/returned no rows for this window/i)).toBeVisible();
    await expect(google.getByText(/That is an answer, not a failure/i)).toBeVisible();
    await expect(google.getByText('no data', { exact: true }).first()).toBeVisible();

    // Bing has never run at all, and says so rather than borrowing Google's state.
    const bing = card(page, 'Bing Webmaster Tools');
    await expect(bing.getByText('Never run', { exact: true }).first()).toBeVisible();
    await expect(bing.getByText(/never stored\s+performance data/i)).toBeVisible();
  });

  test('the workspace survives a failed Server Action and still shows both providers', async ({ page }) => {
    const crashes: string[] = [];
    page.on('pageerror', (error) => crashes.push(error.message));
    await seed({
      google: [{ status: 'completed', partial: false, rows: 3, minutesAgo: 3 }],
      bing: [{ status: 'failed', partial: false, rows: 0, errorCategory: 'provider_429', minutesAgo: 3 }],
    });
    await login(page);
    await page.goto('/admin/seo/?tab=engines');
    await expect(card(page, 'Google Search Console')).toBeVisible();

    // Every Server Action on this page now answers like a timed-out gateway.
    await page.route('**/admin/seo/**', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fulfill({ status: 504, contentType: 'text/html', body: '<html><body><h1>504 Gateway Time-out</h1></body></html>' });
    });
    const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.status() === 504, { timeout: 15_000 }).catch(() => null);
    await page.evaluate(async () => {
      await fetch(window.location.href, {
        method: 'POST',
        headers: { 'next-action': '00000000000000000000000000000000000000000000', 'content-type': 'text/plain;charset=UTF-8' },
        body: '[]',
      }).catch(() => undefined);
    });
    await posted;

    // RV-03 — recovery: the workspace is intact and BOTH provider cards remain.
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    await expect(card(page, 'Google Search Console')).toBeVisible();
    await expect(card(page, 'Bing Webmaster Tools')).toBeVisible();
    expect(crashes.join(' | ')).not.toContain('unexpected response');
  });

  test('both provider cards stay usable on a mobile viewport', async ({ page }) => {
    await seed({
      google: [{ status: 'completed', partial: false, rows: 9, minutesAgo: 2, summary: { window: 'range', coverage: [{ grain: 'QUERY', rows: 9, firstDay: '2026-12-01', lastDay: '2026-12-02', truncated: true, duplicates: 0 }] } }],
      bing: [{ status: 'completed', partial: true, rows: 2, minutesAgo: 2 }],
    });
    await login(page);

    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto('/admin/seo/?tab=engines');
      const google = card(page, 'Google Search Console');
      const bing = card(page, 'Bing Webmaster Tools');
      await expect(google).toBeVisible();
      await expect(bing).toBeVisible();
      // The provider-appropriate control is reachable at both widths.
      await expect(google.getByRole('button', { name: /synchronize selected range/i })).toBeVisible();
      await expect(bing.getByRole('button', { name: /sync available data/i })).toBeVisible();

      // Nothing overflows the viewport horizontally: the coverage table is
      // scrolled inside its own container rather than widening the document.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `horizontal overflow at ${viewport.width}px`).toBeLessThanOrEqual(1);
    }
  });
});
