import 'server-only';
import { revalidatePath } from 'next/cache';
import { log } from '../logger';

export const SEO_CACHE_PATHS = ['/', '/sitemap.xml'] as const;

export async function notifySeoPeer(): Promise<void> {
  const configured = process.env.INTERNAL_REVALIDATE_PEER_ORIGIN?.trim();
  if (!configured) return;

  const secret = process.env.INTERNAL_REVALIDATE_SECRET;
  // Only an operator-supplied HTTPS origin. No credentials, custom path,
  // query, fragment or redirect may influence the destination.
  if (!secret || !/^https:\/\/(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*\/?$/i.test(configured) || !URL.canParse(configured)) {
    log.warn('SEO peer revalidation configuration is invalid');
    return;
  }
  const endpoint = new URL('/api/internal/revalidate/', configured);
  await Promise.all(SEO_CACHE_PATHS.map(async (path) => {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret, path }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) log.warn('SEO peer revalidation failed', { path, status: response.status });
      await response.body?.cancel();
    } catch (error) {
      log.warn('SEO peer revalidation unavailable', { path, reason: error instanceof Error ? error.name : 'unknown' });
    }
  }));
}

export async function revalidateSeoCaches(): Promise<void> {
  revalidatePath('/', 'layout');
  revalidatePath('/sitemap.xml');
  await notifySeoPeer();
}
