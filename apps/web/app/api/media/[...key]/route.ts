import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getActor } from '@/lib/cms/guard';
import { roleHasPermission } from '@/lib/auth/rbac';
import { getStorage, assertSafeKey } from '@/lib/media/storage';

// fs-backed streaming requires the Node runtime.
export const runtime = 'nodejs';

/**
 * Serve a managed media blob (Batch 05 §14). Visibility-gated: only PUBLIC +
 * READY assets are served to anonymous visitors; DRAFT/ARCHIVED (or still
 * processing) require an authenticated CMS user with `media.view`, so draft-only
 * media is never exposed publicly. The asset id is embedded in the key
 * (`yyyy/mm/<id>[__variant].<ext>`), so we resolve + authorize before streaming.
 */
/**
 * SPEED-04-FIX-01 — a REFUSAL must never be cached.
 *
 * SPEED-04B excluded `/api/media/` from the blanket `/api/:path*` → `no-store`
 * rule in `next.config.mjs` so that this handler's own per-asset policy could
 * reach the client. That exclusion also removed the `no-store` that used to
 * cover this route's 400/404 responses, leaving them with no `Cache-Control` at
 * all — free for a browser to cache heuristically. That matters because the
 * ordinary editorial flow produces a 404 and then expects it to stop: an upload
 * starts DRAFT, so its URL 404s to anonymous visitors until an editor publishes
 * it. A cached 404 would outlive the publish and leave a broken image on the
 * page. Every refusal is therefore explicitly unstorable.
 */
function refuse(body: string, status: number): NextResponse {
  return new NextResponse(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ key: string[] }> }): Promise<NextResponse> {
  const { key: parts } = await ctx.params;
  const key = (parts || []).join('/');
  try { assertSafeKey(key); } catch { return refuse('Bad request', 400); }

  const base = key.split('/').pop() || '';
  const id = base.replace(/\.[a-z0-9]+$/i, '').split('__')[0];
  const asset = await prisma.mediaAsset.findUnique({
    where: { id },
    select: { id: true, storageKey: true, mimeType: true, visibility: true, processingStatus: true, derivatives: true },
  });
  if (!asset) return refuse('Not found', 404);

  // The key must genuinely belong to this asset (original or a known derivative).
  const derivativeKeys = Object.values((asset.derivatives as Record<string, { key: string }> | null) ?? {}).map((d) => d.key);
  if (key !== asset.storageKey && !derivativeKeys.includes(key)) return refuse('Not found', 404);

  const isPublic = asset.visibility === 'PUBLIC' && asset.processingStatus === 'READY';
  if (!isPublic) {
    const actor = await getActor();
    if (!actor || !roleHasPermission(actor.roles, 'media.view')) return refuse('Not found', 404);
  }

  let body: Buffer;
  try { body = await getStorage().get(key); } catch { return refuse('Not found', 404); }

  const contentType = key.endsWith('.webp') ? 'image/webp' : asset.mimeType || 'application/octet-stream';
  return new NextResponse(new Uint8Array(body), {
    headers: {
      'Content-Type': contentType,
      /*
        SPEED-04B, corrected by SPEED-04-FIX-01.

        WHY `immutable` AND A YEAR IN THE BROWSER ARE EARNED. A key is
        `yyyy/mm/<asset uuid>[__variant].<ext>`, and the uuid is minted per
        upload: `uploadMedia` always `storage.put`s freshly built keys and
        `create`s a new row, so no code path overwrites the bytes behind an
        existing key. "Replacing" an image in the CMS produces a NEW asset at a
        NEW URL and repoints the reference; the old bytes go unreferenced rather
        than changing. The representation therefore never varies, which is
        exactly what `immutable` asserts.

        WHY THE SHARED CACHE IS NOT GIVEN A YEAR. Identity is immutable;
        VISIBILITY IS NOT. `setVisibility` can move a PUBLIC asset back to
        DRAFT/ARCHIVED, and `deleteMedia` can remove an unreferenced one, and
        neither can purge Cloudflare from here. With `s-maxage=31536000` an
        asset withdrawn for a rights or licensing reason would keep being served
        to EVERY visitor from the edge long after the CMS stopped serving it —
        a revocation the application cannot carry out. Bounding the shared
        lifetime to an hour is what makes the policy honest: the edge re-asks
        the origin hourly, so a withdrawal reaches all visitors within an hour,
        while a visitor who already received the bytes legitimately keeps them
        cached. Origin offload is essentially unchanged under real traffic,
        since a popular asset is still served from the edge for that whole hour.

        Non-public assets are `private, no-store`: an authorized staff view is
        never stored by a shared cache, so the gate above cannot be bypassed by
        one.
      */
      'Cache-Control': isPublic
        ? 'public, max-age=31536000, s-maxage=3600, immutable'
        : 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
