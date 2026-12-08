import { redirect } from 'next/navigation';
import type { LandingEntityType } from '@prisma/client';
import { requireUser } from '@/lib/auth/currentUser';
import {
  listLandingEntities,
  getLandingDetail,
  canUseLandingManager,
  LANDING_MANAGER_TYPES,
  DELEGATED_SEO_EDITORS,
  type LandingSelectionNotice,
} from '@/lib/cms/landingAdminService';
import { LANDING_TYPES } from '@/lib/cms/landingEntities';
import { AdminLandingSeoPage } from '@/views/admin/AdminLandingSeoPage';

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

/**
 * SEO-INT-01A (Task A) — THE WHITELIST IS GONE.
 *
 * This file used to carry its own literal list of seven entity types. Every
 * layer beneath it — the Prisma enum, `LANDING_TYPES`, `permForEntity`,
 * `entityExists`, `getLandingDetail` and `upsertEntitySeoAction` — supported
 * eleven, and `listLandingEntities` emitted ten groups in the picker. The three
 * that the literal omitted (SUBCATEGORY, SECTION, INFO_PAGE) were therefore
 * listed, clickable, fully supported, and silently discarded here: the guard
 * read `TYPES.includes(type)`, so a valid selection resolved to `null` and the
 * operator was shown "Select an entity on the left" as though nothing had been
 * clicked. That is why no subcategory in production has an `EntitySeo` row, and
 * why the owner could not find the indexing control for a landing page.
 *
 * The supported set is now derived in the service from `LANDING_TYPES`, so this
 * page states no list of its own and cannot fall behind one again.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const actor = { id: user.id, roles: user.roles };
  // The module guard mirrors the service's own, so a denied user is redirected
  // rather than shown a page whose every query would throw `forbidden`.
  if (!canUseLandingManager(actor)) {
    redirect('/admin/?denied=1');
  }
  const sp = await searchParams;
  const rawType = str(sp.type);
  const id = str(sp.id);

  const groups = await listLandingEntities(actor);

  /*
    A-7 and A-8 — a selection either opens an editor or SAYS WHY IT DID NOT.
    Silently falling back to the empty state is the defect this mission fixes,
    so every branch below produces a detail or a notice, never neither.
  */
  let selected = null;
  let notice: LandingSelectionNotice | null = null;

  if (rawType || id) {
    const known = (LANDING_TYPES as readonly string[]).includes(rawType ?? '');
    const type = known ? (rawType as LandingEntityType) : undefined;
    const delegated = type ? DELEGATED_SEO_EDITORS[type] : undefined;

    if (!type) {
      notice = {
        kind: 'unsupported-type',
        title: 'Unknown entity type',
        body: `"${rawType ?? ''}" is not a landing entity type. Choose an entity from the list.`,
      };
    } else if (!id) {
      notice = {
        kind: 'missing-id',
        title: 'No entity selected',
        body: `A ${type} was requested without an id. Choose one from the list.`,
      };
    } else if (delegated) {
      // Listed here, edited there. The row stays in the picker because its SEO
      // settings are real and in force; the destination is its own editor.
      notice = {
        kind: 'delegated',
        title: `Edited in ${delegated.module}`,
        body: delegated.reason,
        linkLabel: `Open ${delegated.module}`,
        linkPath: delegated.path,
      };
    } else if (!LANDING_MANAGER_TYPES.includes(type)) {
      notice = {
        kind: 'unsupported-type',
        title: 'Not editable here',
        body: `${type} entities are not edited in this manager.`,
      };
    } else {
      selected = await getLandingDetail(actor, type, id).catch((e: unknown) => {
        const code = (e as { code?: string } | null)?.code;
        notice = code === 'forbidden'
          ? {
            kind: 'forbidden',
            title: 'Not permitted',
            body: `Your role cannot edit ${type} landing content.`,
          }
          : {
            kind: 'not-found',
            title: 'Entity not found',
            body: `No ${type} exists with id "${id}". It may have been deleted.`,
          };
        return null;
      });
    }
  }

  return <AdminLandingSeoPage groups={groups} selected={selected} notice={notice} />;
}
