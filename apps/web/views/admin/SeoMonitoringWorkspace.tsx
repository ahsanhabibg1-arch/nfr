'use client';

import React, { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  getExecutionHistoryAction, getMonitoringHistoryAction, getMonitoringAlertsAction,
  acknowledgeAlertAction, acknowledgeAllAlertsAction, setAutomationEnabledAction,
  updateJobScheduleAction, updateMonitorSettingsAction, runMonitorJobNowAction,
  requestCancellationAction, recoverInterruptedAction, getRetentionReportAction,
} from '../../app/admin/seo-monitor-actions';
import type {
  getMonitoringOverview, getExecutionHistory, getHistory, getAlerts, getRetentionReport,
} from '../../lib/cms/seoMonitorService';

/**
 * SEO-INT-09 §03 — the Monitoring & Automation workspace.
 *
 * STYLING NOTE (SEO-INT-10 §13). Do not use Tailwind `dark:` utilities here.
 * This site themes itself by re-pointing custom properties under
 * `[data-nfr-theme='dark']`, and the `dark:` variant keys off the OPERATING
 * SYSTEM's preference instead — so a `dark:` class would make this one tab
 * follow the OS while every sibling tab followed the user's chosen theme. Use
 * the semantic tokens (`bg-surface`, `text-content`, `border-line`,
 * `text-ink-muted`) when a surface needs to theme.
 *
 * One more tab inside the existing SEO Intelligence screen, not a second SEO
 * product. The only data rendered with the page is the overview the server
 * already computed; execution history, historical series, alerts and the
 * retention report are each fetched by a server action the first time their
 * section is opened.
 *
 * OPENING THIS RUNS NOTHING. Every action below is read-only except the ones an
 * administrator presses: Run Now, the schedule editors, the automation switch,
 * acknowledge, cancel and recover. There is no effect that starts a job on
 * mount, no polling that triggers work, and no "refresh" that executes.
 *
 * NO FABRICATED METRICS. Every number comes from a persisted row. Where nothing
 * has been recorded the section says so instead of showing a zero that looks
 * like a measurement, and a provider job that cannot run shows exactly which
 * configuration is missing — variable NAMES only, never values.
 */

export type MonitoringOverview = Awaited<ReturnType<typeof getMonitoringOverview>>;
type ExecutionHistory = Awaited<ReturnType<typeof getExecutionHistory>>;
type Historical = Awaited<ReturnType<typeof getHistory>>;
type AlertData = Awaited<ReturnType<typeof getAlerts>>;
type Retention = Awaited<ReturnType<typeof getRetentionReport>>;
type JobRow = MonitoringOverview['jobs'][number];
type Occurrence = NonNullable<JobRow['lastExecution']>;

interface Props {
  overview: MonitoringOverview;
}

type Section = 'status' | 'jobs' | 'history' | 'trends' | 'alerts' | 'retention';

const SECTIONS: { id: Section; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'jobs', label: 'Jobs & Schedules' },
  { id: 'history', label: 'Execution History' },
  { id: 'trends', label: 'Historical Intelligence' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'retention', label: 'Retention' },
];

const STATUS_LABELS: Record<string, string> = {
  SCHEDULED: 'Scheduled', RUNNING: 'Running', COMPLETED: 'Completed', PARTIAL: 'Partial',
  FAILED: 'Failed', SKIPPED: 'Skipped', CANCELLED: 'Cancelled', INTERRUPTED: 'Interrupted',
};
const STATUS_COLOR: Record<string, string> = {
  COMPLETED: 'bg-emerald-50 border-emerald-200 text-emerald-800',
  PARTIAL: 'bg-amber-50 border-amber-200 text-amber-800',
  SKIPPED: 'bg-stone-50 border-stone-200 text-stone-700',
  FAILED: 'bg-rose-50 border-rose-200 text-rose-800',
  INTERRUPTED: 'bg-rose-50 border-rose-200 text-rose-800',
  CANCELLED: 'bg-stone-50 border-stone-200 text-stone-700',
  RUNNING: 'bg-sky-50 border-sky-200 text-sky-800',
  SCHEDULED: 'bg-sky-50 border-sky-200 text-sky-800',
};

/**
 * A manual run's outcome vocabulary is NOT the stored occurrence status: it also
 * reports the pre-execution decisions (`not-due`, `not-claimed`), which never
 * become a row of their own. Mapped here so the UI never shows a raw token.
 */
const OUTCOME_LABELS: Record<string, string> = {
  completed: 'completed', partial: 'completed partially', failed: 'failed', skipped: 'skipped safely',
  cancelled: 'cancelled', 'not-due': 'not due yet', 'not-claimed': 'already claimed by another worker',
};

const READINESS_LABELS: Record<string, string> = {
  ready: 'Ready',
  'not-configured': 'Configuration missing',
  'not-connected': 'Provider not connected',
  'no-property': 'No verified property',
  unsupported: 'Not available',
};

const SEVERITY_COLOR: Record<string, string> = {
  CRITICAL: 'bg-rose-50 border-rose-200 text-rose-800',
  HIGH: 'bg-rose-50 border-rose-200 text-rose-800',
  WARNING: 'bg-amber-50 border-amber-200 text-amber-800',
  MEDIUM: 'bg-amber-50 border-amber-200 text-amber-800',
  LOW: 'bg-sky-50 border-sky-200 text-sky-800',
  NOTICE: 'bg-sky-50 border-sky-200 text-sky-800',
  INFO: 'bg-stone-50 border-stone-200 text-stone-700',
  PASSED: 'bg-emerald-50 border-emerald-200 text-emerald-800',
};

const SOURCE_LABELS: Record<string, string> = {
  'website-policy': 'Website policy (what this site declares)',
  'provider-evidence': 'Provider evidence (what Google or Bing reported)',
  'imported-report': 'Imported reports (operator uploads)',
};

const CADENCE_OPTIONS: [string, string][] = [
  ['manual', 'Manual only'],
  ['daily', 'Daily'],
  ['weekly', 'Weekly'],
  ['interval', 'Every N minutes'],
];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PAGE_SIZES = [25, 50, 100];

const stamp = (value: string | null) => (value ? `${value.slice(0, 16).replace('T', ' ')} UTC` : '—');
const duration = (ms: number | null | undefined) => {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
};
const hhmm = (minuteOfDay: number) =>
  `${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
const minutesFromHhmm = (value: string): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return minutes >= 0 && minutes <= 24 * 60 - 1 ? minutes : null;
};
const titleCase = (key: string) =>
  key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

const Tile: React.FC<{ label: string; value: React.ReactNode; hint?: string; tone?: 'plain' | 'warn' | 'bad' }> =
  ({ label, value, hint, tone = 'plain' }) => (
    <div className={`rounded-xs border p-3 ${
      tone === 'bad' ? 'border-rose-200 bg-rose-50'
        : tone === 'warn' ? 'border-amber-200 bg-amber-50'
          : 'border-line bg-surface'}`}>
      <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-content">{value}</p>
      {hint && <p className="mt-1 text-[11px] text-ink-muted">{hint}</p>}
    </div>
  );

const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="rounded-xs border border-dashed border-line p-4 text-xs text-ink-muted">{children}</p>
);

const Loading: React.FC = () => (
  <p role="status" aria-live="polite" className="rounded-xs border border-dashed border-line p-4 text-xs text-ink-muted">Loading…</p>
);

const Pill: React.FC<{ className?: string; children: React.ReactNode }> = ({ className = '', children }) => (
  <span className={`inline-block rounded-xs border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${className}`}>
    {children}
  </span>
);

const Select: React.FC<{ label: string; value: string; onChange: (v: string) => void; options: [string, string][]; disabled?: boolean }> =
  ({ label, value, onChange, options, disabled }) => (
    <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
      {label}
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}
        className="rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal text-content disabled:opacity-50">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );

/** Numeric field that only commits a value the server bounds also allow. */
const NumberField: React.FC<{
  label: string; value: number; min: number; max: number; disabled?: boolean; hint?: string;
  onCommit: (v: number) => void;
}> = ({ label, value, min, max, disabled, hint, onCommit }) => {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  const commit = () => {
    const n = Number(draft);
    if (!Number.isFinite(n)) { setDraft(String(value)); return; }
    const clamped = Math.min(max, Math.max(min, Math.round(n)));
    setDraft(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };
  return (
    <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
      {label}
      <input type="number" inputMode="numeric" min={min} max={max} value={draft} disabled={disabled}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
        className="w-full rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal tabular-nums text-content disabled:opacity-50" />
      <span className="text-[10px] font-normal normal-case tracking-normal text-ink-muted">{hint ?? `${min}–${max}`}</span>
    </label>
  );
};

/* ═══════════════════════════════ root ═══════════════════════════════ */

export const SeoMonitoringWorkspace: React.FC<Props> = ({ overview }) => {
  const router = useRouter();
  const [section, setSection] = useState<Section>('status');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const flash = useCallback((tone: 'ok' | 'bad', text: string) => {
    setNotice({ tone, text });
    setTimeout(() => setNotice(null), 12_000);
  }, []);

  const toggleAutomation = () => startTransition(async () => {
    const next = !overview.automationEnabled;
    const r = await setAutomationEnabledAction(next);
    if (!r.ok) { flash('bad', r.error || 'Could not change the automation switch.'); return; }
    flash('ok', next
      ? 'Automation is now enabled. Jobs that are individually enabled will run at their next due time once an execution trigger calls the runner.'
      : 'Automation is now disabled. Nothing will run automatically; Run Now still works.');
    router.refresh();
  });

  return (
    <section className="space-y-4" aria-label="SEO monitoring and automation" data-testid="seo-monitoring-workspace">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-content">Monitoring &amp; Automation</h2>
          <p className="mt-1 max-w-3xl text-xs text-ink-muted">
            Scheduled and manual SEO monitoring built on the existing audit engine, internal linking analysis and
            search-engine integrations. Opening this page runs nothing — every execution below is either scheduled by
            you or started with Run&nbsp;Now.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Pill className={overview.dormant
            ? 'bg-stone-50 border-stone-200 text-stone-700'
            : 'bg-emerald-50 border-emerald-200 text-emerald-800'}>
            {overview.dormant ? 'Dormant' : 'Automation active'}
          </Pill>
          {overview.canEditConfig && (
            <button onClick={toggleAutomation} disabled={pending} data-testid="monitor-automation-toggle"
              className="rounded-xs bg-[#0F1115] px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#D4A757] disabled:opacity-50">
              {overview.automationEnabled ? 'Disable automation' : 'Enable automation'}
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div role="status" aria-live="polite" className={`rounded-xs border p-3 text-xs ${
          notice.tone === 'ok'
            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
            : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
          {notice.text}
        </div>
      )}

      <nav className="flex flex-wrap gap-1 border-b border-line" aria-label="Monitoring sections">
        {SECTIONS.map((s) => (
          <button key={s.id} onClick={() => setSection(s.id)} aria-current={section === s.id ? 'page' : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-xs font-semibold ${section === s.id ? 'border-[#D4A757] text-content' : 'border-transparent text-ink-muted hover:text-content'}`}>
            {s.label}
            {s.id === 'alerts' && overview.totals.unacknowledgedAlerts > 0 && (
              <span className="ml-1.5 rounded-xs bg-rose-600 px-1 py-0.5 text-[10px] font-bold tabular-nums text-white">
                {overview.totals.unacknowledgedAlerts}
              </span>
            )}
          </button>
        ))}
      </nav>

      {section === 'status' && <StatusSection overview={overview} flash={flash} />}
      {section === 'jobs' && <JobsSection overview={overview} flash={flash} />}
      {section === 'history' && <HistorySection overview={overview} flash={flash} />}
      {section === 'trends' && <TrendsSection />}
      {section === 'alerts' && <AlertsSection flash={flash} />}
      {section === 'retention' && <RetentionSection />}
    </section>
  );
};

/* ═══════════════════════════════ status ═══════════════════════════════ */

const StatusSection: React.FC<{ overview: MonitoringOverview; flash: (t: 'ok' | 'bad', m: string) => void }> =
  ({ overview, flash }) => {
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const { totals, limits } = overview;

    const save = (input: Parameters<typeof updateMonitorSettingsAction>[0], message: string) =>
      startTransition(async () => {
        const r = await updateMonitorSettingsAction(input);
        if (!r.ok) { flash('bad', r.error || 'Could not save that setting.'); return; }
        flash('ok', message);
        router.refresh();
      });

    const recover = () => startTransition(async () => {
      const r = await recoverInterruptedAction();
      if (!r.ok) { flash('bad', r.error || 'Could not reconcile interrupted runs.'); return; }
      flash('ok', r.recovered === 0
        ? 'No interrupted runs found — every lease is either live or already closed.'
        : `${r.recovered} run(s) whose lease had expired are now marked interrupted. Nothing was deleted.`);
      router.refresh();
    });

    return (
      <div className="space-y-4">
        <div className={`rounded-xs border p-3 text-xs ${overview.dormant
          ? 'border-line bg-surface-sunken text-ink-muted'
          : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {overview.automationEnabled && totals.enabledJobs > 0 ? (
            <>Automation is enabled and {totals.enabledJobs} job(s) have a recurring schedule. They run when an
              execution trigger calls the monitoring runner; no recurring trigger is configured by this release.</>
          ) : !overview.automationEnabled ? (
            <>Automation is <strong className="text-content">disabled</strong>. Nothing runs on a schedule, whatever an
              individual job says. Run&nbsp;Now still works and is fully audited.</>
          ) : (
            <>Automation is enabled but every job is set to manual or disabled, so nothing will run on its own.</>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Tile label="Jobs scheduled" value={`${totals.enabledJobs} / ${overview.jobs.length}`} hint="Enabled with a recurring cadence" />
          <Tile label="Ready to run" value={totals.readyJobs} hint={`${totals.blockedJobs} blocked on configuration`} />
          <Tile label="Running now" value={totals.runningJobs} hint="Holding a live lease" />
          <Tile label="Open alerts" value={totals.openAlerts} tone={totals.openAlerts > 0 ? 'warn' : 'plain'}
            hint={`${totals.unacknowledgedAlerts} not yet acknowledged`} />
          <Tile label="Failed (24h)" value={totals.failedLast24h} tone={totals.failedLast24h > 0 ? 'bad' : 'plain'} hint="Completed with an error" />
          <Tile label="Skipped (24h)" value={totals.skippedLast24h} hint="Safely declined — not a failure" />
          <Tile label="Time zone" value={<span className="text-base">{overview.timezone}</span>} hint="Wall-clock cadences are read in this zone" />
          <Tile label="Lease" value={`${overview.leaseMinutes}m`} hint="Longer than this and a run is recoverable" />
        </div>

        {overview.canEditConfig ? (
          <div className="rounded-xs border border-line bg-surface p-3">
            <h3 className="text-xs font-semibold text-content">Global settings</h3>
            <p className="mt-1 text-[11px] text-ink-muted">
              Every value is re-validated and clamped on the server, so a value outside the stated range cannot be stored.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                Time zone
                <input defaultValue={overview.timezone} disabled={pending}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== overview.timezone) save({ timezone: v }, `Schedules now read in ${v}.`); }}
                  className="rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal text-content disabled:opacity-50" />
                <span className="text-[10px] font-normal normal-case tracking-normal text-ink-muted">IANA name, e.g. America/Denver</span>
              </label>
              <NumberField label="Lease minutes" value={overview.leaseMinutes} min={limits.leaseMinutes.min} max={limits.leaseMinutes.max}
                disabled={pending} onCommit={(v) => save({ leaseMinutes: v }, `Lease duration set to ${v} minutes.`)} />
              <NumberField label="Keep runs (days)" value={overview.retention.occurrenceDays} min={limits.retentionDays.min} max={limits.retentionDays.max}
                disabled={pending} hint="Reported only; nothing is deleted"
                onCommit={(v) => save({ retention: { occurrenceDays: v } }, `Run retention window set to ${v} days.`)} />
              <NumberField label="Keep snapshots (days)" value={overview.retention.snapshotDays} min={limits.retentionDays.min} max={limits.retentionDays.max}
                disabled={pending} hint="Reported only; nothing is deleted"
                onCommit={(v) => save({ retention: { snapshotDays: v } }, `Snapshot retention window set to ${v} days.`)} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button onClick={recover} disabled={pending}
                className="rounded-xs border border-line px-3 py-1.5 text-xs font-semibold text-content disabled:opacity-50">
                Reconcile interrupted runs
              </button>
              <span className="text-[11px] text-ink-muted">
                Marks runs whose lease expired as interrupted so the dashboard matches reality. Deletes nothing.
              </span>
            </div>
          </div>
        ) : (
          <Empty>
            You can see monitoring status and history. Changing schedules, the automation switch or retention requires
            the SEO configuration permission.
          </Empty>
        )}
      </div>
    );
  };

/* ═══════════════════════════════ jobs ═══════════════════════════════ */

const JobsSection: React.FC<{ overview: MonitoringOverview; flash: (t: 'ok' | 'bad', m: string) => void }> =
  ({ overview, flash }) => {
    const groups = useMemo(() => {
      const byGroup = new Map<string, JobRow[]>();
      for (const row of overview.jobs) {
        const list = byGroup.get(row.job.group) ?? [];
        list.push(row);
        byGroup.set(row.job.group, list);
      }
      return [...byGroup.entries()];
    }, [overview.jobs]);

    return (
      <div className="space-y-5">
        {groups.map(([group, rows]) => (
          <div key={group} className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
              {overview.groupLabels[group as keyof typeof overview.groupLabels] ?? group}
            </h3>
            <div className="grid gap-3 xl:grid-cols-2">
              {rows.map((row) => <JobCard key={row.job.key} row={row} overview={overview} flash={flash} />)}
            </div>
          </div>
        ))}
      </div>
    );
  };

const JobCard: React.FC<{ row: JobRow; overview: MonitoringOverview; flash: (t: 'ok' | 'bad', m: string) => void }> =
  ({ row, overview, flash }) => {
    const router = useRouter();
    const [pending, startTransition] = useTransition();
    const [open, setOpen] = useState(false);
    const { job, schedule, readiness } = row;
    const limits = overview.limits;
    const editable = overview.canEditConfig;

    const patch = (input: Partial<typeof schedule>, message: string) => startTransition(async () => {
      const r = await updateJobScheduleAction({ jobKey: job.key, ...input });
      if (!r.ok) { flash('bad', r.error || 'Could not save that schedule.'); return; }
      flash('ok', message);
      router.refresh();
    });

    const runNow = () => startTransition(async () => {
      const r = await runMonitorJobNowAction(job.key);
      if (!r.ok) { flash('bad', r.error || 'Could not start that job.'); return; }
      const o = r.outcome;
      flash(o.status === 'failed' ? 'bad' : 'ok',
        `${job.label}: ${OUTCOME_LABELS[o.status] ?? o.status}${o.reason ? ` — ${o.reason}` : ''}.`);
      router.refresh();
    });

    const cancel = (id: string) => startTransition(async () => {
      const r = await requestCancellationAction(id);
      if (!r.ok) { flash('bad', r.error || 'Could not request cancellation.'); return; }
      flash('ok', r.requested
        ? 'Cancellation requested. The run stops at its next checkpoint rather than being killed mid-write.'
        : 'That run had already finished.');
      router.refresh();
    });

    const active = row.activeExecution;
    const last = row.lastExecution;

    return (
      <article className="rounded-xs border border-line bg-surface p-3" data-testid={`monitor-job-${job.key}`}>
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h4 className="text-xs font-semibold text-content">{job.label}</h4>
            <p className="mt-1 text-[11px] text-ink-muted">{job.description}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Pill className={readiness.code === 'ready'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-amber-50 border-amber-200 text-amber-800'}>
              {READINESS_LABELS[readiness.code] ?? readiness.code}
            </Pill>
            <Pill className={schedule.enabled
              ? 'bg-sky-50 border-sky-200 text-sky-800'
              : 'bg-stone-50 border-stone-200 text-stone-700'}>
              {schedule.enabled ? 'Enabled' : 'Disabled'}
            </Pill>
          </div>
        </header>

        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[11px] sm:grid-cols-3">
          <div><dt className="text-ink-muted">Schedule</dt><dd className="text-content">{row.scheduleSummary}</dd></div>
          <div><dt className="text-ink-muted">Next run</dt><dd className="text-content">{row.nextDueAt ? stamp(row.nextDueAt) : overview.automationEnabled ? 'Not scheduled' : 'Automation off'}</dd></div>
          <div><dt className="text-ink-muted">Last run</dt><dd className="text-content">{last ? stamp(last.completedAt ?? last.startedAt ?? last.scheduledFor) : 'Never'}</dd></div>
          <div><dt className="text-ink-muted">Last success</dt><dd className="text-content">{row.lastSuccess ? stamp(row.lastSuccess.completedAt) : 'Never'}</dd></div>
          <div><dt className="text-ink-muted">Duration</dt><dd className="tabular-nums text-content">{duration(last?.durationMs ?? null)}</dd></div>
          <div><dt className="text-ink-muted">Status</dt><dd>
            {last ? <Pill className={STATUS_COLOR[last.status] ?? ''}>{STATUS_LABELS[last.status] ?? last.status}</Pill> : <span className="text-ink-muted">—</span>}
          </dd></div>
        </dl>

        {readiness.code !== 'ready' && (
          <p className="mt-3 rounded-xs border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-800">
            {readiness.detail}
            {readiness.missingVariables.length > 0 && (
              <> Missing configuration: <code className="font-mono">{readiness.missingVariables.join(', ')}</code>.</>
            )}
          </p>
        )}

        {job.boundNote && <p className="mt-2 text-[11px] text-ink-muted">{job.boundNote}</p>}

        {last?.skipReason && (
          <p className="mt-2 text-[11px] text-ink-muted">Last skipped because: {last.skipReason}</p>
        )}
        {last?.errorMessage && (
          <p className="mt-2 rounded-xs border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800">
            {last.errorCategory ? `${last.errorCategory}: ` : ''}{last.errorMessage}
          </p>
        )}
        {last && last.attempt < last.maxAttempts && last.nextRetryAt && (
          <p className="mt-2 text-[11px] text-ink-muted">Retry {last.attempt + 1} of {last.maxAttempts} scheduled for {stamp(last.nextRetryAt)}.</p>
        )}

        {active && (
          <div className="mt-3 rounded-xs border border-sky-200 bg-sky-50 p-2 text-[11px] text-sky-900">
            Running since {stamp(active.startedAt)} · last heartbeat {stamp(active.heartbeatAt)} · lease until {stamp(active.leaseExpiresAt)}
            {active.cancelRequested && ' · cancellation requested'}
            {overview.canEditConfig && !active.cancelRequested && (
              <button onClick={() => cancel(active.id)} disabled={pending}
                className="ml-2 rounded-xs border border-sky-300 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider disabled:opacity-50">
                Request stop
              </button>
            )}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {row.canRunNow ? (
            <button onClick={runNow} disabled={pending || Boolean(active)} data-testid={`monitor-run-${job.key}`}
              className="rounded-xs bg-[#0F1115] px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-[#D4A757] disabled:opacity-50">
              {pending ? 'Working…' : active ? 'Already running' : 'Run now'}
            </button>
          ) : (
            <span className="text-[11px] text-ink-muted">
              Running this job requires the {job.provider ? 'search-engine configuration' : 'SEO audit run'} permission.
            </span>
          )}
          {editable && (
            <>
              <button onClick={() => patch({ enabled: !schedule.enabled }, `${job.label} ${schedule.enabled ? 'disabled' : 'enabled'}.`)}
                disabled={pending}
                className="rounded-xs border border-line px-3 py-1.5 text-xs font-semibold text-content disabled:opacity-50">
                {schedule.enabled ? 'Disable schedule' : 'Enable schedule'}
              </button>
              <button onClick={() => setOpen((v) => !v)} aria-expanded={open}
                className="rounded-xs border border-line px-3 py-1.5 text-xs font-semibold text-content">
                {open ? 'Hide schedule settings' : 'Schedule settings'}
              </button>
            </>
          )}
          {job.consumesQuota && <span className="text-[11px] text-ink-muted">Consumes provider quota.</span>}
          {row.conflictsWith.length > 0 && (
            <span className="text-[11px] text-ink-muted">Will not overlap: {row.conflictsWith.join(', ')}.</span>
          )}
        </div>

        {open && editable && (
          <div className="mt-3 grid gap-3 border-t border-line pt-3 sm:grid-cols-2 xl:grid-cols-3">
            <Select label="Cadence" value={schedule.cadence} disabled={pending} options={CADENCE_OPTIONS}
              onChange={(v) => patch({ cadence: v as typeof schedule.cadence }, `${job.label} cadence set to ${v}.`)} />
            {(schedule.cadence === 'daily' || schedule.cadence === 'weekly') && (
              <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                Time of day
                <input type="time" defaultValue={hhmm(schedule.minuteOfDay)} disabled={pending}
                  onBlur={(e) => { const m = minutesFromHhmm(e.target.value); if (m !== null && m !== schedule.minuteOfDay) patch({ minuteOfDay: m }, `${job.label} will run at ${hhmm(m)} ${overview.timezone}.`); }}
                  className="rounded-xs border border-line bg-surface px-2 py-1 text-xs font-normal normal-case tracking-normal text-content disabled:opacity-50" />
                <span className="text-[10px] font-normal normal-case tracking-normal text-ink-muted">In {overview.timezone}</span>
              </label>
            )}
            {schedule.cadence === 'weekly' && (
              <Select label="Day" value={String(schedule.dayOfWeek)} disabled={pending}
                options={DAY_NAMES.map((d, i) => [String(i), d] as [string, string])}
                onChange={(v) => patch({ dayOfWeek: Number(v) }, `${job.label} will run on ${DAY_NAMES[Number(v)]}.`)} />
            )}
            {schedule.cadence === 'interval' && (
              <NumberField label="Interval (minutes)" value={schedule.intervalMinutes}
                min={limits.intervalMinutes.min} max={limits.intervalMinutes.max} disabled={pending}
                onCommit={(v) => patch({ intervalMinutes: v }, `${job.label} will run every ${v} minutes.`)} />
            )}
            <NumberField label="Batch size" value={schedule.batchSize} min={limits.batchSize.min} max={limits.batchSize.max}
              disabled={pending} hint="Resources examined per run"
              onCommit={(v) => patch({ batchSize: v }, `${job.label} batch size set to ${v}.`)} />
            {job.consumesQuota && (
              <NumberField label="Request budget" value={schedule.requestBudget} min={limits.requestBudget.min} max={limits.requestBudget.max}
                disabled={pending} hint="Provider calls one run may spend"
                onCommit={(v) => patch({ requestBudget: v }, `${job.label} request budget set to ${v}.`)} />
            )}
            <NumberField label="Max attempts" value={schedule.maxAttempts} min={limits.maxAttempts.min} max={limits.maxAttempts.max}
              disabled={pending} hint="Including the first try"
              onCommit={(v) => patch({ maxAttempts: v }, `${job.label} will attempt up to ${v} time(s).`)} />
            <NumberField label="Retry backoff (minutes)" value={schedule.retryBackoffMinutes}
              min={limits.retryBackoffMinutes.min} max={limits.retryBackoffMinutes.max} disabled={pending}
              hint="First delay; later attempts back off"
              onCommit={(v) => patch({ retryBackoffMinutes: v }, `${job.label} first retry delay set to ${v} minutes.`)} />
            {job.requiredConfig.length > 0 && (
              <p className="text-[11px] text-ink-muted sm:col-span-2 xl:col-span-3">
                Requires configuration: <code className="font-mono">{job.requiredConfig.join(', ')}</code>. Values are
                never shown here or sent to the browser.
              </p>
            )}
          </div>
        )}
      </article>
    );
  };

/* ═══════════════════════ execution history ═══════════════════════ */

const HistorySection: React.FC<{ overview: MonitoringOverview; flash: (t: 'ok' | 'bad', m: string) => void }> =
  ({ overview, flash }) => {
    const [data, setData] = useState<ExecutionHistory | null>(null);
    const [state, setState] = useState<'loading' | 'idle' | 'error'>('loading');
    const [jobKey, setJobKey] = useState('');
    const [status, setStatus] = useState('');
    const [page, setPage] = useState(1);
    const [size, setSize] = useState(25);
    const [expanded, setExpanded] = useState<string | null>(null);

    useEffect(() => {
      let live = true;
      setState('loading');
      void getExecutionHistoryAction({ jobKey: jobKey || undefined, status: status || undefined, page, size }).then((r) => {
        if (!live) return;
        if (r.ok) { setData(r.data); setState('idle'); }
        else { flash('bad', r.error || 'Could not load execution history.'); setState('error'); }
      });
      return () => { live = false; };
    }, [jobKey, status, page, size, flash]);

    const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <Select label="Job" value={jobKey} onChange={(v) => { setJobKey(v); setPage(1); }}
            options={[['', 'All jobs'], ...overview.jobs.map((r) => [r.job.key, r.job.label] as [string, string])]} />
          <Select label="Status" value={status} onChange={(v) => { setStatus(v); setPage(1); }}
            options={[['', 'All statuses'], ...(Object.entries(STATUS_LABELS) as [string, string][])]} />
          <Select label="Per page" value={String(size)} onChange={(v) => { setSize(Number(v)); setPage(1); }}
            options={PAGE_SIZES.map((n) => [String(n), String(n)] as [string, string])} />
          {data && <p className="text-[11px] text-ink-muted">{data.total} run(s) recorded.</p>}
        </div>

        {state === 'loading' && <Loading />}
        {state === 'idle' && data && data.rows.length === 0 && (
          <Empty>No monitoring runs match this filter. Nothing has been fabricated to fill the table.</Empty>
        )}

        {state === 'idle' && data && data.rows.length > 0 && (
          <div className="overflow-x-auto rounded-xs border border-line">
            <table className="w-full min-w-[56rem] text-left text-[11px]">
              <thead className="bg-surface-sunken text-[10px] uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="px-2 py-1.5">Job</th>
                  <th className="px-2 py-1.5">Scheduled for</th>
                  <th className="px-2 py-1.5">Trigger</th>
                  <th className="px-2 py-1.5">Status</th>
                  <th className="px-2 py-1.5">Started</th>
                  <th className="px-2 py-1.5">Duration</th>
                  <th className="px-2 py-1.5">Attempt</th>
                  <th className="px-2 py-1.5">Detail</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <React.Fragment key={r.id}>
                    <tr className="border-t border-line align-top">
                      <td className="px-2 py-1.5 text-content">{overview.jobs.find((j) => j.job.key === r.jobKey)?.job.label ?? r.jobKey}</td>
                      <td className="px-2 py-1.5 tabular-nums text-ink-muted">{stamp(r.scheduledFor)}</td>
                      <td className="px-2 py-1.5 text-ink-muted">{r.trigger}</td>
                      <td className="px-2 py-1.5"><Pill className={STATUS_COLOR[r.status] ?? ''}>{STATUS_LABELS[r.status] ?? r.status}</Pill></td>
                      <td className="px-2 py-1.5 tabular-nums text-ink-muted">{stamp(r.startedAt)}</td>
                      <td className="px-2 py-1.5 tabular-nums text-ink-muted">{duration(r.durationMs)}</td>
                      <td className="px-2 py-1.5 tabular-nums text-ink-muted">{r.attempt} / {r.maxAttempts}</td>
                      <td className="px-2 py-1.5">
                        <button onClick={() => setExpanded(expanded === r.id ? null : r.id)} aria-expanded={expanded === r.id}
                          className="text-[11px] font-semibold text-content underline decoration-dotted">
                          {expanded === r.id ? 'Hide' : 'Show'}
                        </button>
                      </td>
                    </tr>
                    {expanded === r.id && (
                      <tr className="border-t border-line bg-surface-sunken">
                        <td colSpan={8} className="px-2 py-2">
                          <OccurrenceDetail occurrence={r} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {state === 'idle' && data && pages > 1 && (
          <div className="flex items-center gap-2 text-[11px]">
            <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}
              className="rounded-xs border border-line px-2 py-1 font-semibold text-content disabled:opacity-40">Previous</button>
            <span className="text-ink-muted">Page {page} of {pages}</span>
            <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages}
              className="rounded-xs border border-line px-2 py-1 font-semibold text-content disabled:opacity-40">Next</button>
          </div>
        )}
      </div>
    );
  };

const OccurrenceDetail: React.FC<{ occurrence: Occurrence }> = ({ occurrence }) => {
  const summary = occurrence.summary && typeof occurrence.summary === 'object'
    ? Object.entries(occurrence.summary as Record<string, unknown>)
    : [];
  return (
    <div className="space-y-2 text-[11px]">
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-3">
        <div><dt className="text-ink-muted">Occurrence</dt><dd className="break-all font-mono text-content">{occurrence.occurrenceKey}</dd></div>
        <div><dt className="text-ink-muted">Completed</dt><dd className="text-content">{stamp(occurrence.completedAt)}</dd></div>
        <div><dt className="text-ink-muted">Lease held</dt><dd className="text-content">{occurrence.claimed ? `until ${stamp(occurrence.leaseExpiresAt)}` : 'not held'}</dd></div>
        {occurrence.skipReason && <div><dt className="text-ink-muted">Skipped because</dt><dd className="text-content">{occurrence.skipReason}</dd></div>}
        {occurrence.retryAfter && <div><dt className="text-ink-muted">Provider asked to retry after</dt><dd className="text-content">{stamp(occurrence.retryAfter)}</dd></div>}
        {occurrence.linkedAuditRunId && <div><dt className="text-ink-muted">Audit run</dt><dd className="break-all font-mono text-content">{occurrence.linkedAuditRunId}</dd></div>}
      </dl>
      {occurrence.errorMessage && (
        <p className="rounded-xs border border-rose-200 bg-rose-50 p-2 text-rose-800">
          {occurrence.errorCategory ? `${occurrence.errorCategory}: ` : ''}{occurrence.errorMessage}
        </p>
      )}
      {summary.length > 0 && (
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-3">
          {summary.map(([key, value]) => (
            <div key={key}>
              <dt className="text-ink-muted">{titleCase(key)}</dt>
              <dd className="break-words text-content">
                {typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {summary.length === 0 && !occurrence.errorMessage && <p className="text-ink-muted">No additional detail was recorded for this run.</p>}
    </div>
  );
};

/* ═══════════════════════ historical intelligence ═══════════════════════ */

const RANGE_OPTIONS: [string, string][] = [['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last 12 months'], ['730', 'Last 24 months']];

const TrendsSection: React.FC = () => {
  const [data, setData] = useState<Historical | null>(null);
  const [state, setState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [days, setDays] = useState('90');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setState('loading');
    void getMonitoringHistoryAction(Number(days)).then((r) => {
      if (!live) return;
      if (r.ok) { setData(r.data); setState('idle'); }
      else { setError(r.error || 'Could not load historical snapshots.'); setState('error'); }
    });
    return () => { live = false; };
  }, [days]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Select label="Range" value={days} onChange={setDays} options={RANGE_OPTIONS} />
        <p className="max-w-2xl text-[11px] text-ink-muted">
          Each lane is plotted separately on purpose. What this site declares, what a search engine reported and what an
          operator uploaded are different kinds of evidence, and a site-wide indexing total is never inferred from a
          partial inspection sample.
        </p>
      </div>

      {state === 'loading' && <Loading />}
      {state === 'error' && <Empty>{error}</Empty>}
      {state === 'idle' && data && data.series.length === 0 && (
        <Empty>
          No historical snapshots have been recorded yet. Snapshots are written by the monitoring jobs; run one, or
          enable a schedule, and the series will begin from that observation. Nothing is back-filled.
        </Empty>
      )}
      {state === 'idle' && data && data.series.map((series) => (
        <SeriesPanel key={`${series.source}|${series.providerKey}|${series.propertyKey}`} series={series} staleDays={data.staleEvidenceDays} />
      ))}
    </div>
  );
};

const SeriesPanel: React.FC<{ series: Historical['series'][number]; staleDays: number }> = ({ series, staleDays }) => {
  const metricKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const p of series.points) for (const k of Object.keys(p.metrics)) keys.add(k);
    return [...keys].sort();
  }, [series.points]);
  const [metric, setMetric] = useState(metricKeys[0] ?? '');
  useEffect(() => { if (!metricKeys.includes(metric)) setMetric(metricKeys[0] ?? ''); }, [metricKeys, metric]);

  const points = series.points.filter((p) => typeof p.metrics[metric] === 'number');
  const latest = series.points[series.points.length - 1];
  const first = points[0];
  const last = points[points.length - 1];
  const delta = first && last ? last.metrics[metric] - first.metrics[metric] : 0;
  const incomplete = series.points.filter((p) => !p.complete).length;

  return (
    <div className="rounded-xs border border-line bg-surface p-3">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-content">{SOURCE_LABELS[series.source] ?? series.source}</h3>
          <p className="mt-1 text-[11px] text-ink-muted">
            {series.providerKey || series.propertyKey
              ? `${series.providerKey || 'no provider'} · ${series.propertyKey || 'no property'}`
              : 'This site'} · {series.points.length} observation(s)
            {incomplete > 0 && ` · ${incomplete} incomplete`}
          </p>
        </div>
        {metricKeys.length > 0 && (
          <Select label="Metric" value={metric} onChange={setMetric}
            options={metricKeys.map((k) => [k, titleCase(k)] as [string, string])} />
        )}
      </header>

      {points.length === 0 || !last ? (
        <Empty>No numeric values recorded for this metric.</Empty>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-baseline gap-4">
            <p className="text-2xl font-bold tabular-nums text-content">{last.metrics[metric]}</p>
            <p className={`text-xs font-semibold tabular-nums ${delta > 0 ? 'text-emerald-700' : delta < 0 ? 'text-rose-700' : 'text-ink-muted'}`}>
              {delta > 0 ? '+' : ''}{delta} over {points.length} observation(s)
            </p>
            <p className="text-[11px] text-ink-muted">Latest observation {stamp(latest?.observedAt ?? null)}</p>
          </div>
          <Sparkline values={points.map((p) => p.metrics[metric])} complete={points.map((p) => p.complete)} />
          <p className="mt-2 text-[11px] text-ink-muted">
            {series.source === 'provider-evidence'
              ? `Evidence older than ${staleDays} days is counted as stale rather than current, and a drop in known-indexed pages alongside a drop in coverage is reported as reduced evidence, never as confirmed deindexing.`
              : series.source === 'website-policy'
                ? 'Computed from stored CMS content and route policy only — no crawling and no external requests.'
                : 'Operator-uploaded aggregates, kept in their own lane so they never mix with live provider evidence.'}
          </p>
        </>
      )}
    </div>
  );
};

/** Inline SVG plot. Hollow markers are incomplete observations. */
const Sparkline: React.FC<{ values: number[]; complete: boolean[] }> = ({ values, complete }) => {
  const width = 640;
  const height = 96;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const x = (i: number) => (values.length === 1 ? width / 2 : (i / (values.length - 1)) * (width - 8) + 4);
  const y = (v: number) => height - 8 - ((v - min) / span) * (height - 16);
  const path = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" preserveAspectRatio="none"
      aria-label={`${values.length} observations, from ${values[0]} to ${values[values.length - 1]}, minimum ${min}, maximum ${max}`}
      className="mt-3 h-24 w-full">
      <path d={path} fill="none" stroke="#D4A757" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {values.map((v, i) => (
        <circle key={i} cx={x(i)} cy={y(v)} r="2.5" stroke="#D4A757" strokeWidth="1.5"
          fill={complete[i] ? '#D4A757' : 'transparent'} />
      ))}
    </svg>
  );
};

/* ═══════════════════════════════ alerts ═══════════════════════════════ */

const AlertsSection: React.FC<{ flash: (t: 'ok' | 'bad', m: string) => void }> = ({ flash }) => {
  const router = useRouter();
  const [data, setData] = useState<AlertData | null>(null);
  const [state, setState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [includeResolved, setIncludeResolved] = useState(false);
  const [unacknowledgedOnly, setUnacknowledgedOnly] = useState(false);
  const [severity, setSeverity] = useState('');
  const [pending, startTransition] = useTransition();

  const load = useCallback(() => {
    setState('loading');
    void getMonitoringAlertsAction({ includeResolved, unacknowledgedOnly, severity: severity || undefined }).then((r) => {
      if (r.ok) { setData(r.data); setState('idle'); }
      else { flash('bad', r.error || 'Could not load alerts.'); setState('error'); }
    });
  }, [includeResolved, unacknowledgedOnly, severity, flash]);

  useEffect(() => { load(); }, [load]);

  const ack = (id: string) => startTransition(async () => {
    const r = await acknowledgeAlertAction(id);
    if (!r.ok) { flash('bad', r.error || 'Could not acknowledge that alert.'); return; }
    flash('ok', 'Acknowledged. The underlying condition is unchanged — it stays open until monitoring observes it cleared.');
    load();
    router.refresh();
  });

  const ackAll = () => startTransition(async () => {
    const r = await acknowledgeAllAlertsAction();
    if (!r.ok) { flash('bad', r.error || 'Could not acknowledge alerts.'); return; }
    flash('ok', `${r.count} alert(s) acknowledged. None of them were resolved.`);
    load();
    router.refresh();
  });

  return (
    <div className="space-y-3">
      <div className="rounded-xs border border-line bg-surface-sunken p-3 text-[11px] text-ink-muted">
        Acknowledgement is <strong className="text-content">shared</strong>, not per-person: it records that the team has
        seen an alert, and it never resolves the condition behind it. An alert resolves only when monitoring observes the
        condition cleared, and if the condition returns later it is raised again as a new cycle rather than reviving the
        old record.
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <Select label="Severity" value={severity} onChange={setSeverity}
          options={[['', 'All severities'], ['CRITICAL', 'Critical'], ['HIGH', 'High'], ['WARNING', 'Warning'], ['MEDIUM', 'Medium'], ['LOW', 'Low'], ['NOTICE', 'Notice'], ['INFO', 'Info']]} />
        <label className="flex items-center gap-1.5 text-[11px] text-content">
          <input type="checkbox" checked={unacknowledgedOnly} onChange={(e) => setUnacknowledgedOnly(e.target.checked)} />
          Unacknowledged only
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-content">
          <input type="checkbox" checked={includeResolved} onChange={(e) => setIncludeResolved(e.target.checked)} />
          Include resolved
        </label>
        {data && data.badges.unacknowledged > 0 && (
          <button onClick={ackAll} disabled={pending}
            className="rounded-xs border border-line px-3 py-1.5 text-xs font-semibold text-content disabled:opacity-50">
            Acknowledge all ({data.badges.unacknowledged})
          </button>
        )}
      </div>

      {state === 'loading' && <Loading />}
      {state === 'idle' && data && data.rows.length === 0 && (
        <Empty>
          No alerts match this filter. An empty list here means monitoring has not detected a condition — not that
          monitoring has not looked.
        </Empty>
      )}
      {state === 'idle' && data && data.rows.map((alert) => (
        <article key={alert.id} className={`rounded-xs border border-line bg-surface p-3 ${alert.resolvedAt ? 'opacity-75' : ''}`}
          data-testid={`monitor-alert-${alert.id}`}>
          <header className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill className={SEVERITY_COLOR[alert.severity] ?? ''}>{alert.severity}</Pill>
                {alert.resolvedAt && <Pill className="bg-emerald-50 border-emerald-200 text-emerald-800">Resolved</Pill>}
                {!alert.acknowledgedAt && !alert.resolvedAt && <Pill className="bg-rose-50 border-rose-200 text-rose-800">New</Pill>}
                {alert.cycle > 1 && <Pill className="bg-amber-50 border-amber-200 text-amber-800">Recurrence #{alert.cycle}</Pill>}
              </div>
              <h3 className="mt-1.5 text-xs font-semibold text-content">{alert.title}</h3>
              <p className="mt-1 text-[11px] text-ink-muted">{alert.evidence}</p>
            </div>
            {!alert.acknowledgedAt && !alert.resolvedAt && (
              <button onClick={() => ack(alert.id)} disabled={pending}
                className="shrink-0 rounded-xs border border-line px-3 py-1.5 text-xs font-semibold text-content disabled:opacity-50">
                Acknowledge
              </button>
            )}
          </header>
          <dl className="mt-2 grid gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
            <div><dt className="text-ink-muted">First detected</dt><dd className="text-content">{stamp(alert.detectedAt)}</dd></div>
            <div><dt className="text-ink-muted">Last seen</dt><dd className="text-content">{stamp(alert.lastSeenAt)}</dd></div>
            <div><dt className="text-ink-muted">Sightings</dt><dd className="tabular-nums text-content">{alert.occurrences}</dd></div>
            {alert.affectedUrl && <div className="sm:col-span-2"><dt className="text-ink-muted">Affected URL</dt><dd className="break-all text-content">{alert.affectedUrl}</dd></div>}
            {(alert.providerKey || alert.propertyKey) && (
              <div><dt className="text-ink-muted">Provider</dt><dd className="text-content">{alert.providerKey || '—'}{alert.propertyKey ? ` · ${alert.propertyKey}` : ''}</dd></div>
            )}
            {alert.acknowledgedAt && <div><dt className="text-ink-muted">Acknowledged</dt><dd className="text-content">{stamp(alert.acknowledgedAt)}</dd></div>}
            {alert.resolvedAt && <div><dt className="text-ink-muted">Resolved</dt><dd className="text-content">{stamp(alert.resolvedAt)}{alert.resolutionNote ? ` — ${alert.resolutionNote}` : ''}</dd></div>}
          </dl>
          {alert.contextHref && (
            <a href={alert.contextHref} className="mt-2 inline-block text-[11px] font-semibold text-content underline decoration-dotted">
              Open the relevant workspace
            </a>
          )}
        </article>
      ))}
    </div>
  );
};

/* ═══════════════════════════════ retention ═══════════════════════════════ */

const RetentionSection: React.FC = () => {
  const [data, setData] = useState<Retention | null>(null);
  const [state, setState] = useState<'loading' | 'idle' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void getRetentionReportAction().then((r) => {
      if (!live) return;
      if (r.ok) { setData(r.data); setState('idle'); }
      else { setError(r.error || 'Could not load the retention report.'); setState('error'); }
    });
    return () => { live = false; };
  }, []);

  if (state === 'loading') return <Loading />;
  if (state === 'error' || !data) return <Empty>{error}</Empty>;

  return (
    <div className="space-y-3">
      <div className="rounded-xs border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-900">
        Automatic deletion is <strong>off</strong> and no pruning job exists. This is a report of what a future,
        explicitly enabled prune would cover, so the growth curve is visible before anything is ever removed.
      </div>
      <div className="overflow-x-auto rounded-xs border border-line">
        <table className="w-full min-w-[32rem] text-left text-[11px]">
          <thead className="bg-surface-sunken text-[10px] uppercase tracking-wider text-ink-muted">
            <tr>
              <th className="px-2 py-1.5">Table</th>
              <th className="px-2 py-1.5">Rows</th>
              <th className="px-2 py-1.5">Window</th>
              <th className="px-2 py-1.5">Beyond the window</th>
            </tr>
          </thead>
          <tbody>
            {data.tables.map((t) => (
              <tr key={t.name} className="border-t border-line">
                <td className="px-2 py-1.5 text-content">{t.name}</td>
                <td className="px-2 py-1.5 tabular-nums text-ink-muted">{t.total}</td>
                <td className="px-2 py-1.5 tabular-nums text-ink-muted">{t.windowDays} days</td>
                <td className="px-2 py-1.5 tabular-nums text-ink-muted">{t.beyondWindow}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-ink-muted">{data.note}</p>
    </div>
  );
};

export default SeoMonitoringWorkspace;
