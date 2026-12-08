'use server';

import { revalidatePath } from 'next/cache';
import { revalidateSeoCaches } from '@/lib/cms/seoCache';
import { getActor, AuthzError, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as seo from '@/lib/cms/seoService';
import type { FindingPatchInput, ThresholdsInput, IndexingPolicyInput } from '@/lib/cms/seoService';
import type { SeoPolicySelection, SeoPolicyPreview, SeoPolicyResult } from '@/lib/cms/seoService';
import type { AuditScope } from '@/lib/seo-intel/types';

const rev = () => revalidatePath('/admin/seo/');
async function actor() { const a = await getActor(); if (!a) throw new AuthzError('unauthenticated'); return a; }

export async function getRelatedSeoFindingsAction(path: string) {
  try {
    return { ok: true as const, rows: await seo.getRelatedSeoFindings(await actor(), path) };
  } catch {
    return { ok: false as const };
  }
}

export async function previewSeoPolicyAction(input: SeoPolicySelection): Promise<ActionResult<{ rows: SeoPolicyPreview[] }>> {
  try { return { ok: true, rows: await seo.previewSeoPolicy(await actor(), input) }; }
  catch (e) { return toActionError(e) as ActionResult<{ rows: SeoPolicyPreview[] }>; }
}

export async function applySeoPolicyAction(input: SeoPolicySelection, confirmations: [string, string][]): Promise<ActionResult<{ rows: SeoPolicyResult[] }>> {
  try {
    const rows = await seo.applySeoPolicy(await actor(), input, confirmations);
    if (rows.some((row) => row.status === 'updated')) {
      rev();
      await revalidateSeoCaches();
    }
    return { ok: true, rows };
  } catch (e) { return toActionError(e) as ActionResult<{ rows: SeoPolicyResult[] }>; }
}

export async function runSeoAuditAction(scope: AuditScope): Promise<ActionResult<{ auditRunId: string; total: number; created: number; reopened: number; resolved: number }>> {
  try { const r = await seo.runSeoAudit(await actor(), scope); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ auditRunId: string; total: number; created: number; reopened: number; resolved: number }>; }
}
export async function updateFindingAction(id: string, patch: FindingPatchInput): Promise<ActionResult> {
  try { await seo.updateFinding(await actor(), id, patch); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
export async function recheckFindingAction(id: string): Promise<ActionResult<{ status: string }>> {
  try { const r = await seo.recheckFinding(await actor(), id); rev(); return { ok: true, ...r }; }
  catch (e) { return toActionError(e) as ActionResult<{ status: string }>; }
}
export async function setRuleEnabledAction(code: string, enabled: boolean): Promise<ActionResult> {
  try { await seo.setRuleEnabled(await actor(), code, enabled); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}
export async function updateSeoThresholdsAction(input: ThresholdsInput): Promise<ActionResult> {
  try { await seo.updateSeoThresholds(await actor(), input); rev(); return { ok: true }; } catch (e) { return toActionError(e); }
}

/**
 * SEO-INT-02 §3 — save the automatic-eligibility minimum.
 *
 * `seo.config` is enforced in the service, as every other configuration write
 * here is. The sitemap is revalidated as well as this screen, because the
 * threshold decides which archives it lists.
 */
export async function updateIndexingPolicyConfigAction(input: IndexingPolicyInput): Promise<ActionResult> {
  try {
    await seo.updateIndexingPolicyConfig(await actor(), input);
    rev();
    await revalidateSeoCaches();
    return { ok: true };
  } catch (e) { return toActionError(e); }
}
