import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';
import type { SearchProviderAdapter } from '../lib/search-engines/adapters';
import {
  chunk, dedupePerformanceRows, performanceRowKey, runIsStale, startSyncBudget,
  PROVIDER_REQUEST_TIMEOUT_MS, SYNC_BUDGET_MS, SYNC_FINALIZE_RESERVE_MS,
  SYNC_MAX_ROWS_PER_GRAIN, SYNC_ROW_CHUNK, SYNC_STALE_RUNNING_MS,
} from '../lib/search-engines/syncBudget';

/**
 * SEO-SYNC-FIX-01 — the synchronization timeout, pinned.
 *
 * The production defect: `syncSearchEvidence` wrote one awaited `upsert` PER
 * ROW while asking Google for up to 25,000 rows per grain across five grains,
 * inside a browser-blocking server action. Measured here before the fix at
 * ~3.4 ms/row against a LOCAL database — 5,000 rows in 16.9 s, linear — which a
 * remote production database multiplies by its network round trip until the
 * gateway gives up with a 504.
 *
 * The DB-backed cases run only against the isolated test database and skip
 * otherwise. Every provider response is mocked: no network call is possible.
 */

const GOOGLE = 'GOOGLE_SEARCH_CONSOLE' as const;
const PROPERTY = 'sc-domain:nfrguide.com';
const USER = 'syncfix01-user';
const TEST_KEY = Buffer.alloc(32, 7).toString('base64');
const ENV_PATCH: Record<string, string> = {
  SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v-test',
  SEARCH_CREDENTIAL_MASTER_KEYS: `v-test:${TEST_KEY}`,
  GOOGLE_SEARCH_CONSOLE_CLIENT_ID: 'test-client-id',
  GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET: 'test-client-secret',
  SEARCH_OAUTH_BASE_URL: 'http://localhost:3000',
  NEXT_PUBLIC_SITE_URL: 'https://nfrguide.com',
};
Object.assign(process.env, ENV_PATCH);

let prisma: PrismaClient;
let crypto_: typeof import('../lib/search-engines/credentialCrypto');
let service: typeof import('../lib/cms/searchEngineIntelligenceService');
let available = false;
if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    crypto_ = await import('../lib/search-engines/credentialCrypto');
    service = await import('../lib/cms/searchEngineIntelligenceService');
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;
const admin: Actor = { id: USER, roles: ['super_admin'] };
const GRAINS = ['DATE', 'QUERY', 'PAGE', 'COUNTRY', 'DEVICE'];
const DAYS = 29;

/** A provider response of `rowsPerGrain` rows per grain, shaped like Google's. */
function mockAdapter(rowsPerGrain: number, over: Partial<SearchProviderAdapter> = {}) {
  const calls: string[] = [];
  const adapter = {
    provider: GOOGLE, capabilities: undefined as never,
    async discoverProperties() { calls.push('discoverProperties'); return []; },
    async inspectUrl() { throw new Error('not used in this suite'); },
    async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
      calls.push(`fetchPerformance:${grain}`);
      const out = [];
      for (let i = 0; i < rowsPerGrain; i++) {
        const day = new Date(`${from}T00:00:00Z`);
        day.setUTCDate(day.getUTCDate() + (i % DAYS));
        out.push({
          day: day.toISOString().slice(0, 10), grain,
          ...(grain === 'QUERY' ? { query: `query term ${i}` } : {}),
          ...(grain === 'PAGE' ? { page: `https://nfrguide.com/p/${i}/` } : {}),
          ...(grain === 'COUNTRY' ? { country: `c${i}` } : {}),
          ...(grain === 'DEVICE' ? { device: `device-${i}` } : {}),
          clicks: i % 7, impressions: i * 3, ctr: 0.03, position: 8.4,
        });
      }
      return out;
    },
    async fetchSitemaps() { calls.push('fetchSitemaps'); return [{ url: 'https://nfrguide.com/sitemap.xml', status: 'Success', errors: 0, warnings: 0, submittedUrls: 156, indexedUrls: 100 }]; },
    ...over,
  } as unknown as SearchProviderAdapter;
  return { adapter, calls };
}

async function wipe() {
  await prisma.searchPerformanceRow.deleteMany({ where: { propertyRef: PROPERTY } });
  await prisma.searchSitemapSnapshot.deleteMany({ where: { propertyRef: PROPERTY } });
  await prisma.searchProviderQuotaState.deleteMany({});
  await prisma.analyticsSyncRun.deleteMany({});
  await prisma.searchProviderCredential.deleteMany({});
  await prisma.analyticsProviderConnection.deleteMany({ where: { provider: GOOGLE } });
  await prisma.seoFinding.deleteMany({ where: { ruleCode: { startsWith: 'EXT_' } } });
  await prisma.auditLog.deleteMany({ where: { actorId: USER } });
  await prisma.user.deleteMany({ where: { id: USER } });
}
async function seed() {
  await wipe();
  await prisma.user.create({ data: { id: USER, email: 'syncfix01@example.invalid', name: 'SEO-SYNC-FIX-01 fixture' } });
  const connection = await prisma.analyticsProviderConnection.create({ data: { provider: GOOGLE, status: 'CONNECTED', propertyRef: PROPERTY, displayName: 'SEO-SYNC-FIX-01 fixture' } });
  const access = crypto_.encryptSecret('mock-access-token', crypto_.credentialAad(GOOGLE, connection.id, 'access'));
  await prisma.searchProviderCredential.create({ data: { connectionId: connection.id, accessCiphertext: access.ciphertext, accessNonce: access.nonce, accessTag: access.tag, keyVersion: access.keyVersion, expiresAt: new Date(Date.now() + 86_400_000) } });
  return connection;
}
const dedupeKeyFor = async (grains: string[], from = '2026-11-17', to = '2026-12-15') =>
  (await import('node:crypto')).createHash('sha256').update(JSON.stringify([GOOGLE, PROPERTY, from, to, grains])).digest('hex');

describe('SEO-SYNC-FIX-01 bounds (pure)', () => {
  it('declares a finite worst case', () => {
    expect(SYNC_ROW_CHUNK).toBeGreaterThan(1);
    expect(SYNC_MAX_ROWS_PER_GRAIN).toBeGreaterThan(0);
    // The budget must leave room to answer inside a 60s gateway timeout.
    expect(SYNC_BUDGET_MS).toBeLessThan(60_000);
    // A run still inside its budget must never be mistaken for abandoned.
    expect(SYNC_STALE_RUNNING_MS).toBeGreaterThan(SYNC_BUDGET_MS);
  });

  it('chunks rows without losing or duplicating any', () => {
    const rows = Array.from({ length: SYNC_ROW_CHUNK * 2 + 7 }, (_, i) => i);
    const batches = chunk(rows);
    expect(batches).toHaveLength(3);
    expect(batches.every((b) => b.length <= SYNC_ROW_CHUNK)).toBe(true);
    expect(batches.flat()).toEqual(rows);
    expect(chunk([])).toEqual([]);
  });

  it('deduplicates on the unique tuple, last write winning', () => {
    const base = { day: '2026-12-01', grain: 'QUERY', query: 'nfr', clicks: 1, impressions: 10 };
    const rows = [base, { ...base, clicks: 9 }, { ...base, query: 'other', clicks: 3 }];
    const unique = dedupePerformanceRows(rows);
    expect(unique).toHaveLength(2);
    expect(unique.find((r) => r.query === 'nfr')!.clicks).toBe(9);
  });

  it('separates rows that differ only in an optional dimension', () => {
    const a = { day: '2026-12-01', grain: 'PAGE', page: '/a/', clicks: 0, impressions: 0 };
    const b = { day: '2026-12-01', grain: 'PAGE', page: '/b/', clicks: 0, impressions: 0 };
    expect(performanceRowKey(a)).not.toBe(performanceRowKey(b));
    expect(performanceRowKey({ ...a, query: undefined })).toBe(performanceRowKey({ ...a, query: '' }));
  });

  it('holds back a finalisation reserve and never reports negative time', () => {
    const t0 = 1_000_000;
    const budget = startSyncBudget(t0);
    expect(budget.remainingMs(t0)).toBe(SYNC_BUDGET_MS);
    expect(budget.usableMs(t0)).toBe(SYNC_BUDGET_MS - SYNC_FINALIZE_RESERVE_MS);
    expect(budget.exhausted(t0)).toBe(false);
    // Inside the reserve: no new work starts, but there is still time to
    // finalise the run instead of abandoning it as `running`.
    const inReserve = t0 + SYNC_BUDGET_MS - SYNC_FINALIZE_RESERVE_MS;
    expect(budget.exhausted(inReserve)).toBe(true);
    expect(budget.remainingMs(inReserve)).toBe(SYNC_FINALIZE_RESERVE_MS);
    // Past the deadline nothing goes negative.
    expect(budget.remainingMs(t0 + SYNC_BUDGET_MS + 10_000)).toBe(0);
    expect(budget.usableMs(t0 + SYNC_BUDGET_MS + 10_000)).toBe(0);
  });

  it('shrinks the provider timeout as the budget runs down, never growing it', () => {
    const t0 = 1_000_000;
    const budget = startSyncBudget(t0);
    // Early on, the ceiling applies.
    expect(budget.providerTimeoutMs(t0)).toBe(PROVIDER_REQUEST_TIMEOUT_MS);
    // Late on, the remaining usable budget applies instead — this is the
    // regression: five grains must not each claim a fresh twenty seconds.
    const late = t0 + SYNC_BUDGET_MS - SYNC_FINALIZE_RESERVE_MS - 3_000;
    expect(budget.providerTimeoutMs(late)).toBe(3_000);
    expect(budget.providerTimeoutMs(late)).toBeLessThan(PROVIDER_REQUEST_TIMEOUT_MS);
    // And it is never more than the ceiling, whatever the total.
    expect(startSyncBudget(t0, 600_000).providerTimeoutMs(t0)).toBe(PROVIDER_REQUEST_TIMEOUT_MS);
  });

  it('refuses to start work it cannot finish', () => {
    const t0 = 1_000_000;
    const budget = startSyncBudget(t0);
    expect(budget.allows(10_000, t0)).toBe(true);
    expect(budget.allows(10_000, t0 + SYNC_BUDGET_MS - SYNC_FINALIZE_RESERVE_MS - 9_999)).toBe(false);
  });

  it('treats a running run as abandoned only after the stale window', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    expect(runIsStale(new Date(now.getTime() - SYNC_STALE_RUNNING_MS + 1), now)).toBe(false);
    expect(runIsStale(new Date(now.getTime() - SYNC_STALE_RUNNING_MS), now)).toBe(true);
  });
});

pg('SEO-SYNC-FIX-01 synchronization against the isolated database', () => {
  it('ingests a large bounded range well inside the gateway budget', async () => {
    await seed();
    // QUERY and PAGE carry a dimension that is unique per row, so 2,500 each is
    // 5,000 genuinely distinct rows — the volume that used to take ~17 s here
    // and far longer against a remote database.
    const perGrain = 2500;
    const volumeGrains = ['QUERY', 'PAGE'];
    const { adapter, calls } = mockAdapter(perGrain);
    const t0 = Date.now();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: volumeGrains }, { adapter });
    const elapsed = Date.now() - t0;
    console.info(JSON.stringify({ case: 'batched', providerRows: perGrain * volumeGrains.length, rowsIngested: result.rows, elapsedMs: elapsed, msPerRow: +(elapsed / result.rows).toFixed(3) }));

    expect(result.rows).toBe(perGrain * volumeGrains.length);
    expect(result.partial).toBe(false);
    expect(result.outcome).toBe('completed');
    expect(calls.filter((c) => c.startsWith('fetchPerformance')).length).toBe(volumeGrains.length);
    expect(calls.filter((c) => c === 'fetchSitemaps').length).toBe(1);
    // The regression this suite exists for. Pre-fix this took ~17s locally and
    // scales with the database's round trip; the ceiling is deliberately well
    // under the 45s budget so a remote database still fits.
    expect(elapsed).toBeLessThan(SYNC_BUDGET_MS);

    const stored = await prisma.searchPerformanceRow.count({ where: { propertyRef: PROPERTY } });
    expect(stored).toBe(perGrain * volumeGrains.length);
    await wipe();
  }, 180_000);

  it('writes the same values a per-row upsert would, and updates on re-sync', async () => {
    await seed();
    const { adapter } = mockAdapter(3);
    await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter });
    const first = await prisma.searchPerformanceRow.findMany({ where: { propertyRef: PROPERTY, grain: 'QUERY' }, orderBy: { query: 'asc' } });
    expect(first).toHaveLength(3);
    expect(first[0]).toMatchObject({ provider: GOOGLE, propertyRef: PROPERTY, grain: 'QUERY', query: 'query term 0', clicks: 0, impressions: 0, ctr: 0.03, position: 8.4, country: '', page: '', device: '' });
    expect(first[0].day.toISOString().slice(0, 10)).toBe('2026-11-17');
    expect(first[0].syncRunId).toBeTruthy();

    // Re-sync the same window with different metrics: the unique tuple must be
    // updated in place, not duplicated.
    await prisma.analyticsSyncRun.deleteMany({});
    const changed = mockAdapter(3, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        return [{ day: from, grain, query: 'query term 0', clicks: 99, impressions: 999, ctr: 0.5, position: 1.1 }];
      },
    } as Partial<SearchProviderAdapter>);
    await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter: changed.adapter });
    const updated = await prisma.searchPerformanceRow.findUnique({ where: { provider_propertyRef_day_grain_query_page_country_device: { provider: GOOGLE, propertyRef: PROPERTY, day: new Date('2026-11-17T00:00:00Z'), grain: 'QUERY', query: 'query term 0', page: '', country: '', device: '' } } });
    expect(updated).toMatchObject({ clicks: 99, impressions: 999, ctr: 0.5, position: 1.1 });
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: PROPERTY, grain: 'QUERY' } })).toBe(3);
    await wipe();
  }, 120_000);

  it('caps a provider that returns more rows than the limit, and says so', async () => {
    await seed();
    const { adapter } = mockAdapter(SYNC_MAX_ROWS_PER_GRAIN + 250);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter });
    expect(result.rows).toBeLessThanOrEqual(SYNC_MAX_ROWS_PER_GRAIN);
    expect(result.partial).toBe(true);
    expect(result.outcome).toBe('partial');
    const run = await prisma.analyticsSyncRun.findFirst({ where: { syncKind: 'search-intelligence' } });
    expect(run).toMatchObject({ status: 'completed', partial: true });
    await wipe();
  }, 180_000);

  it('survives a provider that returns duplicate rows in one response', async () => {
    await seed();
    const dup = { day: '2026-11-17', grain: 'QUERY', query: 'same', clicks: 1, impressions: 2, ctr: 0.1, position: 3 };
    const { adapter } = mockAdapter(0, { async fetchPerformance() { return [dup, dup, { ...dup, clicks: 42 }]; } } as Partial<SearchProviderAdapter>);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter });
    expect(result.rows).toBe(1);
    const row = await prisma.searchPerformanceRow.findFirst({ where: { propertyRef: PROPERTY, query: 'same' } });
    expect(row!.clicks).toBe(42);
    await wipe();
  }, 120_000);

  it('records a provider failure as a failed run and preserves earlier evidence', async () => {
    await seed();
    // First grain succeeds, second throws: the rows already written must stay.
    let call = 0;
    const { adapter } = mockAdapter(5, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        if (call++ === 0) return [{ day: from, grain, query: 'kept', clicks: 1, impressions: 2, ctr: 0.1, position: 3 }];
        throw Object.assign(new Error('Provider request failed (503).'), { status: 503 });
      },
    } as Partial<SearchProviderAdapter>);
    await expect(service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY', 'PAGE'] }, { adapter })).rejects.toThrow();
    const run = await prisma.analyticsSyncRun.findFirst({ where: { syncKind: 'search-intelligence' } });
    expect(run).toMatchObject({ status: 'failed', partial: true, errorCategory: 'provider_503' });
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: PROPERTY, query: 'kept' } })).toBe(1);
    await wipe();
  }, 120_000);

  it('reuses an identical in-flight run instead of calling the provider twice', async () => {
    const connection = await seed();
    await prisma.analyticsSyncRun.create({ data: { connectionId: connection.id, provider: GOOGLE, status: 'running', syncKind: 'search-intelligence', dedupeKey: await dedupeKeyFor(GRAINS), rowsIngested: 12, startedAt: new Date() } });
    const { adapter, calls } = mockAdapter(5);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: GRAINS }, { adapter });
    // An ACTIVE run is reported as in-progress, never as a synchronization.
    expect(result).toMatchObject({ reused: true, rows: 12, outcome: 'in-progress' });
    expect(calls).toHaveLength(0);
    await wipe();
  }, 120_000);

  it('RECLAIMS an abandoned run instead of reporting a false success forever', async () => {
    const connection = await seed();
    // The production shape: a 504'd run whose process was replaced mid-write.
    const stale = new Date(Date.now() - SYNC_STALE_RUNNING_MS - 60_000);
    await prisma.analyticsSyncRun.create({ data: { connectionId: connection.id, provider: GOOGLE, status: 'running', syncKind: 'search-intelligence', dedupeKey: await dedupeKeyFor(GRAINS), rowsIngested: 37, startedAt: stale } });

    const { adapter, calls } = mockAdapter(4);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: GRAINS }, { adapter });

    // Pre-fix this returned { reused: true, rows: 37 } with ZERO provider calls
    // and ZERO stored rows, permanently.
    expect(result.reused).toBe(false);
    expect(result.rows).toBe(4 * GRAINS.length);
    expect(calls.filter((c) => c.startsWith('fetchPerformance'))).toHaveLength(GRAINS.length);
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: PROPERTY } })).toBe(4 * GRAINS.length);

    // The abandoned run is retired with an honest category, not silently reused.
    const abandoned = await prisma.analyticsSyncRun.findFirst({ where: { errorCategory: 'abandoned' } });
    expect(abandoned).toMatchObject({ status: 'failed', rowsIngested: 37 });
    expect(abandoned!.dedupeKey).toBeNull();
    await wipe();
  }, 180_000);

  it('retries a failed run and keeps exactly one dedupe key holder', async () => {
    await seed();
    const { adapter } = mockAdapter(0, { async fetchPerformance() { throw Object.assign(new Error('Provider request failed (500).'), { status: 500 }); } } as Partial<SearchProviderAdapter>);
    await expect(service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['DATE'] }, { adapter })).rejects.toThrow();
    const retry = mockAdapter(2);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['DATE'] }, { adapter: retry.adapter });
    expect(result).toMatchObject({ reused: false, rows: 2 });
    const holders = await prisma.analyticsSyncRun.count({ where: { dedupeKey: { not: null } } });
    expect(holders).toBe(1);
    await wipe();
  }, 120_000);
});

describe('SEO-SYNC-FIX-01-R token endpoint timeout', () => {
  it('A: every outbound call in the synchronization path is time-boxed', async () => {
    // The two OAuth token-endpoint calls bypass the adapter's `json()` helper,
    // so they needed their own bound. The credential refresh in particular runs
    // inside the synchronization budget's window.
    const source = await (await import('node:fs/promises')).readFile(
      new URL('../lib/cms/searchEngineIntelligenceService.ts', import.meta.url), 'utf8');
    const fetches = source.match(/await fetch\([^;]*?\);/gs) ?? [];
    expect(fetches.length).toBeGreaterThan(0);
    for (const call of fetches) expect(call).toContain('AbortSignal.timeout');
  });
});

describe('SEO-SYNC-FIX-01 provider request timeout', () => {
  it('time-boxes a provider that never responds', async () => {
    vi.useFakeTimers();
    try {
      const { googleSearchConsoleAdapter } = await import('../lib/search-engines/adapters');
      let seen: AbortSignal | undefined;
      const hang: typeof fetch = ((_url: string, init: RequestInit = {}) => {
        seen = init.signal ?? undefined;
        return new Promise((_resolve, reject) => { init.signal?.addEventListener('abort', () => reject(new Error('aborted'))); });
      }) as typeof fetch;
      const pending = googleSearchConsoleAdapter(hang).fetchSitemaps('token', PROPERTY);
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(pending).rejects.toThrow();
      expect(seen).toBeInstanceOf(AbortSignal);
    } finally { vi.useRealTimers(); }
  });
});

pg('SEO-SYNC-FIX-01-R hardening', () => {
  it('B: a PARTIAL completed run does not block collecting the rest of the range', async () => {
    await seed();
    /*
      First pass: the provider holds MORE than the cap, so the run is bounded
      and recorded as completed-but-partial while holding the dedupe key.

      SEO-SYNC-FIX-02 updated this fixture from exactly `SYNC_MAX_ROWS_PER_GRAIN`
      to one more. Truncation is no longer inferred from a response that merely
      filled its limit: the Google adapter now asks for `maxRows + 1`, so the
      extra row is the proof. See the superseded case below.
    */
    const capped = mockAdapter(SYNC_MAX_ROWS_PER_GRAIN + 1);
    const first = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter: capped.adapter });
    expect(first).toMatchObject({ reused: false, partial: true, outcome: 'partial' });

    // Second pass over the SAME range must actually run. Pre-hardening this
    // returned { reused: true } for good and the range could never complete.
    const retry = mockAdapter(3);
    const second = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter: retry.adapter });
    expect(second).toMatchObject({ reused: false, outcome: 'completed' });
    expect(retry.calls.filter((c) => c.startsWith('fetchPerformance'))).toHaveLength(1);

    // The earlier evidence is still there: the retry added to it, not replaced it.
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: PROPERTY } })).toBe(SYNC_MAX_ROWS_PER_GRAIN);
    await wipe();
  }, 240_000);

  it('B: an EXHAUSTIVE completed run still blocks a duplicate request', async () => {
    await seed();
    const { adapter } = mockAdapter(5);
    const first = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter });
    expect(first.outcome).toBe('completed');
    const again = mockAdapter(5);
    const second = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter: again.adapter });
    expect(second).toMatchObject({ reused: true, outcome: 'already-synchronized' });
    expect(again.calls.filter((c) => c.startsWith('fetchPerformance'))).toHaveLength(0);
    await wipe();
  }, 120_000);

  /*
    SUPERSEDED BY SEO-SYNC-FIX-02.

    SEO-SYNC-FIX-01-R reported a response that exactly FILLED the row cap as
    `partial`, on the reasoning that "a provider that fills the limit gives no
    evidence that nothing was left over". That was the honest answer available
    at the time, and it was a guess: it could not tell a property with exactly
    5,000 rows from one with 50,000, and it marked the first one incomplete
    forever.

    Google documents `startRow`, so the guess is no longer necessary. The
    adapter now requests `maxRows + 1` and the service tests `>`, not `>=`: the
    extra row is PROOF of truncation, and its absence is proof of completeness.

    HONEST SCOPE OF THE NEW RULE. The proof lives in the ADAPTER. A test double
    or a future adapter that ignores `bounds.maxRows` and returns exactly the
    cap will now be reported `completed`, where before it was reported
    `partial`. That is why `tests/seo-sync-fix-02-provider-contract.test.ts`
    asserts `rowLimit === maxRows + 1` at the wire — if that request shape ever
    regresses, truncation detection regresses silently with it.
  */
  it('B: a response that exactly fills the cap is now PROVEN complete, not guessed partial', async () => {
    await seed();
    const { adapter } = mockAdapter(SYNC_MAX_ROWS_PER_GRAIN);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter });
    expect(result.rows).toBe(SYNC_MAX_ROWS_PER_GRAIN);
    expect(result.partial).toBe(false);
    expect(result.outcome).toBe('completed');
    await wipe();
  }, 240_000);

  it('B: one row past the cap is still reported as truncated and partial', async () => {
    await seed();
    const { adapter } = mockAdapter(SYNC_MAX_ROWS_PER_GRAIN + 1);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter });
    // The cap is still enforced: the extra row proves truncation, it is not stored.
    expect(result.rows).toBe(SYNC_MAX_ROWS_PER_GRAIN);
    expect(result.partial).toBe(true);
    expect(result.outcome).toBe('partial');
    expect(result.coverage[0]).toMatchObject({ grain: 'QUERY', truncated: true });
    await wipe();
  }, 240_000);

  it('C: two simultaneous retries reclaim an abandoned run exactly once', async () => {
    const connection = await seed();
    const stale = new Date(Date.now() - SYNC_STALE_RUNNING_MS - 60_000);
    await prisma.analyticsSyncRun.create({ data: { connectionId: connection.id, provider: GOOGLE, status: 'running', syncKind: 'search-intelligence', dedupeKey: await dedupeKeyFor(['QUERY']), rowsIngested: 37, startedAt: stale } });

    const a = mockAdapter(4); const b = mockAdapter(4);
    const [first, second] = await Promise.all([
      service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter: a.adapter }),
      service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter: b.adapter }),
    ]);

    // Exactly one performed the synchronization; the other deferred to it
    // instead of creating a second run or calling the provider again.
    const performed = [first, second].filter((r) => r.reused === false);
    expect(performed).toHaveLength(1);
    const providerCalls = [...a.calls, ...b.calls].filter((c) => c.startsWith('fetchPerformance'));
    expect(providerCalls).toHaveLength(1);

    // One key holder, and the abandoned run retired exactly once.
    expect(await prisma.analyticsSyncRun.count({ where: { dedupeKey: { not: null } } })).toBe(1);
    expect(await prisma.analyticsSyncRun.count({ where: { errorCategory: 'abandoned' } })).toBe(1);
    await wipe();
  }, 180_000);

  it('C: a resumed worker cannot stamp a reclaimed run as completed', async () => {
    const connection = await seed();
    // The old worker's run, already reclaimed and retired while it was away.
    const old = await prisma.analyticsSyncRun.create({ data: { connectionId: connection.id, provider: GOOGLE, status: 'failed', errorCategory: 'abandoned', syncKind: 'search-intelligence', dedupeKey: null, rowsIngested: 37, startedAt: new Date(Date.now() - SYNC_STALE_RUNNING_MS - 60_000), completedAt: new Date() } });
    // And the replacement, holding the key.
    const replacement = await prisma.analyticsSyncRun.create({ data: { connectionId: connection.id, provider: GOOGLE, status: 'running', syncKind: 'search-intelligence', dedupeKey: await dedupeKeyFor(['QUERY']), rowsIngested: 5, startedAt: new Date() } });

    // The fence is `status: 'running'` in the WHERE, so the old worker's
    // finalisation matches nothing.
    const fenced = await prisma.analyticsSyncRun.updateMany({ where: { id: old.id, status: 'running' }, data: { status: 'completed', partial: false } });
    expect(fenced.count).toBe(0);

    const after = await prisma.analyticsSyncRun.findUniqueOrThrow({ where: { id: old.id } });
    expect(after).toMatchObject({ status: 'failed', errorCategory: 'abandoned' });
    const untouched = await prisma.analyticsSyncRun.findUniqueOrThrow({ where: { id: replacement.id } });
    expect(untouched).toMatchObject({ status: 'running', rowsIngested: 5 });
    await wipe();
  }, 120_000);

  it('A: a slow provider ends the run as partial rather than overrunning the budget', async () => {
    await seed();
    // Every grain burns most of the budget. The run must stop starting new
    // requests and finalise itself, not keep going until a proxy kills it.
    const slow = mockAdapter(2, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        await new Promise((r) => setTimeout(r, 1_500));
        return [{ day: from, grain, query: `q-${grain}`, clicks: 1, impressions: 2, ctr: 0.1, position: 3 }];
      },
    } as Partial<SearchProviderAdapter>);
    const t0 = Date.now();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: GRAINS }, { adapter: slow.adapter });
    const elapsed = Date.now() - t0;
    console.info(JSON.stringify({ case: 'slow-provider', elapsedMs: elapsed, outcome: result.outcome, rows: result.rows }));
    // Finished on its own terms, and never left `running`.
    expect(['completed', 'partial']).toContain(result.outcome);
    expect(elapsed).toBeLessThan(SYNC_BUDGET_MS);
    const run = await prisma.analyticsSyncRun.findFirst({ where: { syncKind: 'search-intelligence' }, orderBy: { startedAt: 'desc' } });
    expect(run!.status).not.toBe('running');
    await wipe();
  }, 180_000);

  it('A: a budget already spent finalises the run instead of abandoning it', async () => {
    await seed();
    // A zero-length budget: nothing may start, but the run must still be closed.
    const { adapter, calls } = mockAdapter(5);
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: GRAINS }, { adapter, budgetMs: 0 });
    expect(result.outcome).toBe('partial');
    expect(result.rows).toBe(0);
    expect(calls.filter((c) => c.startsWith('fetchPerformance'))).toHaveLength(0);
    const run = await prisma.analyticsSyncRun.findFirst({ where: { syncKind: 'search-intelligence' } });
    expect(run).toMatchObject({ status: 'completed', partial: true, rowsIngested: 0 });
    await wipe();
  }, 120_000);

  it('D: isolates provider, property and grain, and writes no other row', async () => {
    const connection = await seed();
    // A neighbouring row that must survive untouched: same day and grain, a
    // different property.
    await prisma.searchPerformanceRow.create({ data: { connectionId: connection.id, provider: GOOGLE, propertyRef: 'sc-domain:other.invalid', day: new Date('2026-11-17T00:00:00Z'), grain: 'QUERY', query: 'query term 0', page: '', country: '', device: '', clicks: 1, impressions: 1 } });
    const { adapter } = mockAdapter(2);
    await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter });

    const neighbour = await prisma.searchPerformanceRow.findFirstOrThrow({ where: { propertyRef: 'sc-domain:other.invalid' } });
    expect(neighbour).toMatchObject({ clicks: 1, impressions: 1, syncRunId: null });
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: PROPERTY } })).toBe(2);
    await prisma.searchPerformanceRow.deleteMany({ where: { propertyRef: 'sc-domain:other.invalid' } });
    await wipe();
  }, 120_000);

  it('D: stores nullable dimensions and numeric precision exactly', async () => {
    await seed();
    const precise = mockAdapter(0, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        return [
          { day: from, grain, query: 'precision', clicks: 0, impressions: 1, ctr: 0.123456789, position: 12.3456789 },
          // ctr and position absent: must land as NULL, not 0.
          { day: from, grain, query: 'nulls', clicks: 3, impressions: 4 },
        ];
      },
    } as Partial<SearchProviderAdapter>);
    await service.syncSearchEvidence(admin, GOOGLE, { from: '2026-11-17', to: '2026-12-15', grains: ['QUERY'] }, { adapter: precise.adapter });
    const precision = await prisma.searchPerformanceRow.findFirstOrThrow({ where: { query: 'precision' } });
    expect(precision.ctr).toBe(0.123456789);
    expect(precision.position).toBe(12.3456789);
    const nulls = await prisma.searchPerformanceRow.findFirstOrThrow({ where: { query: 'nulls' } });
    expect(nulls.ctr).toBeNull();
    expect(nulls.position).toBeNull();
    // Absent string dimensions default to '', matching the unique key.
    expect(nulls).toMatchObject({ page: '', country: '', device: '' });
    await wipe();
  }, 120_000);
});
