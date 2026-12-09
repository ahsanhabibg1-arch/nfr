import { createHash } from 'node:crypto';

export type SubmissionProvider = 'BING_WEBMASTER' | 'INDEXNOW';

export interface SubmissionCandidate {
  url: string;
  publication: string;
  indexing: string;
  sitemap: string;
  canonical: string;
}

export function submissionIneligibility(candidate: SubmissionCandidate): string | null {
  if (candidate.publication !== 'Public') return 'URL is not a public production page.';
  if (candidate.indexing !== 'permitted') return 'Website policy does not currently permit indexing.';
  if (candidate.sitemap !== 'included') return 'URL is not in the current sitemap population.';
  if (candidate.canonical !== 'self') return 'URL is not currently self-canonical.';
  return null;
}

export function submissionConfirmationToken(actorId: string, provider: SubmissionProvider, propertyRef: string, candidates: SubmissionCandidate[]): string {
  return createHash('sha256').update(JSON.stringify([actorId, provider, propertyRef, candidates])).digest('hex');
}

export function indexNowKeyLocation(siteUrl: string): string {
  return new URL('/indexnow-key.txt', new URL(siteUrl).origin).href;
}

export function submissionLifecycle(status: string, submittedAt: Date, now = new Date(), pendingReviewMs = 10 * 60_000) {
  const abandoned = status === 'pending' && submittedAt.getTime() <= now.getTime() - pendingReviewMs;
  return { displayStatus: abandoned ? 'uncertain' : status, needsManualReview: abandoned || status === 'uncertain' };
}

export async function submitIndexNow(
  urls: string[],
  config: { siteUrl: string; key: string; keyLocation: string },
  fetcher: typeof fetch = fetch,
): Promise<{ accepted: boolean; status: number }> {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(config.key)) throw new Error('IndexNow key format is invalid.');
  const site = new URL(config.siteUrl); const keyLocation = new URL(config.keyLocation);
  if (keyLocation.origin !== site.origin) throw new Error('IndexNow keyLocation must use the verified site origin.');
  for (const raw of urls) { const url = new URL(raw); if (url.origin !== site.origin) throw new Error('IndexNow URLs must use the verified site origin.'); }
  const host = site.hostname;
  const response = await fetcher('https://api.indexnow.org/indexnow', {
    method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ host, key: config.key, keyLocation: config.keyLocation, urlList: urls }),
  });
  return { accepted: response.ok, status: response.status };
}
