'use server';

import { requireActor, toActionError, type ActionResult } from '@/lib/cms/guard';
import { prisma } from '@/lib/db';
import { PRIMARY_SECTIONS } from '@/config/routes';
import { TARGET_ENTITY_TYPES, type TargetEntityType } from '@/lib/cms/globalBlockContent';

/**
 * GB-02.06 — the searchable page picker behind "specific pages only".
 *
 * §10 forbids raw database ids as the primary admin interface, and for a good
 * reason this project has already paid for: HOME-01 found a homepage section
 * emptied by a name-keyed lookup after a rename. So the administrator searches
 * by title, sees titles, and what gets STORED is the stable managed id — which
 * is what makes the assignment survive a rename or a slug change.
 *
 * Every branch returns at most 25 rows and selects only an id and a label. No
 * content, no draft bodies, nothing an unauthorised reader could mine.
 */

export interface PlacementTargetOption {
  id: string;
  label: string;
  entityType: TargetEntityType;
}

const TAKE = 25;
const like = (q: string) => ({ contains: q, mode: 'insensitive' as const });

export async function searchPlacementTargetsAction(
  entityType: string,
  q: string,
): Promise<ActionResult<{ items: PlacementTargetOption[] }>> {
  try {
    await requireActor('system.config');
    if (!(TARGET_ENTITY_TYPES as readonly string[]).includes(entityType)) {
      return { ok: false, code: 'validation', error: `Unknown target type "${entityType}".` };
    }
    const t = entityType as TargetEntityType;
    const term = q.trim();
    const items = await searchFor(t, term);
    return { ok: true, items };
  } catch (e) {
    return toActionError(e) as ActionResult<{ items: PlacementTargetOption[] }>;
  }
}

async function searchFor(t: TargetEntityType, term: string): Promise<PlacementTargetOption[]> {
  switch (t) {
    case 'category': {
      const rows = await prisma.category.findMany({
        where: term ? { OR: [{ name: like(term) }, { slug: like(term) }] } : {},
        select: { id: true, name: true },
        orderBy: { sortOrder: 'asc' },
        take: TAKE,
      });
      return rows.map((r) => ({ id: r.id, label: r.name, entityType: t }));
    }
    case 'subcategory': {
      const rows = await prisma.subcategory.findMany({
        where: {
          archivedAt: null,
          ...(term ? { OR: [{ name: like(term) }, { slug: like(term) }] } : {}),
        },
        select: { id: true, name: true, category: { select: { name: true } } },
        orderBy: [{ category: { sortOrder: 'asc' } }, { sortOrder: 'asc' }],
        take: TAKE,
      });
      // The parent is part of the label because subcategory names are not
      // unique across sections — "NFR Events" alone would be ambiguous.
      return rows.map((r) => ({ id: r.id, label: `${r.category.name} → ${r.name}`, entityType: t }));
    }
    case 'discipline': {
      const rows = await prisma.discipline.findMany({
        where: term ? { OR: [{ name: like(term) }, { slug: like(term) }] } : {},
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
        take: TAKE,
      });
      return rows.map((r) => ({ id: r.id, label: r.name, entityType: t }));
    }
    case 'article': {
      const rows = await prisma.article.findMany({
        where: {
          workflowStatus: 'PUBLISHED',
          ...(term ? { title: like(term) } : {}),
        },
        select: { id: true, title: true },
        orderBy: { publishedAt: 'desc' },
        take: TAKE,
      });
      return rows.map((r) => ({ id: r.id, label: r.title, entityType: t }));
    }
    case 'rodeo-hub': {
      const rows = await prisma.rodeoHub.findMany({
        where: term ? { OR: [{ title: like(term) }, { slug: like(term) }] } : {},
        select: { id: true, title: true },
        orderBy: { title: 'asc' },
        take: TAKE,
      });
      return rows.map((r) => ({ id: r.id, label: r.title, entityType: t }));
    }
    case 'rodeo-event': {
      // `RodeoEvent` names its display field `name`, not `title` — unlike
      // `RodeoHub`. Checked against the schema rather than assumed.
      const rows = await prisma.rodeoEvent.findMany({
        where: {
          archivedAt: null,
          ...(term ? { OR: [{ name: like(term) }, { slug: like(term) }] } : {}),
        },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
        take: TAKE,
      });
      return rows.map((r) => ({ id: r.id, label: r.name, entityType: t }));
    }
    case 'rodeo-edition': {
      // The model is `RodeoEventEdition`, keyed by `editionSlug` and labelled
      // by `label`; the parent event supplies the context an editor needs,
      // because "2026" on its own is not a page.
      const rows = await prisma.rodeoEventEdition.findMany({
        where: term ? { OR: [{ label: like(term) }, { editionSlug: like(term) }] } : {},
        select: { id: true, label: true, event: { select: { name: true } } },
        orderBy: [{ year: 'desc' }, { label: 'asc' }],
        take: TAKE,
      });
      return rows.map((r) => ({ id: r.id, label: `${r.event?.name ?? 'Event'} → ${r.label}`, entityType: t }));
    }
    case 'info-page': {
      const rows = await prisma.infoPage.findMany({
        where: term ? { OR: [{ title: like(term) }, { slug: like(term) }] } : {},
        select: { slug: true, title: true },
        orderBy: { title: 'asc' },
        take: TAKE,
      });
      // Info pages are addressed by slug in the application itself, so the slug
      // IS the stable identifier here.
      return rows.map((r) => ({ id: r.slug, label: r.title, entityType: t }));
    }
    case 'section': {
      // Section landings are compiled-in page families, not database rows.
      const all = Object.values(PRIMARY_SECTIONS).map((s) => ({ id: s.id, label: s.name, entityType: t }));
      return term ? all.filter((s) => s.label.toLowerCase().includes(term.toLowerCase())) : all;
    }
    default:
      return [];
  }
}
