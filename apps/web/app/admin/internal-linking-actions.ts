'use server';

import { revalidatePath } from 'next/cache';
import { getActor, AuthzError, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as linking from '@/lib/cms/internalLinkingService';

/**
 * SEO-INT-08 — server actions for the Internal Linking workspace.
 *
 * Every action re-derives the actor server-side and the SERVICE enforces the
 * permission (`seo.audit.view` to read, `seo.audit.run` to analyze or verify,
 * `seo.finding.manage` to decide). Nothing here trusts a client-sent actor,
 * and no action accepts a database handle from the browser.
 */

const rev = () => revalidatePath('/admin/seo/');
async function actor() { const a = await getActor(); if (!a) throw new AuthzError('unauthenticated'); return a; }

type Inventory = Awaited<ReturnType<typeof linking.getLinkInventory>>;
type Recommendations = Awaited<ReturnType<typeof linking.listLinkRecommendations>>;
type Inspection = Awaited<ReturnType<typeof linking.inspectUrlLinks>>;
type Intelligence = Awaited<ReturnType<typeof linking.getContentIntelligence>>;
type Diagnostics = Awaited<ReturnType<typeof linking.getLinkDiagnostics>>;

/** Runs the discovery engine. Long-running and lock-coordinated; see the service. */
export async function runLinkAnalysisAction(
  scope: linking.LinkAnalysisScope = { kind: 'full' },
): Promise<ActionResult<{ result: linking.LinkAnalysisResult }>> {
  try {
    const result = await linking.runLinkAnalysis(await actor(), scope);
    rev();
    return { ok: true, result };
  } catch (e) { return toActionError(e) as ActionResult<{ result: linking.LinkAnalysisResult }>; }
}

export async function getLinkInventoryAction(
  filters: linking.LinkInventoryFilters,
): Promise<ActionResult<{ data: Inventory }>> {
  try { return { ok: true, data: await linking.getLinkInventory(await actor(), filters) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Inventory }>; }
}

export async function listLinkRecommendationsAction(
  filters: linking.RecommendationFilters,
): Promise<ActionResult<{ data: Recommendations }>> {
  try { return { ok: true, data: await linking.listLinkRecommendations(await actor(), filters) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Recommendations }>; }
}

export async function inspectUrlLinksAction(path: string): Promise<ActionResult<{ data: Inspection }>> {
  try { return { ok: true, data: await linking.inspectUrlLinks(await actor(), path) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Inspection }>; }
}

/**
 * Records a decision. ACCEPTED never means "inserted": the editor edits the
 * article, saves it, and then `verifyRecommendationLinkAction` confirms.
 */
export async function decideRecommendationAction(
  id: string,
  decision: linking.RecommendationDecision,
  note?: string,
): Promise<ActionResult<{ status: string }>> {
  try {
    const r = await linking.decideRecommendation(await actor(), id, decision, note);
    rev();
    return { ok: true, ...r };
  } catch (e) { return toActionError(e) as ActionResult<{ status: string }>; }
}

export async function verifyRecommendationLinkAction(
  id: string,
): Promise<ActionResult<{ inserted: boolean; message: string }>> {
  try {
    const r = await linking.verifyRecommendationLink(await actor(), id);
    rev();
    return { ok: true, ...r };
  } catch (e) { return toActionError(e) as ActionResult<{ inserted: boolean; message: string }>; }
}

export async function getContentIntelligenceAction(): Promise<ActionResult<{ data: Intelligence }>> {
  try { return { ok: true, data: await linking.getContentIntelligence(await actor()) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Intelligence }>; }
}

export async function getLinkDiagnosticsAction(): Promise<ActionResult<{ data: Diagnostics }>> {
  try { return { ok: true, data: await linking.getLinkDiagnostics(await actor()) }; }
  catch (e) { return toActionError(e) as ActionResult<{ data: Diagnostics }>; }
}
