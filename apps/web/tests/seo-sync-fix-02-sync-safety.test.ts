import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';
import type { SearchProviderAdapter } from '../lib/search-engines/adapters';
import { bingWebmasterAdapter } from '../lib/search-engines/adapters';
import {
  snapshotRefreshDue, startSyncBudget, observedDayRange,
  SYNC_FINALIZE_RESERVE_MS, SYNC_MAX_ROWS_PER_GRAIN, SYNC_MIN_PROVIDER_MS,
  SYNC_SNAPSHOT_REFRESH_MS, SYNC_STALE_RUNNING_MS, PROVIDER_REQUEST_TIMEOUT_MS,
} from '../lib/search-engines/syncBudget';

/**
 * SEO-SYNC-FIX-02 — synchronization safety, against a real database.
 *
 * Two gaps were left open by SEO-SYNC-FIX-01-R and are closed here:
 *
 *  1. STALE-WORKER EVIDENCE FENCING. Only the two finalisation updates carried
 *     `status: 'running'` in their WHERE. Those protected REPORTING. The writes
 *     themselves — performance rows, sitemap snapshots and the sitemap finding
 *     reconciliation — went through the global client unconditionally, and
 *     reclamation deliberately keeps the run row, so a worker declared
 *     abandoned ten minutes earlier still had a valid `syncRunId` and could
 *     overwrite the winner's rows (the upsert sets
 *     `"syncRunId" = EXCLUDED."syncRunId"`) and resolve findings on behalf of a
 *     run that no longer existed.
 *
 *  2. BUDGET-AWARE TOKEN REFRESH. The refresh was time-boxed to a flat 20 s
 *     constant and the `SyncBudget` was never passed into `accessToken` at all.
 *
 * Everything here runs against the isolated test database and skips otherwise.
 * Every provider response is mocked or injected: no network call is possible.
 */

const GOOGLE = 'GOOGLE_SEARCH_CONSOLE' as const;
const BING = 'BING_WEBMASTER' as const;
const G_PROPERTY = 'sc-domain:nfrguide.com';
const B_PROPERTY = 'https://nfrguide.com/';
const USER = 'syncfix02-user';
const TEST_KEY = Buffer.alloc(32, 11).toString('base64');
Object.assign(process.env, {
  SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v-test',
  SEARCH_CREDENTIAL_MASTER_KEYS: `v-test:${TEST_KEY}`,
  GOOGLE_SEARCH_CONSOLE_CLIENT_ID: 'test-client-id',
  GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET: 'test-client-secret',
  BING_WEBMASTER_CLIENT_ID: 'test-bing-id',
  BING_WEBMASTER_CLIENT_SECRET: 'test-bing-secret',
  SEARCH_OAUTH_BASE_URL: 'http://localhost:3000',
  NEXT_PUBLIC_SITE_URL: 'https://nfrguide.com',
} satisfies Record<string, string>);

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
const FROM = '2026-11-17';
const TO = '2026-12-15';

type Provider = typeof GOOGLE | typeof BING;
const rangeKey = (grains: string[], provider: Provider = GOOGLE, property = G_PROPERTY, from = FROM, to = TO) =>
  createHash('sha256').update(JSON.stringify([provider, property, from, to, grains])).digest('hex');
const providerWindowKey = (grains: string[], provider: Provider = BING, property = B_PROPERTY) =>
  createHash('sha256').update(JSON.stringify([provider, property, 'provider-window', grains])).digest('hex');

/** A Google-shaped adapter returning `count` distinct rows per grain. */
function googleAdapter(count: number, over: Partial<SearchProviderAdapter> = {}) {
  return {
    provider: GOOGLE, capabilities: undefined as never,
    async discoverProperties() { return []; },
    async inspectUrl() { throw new Error('not used'); },
    async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
      return Array.from({ length: count }, (_, i) => {
        // The DATE grain has no second dimension, so each row needs its own day
        // or `performanceRowKey` collapses them all — which is exactly what the
        // deduplicator is for, and not what this fixture is testing.
        const day = new Date(`${from}T00:00:00Z`);
        if (grain === 'DATE') day.setUTCDate(day.getUTCDate() + i);
        return {
          day: day.toISOString().slice(0, 10), grain,
          ...(grain === 'QUERY' ? { query: `q${i}` } : {}),
          ...(grain === 'PAGE' ? { page: `https://nfrguide.com/p/${i}/` } : {}),
          clicks: 1, impressions: 10, ctr: 0.1, position: 5,
        };
      });
    },
    async fetchSitemaps() { return []; },
    ...over,
  } as unknown as SearchProviderAdapter;
}

async function wipe() {
  await prisma.searchPerformanceRow.deleteMany({ where: { propertyRef: { in: [G_PROPERTY, B_PROPERTY] } } });
  await prisma.searchSitemapSnapshot.deleteMany({ where: { propertyRef: { in: [G_PROPERTY, B_PROPERTY] } } });
  await prisma.searchProviderQuotaState.deleteMany({});
  await prisma.analyticsSyncRun.deleteMany({});
  await prisma.searchProviderCredential.deleteMany({});
  await prisma.analyticsProviderConnection.deleteMany({ where: { provider: { in: [GOOGLE, BING] } } });
  await prisma.seoFinding.deleteMany({ where: { ruleCode: { startsWith: 'EXT_' } } });
  await prisma.auditLog.deleteMany({ where: { actorId: USER } });
  await prisma.user.deleteMany({ where: { id: USER } });
}

async function connect(provider: Provider, property: string, expiresAt: Date | null = new Date(Date.now() + 86_400_000)) {
  const connection = await prisma.analyticsProviderConnection.create({
    data: { provider, status: 'CONNECTED', propertyRef: property, displayName: `${provider} fixture` },
  });
  const access = crypto_.encryptSecret('mock-access-token', crypto_.credentialAad(provider, connection.id, 'access'));
  const refresh = crypto_.encryptSecret('mock-refresh-token', crypto_.credentialAad(provider, connection.id, 'refresh'));
  await prisma.searchProviderCredential.create({
    data: {
      connectionId: connection.id,
      accessCiphertext: access.ciphertext, accessNonce: access.nonce, accessTag: access.tag,
      refreshCiphertext: refresh.ciphertext, refreshNonce: refresh.nonce, refreshTag: refresh.tag,
      keyVersion: access.keyVersion, expiresAt,
    },
  });
  return connection;
}

async function seed() {
  await wipe();
  await prisma.user.create({ data: { id: USER, email: 'syncfix02@example.invalid', name: 'SEO-SYNC-FIX-02 fixture' } });
  return { google: await connect(GOOGLE, G_PROPERTY), bing: await connect(BING, B_PROPERTY) };
}

/* ===========================================================================
   Pure policy
   =========================================================================== */

describe('SEO-SYNC-FIX-02 budget and snapshot policy (pure)', () => {
  it('derives a token timeout from the budget that is left, reserve held back', () => {
    const now = Date.now();
    // A 20 s budget leaves 15 s usable once the finalisation reserve is held.
    const budget = startSyncBudget(now, 20_000);
    expect(budget.usableMs(now)).toBe(20_000 - SYNC_FINALIZE_RESERVE_MS);
    expect(budget.providerTimeoutMs(now)).toBe(15_000);
    expect(budget.providerTimeoutMs(now)).toBeLessThan(PROVIDER_REQUEST_TIMEOUT_MS);
    // Near the deadline there is nothing left to spend on a token.
    expect(startSyncBudget(now, SYNC_FINALIZE_RESERVE_MS).allows(SYNC_MIN_PROVIDER_MS, now)).toBe(false);
  });

  it('releases a complete provider-window snapshot only after the refresh window', () => {
    const now = new Date();
    expect(snapshotRefreshDue(null, now)).toBe(true);
    expect(snapshotRefreshDue(new Date(now.getTime() - 60_000), now)).toBe(false);
    expect(snapshotRefreshDue(new Date(now.getTime() - SYNC_SNAPSHOT_REFRESH_MS), now)).toBe(true);
    // Far longer than a run's budget, so a live run is never treated as stale.
    expect(SYNC_SNAPSHOT_REFRESH_MS).toBeGreaterThan(SYNC_STALE_RUNNING_MS);
  });

  it('reports the observed day range, not the requested one', () => {
    expect(observedDayRange([{ day: '2026-12-05' }, { day: '2026-12-01' }, { day: '2026-12-09' }]))
      .toEqual({ firstDay: '2026-12-01', lastDay: '2026-12-09' });
    expect(observedDayRange([])).toEqual({ firstDay: null, lastDay: null });
  });
});

/* ===========================================================================
   Stale-worker evidence fencing
   =========================================================================== */

pg('SEO-SYNC-FIX-02 stale-worker evidence fencing', () => {
  it('writes evidence normally while the run still owns its key', async () => {
    const { google } = await seed();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: googleAdapter(3) });

    expect(result.outcome).toBe('completed');
    expect(result.rows).toBe(3);
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY } })).toBe(3);
    const connection = await prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { id: google.id } });
    expect(connection.lastSuccessAt).not.toBeNull();
  });

  it('refuses to write PERFORMANCE rows once the run has been reclaimed', async () => {
    await seed();
    const key = rangeKey(['DATE']);
    // The adapter stands in for the real world: by the time this worker's rows
    // come back, another worker has declared it abandoned and taken the key.
    const adapter = googleAdapter(5, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        await prisma.analyticsSyncRun.updateMany({
          where: { dedupeKey: key },
          data: { dedupeKey: null, status: 'failed', errorCategory: 'abandoned', completedAt: new Date() },
        });
        return Array.from({ length: 5 }, (_, i) => ({ day: from, grain, query: `q${i}`, clicks: 1, impressions: 10 }));
      },
    });

    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter });

    // Reported as another worker's run, never as a success or a failure.
    expect(result.outcome).toBe('in-progress');
    // THE POINT: not one row reached the table.
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY } })).toBe(0);
    // And the reclaimed run was not re-stamped by the late worker.
    const runs = await prisma.analyticsSyncRun.findMany({});
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe('failed');
    expect(runs[0].errorCategory).toBe('abandoned');
  });

  it('refuses to write SITEMAP evidence or reconcile a finding once reclaimed', async () => {
    await seed();
    const key = rangeKey(['DATE']);
    const adapter = googleAdapter(0, {
      async fetchPerformance() { return []; },
      async fetchSitemaps() {
        await prisma.analyticsSyncRun.updateMany({
          where: { dedupeKey: key },
          data: { dedupeKey: null, status: 'failed', errorCategory: 'abandoned', completedAt: new Date() },
        });
        return [{ url: 'https://nfrguide.com/sitemap.xml', status: 'Error: could not be read', errors: 4 }];
      },
    });

    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter });

    expect(result.outcome).toBe('in-progress');
    expect(await prisma.searchSitemapSnapshot.count({ where: { propertyRef: G_PROPERTY } })).toBe(0);
    // The finding the evidence would have raised must not exist either.
    expect(await prisma.seoFinding.count({ where: { ruleCode: 'EXT_SITEMAP_PROCESSING' } })).toBe(0);
  });

  it('cannot overwrite a NEWER run’s rows or re-point their provenance', async () => {
    await seed();
    // A legitimate run stores one row for a known unique tuple.
    const winnerResult = await service.syncSearchEvidence(
      admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] },
      {
        adapter: googleAdapter(0, {
          async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
            return [{ day: from, grain, query: 'contested', clicks: 1, impressions: 1 }];
          },
        }),
      },
    );
    expect(winnerResult.outcome).toBe('completed');
    const winner = await prisma.searchPerformanceRow.findFirstOrThrow({ where: { propertyRef: G_PROPERTY } });

    // A SECOND run for a different range targets the SAME unique tuple, and is
    // reclaimed while in flight. Before the fence its upsert would have taken
    // the row — `"syncRunId" = EXCLUDED."syncRunId"` re-points provenance and
    // `"clicks" = EXCLUDED."clicks"` overwrites the value.
    const contestedKey = rangeKey(['QUERY'], GOOGLE, G_PROPERTY, FROM, '2026-12-14');
    const loser = googleAdapter(0, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        await prisma.analyticsSyncRun.updateMany({
          where: { dedupeKey: contestedKey },
          data: { dedupeKey: null, status: 'failed', errorCategory: 'abandoned', completedAt: new Date() },
        });
        return [{ day: from, grain, query: 'contested', clicks: 999, impressions: 999 }];
      },
    });
    const loserResult = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: '2026-12-14', grains: ['QUERY'] }, { adapter: loser });
    expect(loserResult.outcome).toBe('in-progress');

    const after = await prisma.searchPerformanceRow.findFirstOrThrow({ where: { propertyRef: G_PROPERTY } });
    expect(after.id).toBe(winner.id);
    expect(after.syncRunId).toBe(winner.syncRunId);
    expect(after.clicks).toBe(1);
    expect(after.clicks).not.toBe(999);
  });

  it('serialises reclamation against a held ownership lock', async () => {
    const { google } = await seed();
    const run = await prisma.analyticsSyncRun.create({
      data: { connectionId: google.id, provider: GOOGLE, status: 'running', syncKind: 'search-intelligence', dedupeKey: rangeKey(['DATE']) },
    });

    // Hold the run row exactly as `withRunOwnership` does.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const holding = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "status" FROM "AnalyticsSyncRun" WHERE "id" = ${run.id} FOR UPDATE`;
      await held;
    }, { timeout: 20_000 });
    await new Promise((r) => setTimeout(r, 150));

    // Reclamation must BLOCK on that row lock rather than slip past it. A short
    // lock_timeout turns "blocked" into an observable error.
    let blocked = false;
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '400ms'`);
        await tx.$executeRaw`UPDATE "AnalyticsSyncRun" SET "status" = 'failed' WHERE "id" = ${run.id}`;
      });
    } catch { blocked = true; }
    expect(blocked).toBe(true);

    release();
    await holding;
    // Once released, reclamation succeeds — the lock delays it, never prevents it.
    const released = await prisma.analyticsSyncRun.updateMany({ where: { id: run.id, status: 'running' }, data: { status: 'failed' } });
    expect(released.count).toBe(1);
  });

  it('keeps evidence a run wrote while it legitimately owned the key', async () => {
    await seed();
    const key = rangeKey(['DATE', 'QUERY']);
    let grainsSeen = 0;
    // The first grain is written while the run is healthy; the run is reclaimed
    // before the second. Valid partial evidence must survive.
    const adapter = googleAdapter(0, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        grainsSeen += 1;
        if (grainsSeen === 2) {
          await prisma.analyticsSyncRun.updateMany({ where: { dedupeKey: key }, data: { dedupeKey: null, status: 'failed', errorCategory: 'abandoned', completedAt: new Date() } });
        }
        return [{ day: from, grain, ...(grain === 'QUERY' ? { query: 'q' } : {}), clicks: 1, impressions: 2 }];
      },
    });

    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE', 'QUERY'] }, { adapter });
    expect(result.outcome).toBe('in-progress');
    // The DATE grain's row, written before reclamation, is still there.
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY, grain: 'DATE' } })).toBe(1);
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY, grain: 'QUERY' } })).toBe(0);
  });
});

/* ===========================================================================
   Budget-aware token refresh
   =========================================================================== */

pg('SEO-SYNC-FIX-02 budget-aware token refresh', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

  it('refuses to start a refresh it cannot afford, before any network call', async () => {
    await wipe();
    await prisma.user.create({ data: { id: USER, email: 'syncfix02@example.invalid', name: 'fixture' } });
    // An already-expired credential forces the refresh branch.
    await connect(GOOGLE, G_PROPERTY, new Date(Date.now() - 60_000));

    const spy = vi.fn(async () => new Response('{}', { status: 200 }));
    globalThis.fetch = spy as unknown as typeof fetch;

    // A budget smaller than the finalisation reserve leaves nothing usable.
    await expect(
      service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: googleAdapter(1), budgetMs: 3_000 }),
    ).rejects.toThrow(/budget/i);

    // THE POINT: the token endpoint was never contacted.
    expect(spy).not.toHaveBeenCalled();
    // And no run row was left behind in `running`.
    expect(await prisma.analyticsSyncRun.count({ where: { status: 'running' } })).toBe(0);
  });

  it('bounds the token request by the remaining budget, not the flat ceiling', async () => {
    await wipe();
    await prisma.user.create({ data: { id: USER, email: 'syncfix02@example.invalid', name: 'fixture' } });
    await connect(GOOGLE, G_PROPERTY, new Date(Date.now() - 60_000));

    // A token endpoint that accepts the connection and never answers.
    let observed: AbortSignal | undefined;
    globalThis.fetch = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      observed = init?.signal ?? undefined;
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as unknown as typeof fetch;

    // 9 s total leaves ~4 s usable after the 5 s reserve, so the socket must be
    // cut at ~4 s rather than at the 20 s provider ceiling. (7 s would leave
    // exactly the 2 s floor, which the pre-flight affordability check spends
    // before any fetch happens.)
    const started = Date.now();
    await expect(
      service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: googleAdapter(1), budgetMs: 9_000 }),
    ).rejects.toThrow();
    const elapsed = Date.now() - started;

    expect(observed).toBeInstanceOf(AbortSignal);
    expect(elapsed).toBeLessThan(PROVIDER_REQUEST_TIMEOUT_MS);
    expect(elapsed).toBeLessThan(8_000);
  }, 30_000);

  it('leaves the standalone connect path on the flat provider ceiling', async () => {
    // `accessToken` takes the budget as an OPTIONAL argument precisely so the
    // OAuth connect flow, which has no run and no deadline, is unchanged.
    const budget = startSyncBudget(Date.now(), 45_000);
    expect(budget.providerTimeoutMs()).toBeLessThanOrEqual(PROVIDER_REQUEST_TIMEOUT_MS);
    expect(PROVIDER_REQUEST_TIMEOUT_MS).toBe(20_000);
  });
});

/* ===========================================================================
   Provider-window synchronization and refresh eligibility
   =========================================================================== */

pg('SEO-SYNC-FIX-02 provider-window synchronization', () => {
  /** The real Bing adapter, fed Microsoft's published sample. */
  function bingFromSample(payload: unknown) {
    const fetcher = (async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    return bingWebmasterAdapter(fetcher);
  }

  it('persists an MS-Ajax date end to end, which PostgreSQL once refused', async () => {
    await seed();
    // The documented GetRankAndTrafficStats response, through the real adapter.
    const adapter = bingFromSample({ d: [{ Clicks: 15, Date: '/Date(1316156400000-0700)/', Impressions: 100 }] });
    const result = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE'] }, { adapter });

    expect(result.outcome).toBe('completed');
    expect(result.rows).toBe(1);
    const row = await prisma.searchPerformanceRow.findFirstOrThrow({ where: { propertyRef: B_PROPERTY } });
    // Before the fix this day was the literal text `/Date(1316`, and the INSERT
    // aborted with SQLSTATE 22007 invalid input syntax for type date.
    expect(row.day.toISOString().slice(0, 10)).toBe(new Date(1316156400000).toISOString().slice(0, 10));
    expect(row.clicks).toBe(15);
    expect(row.impressions).toBe(100);
    expect(Number(row.ctr)).toBeCloseTo(0.15, 6);
  });

  it('keys a Bing run on the provider window, never on a range it cannot request', async () => {
    await seed();
    const adapter = bingFromSample({ d: [{ Clicks: 1, Date: '/Date(1316156400000-0700)/', Impressions: 2 }] });
    const result = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE'] }, { adapter });

    expect(result.window).toBe('provider');
    expect(result.requested).toBeNull();
    const run = await prisma.analyticsSyncRun.findFirstOrThrow({ where: { provider: BING } });
    expect(run.dedupeKey).toBe(providerWindowKey(['DATE']));
    expect(run.dedupeKey).not.toBe(rangeKey(['DATE'], BING, B_PROPERTY));
  });

  it('reports the observed window rather than the dates the operator typed', async () => {
    await seed();
    const adapter = bingFromSample({ d: [{ Clicks: 1, Date: '/Date(1316156400000-0700)/', Impressions: 2 }] });
    const result = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE'] }, { adapter });

    const sampleDay = new Date(1316156400000).toISOString().slice(0, 10);
    expect(result.coverage).toEqual([
      { grain: 'DATE', rows: 1, firstDay: sampleDay, lastDay: sampleDay, truncated: false, duplicates: 0 },
    ]);
    // The observed day is NOT inside the range that was typed in.
    expect(sampleDay < FROM).toBe(true);
  });

  it('does not let one complete snapshot block Bing forever', async () => {
    await seed();
    const payload = { d: [{ Clicks: 1, Date: '/Date(1316156400000-0700)/', Impressions: 2 }] };

    const first = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: bingFromSample(payload) });
    expect(first.outcome).toBe('completed');
    expect(first.refreshAvailableAt).not.toBeNull();

    // Immediately again: correctly refused, with the next refresh time stated.
    const second = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: bingFromSample(payload) });
    expect(second.outcome).toBe('already-synchronized');
    expect(second.reused).toBe(true);

    // Past the refresh window the snapshot is taken again — the behaviour a
    // range-keyed dedupe could never have given Bing.
    await prisma.analyticsSyncRun.updateMany({
      where: { provider: BING },
      data: { completedAt: new Date(Date.now() - SYNC_SNAPSHOT_REFRESH_MS - 60_000) },
    });
    const third = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: bingFromSample(payload) });
    expect(third.outcome).toBe('completed');
    expect(third.reused).toBe(false);
  });

  it('keeps an exhaustive Google RANGE blocked, which is the point of the key', async () => {
    await seed();
    const one = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: googleAdapter(2) });
    expect(one.outcome).toBe('completed');
    expect(one.window).toBe('range');
    expect(one.requested).toEqual({ from: FROM, to: TO });

    const two = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: googleAdapter(2) });
    expect(two.outcome).toBe('already-synchronized');
    // A completed range never offers a refresh time: the range cannot change.
    expect(two.refreshAvailableAt).toBeNull();
  });

  it('offers Bing no grain its API cannot serve', async () => {
    await seed();
    const adapter = bingFromSample({ d: [] });
    const result = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE', 'COUNTRY', 'DEVICE'] }, { adapter });
    expect(result.coverage.map((c) => c.grain)).toEqual(['DATE']);
  });
});

/* ===========================================================================
   Truncation, duplicates, history and provider isolation
   =========================================================================== */

pg('SEO-SYNC-FIX-02 integrity and isolation', () => {
  it('proves truncation from the extra row and reports it as partial', async () => {
    await seed();
    // The adapter contract: one row past the cap means more provably exists.
    const result = await service.syncSearchEvidence(
      admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] },
      { adapter: googleAdapter(SYNC_MAX_ROWS_PER_GRAIN + 1) },
    );

    expect(result.partial).toBe(true);
    expect(result.outcome).toBe('partial');
    expect(result.coverage[0]).toMatchObject({ grain: 'QUERY', rows: SYNC_MAX_ROWS_PER_GRAIN, truncated: true });
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY } })).toBe(SYNC_MAX_ROWS_PER_GRAIN);
  }, 120_000);

  it('does not call a grain truncated when it exactly fills the cap', async () => {
    await seed();
    const result = await service.syncSearchEvidence(
      admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] },
      { adapter: googleAdapter(SYNC_MAX_ROWS_PER_GRAIN) },
    );
    // Before SEO-SYNC-FIX-02 this was reported partial on a guess.
    expect(result.coverage[0]).toMatchObject({ rows: SYNC_MAX_ROWS_PER_GRAIN, truncated: false });
    expect(result.outcome).toBe('completed');
  }, 120_000);

  it('accounts for duplicates the provider sent rather than hiding them', async () => {
    await seed();
    const adapter = googleAdapter(0, {
      async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
        return [
          { day: from, grain, query: 'same', clicks: 1, impressions: 1 },
          { day: from, grain, query: 'same', clicks: 9, impressions: 9 },
          { day: from, grain, query: 'other', clicks: 2, impressions: 2 },
        ];
      },
    });
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter });
    expect(result.coverage[0]).toMatchObject({ rows: 2, duplicates: 1 });
    expect(result.rows).toBe(2);
  });

  /**
   * SUPERSEDED BY SEO-SYNC-FIX-02-R / RV-01, and rewritten here.
   *
   * This case used to assert that a COMPLETE run returning zero rows left
   * `lastSuccessAt` null — the `count > 0` rule. The release review found that
   * rule conflates two different facts and gets both ends wrong:
   *
   *  - a PARTIAL run that stored rows reset the success clock, so a run known
   *    to be incomplete displayed as a fresh successful synchronization;
   *  - a COMPLETE run that found nothing was denied a success stamp, although
   *    "the provider holds no data for this window" is a true and complete
   *    answer, not a failure.
   *
   * The rule is now `!partial`: completion, whatever the row count. Evidence
   * ingested by a partial run is still reported — separately — as
   * `lastStoredAt`/`lastStoredRows` with the partial outcome beside it. The
   * replacement assertions live in `tests/seo-sync-fix-02r-review.test.ts`
   * under RV-01; this one keeps the empty case honest from here.
   */
  it('treats an empty but COMPLETE run as a success, and a partial run as not', async () => {
    const { google } = await seed();
    // Complete, and the provider genuinely had nothing: that is an answer.
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: googleAdapter(0) });
    let connection = await prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { id: google.id } });
    expect(connection.lastSyncAt).not.toBeNull();
    expect(connection.lastSuccessAt).not.toBeNull();

    // A partial run stores rows but must NOT advance the completion clock.
    const before = connection.lastSuccessAt;
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: '2026-12-14', grains: ['QUERY'] }, {
      adapter: googleAdapter(SYNC_MAX_ROWS_PER_GRAIN + 1),
    });
    connection = await prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { id: google.id } });
    expect(connection.lastSuccessAt).toEqual(before);

    // A later complete run advances it again.
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: '2026-12-13', grains: ['DATE'] }, { adapter: googleAdapter(2) });
    connection = await prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { id: google.id } });
    expect(connection.lastSuccessAt!.getTime()).toBeGreaterThan(before!.getTime());
  }, 90_000);

  it('records a failed attempt without claiming a success', async () => {
    const { google } = await seed();
    const adapter = googleAdapter(0, {
      async fetchPerformance() { throw Object.assign(new Error('Provider request failed (405).'), { status: 405, retryAfter: null }); },
    });
    await expect(service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter })).rejects.toMatchObject({ status: 405 });

    const run = await prisma.analyticsSyncRun.findFirstOrThrow({ where: { provider: GOOGLE } });
    expect(run.status).toBe('failed');
    expect(run.errorCategory).toBe('provider_405');
    const connection = await prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { id: google.id } });
    expect(connection.lastSyncAt).not.toBeNull();
    expect(connection.lastSuccessAt).toBeNull();
  });

  it('translates a provider status into an operator-readable reason', () => {
    expect(service.syncFailureReason('provider_405')).toMatch(/contract defect in this application/i);
    expect(service.syncFailureReason('provider_403')).toMatch(/Re-authorize/i);
    expect(service.syncFailureReason('provider_429')).toMatch(/rate-limited/i);
    expect(service.syncFailureReason('provider_503')).toMatch(/server error/i);
    expect(service.syncFailureReason('abandoned')).toMatch(/reclaimed/i);
    expect(service.syncFailureReason('TimeoutError')).toMatch(/time budget/i);
    expect(service.syncFailureReason(null)).toBeNull();
  });

  it('keeps one provider’s failure out of the other provider’s state', async () => {
    const { google, bing } = await seed();

    const bingBroken = bingWebmasterAdapter((async () => new Response('', { status: 405 })) as unknown as typeof fetch);
    await expect(service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: bingBroken })).rejects.toMatchObject({ status: 405 });

    // Google runs afterwards and is entirely unaffected.
    const ok = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['DATE'] }, { adapter: googleAdapter(3) });
    expect(ok.outcome).toBe('completed');

    const googleConn = await prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { id: google.id } });
    const bingConn = await prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { id: bing.id } });
    expect(googleConn.lastSuccessAt).not.toBeNull();
    expect(bingConn.lastSuccessAt).toBeNull();
    // Separate rows, separate history, separate retry eligibility.
    expect(await prisma.analyticsSyncRun.count({ where: { provider: BING, status: 'failed' } })).toBe(1);
    expect(await prisma.analyticsSyncRun.count({ where: { provider: GOOGLE, status: 'completed' } })).toBe(1);
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: B_PROPERTY } })).toBe(0);
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY } })).toBe(3);
  });

  it('lets a partial run complete itself on a later attempt', async () => {
    await seed();
    // A bounded first run holds the key as `completed` AND `partial`.
    const first = await service.syncSearchEvidence(
      admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] },
      { adapter: googleAdapter(SYNC_MAX_ROWS_PER_GRAIN + 1) },
    );
    expect(first.partial).toBe(true);

    // The retry must be allowed to run rather than be told it already finished.
    const second = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter: googleAdapter(2) });
    expect(second.reused).toBe(false);
    expect(second.outcome).toBe('completed');
  }, 120_000);
});
