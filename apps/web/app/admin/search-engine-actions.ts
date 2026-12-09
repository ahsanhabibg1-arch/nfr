'use server';

import { revalidatePath, updateTag } from 'next/cache';
import { cookies } from 'next/headers';
import { getActor, AuthzError, requireActor, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as search from '@/lib/cms/searchEngineIntelligenceService';
import type { SearchProvider } from '@/lib/search-engines/capabilities';
import type { SubmissionProvider } from '@/lib/search-engines/submission';
import * as svc from '@/lib/cms/searchEngineService';
import { SEARCH_META_TAG } from '@/lib/cms/searchEngineService';
import { oauthStateCookieName, oauthStateDigest } from '@/lib/search-engines/oauthState';

async function actor() { const value = await getActor(); if (!value) throw new AuthzError('unauthenticated'); return value; }
const refresh = () => revalidatePath('/admin/seo/');

export async function startSearchOAuthAction(provider: SearchProvider): Promise<ActionResult<{ authorizationUrl: string }>> {
  try { const result = await search.startSearchProviderOAuth(await actor(), provider); const state = new URL(result.authorizationUrl).searchParams.get('state'); if (!state) throw new Error('OAuth state was not generated.'); const jar = await cookies(); jar.set(oauthStateCookieName(provider), oauthStateDigest(state), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 600, path: '/api/admin/search-engines/oauth/' }); return { ok: true, ...result }; } catch (error) { return toActionError(error) as ActionResult<{ authorizationUrl: string }>; }
}
export async function disconnectSearchProviderAction(provider: SearchProvider): Promise<ActionResult> {
  try { await search.disconnectSearchProvider(await actor(), provider); refresh(); return { ok: true }; } catch (error) { return toActionError(error); }
}
export async function discoverSearchPropertiesAction(provider: SearchProvider) {
  try { return { ok: true as const, rows: await search.discoverSearchProperties(await actor(), provider) }; } catch (error) { return toActionError(error) as { ok: false; error: string }; }
}
export async function selectSearchPropertyAction(provider: SearchProvider, propertyRef: string): Promise<ActionResult> {
  try { await search.selectSearchProperty(await actor(), provider, propertyRef); refresh(); return { ok: true }; } catch (error) { return toActionError(error); }
}
export async function inspectSearchUrlsAction(provider: SearchProvider, urls: string[]) {
  try { const rows = await search.inspectSearchUrls(await actor(), provider, urls); refresh(); return { ok: true as const, rows }; } catch (error) { return toActionError(error) as { ok: false; error: string }; }
}
export async function syncSearchEvidenceAction(provider: SearchProvider, input: { from: string; to: string; grains: string[] }) {
  try { const result = await search.syncSearchEvidence(await actor(), provider, input); refresh(); return { ok: true as const, ...result }; } catch (error) { return toActionError(error) as { ok: false; error: string }; }
}
export async function importSearchReportAction(input: { provider: SearchProvider; reportDate: string; originalName: string; csv: string }) {
  try { const result = await search.importOfficialSearchReport(await actor(), input); refresh(); return { ok: true as const, ...result }; } catch (error) { return toActionError(error) as { ok: false; error: string }; }
}
export async function previewSearchSubmissionAction(provider: SubmissionProvider, urls: string[]) {
  try { return { ok: true as const, ...(await search.previewSearchSubmission(await actor(), provider, urls)) }; }
  catch (error) { return toActionError(error) as { ok: false; error: string }; }
}
export async function applySearchSubmissionAction(provider: SubmissionProvider, urls: string[], confirmationToken: string) {
  try { const result = await search.applySearchSubmission(await actor(), provider, urls, confirmationToken); refresh(); return { ok: true as const, ...result }; }
  catch (error) { return toActionError(error) as { ok: false; error: string }; }
}
export async function acknowledgeUncertainSubmissionAction(id: string, note: string): Promise<ActionResult> {
  try { await search.acknowledgeUncertainSubmission(await actor(), id, note); refresh(); return { ok: true }; }
  catch (error) { return toActionError(error); }
}

// Existing Settings -> Search Engines actions. These share the module with the
// intelligence actions so the established client imports remain stable.
function revalidatePublicHead(): void {
  updateTag(SEARCH_META_TAG);
  revalidatePath('/', 'layout');
}

export async function getSearchEngineConfigAction(): Promise<ActionResult<{ config: svc.SearchEngineConfig }>> {
  try { const current = await requireActor('system.config'); return { ok: true, config: await svc.getSearchEngineConfig(current) }; }
  catch (error) { return toActionError(error) as ActionResult<{ config: svc.SearchEngineConfig }>; }
}

export async function saveVerificationRecordAction(input: svc.SaveVerificationInput): Promise<ActionResult<{ record: svc.VerificationRecord }>> {
  try { const current = await requireActor('system.config'); const record = await svc.saveVerificationRecord(current, input); revalidatePublicHead(); return { ok: true, record }; }
  catch (error) { return toActionError(error) as ActionResult<{ record: svc.VerificationRecord }>; }
}

export async function deleteVerificationRecordAction(id: string): Promise<ActionResult> {
  try { const current = await requireActor('system.config'); await svc.deleteVerificationRecord(current, id); revalidatePublicHead(); return { ok: true }; }
  catch (error) { return toActionError(error); }
}

export async function checkVerificationRecordAction(id: string): Promise<ActionResult<{ record: svc.VerificationRecord }>> {
  try { const current = await requireActor('system.config'); revalidatePublicHead(); return { ok: true, record: await svc.checkVerificationRecord(current, id) }; }
  catch (error) { return toActionError(error) as ActionResult<{ record: svc.VerificationRecord }>; }
}

export async function saveDnsRecordAction(input: svc.SaveDnsInput): Promise<ActionResult<{ record: svc.DnsRecord }>> {
  try { const current = await requireActor('system.config'); return { ok: true, record: await svc.saveDnsRecord(current, input) }; }
  catch (error) { return toActionError(error) as ActionResult<{ record: svc.DnsRecord }>; }
}

export async function deleteDnsRecordAction(id: string): Promise<ActionResult> {
  try { const current = await requireActor('system.config'); await svc.deleteDnsRecord(current, id); return { ok: true }; }
  catch (error) { return toActionError(error); }
}

export async function checkDnsRecordAction(id: string): Promise<ActionResult<{ record: svc.DnsRecord }>> {
  try { const current = await requireActor('system.config'); return { ok: true, record: await svc.checkDnsRecord(current, id) }; }
  catch (error) { return toActionError(error) as ActionResult<{ record: svc.DnsRecord }>; }
}

export async function updateTrackingAction(raw: unknown): Promise<ActionResult<{ tracking: svc.TrackingSettings }>> {
  try { const current = await requireActor('system.config'); const tracking = await svc.updateTracking(current, raw); revalidatePublicHead(); return { ok: true, tracking }; }
  catch (error) { return toActionError(error) as ActionResult<{ tracking: svc.TrackingSettings }>; }
}

export async function getIndexingHealthAction(): Promise<ActionResult<{ health: svc.IndexingHealth }>> {
  try { const current = await requireActor('system.config'); return { ok: true, health: await svc.getIndexingHealth(current) }; }
  catch (error) { return toActionError(error) as ActionResult<{ health: svc.IndexingHealth }>; }
}

export async function listVerificationAuditAction(): Promise<ActionResult<{ rows: Awaited<ReturnType<typeof svc.listVerificationAudit>> }>> {
  try { const current = await requireActor('system.config'); return { ok: true, rows: await svc.listVerificationAudit(current) }; }
  catch (error) { return toActionError(error) as ActionResult<{ rows: Awaited<ReturnType<typeof svc.listVerificationAudit>> }>; }
}
