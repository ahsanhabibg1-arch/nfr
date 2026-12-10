import { describe, expect, it } from 'vitest';
import { indexNowKeyWellFormed, oauthOrigin, OAUTH_CALLBACK_PATHS, searchEngineSetup } from '../lib/search-engines/setupReadiness';

const KEY = `v1:${Buffer.alloc(32, 9).toString('base64')}`;
const SITE = 'https://www.nfrguide.com';

/** Only the variables the report is about; nothing inherited from the shell. */
const env = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({ NODE_ENV: 'test', ...overrides });

const item = (e: NodeJS.ProcessEnv, key: string) => {
  const found = searchEngineSetup(e, SITE).items.find((row) => row.key === key);
  if (!found) throw new Error(`Unknown setup item ${key}`);
  return found;
};

describe('SEO-INT-07 connection configuration readiness', () => {
  it('reports nothing ready, and no value, when the server is unconfigured', () => {
    const setup = searchEngineSetup(env(), SITE);
    expect(setup.allReady).toBe(false);
    expect(setup.items.every((row) => !row.ready)).toBe(true);
    // Every reported variable is a NAME with a boolean — never a value.
    for (const row of setup.items) {
      for (const variable of row.variables) {
        expect(variable.present).toBe(false);
        expect(variable.name).toMatch(/^[A-Z0-9_]+$/);
      }
    }
    expect(setup.callbacks.every((row) => row.url === null)).toBe(true);
  });

  it('never serializes a credential, key or secret value', () => {
    const configured = env({
      SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'v1',
      SEARCH_CREDENTIAL_MASTER_KEYS: KEY,
      SEARCH_OAUTH_BASE_URL: SITE,
      GOOGLE_SEARCH_CONSOLE_CLIENT_ID: 'google-client-id-value',
      GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET: 'google-client-secret-value',
      BING_WEBMASTER_CLIENT_ID: 'bing-client-id-value',
      BING_WEBMASTER_CLIENT_SECRET: 'bing-client-secret-value',
      INDEXNOW_KEY: 'indexnow-key-value',
    });
    const serialized = JSON.stringify(searchEngineSetup(configured, SITE));
    for (const secret of ['google-client-id-value', 'google-client-secret-value', 'bing-client-id-value', 'bing-client-secret-value', 'indexnow-key-value', KEY.split(':')[1]]) {
      expect(serialized).not.toContain(secret);
    }
    expect(searchEngineSetup(configured, SITE).allReady).toBe(true);
  });

  it('keeps a provider unready while the shared encryption key ring is missing', () => {
    const noEncryption = env({
      SEARCH_OAUTH_BASE_URL: SITE,
      GOOGLE_SEARCH_CONSOLE_CLIENT_ID: 'id',
      GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET: 'secret',
    });
    // Its own two variables are present, yet connecting would still fail closed.
    expect(item(noEncryption, 'google').variables.every((v) => v.present)).toBe(true);
    expect(item(noEncryption, 'google').ready).toBe(false);
    expect(item(noEncryption, 'encryption').ready).toBe(false);
  });

  it('derives the exact redirect URIs from the configured origin only', () => {
    const setup = searchEngineSetup(env({ SEARCH_OAUTH_BASE_URL: 'http://localhost:3000/admin/seo/' }), SITE);
    const google = setup.callbacks.find((row) => row.provider === 'GOOGLE_SEARCH_CONSOLE');
    const bing = setup.callbacks.find((row) => row.provider === 'BING_WEBMASTER');
    expect(google?.url).toBe(`http://localhost:3000${OAUTH_CALLBACK_PATHS.GOOGLE_SEARCH_CONSOLE}`);
    expect(bing?.url).toBe(`http://localhost:3000${OAUTH_CALLBACK_PATHS.BING_WEBMASTER}`);
    expect(oauthOrigin(env({ SEARCH_OAUTH_BASE_URL: 'not-a-url' }))).toBeNull();
    expect(item(env({ SEARCH_OAUTH_BASE_URL: 'not-a-url' }), 'oauthBaseUrl').ready).toBe(false);
  });

  it('holds IndexNow unready for a malformed key and independent of OAuth', () => {
    expect(indexNowKeyWellFormed(env({ INDEXNOW_KEY: 'short' }))).toBe(false);
    expect(indexNowKeyWellFormed(env({ INDEXNOW_KEY: 'has space value' }))).toBe(false);
    expect(indexNowKeyWellFormed(env({ INDEXNOW_KEY: 'valid_key-1234' }))).toBe(true);
    // No OAuth configuration at all, yet IndexNow alone is ready.
    const setup = searchEngineSetup(env({ INDEXNOW_KEY: 'valid_key-1234' }), SITE);
    expect(setup.items.find((row) => row.key === 'indexnow')?.ready).toBe(true);
    expect(setup.allReady).toBe(false);
    expect(setup.indexNowKeyFileUrl).toBe(`${SITE}/indexnow-key.txt`);
  });
});
