import 'server-only';
import type { PrismaClient, Prisma } from '@prisma/client';
import { prisma } from '../db';
import { JOB_BY_KEY, JOB_KEYS, type MonitorJob } from './jobs';
import {
  DEFAULT_CONFIG, SEO_MONITOR_CONFIG_KEY, currentOccurrenceAt, manualOccurrenceKey,
  normalizeConfig, retryDelayMs, scheduledOccurrenceKey, type JobSchedule, type MonitorConfig,
} from './schedule';
import {
  claimOccurrence, completeOccurrence, heartbeat, recoverAbandoned, cancellationRequested,
  LeaseLostError, HEARTBEAT_INTERVAL_MS, withFence, type Completion, type Lease,
} from './coordination';
import {
  computeImportedReportMetrics, computeProviderEvidenceMetrics, computeWebsitePolicyMetrics,
  inspectionTargets, recordSnapshot, STALE_EVIDENCE_DAYS,
} from './snapshots';
import {
  detectMonitoringHealth, detectPolicyChanges, detectProviderChanges, detectProviderHealth,
  type AlertCandidate, type Observation,
} from './detection';
import { syncAlerts } from './alerts';
import { searchEngineSetup } from '../search-engines/setupReadiness';
import { SEARCH_PROVIDER_CAPABILITIES } from '../search-engines/capabilities';
import { runAudit } from '../seo-intel/orchestrator';
import { runLinkAnalysis } from '../cms/internalLinkingService';
import { inspectSearchUrls, syncSearchEvidence } from '../cms/searchEngineIntelligenceService';
import type { Actor } from '../cms/guard';
import type { SearchProviderAdapter } from '../search-engines/adapters';
import { SITE_URL } from '../seo';
import { log } from '../logger';
import crypto from 'node:crypto';

/**
 * SEO-INT-09 §04/§06/§08 — the monitoring executor.
 *
 * WHAT IT IS NOT. It is not a scheduler daemon. Nothing here installs a timer
 * or a cron entry: `runDueMonitorJobs` is a function an authorized entry point
 * calls, exactly like the existing `runDuePublications`. Nothing runs because a
 * page was opened, and nothing runs in the background of a request.
 *
 * SAFETY ORDER, applied to every job before a single byte of work happens:
 *   1. global automation switch            → skip `automation-disabled`
 *   2. per-job switch                      → skip `job-disabled`
 *   3. required environment configuration  → skip `not-configured`
 *   4. provider connection                 → skip `not-connected`
 *   5. verified property                   → skip `no-property`
 *   6. provider capability                 → skip `unsupported`
 *   7. persisted backoff / quota            → skip `backoff` / `quota-exhausted`
 *   8. claim (lock + unique key + lease)   → skip `already-claimed` etc.
 * A skip is a first-class, recorded outcome — never a failure and never silence.
 */

export interface JobOutcome {
  jobKey: string;
  occurrenceKey: string | null;
  status: 'completed' | 'partial' | 'failed' | 'skipped' | 'cancelled' | 'not-due' | 'not-claimed';
  reason?: string;
  summary?: Record<string, unknown>;
}

export interface RunnerResult {
  startedAt: string;
  automationEnabled: boolean;
  recoveredOccurrences: number;
  outcomes: JobOutcome[];
}

/** Message text that may be persisted. Anything else is replaced. */
const SAFE_MESSAGE = /^[\w\s.,:;()[\]/@#%+='"-]{0,500}$/;

/**
 * Error text is never persisted raw.
 *
 * A provider error can carry an authorization header echo, a signed URL or a
 * token in a query string. Only the error's class and a conservatively
 * whitelisted message survive; everything else becomes a fixed string. The full
 * error still reaches the server log, which is not a browser surface.
 */
export function sanitizeError(error: unknown): { category: string; message: string } {
  const category = error instanceof Error ? error.name || 'Error' : typeof error;
  const raw = error instanceof Error ? error.message : String(error);
  const stripped = raw
    .replace(/[A-Za-z0-9_-]{24,}/g, '[redacted]')
    .replace(/(password|token|secret|key|authorization)=\S+/gi, '$1=[redacted]')
    .slice(0, 500);
  return { category: category.slice(0, 60), message: SAFE_MESSAGE.test(stripped) ? stripped : 'The job failed. See the server log for details.' };
}

export async function loadConfig(db: PrismaClient = prisma): Promise<MonitorConfig> {
  const row = await db.seoConfig.findUnique({ where: { key: SEO_MONITOR_CONFIG_KEY } });
  return row ? normalizeConfig(row.value) : DEFAULT_CONFIG;
}

export async function saveConfig(db: PrismaClient, config: MonitorConfig, actorId: string): Promise<MonitorConfig> {
  const normalized = normalizeConfig(config);
  await db.seoConfig.upsert({
    where: { key: SEO_MONITOR_CONFIG_KEY },
    create: { key: SEO_MONITOR_CONFIG_KEY, value: normalized as unknown as Prisma.InputJsonValue, updatedById: actorId },
    update: { value: normalized as unknown as Prisma.InputJsonValue, updatedById: actorId },
  });
  return normalized;
}

export type ReadinessCode = 'ready' | 'not-configured' | 'not-connected' | 'no-property' | 'unsupported';

export interface JobReadiness {
  code: ReadinessCode;
  detail: string;
  /** Variable NAMES only — never a value (§13). */
  missingVariables: string[];
  connectionId?: string;
  propertyRef?: string;
}

/**
 * Can this job run at all right now?
 *
 * Reports variable NAMES and connection state, never a secret. A site-local job
 * is always ready; a provider job is ready only with encryption, OAuth client
 * configuration, a live connection and a selected property.
 */
export async function jobReadiness(job: MonitorJob, db: PrismaClient = prisma, env: NodeJS.ProcessEnv = process.env): Promise<JobReadiness> {
  if (!job.provider) return { code: 'ready', detail: 'Site-local job; no provider configuration required.', missingVariables: [] };

  const capability = SEARCH_PROVIDER_CAPABILITIES[job.provider];
  if (job.key.includes('url-inspection') && !capability?.urlInspection) {
    return { code: 'unsupported', detail: `${job.provider} does not expose URL inspection, so this job cannot run.`, missingVariables: [] };
  }

  const setup = searchEngineSetup(env, env.NEXT_PUBLIC_SITE_URL ?? '');
  const item = setup.items.find((entry) => entry.key === (job.provider === 'GOOGLE_SEARCH_CONSOLE' ? 'google' : 'bing'));
  const missing = (item?.variables ?? []).filter((variable) => !variable.present).map((variable) => variable.name);
  if (!item?.ready) {
    return {
      code: 'not-configured',
      detail: missing.length > 0
        ? `Set ${missing.join(', ')} on the server, then reconnect.`
        : 'Provider configuration is incomplete on the server.',
      missingVariables: missing,
    };
  }

  const connection = await db.analyticsProviderConnection.findUnique({
    where: { provider: job.provider },
    select: { id: true, status: true, propertyRef: true, authErrorCode: true },
  });
  if (!connection || connection.status === 'NOT_CONNECTED' || connection.status === 'CONFIGURED') {
    return { code: 'not-connected', detail: 'No authorized connection for this provider yet.', missingVariables: [] };
  }
  if (connection.status === 'ERROR' || connection.status === 'DISABLED' || connection.authErrorCode) {
    return { code: 'not-connected', detail: `The connection reports "${connection.status}" and must be reconnected.`, missingVariables: [], connectionId: connection.id };
  }
  if (!connection.propertyRef) {
    return { code: 'no-property', detail: 'Connected, but no verified property has been selected.', missingVariables: [], connectionId: connection.id };
  }
  return { code: 'ready', detail: 'Configured, connected and a property is selected.', missingVariables: [], connectionId: connection.id, propertyRef: connection.propertyRef };
}

/** Persisted backoff or an exhausted budget, read from the EXISTING quota table. */
async function quotaBlock(db: PrismaClient, job: MonitorJob, readiness: JobReadiness, now: Date): Promise<string | null> {
  if (!job.consumesQuota || !readiness.connectionId) return null;
  const states = await db.searchProviderQuotaState.findMany({ where: { connectionId: readiness.connectionId } });
  for (const state of states) {
    if (state.retryAfter && state.retryAfter > now) return 'backoff';
    if (state.limit !== null && state.resetAt && state.resetAt > now && state.used >= state.limit) return 'quota-exhausted';
  }
  return null;
}

/** A job body receives its lease so it can heartbeat and honour cancellation. */
type JobBody = (ctx: {
  db: PrismaClient;
  job: MonitorJob;
  schedule: JobSchedule;
  config: MonitorConfig;
  readiness: JobReadiness;
  lease: Lease;
  actorId: string;
  now: Date;
  beat: () => Promise<void>;
  /** Test-only provider adapter override; undefined in production. */
  adapter?: SearchProviderAdapter;
}) => Promise<Completion>;

const skipped = (reason: string): Completion => ({ status: 'SKIPPED', skipReason: reason });

/* ────────────────────────────── job bodies ────────────────────────────── */

const technicalAudit: JobBody = async ({ db, actorId, lease, beat }) => {
  const result = await runAudit(db, { kind: 'full' }, actorId);
  await beat();
  return {
    status: 'COMPLETED', linkedAuditRunId: result.auditRunId,
    summary: { findings: result.total, created: result.created, reopened: result.reopened, resolved: result.resolved, occurrence: lease.occurrenceKey },
  };
};

const linkAnalysis: JobBody = async ({ db, actorId, beat }) => {
  const result = await runLinkAnalysis({ id: actorId, roles: ['super_admin'] }, { kind: 'full' }, db);
  await beat();
  return {
    status: 'COMPLETED', linkedAuditRunId: result.auditRunId,
    summary: {
      linksUpserted: result.linksUpserted, linksRemoved: result.linksRemoved,
      opportunities: result.totals.opportunities, trueOrphans: result.totals.orphanResources,
      weakContextual: result.totals.weakContextual,
    },
  };
};

/* ─────────────────────────── provider job bodies ───────────────────────────
 *
 * SEO-INT-10 §04 — these now INVOKE the existing synchronization and inspection
 * services, which is what makes them production-capable rather than a stub.
 *
 * WHAT MAKES THEM SAFE, and why none of it is new code:
 *
 *   readiness      `jobReadiness` already proved encryption, OAuth client
 *                  configuration, a live connection and a verified property
 *                  BEFORE the claim. Unconfigured and disconnected providers
 *                  never reach a body — they are recorded as SKIPPED.
 *   quota          every provider call goes through `reserveProviderRequest`,
 *                  which takes a per-(connection, scope) advisory lock, honours
 *                  a persisted `retryAfter` and refuses once the conservative
 *                  budget is spent. The runner also pre-checks the same table.
 *   fencing        `beat()` validates lease ownership at each checkpoint, so a
 *                  worker whose lease expired stops BEFORE it writes evidence —
 *                  the fence protects the evidence, not just the status row.
 *   no long tx     the provider request happens outside any transaction; only
 *                  the short persistence steps inside the services use one.
 *   bounded        `min(batchSize, requestBudget, provider cap)`, so one run can
 *                  never spend an unbounded number of requests.
 *
 * A system pass acts as `super_admin` because it IS the system; `audit()`
 * records it with a null actor and the system label preserved, and the
 * endpoint/CLI that can start a pass are themselves authorized.
 */

/** The identity a system-initiated job acts under inside the existing services. */
const jobActor = (actorId: string): Actor => ({ id: actorId, roles: ['super_admin'] });

/** How many provider requests one run may spend, honouring every bound. */
const budget = (schedule: JobSchedule, cap: number) =>
  Math.max(0, Math.min(schedule.batchSize, schedule.requestBudget, cap));

/**
 * After provider evidence changes, re-observe that lane and run the provider
 * detectors — so a sync that moves the numbers updates the history and the
 * alerts in the same run instead of waiting for the nightly detection pass.
 */
async function reconcileProviderLane(
  db: PrismaClient,
  provider: 'GOOGLE_SEARCH_CONSOLE' | 'BING_WEBMASTER',
  propertyRef: string,
  lease: Lease,
  now: Date,
): Promise<{ snapshot: string; alerts: Awaited<ReturnType<typeof syncAlerts>> }> {
  const previous = await previousObservation(db, 'provider-evidence', provider, propertyRef, now);
  const policy = await computeWebsitePolicyMetrics(db);
  const evidence = await computeProviderEvidenceMetrics(db, provider, propertyRef, policy.metrics.indexPermittedResources, now);
  const current: Observation = {
    source: 'provider-evidence', providerKey: provider, propertyKey: propertyRef,
    observedAt: now, complete: evidence.complete, coverage: evidence.coverage, metrics: evidence.metrics,
  };

  // §05 — the snapshot and the alerts it implies are written together under the
  // fence. A worker that lost its lease writes neither.
  return withFence(db, lease, async (tx) => {
    const snapshot = await recordSnapshot(tx, {
      source: 'provider-evidence', providerKey: provider, propertyKey: propertyRef,
      observedAt: now, complete: evidence.complete, coverage: evidence.coverage,
      metrics: evidence.metrics, occurrenceId: lease.occurrenceId,
    });
    const alerts = await syncAlerts(
      tx,
      detectProviderChanges(current, previous),
      // Scoped to THIS lane's kinds only: a Google run must never resolve a Bing
      // alert by not having looked at it.
      ['provider-indexing-changed', 'provider-evidence-stale'],
      { occurrenceId: lease.occurrenceId, jobKey: lease.jobKey, now },
    );
    return { snapshot, alerts };
  });
}

/** Performance + sitemap synchronization for one provider. */
const performanceSync = (grains: string[]): JobBody =>
  async ({ db, job, schedule, readiness, lease, actorId, now, beat, adapter }) => {
    const provider = job.provider!;
    const property = readiness.propertyRef!;
    const days = Math.max(1, Math.min(90, schedule.batchSize));
    const to = new Date(now.getTime() - 2 * 86_400_000); // provider data lags; 2 days back is the honest edge
    const from = new Date(to.getTime() - (days - 1) * 86_400_000);
    const iso = (d: Date) => d.toISOString().slice(0, 10);

    await beat();
    const result = await syncSearchEvidence(
      jobActor(actorId), provider, { from: iso(from), to: iso(to), grains }, { adapter },
    );
    await beat();
    const lane = await reconcileProviderLane(db, provider, property, lease, now);

    /*
      SEO-SYNC-FIX-02 — the summary reports the window the DATA came from.

      `from`/`to` were recorded unconditionally, so a Bing job logged a date
      range it had never been able to request: Bing's traffic operations accept
      a site and no dates, and the service now calls them in provider-window
      mode. Recording the requested range there would have left a monitoring
      history that looked like range coverage and was not.
    */
    return {
      status: 'COMPLETED',
      summary: {
        provider, property, grains,
        window: result.window,
        ...(result.window === 'range' ? { from: iso(from), to: iso(to) } : { providerDefinedWindow: true }),
        coverage: result.coverage as unknown as Prisma.InputJsonValue,
        outcome: result.outcome, partial: result.partial,
        rowsIngested: result.rows, reusedPriorRun: result.reused,
        snapshot: lane.snapshot, ...lane.alerts,
      },
    };
  };

/**
 * Sitemap intelligence only.
 *
 * Deliberately the SAME service with an empty grain list: the sitemap fetch and
 * `reconcileSitemapFinding` are already part of it, so there is no second,
 * divergent sitemap code path to keep in step.
 */
const sitemapSync: JobBody = async ({ db, job, readiness, lease, actorId, now, beat, adapter }) => {
  const provider = job.provider!;
  const property = readiness.propertyRef!;
  const day = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);

  await beat();
  await syncSearchEvidence(jobActor(actorId), provider, { from: day, to: day, grains: [] }, { adapter });
  await beat();

  const [sitemaps, findings] = await Promise.all([
    db.searchSitemapSnapshot.findMany({
      where: { provider: provider as never, propertyRef: property },
      orderBy: { observedAt: 'desc' }, take: 50,
      select: { sitemapUrl: true, errors: true, warnings: true, observedAt: true },
    }),
    db.seoFinding.count({ where: { ruleCode: 'EXT_SITEMAP_PROCESSING', status: { in: ['OPEN', 'REOPENED', 'IN_PROGRESS'] } } }),
  ]);
  const newest = new Map<string, (typeof sitemaps)[number]>();
  for (const row of sitemaps) if (!newest.has(row.sitemapUrl)) newest.set(row.sitemapUrl, row);
  const lane = await reconcileProviderLane(db, provider, property, lease, now);

  return {
    status: 'COMPLETED',
    summary: {
      provider, property,
      sitemapsTracked: newest.size,
      sitemapErrors: [...newest.values()].reduce((n, row) => n + (row.errors ?? 0), 0),
      openSitemapFindings: findings,
      snapshot: lane.snapshot, ...lane.alerts,
    },
  };
};

/**
 * Bounded URL inspection.
 *
 * PARTIAL IS A REAL OUTCOME. If the budget runs out, or the provider refuses
 * part way, what WAS inspected is kept and the run says it is partial. The
 * alternative — discarding good evidence because the batch did not finish — is
 * how a monitoring system teaches people to distrust it.
 */
const urlInspection: JobBody = async ({ db, job, schedule, readiness, lease, actorId, now, beat, adapter }) => {
  const provider = job.provider!;
  const property = readiness.propertyRef!;
  const limit = budget(schedule, 25);
  if (limit === 0) return skipped('request-budget-is-zero');

  const targets = await inspectionTargets(db, provider, property, limit);
  if (targets.paths.length === 0) {
    return { status: 'COMPLETED', summary: { provider, property, inspected: 0, note: 'No eligible public URL to inspect.' } };
  }

  await beat();
  const urls = targets.paths.map((path: string) => new URL(path, SITE_URL).href);
  let inspected = 0;
  let partial = false;
  let stoppedBecause: string | null = null;
  try {
    const evidence = await inspectSearchUrls(jobActor(actorId), provider, urls, { adapter });
    inspected = evidence.length;
  } catch (error) {
    // A quota refusal or a provider error mid-batch is not a job failure: the
    // rows already written are real, and the next run resumes from the oldest.
    const safe = sanitizeError(error);
    const stored = await db.searchUrlInspection.count({
      where: { provider: provider as never, propertyRef: property, inspectedAt: { gte: now } },
    });
    if (stored === 0) throw error;
    inspected = stored;
    partial = true;
    stoppedBecause = safe.category;
  }

  await beat();
  const lane = await reconcileProviderLane(db, provider, property, lease, now);

  return {
    status: partial ? 'PARTIAL' : 'COMPLETED',
    partial,
    summary: {
      provider, property, requested: urls.length, inspected,
      eligibleResources: targets.eligible, budget: limit,
      ...(stoppedBecause ? { stoppedBecause } : {}),
      snapshot: lane.snapshot, ...lane.alerts,
    },
  };
};

/** Records today's observations in all three lanes, keeping them separate. */
const snapshotLanes = async (db: PrismaClient, occurrenceId: string, now: Date) => {
  const policy = await computeWebsitePolicyMetrics(db);
  await recordSnapshot(db, {
    source: 'website-policy', observedAt: now, complete: true,
    coverage: policy.coverage, metrics: policy.metrics, occurrenceId,
  });

  const connections = await db.analyticsProviderConnection.findMany({
    where: { provider: { in: ['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'] }, propertyRef: { not: null } },
    select: { provider: true, propertyRef: true },
  });
  const lanes: { provider: 'GOOGLE_SEARCH_CONSOLE' | 'BING_WEBMASTER'; propertyRef: string }[] = connections
    .filter((row): row is { provider: 'GOOGLE_SEARCH_CONSOLE' | 'BING_WEBMASTER'; propertyRef: string } => Boolean(row.propertyRef));

  for (const lane of lanes) {
    const evidence = await computeProviderEvidenceMetrics(db, lane.provider, lane.propertyRef, policy.metrics.indexPermittedResources, now);
    await recordSnapshot(db, {
      source: 'provider-evidence', providerKey: lane.provider, propertyKey: lane.propertyRef,
      observedAt: now, complete: evidence.complete, coverage: evidence.coverage,
      metrics: evidence.metrics, occurrenceId,
    });
    const imported = await computeImportedReportMetrics(db, lane.provider, lane.propertyRef);
    if (imported.coverage > 0) {
      await recordSnapshot(db, {
        source: 'imported-report', providerKey: lane.provider, propertyKey: lane.propertyRef,
        observedAt: now, complete: false, coverage: imported.coverage,
        metrics: imported.metrics, occurrenceId,
      });
    }
  }
  return { policy, lanes };
};

/** The newest stored observation for a lane STRICTLY BEFORE `before`. */
async function previousObservation(
  db: PrismaClient,
  source: string,
  providerKey: string,
  propertyKey: string,
  before: Date,
): Promise<Observation | null> {
  const row = await db.seoMonitorSnapshot.findFirst({
    where: { source, providerKey, propertyKey, observedAt: { lt: before } },
    orderBy: { observedAt: 'desc' },
  });
  if (!row) return null;
  return {
    source: row.source as Observation['source'], providerKey: row.providerKey, propertyKey: row.propertyKey,
    observedAt: row.observedAt, complete: row.complete, coverage: row.coverage,
    metrics: (row.metrics ?? {}) as Record<string, number>,
  };
}

const indexingChangeDetection: JobBody = async ({ db, lease, now, beat }) => {
  // Snapshot first, then compare the new observation with the previous one in
  // the SAME lane. The previous row is fetched before the new one is written.
  const previousPolicy = await previousObservation(db, 'website-policy', '', '', now);
  // §05 — all three lanes' observations land in one fenced transaction, so a
  // dispossessed worker cannot leave a half-written history behind.
  const { policy, lanes } = await withFence(db, lease, (tx) => snapshotLanes(tx, lease.occurrenceId, now));
  await beat();

  const current: Observation = {
    source: 'website-policy', providerKey: '', propertyKey: '', observedAt: now,
    complete: true, coverage: policy.coverage, metrics: policy.metrics,
  };
  const candidates: AlertCandidate[] = [...detectPolicyChanges(current, previousPolicy)];
  const kinds = new Set<string>([
    'indexing-policy-unexpected', 'internal-links-broken', 'canonical-conflicts-new',
    'sitemap-eligibility-drop', 'findings-critical-new',
  ]);

  for (const lane of lanes) {
    const previous = await previousObservation(db, 'provider-evidence', lane.provider, lane.propertyRef, now);
    const stored = await db.seoMonitorSnapshot.findFirstOrThrow({
      where: { source: 'provider-evidence', providerKey: lane.provider, propertyKey: lane.propertyRef },
      orderBy: { observedAt: 'desc' },
    });
    candidates.push(...detectProviderChanges({
      source: 'provider-evidence', providerKey: lane.provider, propertyKey: lane.propertyRef,
      observedAt: stored.observedAt, complete: stored.complete, coverage: stored.coverage,
      metrics: (stored.metrics ?? {}) as Record<string, number>,
    }, previous));
    kinds.add('provider-indexing-changed');
    kinds.add('provider-evidence-stale');
  }

  const result = await withFence(db, lease, (tx) =>
    syncAlerts(tx, candidates, [...kinds], { occurrenceId: lease.occurrenceId, jobKey: lease.jobKey, now }));
  return { status: 'COMPLETED', summary: { ...result, lanes: lanes.length, snapshots: 1 + lanes.length } };
};

const findingReconciliation: JobBody = async ({ db, actorId, beat }) => {
  // Reconciliation IS the existing audit's verified auto-resolve pass. Reusing
  // it is the point: there is no second, divergent definition of "resolved".
  const result = await runAudit(db, { kind: 'full' }, actorId);
  await beat();
  return {
    status: 'COMPLETED', linkedAuditRunId: result.auditRunId,
    summary: { reopened: result.reopened, resolved: result.resolved, open: result.total },
  };
};

const freshnessCheck: JobBody = async ({ db, config, lease, now, beat }) => {
  const interrupted = await db.seoMonitorOccurrence.findMany({
    where: { status: 'INTERRUPTED', completedAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60_000) } },
    select: { jobKey: true },
  });

  const stalled: { jobKey: string; lastSuccessAt: Date | null; expectedWithinMinutes: number }[] = [];
  for (const jobKey of JOB_KEYS) {
    const schedule = config.jobs[jobKey];
    if (!schedule?.enabled || schedule.cadence === 'manual') continue;
    const expectedWithinMinutes = schedule.cadence === 'interval'
      ? schedule.intervalMinutes * 3
      : schedule.cadence === 'daily' ? 48 * 60 : 10 * 24 * 60;
    const last = await db.seoMonitorOccurrence.findFirst({
      where: { jobKey, status: { in: ['COMPLETED', 'PARTIAL'] } },
      orderBy: { completedAt: 'desc' }, select: { completedAt: true },
    });
    const lastSuccessAt = last?.completedAt ?? null;
    const overdue = !lastSuccessAt || lastSuccessAt.getTime() < now.getTime() - expectedWithinMinutes * 60_000;
    if (overdue) stalled.push({ jobKey, lastSuccessAt, expectedWithinMinutes });
  }
  await beat();

  const candidates: AlertCandidate[] = detectMonitoringHealth({
    interruptedJobKeys: interrupted.map((row) => row.jobKey),
    stalledJobs: stalled,
  });

  // Provider operational health, from stored state only.
  const connections = await db.analyticsProviderConnection.findMany({
    where: { provider: { in: ['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'] } },
    select: { id: true, provider: true, propertyRef: true, status: true, authErrorCode: true },
  });
  for (const connection of connections) {
    const [recent, quotas] = await Promise.all([
      db.analyticsSyncRun.findMany({
        where: { connectionId: connection.id }, orderBy: { startedAt: 'desc' }, take: 5,
        select: { status: true },
      }),
      db.searchProviderQuotaState.findMany({ where: { connectionId: connection.id } }),
    ]);
    let consecutiveFailures = 0;
    for (const run of recent) {
      if (run.status === 'failed' || run.status === 'error') consecutiveFailures += 1; else break;
    }
    const exhausted = quotas.find((state) => state.limit !== null && state.resetAt && state.resetAt > now && state.used >= state.limit);
    candidates.push(...detectProviderHealth({
      providerKey: connection.provider, propertyKey: connection.propertyRef ?? '',
      consecutiveFailures, connectionStatus: connection.status, authErrorCode: connection.authErrorCode,
      quotaExhausted: Boolean(exhausted), quotaScope: exhausted?.scope ?? null, quotaResetAt: exhausted?.resetAt ?? null,
    }));
  }

  const result = await withFence(db, lease, (tx) => syncAlerts(tx, candidates, [
    'monitoring-job-abandoned', 'monitoring-stalled',
    'provider-sync-failing', 'provider-connection-failed', 'provider-quota-exhausted',
  ], { occurrenceId: lease.occurrenceId, jobKey: lease.jobKey, now }));

  return {
    status: 'COMPLETED',
    summary: {
      ...result, interrupted: interrupted.length, stalled: stalled.length,
      staleEvidenceThresholdDays: STALE_EVIDENCE_DAYS,
    },
  };
};

const JOB_BODIES: Record<string, JobBody> = {
  'technical-audit': technicalAudit,
  'link-analysis': linkAnalysis,
  // Google exposes country and device; Bing does not, and the service drops
  // them rather than inventing parity.
  'gsc-performance-sync': performanceSync(['DATE', 'QUERY', 'PAGE', 'COUNTRY', 'DEVICE']),
  'gsc-sitemap-sync': sitemapSync,
  'gsc-url-inspection': urlInspection,
  'bing-performance-sync': performanceSync(['DATE', 'QUERY', 'PAGE']),
  'bing-sitemap-sync': sitemapSync,
  'bing-url-inspection': urlInspection,
  'indexing-change-detection': indexingChangeDetection,
  'finding-reconciliation': findingReconciliation,
  'freshness-check': freshnessCheck,
};

/* ──────────────────────────── orchestration ──────────────────────────── */

/**
 * True for an identity that is not a CMS user: a scheduled pass, the CLI, or
 * the trigger endpoint. Such a label may go in free text and in logs, but never
 * into a column with a foreign key to User.
 */
export const systemActor = (actorId: string) => actorId.startsWith('system:');

export interface ExecuteOptions {
  db?: PrismaClient;
  actorId: string;
  trigger: 'schedule' | 'manual';
  now?: Date;
  /** Manual runs bypass the DUE check only — never any safety check. */
  force?: boolean;
  /**
   * Provider adapter override, for verifying the execution path against a
   * mocked provider. Never set by the endpoint, the CLI or the admin UI.
   */
  adapter?: SearchProviderAdapter;
}

/**
 * Execute one job occurrence.
 *
 * Returns rather than throws for every expected outcome, so one job's problem
 * can never stop the rest of the pass.
 */
export async function executeJob(jobKey: string, options: ExecuteOptions): Promise<JobOutcome> {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const job = JOB_BY_KEY[jobKey];
  if (!job) return { jobKey, occurrenceKey: null, status: 'skipped', reason: 'unknown-job' };

  const config = await loadConfig(db);
  const schedule = config.jobs[jobKey];

  // 1 + 2 — the two switches, before anything else is even looked up.
  if (!config.automationEnabled && options.trigger === 'schedule') {
    return { jobKey, occurrenceKey: null, status: 'skipped', reason: 'automation-disabled' };
  }
  if (!schedule.enabled && options.trigger === 'schedule') {
    return { jobKey, occurrenceKey: null, status: 'skipped', reason: 'job-disabled' };
  }

  // Which occurrence is this?
  let occurrenceKey: string;
  let scheduledFor: Date;
  if (options.trigger === 'manual') {
    occurrenceKey = manualOccurrenceKey(jobKey, crypto.randomUUID());
    scheduledFor = now;
  } else {
    const instant = currentOccurrenceAt(schedule, config.timezone, now);
    if (!instant) return { jobKey, occurrenceKey: null, status: 'not-due' };
    occurrenceKey = scheduledOccurrenceKey(jobKey, instant);
    scheduledFor = instant;
  }

  // 3-6 — readiness. Recorded as a real occurrence so the dashboard can show
  // WHY nothing happened, instead of an unexplained gap in the history.
  const readiness = await jobReadiness(job, db);
  // 7 — persisted backoff / exhausted budget.
  const block = readiness.code === 'ready' ? await quotaBlock(db, job, readiness, now) : null;

  // 8 — claim.
  const leaseMs = config.leaseMinutes * 60_000;
  const claim = await claimOccurrence(db, {
    jobKey, occurrenceKey, scheduledFor, trigger: options.trigger,
    // A system pass has no requesting user, and `requestedById` is a real FK.
    // Recording null is the truth; inventing an id would violate the constraint.
    requestedById: systemActor(options.actorId) ? null : options.actorId,
    leaseMs, maxAttempts: schedule.maxAttempts,
  });
  if (!claim.ok) return { jobKey, occurrenceKey, status: 'not-claimed', reason: claim.reason };
  const lease = claim.lease;

  const beat = async () => {
    if (!(await heartbeat(db, lease, leaseMs))) throw new LeaseLostError();
  };

  try {
    if (readiness.code !== 'ready') {
      await completeOccurrence(db, lease, { status: 'SKIPPED', skipReason: readiness.code, summary: { detail: readiness.detail, missingVariables: readiness.missingVariables } });
      return { jobKey, occurrenceKey, status: 'skipped', reason: readiness.code };
    }
    if (block) {
      await completeOccurrence(db, lease, skipped(block));
      return { jobKey, occurrenceKey, status: 'skipped', reason: block };
    }
    if (await cancellationRequested(db, lease)) {
      await completeOccurrence(db, lease, { status: 'CANCELLED', skipReason: 'cancelled' });
      return { jobKey, occurrenceKey, status: 'cancelled' };
    }

    const body = JOB_BODIES[jobKey];
    const outcome = await body({ db, job, schedule, config, readiness, lease, actorId: options.actorId, now, beat, adapter: options.adapter });
    await completeOccurrence(db, lease, outcome);
    return {
      jobKey, occurrenceKey,
      status: outcome.status === 'COMPLETED' ? 'completed' : outcome.status === 'PARTIAL' ? 'partial' : outcome.status === 'CANCELLED' ? 'cancelled' : 'skipped',
      reason: outcome.skipReason ?? undefined,
      summary: outcome.summary as Record<string, unknown> | undefined,
    };
  } catch (error) {
    if (error instanceof LeaseLostError) {
      // Ownership is gone, so nothing may be written about this run: whoever
      // holds the lease now owns its outcome.
      log.warn('seo.monitor.lease.lost', { jobKey, occurrenceKey });
      return { jobKey, occurrenceKey, status: 'not-claimed', reason: 'lease-lost' };
    }
    const safe = sanitizeError(error);
    const retryable = lease.attempt < lease.maxAttempts && !/forbidden|validation/i.test(safe.category);
    const nextRetryAt = retryable ? new Date(now.getTime() + retryDelayMs(schedule, lease.attempt)) : null;
    log.error('seo.monitor.job.failed', { jobKey, occurrenceKey, attempt: lease.attempt, category: safe.category });
    try {
      await completeOccurrence(db, lease, {
        status: 'FAILED', errorCategory: safe.category, errorMessage: safe.message, nextRetryAt,
      });
    } catch (completionError) {
      if (!(completionError instanceof LeaseLostError)) throw completionError;
    }
    return { jobKey, occurrenceKey, status: 'failed', reason: safe.category };
  }
}

/**
 * One monitoring pass: recover abandoned runs, then try every job in registry
 * order. Called by an authorized entry point; never by a page render.
 */
export async function runDueMonitorJobs(options: Omit<ExecuteOptions, 'trigger'>): Promise<RunnerResult> {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const config = await loadConfig(db);
  const recovered = await recoverAbandoned(db, now);

  const outcomes: JobOutcome[] = [];
  if (!config.automationEnabled) {
    return {
      startedAt: now.toISOString(), automationEnabled: false, recoveredOccurrences: recovered,
      outcomes: JOB_KEYS.map((jobKey) => ({ jobKey, occurrenceKey: null, status: 'skipped' as const, reason: 'automation-disabled' })),
    };
  }

  for (const jobKey of JOB_KEYS) {
    outcomes.push(await executeJob(jobKey, { ...options, db, now, trigger: 'schedule' }));
  }
  return { startedAt: now.toISOString(), automationEnabled: true, recoveredOccurrences: recovered, outcomes };
}

export { HEARTBEAT_INTERVAL_MS };
