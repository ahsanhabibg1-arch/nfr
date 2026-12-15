/**
 * SEO-SYNC-FIX-01 — bounds for one synchronization run.
 *
 * WHY. `syncSearchEvidence` persisted every provider row with its own awaited
 * `upsert`: one database round trip per row, with the adapter asking Google for
 * `rowLimit: 25000` per grain across up to five grains. Nothing capped the row
 * count, nothing capped the elapsed time, and the whole loop ran inside a
 * browser-blocking server action. Measured against a LOCAL PostgreSQL the loop
 * costs ~3.4 ms per row — 5,000 rows in 16.9 s, linear — and production's
 * database is remote, so every row pays a network round trip instead of a
 * loopback one. The gateway closed the connection at its timeout and the
 * operator saw a 504.
 *
 * WHAT THESE DO. Together they make the worst case finite and *reported*:
 * the row cap and the deadline stop the run and mark it partial rather than
 * letting it grow without limit, and the chunk size turns N round trips into
 * N/500. Truncation is never silent — a capped or timed-out run is recorded
 * with `partial: true` and returned as `partial` to the caller.
 */

/** Rows per INSERT statement. 500 keeps one statement well inside parameter limits. */
export const SYNC_ROW_CHUNK = 500;

/**
 * Rows accepted per grain before the run is marked partial.
 *
 * Deliberately equal to the `rowLimit` the adapter asks for, so a response of
 * exactly this size is treated as POSSIBLY TRUNCATED rather than complete:
 * a provider that fills the limit gives no evidence that nothing was left over.
 */
export const SYNC_MAX_ROWS_PER_GRAIN = 5_000;

/**
 * Wall-clock budget for the WHOLE operation, measured from entry.
 *
 * SEO-SYNC-FIX-01-R. The first version started this clock after the access
 * token was resolved, so a token refresh — itself a network call inside a
 * transaction with a 20 s timeout — was outside the budget entirely. It now
 * starts before the first await, so refresh, quota reservation, provider
 * requests, persistence, sitemap processing and finalisation are all inside it.
 */
export const SYNC_BUDGET_MS = 45_000;

/**
 * Held back from the budget so the run row can always be finalised.
 *
 * Without it the budget could be spent to the last millisecond and the run
 * would be left `running` — recreating the very state this work exists to end.
 */
export const SYNC_FINALIZE_RESERVE_MS = 5_000;

/**
 * Ceiling for one provider HTTP call. The ACTUAL timeout is the smaller of this
 * and the budget still usable, so five grains cannot each claim a fresh 20 s.
 */
export const PROVIDER_REQUEST_TIMEOUT_MS = 20_000;

/** Below this much usable budget, a provider request is not worth starting. */
export const SYNC_MIN_PROVIDER_MS = 2_000;

/** Below this much usable budget, another persistence batch is not started. */
export const SYNC_MIN_PERSIST_MS = 1_000;

/**
 * How long a run may sit in `running` before another run may reclaim its
 * dedupe key.
 *
 * WHY THIS EXISTS. A run interrupted mid-flight — the Node process restarted,
 * the container replaced — left `status: 'running'` holding the unique dedupe
 * key forever. Every later attempt then took the `prior.status !== 'failed'`
 * branch and returned `{ reused: true, rows: <partial> }`: a reported success
 * that made no provider request and left no row in the database. Proven in
 * `tests/seo-sync-fix-01-bounds.test.ts`. The window is far longer than the
 * budget above, so a run that is genuinely still working is never stolen.
 */
export const SYNC_STALE_RUNNING_MS = 10 * 60_000;

/**
 * One run's time budget.
 *
 * HONEST SCOPE — this is a SOFT budget, not a hard deadline. It decides whether
 * to START the next step and bounds each provider request with a real
 * `AbortSignal`. It cannot cancel a database statement already in flight: a
 * single pathological statement can still overrun, and the true ceiling is
 * therefore `SYNC_BUDGET_MS` plus the longest single in-flight operation. That
 * is why the caller reports a bounded run as `partial` rather than claiming an
 * exact deadline, and why finalisation keeps its own reserve.
 */
export interface SyncBudget {
  /** Absolute epoch ms at which the budget is spent. */
  readonly deadlineMs: number;
  /** Milliseconds left before the deadline; never negative. */
  remainingMs(now?: number): number;
  /** Milliseconds left after holding back the finalisation reserve. */
  usableMs(now?: number): number;
  /** `true` once nothing but finalisation should still be started. */
  exhausted(now?: number): boolean;
  /** `true` when at least `needMs` of usable budget remains. */
  allows(needMs: number, now?: number): boolean;
  /** The timeout for one provider request: the ceiling, or less near the deadline. */
  providerTimeoutMs(now?: number): number;
}

export function startSyncBudget(startedAt: number = Date.now(), totalMs: number = SYNC_BUDGET_MS): SyncBudget {
  const deadlineMs = startedAt + Math.max(0, totalMs ?? SYNC_BUDGET_MS);
  const remainingMs = (now: number = Date.now()) => Math.max(0, deadlineMs - now);
  const usableMs = (now: number = Date.now()) => Math.max(0, remainingMs(now) - SYNC_FINALIZE_RESERVE_MS);
  return {
    deadlineMs,
    remainingMs,
    usableMs,
    exhausted: (now = Date.now()) => usableMs(now) <= 0,
    allows: (needMs, now = Date.now()) => usableMs(now) >= needMs,
    providerTimeoutMs: (now = Date.now()) => Math.min(PROVIDER_REQUEST_TIMEOUT_MS, usableMs(now)),
  };
}

/** `true` when a `running` run is old enough to be treated as abandoned. */
export const runIsStale = (startedAt: Date, now = new Date()) =>
  now.getTime() - startedAt.getTime() >= SYNC_STALE_RUNNING_MS;

/** Splits rows into chunks of at most `SYNC_ROW_CHUNK`. */
export function chunk<T>(rows: readonly T[], size = SYNC_ROW_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/**
 * How a finished run is described to the caller.
 *
 * SEO-SYNC-FIX-01-R. `reused: true` alone could not tell "this range is already
 * fully synchronized" apart from "another run is working on it right now", and
 * the workspace reported both as success. These are distinct outcomes.
 */
export type SyncOutcome =
  /** Every requested grain was fetched and stored. */
  | 'completed'
  /** Stored, but known to be incomplete: capped, or stopped by the budget. */
  | 'partial'
  /** An identical, complete run already exists; nothing was re-requested. */
  | 'already-synchronized'
  /** Another run holds this range and is still inside its window. */
  | 'in-progress';

/**
 * The unique tuple of `SearchPerformanceRow`.
 *
 * Two rows sharing it in one INSERT would make PostgreSQL refuse the statement
 * ("ON CONFLICT DO UPDATE command cannot affect row a second time"), so a batch
 * must be deduplicated before it is sent. A provider should not return
 * duplicates; this makes a provider that does a partial result rather than a
 * failed run.
 */
export const performanceRowKey = (row: { day: string; grain: string; query?: string; page?: string; country?: string; device?: string }) =>
  [row.day, row.grain, row.query ?? '', row.page ?? '', row.country ?? '', row.device ?? ''].join('\u0000');

/** Last occurrence wins, matching the previous per-row upsert loop's behaviour. */
export function dedupePerformanceRows<T extends Parameters<typeof performanceRowKey>[0]>(rows: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  for (const row of rows) byKey.set(performanceRowKey(row), row);
  return [...byKey.values()];
}

/** The provider-shaped row this module's helpers accept. */
export interface PerformanceRowInput {
  day: string; grain: string;
  query?: string; page?: string; country?: string; device?: string;
  clicks: number; impressions: number; ctr?: number; position?: number;
}
