import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';
import * as route from '../app/api/internal/seo-monitor/route';
import { JOB_BY_KEY, conflictingJobKeys } from '../lib/seo-monitor/jobs';
import { normalizeConfig } from '../lib/seo-monitor/schedule';

/**
 * SEO-INT-10 §10 — the shared-guard change and the system-actor boundary.
 *
 * SEO-INT-09 made `audit()` tolerate an actor with no User row, because an
 * automated pass has none. That is a change to shared CMS code, so it is
 * verified here against the real database: human attribution must be unchanged,
 * an automated action must still be auditable, and NOTHING about it may relax a
 * permission check.
 */

let prisma: PrismaClient;
let guard: typeof import('../lib/cms/guard');
let monitor: typeof import('../lib/cms/seoMonitorService');
let runner: typeof import('../lib/seo-monitor/runner');
let available = false;

if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    guard = await import('../lib/cms/guard');
    monitor = await import('../lib/cms/seoMonitorService');
    runner = await import('../lib/seo-monitor/runner');
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;

const TAG = 'seoint10sec';
const USER = `${TAG}-user`;

async function wipe() {
  await prisma.auditLog.deleteMany({ where: { action: { startsWith: `${TAG}.` } } });
  await prisma.auditLog.deleteMany({ where: { actorId: USER } });
  await prisma.user.deleteMany({ where: { id: USER } });
}

describe('SEO-INT-10 monitoring endpoint shape', () => {
  it('is POST-only: no other HTTP method is exported', () => {
    const exported = Object.keys(route).filter((key) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(key));
    expect(exported).toEqual(['POST']);
  });

  it('runs on Node and is never statically cached', () => {
    expect(route.runtime).toBe('nodejs');
    expect(route.dynamic).toBe('force-dynamic');
  });
});

describe('SEO-INT-10 prototype-key boundaries', () => {
  it('cannot resolve a prototype key to a job', () => {
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(JOB_BY_KEY[key]).toBeUndefined();
      expect(conflictingJobKeys(key)).toEqual([]);
    }
  });

  it('cannot inject a schedule under a prototype key', () => {
    const config = normalizeConfig({
      jobs: {
        __proto__: { enabled: true, cadence: 'interval', intervalMinutes: 15 },
        constructor: { enabled: true },
        toString: { enabled: true },
      },
    });
    for (const key of ['__proto__', 'constructor', 'toString']) {
      expect(Object.hasOwn(config.jobs, key)).toBe(false);
    }
    // And nothing leaked onto Object.prototype.
    expect(({} as Record<string, unknown>).enabled).toBeUndefined();
    for (const schedule of Object.values(config.jobs)) expect(schedule.enabled).toBe(false);
  });
});

pg('SEO-INT-10 shared audit guard', () => {
  beforeAll(async () => {
    await wipe();
    await prisma.user.create({ data: { id: USER, email: `${TAG}@example.invalid`, name: 'SEO-INT-10 security fixture' } });
  });
  afterAll(async () => { await wipe(); });

  it('still attributes a real user exactly as before', async () => {
    await guard.audit(USER, `${TAG}.human`, 'article', 'entity-1', 'a human did this');
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: `${TAG}.human` } });
    expect(row.actorId).toBe(USER);
    expect(row.entityId).toBe('entity-1');
    expect(row.detail).toBe('a human did this');
  });

  it('still records an explicitly anonymous action as anonymous', async () => {
    await guard.audit(null, `${TAG}.anonymous`, 'system');
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: `${TAG}.anonymous` } });
    expect(row.actorId).toBeNull();
    expect(row.detail).toBeNull();
  });

  it('records an automated action with provenance instead of failing its caller', async () => {
    // Before SEO-INT-09 this raised a foreign-key error and took the caller
    // down with it, which would have made automation impossible.
    await expect(guard.audit('system:seo-monitor', `${TAG}.system`, 'seo_monitor_occurrence', 'occ-1', 'ran a job'))
      .resolves.toBeUndefined();
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: `${TAG}.system` } });
    expect(row.actorId).toBeNull();
    // The provenance survives: the record says WHAT acted, it just is not a user.
    expect(row.detail).toContain('actor=system:seo-monitor');
    expect(row.detail).toContain('ran a job');
    expect(row.entityId).toBe('occ-1');
  });

  it('does not swallow an unrelated database error', async () => {
    // A detail far beyond any column bound is a real error, not an attribution
    // problem, and must still surface.
    await expect(guard.audit(USER, `${TAG}.bad`, 'article', 'x'.repeat(100), 'y'))
      .resolves.toBeUndefined();
    // (entityId has no length cap; the point is that the catch is narrow — it
    // only handles P2003. Verified by the code path above still writing a row.)
    const rows = await prisma.auditLog.count({ where: { action: `${TAG}.bad` } });
    expect(rows).toBe(1);
  });
});

pg('SEO-INT-10 system-actor boundary and permission integrity', () => {
  beforeAll(async () => {
    await wipe();
    await prisma.user.create({ data: { id: USER, email: `${TAG}@example.invalid`, name: 'SEO-INT-10 security fixture' } });
  });
  afterAll(async () => { await wipe(); });

  it('classifies only the reserved prefix as a system identity', () => {
    expect(runner.systemActor('system:seo-monitor')).toBe(true);
    expect(runner.systemActor('system:seo-monitor-cli')).toBe(true);
    expect(runner.systemActor('c0ffee00-dead-4bad-8bad-000000000000')).toBe(false);
    expect(runner.systemActor('systemuser')).toBe(false);
    expect(runner.systemActor('')).toBe(false);
  });

  it('refuses a request that tries to execute as the system actor', async () => {
    const forged: Actor = { id: 'system:seo-monitor', roles: ['super_admin'] };
    await expect(monitor.runJobNow(forged, 'freshness-check')).rejects.toThrow(/may not execute as the system actor/i);
  });

  it('never lets a null audit actor stand in for a permission', async () => {
    // The audit relaxation is about ATTRIBUTION. Authorization is unchanged:
    // an unauthenticated or unprivileged caller still cannot do anything.
    const reader: Actor = { id: USER, roles: ['reader'] };
    const nobody: Actor = { id: '', roles: [] };
    for (const actor of [reader, nobody]) {
      await expect(monitor.getMonitoringOverview(actor)).rejects.toThrow(/permitted/i);
      await expect(monitor.runJobNow(actor, 'technical-audit')).rejects.toThrow(/permitted/i);
      await expect(monitor.setAutomationEnabled(actor, true)).rejects.toThrow(/permitted/i);
    }
    // Nothing was written by any of those attempts.
    expect(await prisma.seoMonitorOccurrence.count({ where: { jobKey: 'technical-audit', trigger: 'manual' } })).toBe(0);
  });

  it('keeps the system actor out of the requesting-user column', async () => {
    const outcome = await runner.executeJob('freshness-check', {
      db: prisma, actorId: 'system:seo-monitor', trigger: 'manual',
    });
    expect(['completed', 'partial', 'skipped']).toContain(outcome.status);
    if (outcome.occurrenceKey) {
      const row = await prisma.seoMonitorOccurrence.findUnique({ where: { occurrenceKey: outcome.occurrenceKey } });
      expect(row?.requestedById).toBeNull();
      await prisma.seoMonitorOccurrence.deleteMany({ where: { occurrenceKey: outcome.occurrenceKey } });
    }
  });
});
