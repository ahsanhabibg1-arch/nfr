import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  inspectOAuthCallback,
  oauthCallbackUri,
  oauthFailureCode,
  oauthRedirectLocation,
} from '../lib/search-engines/oauthCallback';
import { oauthStateDigest } from '../lib/search-engines/oauthState';

/**
 * The route files are three lines each; the behaviour under test lives in the
 * shared handler, so only the three boundaries it touches are mocked.
 */
const hoisted = vi.hoisted(() => ({
  actor: null as { id: string; roles: string[] } | null,
  jar: { get: (_name: string) => undefined as { value: string } | undefined, delete: (_name: string) => {} },
  complete: (..._args: unknown[]): Promise<void> => Promise.resolve(),
}));
vi.mock('@/lib/cms/guard', () => ({ getActor: () => Promise.resolve(hoisted.actor) }));
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve(hoisted.jar) }));
vi.mock('@/lib/cms/searchEngineIntelligenceService', () => ({
  completeSearchProviderOAuth: (...args: unknown[]) => hoisted.complete(...args),
}));

/**
 * SEO-OAUTH-FIX-01 — production OAuth behind Cloudflare + Nginx.
 *
 * Production reaches Next on `127.0.0.1:3000`, so a route handler's
 * `request.url` is an internal URL. These tests pin the two defects that caused
 * `oauth=invalid` and a redirect to `http://localhost:3000`: the request origin
 * must never be compared, and must never become a redirect destination.
 */

const PUBLIC = 'https://nfrguide.com';
const GOOGLE_PATH = '/api/admin/search-engines/oauth/google/callback';
const BING_PATH = '/api/admin/search-engines/oauth/bing/callback';
/** What Next actually sees behind the proxy: the internal upstream authority. */
const internalUrl = (path: string, query = '?state=s&code=c') => `http://localhost:3000${path}${query}`;

const prodEnv = { SEARCH_OAUTH_BASE_URL: PUBLIC } as unknown as NodeJS.ProcessEnv;
const devEnv = { SEARCH_OAUTH_BASE_URL: 'http://localhost:3000' } as unknown as NodeJS.ProcessEnv;

describe('SEO-OAUTH-FIX-01 callback URI derivation', () => {
  it('derives the exact registered URI from the configured origin, for both providers', () => {
    expect(oauthCallbackUri('GOOGLE_SEARCH_CONSOLE', prodEnv)).toBe(`${PUBLIC}${GOOGLE_PATH}`);
    expect(oauthCallbackUri('BING_WEBMASTER', prodEnv)).toBe(`${PUBLIC}${BING_PATH}`);
  });

  it('ignores any path on the configured base, keeping the registered URI exact', () => {
    expect(oauthCallbackUri('GOOGLE_SEARCH_CONSOLE', { SEARCH_OAUTH_BASE_URL: `${PUBLIC}/admin/seo/` } as unknown as NodeJS.ProcessEnv))
      .toBe(`${PUBLIC}${GOOGLE_PATH}`);
  });

  it('is null when unconfigured or unparseable, rather than guessing an origin', () => {
    for (const value of [undefined, '', '   ', 'not-a-url']) {
      expect(oauthCallbackUri('GOOGLE_SEARCH_CONSOLE', { SEARCH_OAUTH_BASE_URL: value } as unknown as NodeJS.ProcessEnv)).toBeNull();
    }
  });
});

describe('SEO-OAUTH-FIX-01 redirect destinations', () => {
  it('sends production success and failure redirects to the configured public origin', () => {
    for (const outcome of ['connected', 'invalid', 'failed'] as const) {
      const target = new URL(oauthRedirectLocation(outcome, prodEnv));
      expect(target.origin).toBe(PUBLIC);
      expect(target.pathname).toBe('/admin/seo/');
      expect(target.searchParams.get('tab')).toBe('engines');
      expect(target.searchParams.get('oauth')).toBe(outcome);
      expect(target.toString()).not.toContain('localhost');
    }
    expect(oauthRedirectLocation('login', prodEnv)).toBe(`${PUBLIC}/admin/login/`);
  });

  it('keeps local development working, where the configured origin is localhost', () => {
    expect(oauthRedirectLocation('connected', devEnv)).toBe('http://localhost:3000/admin/seo/?tab=engines&oauth=connected');
  });

  it('SEO-OAUTH-FIX-01-R: emits a same-origin RELATIVE path when no origin is configured', () => {
    // The unconfigured fallback no longer consults the request at all, so no
    // forged Host can reach Location even on this branch.
    for (const destination of ['login', 'connected', 'invalid', 'failed'] as const) {
      const location = oauthRedirectLocation(destination, {} as unknown as NodeJS.ProcessEnv);
      expect(location.startsWith('/')).toBe(true);
      expect(location.startsWith('//')).toBe(false);
      expect(location).not.toMatch(/^[a-z][a-z0-9+.-]*:/i);
      expect(location).not.toMatch(/[\r\n]/);
    }
  });

  it('SEO-OAUTH-FIX-01-R: no destination can leave the site or split the header', () => {
    for (const env of [prodEnv, devEnv, {} as unknown as NodeJS.ProcessEnv]) {
      for (const destination of ['login', 'connected', 'invalid', 'failed'] as const) {
        const location = oauthRedirectLocation(destination, env);
        expect(location).not.toMatch(/[\r\n]/);
        expect(location).not.toContain('//evil');
        expect(location.includes('://') ? new URL(location).origin : PUBLIC).toBe(new URL(oauthRedirectLocation('login', env), PUBLIC).origin);
      }
    }
  });
});

describe('SEO-OAUTH-FIX-01-R allowlisted failure codes', () => {
  class ServiceErrorLike extends Error { constructor(readonly code: string, message: string) { super(message); } }

  it('classifies every known service failure to its own code', () => {
    expect(oauthFailureCode(new ServiceErrorLike('validation', 'OAuth state is invalid or expired.'))).toBe('state-invalid');
    expect(oauthFailureCode(new ServiceErrorLike('validation', 'OAuth state has already been used.'))).toBe('state-replayed');
    expect(oauthFailureCode(new ServiceErrorLike('validation', 'OAuth callback URI does not match the configured URI.'))).toBe('callback-mismatch');
    expect(oauthFailureCode(new ServiceErrorLike('validation', 'OAuth token exchange failed (400).'))).toBe('token-exchange-rejected');
    expect(oauthFailureCode(new ServiceErrorLike('validation', 'OAuth provider returned no access token.'))).toBe('no-token-returned');
    expect(oauthFailureCode(new ServiceErrorLike('validation', 'Google Search Console OAuth is not configured on the server.'))).toBe('not-configured');
    expect(oauthFailureCode(new ServiceErrorLike('forbidden', 'forbidden'))).toBe('forbidden');
  });

  it('reduces an unrecognised error to a category, never its text', () => {
    const leaky = [
      new Error('Invalid `prisma.searchOAuthAttempt.findUnique()` invocation: stateHash = "7f3a..."'),
      new Error('error:1C800064:Provider routines::bad decrypt'),
      new TypeError('fetch failed'),
      new Error('ya29.a0AfB_byC-REAL-LOOKING-TOKEN'),
      'not-an-error',
      null,
    ];
    for (const error of leaky) expect(oauthFailureCode(error)).toBe('unexpected');
  });

  it('only ever returns a member of the closed vocabulary', () => {
    const allowed = ['not-configured', 'state-invalid', 'state-replayed', 'callback-mismatch', 'token-exchange-rejected', 'no-token-returned', 'forbidden', 'unexpected'];
    const probes: unknown[] = [new Error('anything at all'), new ServiceErrorLike('validation', 'OAuth token exchange failed (503).'), {}, undefined, 42];
    for (const probe of probes) expect(allowed).toContain(oauthFailureCode(probe));
  });
});

describe('SEO-OAUTH-FIX-01 callback validation', () => {
  const stored = oauthStateDigest('state-value');
  const valid = {
    requestUrl: internalUrl(GOOGLE_PATH, '?state=state-value&code=auth-code'),
    callbackUri: `${PUBLIC}${GOOGLE_PATH}`,
    state: 'state-value',
    code: 'auth-code',
    storedStateDigest: stored,
  };

  it('accepts a production callback whose request origin is the internal upstream', () => {
    expect(inspectOAuthCallback(valid)).toBeNull();
  });

  it('accepts the same callback in local development', () => {
    expect(inspectOAuthCallback({ ...valid, callbackUri: `http://localhost:3000${GOOGLE_PATH}` })).toBeNull();
  });

  it('tolerates trailingSlash normalisation of the inbound path', () => {
    expect(inspectOAuthCallback({ ...valid, requestUrl: internalUrl(`${GOOGLE_PATH}/`, '?state=state-value&code=auth-code') })).toBeNull();
  });

  it('rejects a missing state or code', () => {
    expect(inspectOAuthCallback({ ...valid, state: null })).toBe('missing-parameters');
    expect(inspectOAuthCallback({ ...valid, code: null })).toBe('missing-parameters');
  });

  it('rejects a callback delivered to the other provider path', () => {
    expect(inspectOAuthCallback({ ...valid, requestUrl: internalUrl(BING_PATH, '?state=state-value&code=auth-code') })).toBe('wrong-path');
  });

  it('rejects a state with no session cookie, a wrong cookie, or a malformed cookie', () => {
    expect(inspectOAuthCallback({ ...valid, storedStateDigest: undefined })).toBe('state-mismatch');
    expect(inspectOAuthCallback({ ...valid, storedStateDigest: oauthStateDigest('other-state') })).toBe('state-mismatch');
    expect(inspectOAuthCallback({ ...valid, storedStateDigest: 'not-a-digest' })).toBe('state-mismatch');
    expect(inspectOAuthCallback({ ...valid, state: 'forged-state' })).toBe('state-mismatch');
  });

  it('does not let a hostile host satisfy validation in place of the state cookie', () => {
    expect(inspectOAuthCallback({
      ...valid,
      requestUrl: `https://evil.example${GOOGLE_PATH}?state=state-value&code=auth-code`,
      storedStateDigest: undefined,
    })).toBe('state-mismatch');
  });
});

describe('SEO-OAUTH-FIX-01 route handlers', () => {
  const actor = { id: 'admin-1', roles: ['administrator'] };
  const complete = vi.fn<(...args: unknown[]) => Promise<void>>();
  const jar = { get: vi.fn<(name: string) => { value: string } | undefined>(), delete: vi.fn<(name: string) => void>() };

  const ORIGINAL = process.env.SEARCH_OAUTH_BASE_URL;
  beforeEach(() => {
    process.env.SEARCH_OAUTH_BASE_URL = PUBLIC;
    hoisted.actor = actor; hoisted.jar = jar; hoisted.complete = complete;
    complete.mockReset(); jar.get.mockReset(); jar.delete.mockReset();
    jar.get.mockReturnValue({ value: oauthStateDigest('state-value') });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.SEARCH_OAUTH_BASE_URL;
    else process.env.SEARCH_OAUTH_BASE_URL = ORIGINAL;
    vi.restoreAllMocks();
  });

  const call = async (provider: 'google' | 'bing', query = '?state=state-value&code=auth-code') => {
    const { GET } = provider === 'google'
      ? await import('../app/api/admin/search-engines/oauth/google/callback/route')
      : await import('../app/api/admin/search-engines/oauth/bing/callback/route');
    return GET(new Request(internalUrl(provider === 'google' ? GOOGLE_PATH : BING_PATH, query)));
  };

  it.each([
    ['google', 'GOOGLE_SEARCH_CONSOLE', GOOGLE_PATH],
    ['bing', 'BING_WEBMASTER', BING_PATH],
  ] as const)('%s: completes behind the proxy and returns to the public origin', async (route, provider, path) => {
    complete.mockResolvedValue(undefined);
    const res = await call(route);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(`${PUBLIC}/admin/seo/?tab=engines&oauth=connected`);
    expect(complete).toHaveBeenCalledWith(actor, provider, { state: 'state-value', code: 'auth-code', callback: `${PUBLIC}${path}` });
    expect(jar.delete).toHaveBeenCalledOnce();
  });

  it.each(['google', 'bing'] as const)('%s: rejects a state/session mismatch to the public origin', async (route) => {
    jar.get.mockReturnValue({ value: oauthStateDigest('a-different-state') });
    const res = await call(route);
    expect(res.headers.get('location')).toBe(`${PUBLIC}/admin/seo/?tab=engines&oauth=invalid`);
    expect(complete).not.toHaveBeenCalled();
  });

  it('reports an exchange failure as oauth=failed on the public origin', async () => {
    complete.mockRejectedValue(new Error('OAuth token exchange failed (400).'));
    const res = await call('google');
    expect(res.headers.get('location')).toBe(`${PUBLIC}/admin/seo/?tab=engines&oauth=failed`);
  });

  it('sends an unauthenticated callback to the public login page, not localhost', async () => {
    hoisted.actor = null;
    const res = await call('google');
    expect(res.headers.get('location')).toBe(`${PUBLIC}/admin/login/`);
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([
    ['google', 'GOOGLE_SEARCH_CONSOLE', GOOGLE_PATH],
    ['bing', 'BING_WEBMASTER', BING_PATH],
  ] as const)('%s: exchanges the EXACT registered URI even when the inbound path was slash-normalised', async (route, provider, path) => {
    // trailingSlash: true 308s the registered no-slash callback to a slashed
    // path. The URI handed to the token exchange must still be the registered
    // one, or Google rejects the exchange with redirect_uri_mismatch.
    complete.mockResolvedValue(undefined);
    const { GET } = route === 'google'
      ? await import('../app/api/admin/search-engines/oauth/google/callback/route')
      : await import('../app/api/admin/search-engines/oauth/bing/callback/route');
    const res = await GET(new Request(internalUrl(`${path}/`, '?state=state-value&code=auth-code')));
    expect(res.headers.get('location')).toBe(`${PUBLIC}/admin/seo/?tab=engines&oauth=connected`);
    expect(complete).toHaveBeenCalledWith(actor, provider, expect.objectContaining({ callback: `${PUBLIC}${path}` }));
    expect(complete.mock.calls[0][2]).toMatchObject({ callback: expect.not.stringMatching(/callback\/$/) });
  });

  it.each([
    ['Host', 'evil.example'],
    ['X-Forwarded-Host', 'evil.example'],
    ['X-Forwarded-Proto', 'http'],
  ])('ignores a manipulated %s header on every branch', async (header, value) => {
    const { GET } = await import('../app/api/admin/search-engines/oauth/google/callback/route');
    const headers = { [header]: value };
    complete.mockResolvedValue(undefined);
    const ok = await GET(new Request(internalUrl(GOOGLE_PATH, '?state=state-value&code=auth-code'), { headers }));
    expect(ok.headers.get('location')).toBe(`${PUBLIC}/admin/seo/?tab=engines&oauth=connected`);
    jar.get.mockReturnValue(undefined);
    const rejected = await GET(new Request(internalUrl(GOOGLE_PATH, '?state=state-value&code=auth-code'), { headers }));
    expect(rejected.headers.get('location')).toBe(`${PUBLIC}/admin/seo/?tab=engines&oauth=invalid`);
    hoisted.actor = null;
    const anonymous = await GET(new Request(internalUrl(GOOGLE_PATH), { headers }));
    expect(anonymous.headers.get('location')).toBe(`${PUBLIC}/admin/login/`);
    for (const res of [ok, rejected, anonymous]) expect(res.headers.get('location')).not.toContain('evil.example');
  });

  it('SEO-OAUTH-FIX-01-R: logs an allowlisted code, never a raw exception message', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    complete.mockRejectedValue(new Error('Invalid `prisma.searchOAuthAttempt.findUnique()` invocation: stateHash = "7f3a" token=ya29.SECRET'));
    const res = await call('google', '?state=state-value&code=auth-code');
    expect(res.headers.get('location')).toBe(`${PUBLIC}/admin/seo/?tab=engines&oauth=failed`);
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toBe('[search-oauth] GOOGLE_SEARCH_CONSOLE connection failed: unexpected');
    expect(logged).not.toContain('prisma');
    expect(logged).not.toContain('ya29');
    expect(logged).not.toContain('7f3a');
  });

  it('logs no authorization code, state value or cookie digest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    jar.get.mockReturnValue(undefined);
    await call('google', '?state=super-secret-state&code=super-secret-code');
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('state-mismatch');
    expect(logged).not.toContain('super-secret-code');
    expect(logged).not.toContain('super-secret-state');
  });
});
