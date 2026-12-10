import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  oauthAttemptMatches, oauthStateCookieMatches, oauthStateCookieName, oauthStateDigest,
  type OAuthAttemptShape,
} from '../lib/search-engines/oauthState';
import {
  credentialAad, credentialEncryptionReady, decryptSecret, encryptSecret,
} from '../lib/search-engines/credentialCrypto';
import { conservativeQuotaPolicy, propertyQuotaScope } from '../lib/search-engines/quota';
import { parseOfficialIndexingCsv } from '../lib/search-engines/reportImport';
import {
  indexNowKeyLocation, submissionConfirmationToken, submissionIneligibility,
  submissionLifecycle, submitIndexNow, type SubmissionCandidate,
} from '../lib/search-engines/submission';
import { OAUTH_CALLBACK_PATHS, indexNowKeyWellFormed, oauthOrigin } from '../lib/search-engines/setupReadiness';
import {
  SEARCH_PROVIDER_CAPABILITIES, normalizeBingVerdict, normalizeGoogleVerdict,
} from '../lib/search-engines/capabilities';

/**
 * SEO-INT-10 §03 — the SEO-INT-07-FINAL safety claims, asserted.
 *
 * These are the decisions where a quiet mistake is expensive and invisible: an
 * OAuth state that can be replayed, a credential whose ciphertext can be moved
 * to another connection, an ambiguous CSV silently averaged into the evidence,
 * a submission retried blindly against a provider that already accepted it, an
 * unknown provider answer read as "not indexed".
 *
 * Every one of them is decided by a PURE function, so this suite needs no
 * database, no credential and no network — and therefore cannot make a live
 * provider request even by accident. The one fetch below is a local stub.
 */

const PROVIDERS = ['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'] as const;

/**
 * This project's `ProcessEnv` typing requires `NODE_ENV`, so a bare literal is
 * not assignable. The helper keeps every case below a one-liner.
 */
const env = (values: Record<string, string | undefined>): NodeJS.ProcessEnv =>
  ({ NODE_ENV: 'test', ...values }) as NodeJS.ProcessEnv;

describe('§03 — OAuth state is single-use, bound and expiring', () => {
  const state = 'a'.repeat(43);
  const attempt = (over: Partial<OAuthAttemptShape> = {}): OAuthAttemptShape => ({
    provider: 'GOOGLE_SEARCH_CONSOLE',
    createdById: 'user-1',
    consumedAt: null,
    expiresAt: new Date('2026-12-10T12:00:00Z'),
    redirectUriHash: 'cb-hash',
    ...over,
  });
  const input = { provider: 'GOOGLE_SEARCH_CONSOLE' as const, actorId: 'user-1', callbackHash: 'cb-hash', now: new Date('2026-12-10T11:00:00Z') };

  it('accepts only a live, unconsumed attempt belonging to the initiating user', () => {
    expect(oauthAttemptMatches(attempt(), input)).toBe(true);
  });

  it('refuses a replayed state', () => {
    expect(oauthAttemptMatches(attempt({ consumedAt: new Date('2026-12-10T10:00:00Z') }), input)).toBe(false);
  });

  it('refuses an expired state, including one expiring exactly now', () => {
    expect(oauthAttemptMatches(attempt({ expiresAt: new Date('2026-12-10T10:59:59Z') }), input)).toBe(false);
    expect(oauthAttemptMatches(attempt({ expiresAt: input.now }), input)).toBe(false);
  });

  it('refuses another user completing someone else\'s authorization', () => {
    expect(oauthAttemptMatches(attempt(), { ...input, actorId: 'user-2' })).toBe(false);
  });

  it('refuses a state issued for the other provider', () => {
    expect(oauthAttemptMatches(attempt({ provider: 'BING_WEBMASTER' }), input)).toBe(false);
    // Provider isolation also shows in the cookie name, so one provider's
    // cookie can never satisfy the other's callback.
    expect(oauthStateCookieName('GOOGLE_SEARCH_CONSOLE')).not.toBe(oauthStateCookieName('BING_WEBMASTER'));
  });

  it('refuses a callback URI that differs from the one the attempt was issued for', () => {
    expect(oauthAttemptMatches(attempt(), { ...input, callbackHash: 'other-hash' })).toBe(false);
  });

  it('refuses a missing attempt rather than treating absence as success', () => {
    expect(oauthAttemptMatches(null, input)).toBe(false);
  });

  it('matches the browser cookie only against the exact state digest', () => {
    expect(oauthStateCookieMatches(state, oauthStateDigest(state))).toBe(true);
    expect(oauthStateCookieMatches(state, oauthStateDigest(`${state}b`))).toBe(false);
    // Anything not shaped like a digest is rejected before any comparison, so a
    // short or non-hex value can never be padded into a match.
    for (const junk of [undefined, '', 'nope', 'f'.repeat(63), 'g'.repeat(64)]) {
      expect(oauthStateCookieMatches(state, junk)).toBe(false);
    }
  });

  it('uses the exact callback path the provider console must be configured with', () => {
    expect(OAUTH_CALLBACK_PATHS.GOOGLE_SEARCH_CONSOLE).toBe('/api/admin/search-engines/oauth/google/callback');
    expect(OAUTH_CALLBACK_PATHS.BING_WEBMASTER).toBe('/api/admin/search-engines/oauth/bing/callback');
    expect(oauthOrigin(env({ SEARCH_OAUTH_BASE_URL: 'https://nfrguide.com/admin' }))).toBe('https://nfrguide.com');
    // A value that is not an absolute URL yields null, so the setup screen says
    // "not configured" instead of building a broken redirect URI.
    for (const bad of [undefined, '', 'nfrguide.com', '/relative']) {
      expect(oauthOrigin(env({ SEARCH_OAUTH_BASE_URL: bad }))).toBeNull();
    }
  });
});

describe('§03 — credentials are encrypted and bound to their connection', () => {
  const ring = env({
    SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v1',
    SEARCH_CREDENTIAL_MASTER_KEYS: `v1:${randomBytes(32).toString('base64')}`,
  });

  it('round-trips a refresh token through the active key', () => {
    const aad = credentialAad('GOOGLE_SEARCH_CONSOLE', 'conn-1', 'refresh');
    const secret = encryptSecret('refresh-token-value', aad, ring);
    expect(secret.keyVersion).toBe('v1');
    expect(Buffer.from(secret.ciphertext).toString('utf8')).not.toContain('refresh-token-value');
    expect(decryptSecret(secret, aad, ring)).toBe('refresh-token-value');
  });

  it('refuses ciphertext moved to another connection, provider or purpose', () => {
    const secret = encryptSecret('token', credentialAad('GOOGLE_SEARCH_CONSOLE', 'conn-1', 'refresh'), ring);
    for (const wrong of [
      credentialAad('GOOGLE_SEARCH_CONSOLE', 'conn-2', 'refresh'),
      credentialAad('BING_WEBMASTER', 'conn-1', 'refresh'),
      credentialAad('GOOGLE_SEARCH_CONSOLE', 'conn-1', 'access'),
    ]) {
      // The associated data is the binding: a stolen row cannot be replayed
      // into a different connection to borrow its authorization.
      expect(() => decryptSecret(secret, wrong, ring)).toThrow();
    }
  });

  it('refuses a tampered tag or ciphertext instead of returning plaintext', () => {
    const aad = credentialAad('GOOGLE_SEARCH_CONSOLE', 'conn-1', 'refresh');
    const secret = encryptSecret('token', aad, ring);
    const flipped = { ...secret, ciphertext: new Uint8Array(secret.ciphertext) };
    flipped.ciphertext[0] ^= 0xff;
    expect(() => decryptSecret(flipped, aad, ring)).toThrow();
  });

  it('reports unreadiness rather than falling back to plaintext', () => {
    expect(credentialEncryptionReady(ring)).toBe(true);
    expect(credentialEncryptionReady(env({}))).toBe(false);
    expect(credentialEncryptionReady({ ...ring, SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v9' })).toBe(false);
    // A short key is refused outright: a 16-byte secret would silently weaken
    // every credential in the ring.
    expect(credentialEncryptionReady(env({
      SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v1',
      SEARCH_CREDENTIAL_MASTER_KEYS: `v1:${randomBytes(16).toString('base64')}`,
    }))).toBe(false);
  });
});

describe('§03 — quotas are shared per property and conservative when unknown', () => {
  it('scopes a budget to the provider, the operation and the property', () => {
    const a = propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'sc-domain:nfrguide.com', 'url-inspection');
    expect(propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'sc-domain:nfrguide.com', 'url-inspection')).toBe(a);
    // Two different properties, operations or providers never share a budget…
    expect(propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'sc-domain:other.com', 'url-inspection')).not.toBe(a);
    expect(propertyQuotaScope('GOOGLE_SEARCH_CONSOLE', 'sc-domain:nfrguide.com', 'submission')).not.toBe(a);
    expect(propertyQuotaScope('BING_WEBMASTER', 'sc-domain:nfrguide.com', 'url-inspection')).not.toBe(a);
    // …and the property itself is hashed, so the scope key is not a place a
    // property identifier leaks into logs.
    expect(a).not.toContain('nfrguide.com');
  });

  it('gives every provider and operation a finite, conservative budget', () => {
    for (const provider of PROVIDERS) {
      for (const operation of ['url-inspection', 'synchronization', 'submission'] as const) {
        const policy = conservativeQuotaPolicy(provider, operation);
        // No "unlimited" branch exists: an unknown real quota is treated as a
        // small one, which is the only safe direction to be wrong in.
        expect(policy.limit).toBeGreaterThan(0);
        expect(policy.limit).toBeLessThanOrEqual(50);
        expect(policy.windowMs).toBeGreaterThan(0);
      }
    }
    // Google's documented URL Inspection allowance is the tighter one.
    expect(conservativeQuotaPolicy('GOOGLE_SEARCH_CONSOLE', 'url-inspection').limit)
      .toBeLessThan(conservativeQuotaPolicy('BING_WEBMASTER', 'url-inspection').limit);
  });
});

describe('§03 — CSV imports carry provenance and refuse ambiguity', () => {
  const property = 'sc-domain:nfrguide.com';
  const parse = (csv: string, provider: typeof PROVIDERS[number] = 'GOOGLE_SEARCH_CONSOLE') =>
    parseOfficialIndexingCsv(csv, { provider, propertyRef: property, reportDate: '2026-12-01' });

  it('parses a Google URL-examples export with a file hash and row fingerprints', () => {
    const report = parse('URL,Status\nhttps://nfrguide.com/a/,Submitted and indexed\nhttps://nfrguide.com/b/,Crawled - currently not indexed\n');
    expect(report.format).toBe('google-url-status-examples');
    expect(report.mode).toBe('url_examples');
    expect(report.rows).toHaveLength(2);
    expect(report.fileHash).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set(report.rows.map((r) => r.fingerprint)).size).toBe(2);
    // The same file imported twice hashes identically, which is what makes a
    // re-upload recognisable rather than a second set of evidence.
    expect(parse('URL,Status\nhttps://nfrguide.com/a/,Submitted and indexed\nhttps://nfrguide.com/b/,Crawled - currently not indexed\n').fileHash)
      .toBe(report.fileHash);
  });

  it('parses a Bing aggregate export into counts, in its own mode', () => {
    const report = parse('Index Status,Count\nIndexed,128\nBlocked by robots.txt,4\n', 'BING_WEBMASTER');
    expect(report.mode).toBe('aggregate');
    expect(report.aggregate).toEqual({ Indexed: 128, 'Blocked by robots.txt': 4 });
  });

  it('refuses a file that mixes URL examples with aggregate counts', () => {
    // Averaging examples into totals is how an imported report starts
    // contradicting the provider's own dashboard.
    expect(() => parse('URL,Status,Count\nhttps://nfrguide.com/a/,Indexed,5\n')).toThrow(/ambiguous/i);
  });

  it('refuses duplicate rows, negative counts and unterminated quotes', () => {
    expect(() => parse('URL,Status\nhttps://nfrguide.com/a/,Indexed\nhttps://nfrguide.com/a/,Indexed\n')).toThrow(/duplicate/i);
    expect(() => parse('Index Status,Count\nIndexed,-3\n', 'BING_WEBMASTER')).toThrow(/non-negative/i);
    expect(() => parse('URL,Status\n"https://nfrguide.com/a/,Indexed\n')).toThrow(/unterminated/i);
  });

  it('refuses a URL belonging to another property', () => {
    expect(() => parse('URL,Status\nhttps://example.com/a/,Indexed\n')).toThrow(/outside the selected property/i);
  });

  it('refuses an unsupported column and an unrecognised shape', () => {
    expect(() => parse('URL,Status,Clicks\nhttps://nfrguide.com/a/,Indexed,5\n')).toThrow(/Unsupported column/i);
    expect(() => parse('Something,Else\na,b\n')).toThrow(/Unsupported or ambiguous/i);
  });

  it('refuses an impossible report date and an empty file', () => {
    expect(() => parseOfficialIndexingCsv('URL,Status\nhttps://nfrguide.com/a/,Indexed\n',
      { provider: 'GOOGLE_SEARCH_CONSOLE', propertyRef: property, reportDate: '2026-02-30' })).toThrow(/real YYYY-MM-DD/i);
    expect(() => parse('URL,Status\n')).toThrow(/header and at least one data row/i);
  });
});

describe('§03 — submission safety', () => {
  const candidate = (over: Partial<SubmissionCandidate> = {}): SubmissionCandidate => ({
    url: 'https://nfrguide.com/articles/a/', publication: 'Public',
    indexing: 'permitted', sitemap: 'included', canonical: 'self', ...over,
  });

  it('submits only a public, index-permitted, listed, self-canonical URL', () => {
    expect(submissionIneligibility(candidate())).toBeNull();
    expect(submissionIneligibility(candidate({ publication: 'Draft' }))).toMatch(/not a public/i);
    expect(submissionIneligibility(candidate({ indexing: 'owner' }))).toMatch(/does not currently permit/i);
    expect(submissionIneligibility(candidate({ sitemap: 'excluded' }))).toMatch(/not in the current sitemap/i);
    expect(submissionIneligibility(candidate({ canonical: 'conflict' }))).toMatch(/not currently self-canonical/i);
  });

  it('binds the confirmation token to the actor, provider, property and exact URL list', () => {
    const base = submissionConfirmationToken('user-1', 'INDEXNOW', 'https://nfrguide.com/', [candidate()]);
    expect(submissionConfirmationToken('user-1', 'INDEXNOW', 'https://nfrguide.com/', [candidate()])).toBe(base);
    expect(submissionConfirmationToken('user-2', 'INDEXNOW', 'https://nfrguide.com/', [candidate()])).not.toBe(base);
    expect(submissionConfirmationToken('user-1', 'BING_WEBMASTER', 'https://nfrguide.com/', [candidate()])).not.toBe(base);
    // Adding a URL after the preview invalidates the confirmation, so nothing
    // can be smuggled into a batch the operator already approved.
    expect(submissionConfirmationToken('user-1', 'INDEXNOW', 'https://nfrguide.com/',
      [candidate(), candidate({ url: 'https://nfrguide.com/articles/b/' })])).not.toBe(base);
  });

  it('builds keyLocation from the verified site origin only', () => {
    expect(indexNowKeyLocation('https://nfrguide.com/admin/seo')).toBe('https://nfrguide.com/indexnow-key.txt');
    expect(indexNowKeyLocation('https://www.nfrguide.com')).toBe('https://www.nfrguide.com/indexnow-key.txt');
  });

  it('accepts a key only in the published format', () => {
    expect(indexNowKeyWellFormed(env({ INDEXNOW_KEY: 'abcd1234efgh5678' }))).toBe(true);
    for (const bad of [undefined, '', 'short', 'has spaces inside it', `${'a'.repeat(129)}`]) {
      expect(indexNowKeyWellFormed(env({ INDEXNOW_KEY: bad }))).toBe(false);
    }
  });

  it('refuses a keyLocation or URL from any other origin before contacting IndexNow', async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => { calls.push(String(url)); return new Response('', { status: 200 }); }) as unknown as typeof fetch;
    const config = { siteUrl: 'https://nfrguide.com', key: 'abcd1234efgh5678', keyLocation: 'https://nfrguide.com/indexnow-key.txt' };

    await expect(submitIndexNow(['https://nfrguide.com/a/'], { ...config, keyLocation: 'https://evil.example/indexnow-key.txt' }, fetcher))
      .rejects.toThrow(/verified site origin/i);
    await expect(submitIndexNow(['https://evil.example/a/'], config, fetcher))
      .rejects.toThrow(/verified site origin/i);
    await expect(submitIndexNow(['https://nfrguide.com/a/'], { ...config, key: 'bad key' }, fetcher))
      .rejects.toThrow(/key format/i);
    // Every refusal happens BEFORE the request: a misconfiguration never
    // reaches the network at all.
    expect(calls).toEqual([]);
  });

  it('marks an interrupted submission uncertain instead of retrying it blindly', () => {
    const submittedAt = new Date('2026-12-10T10:00:00Z');
    const stillFresh = submissionLifecycle('pending', submittedAt, new Date('2026-12-10T10:05:00Z'));
    expect(stillFresh).toEqual({ displayStatus: 'pending', needsManualReview: false });

    const abandoned = submissionLifecycle('pending', submittedAt, new Date('2026-12-10T10:11:00Z'));
    // "Uncertain, needs a human" — because a provider that may already have
    // accepted the URL must not be hammered by an automatic retry.
    expect(abandoned).toEqual({ displayStatus: 'uncertain', needsManualReview: true });
    expect(submissionLifecycle('uncertain', submittedAt, new Date('2026-12-10T10:01:00Z')).needsManualReview).toBe(true);
    expect(submissionLifecycle('accepted', submittedAt, new Date('2026-12-11T00:00:00Z')).needsManualReview).toBe(false);
  });

  it('offers no Google URL submission at all', () => {
    // Google retired public URL submission and the Indexing API does not cover
    // ordinary web pages. Declaring that here is what stops the UI implying it.
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.urlSubmission).toBe(false);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.urlSubmission).toBe(true);
    for (const provider of PROVIDERS) {
      expect(SEARCH_PROVIDER_CAPABILITIES[provider].completeIndexingReport).toBe(false);
      expect(SEARCH_PROVIDER_CAPABILITIES[provider].limitation.length).toBeGreaterThan(20);
    }
  });
});

describe('§03 — an unknown provider answer is never read as not-indexed', () => {
  it('maps Google verdicts, defaulting to UNKNOWN', () => {
    expect(normalizeGoogleVerdict('PASS')).toBe('INDEXED');
    expect(normalizeGoogleVerdict('FAIL')).toBe('NOT_INDEXED');
    expect(normalizeGoogleVerdict('PARTIAL')).toBe('PARTIAL');
    for (const value of [undefined, null, '', 'NEUTRAL', 'VERDICT_UNSPECIFIED', 42, {}]) {
      expect(normalizeGoogleVerdict(value)).toBe('UNKNOWN');
    }
  });

  it('maps Bing verdicts, defaulting to UNKNOWN', () => {
    expect(normalizeBingVerdict('Indexed')).toBe('INDEXED');
    expect(normalizeBingVerdict('URL is available in the index')).toBe('INDEXED');
    expect(normalizeBingVerdict('Not indexed')).toBe('NOT_INDEXED');
    expect(normalizeBingVerdict('Blocked by robots.txt')).toBe('NOT_INDEXED');
    for (const value of [undefined, null, '', 'Discovered', 7]) {
      expect(normalizeBingVerdict(value)).toBe('UNKNOWN');
    }
  });
});
