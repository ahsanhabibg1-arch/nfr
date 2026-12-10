import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';
import type { AlertCandidate } from '../lib/seo-monitor/detection';

/**
 * SEO-INT-09 §05 — the coordination, snapshot and alert guarantees, against the
 * REAL isolated test database.
 *
 * These are the claims that cannot be proved with a unit test, because the
 * guarantee is the DATABASE's: a unique key decides a race, a fence token
 * disarms an expired worker, a unique index over non-null columns rejects a
 * duplicate day. `vitest.config.ts` points DATABASE_URL at the disposable test
 * database and blanks it when there is none, so this suite self-skips rather
 * than ever touching development or production data.
 *
 * Nothing here contacts a provider, submits a URL, writes to R2 or activates a
 * recurring job.
 */

let prisma: PrismaClient;
let coordination: typeof import('../lib/seo-monitor/coordination');
let snapshots: typeof import('../lib/seo-monitor/snapshots');
let alerts: typeof import('../lib/seo-monitor/alerts');
let service: typeof import('../lib/cms/seoMonitorService');
let available = false;

if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    coordination = await import('../lib/seo-monitor/coordination');
    snapshots = await import('../lib/seo-monitor/snapshots');
    alerts = await import('../lib/seo-monitor/alerts');
    service = await import('../lib/cms/seoMonitorService');
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;

const TAG = 'seoint09';
const USER = `${TAG}-user`;
const KEY = (suffix: string) => `${TAG}:${suffix}`;

/** `super_admin` holds every SEO permission; the others are the real narrow roles. */
const admin: Actor = { id: USER, roles: ['super_admin'] };
/** `author` has seo.audit.view and nothing else SEO-related. */
const viewer: Actor = { id: USER, roles: ['author'] };
/** `editor` may run a site audit but may not configure anything. */
const editor: Actor = { id: USER, roles: ['editor'] };
const reader: Actor = { id: USER, roles: ['reader'] };

const candidate = (over: Partial<AlertCandidate> = {}): AlertCandidate => ({
  dedupeKey: KEY('condition-a'),
  kind: 'internal-links-broken',
  severity: 'HIGH',
  title: 'Three internal links point at a missing page',
  evidence: 'The stored link graph reports 3 links whose target does not resolve.',
  ...over,
});

async function cleanup() {
  await prisma.seoMonitorAlert.deleteMany({ where: { dedupeKey: { startsWith: TAG } } });
  await prisma.seoMonitorSnapshot.deleteMany({ where: { source: { startsWith: TAG } } });
  await prisma.seoMonitorAlert.deleteMany({ where: { occurrence: { occurrenceKey: { startsWith: TAG } } } });
  await prisma.seoMonitorSnapshot.deleteMany({ where: { occurrence: { occurrenceKey: { startsWith: TAG } } } });
  await prisma.seoMonitorOccurrence.deleteMany({ where: { occurrenceKey: { startsWith: TAG } } });
  await prisma.auditLog.deleteMany({ where: { actorId: USER } });
  await prisma.user.deleteMany({ where: { id: USER } });
}

pg('SEO-INT-09 occurrence claims and leases', () => {
  beforeAll(async () => {
    await cleanup();
    await prisma.user.create({ data: { id: USER, email: `${TAG}@example.invalid`, name: 'SEO-INT-09 fixture' } });
  });
  afterAll(async () => { await cleanup(); });
  beforeEach(async () => {
    await prisma.seoMonitorOccurrence.deleteMany({ where: { occurrenceKey: { startsWith: TAG } } });
  });

  const claim = (occurrenceKey: string, over: Partial<Parameters<typeof coordination.claimOccurrence>[1]> = {}) =>
    coordination.claimOccurrence(prisma, {
      jobKey: 'technical-audit', occurrenceKey, scheduledFor: new Date(),
      trigger: 'schedule', requestedById: USER, leaseMs: 60_000, maxAttempts: 3, ...over,
    });

  it('lets exactly one of two concurrent claims win the same occurrence', async () => {
    const key = KEY('race-1');
    const [a, b] = await Promise.all([claim(key), claim(key)]);
    const winners = [a, b].filter((r) => r.ok);
    expect(winners).toHaveLength(1);
    const loser = [a, b].find((r) => !r.ok);
    expect(loser && !loser.ok && loser.reason).toMatch(/already-claimed|lock-unavailable|conflicting-run-active/);
    // One row, not two: the derived key is the claim primitive.
    expect(await prisma.seoMonitorOccurrence.count({ where: { occurrenceKey: key } })).toBe(1);
  });

  it('refuses a second claim while the first lease is still live', async () => {
    const key = KEY('live-lease');
    const first = await claim(key);
    expect(first.ok).toBe(true);
    const second = await claim(key);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe('already-claimed');
  });

  it('will not let a manual run overlap a live run of a conflicting job', async () => {
    const audit = await claim(KEY('audit-live'), { jobKey: 'technical-audit' });
    expect(audit.ok).toBe(true);
    // link-analysis conflicts with technical-audit; Run Now is not a shortcut.
    const linking = await claim(KEY('link-manual'), { jobKey: 'link-analysis', trigger: 'manual' });
    expect(linking.ok).toBe(false);
    if (!linking.ok) expect(linking.reason).toBe('conflicting-run-active');
  });

  it('marks a run whose lease expired as interrupted, deleting nothing', async () => {
    const key = KEY('abandoned');
    const claimed = await claim(key);
    expect(claimed.ok).toBe(true);

    // Simulate a worker that stopped heart-beating.
    await prisma.seoMonitorOccurrence.updateMany({
      where: { occurrenceKey: key }, data: { leaseExpiresAt: new Date(Date.now() - 60_000) },
    });
    const recovered = await coordination.recoverAbandoned(prisma);
    expect(recovered).toBeGreaterThanOrEqual(1);

    const row = await prisma.seoMonitorOccurrence.findUniqueOrThrow({ where: { occurrenceKey: key } });
    expect(row.status).toBe('INTERRUPTED');
    expect(row.errorCategory).toBe('interrupted');
    expect(row.leaseExpiresAt).toBeNull();
    // The row survives: recovery reconciles state, it does not remove history.
    expect(row.startedAt).not.toBeNull();
  });

  it('leaves a live, heart-beating run alone', async () => {
    const key = KEY('healthy');
    const claimed = await claim(key);
    expect(claimed.ok).toBe(true);
    const recovered = await coordination.recoverAbandoned(prisma);
    const row = await prisma.seoMonitorOccurrence.findUniqueOrThrow({ where: { occurrenceKey: key } });
    expect(row.status).toBe('RUNNING');
    expect(recovered).toBe(0);
  });

  it('stops an expired worker from committing a stale result (fencing)', async () => {
    const key = KEY('fenced');
    const first = await claim(key);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const staleLease = first.lease;

    // Its lease expires and the occurrence is recovered, then re-claimed. The
    // fence token moves on, which is what disarms the previous owner.
    await prisma.seoMonitorOccurrence.updateMany({
      where: { occurrenceKey: key }, data: { leaseExpiresAt: new Date(Date.now() - 60_000) },
    });
    await coordination.recoverAbandoned(prisma);
    const second = await claim(key);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.lease.fenceToken).toBeGreaterThan(staleLease.fenceToken);

    // The old worker now fails LOUDLY rather than silently overwriting.
    await expect(coordination.completeOccurrence(prisma, staleLease, { status: 'COMPLETED', summary: { bogus: true } }))
      .rejects.toThrow(coordination.LeaseLostError);

    // And its heartbeat reports the loss instead of extending anything.
    expect(await coordination.heartbeat(prisma, staleLease, 60_000)).toBe(false);

    // The surviving row belongs to the NEW claim and carries no stale summary.
    const row = await prisma.seoMonitorOccurrence.findUniqueOrThrow({ where: { occurrenceKey: key } });
    expect(row.status).toBe('RUNNING');
    expect(row.summary).toBeNull();
  });

  it('records a completion with a measured duration the row itself supports', async () => {
    const key = KEY('completes');
    const claimed = await claim(key);
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    await coordination.completeOccurrence(prisma, claimed.lease, { status: 'COMPLETED', summary: { checked: 7 } });
    const row = await prisma.seoMonitorOccurrence.findUniqueOrThrow({ where: { occurrenceKey: key } });
    expect(row.status).toBe('COMPLETED');
    expect(row.completedAt).not.toBeNull();
    expect(row.durationMs).not.toBeNull();
    expect(row.durationMs!).toBeGreaterThanOrEqual(0);
    expect(row.leaseExpiresAt).toBeNull();
    expect(row.summary).toEqual({ checked: 7 });
  });

  it('never re-runs a completed occurrence under its own key', async () => {
    const key = KEY('terminal');
    const claimed = await claim(key);
    if (!claimed.ok) throw new Error('fixture claim failed');
    await coordination.completeOccurrence(prisma, claimed.lease, { status: 'COMPLETED' });
    const again = await claim(key);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.reason).toBe('already-claimed');
  });

  it('refuses to claim an occurrence an administrator asked to cancel', async () => {
    const key = KEY('cancelled');
    const claimed = await claim(key);
    if (!claimed.ok) throw new Error('fixture claim failed');
    await coordination.completeOccurrence(prisma, claimed.lease, { status: 'FAILED', nextRetryAt: new Date(Date.now() - 1_000) });
    await prisma.seoMonitorOccurrence.updateMany({ where: { occurrenceKey: key }, data: { cancelRequested: true } });
    const again = await claim(key);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.reason).toBe('cancelled');
  });
});

pg('SEO-INT-09 historical snapshots', () => {
  const source = 'website-policy' as const;
  const day = new Date('2026-12-09T15:00:00Z');

  beforeAll(async () => {
    await cleanup();
    await prisma.user.create({ data: { id: USER, email: `${TAG}@example.invalid`, name: 'SEO-INT-09 fixture' } });
  });
  afterAll(async () => { await cleanup(); });

  const wipe = () => prisma.seoMonitorSnapshot.deleteMany({ where: { day: snapshots.utcDay(day) } });
  beforeEach(wipe);

  it('keeps one row per day and lane even though the provider columns are "empty"', async () => {
    // THE POSTGRES HAZARD: with nullable providerKey/propertyKey every NULL
    // compares distinct, so a unique index would not stop a second row. They
    // are NOT NULL with a "" default precisely so this holds.
    const first = await snapshots.recordSnapshot(prisma, {
      source, observedAt: day, complete: true, coverage: 100, metrics: { discoveredResources: 10 },
    });
    const second = await snapshots.recordSnapshot(prisma, {
      source, observedAt: new Date('2026-12-09T22:00:00Z'), complete: true, coverage: 100, metrics: { discoveredResources: 12 },
    });
    expect(first).toBe('created');
    expect(second).toBe('updated');
    const rows = await prisma.seoMonitorSnapshot.findMany({ where: { day: snapshots.utcDay(day), source } });
    expect(rows).toHaveLength(1);
    expect(rows[0].providerKey).toBe('');
    expect(rows[0].propertyKey).toBe('');
    expect((rows[0].metrics as Record<string, number>).discoveredResources).toBe(12);
  });

  it('rejects a duplicate day/lane row at the database level', async () => {
    const identity = { day: snapshots.utcDay(day), source, providerKey: '', propertyKey: '' };
    await prisma.seoMonitorSnapshot.create({
      data: { ...identity, observedAt: day, complete: true, coverage: 1, metrics: {} },
    });
    await expect(prisma.seoMonitorSnapshot.create({
      data: { ...identity, observedAt: day, complete: true, coverage: 1, metrics: {} },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('keeps provider lanes and the website-policy lane apart', async () => {
    await snapshots.recordSnapshot(prisma, { source, observedAt: day, complete: true, coverage: 100, metrics: { a: 1 } });
    await snapshots.recordSnapshot(prisma, {
      source: 'provider-evidence', providerKey: 'GOOGLE_SEARCH_CONSOLE', propertyKey: 'https://nfrguide.com/',
      observedAt: day, complete: false, coverage: 30, metrics: { knownIndexed: 5 },
    });
    await snapshots.recordSnapshot(prisma, {
      source: 'provider-evidence', providerKey: 'BING_WEBMASTER', propertyKey: 'https://nfrguide.com/',
      observedAt: day, complete: false, coverage: 20, metrics: { knownIndexed: 3 },
    });
    const rows = await prisma.seoMonitorSnapshot.findMany({ where: { day: snapshots.utcDay(day) } });
    expect(rows).toHaveLength(3);
  });

  it('refuses to let a partial observation overwrite a complete one', async () => {
    await snapshots.recordSnapshot(prisma, { source, observedAt: day, complete: true, coverage: 100, metrics: { discoveredResources: 50 } });
    const outcome = await snapshots.recordSnapshot(prisma, {
      source, observedAt: new Date('2026-12-09T23:00:00Z'), complete: false, coverage: 10, metrics: { discoveredResources: 4 },
    });
    expect(outcome).toBe('kept-existing');
    const row = await prisma.seoMonitorSnapshot.findFirstOrThrow({ where: { day: snapshots.utcDay(day), source } });
    expect(row.complete).toBe(true);
    expect(row.coverage).toBe(100);
    expect((row.metrics as Record<string, number>).discoveredResources).toBe(50);
  });

  it('refuses a strictly lower-coverage observation even when both are partial', async () => {
    await snapshots.recordSnapshot(prisma, { source, observedAt: day, complete: false, coverage: 60, metrics: { x: 1 } });
    expect(await snapshots.recordSnapshot(prisma, { source, observedAt: day, complete: false, coverage: 20, metrics: { x: 2 } }))
      .toBe('kept-existing');
    expect(await snapshots.recordSnapshot(prisma, { source, observedAt: day, complete: false, coverage: 90, metrics: { x: 3 } }))
      .toBe('updated');
  });

  it('preserves the observation timestamp, not the time the row was written', async () => {
    const observedAt = new Date('2026-12-09T04:05:06Z');
    await snapshots.recordSnapshot(prisma, { source, observedAt, complete: true, coverage: 100, metrics: {} });
    const row = await prisma.seoMonitorSnapshot.findFirstOrThrow({ where: { day: snapshots.utcDay(day), source } });
    expect(row.observedAt.toISOString()).toBe(observedAt.toISOString());
  });
});

pg('SEO-INT-09 alert lifecycle', () => {
  beforeAll(async () => {
    await cleanup();
    await prisma.user.create({ data: { id: USER, email: `${TAG}@example.invalid`, name: 'SEO-INT-09 fixture' } });
  });
  afterAll(async () => { await cleanup(); });
  beforeEach(async () => {
    await prisma.seoMonitorAlert.deleteMany({ where: { dedupeKey: { startsWith: TAG } } });
  });

  const scope = ['internal-links-broken'];

  it('does not raise a second alert for an unchanged condition', async () => {
    const first = await alerts.syncAlerts(prisma, [candidate()], scope, { jobKey: 'link-analysis' });
    const second = await alerts.syncAlerts(prisma, [candidate({ evidence: 'Still 3 links.' })], scope, { jobKey: 'link-analysis' });
    expect(first.opened).toBe(1);
    expect(second.opened).toBe(0);
    expect(second.refreshed).toBe(1);

    const rows = await prisma.seoMonitorAlert.findMany({ where: { dedupeKey: KEY('condition-a') } });
    expect(rows).toHaveLength(1);
    expect(rows[0].occurrences).toBe(2);
    expect(rows[0].evidence).toBe('Still 3 links.');
    expect(rows[0].cycle).toBe(1);
  });

  it('resolves a condition that was evaluated and is no longer present', async () => {
    await alerts.syncAlerts(prisma, [candidate()], scope, {});
    const cleared = await alerts.syncAlerts(prisma, [], scope, {});
    expect(cleared.resolved).toBe(1);
    const row = await prisma.seoMonitorAlert.findFirstOrThrow({ where: { dedupeKey: KEY('condition-a') } });
    expect(row.resolvedAt).not.toBeNull();
    expect(row.resolutionNote).toMatch(/no longer observed/i);
  });

  it('never resolves a condition whose kind was not evaluated this pass', async () => {
    await alerts.syncAlerts(prisma, [candidate()], scope, {});
    // A pass that could only check Bing must not silently "fix" a link alert.
    const other = await alerts.syncAlerts(prisma, [], ['provider-indexing-changed'], {});
    expect(other.resolved).toBe(0);
    const row = await prisma.seoMonitorAlert.findFirstOrThrow({ where: { dedupeKey: KEY('condition-a') } });
    expect(row.resolvedAt).toBeNull();
  });

  it('raises a recurrence as a new cycle rather than reviving the old episode', async () => {
    await alerts.syncAlerts(prisma, [candidate()], scope, {});
    await alerts.syncAlerts(prisma, [], scope, {});
    const back = await alerts.syncAlerts(prisma, [candidate()], scope, {});
    expect(back.recurred).toBe(1);

    const rows = await prisma.seoMonitorAlert.findMany({
      where: { dedupeKey: KEY('condition-a') }, orderBy: { cycle: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0].cycle).toBe(1);
    expect(rows[0].resolvedAt).not.toBeNull();
    expect(rows[1].cycle).toBe(2);
    expect(rows[1].resolvedAt).toBeNull();
    // The closed episode keeps its history instead of being rewritten.
    expect(rows[0].detectedAt.getTime()).toBeLessThanOrEqual(rows[1].detectedAt.getTime());
  });

  it('rejects a duplicate cycle at the database level', async () => {
    await alerts.syncAlerts(prisma, [candidate()], scope, {});
    await expect(prisma.seoMonitorAlert.create({
      data: {
        dedupeKey: KEY('condition-a'), cycle: 1, kind: 'internal-links-broken', severity: 'HIGH',
        title: 'duplicate', evidence: 'duplicate',
      },
    })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('acknowledges without resolving, and the badge reflects that', async () => {
    await alerts.syncAlerts(prisma, [candidate()], scope, {});
    const before = await alerts.alertBadgeCounts(prisma);
    expect(before.unacknowledged).toBeGreaterThanOrEqual(1);

    const row = await prisma.seoMonitorAlert.findFirstOrThrow({ where: { dedupeKey: KEY('condition-a') } });
    expect(await service.acknowledge(admin, row.id)).toEqual({ acknowledged: true });

    const after = await prisma.seoMonitorAlert.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.acknowledgedAt).not.toBeNull();
    expect(after.acknowledgedById).toBe(USER);
    // READING IS NOT FIXING. The condition is still open.
    expect(after.resolvedAt).toBeNull();
    expect((await alerts.alertBadgeCounts(prisma)).open).toBeGreaterThanOrEqual(1);
  });

  it('keeps acknowledgement shared, not per-user, and idempotent', async () => {
    await alerts.syncAlerts(prisma, [candidate()], scope, {});
    const row = await prisma.seoMonitorAlert.findFirstOrThrow({ where: { dedupeKey: KEY('condition-a') } });
    await service.acknowledge(admin, row.id);
    const first = await prisma.seoMonitorAlert.findUniqueOrThrow({ where: { id: row.id } });
    // A second administrator acknowledging again changes nothing: there is ONE
    // acknowledgement per alert, which is why the UI must not say "unread".
    expect(await service.acknowledge({ id: USER, roles: ['super_admin'] }, row.id)).toEqual({ acknowledged: false });
    const second = await prisma.seoMonitorAlert.findUniqueOrThrow({ where: { id: row.id } });
    expect(second.acknowledgedAt?.toISOString()).toBe(first.acknowledgedAt?.toISOString());
  });

  it('acknowledges everything open at once without resolving any of it', async () => {
    await alerts.syncAlerts(prisma, [
      candidate(),
      candidate({ dedupeKey: KEY('condition-b'), title: 'Second condition', evidence: 'Another condition.' }),
    ], scope, {});
    const result = await service.acknowledgeAll(admin);
    expect(result.count).toBeGreaterThanOrEqual(2);
    const rows = await prisma.seoMonitorAlert.findMany({ where: { dedupeKey: { startsWith: TAG } } });
    for (const row of rows) {
      expect(row.acknowledgedAt).not.toBeNull();
      expect(row.resolvedAt).toBeNull();
    }
  });
});

pg('SEO-INT-09 permissions and dashboard safety', () => {
  beforeAll(async () => {
    await cleanup();
    await prisma.user.create({ data: { id: USER, email: `${TAG}@example.invalid`, name: 'SEO-INT-09 fixture' } });
  });
  afterAll(async () => { await cleanup(); });

  it('denies a reader every monitoring read', async () => {
    await expect(service.getMonitoringOverview(reader)).rejects.toThrow(/permitted/i);
    await expect(service.getExecutionHistory(reader)).rejects.toThrow(/permitted/i);
    await expect(service.getHistory(reader)).rejects.toThrow(/permitted/i);
    await expect(service.getAlerts(reader)).rejects.toThrow(/permitted/i);
    await expect(service.getRetentionReport(reader)).rejects.toThrow(/permitted/i);
  });

  it('lets a viewer read but not configure anything', async () => {
    const overview = await service.getMonitoringOverview(viewer);
    expect(overview.canEditConfig).toBe(false);
    expect(overview.canRunSite).toBe(false);
    await expect(service.setAutomationEnabled(viewer, true)).rejects.toThrow(/permitted/i);
    await expect(service.updateJobSchedule(viewer, { jobKey: 'technical-audit', enabled: true })).rejects.toThrow(/permitted/i);
    await expect(service.updateMonitorSettings(viewer, { leaseMinutes: 60 })).rejects.toThrow(/permitted/i);
    await expect(service.recoverInterrupted(viewer)).rejects.toThrow(/permitted/i);
    await expect(service.runJobNow(viewer, 'technical-audit')).rejects.toThrow(/permitted/i);
  });

  it('separates the site-run permission from the provider-run permission', async () => {
    const overview = await service.getMonitoringOverview(editor);
    expect(overview.canRunSite).toBe(true);
    expect(overview.canRunProvider).toBe(false);
    expect(overview.canEditConfig).toBe(false);
    // An editor may not start a Google job, whatever the UI shows.
    await expect(service.runJobNow(editor, 'gsc-url-inspection')).rejects.toThrow(/permitted/i);
    const google = overview.jobs.find((row) => row.job.key === 'gsc-url-inspection');
    expect(google?.canRunNow).toBe(false);
  });

  it('rejects an unknown job key instead of guessing', async () => {
    await expect(service.runJobNow(admin, 'definitely-not-a-job')).rejects.toThrow(/Unknown monitoring job/i);
    await expect(service.updateJobSchedule(admin, { jobKey: '__proto__', enabled: true })).rejects.toThrow(/Unknown monitoring job/i);
  });

  it('ships dormant: automation off, every job disabled, nothing scheduled', async () => {
    const overview = await service.getMonitoringOverview(admin);
    expect(overview.automationEnabled).toBe(false);
    expect(overview.dormant).toBe(true);
    expect(overview.totals.enabledJobs).toBe(0);
    expect(overview.jobs).toHaveLength(11);
    for (const row of overview.jobs) {
      expect(row.schedule.enabled).toBe(false);
      expect(row.nextDueAt).toBeNull();
    }
  });

  it('never sends a worker identity or a configuration value to the browser', async () => {
    const key = KEY('leak-check');
    const claimed = await coordination.claimOccurrence(prisma, {
      jobKey: 'freshness-check', occurrenceKey: key, scheduledFor: new Date(),
      trigger: 'schedule', requestedById: USER, leaseMs: 60_000, maxAttempts: 1,
    });
    expect(claimed.ok).toBe(true);

    const history = await service.getExecutionHistory(admin, { jobKey: 'freshness-check' });
    const row = history.rows.find((item) => item.occurrenceKey === key);
    expect(row).toBeDefined();
    // `claimedBy` is reduced to a boolean: the host identity is infrastructure
    // detail with no business being in a browser payload.
    expect(row).not.toHaveProperty('claimedBy');
    expect(row!.claimed).toBe(true);

    const serialized = JSON.stringify(await service.getMonitoringOverview(admin));
    expect(serialized).not.toContain(coordination.WORKER_ID);
    // Readiness names variables; it never carries their values.
    for (const value of [process.env.DATABASE_URL, process.env.SEARCH_CREDENTIAL_MASTER_KEYS].filter(Boolean)) {
      expect(serialized).not.toContain(value as string);
    }
    await prisma.seoMonitorOccurrence.deleteMany({ where: { occurrenceKey: key } });
  });

  it('opening the dashboard executes nothing', async () => {
    const before = await prisma.seoMonitorOccurrence.count();
    const snapshotsBefore = await prisma.seoMonitorSnapshot.count();
    await service.getMonitoringOverview(admin);
    await service.getExecutionHistory(admin);
    await service.getHistory(admin);
    await service.getAlerts(admin);
    await service.getRetentionReport(admin);
    expect(await prisma.seoMonitorOccurrence.count()).toBe(before);
    expect(await prisma.seoMonitorSnapshot.count()).toBe(snapshotsBefore);
  });

  it('skips a provider job safely instead of failing or calling a provider', async () => {
    // No Google or Bing credentials are configured in this stage, so the job
    // must decline with a recorded reason — a skip is an outcome, not a failure.
    const outcome = await service.runJobNow(admin, 'gsc-url-inspection');
    expect(outcome.status).toBe('skipped');
    expect(outcome.reason).toBeTruthy();
    if (outcome.occurrenceKey) {
      const row = await prisma.seoMonitorOccurrence.findUnique({ where: { occurrenceKey: outcome.occurrenceKey } });
      if (row) {
        expect(['SKIPPED', 'SCHEDULED']).toContain(row.status);
        expect(row.errorMessage).toBeNull();
        await prisma.seoMonitorOccurrence.deleteMany({ where: { id: row.id } });
      }
    }
  });

  it('reports retention without deleting anything', async () => {
    const before = await prisma.seoMonitorAlert.count();
    const report = await service.getRetentionReport(admin);
    expect(report.automaticDeletionEnabled).toBe(false);
    expect(report.tables).toHaveLength(3);
    for (const table of report.tables) {
      expect(table.windowDays).toBeGreaterThan(0);
      expect(table.beyondWindow).toBeLessThanOrEqual(table.total);
    }
    expect(await prisma.seoMonitorAlert.count()).toBe(before);
  });
});
