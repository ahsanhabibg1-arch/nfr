import { describe, expect, it } from 'vitest';
import type { PrismaClient, AnalyticsProvider } from '@prisma/client';
import { chunk, dedupePerformanceRows, type PerformanceRowInput } from '../lib/search-engines/syncBudget';

/**
 * SEO-SYNC-FIX-01-R Gate 01-D — the two persistence implementations, same input.
 *
 * The first benchmark compared a pre-fix run against a post-fix run whose
 * fixture had a different unique-key distribution, which is not a fair
 * comparison. This one builds ONE row set, then writes it twice: once with the
 * per-row `prisma.upsert` loop the old code used, verbatim, and once through
 * the batched statement. Same rows, same distinct tuples, same database, same
 * process.
 *
 * MEASURED, NOT ESTIMATED — and measured against a LOCAL PostgreSQL over
 * loopback. Production's database is remote, where each round trip costs a
 * network hop instead of a loopback one; the round-trip COUNT is the quantity
 * that carries over, not the millisecond figure.
 */

const GOOGLE = 'GOOGLE_SEARCH_CONSOLE' as const;
const PROPERTY = 'sc-domain:bench.invalid';
const USER = 'syncbench-user';
let prisma: PrismaClient; let available = false;
if (process.env.DATABASE_URL) {
  try { prisma = (await import('../lib/db')).prisma as PrismaClient; await prisma.$queryRaw`SELECT 1`; available = true; } catch { available = false; }
}
const pg = available ? describe : describe.skip;

/** `distinct` unique tuples, then `repeats` duplicates of each: a real GSC shape. */
function rowSet(distinct: number, repeats = 1): PerformanceRowInput[] {
  const out: PerformanceRowInput[] = [];
  for (let r = 0; r < repeats; r++) {
    for (let i = 0; i < distinct; i++) {
      const day = new Date('2026-11-17T00:00:00Z');
      day.setUTCDate(day.getUTCDate() + (i % 29));
      out.push({ day: day.toISOString().slice(0, 10), grain: 'QUERY', query: `term ${i}`, clicks: i % 7, impressions: i * 3, ctr: 0.0321, position: 8.44 });
    }
  }
  return out;
}

/** The pre-fix loop, verbatim, so the comparison is against real old behaviour. */
async function perRowUpsert(rows: readonly PerformanceRowInput[], connectionId: string, syncRunId: string) {
  let count = 0;
  for (const row of rows) {
    await prisma.searchPerformanceRow.upsert({
      where: { provider_propertyRef_day_grain_query_page_country_device: { provider: GOOGLE as AnalyticsProvider, propertyRef: PROPERTY, day: new Date(`${row.day}T00:00:00Z`), grain: row.grain, query: row.query ?? '', page: row.page ?? '', country: row.country ?? '', device: row.device ?? '' } },
      create: { connectionId, syncRunId, provider: GOOGLE as AnalyticsProvider, propertyRef: PROPERTY, day: new Date(`${row.day}T00:00:00Z`), grain: row.grain, query: row.query ?? '', page: row.page ?? '', country: row.country ?? '', device: row.device ?? '', clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position },
      update: { syncRunId, clicks: row.clicks, impressions: row.impressions, ctr: row.ctr, position: row.position },
    });
    count++;
  }
  return count;
}

async function clearRows() { await prisma.searchPerformanceRow.deleteMany({ where: { propertyRef: PROPERTY } }); }
async function setup() {
  await clearRows();
  await prisma.analyticsSyncRun.deleteMany({ where: { syncKind: 'bench' } });
  await prisma.analyticsProviderConnection.deleteMany({ where: { displayName: 'SEO-SYNC-FIX-01 bench' } });
  await prisma.user.deleteMany({ where: { id: USER } });
  await prisma.user.create({ data: { id: USER, email: 'syncbench@example.invalid', name: 'bench' } });
  const connection = await prisma.analyticsProviderConnection.create({ data: { provider: GOOGLE, status: 'CONNECTED', propertyRef: PROPERTY, displayName: 'SEO-SYNC-FIX-01 bench' } });
  const run = await prisma.analyticsSyncRun.create({ data: { connectionId: connection.id, provider: GOOGLE, status: 'running', syncKind: 'bench' } });
  return { connectionId: connection.id, syncRunId: run.id };
}
async function teardown() {
  await clearRows();
  await prisma.analyticsSyncRun.deleteMany({ where: { syncKind: 'bench' } });
  await prisma.analyticsProviderConnection.deleteMany({ where: { displayName: 'SEO-SYNC-FIX-01 bench' } });
  await prisma.user.deleteMany({ where: { id: USER } });
}

pg('SEO-SYNC-FIX-01-R identical-input persistence benchmark', () => {
  it('writes the same rows to the same values, measurably faster and in far fewer round trips', async () => {
    const { connectionId, syncRunId } = await setup();
    const { syncPerformanceRowsForBenchmark } = await import('../lib/cms/searchEngineIntelligenceService');
    const DISTINCT = 2_000;
    const rows = rowSet(DISTINCT, 2);               // 4,000 provider rows, 2,000 distinct
    const distinctRows = dedupePerformanceRows(rows);
    expect(distinctRows).toHaveLength(DISTINCT);

    // ---- OLD: one awaited upsert per provider row ----
    const oldStart = Date.now();
    const oldCount = await perRowUpsert(rows, connectionId, syncRunId);
    const oldMs = Date.now() - oldStart;
    const oldStored = await prisma.searchPerformanceRow.findMany({ where: { propertyRef: PROPERTY }, orderBy: [{ query: 'asc' }, { day: 'asc' }], select: { day: true, grain: true, query: true, page: true, country: true, device: true, clicks: true, impressions: true, ctr: true, position: true } });

    // ---- NEW: the same rows, batched ----
    await clearRows();
    const newStart = Date.now();
    const newCount = await syncPerformanceRowsForBenchmark(distinctRows, { connectionId, syncRunId, provider: GOOGLE, propertyRef: PROPERTY, grain: 'QUERY' });
    const newMs = Date.now() - newStart;
    const newStored = await prisma.searchPerformanceRow.findMany({ where: { propertyRef: PROPERTY }, orderBy: [{ query: 'asc' }, { day: 'asc' }], select: { day: true, grain: true, query: true, page: true, country: true, device: true, clicks: true, impressions: true, ctr: true, position: true } });

    const oldRoundTrips = rows.length;              // one statement per provider row
    const newRoundTrips = chunk(distinctRows).length;

    console.info(JSON.stringify({
      providerRows: rows.length, distinctTuples: DISTINCT,
      old: { reportedCount: oldCount, storedRows: oldStored.length, elapsedMs: oldMs, roundTrips: oldRoundTrips, msPerRow: +(oldMs / rows.length).toFixed(3) },
      new: { reportedCount: newCount, storedRows: newStored.length, elapsedMs: newMs, roundTrips: newRoundTrips, msPerRow: +(newMs / DISTINCT).toFixed(3) },
      speedup: +(oldMs / Math.max(newMs, 1)).toFixed(1),
      roundTripReduction: +(oldRoundTrips / newRoundTrips).toFixed(1),
      database: 'LOCAL loopback — production is remote; the round-trip COUNT is what carries over',
    }, null, 2));

    // Byte-for-byte equivalence of the stored data, not just the count.
    expect(newStored).toEqual(oldStored);
    expect(newStored).toHaveLength(DISTINCT);
    // The old loop over-reported: it counted provider rows, not stored rows.
    expect(oldCount).toBe(rows.length);
    expect(newCount).toBe(DISTINCT);
    expect(newRoundTrips).toBeLessThan(oldRoundTrips / 100);
    expect(newMs).toBeLessThan(oldMs);
    await teardown();
  }, 600_000);
});
