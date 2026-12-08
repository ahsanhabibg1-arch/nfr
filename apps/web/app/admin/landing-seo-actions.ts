'use server';

import { revalidatePath } from 'next/cache';
import { revalidateSeoCaches } from '@/lib/cms/seoCache';
import type { LandingEntityType } from '@prisma/client';
import { getActor, AuthzError, toActionError, type ActionResult } from '@/lib/cms/guard';
import * as entitySeo from '@/lib/cms/entitySeoService';
import * as faq from '@/lib/cms/faqService';
import type { EntitySeoInput } from '@/lib/cms/entitySeoService';
import type { FaqInput } from '@/lib/cms/faqService';

async function rev(entityType?: LandingEntityType) {
  revalidatePath('/admin/landing-seo/');
  if (entityType === 'INFO_PAGE') {
    revalidatePath('/admin/info-pages/');
    return; // Public metadata reads the published snapshot.
  }
  await revalidateSeoCaches();
}
async function actor() {
  const a = await getActor();
  if (!a) throw new AuthzError('unauthenticated');
  return a;
}

export async function upsertEntitySeoAction(entityType: LandingEntityType, entityId: string, input: EntitySeoInput): Promise<ActionResult<{ id: string }>> {
  try {
    const r = await entitySeo.upsertEntitySeo(await actor(), entityType, entityId, input);
    await rev(entityType);
    return { ok: true, id: r.id };
  } catch (e) {
    return toActionError(e) as ActionResult<{ id: string }>;
  }
}

export async function createFaqAction(entityType: LandingEntityType, entityId: string, input: FaqInput): Promise<ActionResult<{ id: string }>> {
  try {
    const r = await faq.createFaq(await actor(), entityType, entityId, input);
    await rev(entityType);
    return { ok: true, id: r.id };
  } catch (e) {
    return toActionError(e) as ActionResult<{ id: string }>;
  }
}

export async function updateFaqAction(id: string, input: FaqInput): Promise<ActionResult> {
  try {
    await faq.updateFaq(await actor(), id, input);
    await rev();
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function deleteFaqAction(id: string): Promise<ActionResult> {
  try {
    await faq.deleteFaq(await actor(), id);
    await rev();
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function setFaqEnabledAction(id: string, enabled: boolean): Promise<ActionResult> {
  try {
    await faq.setFaqEnabled(await actor(), id, enabled);
    await rev();
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function reorderFaqsAction(entityType: LandingEntityType, entityId: string, orderedIds: string[]): Promise<ActionResult> {
  try {
    await faq.reorderFaqs(await actor(), entityType, entityId, orderedIds);
    await rev(entityType);
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}
