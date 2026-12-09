import { createHash, timingSafeEqual } from 'node:crypto';
import type { SearchProvider } from './capabilities';

export const oauthStateCookieName = (provider: SearchProvider) => `nfr_search_oauth_${provider.toLowerCase()}`;
export const oauthStateDigest = (state: string) => createHash('sha256').update(state).digest('hex');
export function oauthStateCookieMatches(state: string, stored: string | undefined): boolean {
  if (!stored || !/^[a-f0-9]{64}$/.test(stored)) return false;
  const expected = Buffer.from(oauthStateDigest(state), 'hex'); const actual = Buffer.from(stored, 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface OAuthAttemptShape { provider: string; createdById: string; consumedAt: Date | null; expiresAt: Date; redirectUriHash: string }
export function oauthAttemptMatches(attempt: OAuthAttemptShape | null, input: { provider: SearchProvider; actorId: string; callbackHash: string; now?: Date }): attempt is OAuthAttemptShape {
  const now = input.now ?? new Date();
  return Boolean(attempt && attempt.provider === input.provider && attempt.createdById === input.actorId && !attempt.consumedAt && attempt.expiresAt > now && attempt.redirectUriHash === input.callbackHash);
}
