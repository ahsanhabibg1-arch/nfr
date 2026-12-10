import 'server-only';
import type { PrismaClient, SeoSeverity } from '@prisma/client';
import { prisma } from '../db';
import { roleHasPermission } from '../auth/rbac';
import { audit, type Actor } from './guard';
import { ServiceError } from './articleService';
import {
  GROUP_LABELS, JOB_BY_KEY, JOB_KEYS, MONITOR_JOBS, conflictingJobKeys, type MonitorJob,
} from '../seo-monitor/jobs';
import {
  DEFAULT_CONFIG, LIMITS, describeSchedule, nextDueAt, normalizeConfig,
  type JobSchedule, type MonitorConfig,
} from '../seo-monitor/schedule';
import { executeJob, jobReadiness, loadConfig, saveConfig, systemActor, type JobReadiness } from '../seo-monitor/runner';
import { recoverAbandoned } from '../seo-monitor/coordination';
import { acknowledgeAlert, acknowledgeAllAlerts, alertBadgeCounts, listAlerts } from '../seo-monitor/alerts';
import { SNAPSHOT_SOURCES, type SnapshotSource } from '../seo-monitor/snapshots';

/**
 * SEO-INT-09 §13 — the only entry point the admin UI may use.
 *
 * PERMISSIONS, ENFORCED HERE AND NOT IN THE BROWSER. Reusing the existing RBAC
 * set exactly as approved; nothing is broadened:
 *
 *   seo.audit.view           see monitoring status and execution history
 *   seo.config               edit schedules, flip the automation switch,
 *                            request cancellation, set retention
 *   seo.audit.run            run a site-local job now
 *   search.config            run a provider job now
 *   analytics.provider.manage  manage the connections themselves (already
 *                            enforced by the search-engine service)
 *
 * READING IS NEVER EXECUTING. Nothing in this file starts a job except
 * `runJobNow`, which an administrator must explicitly invoke. Opening the
 * dashboard runs queries only (§03).
 */

const need = (actor: Actor, permission: Parameters<typeof roleHasPermission>[1]) => {
  if (!roleHasPermission(actor.roles, permission)) throw new ServiceError('forbidden', `Not permitted (${permission}).`);
};

export interface JobStatusRow {
  job: Pick<MonitorJob, 'key' | 'label' | 'description' | 'group' | 'provider' | 'requiredConfig' | 'consumesQuota' | 'boundNote'>;
  schedule: JobSchedule;
  scheduleSummary: string;
  nextDueAt: string | null;
  /** Readiness WITHOUT any secret: a code, a sentence and variable NAMES. */
  readiness: { code: JobReadiness['code']; detail: string; missingVariables: string[] };
  /** Jobs that block this one while they run. */
  conflictsWith: string[];
  lastExecution: OccurrenceView | null;
  lastSuccess: OccurrenceView | null;
  activeExecution: OccurrenceView | null;
  /** Whether THIS actor may press Run Now for this job. */
  canRunNow: boolean;
}

export interface OccurrenceView {
  id: string;
  jobKey: string;
  occurrenceKey: string;
  scheduledFor: string;
  trigger: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  attempt: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  retryAfter: string | null;
  skipReason: string | null;
  errorCategory: string | null;
  errorMessage: string | null;
  partial: boolean;
  cancelRequested: boolean;
  leaseExpiresAt: string | null;
  heartbeatAt: string | null;
  claimed: boolean;
  summary: unknown;
  linkedAuditRunId: string | null;
}

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);

const OCCURRENCE_SELECT = {
  id: true, jobKey: true, occurrenceKey: true, scheduledFor: true, trigger: true, status: true,
  startedAt: true, completedAt: true, durationMs: true, attempt: true, maxAttempts: true,
  nextRetryAt: true, retryAfter: true, skipReason: true, errorCategory: true, errorMessage: true,
  partial: true, cancelRequested: true, leaseExpiresAt: true, heartbeatAt: true, claimedBy: true,
  summary: true, linkedAuditRunId: true,
} as const;

type OccurrenceRow = {
  [K in keyof typeof OCCURRENCE_SELECT]: K extends 'claimedBy' ? string | null : unknown;
};

/**
 * `claimedBy` is reduced to a boolean on the way out.
 *
 * It contains a host identifier, which is infrastructure detail with no value
 * in the UI and no business being in a browser payload.
 */
const view = (row: Record<string, unknown>): OccurrenceView => ({
  id: row.id as string,
  jobKey: row.jobKey as string,
  occurrenceKey: row.occurrenceKey as string,
  scheduledFor: (row.scheduledFor as Date).toISOString(),
  trigger: row.trigger as string,
  status: row.status as string,
  startedAt: iso(row.startedAt as Date | null),
  completedAt: iso(row.completedAt as Date | null),
  durationMs: (row.durationMs as number | null) ?? null,
  attempt: row.attempt as number,
  maxAttempts: row.maxAttempts as number,
  nextRetryAt: iso(row.nextRetryAt as Date | null),
  retryAfter: iso(row.retryAfter as Date | null),
  skipReason: (row.skipReason as string | null) ?? null,
  errorCategory: (row.errorCategory as string | null) ?? null,
  errorMessage: (row.errorMessage as string | null) ?? null,
  partial: Boolean(row.partial),
  cancelRequested: Boolean(row.cancelRequested),
  leaseExpiresAt: iso(row.leaseExpiresAt as Date | null),
  heartbeatAt: iso(row.heartbeatAt as Date | null),
  claimed: Boolean(row.claimedBy),
  summary: row.summary ?? null,
  linkedAuditRunId: (row.linkedAuditRunId as string | null) ?? null,
});

export interface MonitoringOverview {
  automationEnabled: boolean;
  timezone: string;
  leaseMinutes: number;
  retention: MonitorConfig['retention'];
  /** Registry metadata for the UI; no secrets. */
  groupLabels: typeof GROUP_LABELS;
  limits: typeof LIMITS;
  jobs: JobStatusRow[];
  totals: {
    enabledJobs: number;
    readyJobs: number;
    blockedJobs: number;
    runningJobs: number;
    failedLast24h: number;
    skippedLast24h: number;
    openAlerts: number;
    unacknowledgedAlerts: number;
  };
  /** True when NOTHING will run automatically — the honest headline state. */
  dormant: boolean;
  canEditConfig: boolean;
  canRunSite: boolean;
  canRunProvider: boolean;
}

/**
 * Everything the dashboard needs, in one bounded set of queries.
 *
 * Reads only. No job is claimed, started or recovered by opening this.
 */
export async function getMonitoringOverview(actor: Actor, db: PrismaClient = prisma): Promise<MonitoringOverview> {
  need(actor, 'seo.audit.view');
  const now = new Date();
  const config = await loadConfig(db);
  const canEditConfig = roleHasPermission(actor.roles, 'seo.config');
  const canRunSite = roleHasPermission(actor.roles, 'seo.audit.run');
  const canRunProvider = roleHasPermission(actor.roles, 'search.config');

  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const [lastPerJob, successPerJob, active, failedLast24h, skippedLast24h, badges] = await Promise.all([
    db.seoMonitorOccurrence.findMany({
      where: { jobKey: { in: [...JOB_KEYS] } },
      orderBy: [{ scheduledFor: 'desc' }, { createdAt: 'desc' }],
      distinct: ['jobKey'], select: OCCURRENCE_SELECT,
    }),
    db.seoMonitorOccurrence.findMany({
      where: { jobKey: { in: [...JOB_KEYS] }, status: { in: ['COMPLETED', 'PARTIAL'] } },
      orderBy: [{ completedAt: 'desc' }], distinct: ['jobKey'], select: OCCURRENCE_SELECT,
    }),
    db.seoMonitorOccurrence.findMany({
      where: { status: 'RUNNING' }, orderBy: { startedAt: 'desc' }, select: OCCURRENCE_SELECT,
    }),
    db.seoMonitorOccurrence.count({ where: { status: 'FAILED', completedAt: { gte: since } } }),
    db.seoMonitorOccurrence.count({ where: { status: 'SKIPPED', completedAt: { gte: since } } }),
    alertBadgeCounts(db),
  ]);

  const lastByJob = new Map(lastPerJob.map((row) => [row.jobKey, row]));
  const successByJob = new Map(successPerJob.map((row) => [row.jobKey, row]));
  const activeByJob = new Map(active.map((row) => [row.jobKey, row]));

  const jobs: JobStatusRow[] = [];
  let ready = 0;
  let blocked = 0;
  for (const job of MONITOR_JOBS) {
    const schedule = config.jobs[job.key];
    const readiness = await jobReadiness(job, db);
    if (readiness.code === 'ready') ready += 1; else blocked += 1;
    const activeRow = activeByJob.get(job.key);
    jobs.push({
      job: {
        key: job.key, label: job.label, description: job.description, group: job.group,
        provider: job.provider, requiredConfig: job.requiredConfig,
        consumesQuota: job.consumesQuota, boundNote: job.boundNote,
      },
      schedule,
      scheduleSummary: describeSchedule(schedule, config.timezone),
      nextDueAt: config.automationEnabled ? iso(nextDueAt(schedule, config.timezone, now)) : null,
      readiness: { code: readiness.code, detail: readiness.detail, missingVariables: readiness.missingVariables },
      conflictsWith: conflictingJobKeys(job.key),
      lastExecution: lastByJob.has(job.key) ? view(lastByJob.get(job.key)!) : null,
      lastSuccess: successByJob.has(job.key) ? view(successByJob.get(job.key)!) : null,
      activeExecution: activeRow ? view(activeRow) : null,
      canRunNow: job.runPermission === 'search.config' ? canRunProvider : canRunSite,
    });
  }

  const enabledJobs = JOB_KEYS.filter((key) => config.jobs[key].enabled && config.jobs[key].cadence !== 'manual').length;
  return {
    automationEnabled: config.automationEnabled,
    timezone: config.timezone,
    leaseMinutes: config.leaseMinutes,
    retention: config.retention,
    groupLabels: GROUP_LABELS,
    limits: LIMITS,
    jobs,
    totals: {
      enabledJobs, readyJobs: ready, blockedJobs: blocked, runningJobs: active.length,
      failedLast24h, skippedLast24h,
      openAlerts: badges.open, unacknowledgedAlerts: badges.unacknowledged,
    },
    dormant: !config.automationEnabled || enabledJobs === 0,
    canEditConfig, canRunSite, canRunProvider,
  };
}

/** Paginated execution history (§03). */
export async function getExecutionHistory(
  actor: Actor,
  filters: { jobKey?: string; status?: string; page?: number; size?: number } = {},
  db: PrismaClient = prisma,
) {
  need(actor, 'seo.audit.view');
  const size = [25, 50, 100].includes(filters.size ?? 0) ? filters.size! : 25;
  const page = Number.isSafeInteger(filters.page) && (filters.page ?? 0) > 0 ? filters.page! : 1;
  const STATUSES = ['SCHEDULED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'SKIPPED', 'CANCELLED', 'INTERRUPTED'];
  const where = {
    ...(filters.jobKey && JOB_BY_KEY[filters.jobKey] ? { jobKey: filters.jobKey } : {}),
    ...(filters.status && STATUSES.includes(filters.status) ? { status: filters.status as never } : {}),
  };
  const [total, rows] = await Promise.all([
    db.seoMonitorOccurrence.count({ where }),
    db.seoMonitorOccurrence.findMany({
      where, orderBy: [{ scheduledFor: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * size, take: size, select: OCCURRENCE_SELECT,
    }),
  ]);
  return { total, page, pageSize: size, rows: rows.map(view) };
}

export interface SnapshotSeries {
  source: SnapshotSource;
  providerKey: string;
  propertyKey: string;
  points: { day: string; observedAt: string; complete: boolean; coverage: number; metrics: Record<string, number> }[];
}

/**
 * Historical series, grouped by lane.
 *
 * Returned as separate series per `source`/provider/property so the UI cannot
 * accidentally plot website policy and provider evidence on one line (§09).
 */
export async function getHistory(
  actor: Actor,
  options: { days?: number } = {},
  db: PrismaClient = prisma,
): Promise<{ series: SnapshotSeries[]; staleEvidenceDays: number }> {
  need(actor, 'seo.audit.view');
  const days = Math.min(730, Math.max(7, options.days ?? 90));
  const since = new Date(Date.now() - days * 24 * 60 * 60_000);
  const rows = await db.seoMonitorSnapshot.findMany({
    where: { observedAt: { gte: since } },
    orderBy: { observedAt: 'asc' }, take: 5_000,
  });

  const grouped = new Map<string, SnapshotSeries>();
  for (const row of rows) {
    if (!SNAPSHOT_SOURCES.includes(row.source as SnapshotSource)) continue;
    const key = `${row.source}\u0000${row.providerKey}\u0000${row.propertyKey}`;
    const series = grouped.get(key) ?? {
      source: row.source as SnapshotSource, providerKey: row.providerKey, propertyKey: row.propertyKey, points: [],
    };
    series.points.push({
      day: row.day.toISOString().slice(0, 10),
      observedAt: row.observedAt.toISOString(),
      complete: row.complete, coverage: row.coverage,
      metrics: (row.metrics ?? {}) as Record<string, number>,
    });
    grouped.set(key, series);
  }
  return { series: [...grouped.values()], staleEvidenceDays: 30 };
}

export interface AlertView {
  id: string; dedupeKey: string; cycle: number; kind: string; severity: string;
  title: string; evidence: string; detail: unknown;
  resourceType: string | null; resourceId: string | null; affectedUrl: string | null;
  providerKey: string; propertyKey: string; jobKey: string | null; contextHref: string | null;
  detectedAt: string; lastSeenAt: string; occurrences: number;
  acknowledgedAt: string | null; resolvedAt: string | null; resolutionNote: string | null;
}

export async function getAlerts(
  actor: Actor,
  query: { includeResolved?: boolean; unacknowledgedOnly?: boolean; severity?: string; kind?: string; take?: number } = {},
  db: PrismaClient = prisma,
): Promise<{ rows: AlertView[]; badges: { unacknowledged: number; open: number } }> {
  need(actor, 'seo.audit.view');
  const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO', 'WARNING', 'NOTICE', 'PASSED'];
  const [rows, badges] = await Promise.all([
    listAlerts(db, {
      includeResolved: query.includeResolved,
      unacknowledgedOnly: query.unacknowledgedOnly,
      severity: query.severity && SEVERITIES.includes(query.severity) ? (query.severity as SeoSeverity) : undefined,
      kind: query.kind,
      take: query.take,
    }),
    alertBadgeCounts(db),
  ]);
  return {
    badges,
    rows: rows.map((row) => ({
      id: row.id, dedupeKey: row.dedupeKey, cycle: row.cycle, kind: row.kind, severity: row.severity,
      title: row.title, evidence: row.evidence, detail: row.detail ?? null,
      resourceType: row.resourceType, resourceId: row.resourceId, affectedUrl: row.affectedUrl,
      providerKey: row.providerKey, propertyKey: row.propertyKey, jobKey: row.jobKey,
      contextHref: row.contextHref,
      detectedAt: row.detectedAt.toISOString(), lastSeenAt: row.lastSeenAt.toISOString(),
      occurrences: row.occurrences,
      acknowledgedAt: iso(row.acknowledgedAt), resolvedAt: iso(row.resolvedAt),
      resolutionNote: row.resolutionNote,
    })),
  };
}

/**
 * The notification badge for the admin chrome.
 *
 * Deliberately the cheapest thing that can answer "is there anything to see?":
 * two indexed counts, no job registry, no readiness probe. It runs on every
 * admin page for a user who may see SEO, so it must stay that cheap. A user
 * without `seo.audit.view` gets zeros rather than an error, because the chrome
 * renders for everyone and a thrown error there would break unrelated screens.
 */
export async function getAlertBadge(actor: Actor, db: PrismaClient = prisma): Promise<{ unacknowledged: number; open: number }> {
  if (!roleHasPermission(actor.roles, 'seo.audit.view')) return { unacknowledged: 0, open: 0 };
  return alertBadgeCounts(db);
}

/** Acknowledge one alert. Explicitly does NOT resolve the condition. */
export async function acknowledge(actor: Actor, id: string, db: PrismaClient = prisma): Promise<{ acknowledged: boolean }> {
  need(actor, 'seo.audit.view');
  const acknowledged = await acknowledgeAlert(db, id, actor.id);
  if (acknowledged) await audit(actor.id, 'seo.monitor.alert.acknowledge', 'seo_monitor_alert', id, 'acknowledged (not resolved)');
  return { acknowledged };
}

export async function acknowledgeAll(actor: Actor, db: PrismaClient = prisma): Promise<{ count: number }> {
  need(actor, 'seo.audit.view');
  const count = await acknowledgeAllAlerts(db, actor.id);
  if (count > 0) await audit(actor.id, 'seo.monitor.alert.acknowledge_all', 'seo_monitor_alert', undefined, `${count} acknowledged (not resolved)`);
  return { count };
}

/** Global automation switch. `seo.config` only. */
export async function setAutomationEnabled(actor: Actor, enabled: boolean, db: PrismaClient = prisma): Promise<MonitorConfig> {
  need(actor, 'seo.config');
  const config = await loadConfig(db);
  const saved = await saveConfig(db, { ...config, automationEnabled: enabled }, actor.id);
  await audit(actor.id, 'seo.monitor.automation', 'seo_config', 'monitor.jobs', enabled ? 'enabled' : 'disabled');
  return saved;
}

export interface JobScheduleInput extends Partial<JobSchedule> { jobKey: string }

/**
 * Update one job's schedule.
 *
 * Validation is server-side and total: `normalizeConfig` clamps every numeric
 * field to `LIMITS` and rejects an unknown cadence or timezone, so a crafted
 * request cannot install a 1-second interval or a 10 000-URL batch.
 */
export async function updateJobSchedule(actor: Actor, input: JobScheduleInput, db: PrismaClient = prisma): Promise<MonitorConfig> {
  need(actor, 'seo.config');
  if (!JOB_BY_KEY[input.jobKey]) throw new ServiceError('validation', 'Unknown monitoring job.');
  const config = await loadConfig(db);
  const { jobKey, ...patch } = input;
  const merged: MonitorConfig = {
    ...config,
    jobs: { ...config.jobs, [jobKey]: { ...config.jobs[jobKey], ...patch } },
  };
  const saved = await saveConfig(db, merged, actor.id);
  await audit(actor.id, 'seo.monitor.schedule', 'seo_config', jobKey, describeSchedule(saved.jobs[jobKey], saved.timezone));
  return saved;
}

/** Timezone, lease duration and retention windows. `seo.config` only. */
export async function updateMonitorSettings(
  actor: Actor,
  input: { timezone?: string; leaseMinutes?: number; retention?: Partial<MonitorConfig['retention']> },
  db: PrismaClient = prisma,
): Promise<MonitorConfig> {
  need(actor, 'seo.config');
  const config = await loadConfig(db);
  const candidate = normalizeConfig({
    ...config,
    timezone: input.timezone ?? config.timezone,
    leaseMinutes: input.leaseMinutes ?? config.leaseMinutes,
    retention: { ...config.retention, ...(input.retention ?? {}) },
  });
  if (input.timezone && candidate.timezone !== input.timezone) {
    throw new ServiceError('validation', 'That is not a recognised IANA time zone.');
  }
  const saved = await saveConfig(db, candidate, actor.id);
  await audit(actor.id, 'seo.monitor.settings', 'seo_config', 'monitor.jobs', `timezone=${saved.timezone} lease=${saved.leaseMinutes}m`);
  return saved;
}

/**
 * Run Now.
 *
 * Goes through `executeJob` with `trigger: 'manual'`, which means the SAME
 * readiness gate, the SAME claim lock, the SAME conflict check, the SAME quota
 * check and the SAME lease as a scheduled run. The only difference is that it
 * ignores the schedule's due time — because the administrator asked.
 *
 * It deliberately does NOT require the global automation switch: an owner must
 * be able to run one job by hand while automation stays off, which is exactly
 * the state this whole stage ships in.
 */
export async function runJobNow(actor: Actor, jobKey: string, db: PrismaClient = prisma) {
  const job = JOB_BY_KEY[jobKey];
  if (!job) throw new ServiceError('validation', 'Unknown monitoring job.');
  need(actor, job.runPermission);
  /*
    SEO-INT-10 §10 — a request can never run as the system.

    `system:` identities are reserved for the trigger endpoint and the CLI, and
    the runner maps them to a NULL audit actor. A human request arriving with
    such an id would therefore land in the audit log unattributed, so it is
    refused outright rather than silently anonymised. Real user ids are UUIDs,
    so this rejects only a forged one.
  */
  if (systemActor(actor.id)) throw new ServiceError('forbidden', 'A request may not execute as the system actor.');

  const outcome = await executeJob(jobKey, { db, actorId: actor.id, trigger: 'manual' });
  await audit(actor.id, 'seo.monitor.run_now', 'seo_monitor_occurrence', outcome.occurrenceKey ?? undefined, `${jobKey}: ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ''}`);
  return outcome;
}

/**
 * Ask a running occurrence to stop at its next checkpoint.
 *
 * Cooperative on purpose: killing a worker mid-write is how partial state
 * becomes corrupt state. The flag is honoured at checkpoints, and a run that
 * ignores it still ends safely through the lease.
 */
export async function requestCancellation(actor: Actor, occurrenceId: string, db: PrismaClient = prisma): Promise<{ requested: boolean }> {
  need(actor, 'seo.config');
  const updated = await db.seoMonitorOccurrence.updateMany({
    where: { id: occurrenceId, status: { in: ['SCHEDULED', 'RUNNING'] } },
    data: { cancelRequested: true },
  });
  if (updated.count === 1) await audit(actor.id, 'seo.monitor.cancel', 'seo_monitor_occurrence', occurrenceId, 'cancellation requested');
  return { requested: updated.count === 1 };
}

/**
 * Sweep leases that expired, marking their runs INTERRUPTED.
 *
 * Exposed so an administrator can reconcile the dashboard after an infrastructure
 * incident without waiting for the next pass. It removes nothing.
 */
export async function recoverInterrupted(actor: Actor, db: PrismaClient = prisma): Promise<{ recovered: number }> {
  need(actor, 'seo.config');
  const recovered = await recoverAbandoned(db);
  if (recovered > 0) await audit(actor.id, 'seo.monitor.recover', 'seo_monitor_occurrence', undefined, `${recovered} interrupted`);
  return { recovered };
}

/**
 * §15 — retention, as a REPORT rather than a deletion.
 *
 * Says exactly how many rows are older than each configured window, so the
 * owner can see the growth curve and decide. Nothing is deleted here, and no
 * automatic deletion exists anywhere in this stage.
 */
export async function getRetentionReport(actor: Actor, db: PrismaClient = prisma) {
  need(actor, 'seo.audit.view');
  const config = await loadConfig(db);
  const cutoff = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000);
  const [occurrences, occurrencesOld, snapshots, snapshotsOld, alerts, alertsOld] = await Promise.all([
    db.seoMonitorOccurrence.count(),
    db.seoMonitorOccurrence.count({ where: { completedAt: { lt: cutoff(config.retention.occurrenceDays) } } }),
    db.seoMonitorSnapshot.count(),
    db.seoMonitorSnapshot.count({ where: { observedAt: { lt: cutoff(config.retention.snapshotDays) } } }),
    db.seoMonitorAlert.count(),
    db.seoMonitorAlert.count({ where: { resolvedAt: { lt: cutoff(config.retention.alertDays) } } }),
  ]);
  return {
    policy: config.retention,
    automaticDeletionEnabled: false,
    tables: [
      { name: 'Monitoring runs', total: occurrences, beyondWindow: occurrencesOld, windowDays: config.retention.occurrenceDays },
      { name: 'Historical snapshots', total: snapshots, beyondWindow: snapshotsOld, windowDays: config.retention.snapshotDays },
      { name: 'Monitoring alerts', total: alerts, beyondWindow: alertsOld, windowDays: config.retention.alertDays },
    ],
    note: 'Nothing is deleted automatically. These counts show what a future, explicitly enabled prune would cover. Findings, recommendations, audit history and provider evidence are never in scope.',
  };
}

export { DEFAULT_CONFIG };
