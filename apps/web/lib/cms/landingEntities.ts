import 'server-only';
import type { LandingEntityType } from '@prisma/client';
import { prisma } from '../db';
import { roleHasPermission, type Permission } from '../auth/rbac';
import { Actor } from './guard';
import { ServiceError } from './articleService';
import { PRIMARY_SECTIONS } from '../../config/routes';

/**
 * Shared polymorphic-integrity helpers for Batch 11 EntitySeo / EntityFaq
 * (Safeguard 1). Every mutation is gated by the entity's owning permission AND an
 * existence check against the real table, so there are no orphan/cross-entity/invalid
 * associations. Orphan cleanup is performed by the owning entity's delete path
 * (see deleteEntitySeoForEntity / deleteFaqsForEntity wired into rodeoService +
 * taxonomy delete).
 */
export const LANDING_TYPES: LandingEntityType[] = ['DISCIPLINE', 'SUBCATEGORY', 'INFO_PAGE', 'CATEGORY', 'RODEO_HUB', 'RODEO_EVENT', 'RODEO_EDITION', 'VENUE', 'COMPETITOR', 'SECTION', 'AUTHOR', 'HOMEPAGE', 'COVERAGE_PAGE'];

/**
 * SEO-INT-02 — the homepage's single entity id. The homepage is one page, so it
 * needs no lookup table: this constant IS the identity, and `entityExists`
 * accepts nothing else for the family.
 */
export const HOMEPAGE_ENTITY_ID = 'homepage';

/** SEO-INT-02 — the three coverage sections an edition can publish. */
export const COVERAGE_PAGE_SECTIONS = ['schedule', 'results', 'standings'] as const;
export type CoveragePageSection = (typeof COVERAGE_PAGE_SECTIONS)[number];

/**
 * SEO-INT-02 — a coverage page's composite entity id, `"<editionId>:<section>"`.
 *
 * Coverage lives at three URLs per edition and each is indexed on its own
 * merits (the schedule can be published while the standings are not), so one
 * EntitySeo row per edition would conflate three independent decisions.
 */
export function coveragePageEntityId(editionId: string, section: CoveragePageSection): string {
  return `${editionId}:${section}`;
}

/** Inverse of `coveragePageEntityId`; null for anything malformed. */
export function parseCoveragePageEntityId(id: string): { editionId: string; section: CoveragePageSection } | null {
  const i = id.lastIndexOf(':');
  if (i <= 0) return null;
  const editionId = id.slice(0, i);
  const section = id.slice(i + 1);
  if (!editionId) return null;
  if (!(COVERAGE_PAGE_SECTIONS as readonly string[]).includes(section)) return null;
  return { editionId, section: section as CoveragePageSection };
}

/** Owning permission per landing entity (reuses existing RBAC — no new permissions).
 *  CATEGORY → taxonomy.manage; SECTION → system.config; everything else → rodeo.manage. */
export function permForEntity(t: LandingEntityType): Permission {
  // A subcategory is taxonomy, so it answers to the same permission its CRUD does.
  if (t === 'CATEGORY' || t === 'SUBCATEGORY') return 'taxonomy.manage';
  // Info pages answer to the same permission their own CRUD does.
  if (t === 'INFO_PAGE') return 'system.config';
  /**
   * AUTH-01F — an author's SEO answers to the permission that governs the
   * author, so the person who may edit the byline is the person who may edit
   * its search appearance. Reuses the existing `author.manage`; no new
   * permission is introduced.
   */
  if (t === 'AUTHOR') return 'author.manage';
  if (t === 'SECTION') return 'system.config';
  // SEO-INT-02 — the homepage is site-wide configuration, like a section.
  if (t === 'HOMEPAGE') return 'system.config';
  // SEO-INT-02 — coverage pages are rodeo coverage, like the editions they belong to.
  return 'rodeo.manage';
}

/**
 * SEO-INT-01A (Task C) — the permission that grants SEO EDITING across landing
 * entities, as an alternative to holding each entity's own management right.
 *
 * WHY AN ALTERNATIVE AND NOT A WIDER `permForEntity`. `permForEntity` answers
 * "who OWNS this entity", and that answer is correct: a subcategory is taxonomy
 * and a venue is rodeo coverage. The SEO Manager owns neither. Before this
 * change the role could not edit any landing SEO at all, because the only gate
 * was the owning permission — so an SEO specialist had to be handed
 * `taxonomy.manage` and `rodeo.manage`, which carry full CRUD over categories,
 * subcategories, hubs, events, editions, venues and competitors. That is the
 * privilege escalation owner decision D-06 rejects.
 *
 * WHY `seo.config` AND NOT A NEW PERMISSION. It already means "configure SEO"
 * (`PERMISSION_CATALOGUE`), already gates the SEO Intelligence module's rules
 * and thresholds, and is already held by exactly the two roles that should
 * carry site-wide SEO authority — Super Admin and SEO Manager — plus
 * Administrator. Per-entity search metadata is the same kind of authority over
 * the same subject, so a second permission would split one responsibility in
 * two with no one holding a different set.
 *
 * It is deliberately NOT `seo.audit.view`, which Author and Editor hold: that
 * is the read-only SEO permission, and keying mutation off it would let any
 * author edit every landing page's search metadata.
 *
 * WHAT IT DOES NOT GRANT. Nothing beyond `EntitySeo` and `EntityFaq`.
 * `requireEntityPerm` has exactly three callers — `entitySeoService`,
 * `faqService` and the `canEdit` flag in `landingAdminService` — so widening it
 * reaches SEO rows and FAQ rows and no other table. It confers no taxonomy or
 * rodeo CRUD, no publication approval, no private-content access and no
 * administrative capability; the owning permission is still the only way to
 * create, rename, archive or delete any entity.
 */
export const SEO_ENTITY_EDIT_PERMISSION: Permission = 'seo.config';

/**
 * Entity families whose SEO is NOT reachable through `seo.config`, because the
 * entity has its own authoritative publication workflow that the generic
 * editor must not bypass.
 *
 *   - AUTHOR — edited in the Author workspace beside the identity it describes,
 *     under `author.manage`, so that an author's byline and its search
 *     appearance answer to one permission.
 *
 * It remains editable by its owning permission exactly as before; this set only
 * withholds the SEO-wide shortcut.
 *
 * FINAL-SEO-RELEASE-01 §1 — INFO_PAGE WAS HERE AND NO LONGER IS.
 *
 * It was withheld because an information or policy page publishes its SEO
 * through `publishedSnapshot.seo`, which is what the public page and the
 * sitemap both read — so a write to the live `EntitySeo` row has no effect
 * until the next publish. That is a real property of the workflow, but it is a
 * reason to TELL the operator when the change takes effect, not a reason to
 * withhold the permission: the consequence of withholding it was that nobody
 * below Super Admin could manage the search metadata of About or Editorial
 * Policy at all, because `system.config` is Super-Admin-only.
 *
 * What makes opening it safe is that the SEO row is the ONLY thing `seo.config`
 * reaches. `publishInfoPage` re-reads `EntitySeo` immediately before it
 * snapshots, so an SEO manager's decision is picked up by the next publish
 * rather than lost; and every content and workflow mutation in
 * `infoPageService` — draft, submit, approve, publish, unpublish, archive,
 * revision restore — independently requires `system.config`, so the approval
 * step and the publishing authority are untouched. The Page Manager now shows
 * the pending-publication notice (`policyContext.publicationNote`) so the
 * editor is never told a value is live when it is not, and
 * `applyLiveEntitySeoPolicy` still refuses INFO_PAGE outright, keeping the
 * bulk URL-Inventory path off a page that publishes by snapshot.
 */
export const SEO_EDIT_DELEGATED_TYPES: ReadonlySet<LandingEntityType> = new Set<LandingEntityType>([
  'AUTHOR',
]);

/** Whether this actor may edit the SEO/FAQ rows of this entity family. */
export function canEditEntitySeo(actor: Actor, t: LandingEntityType): boolean {
  if (roleHasPermission(actor.roles, permForEntity(t))) return true;
  if (SEO_EDIT_DELEGATED_TYPES.has(t)) return false;
  return roleHasPermission(actor.roles, SEO_ENTITY_EDIT_PERMISSION);
}

export function requireEntityPerm(actor: Actor, t: LandingEntityType): void {
  if (!canEditEntitySeo(actor, t)) {
    throw new ServiceError('forbidden', `Not permitted to manage ${t} landing content.`);
  }
}

export async function entityExists(t: LandingEntityType, id: string): Promise<boolean> {
  switch (t) {
    case 'DISCIPLINE': return !!(await prisma.discipline.findUnique({ where: { id }, select: { id: true } }));
    case 'CATEGORY': return !!(await prisma.category.findUnique({ where: { id }, select: { id: true } }));
    case 'SUBCATEGORY': return !!(await prisma.subcategory.findUnique({ where: { id }, select: { id: true } }));
    case 'INFO_PAGE': return !!(await prisma.infoPage.findUnique({ where: { id }, select: { id: true } }));
    case 'RODEO_HUB': return !!(await prisma.rodeoHub.findUnique({ where: { id }, select: { id: true } }));
    case 'RODEO_EVENT': return !!(await prisma.rodeoEvent.findUnique({ where: { id }, select: { id: true } }));
    case 'RODEO_EDITION': return !!(await prisma.rodeoEventEdition.findUnique({ where: { id }, select: { id: true } }));
    case 'VENUE': return !!(await prisma.venue.findUnique({ where: { id }, select: { id: true } }));
    case 'COMPETITOR': return !!(await prisma.competitor.findUnique({ where: { id }, select: { id: true } }));
    case 'AUTHOR': return !!(await prisma.author.findUnique({ where: { id }, select: { id: true } }));
    /*
      SEO-INT-01A-FIX — `Object.hasOwn`, NOT `in`.

      `PRIMARY_SECTIONS` is an object literal, so `in` consults the prototype
      chain and answered TRUE for `constructor`, `__proto__`, `toString`,
      `valueOf` and `hasOwnProperty`. Those ids therefore passed this existence
      check, and `getLandingDetail` went on to read a prototype MEMBER as if it
      were a section: `PRIMARY_SECTIONS['constructor']` is the `Object`
      constructor, which is truthy, so the editor was handed a detail with no
      label and no public URL. The admin page returned HTTP 200 rendering
      neither an editor, nor a notice, nor the empty state — the exact
      "a selection always resolves or says why" invariant this module exists to
      hold. A real unknown id (`nope`) was rejected correctly all along; only
      the five inherited keys slipped through.

      It also gated the mutations: `upsertEntitySeo` and `createFaq` both call
      `assertEntityExists`, so an `EntitySeo` or `EntityFaq` row could have been
      written against a section that does not exist — the orphan this file's
      header promises cannot happen.

      `Object.hasOwn` asks the question that was always meant: is this one of
      OUR keys. Every genuine section id is an own property, so no real
      selection changes behaviour.
    */
    case 'SECTION': return Object.hasOwn(PRIMARY_SECTIONS, id);
    /*
      SEO-INT-02 — the homepage is a single page, so exactly one id exists. A
      strict equality check (not a prototype-sensitive lookup — see the note
      above) keeps the same invalid-id protection every other family has.
    */
    case 'HOMEPAGE': return id === HOMEPAGE_ENTITY_ID;
    /*
      SEO-INT-02 — a coverage page exists when BOTH halves of its composite id
      do: the section must be one of the three, and the edition must be a real
      row. A malformed id is rejected before any query runs, so no EntitySeo or
      EntityFaq row can be written against a coverage page that does not exist.
    */
    case 'COVERAGE_PAGE': {
      const parsed = parseCoveragePageEntityId(id);
      if (!parsed) return false;
      return !!(await prisma.rodeoEventEdition.findUnique({ where: { id: parsed.editionId }, select: { id: true } }));
    }
    default: return false;
  }
}

export async function assertEntityExists(t: LandingEntityType, id: string): Promise<void> {
  if (!LANDING_TYPES.includes(t)) throw new ServiceError('validation', 'Unknown landing entity type.');
  if (!(await entityExists(t, id))) throw new ServiceError('not_found', `${t} ${id} not found`);
}
