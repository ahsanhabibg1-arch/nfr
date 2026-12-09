import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bingWebmasterAdapter, googleSearchConsoleAdapter } from '../lib/search-engines/adapters';
import { normalizeBingVerdict, normalizeGoogleVerdict, SEARCH_PROVIDER_CAPABILITIES } from '../lib/search-engines/capabilities';
import { credentialAad, decryptSecret, encryptSecret } from '../lib/search-engines/credentialCrypto';
import { parseOfficialIndexingCsv } from '../lib/search-engines/reportImport';
import { submissionConfirmationToken, submissionIneligibility, submitIndexNow } from '../lib/search-engines/submission';
import { startSearchProviderOAuth } from '../lib/cms/searchEngineIntelligenceService';
import { RULE_BY_CODE } from '../lib/seo-intel/rules';
import { playbookFor } from '../lib/seo-intel/issueCenter';

const encryptionEnv: NodeJS.ProcessEnv = { ...process.env,
  SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v1',
  SEARCH_CREDENTIAL_MASTER_KEYS: `v1:${Buffer.alloc(32, 7).toString('base64')}`,
};

const response = (body: unknown, status = 200, headers?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('SEO-INT-07 credential security and authorization', () => {
  it('encrypts with unique nonces, authenticates identity AAD, and rejects tampering', () => {
    const aad = credentialAad('GOOGLE_SEARCH_CONSOLE', 'connection-1', 'refresh');
    const first = encryptSecret('refresh-secret', aad, encryptionEnv); const second = encryptSecret('refresh-secret', aad, encryptionEnv);
    expect(Buffer.from(first.ciphertext).toString('hex')).not.toContain(Buffer.from('refresh-secret').toString('hex'));
    expect(Buffer.from(first.nonce)).not.toEqual(Buffer.from(second.nonce));
    expect(decryptSecret(first, aad, encryptionEnv)).toBe('refresh-secret');
    expect(() => decryptSecret(first, credentialAad('BING_WEBMASTER', 'connection-1', 'refresh'), encryptionEnv)).toThrow();
    const tampered = { ...first, ciphertext: new Uint8Array(first.ciphertext) }; tampered.ciphertext[0] ^= 1;
    expect(() => decryptSecret(tampered, aad, encryptionEnv)).toThrow();
  });

  it('denies provider connection before configuration or DB access when permission is absent', async () => {
    await expect(startSearchProviderOAuth({ id: 'reader', roles: ['reader'] }, 'GOOGLE_SEARCH_CONSOLE')).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('keeps old key versions decryptable during rotation', () => {
    const old = encryptSecret('rotate-me', credentialAad('BING_WEBMASTER', 'c-2', 'access'), encryptionEnv);
    const rotated: NodeJS.ProcessEnv = { ...process.env, SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v2', SEARCH_CREDENTIAL_MASTER_KEYS: `${encryptionEnv.SEARCH_CREDENTIAL_MASTER_KEYS},v2:${Buffer.alloc(32, 9).toString('base64')}` };
    expect(decryptSecret(old, credentialAad('BING_WEBMASTER', 'c-2', 'access'), rotated)).toBe('rotate-me');
    expect(encryptSecret('next', credentialAad('BING_WEBMASTER', 'c-2', 'access'), rotated).keyVersion).toBe('v2');
  });
});

describe('SEO-INT-07 mocked provider adapters', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('normalizes unknown separately from not-indexed and preserves provider capability differences', () => {
    expect(normalizeGoogleVerdict(undefined)).toBe('UNKNOWN'); expect(normalizeGoogleVerdict('FAIL')).toBe('NOT_INDEXED');
    expect(normalizeBingVerdict('not indexed')).toBe('NOT_INDEXED'); expect(normalizeBingVerdict('not checked')).toBe('UNKNOWN');
    expect(SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.urlSubmission).toBe(false);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.urlSubmission).toBe(true);
    expect(SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.country).toBe(false);
  });

  it('maps Google inspection evidence without fabricating unavailable fields', async () => {
    const fetcher = vi.fn(async () => response({ inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-01T00:00:00Z', userCanonical: 'https://nfrguide.com/a/', googleCanonical: 'https://nfrguide.com/a/' } } }));
    const row = await googleSearchConsoleAdapter(fetcher as typeof fetch).inspectUrl('token', 'sc-domain:nfrguide.com', 'https://nfrguide.com/a/');
    expect(row).toMatchObject({ verdict: 'INDEXED', coverageState: 'Submitted and indexed', robotsState: undefined });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('surfaces 429 retry metadata for database-backed backoff handling', async () => {
    const fetcher = vi.fn(async () => response({ error: 'quota' }, 429, { 'retry-after': '120' }));
    await expect(googleSearchConsoleAdapter(fetcher as typeof fetch).fetchSitemaps('token', 'https://nfrguide.com/')).rejects.toMatchObject({ status: 429, retryAfter: '120' });
  });

  it('uses mocked Bing endpoints and does not infer Google-only canonical evidence', async () => {
    const fetcher = vi.fn(async () => response({ d: { Status: 'Indexed', LastCrawled: '2026-12-02T00:00:00Z' } }));
    const row = await bingWebmasterAdapter(fetcher as typeof fetch).inspectUrl('token', 'https://nfrguide.com/', 'https://nfrguide.com/a/');
    expect(row).toMatchObject({ verdict: 'INDEXED' });
    expect(row).not.toHaveProperty('providerCanonical'); expect(row).not.toHaveProperty('robotsState');
  });
});

describe('SEO-INT-07 imports and safe submission', () => {
  it('registers external evidence rules with actionable Issue Center playbooks', () => {
    expect(RULE_BY_CODE.EXT_CANONICAL?.severity).toBe('HIGH');
    expect(playbookFor('EXT_CRAWL_FAILURE', 'technical').actions).toContain('INSPECT_URL');
    expect(playbookFor('EXT_INDEXING_MISMATCH', 'technical').actions).not.toContain('APPLY_AUTOFIX');
  });
  it('validates property scope, duplicates, aggregate provenance, and report date', () => {
    const parsed = parseOfficialIndexingCsv('Reason,Source,Pages\nExcluded,noindex,3\nIndexed,,4', { provider: 'GOOGLE_SEARCH_CONSOLE', propertyRef: 'sc-domain:nfrguide.com', reportDate: '2026-12-01' });
    expect(parsed.aggregate).toEqual({ Excluded: 3, Indexed: 4 }); expect(parsed.rows.every((row) => row.url === null)).toBe(true);
    expect(() => parseOfficialIndexingCsv('URL,Status\nhttps://evil.example/a,Indexed', { provider: 'GOOGLE_SEARCH_CONSOLE', propertyRef: 'sc-domain:nfrguide.com', reportDate: '2026-12-01' })).toThrow(/outside/);
    expect(() => parseOfficialIndexingCsv('URL,Status\nhttps://nfrguide.com/a,Indexed\nhttps://nfrguide.com/a,Indexed', { provider: 'GOOGLE_SEARCH_CONSOLE', propertyRef: 'sc-domain:nfrguide.com', reportDate: '2026-12-01' })).toThrow(/duplicate/);
  });

  it('blocks draft, noindex, sitemap-excluded and noncanonical candidates', () => {
    const base = { url: 'https://nfrguide.com/a/', publication: 'Public', indexing: 'permitted', sitemap: 'included', canonical: 'self' };
    expect(submissionIneligibility(base)).toBeNull();
    expect(submissionIneligibility({ ...base, publication: 'Unpublished' })).toMatch(/public/);
    expect(submissionIneligibility({ ...base, indexing: 'owner' })).toMatch(/permit/);
    expect(submissionIneligibility({ ...base, sitemap: 'excluded' })).toMatch(/sitemap/);
    expect(submissionIneligibility({ ...base, canonical: 'override' })).toMatch(/self-canonical/);
    expect(submissionConfirmationToken('actor', 'INDEXNOW', 'https://nfrguide.com', [base])).toHaveLength(64);
  });

  it('submits IndexNow only through an injected mock and treats acceptance as acceptance', async () => {
    const fetcher = vi.fn(async () => new Response('', { status: 202 }));
    const result = await submitIndexNow(['https://nfrguide.com/a/'], { siteUrl: 'https://nfrguide.com', key: 'test-key', keyLocation: 'https://nfrguide.com/indexnow-key.txt' }, fetcher as typeof fetch);
    expect(result).toEqual({ accepted: true, status: 202 });
    const calls = fetcher.mock.calls as unknown as Array<[string, RequestInit]>;
    const body = JSON.parse(String(calls[0][1]?.body)); expect(body).toMatchObject({ host: 'nfrguide.com', urlList: ['https://nfrguide.com/a/'] });
  });
});
