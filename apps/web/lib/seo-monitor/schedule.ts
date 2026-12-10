/**
 * SEO-INT-09 §05 — schedule configuration: validation, due computation and
 * occurrence identity.
 *
 * PURE. No database and no clock of its own — every function takes `now`, so
 * "is this due?" is testable without waiting and without mocking time.
 *
 * TIME MODEL. Every instant stored or returned here is UTC. A cadence with a
 * wall-clock time (daily, weekly) is expressed in the administrator's configured
 * IANA timezone and converted to UTC through `Intl`, so a 03:00 daily job stays
 * at 03:00 local across a DST transition instead of drifting by an hour.
 */

import { CADENCES, JOB_BY_KEY, JOB_KEYS, type Cadence, type JobScheduleDefaults } from './jobs';

export interface JobSchedule extends JobScheduleDefaults {
  /** Per-job switch. Every job ships disabled (§05). */
  enabled: boolean;
}

export interface MonitorConfig {
  /**
   * Global automation switch. While false NOTHING runs automatically, whatever
   * an individual job says — one control the owner can trust (§03).
   */
  automationEnabled: boolean;
  /** IANA zone the wall-clock cadences are expressed in. */
  timezone: string;
  /** Minutes a claimed run may hold its lease before it is recoverable. */
  leaseMinutes: number;
  /** Retention windows. Documented and configurable; never auto-applied (§15). */
  retention: { occurrenceDays: number; snapshotDays: number; alertDays: number };
  jobs: Record<string, JobSchedule>;
}

export const SEO_MONITOR_CONFIG_KEY = 'monitor.jobs';

/** Bounds every numeric field is clamped to server-side. */
export const LIMITS = {
  minuteOfDay: { min: 0, max: 24 * 60 - 1 },
  dayOfWeek: { min: 0, max: 6 },
  intervalMinutes: { min: 15, max: 7 * 24 * 60 },
  batchSize: { min: 1, max: 200 },
  requestBudget: { min: 1, max: 2000 },
  maxAttempts: { min: 1, max: 5 },
  retryBackoffMinutes: { min: 1, max: 24 * 60 },
  leaseMinutes: { min: 5, max: 180 },
  retentionDays: { min: 30, max: 3650 },
} as const;

export const DEFAULT_CONFIG: MonitorConfig = {
  automationEnabled: false,
  timezone: 'UTC',
  leaseMinutes: 30,
  retention: { occurrenceDays: 180, snapshotDays: 730, alertDays: 365 },
  jobs: Object.fromEntries(JOB_KEYS.map((key) => [key, { enabled: false, ...JOB_BY_KEY[key].defaults }])),
};

const clamp = (value: unknown, fallback: number, { min, max }: { min: number; max: number }): number => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

/** True only for a zone `Intl` actually knows, so a typo cannot silently shift every schedule. */
export function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Normalizes anything read from storage or posted by the browser into a valid
 * config. Unknown job keys are dropped and missing ones are filled from the
 * registry defaults, so adding a job never leaves a stored config invalid and
 * removing one never leaves an orphan schedule that nothing can execute.
 */
export function normalizeConfig(raw: unknown): MonitorConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<MonitorConfig>;
  const zone = typeof input.timezone === 'string' && isValidTimezone(input.timezone) ? input.timezone : DEFAULT_CONFIG.timezone;
  const storedJobs = (input.jobs && typeof input.jobs === 'object' ? input.jobs : {}) as Record<string, Partial<JobSchedule>>;
  const retention = (input.retention && typeof input.retention === 'object' ? input.retention : {}) as Partial<MonitorConfig['retention']>;

  const jobs: Record<string, JobSchedule> = {};
  for (const key of JOB_KEYS) {
    const defaults = JOB_BY_KEY[key].defaults;
    const stored = storedJobs[key] ?? {};
    const cadence = CADENCES.includes(stored.cadence as Cadence) ? (stored.cadence as Cadence) : defaults.cadence;
    jobs[key] = {
      enabled: stored.enabled === true,
      cadence,
      minuteOfDay: clamp(stored.minuteOfDay, defaults.minuteOfDay, LIMITS.minuteOfDay),
      dayOfWeek: clamp(stored.dayOfWeek, defaults.dayOfWeek, LIMITS.dayOfWeek),
      intervalMinutes: clamp(stored.intervalMinutes, defaults.intervalMinutes, LIMITS.intervalMinutes),
      batchSize: clamp(stored.batchSize, defaults.batchSize, LIMITS.batchSize),
      requestBudget: clamp(stored.requestBudget, defaults.requestBudget, LIMITS.requestBudget),
      maxAttempts: clamp(stored.maxAttempts, defaults.maxAttempts, LIMITS.maxAttempts),
      retryBackoffMinutes: clamp(stored.retryBackoffMinutes, defaults.retryBackoffMinutes, LIMITS.retryBackoffMinutes),
    };
  }

  return {
    automationEnabled: input.automationEnabled === true,
    timezone: zone,
    leaseMinutes: clamp(input.leaseMinutes, DEFAULT_CONFIG.leaseMinutes, LIMITS.leaseMinutes),
    retention: {
      occurrenceDays: clamp(retention.occurrenceDays, DEFAULT_CONFIG.retention.occurrenceDays, LIMITS.retentionDays),
      snapshotDays: clamp(retention.snapshotDays, DEFAULT_CONFIG.retention.snapshotDays, LIMITS.retentionDays),
      alertDays: clamp(retention.alertDays, DEFAULT_CONFIG.retention.alertDays, LIMITS.retentionDays),
    },
    jobs,
  };
}

/** The offset of `zone` from UTC at `instant`, in minutes. */
function zoneOffsetMinutes(instant: Date, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/** Wall-clock fields of `instant` as seen in `zone`. */
export function zonedParts(instant: Date, zone: string): { year: number; month: number; day: number; minuteOfDay: number; dayOfWeek: number } {
  const offset = zoneOffsetMinutes(instant, zone);
  const shifted = new Date(instant.getTime() + offset * 60_000);
  return {
    year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate(),
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    dayOfWeek: shifted.getUTCDay(),
  };
}

/**
 * The UTC instant of a wall-clock time in `zone`.
 *
 * Resolved twice: the offset that applies at the target instant is not always
 * the offset that applied at the guess, which is exactly what goes wrong across
 * a DST boundary.
 */
function utcForZonedTime(year: number, month: number, day: number, minuteOfDay: number, zone: string): Date {
  const naive = Date.UTC(year, month - 1, day, Math.floor(minuteOfDay / 60), minuteOfDay % 60);
  let instant = new Date(naive - zoneOffsetMinutes(new Date(naive), zone) * 60_000);
  instant = new Date(naive - zoneOffsetMinutes(instant, zone) * 60_000);
  return instant;
}

/**
 * The next instant at or after `after` at which this schedule fires.
 *
 * Returns null for a manual-only or disabled schedule: "no next run" is a real
 * answer and the dashboard shows it as such rather than inventing a time.
 */
export function nextDueAt(schedule: JobSchedule, zone: string, after: Date): Date | null {
  if (!schedule.enabled || schedule.cadence === 'manual') return null;

  if (schedule.cadence === 'interval') {
    // Anchored to the UTC epoch so every instance computes the same grid and
    // two workers cannot disagree about which occurrence is current.
    const step = schedule.intervalMinutes * 60_000;
    return new Date(Math.ceil((after.getTime() + 1) / step) * step);
  }

  const local = zonedParts(after, zone);
  for (let addDays = 0; addDays <= 14; addDays += 1) {
    const probe = new Date(Date.UTC(local.year, local.month - 1, local.day + addDays));
    const probeLocal = zonedParts(probe, zone);
    if (schedule.cadence === 'weekly') {
      const candidateDow = (local.dayOfWeek + addDays) % 7;
      if (candidateDow !== schedule.dayOfWeek) continue;
    }
    const candidate = utcForZonedTime(probeLocal.year, probeLocal.month, probeLocal.day, schedule.minuteOfDay, zone);
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  return null;
}

/**
 * The most recent occurrence instant at or before `now`, or null if the
 * schedule has not fired yet within the lookback window.
 *
 * This is what makes a due check idempotent: two workers asking at slightly
 * different moments derive the SAME occurrence instant, so they derive the same
 * `occurrenceKey` and contend for one row instead of creating two runs.
 */
export function currentOccurrenceAt(schedule: JobSchedule, zone: string, now: Date, lookbackMinutes = 24 * 60): Date | null {
  if (!schedule.enabled || schedule.cadence === 'manual') return null;

  if (schedule.cadence === 'interval') {
    const step = schedule.intervalMinutes * 60_000;
    return new Date(Math.floor(now.getTime() / step) * step);
  }

  const earliest = now.getTime() - lookbackMinutes * 60_000;
  const local = zonedParts(now, zone);
  for (let backDays = 0; backDays <= 14; backDays += 1) {
    const probe = new Date(Date.UTC(local.year, local.month - 1, local.day - backDays));
    const probeLocal = zonedParts(probe, zone);
    if (schedule.cadence === 'weekly' && probeLocal.dayOfWeek !== schedule.dayOfWeek) continue;
    const candidate = utcForZonedTime(probeLocal.year, probeLocal.month, probeLocal.day, schedule.minuteOfDay, zone);
    const t = candidate.getTime();
    if (t <= now.getTime() && t >= earliest) return candidate;
    if (t < earliest) return null;
  }
  return null;
}

/**
 * Stable identity of one occurrence.
 *
 * Scheduled: `<jobKey>@<ISO instant>` — derived, so every worker computes the
 * same string for the same scheduled moment. The UNIQUE index on this column is
 * what makes a claim atomic.
 *
 * Manual: `<jobKey>!<unique>` — deliberately NOT derived, so an administrator
 * pressing Run Now is never silently merged into a scheduled occurrence.
 */
export function scheduledOccurrenceKey(jobKey: string, instant: Date): string {
  return `${jobKey}@${instant.toISOString()}`;
}

export function manualOccurrenceKey(jobKey: string, unique: string): string {
  return `${jobKey}!${unique}`;
}

export const isManualOccurrenceKey = (key: string) => key.includes('!');

/** Exponential backoff from the job's configured first delay, capped at 24 hours. */
export function retryDelayMs(schedule: JobSchedule, attempt: number): number {
  const base = schedule.retryBackoffMinutes * 60_000;
  return Math.min(base * 2 ** Math.max(0, attempt - 1), 24 * 60 * 60_000);
}

/** Human description of a schedule, used by the workspace and the CLI. */
export function describeSchedule(schedule: JobSchedule, zone: string): string {
  if (!schedule.enabled) return 'Disabled';
  const hhmm = `${String(Math.floor(schedule.minuteOfDay / 60)).padStart(2, '0')}:${String(schedule.minuteOfDay % 60).padStart(2, '0')}`;
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  switch (schedule.cadence) {
    case 'manual': return 'Manual only';
    case 'daily': return `Daily at ${hhmm} ${zone}`;
    case 'weekly': return `Weekly on ${days[schedule.dayOfWeek]} at ${hhmm} ${zone}`;
    case 'interval': return `Every ${schedule.intervalMinutes} minutes`;
  }
}
