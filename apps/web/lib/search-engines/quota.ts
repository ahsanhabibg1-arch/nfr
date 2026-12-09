import { createHash } from 'node:crypto';
import type { SearchProvider } from './capabilities';

export type QuotaOperation = 'url-inspection' | 'synchronization' | 'submission';

export function conservativeQuotaPolicy(provider: SearchProvider, operation: QuotaOperation): { limit: number; windowMs: number } {
  if (operation === 'submission') return { limit: provider === 'BING_WEBMASTER' ? 10 : 25, windowMs: 24 * 60 * 60_000 };
  if (operation === 'url-inspection') return { limit: provider === 'GOOGLE_SEARCH_CONSOLE' ? 25 : 50, windowMs: 24 * 60 * 60_000 };
  return { limit: provider === 'GOOGLE_SEARCH_CONSOLE' ? 20 : 12, windowMs: 60 * 60_000 };
}

export function propertyQuotaScope(provider: SearchProvider, propertyRef: string, operation: QuotaOperation): string {
  const propertyHash = createHash('sha256').update(propertyRef).digest('hex').slice(0, 16);
  return `${provider.toLowerCase()}:${operation}:${propertyHash}`;
}
