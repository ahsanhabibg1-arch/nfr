import { NextRequest, NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { runDueMonitorJobs } from '@/lib/seo-monitor/runner';
import { log } from '@/lib/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * SEO-INT-09 §06 — the execution entry point.
 *
 * WHY A ROUTE AND NOT A TIMER. An in-process `setInterval` dies with the
 * process, doubles when two instances run, and cannot be observed. This
 * endpoint is instead *called* by whatever the deployment already uses to
 * trigger work, exactly like `/api/internal/revalidate/`. Nothing schedules
 * itself, and no recurring trigger is configured by this change.
 *
 * SAFETY, in the order it is applied:
 *   1. NO SECRET CONFIGURED  → 503. The endpoint is OFF by default, not weaker.
 *      `SEO_MONITOR_TRIGGER_SECRET` is read per request with no fallback.
 *   2. WRONG SECRET          → 403, compared in constant time over digests so
 *      neither the value nor its length leaks.
 *   3. NOT A PUBLIC SURFACE  → it is POST-only, `no-store`, and it appears in
 *      no sitemap, no navigation and no client bundle. A public GET cannot
 *      start expensive work (§06).
 *   4. COORDINATION          → the runner claims each occurrence through the
 *      database, so two deployments both receiving this call still execute each
 *      occurrence exactly once (§07).
 *   5. GLOBAL SWITCH         → with automation disabled the pass does nothing
 *      and says so for every job. Which is the state this stage ships in.
 *
 * It returns the pass result rather than fire-and-forget, so whatever called it
 * can log a real outcome instead of assuming success.
 */

function secretMatches(supplied: string, expected: string): boolean {
  const a = createHash('sha256').update(supplied).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const expected = process.env.SEO_MONITOR_TRIGGER_SECRET;
  if (!expected) {
    return NextResponse.json({ error: 'not_configured' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const supplied = body.secret;
  if (typeof supplied !== 'string' || !secretMatches(supplied, expected)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }

  try {
    // `actorId` is deliberately a fixed, non-user label: a scheduled pass acts
    // as the system, and attributing it to a real account would misrepresent
    // the audit trail.
    const result = await runDueMonitorJobs({ actorId: 'system:seo-monitor' });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    log.error('seo.monitor.trigger.failed', { error: error instanceof Error ? error.name : 'unknown' });
    return NextResponse.json({ error: 'run_failed' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
