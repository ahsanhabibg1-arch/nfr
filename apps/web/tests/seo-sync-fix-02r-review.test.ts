import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';
import type { SearchProviderAdapter } from '../lib/search-engines/adapters';
import {
  SYNC_MAX_ROWS_PER_GRAIN, SYNC_SNAPSHOT_REFRESH_MS, SYNC_FINALIZE_RESERVE_MS,
  startSyncBudget, snapshotRefreshDue, dedupePerformanceRows,
} from '../lib/search-engines/syncBudget';

/**
 * SEO-SYNC-FIX-02-R — the six focused release-acceptance findings.
 *
 * Each `describe` below is one finding. Every provider response is injected;
 * no network call is possible, and every persistence assertion runs against the
 * isolated local test database (never production).
 */

const GOOGLE = 'GOOGLE_SEARCH_CONSOLE' as const;
const BING = 'BING_WEBMASTER' as const;
type Provider = typeof GOOGLE | typeof BING;
const G_PROPERTY = 'sc-domain:rv-nfrguide.com';
const B_PROPERTY = 'https://rv-nfrguide.com/';
const USER = 'syncfix02r-user';
const TEST_KEY = Buffer.alloc(32, 19).toString('base64');
Object.assign(process.env, {
  SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v-test',
  SEARCH_CREDENTIAL_MASTER_KEYS: `v-test:${TEST_KEY}`,
  GOOGLE_SEARCH_CONSOLE_CLIENT_ID: 'test-client-id',
  GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET: 'test-client-secret',
  BING_WEBMASTER_CLIENT_ID: 'test-bing-id',
  BING_WEBMASTER_CLIENT_SECRET: 'test-bing-secret',
  SEARCH_OAUTH_BASE_URL: 'http://localhost:3000',
  NEXT_PUBLIC_SITE_URL: 'https://rv-nfrguide.com',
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

const providerWindowKey = (grains: string[], provider: Provider = BING, property = B_PROPERTY) =>
  createHash('sha256').update(JSON.stringify([provider, property, 'provider-window', grains])).digest('hex');

/**
 * A Google-shaped adapter returning exactly the rows it is given.
 *
 * `rowsFor` receives the grain and the requested cap, so a test can hand back
 * a response that is deliberately cap + 1 RAW rows containing duplicates.
 */
function adapterReturning(rowsFor: (grain: string, cap: number) => Record<string, unknown>[], provider: Provider = GOOGLE) {
  return {
    provider, capabilities: undefined as never,
    async discoverProperties() { return []; },
    async inspectUrl() { throw new Error('not used'); },
    async fetchPerformance(_t: string, _p: string, _from: string, _to: string, grain: string, bounds?: { maxRows?: number }) {
      return rowsFor(grain, bounds?.maxRows ?? SYNC_MAX_ROWS_PER_GRAIN);
    },
    async fetchSitemaps() { return []; },
  } as unknown as SearchProviderAdapter;
}

/** `count` distinct QUERY rows on one day. */
const distinctRows = (count: number, day = FROM) =>
  Array.from({ length: count }, (_, i) => ({ day, grain: 'QUERY', query: `q${i}`, clicks: 1, impressions: 10, ctr: 0.1, position: 5 }));

async function wipe() {
  await prisma.searchPerformanceRow.deleteMany({ where: { propertyRef: { in: [G_PROPERTY, B_PROPERTY] } } });
  await prisma.searchSitemapSnapshot.deleteMany({ where: { propertyRef: { in: [G_PROPERTY, B_PROPERTY] } } });
  await prisma.searchProviderQuotaState.deleteMany({});
  await prisma.analyticsSyncRun.deleteMany({});
  await prisma.searchProviderCredential.deleteMany({});
  await prisma.analyticsProviderConnection.deleteMany({ where: { provider: { in: [GOOGLE, BING] } } });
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
  await prisma.user.create({ data: { id: USER, email: 'syncfix02r@example.invalid', name: 'SEO-SYNC-FIX-02-R fixture' } });
  return { google: await connect(GOOGLE, G_PROPERTY), bing: await connect(BING, B_PROPERTY) };
}

const connectionOf = (provider: Provider) =>
  prisma.analyticsProviderConnection.findUniqueOrThrow({ where: { provider }, select: { lastSyncAt: true, lastSuccessAt: true, lastHealthAt: true } });

/* ===========================================================================
   RV-01 — synchronization success semantics
   =========================================================================== */

pg('RV-01 synchronization success semantics', () => {
  it('a PARTIAL run that stored rows does NOT stamp the success clock', async () => {
    await seed();
    // One grain over the cap: truncation makes the run partial while it still
    // ingests 5,000 rows. Under the old `count > 0` rule this stamped
    // `lastSuccessAt` and the card read as a fresh success.
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning((_g, cap) => distinctRows(cap + 1)),
    });
    expect(result.partial).toBe(true);
    expect(result.outcome).toBe('partial');
    expect(result.rows).toBeGreaterThan(0);

    const connection = await connectionOf(GOOGLE);
    // The ATTEMPT is recorded...
    expect(connection.lastSyncAt).not.toBeNull();
    // ...but the completion clock is untouched, because nothing completed.
    expect(connection.lastSuccessAt).toBeNull();
  }, 60_000);

  it('a run that completed in full and found NO rows IS a success', async () => {
    await seed();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => []),
    });
    expect(result.outcome).toBe('completed');
    expect(result.partial).toBe(false);
    expect(result.rows).toBe(0);

    const connection = await connectionOf(GOOGLE);
    // An empty window is an ANSWER. The old rule denied this run a success
    // stamp purely because it stored nothing.
    expect(connection.lastSuccessAt).not.toBeNull();
    expect(connection.lastSyncAt).not.toBeNull();
  }, 60_000);

  it('a complete run with rows stamps the success clock', async () => {
    await seed();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => distinctRows(5)),
    });
    expect(result.outcome).toBe('completed');
    expect((await connectionOf(GOOGLE)).lastSuccessAt).not.toBeNull();
  }, 60_000);

  it('history distinguishes empty-but-complete from partial from failed', async () => {
    await seed();
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter: adapterReturning(() => []) });
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: '2026-12-14', grains: ['QUERY'] }, {
      adapter: adapterReturning((_g, cap) => distinctRows(cap + 1)),
    });
    const runs = await prisma.analyticsSyncRun.findMany({ where: { provider: GOOGLE }, orderBy: { startedAt: 'asc' }, select: { status: true, partial: true, rowsIngested: true } });
    expect(runs).toEqual([
      { status: 'completed', partial: false, rowsIngested: 0 },
      { status: 'completed', partial: true, rowsIngested: SYNC_MAX_ROWS_PER_GRAIN },
    ]);
  }, 90_000);

  it('URL inspection does not pose as a successful synchronization', async () => {
    const source = await import('node:fs/promises').then((fs) => fs.readFile('lib/cms/searchEngineIntelligenceService.ts', 'utf8'));
    const inspect = source.slice(source.indexOf('export async function inspectSearchUrls'), source.indexOf('async function persistPerformanceChunk'));
    // Inspection proves connectivity, so it touches the HEALTH clock only.
    expect(inspect).toContain('lastHealthAt');
    expect(inspect).not.toContain('lastSuccessAt:');
    expect(inspect).not.toContain('lastSyncAt:');
  });
});

/* ===========================================================================
   RV-02 — truncation and pagination integrity
   =========================================================================== */

describe('RV-02 truncation detection (pure)', () => {
  it('deduplication can collapse cap + 1 raw rows to exactly the cap', () => {
    // This is the shape that defeated the unique-only rule: the provider filled
    // a cap + 1 request, but two of those rows shared the unique tuple.
    const raw = [...distinctRows(SYNC_MAX_ROWS_PER_GRAIN), distinctRows(1)[0]];
    expect(raw.length).toBe(SYNC_MAX_ROWS_PER_GRAIN + 1);
    expect(dedupePerformanceRows(raw).length).toBe(SYNC_MAX_ROWS_PER_GRAIN);
    // Unique alone says "complete"; raw says "the provider holds more".
    expect(dedupePerformanceRows(raw).length > SYNC_MAX_ROWS_PER_GRAIN).toBe(false);
    expect(raw.length > SYNC_MAX_ROWS_PER_GRAIN).toBe(true);
  });
});

pg('RV-02 truncation and pagination integrity', () => {
  it('cap + 1 RAW rows that deduplicate to the cap are still reported truncated', async () => {
    await seed();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      // cap + 1 raw rows, one of which is a duplicate of another.
      adapter: adapterReturning((_g, cap) => [...distinctRows(cap), distinctRows(1)[0]]),
    });
    const grain = result.coverage.find((c) => c.grain === 'QUERY')!;
    // THE REGRESSION: deduplication must not hide provider truncation.
    expect(grain.truncated).toBe(true);
    expect(grain.duplicates).toBe(1);
    expect(result.partial).toBe(true);
    expect(result.outcome).toBe('partial');
    // And the bounded write is still bounded.
    expect(grain.rows).toBeLessThanOrEqual(SYNC_MAX_ROWS_PER_GRAIN);
    expect((await connectionOf(GOOGLE)).lastSuccessAt).toBeNull();
  }, 60_000);

  it('a response of exactly the cap, with no duplicates, is complete', async () => {
    await seed();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning((_g, cap) => distinctRows(cap)),
    });
    const grain = result.coverage.find((c) => c.grain === 'QUERY')!;
    expect(grain.truncated).toBe(false);
    expect(grain.duplicates).toBe(0);
    expect(grain.rows).toBe(SYNC_MAX_ROWS_PER_GRAIN);
    expect(result.outcome).toBe('completed');
  }, 90_000);

  it('a response below the cap is complete and stores every row', async () => {
    await seed();
    const result = await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => distinctRows(12)),
    });
    expect(result.coverage[0].truncated).toBe(false);
    expect(result.coverage[0].rows).toBe(12);
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY } })).toBe(12);
  }, 60_000);

  it('the adapter is asked for one row MORE than the cap, which is what proves truncation', async () => {
    await seed();
    const asked: number[] = [];
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning((_g, cap) => { asked.push(cap); return distinctRows(3); }),
    });
    // The SERVICE passes the cap; the adapter is the party that adds the +1 (see
    // `GOOGLE_MAX_ROW_LIMIT` handling in adapters.ts, asserted in the contract
    // suite). A double that ignores `maxRows` cannot produce the proof, which is
    // why this value is pinned here.
    expect(asked).toEqual([SYNC_MAX_ROWS_PER_GRAIN]);
  }, 60_000);
});

/* ===========================================================================
   RV-04 — Google reporting date semantics
   =========================================================================== */

pg('RV-04 Google reporting date semantics', () => {
  it('stores the provider calendar day unchanged, whatever the session timezone', async () => {
    await seed();
    const days = ['2026-12-01', '2026-12-02', '2026-12-31', '2027-01-01'];
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => days.map((day, i) => ({ day, grain: 'QUERY', query: `q${i}`, clicks: 1, impressions: 10, ctr: 0.1, position: 5 }))),
    });

    // Read back under a US timezone — the condition that corrupted the write.
    // `'...T00:00:00Z'::timestamptz::date` yields 2026-11-30 for 2026-12-01 when
    // the session is America/Chicago; a direct `::date` cast does not.
    const read = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL TimeZone='America/Chicago'`);
      return tx.$queryRawUnsafe<{ day: Date }[]>(
        `SELECT "day" FROM "SearchPerformanceRow" WHERE "propertyRef" = $1 ORDER BY "day" ASC`, G_PROPERTY,
      );
    });
    expect(read.map((r) => r.day.toISOString().slice(0, 10))).toEqual(days);
  }, 60_000);

  it('the write cast is timezone-independent, unlike the one it replaced', async () => {
    // Proves the defect and the fix side by side, in the database itself.
    const probe = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL TimeZone='America/Chicago'`);
      return tx.$queryRawUnsafe<{ old_cast: Date; new_cast: Date }[]>(
        `SELECT '2026-12-01T00:00:00Z'::timestamptz::date AS old_cast, '2026-12-01'::date AS new_cast`,
      );
    });
    expect(probe[0].old_cast.toISOString().slice(0, 10)).toBe('2026-11-30');
    expect(probe[0].new_cast.toISOString().slice(0, 10)).toBe('2026-12-01');
  });

  it('round-trips the day as a date-only label, never a localised instant', async () => {
    await seed();
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => distinctRows(1, '2026-12-01')),
    });
    const row = await prisma.searchPerformanceRow.findFirstOrThrow({ where: { propertyRef: G_PROPERTY }, select: { day: true } });
    // Prisma maps `@db.Date` to midnight UTC, so slicing the ISO string is the
    // identity transform the workspace relies on.
    expect(row.day.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(row.day.toISOString().slice(0, 10)).toBe('2026-12-01');
  }, 60_000);

  it('the workspace renders reporting days as bare labels and timestamps as UTC', async () => {
    const source = await import('node:fs/promises').then((fs) => fs.readFile('views/admin/SearchEnginesWorkspace.tsx', 'utf8'));
    // `fmt` is the only timestamp formatter and it is explicit about the zone.
    expect(source).toContain('UTC');
    // Day values are interpolated raw — no toLocaleDateString anywhere, which is
    // what would re-shift a date-only label back into the viewer's timezone.
    expect(source).not.toContain('toLocaleDateString');
    expect(source).toContain('{grain.firstDay}');
    expect(source).toContain('reporting days');
  });
});

/* ===========================================================================
   RV-05 — Bing snapshot refresh eligibility
   =========================================================================== */

describe('RV-05 snapshot refresh policy (pure)', () => {
  it('a completed snapshot releases its claim once the refresh window passes', () => {
    const now = new Date();
    expect(snapshotRefreshDue(new Date(now.getTime() - SYNC_SNAPSHOT_REFRESH_MS + 1_000), now)).toBe(false);
    expect(snapshotRefreshDue(new Date(now.getTime() - SYNC_SNAPSHOT_REFRESH_MS), now)).toBe(true);
    expect(snapshotRefreshDue(null, now)).toBe(true);
  });
});

pg('RV-05 Bing snapshot refresh eligibility', () => {
  const bingAdapter = (rows: number) => adapterReturning(() => Array.from({ length: rows }, (_, i) => ({
    day: '2026-12-01', grain: 'QUERY', query: `bq${i}`, clicks: 1, impressions: 10, position: 3,
  })), BING);

  it('a completed snapshot deduplicates a second immediate attempt without re-requesting', async () => {
    await seed();
    const first = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter: bingAdapter(3) });
    expect(first.outcome).toBe('completed');
    expect(first.window).toBe('provider');

    let calls = 0;
    const second = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => { calls++; return []; }, BING),
    });
    expect(second.outcome).toBe('already-synchronized');
    expect(calls).toBe(0);
    // The card and the gate agree on when the next refresh is due.
    expect(second.refreshAvailableAt).not.toBeNull();
  }, 60_000);

  it('the SAME snapshot becomes eligible again once the refresh window has passed', async () => {
    await seed();
    await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter: bingAdapter(3) });
    const key = providerWindowKey(['QUERY']);
    const before = await prisma.analyticsSyncRun.findUniqueOrThrow({ where: { dedupeKey: key }, select: { id: true } });

    // Age the completed snapshot past the window. THE PROOF that a completed
    // Bing snapshot cannot block future refreshes permanently.
    await prisma.analyticsSyncRun.update({
      where: { id: before.id },
      data: { completedAt: new Date(Date.now() - SYNC_SNAPSHOT_REFRESH_MS - 60_000) },
    });

    let calls = 0;
    const refreshed = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => { calls++; return [{ day: '2026-12-02', grain: 'QUERY', query: 'fresh', clicks: 2, impressions: 20, position: 2 }]; }, BING),
    });
    expect(calls).toBeGreaterThan(0);
    expect(refreshed.reused).toBe(false);
    expect(refreshed.outcome).toBe('completed');
    // A NEW run owns the key; the old one was released, not deleted.
    const owner = await prisma.analyticsSyncRun.findUniqueOrThrow({ where: { dedupeKey: key }, select: { id: true } });
    expect(owner.id).not.toBe(before.id);
    expect(await prisma.analyticsSyncRun.count({ where: { provider: BING } })).toBe(2);
  }, 90_000);

  it('two concurrent refreshes of the same snapshot produce exactly one run', async () => {
    await seed();
    let calls = 0;
    const adapter = adapterReturning(() => { calls++; return [{ day: '2026-12-01', grain: 'QUERY', query: 'c', clicks: 1, impressions: 1, position: 1 }]; }, BING);
    const [a, b] = await Promise.all([
      service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter }),
      service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter }),
    ]);
    // One did the work; the other deferred to it and never claimed success.
    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes).not.toEqual(['completed', 'completed']);
    expect(calls).toBeLessThanOrEqual(1 + 1);
    expect(await prisma.analyticsSyncRun.count({ where: { provider: BING, dedupeKey: { not: null } } })).toBe(1);
  }, 60_000);

  it('a partial provider-window snapshot never blocks its own completion', async () => {
    await seed();
    const partial = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning((_g, cap) => Array.from({ length: cap + 1 }, (_, i) => ({ day: '2026-12-01', grain: 'QUERY', query: `p${i}`, clicks: 1, impressions: 1, position: 1 })), BING),
    });
    expect(partial.partial).toBe(true);

    // Immediately retried — no six-hour wait, because a partial run is unfinished.
    let calls = 0;
    const retry = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => { calls++; return [{ day: '2026-12-01', grain: 'QUERY', query: 'done', clicks: 1, impressions: 1, position: 1 }]; }, BING),
    });
    expect(calls).toBeGreaterThan(0);
    expect(retry.outcome).toBe('completed');
  }, 90_000);

  it('a failed snapshot is immediately retryable', async () => {
    await seed();
    await expect(service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => { throw Object.assign(new Error('Provider request failed (405).'), { status: 405 }); }, BING),
    })).rejects.toThrow(/405/);

    let calls = 0;
    const retry = await service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => { calls++; return []; }, BING),
    });
    expect(calls).toBeGreaterThan(0);
    expect(retry.outcome).toBe('completed');
  }, 60_000);
});

/* ===========================================================================
   RV-06 — OAuth budget enforcement
   =========================================================================== */

describe('RV-06 budget arithmetic (pure)', () => {
  it('usable budget excludes the finalisation reserve at every instant', () => {
    const now = Date.now();
    const budget = startSyncBudget(now, 30_000);
    expect(budget.usableMs(now)).toBe(30_000 - SYNC_FINALIZE_RESERVE_MS);
    // Re-measured LATER — the point of RV-06 — the usable figure shrinks by the
    // time that actually elapsed, so a bound taken after a lock wait is smaller.
    expect(budget.usableMs(now + 10_000)).toBe(20_000 - SYNC_FINALIZE_RESERVE_MS);
    expect(budget.providerTimeoutMs(now + 10_000)).toBe(15_000);
    // The reserve is never lent out, even at the deadline.
    expect(budget.usableMs(now + 30_000)).toBe(0);
    expect(budget.remainingMs(now + 26_000)).toBeLessThanOrEqual(SYNC_FINALIZE_RESERVE_MS);
  });
});

pg('RV-06 OAuth budget enforcement', () => {
  it('recomputes the token bound after the lock, and bounds the lock wait itself', async () => {
    const source = await import('node:fs/promises').then((fs) => fs.readFile('lib/cms/searchEngineIntelligenceService.ts', 'utf8'));
    const fn = source.slice(source.indexOf('async function accessToken'), source.indexOf('export async function disconnectSearchProvider'));
    // Anchored on the STATEMENTS, not the prose: the comment above them names
    // `pg_advisory_xact_lock` too, and matching that gave a false ordering.
    const lockTimeout = fn.indexOf('SET LOCAL lock_timeout');
    const advisory = fn.indexOf('SELECT pg_advisory_xact_lock');
    const recheck = fn.indexOf('budget.allows(SYNC_MIN_PROVIDER_MS)', advisory);
    const tokenBound = fn.indexOf('const tokenTimeoutMs');
    const fetchCall = fn.indexOf('await fetch(endpoint');
    // The wait is capped BEFORE the lock is taken...
    expect(lockTimeout).toBeGreaterThan(-1);
    expect(lockTimeout).toBeLessThan(advisory);
    // ...affordability is re-tested AFTER it...
    expect(recheck).toBeGreaterThan(advisory);
    // ...and the request bound is measured after the lock, just before the call.
    expect(tokenBound).toBeGreaterThan(advisory);
    expect(tokenBound).toBeLessThan(fetchCall);
    // Both transaction bounds come from the budget: `maxWait` for acquisition,
    // `timeout` for execution. Only the latter used to be set.
    expect(fn).toContain('timeout: transactionTimeoutMs, maxWait:');
    expect(fn).toContain('budget ? budget.usableMs() : 20_000');
  });

  it('refuses to start a refresh when the remaining budget cannot afford one', async () => {
    await seed();
    // An already-expired credential forces the refresh path.
    await prisma.searchProviderCredential.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    let fetched = false;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => { fetched = true; throw new Error('must not be reached'); }) as typeof fetch;
    try {
      await expect(service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
        // Budget is entirely consumed by the finalisation reserve.
        budgetMs: SYNC_FINALIZE_RESERVE_MS,
        adapter: adapterReturning(() => []),
      })).rejects.toThrow(/budget/i);
    } finally { globalThis.fetch = original; }
    // No provider request was made at all.
    expect(fetched).toBe(false);
    // And nothing claimed success.
    expect((await connectionOf(GOOGLE)).lastSuccessAt).toBeNull();
  }, 60_000);

  it('bounds a refresh by the budget that is left, not by the flat ceiling', async () => {
    await seed();
    await prisma.searchProviderCredential.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    let observed: number | undefined;
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: { signal?: AbortSignal }) => {
      const started = Date.now();
      await new Promise<void>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { observed = Date.now() - started; reject(new Error('aborted')); });
        setTimeout(resolve, 30_000);
      });
      throw new Error('unreachable');
    }) as unknown as typeof fetch;
    try {
      await expect(service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, {
        budgetMs: 9_000,
        adapter: adapterReturning(() => []),
      })).rejects.toThrow();
    } finally { globalThis.fetch = original; }
    expect(observed).toBeDefined();
    // Well inside the flat 20 s ceiling the old code would have used.
    expect(observed!).toBeLessThan(8_000);
  }, 60_000);

  it('a standalone connection refresh is still unbounded by any sync budget', async () => {
    const source = await import('node:fs/promises').then((fs) => fs.readFile('lib/cms/searchEngineIntelligenceService.ts', 'utf8'));
    // `budget` is OPTIONAL, so the OAuth connect and inspection paths behave
    // exactly as before; only synchronization passes one.
    expect(source).toContain('accessToken(provider: SearchProvider, budget?: SyncBudget)');
    expect(source).toContain('accessToken(provider, budget)');
  });
});

/* ===========================================================================
   Provider isolation, re-asserted after the semantic change
   =========================================================================== */

pg('RV cross-checks', () => {
  it('a Bing failure leaves Google timestamps and runs untouched', async () => {
    await seed();
    await service.syncSearchEvidence(admin, GOOGLE, { from: FROM, to: TO, grains: ['QUERY'] }, { adapter: adapterReturning(() => distinctRows(4)) });
    const googleBefore = await connectionOf(GOOGLE);

    await expect(service.syncSearchEvidence(admin, BING, { from: FROM, to: TO, grains: ['QUERY'] }, {
      adapter: adapterReturning(() => { throw Object.assign(new Error('Provider request failed (405).'), { status: 405 }); }, BING),
    })).rejects.toThrow();

    expect(await connectionOf(GOOGLE)).toEqual(googleBefore);
    expect((await connectionOf(BING)).lastSuccessAt).toBeNull();
    expect(await prisma.searchPerformanceRow.count({ where: { propertyRef: G_PROPERTY } })).toBe(4);
  }, 90_000);
});
