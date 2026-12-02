'use server';

import { revalidatePath } from 'next/cache';
import { requireActor, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as svc from '@/lib/cms/globalBlockService';

/**
 * GB-02 — server actions for the Global Blocks module.
 *
 * EVERY action calls `requireActor('system.config')`, and the service calls
 * `need(actor)` again behind it. The duplication is deliberate: the action is
 * the HTTP boundary and the service is the domain boundary, and a future caller
 * that reaches the service another way must not acquire write access by
 * bypassing this file.
 */

/**
 * CACHE INVALIDATION — deliberately BROAD, and the reasoning is written down
 * rather than left to be rediscovered.
 *
 * A published Global Block can appear on the homepage, in the footer of every
 * page, on any category, subcategory, discipline, hub, edition or info page it
 * targets, and inside the body of any article that references it. There is no
 * cheap, reliable way to enumerate that set: the article references live in a
 * JSON column, and a placement in `all` mode genuinely does mean every page of
 * a family.
 *
 * §15 is explicit that a correct broad invalidation must not be traded for an
 * incomplete scoped one that leaves stale promotional content on assigned
 * pages. So publication keeps the layout-wide invalidation that was already
 * here and already correct.
 *
 * What IS scoped is the DRAFT path: saving a draft changes nothing public, so
 * it invalidates only the admin route. That is the half of §15's requirement
 * that could be satisfied without risking staleness, and it is the half that
 * runs most often — an editor saves a draft many times and publishes once.
 *
 * HOME-03.01 made that claim literally true. Until then a draft save DID alter
 * public output (scheduling and priority went live immediately), so the draft
 * path had to flush the public layout as well; with those isolated, it no
 * longer does.
 */
const revAdmin = () => { revalidatePath('/admin/website/'); };
const revPublic = () => { revalidatePath('/admin/website/'); revalidatePath('/', 'layout'); };

export async function createGlobalBlockAction(
  input: svc.GlobalBlockDraftInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const a = await requireActor('system.config');
    const r = await svc.createGlobalBlock(a, input);
    // A new block is an unpublished draft, so nothing public changed.
    revAdmin();
    return { ok: true, ...r };
  } catch (e) { return toActionError(e) as ActionResult<{ id: string }>; }
}

export async function saveGlobalBlockDraftAction(
  id: string,
  input: svc.GlobalBlockDraftInput,
): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    await svc.saveGlobalBlockDraft(a, id, input);
    /**
     * HOME-03.01 — a draft save now changes NOTHING public, so it invalidates
     * only the admin route.
     *
     * It used to flush the whole public layout, because scheduling and priority
     * reached the live block on save. Those are isolated now, which removes the
     * last way a draft save could alter public output — and makes the frequent
     * operation (an editor saves many times, publishes once) cost nothing.
     */
    revAdmin();
    return { ok: true };
  } catch (e) { return toActionError(e); }
}

export async function publishGlobalBlockAction(id: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    await svc.publishGlobalBlock(a, id);
    revPublic();
    return { ok: true };
  } catch (e) { return toActionError(e); }
}

export async function duplicateGlobalBlockAction(id: string): Promise<ActionResult<{ id: string }>> {
  try {
    const a = await requireActor('system.config');
    const r = await svc.duplicateGlobalBlock(a, id);
    // The duplicate is an unpublished, disabled draft: nothing public changed.
    revAdmin();
    return { ok: true, ...r };
  } catch (e) { return toActionError(e) as ActionResult<{ id: string }>; }
}

export async function deleteGlobalBlockAction(id: string): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    await svc.deleteGlobalBlock(a, id);
    revPublic();
    return { ok: true };
  } catch (e) { return toActionError(e); }
}

export async function toggleGlobalBlockAction(id: string, enabled: boolean): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    await svc.toggleGlobalBlockEnabled(a, id, enabled);
    revPublic();
    return { ok: true };
  } catch (e) { return toActionError(e); }
}

export async function archiveGlobalBlockAction(id: string, archived: boolean): Promise<ActionResult> {
  try {
    const a = await requireActor('system.config');
    await svc.setGlobalBlockArchived(a, id, archived);
    revPublic();
    return { ok: true };
  } catch (e) { return toActionError(e); }
}

export async function globalBlockUsageAction(
  id: string,
): Promise<ActionResult<{ usage: svc.GlobalBlockUsage }>> {
  try {
    /**
     * Usage reveals article titles and workflow states, including unpublished
     * ones, so it is gated like a mutation rather than offered as a public
     * read.
     */
    await requireActor('system.config');
    const usage = await svc.getGlobalBlockUsage(id);
    return { ok: true, usage };
  } catch (e) { return toActionError(e) as ActionResult<{ usage: svc.GlobalBlockUsage }>; }
}

/**
 * The Article Editor's Global Block picker.
 *
 * Gated on `article.create` rather than `system.config`: inserting a reference
 * to an already-published block is an ARTICLE edit, and requiring Global Block
 * management rights to do it would mean every writer needed site-configuration
 * access. It returns names and publication status only — never block content —
 * so it cannot be used to read an unpublished draft.
 */
export async function listGlobalBlocksForPickerAction(
  q: string,
): Promise<ActionResult<{ items: { id: string; internalName: string; status: string; enabled: boolean }[] }>> {
  try {
    await requireActor('article.create');
    const items = await svc.listPublishableBlocksForPicker(q);
    return { ok: true, items };
  } catch (e) {
    return toActionError(e) as ActionResult<{ items: { id: string; internalName: string; status: string; enabled: boolean }[] }>;
  }
}
