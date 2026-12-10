import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

/**
 * SEO-INT-10 §05 — multi-instance coordination, proved on the DOWNSTREAM rows.
 *
 * SEO-INT-09 already proved the fence protects the occurrence's own status
 * column: `completeOccurrence` throws once the fence token moves. That is not
 * the guarantee §05 asks for. A dispossessed worker that can still write
 * snapshots, findings and alerts corrupts the history even though its status row
 * was rejected — the dashboard would show a clean handover on top of two
 * workers' interleaved observations.
 *
 * So this suite attacks `withFence` directly, through the real isolated test
 * database, because the guarantee is the DATABASE's: the ownership assertion and
 * the downstream writes are one transaction, and a failed assertion rolls the
 * writes back.
 *
 * Nothing here contacts a provider, submits a URL or activates a schedule.
 */

let prisma: PrismaClient;
let coordination: typeof import('../lib/seo-monitor/coordination');
let snapshots: typeof import('../lib/seo-monitor/snapshots');
let alerts: typeof import('../lib/seo-monitor/alerts');
let available = false;

if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    coordination = await import('../lib/seo-monitor/coordination');
    snapshots = await import('../lib/seo-monitor/snapshots');
    alerts = await import('../lib/seo-monitor/alerts');
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;

const TAG = 'seoint10fence';
const LANE = `${TAG}-property`;

pg('SEO-INT-10 §05 — the fence protects downstream rows', () => {
  const cleanup = async () => {
    await prisma.seoMonitorAlert.deleteMany({ where: { dedupeKey: { startsWith: TAG } } });
    await prisma.seoMonitorSnapshot.deleteMany({ where: { propertyKey: LANE } });
    await prisma.seoMonitorOccurrence.deleteMany({ where: { occurrenceKey: { startsWith: TAG } } });
  };

  beforeAll(cleanup);
  afterAll(cleanup);
  beforeEach(cleanup);

  const claim = async (suffix: string, jobKey = 'indexing-change-detection') => {
    const result = await coordination.claimOccurrence(prisma, {
      jobKey,
      occurrenceKey: `${TAG}:${suffix}`,
      scheduledFor: new Date(),
      trigger: 'schedule',
      requestedById: null,
      leaseMs: 60_000,
      maxAttempts: 1,
    });
    if (!result.ok) throw new Error(`claim failed: ${result.reason}`);
    return result.lease;
  };

  /** What a worker would write downstream: one observation plus one alert. */
  const downstream = (lease: { occurrenceId: string; jobKey: string }, now: Date) =>
    async (tx: PrismaClient) => {
      await snapshots.recordSnapshot(tx, {
        source: 'provider-evidence',
        providerKey: 'GOOGLE_SEARCH_CONSOLE',
        propertyKey: LANE,
        observedAt: now,
        complete: true,
        coverage: 42,
        metrics: { knownIndexed: 42 },
        occurrenceId: lease.occurrenceId,
      });
      return alerts.syncAlerts(
        tx,
        [{
          dedupeKey: `${TAG}:condition`,
          kind: 'provider-indexing-changed',
          severity: 'HIGH',
          title: 'Indexed count moved',
          evidence: 'Stored evidence changed between two observations.',
        }],
        ['provider-indexing-changed'],
        { occurrenceId: lease.occurrenceId, jobKey: lease.jobKey, now },
      );
    };

  const counts = async () => ({
    snapshots: await prisma.seoMonitorSnapshot.count({ where: { propertyKey: LANE } }),
    alerts: await prisma.seoMonitorAlert.count({ where: { dedupeKey: { startsWith: TAG } } }),
  });

  it('writes the snapshot and the alert while the lease is held', async () => {
    const lease = await claim('held');
    const result = await coordination.withFence(prisma, lease, downstream(lease, new Date()));
    expect(result.opened).toBe(1);
    expect(await counts()).toEqual({ snapshots: 1, alerts: 1 });
  });

  it('rolls BOTH the snapshot and the alert back when the fence token has moved', async () => {
    const lease = await claim('fenced-out');
    // A second worker re-claims after the lease expires: the fence token moves.
    await prisma.seoMonitorOccurrence.update({
      where: { id: lease.occurrenceId },
      data: { fenceToken: { increment: 1 } },
    });

    await expect(coordination.withFence(prisma, lease, downstream(lease, new Date())))
      .rejects.toBeInstanceOf(coordination.LeaseLostError);

    // The point of the test: NOTHING downstream survived. A pre-write heartbeat
    // check would have let both of these rows through.
    expect(await counts()).toEqual({ snapshots: 0, alerts: 0 });
  });

  it('rolls back when another worker owns the claim', async () => {
    const lease = await claim('stolen');
    await prisma.seoMonitorOccurrence.update({
      where: { id: lease.occurrenceId },
      data: { claimedBy: 'another-host:999:deadbeef' },
    });

    await expect(coordination.withFence(prisma, lease, downstream(lease, new Date())))
      .rejects.toBeInstanceOf(coordination.LeaseLostError);
    expect(await counts()).toEqual({ snapshots: 0, alerts: 0 });
  });

  it('rolls back once the occurrence has left RUNNING', async () => {
    const lease = await claim('already-complete');
    await coordination.completeOccurrence(prisma, lease, { status: 'COMPLETED' });

    await expect(coordination.withFence(prisma, lease, downstream(lease, new Date())))
      .rejects.toBeInstanceOf(coordination.LeaseLostError);
    expect(await counts()).toEqual({ snapshots: 0, alerts: 0 });
  });

  it('rolls the snapshot back when a LATER write in the same fenced batch fails', async () => {
    const lease = await claim('atomic');
    const now = new Date();
    await expect(coordination.withFence(prisma, lease, async (tx) => {
      await snapshots.recordSnapshot(tx, {
        source: 'provider-evidence',
        providerKey: 'GOOGLE_SEARCH_CONSOLE',
        propertyKey: LANE,
        observedAt: now,
        complete: true,
        coverage: 7,
        metrics: {},
        occurrenceId: lease.occurrenceId,
      });
      throw new Error('alert synchronization failed');
    })).rejects.toThrow(/alert synchronization failed/);

    // Snapshots and alerts are one unit of history; half of it is worse than
    // none, because the next run would compare against a figure nobody observed.
    expect(await counts()).toEqual({ snapshots: 0, alerts: 0 });
  });

  it('refreshes its own heartbeat while asserting ownership', async () => {
    const lease = await claim('heartbeat');
    const before = await prisma.seoMonitorOccurrence.findUniqueOrThrow({
      where: { id: lease.occurrenceId }, select: { heartbeatAt: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    await coordination.withFence(prisma, lease, async () => undefined);
    const after = await prisma.seoMonitorOccurrence.findUniqueOrThrow({
      where: { id: lease.occurrenceId }, select: { heartbeatAt: true },
    });
    expect(after.heartbeatAt!.getTime()).toBeGreaterThan(before.heartbeatAt!.getTime());
  });

  it('lets only one of two concurrent fenced batches write the shared lane', async () => {
    const first = await claim('concurrent-a');
    // A different job key: two occurrences of the SAME job are deliberately
    // refused by `conflictingJobKeys`, which is itself a coordination guarantee.
    const second = await claim('concurrent-b', 'freshness-check');
    // `second` is the live owner of its own occurrence; `first` is then
    // dispossessed of its own. Both target the SAME snapshot lane.
    await prisma.seoMonitorOccurrence.update({
      where: { id: first.occurrenceId }, data: { fenceToken: { increment: 1 } },
    });

    const now = new Date();
    const results = await Promise.allSettled([
      coordination.withFence(prisma, first, downstream(first, now)),
      coordination.withFence(prisma, second, downstream(second, now)),
    ]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);

    const row = await prisma.seoMonitorSnapshot.findFirstOrThrow({ where: { propertyKey: LANE } });
    // The surviving observation is attributed to the worker that still owned
    // its claim — not to the one whose lease had gone.
    expect(row.occurrenceId).toBe(second.occurrenceId);
    expect(await counts()).toEqual({ snapshots: 1, alerts: 1 });
  });
});
