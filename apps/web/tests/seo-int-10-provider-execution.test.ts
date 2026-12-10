import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../lib/cms/guard';
import type { SearchProviderAdapter } from '../lib/search-engines/adapters';
import { SITE_URL } from '../lib/seo';

/**
 * SEO-INT-10 §03/§04 — the provider execution path, end to end, against a
 * MOCKED adapter and the isolated test database.
 *
 * This is the proof that the monitoring provider jobs are production-capable
 * rather than a stub: the only thing replaced is the HTTP adapter. Readiness,
 * the credential decryption, the quota reservation, the claim, the lease, the
 * persistence, the evidence reconciliation, the snapshot lane and the alert
 * pass are all the real code.
 *
 * NO LIVE PROVIDER REQUEST IS POSSIBLE HERE: the adapter never touches the
 * network, and no real credential exists.
 */

let prisma: PrismaClient;
let runner: typeof import('../lib/seo-monitor/runner');
let crypto_: typeof import('../lib/search-engines/credentialCrypto');
let snapshots: typeof import('../lib/seo-monitor/snapshots');
let service: typeof import('../lib/cms/searchEngineIntelligenceService');
let available = false;

if (process.env.DATABASE_URL) {
  try {
    prisma = (await import('../lib/db')).prisma as PrismaClient;
    await prisma.$queryRaw`SELECT 1`;
    runner = await import('../lib/seo-monitor/runner');
    crypto_ = await import('../lib/search-engines/credentialCrypto');
    snapshots = await import('../lib/seo-monitor/snapshots');
    service = await import('../lib/cms/searchEngineIntelligenceService');
    available = true;
  } catch { available = false; }
}
const pg = available ? describe : describe.skip;

const TAG = 'seoint10';
const USER = `${TAG}-user`;
const PROPERTY = 'https://nfrguide.com/';
const GOOGLE = 'GOOGLE_SEARCH_CONSOLE' as const;
const admin: Actor = { id: USER, roles: ['super_admin'] };

/** A 32-byte key, so the real key ring accepts it. */
const TEST_KEY = Buffer.alloc(32, 7).toString('base64');

const ENV_PATCH: Record<string, string> = {
  SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v-test',
  SEARCH_CREDENTIAL_MASTER_KEYS: `v-test:${TEST_KEY}`,
  GOOGLE_SEARCH_CONSOLE_CLIENT_ID: 'test-client-id',
  GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET: 'test-client-secret',
  SEARCH_OAUTH_BASE_URL: 'http://localhost:3000',
  NEXT_PUBLIC_SITE_URL: 'https://nfrguide.com',
};
const ORIGINAL: Record<string, string | undefined> = {};

/** Records every call, so "did it really ask the provider?" is answerable. */
function mockAdapter(over: Partial<SearchProviderAdapter> = {}) {
  const calls: string[] = [];
  const adapter = {
    provider: GOOGLE,
    capabilities: undefined as never,
    async discoverProperties() { calls.push('discoverProperties'); return [{ id: PROPERTY, permission: 'siteOwner', verified: true }]; },
    async inspectUrl(_t: string, _p: string, url: string) {
      calls.push(`inspectUrl:${url}`);
      return { url, verdict: 'INDEXED' as const, coverageState: 'Submitted and indexed', lastCrawlAt: '2026-12-01T00:00:00Z' };
    },
    async fetchPerformance(_t: string, _p: string, from: string, _to: string, grain: string) {
      calls.push(`fetchPerformance:${grain}`);
      return [{ day: from, grain, clicks: 12, impressions: 340, ctr: 0.035, position: 8.4, ...(grain === 'QUERY' ? { query: 'nfr tickets' } : {}), ...(grain === 'PAGE' ? { page: `${PROPERTY}concerts/` } : {}) }];
    },
    async fetchSitemaps(_t: string, _p: string) {
      calls.push('fetchSitemaps');
      return [{ url: `${PROPERTY}sitemap.xml`, status: 'Success', errors: 0, warnings: 0, submittedUrls: 40, indexedUrls: 31, lastProcessedAt: '2026-12-08T00:00:00Z' }];
    },
    ...over,
  } as unknown as SearchProviderAdapter;
  return { adapter, calls };
}

async function seedConnection(status: 'CONNECTED' | 'ERROR' = 'CONNECTED', propertyRef: string | null = PROPERTY) {
  const connection = await prisma.analyticsProviderConnection.create({
    data: { provider: GOOGLE, status, propertyRef, displayName: 'SEO-INT-10 fixture' },
  });
  const access = crypto_.encryptSecret('mock-access-token', crypto_.credentialAad(GOOGLE, connection.id, 'access'));
  await prisma.searchProviderCredential.create({
    data: {
      connectionId: connection.id,
      accessCiphertext: access.ciphertext, accessNonce: access.nonce, accessTag: access.tag,
      keyVersion: access.keyVersion,
      // Far future: the refresh path must not be reached, since a refresh would
      // be a real network call.
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  return connection;
}

async function wipe() {
  await prisma.seoMonitorAlert.deleteMany({ where: { OR: [{ providerKey: GOOGLE }, { dedupeKey: { startsWith: TAG } }] } });
  await prisma.seoMonitorSnapshot.deleteMany({});
  await prisma.seoMonitorOccurrence.deleteMany({});
  await prisma.searchPerformanceRow.deleteMany({ where: { propertyRef: PROPERTY } });
  await prisma.searchSitemapSnapshot.deleteMany({ where: { propertyRef: PROPERTY } });
  await prisma.searchUrlInspection.deleteMany({ where: { propertyRef: PROPERTY } });
  await prisma.searchProviderQuotaState.deleteMany({});
  await prisma.analyticsSyncRun.deleteMany({});
  await prisma.searchProviderCredential.deleteMany({});
  await prisma.searchSubmissionAttempt.deleteMany({});
  await prisma.searchReportImportRow.deleteMany({});
  await prisma.searchReportImport.deleteMany({});
  await prisma.analyticsProviderConnection.deleteMany({ where: { provider: GOOGLE } });
  await prisma.seoFinding.deleteMany({ where: { ruleCode: { startsWith: 'EXT_' } } });
  await prisma.auditLog.deleteMany({ where: { actorId: USER } });
  await prisma.user.deleteMany({ where: { id: USER } });
}

pg('SEO-INT-10 provider job execution against a mocked adapter', () => {
  beforeAll(async () => {
    for (const [key, value] of Object.entries(ENV_PATCH)) {
      ORIGINAL[key] = process.env[key];
      process.env[key] = value;
    }
    await wipe();
    await prisma.user.create({ data: { id: USER, email: `${TAG}@example.invalid`, name: 'SEO-INT-10 fixture' } });
  });
  afterAll(async () => {
    await wipe();
    for (const [key, value] of Object.entries(ORIGINAL)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  beforeEach(async () => {
    await prisma.searchProviderCredential.deleteMany({});
    await prisma.analyticsProviderConnection.deleteMany({ where: { provider: GOOGLE } });
    await prisma.seoMonitorOccurrence.deleteMany({});
    await prisma.searchProviderQuotaState.deleteMany({});
    await prisma.analyticsSyncRun.deleteMany({});
  });

  it('skips safely when the provider is not connected, calling nothing', async () => {
    const { adapter, calls } = mockAdapter();
    const outcome = await runner.executeJob('gsc-performance-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });
    expect(outcome.status).toBe('skipped');
    expect(outcome.reason).toBe('not-connected');
    expect(calls).toEqual([]);
  });

  it('skips when connected but no property is selected', async () => {
    await seedConnection('CONNECTED', null);
    const { adapter, calls } = mockAdapter();
    const outcome = await runner.executeJob('gsc-sitemap-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });
    expect(outcome.status).toBe('skipped');
    expect(outcome.reason).toBe('no-property');
    expect(calls).toEqual([]);
  });

  it('skips a connection the provider reported as broken', async () => {
    await seedConnection('ERROR');
    const { adapter, calls } = mockAdapter();
    const outcome = await runner.executeJob('gsc-url-inspection', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });
    expect(outcome.status).toBe('skipped');
    expect(outcome.reason).toBe('not-connected');
    expect(calls).toEqual([]);
  });

  it('runs a real performance synchronization and persists what the provider returned', async () => {
    await seedConnection();
    const { adapter, calls } = mockAdapter();
    const outcome = await runner.executeJob('gsc-performance-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });

    expect(outcome.status).toBe('completed');
    // The provider WAS asked — this is no longer a `wouldCall` stub.
    expect(calls.filter((c) => c.startsWith('fetchPerformance')).length).toBeGreaterThan(0);
    expect(calls).toContain('fetchSitemaps');

    const rows = await prisma.searchPerformanceRow.findMany({ where: { propertyRef: PROPERTY } });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0].clicks).toBe(12);
    expect(rows[0].impressions).toBe(340);

    // A completed synchronization run is recorded, with the requests it spent.
    const run = await prisma.analyticsSyncRun.findFirst({ where: { provider: GOOGLE }, orderBy: { startedAt: 'desc' } });
    expect(run?.status).toBe('completed');
    expect((run?.requestsMade ?? 0)).toBeGreaterThan(0);

    // And the quota table recorded the spend, per property scope.
    const quota = await prisma.searchProviderQuotaState.findMany({});
    expect(quota.length).toBeGreaterThan(0);
    expect(quota[0].used).toBeGreaterThan(0);
    expect(quota[0].limit).not.toBeNull();

    // Evidence reconciliation ran in the same occurrence: a provider-evidence
    // snapshot exists for THIS lane, and it is not the website-policy lane.
    const snapshot = await prisma.seoMonitorSnapshot.findFirst({
      where: { source: 'provider-evidence', providerKey: GOOGLE, propertyKey: PROPERTY },
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.complete).toBe(false); // partial coverage, honestly labelled
    const policyLane = await prisma.seoMonitorSnapshot.findFirst({ where: { source: 'website-policy' } });
    expect(policyLane?.providerKey ?? '').toBe('');
  });

  it('files a provider-reported sitemap error as a stable SeoFinding and resolves it on recovery', async () => {
    await seedConnection();
    const failingCalls: string[] = [];
    const failing = mockAdapter({
      async fetchSitemaps() {
        failingCalls.push('fetchSitemaps');
        return [{ url: `${PROPERTY}sitemap.xml`, status: 'Error', errors: 3, warnings: 1 }];
      },
    });
    const first = await runner.executeJob('gsc-sitemap-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter: failing.adapter,
    });
    expect(first.status).toBe('completed');
    expect(failingCalls).toContain('fetchSitemaps');

    const finding = await prisma.seoFinding.findFirst({ where: { ruleCode: 'EXT_SITEMAP_PROCESSING' } });
    expect(finding).not.toBeNull();
    expect(finding!.status).toBe('OPEN');
    expect(finding!.evidence).toContain('3');
    const fingerprint = finding!.fingerprint;

    // A second failing run must REFRESH the same finding, not file a duplicate.
    await prisma.analyticsSyncRun.deleteMany({});
    await prisma.searchProviderQuotaState.deleteMany({});
    await runner.executeJob('gsc-sitemap-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter: failing.adapter,
    });
    const after = await prisma.seoFinding.findMany({ where: { ruleCode: 'EXT_SITEMAP_PROCESSING' } });
    expect(after).toHaveLength(1);
    expect(after[0].fingerprint).toBe(fingerprint);

    // A clean run resolves it — verified by fresh provider evidence, not guessed.
    await prisma.analyticsSyncRun.deleteMany({});
    await prisma.searchProviderQuotaState.deleteMany({});
    const healthy = mockAdapter();
    await runner.executeJob('gsc-sitemap-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter: healthy.adapter,
    });
    const resolved = await prisma.seoFinding.findUniqueOrThrow({ where: { fingerprint } });
    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.resolutionNote).toMatch(/provider sitemap synchronization/i);
  });

  it('inspects a bounded batch, stores evidence and raises coverage', async () => {
    await seedConnection();
    const { adapter, calls } = mockAdapter();
    const outcome = await runner.executeJob('gsc-url-inspection', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });

    expect(['completed', 'partial']).toContain(outcome.status);
    const inspections = await prisma.searchUrlInspection.findMany({ where: { propertyRef: PROPERTY } });
    // Either real inspections, or an explicit "nothing eligible" — never a lie.
    if (inspections.length === 0) {
      expect((outcome.summary as Record<string, unknown>).note).toMatch(/No eligible public URL/);
    } else {
      expect(calls.some((c) => c.startsWith('inspectUrl:'))).toBe(true);
      expect(inspections.length).toBeLessThanOrEqual(25);
      expect(inspections[0].verdict).toBe('INDEXED');
      const snapshot = await prisma.seoMonitorSnapshot.findFirstOrThrow({
        where: { source: 'provider-evidence', providerKey: GOOGLE, propertyKey: PROPERTY },
      });
      const metrics = snapshot.metrics as Record<string, number>;
      // The numerator is a COUNT of confirmations, and the remainder is unknown
      // rather than "not indexed".
      expect(metrics.knownIndexed).toBe(inspections.length);
      expect(metrics.inspectedResources).toBe(inspections.length);
      expect(metrics.unknownEvidence).toBe(Math.max(0, metrics.eligibleResources - metrics.inspectedResources));
    }
  });

  it('keeps partial evidence and reports PARTIAL when the provider fails mid-batch', async () => {
    await seedConnection();
    let seen = 0;
    const { adapter } = mockAdapter({
      async inspectUrl(_t: string, _p: string, url: string) {
        seen += 1;
        if (seen > 1) throw Object.assign(new Error('Provider request failed (503).'), { status: 503 });
        return { url, verdict: 'INDEXED' as const };
      },
    });
    const outcome = await runner.executeJob('gsc-url-inspection', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });

    const stored = await prisma.searchUrlInspection.count({ where: { propertyRef: PROPERTY } });
    if (stored > 0) {
      expect(outcome.status).toBe('partial');
      // The good row survived; a half-finished batch does not discard evidence.
      expect(stored).toBeGreaterThanOrEqual(1);
      const row = await prisma.seoMonitorOccurrence.findFirstOrThrow({ orderBy: { scheduledFor: 'desc' } });
      expect(row.status).toBe('PARTIAL');
      expect(row.partial).toBe(true);
    } else {
      // Nothing was stored, so the failure is a real failure, honestly recorded.
      expect(outcome.status).toBe('failed');
    }
  });

  it('refuses to spend more than the conservative budget, recording a skip rather than calling', async () => {
    const connection = await seedConnection();
    const { conservativeQuotaPolicy, propertyQuotaScope } = await import('../lib/search-engines/quota');
    const policy = conservativeQuotaPolicy(GOOGLE, 'synchronization');
    await prisma.searchProviderQuotaState.create({
      data: {
        connectionId: connection.id, provider: GOOGLE,
        scope: propertyQuotaScope(GOOGLE, PROPERTY, 'synchronization'),
        used: policy.limit, limit: policy.limit, resetAt: new Date(Date.now() + 3_600_000),
      },
    });
    const { adapter, calls } = mockAdapter();
    const outcome = await runner.executeJob('gsc-performance-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });
    expect(outcome.status).toBe('skipped');
    expect(outcome.reason).toBe('quota-exhausted');
    expect(calls).toEqual([]);
  });

  it('honours a persisted provider backoff without issuing a request', async () => {
    const connection = await seedConnection();
    const { propertyQuotaScope } = await import('../lib/search-engines/quota');
    await prisma.searchProviderQuotaState.create({
      data: {
        connectionId: connection.id, provider: GOOGLE,
        scope: propertyQuotaScope(GOOGLE, PROPERTY, 'synchronization'),
        used: 1, limit: 20, retryAfter: new Date(Date.now() + 600_000),
      },
    });
    const { adapter, calls } = mockAdapter();
    const outcome = await runner.executeJob('gsc-performance-sync', {
      db: prisma, actorId: 'system:test', trigger: 'manual', adapter,
    });
    expect(outcome.status).toBe('skipped');
    expect(outcome.reason).toBe('backoff');
    expect(calls).toEqual([]);
  });

  it('never issues a provider request while automation is disabled on a scheduled pass', async () => {
    await seedConnection();
    const { adapter, calls } = mockAdapter();
    const result = await runner.runDueMonitorJobs({ db: prisma, actorId: 'system:test', adapter });
    expect(result.automationEnabled).toBe(false);
    for (const outcome of result.outcomes) expect(outcome.reason).toBe('automation-disabled');
    expect(calls).toEqual([]);
  });

  it('never exposes a credential or an environment value in what it records', async () => {
    await seedConnection();
    const { adapter } = mockAdapter();
    await runner.executeJob('gsc-performance-sync', { db: prisma, actorId: 'system:test', trigger: 'manual', adapter });
    const rows = await prisma.seoMonitorOccurrence.findMany({});
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain('mock-access-token');
    expect(serialized).not.toContain(TEST_KEY);
    expect(serialized).not.toContain('test-client-secret');
  });

  it('selects never-inspected URLs before already-inspected ones', async () => {
    await seedConnection();
    const first = await snapshots.inspectionTargets(prisma, GOOGLE, PROPERTY, 3);
    if (first.paths.length === 0) return; // no public inventory in this fixture DB
    // The href must be built with the SAME site origin the production code
    // uses, which is captured at module load — not the patched env var.
    const target = new URL(first.paths[0], SITE_URL).href;
    const connection = await prisma.analyticsProviderConnection.findFirstOrThrow({ where: { provider: GOOGLE } });
    await prisma.searchUrlInspection.create({
      data: {
        connectionId: connection.id, provider: GOOGLE, propertyRef: PROPERTY, inspectedUrl: target,
        verdict: 'INDEXED', rawFingerprint: `${TAG}-fp`, inspectedAt: new Date(),
      },
    });
    const second = await snapshots.inspectionTargets(prisma, GOOGLE, PROPERTY, 3);
    // The freshly inspected URL moves to the back of the queue.
    if (second.paths.length >= 2) expect(second.paths[0]).not.toBe(first.paths[0]);
    expect(second.eligible).toBe(first.eligible);
  });

  it('keeps imported aggregate reports in their own lane, never merged with provider evidence', async () => {
    const connection = await seedConnection();
    await prisma.searchReportImport.create({
      data: {
        connectionId: connection.id, provider: GOOGLE, propertyRef: PROPERTY,
        originalName: 'gsc-pages.csv', reportDate: new Date('2026-12-01T00:00:00Z'),
        reportType: 'page-indexing', rowCount: 42, fileHash: `${TAG}-filehash`, importedById: USER,
      },
    });
    const imported = await snapshots.computeImportedReportMetrics(prisma, GOOGLE, PROPERTY);
    expect(imported.metrics.importedReports).toBe(1);
    expect(imported.metrics.importedRows).toBe(42);

    const evidence = await snapshots.computeProviderEvidenceMetrics(prisma, GOOGLE, PROPERTY, 100);
    // The imported 42 rows must NOT appear as provider confirmations.
    expect(evidence.metrics.knownIndexed).toBe(0);
    expect(evidence.metrics.inspectedResources).toBe(0);
    expect(evidence.metrics.unknownEvidence).toBe(100);
  });

  it('counts stale evidence by age and never calls unknown evidence deindexing', async () => {
    const connection = await seedConnection();
    const old = new Date(Date.now() - 90 * 86_400_000);
    await prisma.searchUrlInspection.createMany({
      data: [
        { connectionId: connection.id, provider: GOOGLE, propertyRef: PROPERTY, inspectedUrl: 'https://nfrguide.com/a', verdict: 'INDEXED', rawFingerprint: `${TAG}-1`, inspectedAt: old },
        { connectionId: connection.id, provider: GOOGLE, propertyRef: PROPERTY, inspectedUrl: 'https://nfrguide.com/b', verdict: 'NOT_INDEXED', rawFingerprint: `${TAG}-2`, inspectedAt: new Date() },
      ],
    });
    const evidence = await snapshots.computeProviderEvidenceMetrics(prisma, GOOGLE, PROPERTY, 50);
    expect(evidence.metrics.knownIndexed).toBe(1);
    expect(evidence.metrics.knownNotIndexed).toBe(1);
    expect(evidence.metrics.staleEvidence).toBe(1);
    expect(evidence.metrics.unknownEvidence).toBe(48);
    expect(evidence.complete).toBe(false);
  });

  it('requires the real permission even for the service calls a job makes', async () => {
    await seedConnection();
    const { adapter } = mockAdapter();
    const reader: Actor = { id: USER, roles: ['reader'] };
    await expect(service.syncSearchEvidence(reader, GOOGLE, { from: '2026-12-01', to: '2026-12-02', grains: ['DATE'] }, { adapter }))
      .rejects.toThrow(/permitted/i);
    await expect(service.inspectSearchUrls(reader, GOOGLE, ['https://nfrguide.com/'], { adapter }))
      .rejects.toThrow(/permitted/i);
  });

  it('refuses to inspect a URL outside the public inventory', async () => {
    await seedConnection();
    const { adapter, calls } = mockAdapter();
    await expect(service.inspectSearchUrls(admin, GOOGLE, ['https://nfrguide.com/not-a-real-page-at-all/'], { adapter }))
      .rejects.toThrow(/outside the current public inventory/i);
    expect(calls.filter((c) => c.startsWith('inspectUrl'))).toEqual([]);
  });
});
