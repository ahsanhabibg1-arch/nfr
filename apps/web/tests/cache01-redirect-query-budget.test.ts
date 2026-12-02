import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * CACHE-01 — the redirect runtime's DATABASE QUERY BUDGET.
 *
 * WHAT THIS SUITE IS FOR
 *
 * `tests/redirect-runtime-cache.test.ts` already proves what the redirect
 * engine *resolves to*. It did not pin what the engine *costs*, and that is
 * where the defect lived: `snapshot()` opened with an unconditional
 * `redirectCacheState.findUnique` and compared `expiresAt` only afterwards, so
 * the TTL saved the rule reload and never the version read. Measured against
 * this same mocked repository before the change, 100 requests inside a fresh
 * 30-second window issued **100 version queries and 0 rule loads** — one
 * database round trip per public request, on a pool configured at
 * `connection_limit=2`.
 *
 * Every number below is read off the mock call counters, so the budget is
 * asserted rather than argued. Two kinds of query are counted separately,
 * because they have very different costs and very different triggers:
 *
 *   versionChecks  `redirectCacheState.findUnique` — the cheap durable probe
 *   ruleLoads      `articleRedirect.findMany`      — the bounded rule read
 *
 * NOTHING HERE TOUCHES A REAL DATABASE. Prisma, the liveness resolver and the
 * logger are all mocked, and only `Date` is faked.
 */

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  findVersion: vi.fn(),
  resolveLiveCanonical: vi.fn(),
  report: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    articleRedirect: { findMany: mocks.findMany, findFirst: mocks.findFirst },
    redirectCacheState: { findUnique: mocks.findVersion },
  },
}));
vi.mock('../lib/redirects/resolve', () => ({ resolveLiveCanonical: mocks.resolveLiveCanonical }));
vi.mock('@/lib/logger', () => ({ report: mocks.report }));

const SRC = '/articles/old/';
const DST = '/articles/live/';
const ROW = { sourcePath: SRC, targetPath: DST, statusCode: 308 };
const HIT = { targetPath: DST, statusCode: 308 };

/** Mirrored from `lib/redirects/snapshot.ts`; see the note in the sibling suite. */
const SNAPSHOT_TTL_MS = 30_000;

const counts = () => ({
  versionChecks: mocks.findVersion.mock.calls.length,
  ruleLoads: mocks.findMany.mock.calls.length,
});
const clearCounts = () => {
  mocks.findVersion.mockClear();
  mocks.findMany.mockClear();
};
const advanceBeyondTtl = () => vi.setSystemTime(Date.now() + SNAPSHOT_TTL_MS + 1_000);

async function loadModule() {
  return import('../lib/redirects/snapshot');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
  vi.resetModules();
  mocks.findMany.mockReset().mockResolvedValue([ROW]);
  mocks.findFirst.mockReset();
  mocks.findVersion.mockReset().mockResolvedValue({ version: 0n });
  mocks.resolveLiveCanonical.mockReset().mockImplementation(async (p: string) => (p === DST ? p : null));
  mocks.report.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

/* ── A ── */

describe('Scenario A — a fresh snapshot costs nothing', () => {
  it('serves 100 requests inside the TTL with ZERO version checks and ZERO rule loads', async () => {
    const snap = await loadModule();

    // Populate. This is the one cycle that is allowed to query.
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    clearCounts();

    for (let i = 0; i < 100; i++) {
      await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    }

    // Before CACHE-01 this read { versionChecks: 100, ruleLoads: 0 }.
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });
  });

  it('a cache HIT does not extend the freshness window', async () => {
    /**
     * The constraint that stops continuous traffic from pinning a stale
     * snapshot forever. The window is set when a version check proves the
     * snapshot, and a hit must not touch it — otherwise a busy site would never
     * re-validate.
     */
    const snap = await loadModule();
    await snap.resolveManagedRedirectAtBoundary(SRC);

    // Keep hitting it right up to the boundary.
    for (let i = 0; i < 29; i++) {
      vi.setSystemTime(Date.now() + 1_000);
      await snap.resolveManagedRedirectAtBoundary(SRC);
    }
    clearCounts();

    // 29s of continuous traffic has not pushed the window out: one more second
    // past the original expiry and it re-validates.
    vi.setSystemTime(Date.now() + 2_000);
    await snap.resolveManagedRedirectAtBoundary(SRC);
    expect(counts().versionChecks).toBe(1);
  });

  it('a miss inside the window is also free', async () => {
    const snap = await loadModule();
    await snap.resolveManagedRedirectAtBoundary(SRC);
    clearCounts();

    await expect(snap.resolveManagedRedirectAtBoundary('/articles/not-a-redirect/')).resolves.toBeNull();
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });
  });
});

/* ── B ── */

describe('Scenario B — expired window, UNCHANGED version', () => {
  it('costs one version check and NO rule reload, and renews the window', async () => {
    const snap = await loadModule();
    await snap.resolveManagedRedirectAtBoundary(SRC);
    advanceBeyondTtl();
    clearCounts();

    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    // The rules did not move, so they are not re-read. This is the case the old
    // entangled TTL/version condition could not express.
    expect(counts()).toEqual({ versionChecks: 1, ruleLoads: 0 });

    // And the window really was renewed: the next request is free again.
    clearCounts();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });
  });
});

/* ── C ── */

describe('Scenario C — expired window, CHANGED version', () => {
  it('reloads the rules exactly once and serves the new behaviour', async () => {
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    // Another process deleted the redirect and bumped the durable version.
    mocks.findMany.mockResolvedValue([]);
    mocks.findVersion.mockResolvedValue({ version: 1n });
    advanceBeyondTtl();
    clearCounts();

    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();

    // One load. The post-load re-proof is a second cheap version read, and it is
    // what stops a redirect deleted mid-load from being published as live.
    expect(counts().ruleLoads).toBe(1);
    expect(counts().versionChecks).toBe(2);
  });

  it('a changed version is NOT detected inside the window — the approved trade-off', async () => {
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    mocks.findMany.mockResolvedValue([]);
    mocks.findVersion.mockResolvedValue({ version: 1n });
    clearCounts();

    // Still inside the window: the old snapshot is served, nothing is queried.
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });

    // The staleness is BOUNDED by the window, not indefinite.
    advanceBeyondTtl();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
  });
});

/* ── D ── */

describe('Scenario D — concurrent expiry', () => {
  it('20 concurrent requests at expiry share ONE version check and ONE rule load', async () => {
    const snap = await loadModule();
    await snap.resolveManagedRedirectAtBoundary(SRC);

    mocks.findVersion.mockResolvedValue({ version: 1n });
    advanceBeyondTtl();
    clearCounts();

    const results = await Promise.all(
      Array.from({ length: 20 }, () => snap.resolveManagedRedirectAtBoundary(SRC)),
    );

    // Every one of them gets the right answer...
    for (const r of results) expect(r).toEqual(HIT);
    // ...from one shared refresh. The version read now happens INSIDE the
    // single flight; before CACHE-01 each request issued its own.
    expect(counts().ruleLoads).toBe(1);
    expect(counts().versionChecks).toBe(2); // the probe + the post-load re-proof
  });

  it('20 concurrent requests from COLD also share one refresh', async () => {
    const snap = await loadModule();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => snap.resolveManagedRedirectAtBoundary(SRC)),
    );
    for (const r of results) expect(r).toEqual(HIT);
    expect(counts().ruleLoads).toBe(1);
    // Before CACHE-01 this was 21 version checks.
    expect(counts().versionChecks).toBe(2);
  });

  it('the in-flight slot is released after both success and failure', async () => {
    const snap = await loadModule();

    mocks.findMany.mockRejectedValueOnce(new Error('db down'));
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();

    // A stuck flight would make every later request wait on a settled, failed
    // promise and never re-query. It does not.
    mocks.findMany.mockResolvedValue([ROW]);
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
  });
});

/* ── E ── */

describe('Scenario E — explicit invalidation', () => {
  it('bypasses the fresh-cache path immediately, in the same runtime', async () => {
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    clearCounts();

    // Still well inside the window, so without the invalidation this would cost
    // nothing and return the old answer.
    mocks.findMany.mockResolvedValue([]);
    mocks.findVersion.mockResolvedValue({ version: 1n });
    snap.clearManagedRedirectSnapshot();

    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
    expect(counts().ruleLoads).toBe(1);
  });

  it('an invalidation DURING an in-flight refresh cannot be overwritten by it', async () => {
    /**
     * The ordering hazard CACHE-01.02 names explicitly: a refresh that began
     * before an invalidation must not publish its result afterwards and restore
     * what the administrator just discarded.
     */
    let finishLoad!: (rows: typeof ROW[]) => void;
    mocks.findMany
      .mockImplementationOnce(() => new Promise((resolve) => { finishLoad = resolve; }))
      .mockResolvedValue([]);
    const snap = await loadModule();

    const inFlight = snap.resolveManagedRedirectAtBoundary(SRC);
    await vi.waitFor(() => expect(mocks.findMany).toHaveBeenCalledTimes(1));

    // The administrator deletes the redirect and invalidates mid-load.
    snap.clearManagedRedirectSnapshot();
    finishLoad([ROW]);
    await inFlight;

    // The discarded rows were not published, so the next request re-reads.
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
  });

  it('leaves no validated snapshot behind, so the next request re-reads', async () => {
    const snap = await loadModule();
    await snap.resolveManagedRedirectAtBoundary(SRC);
    snap.clearManagedRedirectSnapshot();
    clearCounts();

    await snap.resolveManagedRedirectAtBoundary(SRC);
    expect(counts().versionChecks).toBeGreaterThan(0);
    expect(counts().ruleLoads).toBe(1);
  });
});

/* ── F ── */

describe('Scenario F — failure and recovery', () => {
  it('RETAINS the last proven snapshot when the version read fails', async () => {
    /**
     * Before CACHE-01 this resolved to `null`: a populated snapshot sat in
     * memory and a single failed probe threw it away for the request. A
     * temporary database fault must not cost the site its redirects.
     */
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    advanceBeyondTtl();
    mocks.findVersion.mockRejectedValue(new Error('connection refused'));

    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    expect(mocks.report).toHaveBeenCalledWith('database', expect.any(Error), {
      fields: { operation: 'redirect_cache_generation_read' },
    });
  });

  it('RETAINS the last proven snapshot when the rule reload fails', async () => {
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    advanceBeyondTtl();
    mocks.findVersion.mockResolvedValue({ version: 1n });
    mocks.findMany.mockRejectedValue(new Error('connection refused'));

    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    expect(mocks.report).toHaveBeenCalledWith('database', expect.any(Error), {
      fields: { operation: 'redirect_snapshot_refresh' },
    });
  });

  it('does NOT mark a failed refresh as validated, and recovers on the next request', async () => {
    const snap = await loadModule();
    await snap.resolveManagedRedirectAtBoundary(SRC);

    advanceBeyondTtl();
    mocks.findVersion.mockRejectedValueOnce(new Error('connection refused'));
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    // The window was not advanced by the failure, so the very next request
    // retries rather than coasting on a fault for another 30 seconds.
    mocks.findVersion.mockResolvedValue({ version: 1n });
    mocks.findMany.mockResolvedValue([]);
    clearCounts();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
    expect(counts().versionChecks).toBeGreaterThan(0);
  });

  it('never resurrects a snapshot an invalidation discarded, even via a failure path', async () => {
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    snap.clearManagedRedirectSnapshot();
    mocks.findVersion.mockRejectedValue(new Error('connection refused'));

    // There is no proven snapshot any more, so the honest answer is "no managed
    // redirect" — not the rows the administrator just invalidated.
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
  });

  it('fails open on a COLD start and does not invent a redirect', async () => {
    mocks.findVersion.mockRejectedValue(new Error('connection refused'));
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('does not storm the database while it is down', async () => {
    mocks.findVersion.mockRejectedValue(new Error('connection refused'));
    const snap = await loadModule();

    await Promise.all(Array.from({ length: 20 }, () => snap.resolveManagedRedirectAtBoundary(SRC)));

    // Twenty concurrent requests against a dead database share one attempt,
    // because the single flight is joined before any query is issued.
    expect(counts().versionChecks).toBe(1);
    expect(counts().ruleLoads).toBe(0);
  });

  it('recovers fully once connectivity returns', async () => {
    mocks.findVersion.mockRejectedValueOnce(new Error('connection refused'));
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();

    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    clearCounts();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });
  });

  it('bounds the retry when the version moves mid-load', async () => {
    /**
     * The previous implementation recursed into `snapshot()` on this mismatch
     * with no bound. Here the version moves on EVERY post-load re-proof, which
     * would have recursed indefinitely; the attempt cap stops it.
     */
    let version = 0n;
    mocks.findVersion.mockImplementation(async () => {
      const current = version;
      version += 1n; // every read reports a different version
      return { version: current };
    });
    const snap = await loadModule();

    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
    // Two attempts, each one load. Not an unbounded chain.
    expect(counts().ruleLoads).toBeLessThanOrEqual(2);
  });
});

/* ── G ── */

describe('Scenario G — reserved infrastructure routes', () => {
  /**
   * The ACTUAL reserved set, from `RESERVED_EXACT_PATHS` in
   * `lib/redirects/paths.ts`.
   *
   * `/sitemap-index.xml` is deliberately absent. This site serves exactly two
   * generated infrastructure documents — `app/robots.ts` and `app/sitemap.ts`,
   * i.e. `/robots.txt` and `/sitemap.xml` — and no sitemap-index route exists
   * anywhere in the application. Adding it to the reserved list would reserve a
   * path nothing serves and would be a change to sitemap policy, which is out
   * of scope. Reported rather than invented.
   */
  const PROTECTED = ['/robots.txt', '/sitemap.xml', '/favicon.ico', '/manifest.json'];

  it('cost ZERO database queries of any kind, in every supported variant', async () => {
    const snap = await loadModule();

    const variants = [
      ...PROTECTED,
      ...PROTECTED.map((p) => `${p}/`),
      ...PROTECTED.map((p) => p.toUpperCase()),
    ];
    for (const p of variants) {
      await expect(snap.resolveManagedRedirectAtBoundary(p), p).resolves.toBeNull();
    }

    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it('stay free even once a snapshot is warm, and do not disturb its window', async () => {
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
    clearCounts();

    for (const p of PROTECTED) {
      await expect(snap.resolveManagedRedirectAtBoundary(p), p).resolves.toBeNull();
    }
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });

    // The content redirect still works afterwards, so the guard is not
    // poisoning the cache on its way past.
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);
  });

  it('are unaffected when the database is entirely unavailable', async () => {
    mocks.findVersion.mockRejectedValue(new Error('connection refused'));
    mocks.findMany.mockRejectedValue(new Error('connection refused'));
    const snap = await loadModule();

    for (const p of PROTECTED) {
      await expect(snap.resolveManagedRedirectAtBoundary(p), p).resolves.toBeNull();
    }
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });
    expect(mocks.report).not.toHaveBeenCalled();
  });
});

/* ── Matching and precedence are untouched ── */

describe('redirect matching and precedence are unchanged by the cache rework', () => {
  it('preserves the per-row status code', async () => {
    mocks.findMany.mockResolvedValue([
      { sourcePath: '/a/', targetPath: DST, statusCode: 301 },
      { sourcePath: '/b/', targetPath: DST, statusCode: 302 },
      { sourcePath: '/c/', targetPath: DST, statusCode: 307 },
      { sourcePath: '/d/', targetPath: DST, statusCode: 308 },
    ]);
    const snap = await loadModule();
    for (const [path, code] of [['/a/', 301], ['/b/', 302], ['/c/', 307], ['/d/', 308]] as const) {
      await expect(snap.resolveManagedRedirectAtBoundary(path), path).resolves.toEqual({
        targetPath: DST,
        statusCode: code,
      });
    }
  });

  it('still re-proves liveness on every HIT, including cached ones', async () => {
    /**
     * The liveness re-proof is what stops a stale snapshot exposing unpublished
     * content, and it must keep running on the cheap path — the TTL now skips
     * the version read, and it must not have skipped this too.
     */
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toEqual(HIT);

    // The destination is unpublished while the snapshot stays fresh.
    mocks.resolveLiveCanonical.mockResolvedValue(null);
    clearCounts();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
    expect(counts()).toEqual({ versionChecks: 0, ruleLoads: 0 });
  });

  it('still refuses a source that has itself become canonical', async () => {
    mocks.resolveLiveCanonical.mockImplementation(async (p: string) => (p === SRC || p === DST ? p : null));
    const snap = await loadModule();
    await expect(snap.resolveManagedRedirectAtBoundary(SRC)).resolves.toBeNull();
  });

  it('still reaches past the memory bound through the overflow lookup', async () => {
    const rows = Array.from({ length: 5_000 }, (_, i) => ({
      sourcePath: `/articles/cached-${i}/`,
      targetPath: DST,
      statusCode: 308,
    }));
    mocks.findMany.mockResolvedValue([...rows, { sourcePath: '/articles/overflow/', targetPath: DST, statusCode: 302 }]);
    mocks.findFirst.mockResolvedValue({ sourcePath: '/articles/overflow/', targetPath: DST, statusCode: 302 });
    const snap = await loadModule();

    await expect(snap.resolveManagedRedirectAtBoundary('/articles/overflow/')).resolves.toEqual({
      targetPath: DST,
      statusCode: 302,
    });
    expect(mocks.findFirst).toHaveBeenCalledTimes(1);
  });
});
