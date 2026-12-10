/**
 * SEO-INT-09 §04 — the monitoring job registry.
 *
 * PURE DATA AND PURE FUNCTIONS. No database, no provider, no `server-only`, so
 * the registry can be asserted directly in unit tests and imported by the admin
 * UI for labels without pulling the execution path into the browser bundle.
 *
 * Every job delegates to an execution service that already exists. The registry
 * says WHAT may run, WHEN it is allowed to, and WHICH configuration it needs
 * before it is allowed to try. It never contains the work itself.
 */

/** Which provider a job depends on, when it depends on one at all. */
export type JobProvider = 'GOOGLE_SEARCH_CONSOLE' | 'BING_WEBMASTER';

/** The permission a manual run of this job requires, on top of automation config. */
export type JobRunPermission = 'seo.audit.run' | 'search.config';

export interface MonitorJob {
  key: string;
  label: string;
  /** What the job observes or does, in the owner's terms. */
  description: string;
  /** Grouping in the workspace. */
  group: 'site' | 'google' | 'bing' | 'integrity';
  /**
   * Null for a site-local job. Set for a provider job, which then SKIPS safely
   * unless encryption, a connection and a verified property are all present.
   */
  provider: JobProvider | null;
  /** Environment variable NAMES this job needs. Never values. */
  requiredConfig: string[];
  runPermission: JobRunPermission;
  /** Conservative default schedule. Every job starts DISABLED. */
  defaults: JobScheduleDefaults;
  /** True when the job issues external provider requests and so needs quota. */
  consumesQuota: boolean;
  /**
   * Jobs whose execution must not overlap this one. A full audit and a link
   * analysis both rebuild the inventory, so running them together wastes work
   * and can interleave reconciliation.
   */
  conflictsWith: string[];
  /** Why a run is bounded, shown in the workspace so the limit is not a surprise. */
  boundNote: string | null;
}

export interface JobScheduleDefaults {
  cadence: Cadence;
  /** Minutes past midnight in the configured timezone, for daily/weekly. */
  minuteOfDay: number;
  /** 0 = Sunday … 6 = Saturday. Weekly only. */
  dayOfWeek: number;
  /** Interval cadence only, in minutes. */
  intervalMinutes: number;
  batchSize: number;
  requestBudget: number;
  maxAttempts: number;
  /** First retry delay; later attempts back off exponentially from it. */
  retryBackoffMinutes: number;
}

export type Cadence = 'manual' | 'daily' | 'weekly' | 'interval';
export const CADENCES: readonly Cadence[] = ['manual', 'daily', 'weekly', 'interval'] as const;

const AUDIT = 'seo.audit.run' as const;
const SEARCH = 'search.config' as const;

const base = (over: Partial<JobScheduleDefaults> = {}): JobScheduleDefaults => ({
  cadence: 'manual', minuteOfDay: 3 * 60, dayOfWeek: 1, intervalMinutes: 360,
  batchSize: 25, requestBudget: 50, maxAttempts: 1, retryBackoffMinutes: 15,
  ...over,
});

/**
 * The eleven supported jobs (§04), in the order the workspace lists them.
 *
 * Provider jobs are independently configurable: Google and Bing never share a
 * schedule, a budget or an enable switch, so one being unavailable can never
 * disable or throttle the other.
 */
export const MONITOR_JOBS: readonly MonitorJob[] = [
  {
    key: 'technical-audit',
    label: 'Technical SEO audit',
    description: 'Runs the existing deterministic audit engine over stored content and reconciles findings.',
    group: 'site', provider: null, requiredConfig: [], runPermission: AUDIT,
    defaults: base({ cadence: 'daily', minuteOfDay: 3 * 60 }),
    consumesQuota: false, conflictsWith: ['link-analysis', 'finding-reconciliation'],
    boundNote: 'Bounded by the existing audit inventory; no network requests.',
  },
  {
    key: 'link-analysis',
    label: 'Internal link analysis',
    description: 'Rebuilds the internal link graph and refreshes linking opportunities.',
    group: 'site', provider: null, requiredConfig: [], runPermission: AUDIT,
    defaults: base({ cadence: 'weekly', minuteOfDay: 4 * 60, dayOfWeek: 1 }),
    consumesQuota: false, conflictsWith: ['technical-audit', 'finding-reconciliation'],
    boundNote: 'Writes in bounded batches; reconciles only the sources it analyzed.',
  },
  {
    key: 'gsc-performance-sync',
    label: 'Google Search Console performance sync',
    description: 'Imports search performance rows for the connected Google property.',
    group: 'google', provider: 'GOOGLE_SEARCH_CONSOLE',
    requiredConfig: ['GOOGLE_SEARCH_CONSOLE_CLIENT_ID', 'GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET', 'SEARCH_OAUTH_BASE_URL'],
    runPermission: SEARCH, defaults: base({ cadence: 'daily', minuteOfDay: 5 * 60, requestBudget: 25 }),
    consumesQuota: true, conflictsWith: [],
    boundNote: 'One bounded date window per run, never a full history re-import.',
  },
  {
    key: 'gsc-sitemap-sync',
    label: 'Google sitemap sync',
    description: 'Records Google’s view of the submitted sitemaps and reconciles sitemap findings.',
    group: 'google', provider: 'GOOGLE_SEARCH_CONSOLE',
    requiredConfig: ['GOOGLE_SEARCH_CONSOLE_CLIENT_ID', 'GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET', 'SEARCH_OAUTH_BASE_URL'],
    runPermission: SEARCH, defaults: base({ cadence: 'daily', minuteOfDay: 5 * 60 + 30, requestBudget: 10 }),
    consumesQuota: true, conflictsWith: [],
    boundNote: 'Reads sitemap status only. Never submits a sitemap or a URL.',
  },
  {
    key: 'gsc-url-inspection',
    label: 'Google URL inspection batch',
    description: 'Inspects a bounded batch of eligible URLs whose evidence is missing, stale or changed.',
    group: 'google', provider: 'GOOGLE_SEARCH_CONSOLE',
    requiredConfig: ['GOOGLE_SEARCH_CONSOLE_CLIENT_ID', 'GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET', 'SEARCH_OAUTH_BASE_URL'],
    runPermission: SEARCH, defaults: base({ cadence: 'weekly', minuteOfDay: 6 * 60, dayOfWeek: 2, batchSize: 10, requestBudget: 10 }),
    consumesQuota: true, conflictsWith: [],
    boundNote: 'Never inspects the whole site: a prioritised batch, capped by the request budget.',
  },
  {
    key: 'bing-performance-sync',
    label: 'Bing Webmaster performance sync',
    description: 'Imports search performance rows for the connected Bing property.',
    group: 'bing', provider: 'BING_WEBMASTER',
    requiredConfig: ['BING_WEBMASTER_CLIENT_ID', 'BING_WEBMASTER_CLIENT_SECRET', 'SEARCH_OAUTH_BASE_URL'],
    runPermission: SEARCH, defaults: base({ cadence: 'daily', minuteOfDay: 5 * 60 + 15, requestBudget: 25 }),
    consumesQuota: true, conflictsWith: [],
    boundNote: 'One bounded date window per run.',
  },
  {
    key: 'bing-sitemap-sync',
    label: 'Bing sitemap sync',
    description: 'Records Bing’s view of the submitted sitemaps and reconciles sitemap findings.',
    group: 'bing', provider: 'BING_WEBMASTER',
    requiredConfig: ['BING_WEBMASTER_CLIENT_ID', 'BING_WEBMASTER_CLIENT_SECRET', 'SEARCH_OAUTH_BASE_URL'],
    runPermission: SEARCH, defaults: base({ cadence: 'daily', minuteOfDay: 5 * 60 + 45, requestBudget: 10 }),
    consumesQuota: true, conflictsWith: [],
    boundNote: 'Reads sitemap status only. Never submits a sitemap or a URL.',
  },
  {
    key: 'bing-url-inspection',
    label: 'Bing URL inspection batch',
    description: 'Inspects a bounded batch of URLs where Bing supports inspection.',
    group: 'bing', provider: 'BING_WEBMASTER',
    requiredConfig: ['BING_WEBMASTER_CLIENT_ID', 'BING_WEBMASTER_CLIENT_SECRET', 'SEARCH_OAUTH_BASE_URL'],
    runPermission: SEARCH, defaults: base({ cadence: 'weekly', minuteOfDay: 6 * 60 + 30, dayOfWeek: 3, batchSize: 10, requestBudget: 10 }),
    consumesQuota: true, conflictsWith: [],
    boundNote: 'Skips with a stated reason when the provider does not support inspection.',
  },
  {
    key: 'indexing-change-detection',
    label: 'Indexing status change detection',
    description: 'Compares the latest stored observations and raises alerts for real changes.',
    group: 'integrity', provider: null, requiredConfig: [], runPermission: AUDIT,
    defaults: base({ cadence: 'daily', minuteOfDay: 7 * 60 }),
    consumesQuota: false, conflictsWith: [],
    boundNote: 'Reads stored observations only. Unknown evidence is never read as deindexing.',
  },
  {
    key: 'finding-reconciliation',
    label: 'SEO finding reconciliation',
    description: 'Re-verifies open findings against current content so fixed issues close themselves.',
    group: 'integrity', provider: null, requiredConfig: [], runPermission: AUDIT,
    defaults: base({ cadence: 'weekly', minuteOfDay: 7 * 60 + 30, dayOfWeek: 4 }),
    consumesQuota: false, conflictsWith: ['technical-audit', 'link-analysis'],
    boundNote: 'Resolves and reopens findings; never deletes finding history.',
  },
  {
    key: 'freshness-check',
    label: 'Monitoring and evidence freshness check',
    description: 'Checks that monitoring itself is running and that provider evidence is not stale.',
    group: 'integrity', provider: null, requiredConfig: [], runPermission: AUDIT,
    defaults: base({ cadence: 'daily', minuteOfDay: 8 * 60 }),
    consumesQuota: false, conflictsWith: [],
    boundNote: 'Aggregate queries only. This is the job that notices other jobs stopped.',
  },
] as const;

/**
 * Key → job lookup, with a NULL PROTOTYPE.
 *
 * A plain object answers `map['__proto__']` with `Object.prototype`, and
 * `map['toString']` with a function — both truthy. Every `if (!JOB_BY_KEY[key])`
 * guard in the service layer would then wave a crafted key straight through.
 * The same hazard was already fixed once for homepage SECTION ids; this closes
 * it here by construction rather than by remembering to call `Object.hasOwn`.
 */
export const JOB_BY_KEY: Record<string, MonitorJob> = Object.assign(
  Object.create(null) as Record<string, MonitorJob>,
  Object.fromEntries(MONITOR_JOBS.map((job) => [job.key, job])),
);

export const JOB_KEYS: readonly string[] = MONITOR_JOBS.map((job) => job.key);

export const GROUP_LABELS: Record<MonitorJob['group'], string> = {
  site: 'Site analysis',
  google: 'Google Search Console',
  bing: 'Bing Webmaster',
  integrity: 'Integrity & monitoring',
};

/**
 * Jobs that must not run while `jobKey` runs — the relation is symmetric even
 * if only one side declared it, so a one-sided registry entry cannot open a
 * window where two conflicting jobs overlap.
 */
export function conflictingJobKeys(jobKey: string): string[] {
  const declared = JOB_BY_KEY[jobKey]?.conflictsWith ?? [];
  const reverse = MONITOR_JOBS.filter((job) => job.conflictsWith.includes(jobKey)).map((job) => job.key);
  return [...new Set([...declared, ...reverse])].filter((key) => key !== jobKey);
}
