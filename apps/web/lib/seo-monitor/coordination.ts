import 'server-only';
import crypto from 'node:crypto';
import type { PrismaClient, Prisma, SeoMonitorStatus } from '@prisma/client';
import { acquireAuditLock, type AuditLockHandle } from '../seo-intel/auditLock';
import { conflictingJobKeys } from './jobs';
import { log } from '../logger';

/**
 * SEO-INT-09 §07 — database-backed multi-instance coordination.
 *
 * THE PROBLEM. Contabo and Render run the same image against one database. A
 * process-local timer or an in-memory flag cannot stop both of them running the
 * 03:00 audit, and the existing advisory lock — which pins a connection inside
 * an interactive transaction — must not be held across a provider request.
 *
 * THE SHAPE OF THE ANSWER, in three parts:
 *
 *  1. IDENTITY. `occurrenceKey` is derived from the schedule, so both workers
 *     compute the same string. The column is UNIQUE, so the database decides
 *     the winner: the loser's insert raises P2002 and it simply moves on.
 *
 *  2. LEASE. A claim writes `claimedBy`/`leaseExpiresAt` and increments
 *     `fenceToken`, then RELEASES the advisory lock. The run proceeds with no
 *     transaction open, heart-beating to extend its lease. The lock is only ever
 *     held for the few milliseconds of the claim itself.
 *
 *  3. FENCE. Every subsequent write is conditional on `(id, claimedBy,
 *     fenceToken)`. If a lease expired and someone else re-claimed the
 *     occurrence, the token moved on; the old worker's update matches zero rows
 *     and it is told it lost ownership BEFORE it can commit a stale result.
 *     This is what makes "expired worker cannot commit" a database guarantee
 *     rather than a timing hope.
 */

/** Advisory-lock scope used for the claim handshake only. */
const CLAIM_LOCK_SCOPE = 'monitor:claim';
/** How much of the lease must remain before a heartbeat extends it again. */
export const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Identity of this worker: host + pid + a per-process nonce.
 *
 * The nonce matters because two processes on one host can share a pid namespace
 * after a restart; without it a recycled pid could look like the same owner.
 */
export const WORKER_ID = `${process.env.RENDER_INSTANCE_ID || process.env.HOSTNAME || 'local'}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;

export class LeaseLostError extends Error {
  constructor(message = 'This worker no longer owns the monitoring occurrence.') {
    super(message);
    this.name = 'LeaseLostError';
  }
}

export interface Lease {
  occurrenceId: string;
  jobKey: string;
  occurrenceKey: string;
  /** The token this worker must present on every write. */
  fenceToken: number;
  attempt: number;
  maxAttempts: number;
  expiresAt: Date;
}

export type ClaimOutcome =
  | { ok: true; lease: Lease }
  | { ok: false; reason: 'already-claimed' | 'conflicting-run-active' | 'lock-unavailable' | 'cancelled' };

const P2002 = (error: unknown) => (error as { code?: string } | null)?.code === 'P2002';

/** Statuses that mean a run is live and must not be duplicated or overlapped. */
const LIVE: SeoMonitorStatus[] = ['SCHEDULED', 'RUNNING'];

/**
 * Claim one occurrence for this worker.
 *
 * `trigger: 'manual'` goes through the SAME path as a scheduled claim: the same
 * lock, the same conflict check, the same lease and fence. Run Now is therefore
 * never a privileged shortcut that can overlap a scheduled run (§08).
 */
export async function claimOccurrence(
  db: PrismaClient,
  input: {
    jobKey: string;
    occurrenceKey: string;
    scheduledFor: Date;
    trigger: 'schedule' | 'manual';
    requestedById?: string | null;
    leaseMs: number;
    maxAttempts: number;
  },
): Promise<ClaimOutcome> {
  const acquired = await acquireAuditLock(db, CLAIM_LOCK_SCOPE, { maxHoldMs: 15_000 }).catch(() => null);
  if (!acquired || !acquired.ok) return { ok: false, reason: 'lock-unavailable' };
  const lock: AuditLockHandle = acquired.handle;

  try {
    const now = new Date();

    // An incompatible run anywhere in the fleet blocks this claim. Checked
    // while holding the claim lock, so two workers cannot both pass the check.
    const conflicts = conflictingJobKeys(input.jobKey);
    if (conflicts.length > 0) {
      const active = await db.seoMonitorOccurrence.findFirst({
        where: { jobKey: { in: conflicts }, status: 'RUNNING', leaseExpiresAt: { gt: now } },
        select: { jobKey: true },
      });
      if (active) return { ok: false, reason: 'conflicting-run-active' };
    }

    // The same job already live (its own lease still valid) is also a conflict.
    const ownLive = await db.seoMonitorOccurrence.findFirst({
      where: { jobKey: input.jobKey, status: 'RUNNING', leaseExpiresAt: { gt: now }, occurrenceKey: { not: input.occurrenceKey } },
      select: { id: true },
    });
    if (ownLive) return { ok: false, reason: 'conflicting-run-active' };

    const existing = await db.seoMonitorOccurrence.findUnique({ where: { occurrenceKey: input.occurrenceKey } });

    if (!existing) {
      try {
        const created = await db.seoMonitorOccurrence.create({
          data: {
            jobKey: input.jobKey, occurrenceKey: input.occurrenceKey, scheduledFor: input.scheduledFor,
            trigger: input.trigger, requestedById: input.requestedById ?? null,
            status: 'RUNNING', claimedBy: WORKER_ID, claimedAt: now,
            leaseExpiresAt: new Date(now.getTime() + input.leaseMs), heartbeatAt: now,
            fenceToken: 1, startedAt: now, attempt: 1, maxAttempts: input.maxAttempts,
          },
        });
        return { ok: true, lease: lease(created) };
      } catch (error) {
        // Another worker inserted the same derived key first. That is the
        // coordination working, not an error worth surfacing.
        if (P2002(error)) return { ok: false, reason: 'already-claimed' };
        throw error;
      }
    }

    if (existing.cancelRequested) return { ok: false, reason: 'cancelled' };
    if (existing.status === 'RUNNING' && existing.leaseExpiresAt && existing.leaseExpiresAt > now) {
      return { ok: false, reason: 'already-claimed' };
    }
    if (!LIVE.includes(existing.status) && existing.status !== 'INTERRUPTED' && !existing.nextRetryAt) {
      // Already finished. A completed occurrence is never re-run under its key.
      return { ok: false, reason: 'already-claimed' };
    }
    if (existing.nextRetryAt && existing.nextRetryAt > now) return { ok: false, reason: 'already-claimed' };
    if (existing.retryAfter && existing.retryAfter > now) return { ok: false, reason: 'already-claimed' };

    // Re-claim: an expired lease, an interrupted run, or a scheduled retry.
    // `fenceToken` moves on, which is what disarms the previous owner.
    const takeover = existing.status === 'RUNNING' || existing.status === 'INTERRUPTED';
    const claimed = await db.seoMonitorOccurrence.updateMany({
      where: { id: existing.id, fenceToken: existing.fenceToken },
      data: {
        status: 'RUNNING', claimedBy: WORKER_ID, claimedAt: now,
        leaseExpiresAt: new Date(now.getTime() + input.leaseMs), heartbeatAt: now,
        fenceToken: { increment: 1 }, startedAt: existing.startedAt ?? now,
        attempt: takeover || existing.nextRetryAt ? existing.attempt + 1 : existing.attempt,
        maxAttempts: input.maxAttempts, nextRetryAt: null,
      },
    });
    if (claimed.count !== 1) return { ok: false, reason: 'already-claimed' };

    const fresh = await db.seoMonitorOccurrence.findUniqueOrThrow({ where: { id: existing.id } });
    if (takeover) {
      log.warn('seo.monitor.occurrence.recovered', { jobKey: input.jobKey, occurrenceKey: input.occurrenceKey, previousStatus: existing.status });
    }
    return { ok: true, lease: lease(fresh) };
  } finally {
    await lock.release();
  }
}

type OccurrenceRow = {
  id: string; jobKey: string; occurrenceKey: string; fenceToken: number;
  attempt: number; maxAttempts: number; leaseExpiresAt: Date | null;
};

const lease = (row: OccurrenceRow): Lease => ({
  occurrenceId: row.id, jobKey: row.jobKey, occurrenceKey: row.occurrenceKey,
  fenceToken: row.fenceToken, attempt: row.attempt, maxAttempts: row.maxAttempts,
  expiresAt: row.leaseExpiresAt ?? new Date(),
});

/**
 * Extend the lease. Returns false when ownership is gone — the caller must stop
 * and must not write results.
 */
export async function heartbeat(db: PrismaClient, held: Lease, leaseMs: number): Promise<boolean> {
  const now = new Date();
  const updated = await db.seoMonitorOccurrence.updateMany({
    where: { id: held.occurrenceId, claimedBy: WORKER_ID, fenceToken: held.fenceToken, status: 'RUNNING' },
    data: { heartbeatAt: now, leaseExpiresAt: new Date(now.getTime() + leaseMs) },
  });
  if (updated.count === 1) {
    held.expiresAt = new Date(now.getTime() + leaseMs);
    return true;
  }
  return false;
}

/** True when an administrator asked this run to stop. Checked at job checkpoints. */
export async function cancellationRequested(db: PrismaClient, held: Lease): Promise<boolean> {
  const row = await db.seoMonitorOccurrence.findUnique({
    where: { id: held.occurrenceId }, select: { cancelRequested: true },
  });
  return row?.cancelRequested === true;
}

export interface Completion {
  status: Extract<SeoMonitorStatus, 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'SKIPPED' | 'CANCELLED'>;
  partial?: boolean;
  skipReason?: string | null;
  errorCategory?: string | null;
  /** Already sanitized by the caller. */
  errorMessage?: string | null;
  summary?: Prisma.InputJsonValue;
  linkedAuditRunId?: string | null;
  linkedSyncRunId?: string | null;
  /** Provider `Retry-After`, persisted so the next claim honours it. */
  retryAfter?: Date | null;
  /** When set, the occurrence is left retryable instead of terminal. */
  nextRetryAt?: Date | null;
}

/**
 * Commit the result, fenced.
 *
 * THROWS `LeaseLostError` when the fence no longer matches. That is deliberate:
 * a worker that lost its lease must fail loudly rather than quietly discard the
 * fact that its results were rejected.
 */
export async function completeOccurrence(db: PrismaClient, held: Lease, outcome: Completion): Promise<void> {
  const now = new Date();
  const retrying = Boolean(outcome.nextRetryAt);
  const updated = await db.seoMonitorOccurrence.updateMany({
    where: { id: held.occurrenceId, claimedBy: WORKER_ID, fenceToken: held.fenceToken, status: 'RUNNING' },
    data: {
      status: retrying ? 'SCHEDULED' : outcome.status,
      completedAt: retrying ? null : now,
      durationMs: retrying ? null : undefined,
      partial: outcome.partial ?? false,
      skipReason: outcome.skipReason ?? null,
      errorCategory: outcome.errorCategory ?? null,
      errorMessage: outcome.errorMessage ?? null,
      summary: outcome.summary,
      linkedAuditRunId: outcome.linkedAuditRunId ?? undefined,
      linkedSyncRunId: outcome.linkedSyncRunId ?? undefined,
      retryAfter: outcome.retryAfter ?? undefined,
      nextRetryAt: outcome.nextRetryAt ?? null,
      // Releasing the lease on a terminal result keeps the stale sweep honest:
      // only live runs carry a future lease.
      leaseExpiresAt: retrying ? null : null,
    },
  });
  if (updated.count !== 1) throw new LeaseLostError();

  if (!retrying) {
    // Duration is measured from the row's own `startedAt`, so a restart cannot
    // produce a negative or invented figure.
    const row = await db.seoMonitorOccurrence.findUnique({ where: { id: held.occurrenceId }, select: { startedAt: true } });
    if (row?.startedAt) {
      await db.seoMonitorOccurrence.updateMany({
        where: { id: held.occurrenceId },
        data: { durationMs: Math.max(0, now.getTime() - row.startedAt.getTime()) },
      });
    }
  }
}

/**
 * Mark runs whose lease expired as INTERRUPTED (§08).
 *
 * It removes nothing and reconciles nothing: an interrupted run's partial work
 * stays exactly as it was written, and the next claim decides whether to retry.
 * Fenced on `fenceToken`, so a worker that is in fact alive and heart-beating
 * cannot be swept out from under itself.
 */
export async function recoverAbandoned(db: PrismaClient, now = new Date()): Promise<number> {
  const stale = await db.seoMonitorOccurrence.findMany({
    where: { status: 'RUNNING', leaseExpiresAt: { lt: now } },
    select: { id: true, fenceToken: true, jobKey: true, occurrenceKey: true, attempt: true, maxAttempts: true },
  });
  let recovered = 0;
  for (const row of stale) {
    const result = await db.seoMonitorOccurrence.updateMany({
      where: { id: row.id, fenceToken: row.fenceToken, status: 'RUNNING' },
      data: {
        status: 'INTERRUPTED', completedAt: now, leaseExpiresAt: null,
        errorCategory: 'interrupted',
        errorMessage: 'The worker stopped heart-beating and its lease expired. No result was committed.',
      },
    });
    if (result.count === 1) {
      recovered += 1;
      log.warn('seo.monitor.occurrence.interrupted', { jobKey: row.jobKey, occurrenceKey: row.occurrenceKey, attempt: row.attempt });
    }
  }
  return recovered;
}

/**
 * Run downstream writes under the fence.
 *
 * Checking the lease *before* a write (as `heartbeat` does) proves ownership at
 * that instant only; a lease that expires a millisecond later would still let
 * the stale worker write evidence, snapshots, findings and alerts. SEO-INT-10
 * §05 requires the fence to protect those rows, not merely the occurrence's
 * status column.
 *
 * So the ownership assertion and the writes share ONE transaction: the
 * `updateMany` is filtered on `(id, claimedBy, fenceToken, status)` exactly as
 * `heartbeat` and `completeOccurrence` are, and when it matches no row the
 * thrown `LeaseLostError` rolls the transaction back. A dispossessed worker
 * therefore leaves nothing behind — not a snapshot, not an alert, not a finding.
 *
 * `fn` receives the transaction client and MUST do all of its writes through it.
 */
export async function withFence<T>(
  db: PrismaClient,
  held: Lease,
  fn: (tx: PrismaClient) => Promise<T>,
): Promise<T> {
  const assertOwned = async (client: PrismaClient) => {
    const owned = await client.seoMonitorOccurrence.updateMany({
      where: { id: held.occurrenceId, claimedBy: WORKER_ID, fenceToken: held.fenceToken, status: 'RUNNING' },
      data: { heartbeatAt: new Date() },
    });
    if (owned.count !== 1) throw new LeaseLostError();
  };

  // Nested transactions are not available when `db` is already a transaction
  // client; there the caller's transaction is the atomic boundary.
  if (typeof (db as { $transaction?: unknown }).$transaction !== 'function') {
    await assertOwned(db);
    return fn(db);
  }

  return db.$transaction(async (tx) => {
    const client = tx as unknown as PrismaClient;
    await assertOwned(client);
    return fn(client);
  }, { timeout: 30_000 });
}
