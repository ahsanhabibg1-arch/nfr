import 'server-only';
import type { PrismaClient, Prisma, SeoSeverity } from '@prisma/client';
import type { AlertCandidate } from './detection';

/**
 * SEO-INT-09 §11 — alert persistence: deduplication, recurrence and resolution.
 *
 * THE LIFECYCLE, AND WHY IT IS SHAPED THIS WAY:
 *
 *   first sighting      → a row at cycle 1, occurrences = 1
 *   still true          → the SAME row: lastSeenAt and occurrences move, the
 *                         evidence text is refreshed. No second alert.
 *   condition clears    → resolvedAt set BY DETECTION, with a note saying the
 *                         condition was no longer observed.
 *   it comes back       → a NEW row at cycle 2. Two episodes in the history,
 *                         rather than one alert that appears to have never
 *                         ended. `@@unique([dedupeKey, cycle])` is what makes
 *                         this safe under two workers.
 *
 * ACKNOWLEDGEMENT IS NOT RESOLUTION. `acknowledge` writes `acknowledgedAt` and
 * never touches `resolvedAt`: an administrator reading an alert has not fixed
 * the broken links it is about. Acknowledgement is also SHARED, recorded once
 * for the whole CMS, so nothing in the UI may present it as a personal unread
 * count (see the schema comment).
 */

export interface AlertSyncResult {
  opened: number;
  refreshed: number;
  recurred: number;
  resolved: number;
}

const P2002 = (error: unknown) => (error as { code?: string } | null)?.code === 'P2002';

/**
 * Persist this detection pass.
 *
 * `scopeKinds` says which detector kinds were actually EVALUATED. Only open
 * alerts of those kinds may be auto-resolved — so a pass that could not check
 * Bing never resolves a Bing alert by omission, which would read as "fixed"
 * when the truth is "not looked at".
 */
export async function syncAlerts(
  db: PrismaClient,
  candidates: readonly AlertCandidate[],
  scopeKinds: readonly string[],
  context: { occurrenceId?: string | null; jobKey?: string | null; now?: Date } = {},
): Promise<AlertSyncResult> {
  const now = context.now ?? new Date();
  const result: AlertSyncResult = { opened: 0, refreshed: 0, recurred: 0, resolved: 0 };
  const raisedKeys = new Set(candidates.map((candidate) => candidate.dedupeKey));

  for (const candidate of candidates) {
    // The newest row for this condition decides whether we are continuing an
    // episode or starting a new one.
    const latest = await db.seoMonitorAlert.findFirst({
      where: { dedupeKey: candidate.dedupeKey },
      orderBy: { cycle: 'desc' },
      select: { id: true, cycle: true, resolvedAt: true, occurrences: true },
    });

    const data = {
      kind: candidate.kind,
      severity: candidate.severity as SeoSeverity,
      title: candidate.title,
      evidence: candidate.evidence,
      detail: (candidate.detail ?? undefined) as Prisma.InputJsonValue | undefined,
      resourceType: candidate.resourceType ?? null,
      resourceId: candidate.resourceId ?? null,
      affectedUrl: candidate.affectedUrl ?? null,
      providerKey: candidate.providerKey ?? '',
      propertyKey: candidate.propertyKey ?? '',
      jobKey: context.jobKey ?? null,
      occurrenceId: context.occurrenceId ?? null,
      contextHref: candidate.contextHref ?? null,
    };

    if (latest && !latest.resolvedAt) {
      // Open episode: refresh the evidence, count the sighting, DO NOT re-alert.
      await db.seoMonitorAlert.update({
        where: { id: latest.id },
        data: { ...data, lastSeenAt: now, occurrences: { increment: 1 } },
      });
      result.refreshed += 1;
      continue;
    }

    const cycle = latest ? latest.cycle + 1 : 1;
    try {
      await db.seoMonitorAlert.create({
        data: { ...data, dedupeKey: candidate.dedupeKey, cycle, detectedAt: now, lastSeenAt: now, occurrences: 1 },
      });
      if (latest) result.recurred += 1; else result.opened += 1;
    } catch (error) {
      // Another worker opened the same cycle first. Treat it as a sighting of
      // that row rather than failing the whole detection pass.
      if (!P2002(error)) throw error;
      await db.seoMonitorAlert.updateMany({
        where: { dedupeKey: candidate.dedupeKey, cycle },
        data: { lastSeenAt: now, occurrences: { increment: 1 } },
      });
      result.refreshed += 1;
    }
  }

  // Auto-resolve: open alerts whose kind WAS evaluated and whose condition was
  // not raised this pass. Acknowledgement state is left alone — a resolved
  // alert that nobody read is still unread.
  if (scopeKinds.length > 0) {
    const stillOpen = await db.seoMonitorAlert.findMany({
      where: { resolvedAt: null, kind: { in: [...scopeKinds] } },
      select: { id: true, dedupeKey: true },
    });
    const gone = stillOpen.filter((row) => !raisedKeys.has(row.dedupeKey)).map((row) => row.id);
    if (gone.length > 0) {
      const resolved = await db.seoMonitorAlert.updateMany({
        where: { id: { in: gone }, resolvedAt: null },
        data: { resolvedAt: now, resolutionNote: 'The condition was no longer observed by a later monitoring run.' },
      });
      result.resolved = resolved.count;
    }
  }

  return result;
}

/**
 * Record that an administrator has seen an alert.
 *
 * Deliberately cannot resolve anything. Idempotent: acknowledging twice keeps
 * the first acknowledgement, so the record says who saw it first.
 */
export async function acknowledgeAlert(db: PrismaClient, id: string, actorId: string, now = new Date()): Promise<boolean> {
  const updated = await db.seoMonitorAlert.updateMany({
    where: { id, acknowledgedAt: null },
    data: { acknowledgedAt: now, acknowledgedById: actorId },
  });
  return updated.count === 1;
}

/** Acknowledge every currently unacknowledged alert — the drawer's "mark all" action. */
export async function acknowledgeAllAlerts(db: PrismaClient, actorId: string, now = new Date()): Promise<number> {
  const updated = await db.seoMonitorAlert.updateMany({
    where: { acknowledgedAt: null },
    data: { acknowledgedAt: now, acknowledgedById: actorId },
  });
  return updated.count;
}

export interface AlertQuery {
  /** Unresolved only (the operational queue) or everything (the history). */
  includeResolved?: boolean;
  /** Unacknowledged only. */
  unacknowledgedOnly?: boolean;
  severity?: SeoSeverity;
  kind?: string;
  take?: number;
}

export async function listAlerts(db: PrismaClient, query: AlertQuery = {}) {
  const take = Math.min(200, Math.max(1, query.take ?? 50));
  return db.seoMonitorAlert.findMany({
    where: {
      ...(query.includeResolved ? {} : { resolvedAt: null }),
      ...(query.unacknowledgedOnly ? { acknowledgedAt: null } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
    },
    orderBy: [{ detectedAt: 'desc' }],
    take,
  });
}

/** Counts for the drawer badge: unacknowledged and unresolved. */
export async function alertBadgeCounts(db: PrismaClient): Promise<{ unacknowledged: number; open: number }> {
  const [unacknowledged, open] = await Promise.all([
    db.seoMonitorAlert.count({ where: { resolvedAt: null, acknowledgedAt: null } }),
    db.seoMonitorAlert.count({ where: { resolvedAt: null } }),
  ]);
  return { unacknowledged, open };
}
