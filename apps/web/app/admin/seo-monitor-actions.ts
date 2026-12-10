'use server';

import { revalidatePath } from 'next/cache';
import { getActor, AuthzError, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as monitor from '@/lib/cms/seoMonitorService';

/**
 * SEO-INT-09 — server actions for the Monitoring & Automation workspace.
 *
 * Every action re-derives the actor server-side and the SERVICE enforces the
 * permission. No action accepts a database handle, a worker identity or a
 * configuration blob that bypasses `normalizeConfig`.
 */

const rev = () => revalidatePath('/admin/seo/');
async function actor() { const a = await getActor(); if (!a) throw new AuthzError('unauthenticated'); return a; }

type Overview = Awaited<ReturnType<typeof monitor.getMonitoringOverview>>;
type History = Awaited<ReturnType<typeof monitor.getExecutionHistory>>;
type Historical = Awaited<ReturnType<typeof monitor.getHistory>>;
type Alerts = Awaited<ReturnType<typeof monitor.getAlerts>>;
type Retention = Awaited<ReturnType<typeof monitor.getRetentionReport>>;
type RunOutcome = Awaited<ReturnType<typeof monitor.runJobNow>>;

export async function getMonitoringOverviewAction(): Promise<ActionResult<{ data: Overview }>> {
  try { return { ok: true, data: await monitor.getMonitoringOverview(await actor()) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Overview }>; }
}

export async function getExecutionHistoryAction(
  filters: { jobKey?: string; status?: string; page?: number; size?: number },
): Promise<ActionResult<{ data: History }>> {
  try { return { ok: true, data: await monitor.getExecutionHistory(await actor(), filters) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: History }>; }
}

export async function getMonitoringHistoryAction(days?: number): Promise<ActionResult<{ data: Historical }>> {
  try { return { ok: true, data: await monitor.getHistory(await actor(), { days }) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Historical }>; }
}

export async function getMonitoringAlertsAction(
  query: { includeResolved?: boolean; unacknowledgedOnly?: boolean; severity?: string; kind?: string } = {},
): Promise<ActionResult<{ data: Alerts }>> {
  try { return { ok: true, data: await monitor.getAlerts(await actor(), query) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Alerts }>; }
}

export async function acknowledgeAlertAction(id: string): Promise<ActionResult<{ acknowledged: boolean }>> {
  try { const r = await monitor.acknowledge(await actor(), id); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ acknowledged: boolean }>; }
}

export async function acknowledgeAllAlertsAction(): Promise<ActionResult<{ count: number }>> {
  try { const r = await monitor.acknowledgeAll(await actor()); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ count: number }>; }
}

export async function setAutomationEnabledAction(enabled: boolean): Promise<ActionResult> {
  try { await monitor.setAutomationEnabled(await actor(), enabled); rev(); return { ok: true }; }
  catch (e) { return toActionError(e); }
}

export async function updateJobScheduleAction(input: monitor.JobScheduleInput): Promise<ActionResult> {
  try { await monitor.updateJobSchedule(await actor(), input); rev(); return { ok: true }; }
  catch (e) { return toActionError(e); }
}

export async function updateMonitorSettingsAction(
  input: { timezone?: string; leaseMinutes?: number; retention?: { occurrenceDays?: number; snapshotDays?: number; alertDays?: number } },
): Promise<ActionResult> {
  try { await monitor.updateMonitorSettings(await actor(), input); rev(); return { ok: true }; }
  catch (e) { return toActionError(e); }
}

/** Manual execution. The service applies every check a scheduled run applies. */
export async function runMonitorJobNowAction(jobKey: string): Promise<ActionResult<{ outcome: RunOutcome }>> {
  try { const outcome = await monitor.runJobNow(await actor(), jobKey); rev(); return { ok: true, outcome }; }
  catch (e) { return toActionError(e) as ActionResult<{ outcome: RunOutcome }>; }
}

export async function requestCancellationAction(occurrenceId: string): Promise<ActionResult<{ requested: boolean }>> {
  try { const r = await monitor.requestCancellation(await actor(), occurrenceId); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ requested: boolean }>; }
}

export async function recoverInterruptedAction(): Promise<ActionResult<{ recovered: number }>> {
  try { const r = await monitor.recoverInterrupted(await actor()); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ recovered: number }>; }
}

export async function getRetentionReportAction(): Promise<ActionResult<{ data: Retention }>> {
  try { return { ok: true, data: await monitor.getRetentionReport(await actor()) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Retention }>; }
}
