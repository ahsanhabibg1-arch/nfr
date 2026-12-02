import { prisma } from '@/lib/db';
import { report } from '@/lib/logger';
import { isReservedPath, isSupportedRedirectStatus, validateRedirectDestinationShape, validateRedirectSource } from './paths';
import { resolveLiveCanonical } from './resolve';

export interface ManagedRedirectSnapshotRow {
  targetPath: string;
  statusCode: 301 | 302 | 307 | 308;
}

const MAX_SNAPSHOT_ROWS = 5_000;
const SNAPSHOT_TTL_MS = 30_000;

type Snapshot = { rows: Map<string, ManagedRedirectSnapshotRow>; overflow: boolean };
const EMPTY_SNAPSHOT: Snapshot = { rows: new Map(), overflow: false };
type SnapshotState = {
  expiresAt: number;
  /**
   * The durable version this snapshot was PROVEN against, or null when there is
   * no validated snapshot (cold start, after an explicit invalidation, or after
   * a failed refresh).
   *
   * CACHE-01: it is now also the freshness gate. `expiresAt` alone is not
   * enough, because a failed refresh and an invalidation both leave a timestamp
   * behind; requiring a non-null version means the TTL fast path can only ever
   * serve a snapshot that a successful version check actually validated.
   */
  databaseVersion: bigint | null;
  current: Snapshot;
  generation: number;
  /**
   * The single in-flight refresh, keyed on the generation it started in.
   *
   * CACHE-01.02: it is NO LONGER keyed on the database version as well. It had
   * to be, because the version was read before the flight was joined — which is
   * precisely what forced every concurrent request to issue its own version
   * query. The version read now happens INSIDE the flight, so twenty concurrent
   * requests at expiry share one version check instead of twenty.
   */
  refresh: { generation: number; promise: Promise<Snapshot> } | null;
};
const state: SnapshotState = {
  expiresAt: 0,
  databaseVersion: null,
  current: EMPTY_SNAPSHOT,
  generation: 0,
  refresh: null,
};

async function loadSnapshot(): Promise<Snapshot> {
  const found = await prisma.articleRedirect.findMany({
    where: { status: 'ACTIVE' },
    orderBy: { sourcePath: 'asc' },
    take: MAX_SNAPSHOT_ROWS + 1,
    select: { sourcePath: true, targetPath: true, statusCode: true },
  });
  const overflow = found.length > MAX_SNAPSHOT_ROWS;
  const rows = new Map<string, ManagedRedirectSnapshotRow>();
  for (const row of found.slice(0, MAX_SNAPSHOT_ROWS)) {
    const source = validateRedirectSource(row.sourcePath);
    const destination = validateRedirectDestinationShape(row.targetPath, row.sourcePath);
    if (!source.ok || !source.path || !destination.ok || !destination.path || !isSupportedRedirectStatus(row.statusCode)) continue;
    rows.set(source.path, { targetPath: destination.path, statusCode: row.statusCode });
  }
  return { rows, overflow };
}

/**
 * CACHE-01.01 — THE FRESHNESS DECISION, AHEAD OF ANY DATABASE WORK.
 *
 * WHAT WAS WRONG. `snapshot()` opened with an unconditional
 * `redirectCacheState.findUnique` and only then compared `expiresAt`. The TTL
 * therefore saved the *rule reload* but never the *version read*: measured
 * against the mocked repository, 100 requests inside a fresh 30s window issued
 * 100 version queries and 0 rule loads. Every non-reserved public request
 * carried a database round trip, on a connection pool configured at
 * `connection_limit=2`.
 *
 * It is NOT asserted here that this caused the historical Search Console
 * connectivity failures; that causal link was never established. What is
 * asserted is the query count, which is measured.
 *
 * WHAT THIS CHANGES, AND WHAT IT DOES NOT. Only *when* the version is read.
 * Matching, precedence, status codes, the liveness re-proof, the overflow
 * lookup and the reserved-path guard are all untouched. A validated snapshot
 * inside its window is returned directly; everything else goes down the same
 * refresh path as before.
 *
 * WHY `databaseVersion !== null` IS PART OF THE GATE. A failed refresh and an
 * explicit invalidation both leave a timestamp in `expiresAt`. Gating on the
 * version as well means the fast path can only return a snapshot some version
 * check actually proved, so neither of those states can be served as "fresh".
 */
function isFresh(): boolean {
  return state.databaseVersion !== null && Date.now() < state.expiresAt;
}

async function snapshot(): Promise<Snapshot> {
  if (isFresh()) return state.current;
  return refresh();
}

/**
 * CACHE-01.02 — one refresh per runtime instance at a time.
 *
 * Single-flight already existed, but the version read sat outside it. Joining
 * the flight BEFORE any query is what collapses a concurrent expiry from one
 * version check per request to one for the whole cycle.
 *
 * The flight is keyed on `generation`, so an explicit invalidation (which
 * increments it) is never answered by a refresh that started beforehand: the
 * caller that arrives after the invalidation sees a mismatched key and starts
 * its own. `finally` clears the slot on success AND on failure, so a rejected
 * refresh cannot leave a permanently occupied flight.
 */
function refresh(): Promise<Snapshot> {
  if (state.refresh && state.refresh.generation === state.generation) return state.refresh.promise;

  const refreshGeneration = state.generation;
  const pending = performRefresh(refreshGeneration, 0).finally(() => {
    if (state.refresh?.promise === pending) state.refresh = null;
  });
  state.refresh = { generation: refreshGeneration, promise: pending };
  return pending;
}

/**
 * How many times one refresh cycle may restart because the world moved under
 * it — a redirect written, or an explicit invalidation, while the rules were
 * being read.
 *
 * The previous implementation recursed into `snapshot()` on that mismatch with
 * no bound at all. One retry is what the race actually needs (the second read
 * sees the settled state), and a bound is what stops a write-heavy moment from
 * turning a refresh into an unbounded chain of loads against a two-connection
 * pool.
 */
const MAX_REFRESH_ATTEMPTS = 2;

/**
 * The refresh cycle: prove the version, reload the rules only if it moved,
 * re-prove it, then publish.
 *
 * CACHE-01.01 — the "unchanged version" case now costs ONE query. It used to
 * fall through to a full reload whenever `expiresAt` had passed, because the
 * version comparison was entangled with the TTL comparison in a single
 * condition. Renewing the window on a proven-unchanged version is the whole of
 * Scenario B.
 */
async function performRefresh(refreshGeneration: number, attempt: number): Promise<Snapshot> {
  let versionRow: { version: bigint } | null;
  try {
    versionRow = await prisma.redirectCacheState.findUnique({
      where: { id: 1 },
      select: { version: true },
    });
  } catch (error) {
    report('database', error, { fields: { operation: 'redirect_cache_generation_read' } });
    return lastKnownGood(refreshGeneration);
  }
  if (!versionRow) {
    report('database', new Error('Redirect cache generation row is missing.'), {
      fields: { operation: 'redirect_cache_generation_read' },
    });
    return lastKnownGood(refreshGeneration);
  }
  const databaseVersion = versionRow.version;

  /**
   * The version is unchanged, so the rules in memory are still the rules in the
   * database. Renew the window and reload NOTHING.
   *
   * The generation check is what keeps an explicit invalidation authoritative:
   * after `clearManagedRedirectSnapshot` the version is null, so this cannot
   * match and the rules are genuinely re-read.
   */
  if (state.generation === refreshGeneration && state.databaseVersion === databaseVersion) {
    state.expiresAt = Date.now() + SNAPSHOT_TTL_MS;
    return state.current;
  }

  let next: Snapshot;
  try {
    next = await loadSnapshot();
  } catch (error) {
    report('database', error, { fields: { operation: 'redirect_snapshot_refresh' } });
    return lastKnownGood(refreshGeneration);
  }

  /**
   * Re-prove the version AFTER the load, exactly as before.
   *
   * A redirect deleted while the rules were being read must not be published as
   * live, and a refresh that started before an explicit invalidation must not
   * restore what the invalidation discarded. Both are detected here, and
   * neither publishes.
   */
  let latest: { version: bigint } | null;
  try {
    latest = await prisma.redirectCacheState.findUnique({ where: { id: 1 }, select: { version: true } });
  } catch (error) {
    report('database', error, { fields: { operation: 'redirect_snapshot_refresh' } });
    return lastKnownGood(refreshGeneration);
  }
  if (!latest) {
    report('database', new Error('Redirect cache generation row is missing.'), {
      fields: { operation: 'redirect_snapshot_refresh' },
    });
    return lastKnownGood(refreshGeneration);
  }

  if (latest.version !== databaseVersion || state.generation !== refreshGeneration) {
    // The world moved mid-load. Do not publish what was read, and do not claim
    // it validated. Retry once; beyond that, serve what is already proven and
    // let the next request try again.
    if (attempt + 1 < MAX_REFRESH_ATTEMPTS) return performRefresh(state.generation, attempt + 1);
    return lastKnownGood(refreshGeneration);
  }

  state.current = next;
  state.databaseVersion = databaseVersion;
  state.expiresAt = Date.now() + SNAPSHOT_TTL_MS;
  return next;
}

/**
 * CACHE-01.04 — what a failed refresh returns.
 *
 * A temporary database fault must not cost the site its redirects. The previous
 * implementation answered every failure with `EMPTY_SNAPSHOT` and, for a load
 * failure, also OVERWROTE `state.current` with it — so a single blip turned a
 * populated snapshot into no redirects at all, and measurably did: with a valid
 * snapshot in memory and the version read failing, the request resolved to
 * `null` rather than to its 308.
 *
 * The last proven snapshot is now retained and served. Three properties hold:
 *
 *  - the failure is NEVER marked validated. `databaseVersion` and `expiresAt`
 *    are left exactly as they were, so the window does not advance and the next
 *    request past it retries rather than coasting on a fault.
 *  - a snapshot an explicit invalidation discarded is never resurrected, because
 *    that path sets `databaseVersion` to null and this returns `EMPTY_SNAPSHOT`
 *    whenever the version is null or the generation has moved.
 *  - cold start is unchanged: with nothing proven yet, the answer is still
 *    `EMPTY_SNAPSHOT`, which is "no managed redirect" — fail-open, never a
 *    redirect invented from partial data.
 *
 * Errors are reported by the caller before this is reached; nothing is
 * suppressed. Concurrent retry storms are held off by the single flight rather
 * than by a timer, so there is no polling and no backoff clock to get wrong.
 */
function lastKnownGood(refreshGeneration: number): Snapshot {
  if (state.generation !== refreshGeneration) return EMPTY_SNAPSHOT;
  return state.databaseVersion === null ? EMPTY_SNAPSHOT : state.current;
}

async function findOverflowRow(sourcePath: string): Promise<ManagedRedirectSnapshotRow | null> {
  const row = await prisma.articleRedirect.findFirst({
    where: { sourcePath, status: 'ACTIVE' },
    select: { sourcePath: true, targetPath: true, statusCode: true },
  });
  if (!row) return null;
  const source = validateRedirectSource(row.sourcePath);
  const destination = validateRedirectDestinationShape(row.targetPath, row.sourcePath);
  if (!source.ok || !source.path || !destination.ok || !destination.path || !isSupportedRedirectStatus(row.statusCode)) return null;
  return { targetPath: destination.path, statusCode: row.statusCode };
}

/**
 * A small DB generation read detects writes across Proxy and Server Action bundles.
 *
 * DEFENCE IN DEPTH FOR PROTECTED SYSTEM ROUTES (Stage 03 / APP-01, SEO-04).
 *
 * The reserved-path check below is deliberately redundant with
 * `validateRedirectSource`, and it is placed FIRST, before the cache read and
 * before any database access. Two things follow from that order:
 *
 *   - No redirect can move `/robots.txt`, `/sitemap.xml`, `/favicon.ico` or
 *     `/manifest.json`, whatever its provenance: a legacy row written before the
 *     validator existed, a row inserted around the admin service, a stale
 *     snapshot entry, or a future normalisation mismatch of the kind that caused
 *     this defect. The validator is the policy; this is the backstop.
 *   - Those routes perform NO redirect-engine query. Before this, every request
 *     for robots.txt reached `snapshot()` and read `RedirectCacheState`, which
 *     put a database dependency in the request path of the most
 *     availability-critical SEO endpoint on the site. It now returns here.
 *
 * `isReservedPath` is pure and allocation-light, so the early return costs less
 * than the work it skips. Scope is deliberately narrow: only the redirect
 * engine is bypassed. Hostname classification, the `X-Robots-Tag` decision,
 * security headers, authentication and every legitimate content redirect are
 * untouched — the proxy itself still runs for these paths.
 */
export async function resolveManagedRedirectAtBoundary(pathname: string): Promise<ManagedRedirectSnapshotRow | null> {
  if (isReservedPath(pathname)) return null;
  const source = validateRedirectSource(pathname);
  if (!source.ok || !source.path) return null;
  const loaded = await snapshot();
  let row: ManagedRedirectSnapshotRow | null;
  try {
    row = loaded.rows.get(source.path) ?? (loaded.overflow ? await findOverflowRow(source.path) : null);
  } catch (error) {
    report('database', error, { fields: { operation: 'redirect_snapshot_overflow_lookup' } });
    return null;
  }
  if (!row) return null;
  try {
    // A stale local snapshot must never shadow a path that has since become canonical.
    if (await resolveLiveCanonical(source.path)) return null;
    // Liveness and current canonical destination are intentionally re-proved for
    // matched redirects so stale snapshots cannot expose unpublished content.
    const canonical = await resolveLiveCanonical(row.targetPath);
    if (!canonical || canonical === source.path) return null;
    return { targetPath: canonical, statusCode: row.statusCode };
  } catch (error) {
    report('database', error, { fields: { operation: 'redirect_liveness_check' } });
    return null;
  }
}

/** Used after a local commit; other processes also detect the durable generation change. */
export function clearManagedRedirectSnapshot(): void {
  state.generation++;
  state.expiresAt = 0;
  state.databaseVersion = null;
  state.current = EMPTY_SNAPSHOT;
  state.refresh = null;
}
