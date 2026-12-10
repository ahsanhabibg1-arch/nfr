import { describe, it, expect } from 'vitest';
import {
  MONITOR_JOBS, JOB_BY_KEY, JOB_KEYS, GROUP_LABELS, CADENCES, conflictingJobKeys,
} from '../lib/seo-monitor/jobs';
import {
  DEFAULT_CONFIG, LIMITS, normalizeConfig, isValidTimezone, nextDueAt, currentOccurrenceAt,
  scheduledOccurrenceKey, manualOccurrenceKey, isManualOccurrenceKey, retryDelayMs, describeSchedule,
  zonedParts, type JobSchedule,
} from '../lib/seo-monitor/schedule';
import {
  DETECTOR_KINDS, comparable, detectPolicyChanges, detectProviderChanges,
  detectProviderHealth, detectMonitoringHealth, type Observation,
} from '../lib/seo-monitor/detection';
import { utcDay, SNAPSHOT_SOURCES, STALE_EVIDENCE_DAYS } from '../lib/seo-monitor/snapshots';
import { sanitizeError } from '../lib/seo-monitor/runner';

/**
 * SEO-INT-09 — focused unit coverage for the PURE half of monitoring.
 *
 * Everything asserted here runs without a database, a clock or a provider, so
 * "is this due?", "do two workers agree?" and "is this really deindexing?" are
 * decided by arguments rather than by waiting.
 */

const schedule = (over: Partial<JobSchedule> = {}): JobSchedule => ({
  enabled: true, cadence: 'daily', minuteOfDay: 3 * 60, dayOfWeek: 1, intervalMinutes: 360,
  batchSize: 25, requestBudget: 50, maxAttempts: 1, retryBackoffMinutes: 15, ...over,
});

const observation = (over: Partial<Observation> = {}): Observation => ({
  source: 'website-policy', providerKey: '', propertyKey: '',
  observedAt: new Date('2026-12-10T00:00:00Z'), complete: true, coverage: 100, metrics: {}, ...over,
});

describe('SEO-INT-09 job registry', () => {
  it('registers exactly the eleven supported jobs, every one disabled by default', () => {
    expect(MONITOR_JOBS).toHaveLength(11);
    expect(new Set(JOB_KEYS).size).toBe(11);
    for (const job of MONITOR_JOBS) {
      // §05: nothing may ship enabled. The default config is the shipped state.
      expect(DEFAULT_CONFIG.jobs[job.key].enabled).toBe(false);
      expect(CADENCES).toContain(job.defaults.cadence);
      expect(GROUP_LABELS[job.group]).toBeTruthy();
      expect(['seo.audit.run', 'search.config']).toContain(job.runPermission);
    }
    expect(DEFAULT_CONFIG.automationEnabled).toBe(false);
  });

  it('never puts a secret VALUE in requiredConfig — only variable names', () => {
    for (const job of MONITOR_JOBS) {
      for (const name of job.requiredConfig) {
        expect(name).toMatch(/^[A-Z0-9_]+$/);
      }
    }
  });

  it('makes the conflict relation symmetric even when only one side declares it', () => {
    for (const job of MONITOR_JOBS) {
      for (const other of conflictingJobKeys(job.key)) {
        expect(conflictingJobKeys(other)).toContain(job.key);
        expect(other).not.toBe(job.key);
      }
    }
    // The audit and the link analysis both rebuild the inventory.
    expect(conflictingJobKeys('technical-audit')).toContain('link-analysis');
    expect(conflictingJobKeys('link-analysis')).toContain('technical-audit');
  });

  it('marks exactly the provider jobs as quota-consuming', () => {
    for (const job of MONITOR_JOBS) {
      if (job.consumesQuota) expect(job.provider).not.toBeNull();
    }
  });
});

describe('SEO-INT-09 configuration normalization', () => {
  it('clamps every numeric field into its documented bounds', () => {
    const config = normalizeConfig({
      automationEnabled: true, timezone: 'UTC', leaseMinutes: 9_999,
      retention: { occurrenceDays: 1, snapshotDays: 10_000_000, alertDays: -5 },
      jobs: {
        'technical-audit': {
          enabled: true, cadence: 'interval', intervalMinutes: 1, batchSize: 100_000,
          requestBudget: 999_999, maxAttempts: 99, retryBackoffMinutes: 0, minuteOfDay: 99_999, dayOfWeek: 12,
        },
      },
    });
    expect(config.leaseMinutes).toBe(LIMITS.leaseMinutes.max);
    expect(config.retention.occurrenceDays).toBe(LIMITS.retentionDays.min);
    expect(config.retention.snapshotDays).toBe(LIMITS.retentionDays.max);
    expect(config.retention.alertDays).toBe(LIMITS.retentionDays.min);
    const job = config.jobs['technical-audit'];
    expect(job.intervalMinutes).toBe(LIMITS.intervalMinutes.min);
    expect(job.batchSize).toBe(LIMITS.batchSize.max);
    expect(job.requestBudget).toBe(LIMITS.requestBudget.max);
    expect(job.maxAttempts).toBe(LIMITS.maxAttempts.max);
    expect(job.retryBackoffMinutes).toBe(LIMITS.retryBackoffMinutes.min);
    expect(job.minuteOfDay).toBe(LIMITS.minuteOfDay.max);
    expect(job.dayOfWeek).toBe(LIMITS.dayOfWeek.max);
  });

  it('refuses an unknown timezone and an unknown cadence instead of storing them', () => {
    expect(isValidTimezone('America/Denver')).toBe(true);
    expect(isValidTimezone('Mars/Olympus_Mons')).toBe(false);
    const config = normalizeConfig({ timezone: 'Nowhere/Nothing', jobs: { 'technical-audit': { cadence: 'hourly' } } });
    expect(config.timezone).toBe('UTC');
    expect(config.jobs['technical-audit'].cadence).toBe(JOB_BY_KEY['technical-audit'].defaults.cadence);
  });

  it('drops a stored job that no longer exists and fills one that was added', () => {
    const config = normalizeConfig({ jobs: { 'retired-job': { enabled: true, cadence: 'daily' } } });
    expect(config.jobs['retired-job']).toBeUndefined();
    expect(Object.keys(config.jobs).sort()).toEqual([...JOB_KEYS].sort());
  });

  it('treats a non-boolean enabled flag as disabled, so garbage cannot switch a job on', () => {
    const config = normalizeConfig({ automationEnabled: 'yes', jobs: { 'technical-audit': { enabled: 1 } } });
    expect(config.automationEnabled).toBe(false);
    expect(config.jobs['technical-audit'].enabled).toBe(false);
  });

  it('normalizes garbage input to the shipped defaults rather than throwing', () => {
    for (const input of [null, undefined, 42, 'nonsense', []]) {
      const config = normalizeConfig(input);
      expect(config.automationEnabled).toBe(false);
      expect(Object.keys(config.jobs)).toHaveLength(11);
    }
  });
});

describe('SEO-INT-09 due computation', () => {
  it('returns no next run for a disabled or manual-only schedule', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    expect(nextDueAt(schedule({ enabled: false }), 'UTC', now)).toBeNull();
    expect(nextDueAt(schedule({ cadence: 'manual' }), 'UTC', now)).toBeNull();
    expect(currentOccurrenceAt(schedule({ enabled: false }), 'UTC', now)).toBeNull();
  });

  it('computes the next daily run in the configured zone, not the server zone', () => {
    const next = nextDueAt(schedule({ minuteOfDay: 3 * 60 }), 'America/Denver', new Date('2026-12-10T12:00:00Z'));
    // 03:00 MST is 10:00Z the following day.
    expect(next?.toISOString()).toBe('2026-12-11T10:00:00.000Z');
    expect(zonedParts(next!, 'America/Denver').minuteOfDay).toBe(3 * 60);
  });

  it('keeps a wall-clock daily schedule at the same local time across a DST change', () => {
    // US DST ends 2027-11-07. The 03:00 local run must stay 03:00 local.
    const before = nextDueAt(schedule({ minuteOfDay: 3 * 60 }), 'America/Denver', new Date('2027-11-05T12:00:00Z'));
    const after = nextDueAt(schedule({ minuteOfDay: 3 * 60 }), 'America/Denver', new Date('2027-11-09T12:00:00Z'));
    expect(zonedParts(before!, 'America/Denver').minuteOfDay).toBe(3 * 60);
    expect(zonedParts(after!, 'America/Denver').minuteOfDay).toBe(3 * 60);
    // ...which means the UTC instants differ by an hour, as they must.
    expect(before!.getUTCHours()).toBe(9);
    expect(after!.getUTCHours()).toBe(10);
  });

  it('respects the configured weekday for a weekly schedule', () => {
    const next = nextDueAt(schedule({ cadence: 'weekly', dayOfWeek: 3, minuteOfDay: 60 }), 'UTC', new Date('2026-12-10T12:00:00Z'));
    expect(next).not.toBeNull();
    expect(next!.getUTCDay()).toBe(3);
    expect(next!.getTime()).toBeGreaterThan(new Date('2026-12-10T12:00:00Z').getTime());
  });

  it('anchors interval cadences to a shared grid so two workers derive one occurrence', () => {
    const job = schedule({ cadence: 'interval', intervalMinutes: 60 });
    // Two workers asking 90 seconds apart must agree on the CURRENT occurrence.
    const a = currentOccurrenceAt(job, 'UTC', new Date('2026-12-10T12:00:30Z'));
    const b = currentOccurrenceAt(job, 'UTC', new Date('2026-12-10T12:02:00Z'));
    expect(a?.toISOString()).toBe('2026-12-10T12:00:00.000Z');
    expect(b?.toISOString()).toBe(a?.toISOString());
    expect(scheduledOccurrenceKey('x', a!)).toBe(scheduledOccurrenceKey('x', b!));
  });

  it('agrees on one occurrence for a daily schedule across a long polling spread', () => {
    const job = schedule({ cadence: 'daily', minuteOfDay: 3 * 60 });
    const first = currentOccurrenceAt(job, 'UTC', new Date('2026-12-10T03:00:10Z'));
    const later = currentOccurrenceAt(job, 'UTC', new Date('2026-12-10T08:44:00Z'));
    expect(first?.toISOString()).toBe('2026-12-10T03:00:00.000Z');
    expect(later?.toISOString()).toBe(first?.toISOString());
  });

  it('reports nothing current when the last firing is older than the lookback window', () => {
    const job = schedule({ cadence: 'daily', minuteOfDay: 3 * 60 });
    // Asking at 06:00 with a 60-minute lookback: the 03:00 occurrence is too old.
    expect(currentOccurrenceAt(job, 'UTC', new Date('2026-12-10T06:00:00Z'), 60)).toBeNull();
  });

  it('separates manual identities from derived scheduled ones', () => {
    const scheduled = scheduledOccurrenceKey('technical-audit', new Date('2026-12-10T03:00:00Z'));
    const manual = manualOccurrenceKey('technical-audit', 'abc123');
    expect(scheduled).toBe('technical-audit@2026-12-10T03:00:00.000Z');
    expect(isManualOccurrenceKey(scheduled)).toBe(false);
    expect(isManualOccurrenceKey(manual)).toBe(true);
    expect(manual).not.toBe(scheduled);
  });

  it('backs off exponentially and never past 24 hours', () => {
    const job = schedule({ retryBackoffMinutes: 15 });
    expect(retryDelayMs(job, 1)).toBe(15 * 60_000);
    expect(retryDelayMs(job, 2)).toBe(30 * 60_000);
    expect(retryDelayMs(job, 3)).toBe(60 * 60_000);
    expect(retryDelayMs(job, 40)).toBe(24 * 60 * 60_000);
  });

  it('describes a schedule in words an owner can check', () => {
    expect(describeSchedule(schedule({ enabled: false }), 'UTC')).toBe('Disabled');
    expect(describeSchedule(schedule({ cadence: 'daily', minuteOfDay: 185 }), 'UTC')).toBe('Daily at 03:05 UTC');
    expect(describeSchedule(schedule({ cadence: 'weekly', dayOfWeek: 2, minuteOfDay: 0 }), 'UTC')).toBe('Weekly on Tuesday at 00:00 UTC');
    expect(describeSchedule(schedule({ cadence: 'interval', intervalMinutes: 45 }), 'UTC')).toBe('Every 45 minutes');
  });
});

describe('SEO-INT-09 change detection', () => {
  it('only compares observations from the same lane', () => {
    const a = observation({ source: 'provider-evidence', providerKey: 'GOOGLE', propertyKey: 'p1' });
    expect(comparable(a, { ...a })).toBe(true);
    expect(comparable(a, { ...a, propertyKey: 'p2' })).toBe(false);
    expect(comparable(a, { ...a, source: 'website-policy' })).toBe(false);
    // A cross-lane pair produces nothing rather than a bogus delta.
    expect(detectProviderChanges(a, { ...a, propertyKey: 'p2', metrics: { knownIndexed: 99 } })).toEqual([]);
  });

  it('reports absolute conditions on a first observation but never a fabricated delta', () => {
    const first = observation({ metrics: { unexpectedIndexingResources: 4, internalLinksBroken: 3 } });
    const kinds = detectPolicyChanges(first, null).map((c) => c.kind);
    expect(kinds).toContain('indexing-policy-unexpected');
    for (const candidate of detectPolicyChanges(first, null)) {
      // A first run cannot claim something "fell" — there is no previous value.
      expect(candidate.detail?.previous ?? null).toBeNull();
    }
  });

  it('never reports a drop in confirmations as deindexing when the evidence set shrank', () => {
    const lane = { source: 'provider-evidence' as const, providerKey: 'GOOGLE_SEARCH_CONSOLE', propertyKey: 'https://nfrguide.com/' };
    const previous = observation({ ...lane, metrics: { knownIndexed: 50, inspectedResources: 80 } });
    const current = observation({ ...lane, metrics: { knownIndexed: 20, inspectedResources: 30 } });
    const candidates = detectProviderChanges(current, previous);
    const kinds = candidates.map((c) => c.kind);
    expect(kinds).toContain('provider-evidence-stale');
    expect(kinds).not.toContain('provider-indexing-changed');
    expect(candidates[0].evidence).toMatch(/not confirmed deindexing/i);
  });

  it('does report a real indexing change when the evidence set held or grew', () => {
    const lane = { source: 'provider-evidence' as const, providerKey: 'GOOGLE_SEARCH_CONSOLE', propertyKey: 'https://nfrguide.com/' };
    const previous = observation({ ...lane, metrics: { knownIndexed: 50, inspectedResources: 80 } });
    const current = observation({ ...lane, metrics: { knownIndexed: 20, inspectedResources: 80 } });
    const candidates = detectProviderChanges(current, previous);
    expect(candidates.map((c) => c.kind)).toContain('provider-indexing-changed');
  });

  it('keys an alert on the condition, not on its size, so a growing count does not re-alert', () => {
    const small = detectPolicyChanges(observation({ metrics: { unexpectedIndexingResources: 2 } }), null);
    const large = detectPolicyChanges(observation({ metrics: { unexpectedIndexingResources: 40 } }), null);
    const key = (list: { dedupeKey: string; kind: string }[], kind: string) => list.find((c) => c.kind === kind)?.dedupeKey;
    expect(key(small, 'indexing-policy-unexpected')).toBe(key(large, 'indexing-policy-unexpected'));
    // The count still reaches the operator — in the evidence, not the identity.
    expect(large.find((c) => c.kind === 'indexing-policy-unexpected')?.evidence).toContain('40');
  });

  it('raises nothing at all for a clean observation', () => {
    expect(detectPolicyChanges(observation({ metrics: { unexpectedIndexingResources: 0, internalLinksBroken: 0 } }), null)).toEqual([]);
    expect(detectProviderHealth({
      providerKey: 'GOOGLE_SEARCH_CONSOLE', propertyKey: 'p', consecutiveFailures: 0,
      connectionStatus: 'CONNECTED', authErrorCode: null,
      quotaExhausted: false, quotaScope: null, quotaResetAt: null,
    })).toEqual([]);
    expect(detectMonitoringHealth({ interruptedJobKeys: [], stalledJobs: [] })).toEqual([]);
  });

  it('reports provider and monitoring health with declared kinds only', () => {
    const all = [
      ...detectProviderChanges(
        observation({ source: 'provider-evidence', providerKey: 'BING_WEBMASTER', propertyKey: 'p', metrics: { staleEvidence: 10, inspectedResources: 12 } }),
        null,
      ),
      ...detectProviderHealth({
        providerKey: 'BING_WEBMASTER', propertyKey: 'p', consecutiveFailures: 4,
        connectionStatus: 'ERROR', authErrorCode: 'invalid_grant',
        quotaExhausted: true, quotaScope: 'url-inspection', quotaResetAt: new Date('2026-12-11T00:00:00Z'),
      }),
      ...detectMonitoringHealth({
        interruptedJobKeys: ['technical-audit'],
        stalledJobs: [{ jobKey: 'link-analysis', lastSuccessAt: null, expectedWithinMinutes: 60 }],
      }),
      ...detectPolicyChanges(observation({ metrics: { unexpectedIndexingResources: 1 } }), null),
    ];
    expect(all.length).toBeGreaterThan(0);
    for (const candidate of all) {
      expect(DETECTOR_KINDS as readonly string[]).toContain(candidate.kind);
      expect(candidate.dedupeKey.length).toBeGreaterThan(0);
      expect(candidate.title.length).toBeGreaterThan(0);
      expect(candidate.evidence.length).toBeGreaterThan(0);
    }
  });
});

describe('SEO-INT-09 snapshot identity', () => {
  it('reduces an instant to its UTC calendar day', () => {
    expect(utcDay(new Date('2026-12-10T23:59:59Z')).toISOString()).toBe('2026-12-10T00:00:00.000Z');
    expect(utcDay(new Date('2026-12-11T00:00:01Z')).toISOString()).toBe('2026-12-11T00:00:00.000Z');
  });

  it('keeps the three evidence lanes separate and names a freshness bound', () => {
    expect(SNAPSHOT_SOURCES).toEqual(['website-policy', 'provider-evidence', 'imported-report']);
    expect(STALE_EVIDENCE_DAYS).toBeGreaterThan(0);
  });
});

describe('SEO-INT-09 error sanitization', () => {
  it('never persists a token, a key or a signed URL from a provider error', () => {
    const cases = [
      'Request failed: access_token=ya29.a0AfH6SMBxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      'GET https://example.com/x?key=AIzaSyD-ssssssssssssssssssssssssssssss failed',
      'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
    ];
    for (const message of cases) {
      const { message: safe } = sanitizeError(new Error(message));
      expect(safe).not.toMatch(/ya29\.|AIzaSy|eyJhbGci/);
      // Either the value was redacted in place or the whole message was
      // replaced by the fixed one. Both are safe; the raw value is not present.
      expect(/\[redacted\]/.test(safe) || safe === 'The job failed. See the server log for details.').toBe(true);
    }
  });

  it('keeps an ordinary message and reports a category', () => {
    const { category, message } = sanitizeError(new TypeError('Cannot read properties of undefined'));
    expect(category).toBeTruthy();
    expect(message).toContain('Cannot read properties');
  });

  it('survives a thrown non-error without leaking its shape', () => {
    const { message } = sanitizeError({ secret: 'hunter2' });
    expect(message).not.toContain('hunter2');
  });
});
