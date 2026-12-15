/**
 * SEO-OAUTH-FIX-01 — OAuth callback origin policy.
 *
 * WHY THIS EXISTS. In production the browser reaches Next through Cloudflare
 * and Nginx, and Next itself listens on `127.0.0.1:3000`. A route handler's
 * `request.url` is rebuilt from the inbound `Host` header, so behind that proxy
 * it is an *internal* URL (`http://localhost:3000/...`) and not the public URL
 * the user typed. Two bugs followed from treating it as the public URL:
 *
 *   1. The callback handler compared `new URL(request.url).origin` with the
 *      configured public callback origin. Those can never match behind a
 *      proxy, so every production callback was rejected as `oauth=invalid`
 *      before any state, PKCE or token work ran.
 *   2. Both the success and the failure redirect were built with
 *      `new URL(path, request.url)`, which sent the browser to
 *      `http://localhost:3000/admin/seo/...` — a dead address on the visitor's
 *      own machine (`ERR_CONNECTION_REFUSED`).
 *
 * THE POLICY. The request's own origin is never trusted and never compared:
 * an arbitrary `Host` or `X-Forwarded-Host` header is attacker-controlled, so
 * deriving a redirect target from it would be an open-redirect primitive. Every
 * redirect destination and the callback URI itself come from the configured
 * `SEARCH_OAUTH_BASE_URL` origin, which is also the value registered with the
 * provider and hashed into the OAuth attempt row.
 *
 * WHAT STILL AUTHENTICATES THE CALLBACK. Removing the origin comparison removes
 * nothing: it was never a security control, because a caller choosing their own
 * `Host` could satisfy it. The real controls are unchanged and all still run —
 * the admin session and `analytics.provider.manage` permission, the
 * state cookie digest (constant-time), the single-use attempt row bound to the
 * acting user with a ten-minute expiry, the `redirectUriHash` equality check
 * against the configured callback, and PKCE.
 */
import type { SearchProvider } from './capabilities';
import { OAUTH_CALLBACK_PATHS, oauthOrigin } from './setupReadiness';
import { oauthStateCookieMatches } from './oauthState';

/**
 * Every destination this flow can redirect to, as a closed set.
 *
 * SEO-OAUTH-FIX-01-R. Callers name a destination rather than passing a path
 * string, so no caller — and nothing derived from a request — can introduce a
 * path of its own. Open-redirect review reduces to reading this table.
 */
export type OAuthOutcome = 'connected' | 'invalid' | 'failed';
export type OAuthDestination = 'login' | OAuthOutcome;

const DESTINATION_PATHS: Record<OAuthDestination, string> = {
  login: '/admin/login/',
  connected: '/admin/seo/?tab=engines&oauth=connected',
  invalid: '/admin/seo/?tab=engines&oauth=invalid',
  failed: '/admin/seo/?tab=engines&oauth=failed',
};

/**
 * The exact callback URI registered with the provider, or `null` when
 * `SEARCH_OAUTH_BASE_URL` is absent or unparseable. Mirrors `oauthConfig` in
 * the service so the URI sent at initiation, the URI hashed onto the attempt
 * and the URI presented at token exchange are one string. It never carries a
 * trailing slash, so it matches the registered URI byte for byte however the
 * framework normalises the INBOUND request path.
 */
export function oauthCallbackUri(provider: SearchProvider, env: NodeJS.ProcessEnv = process.env): string | null {
  const origin = oauthOrigin(env);
  return origin ? `${origin}${OAUTH_CALLBACK_PATHS[provider]}` : null;
}

/**
 * The `Location` header value for a destination.
 *
 * With `SEARCH_OAUTH_BASE_URL` configured — every deployment that can run OAuth
 * at all — this is absolute on that trusted origin.
 *
 * SEO-OAUTH-FIX-01-R. With no origin configured it is the *relative* path. RFC
 * 7231 §7.1.2 permits a relative-reference and the browser resolves it against
 * the public URL it actually requested, so the fallback is same-origin by
 * construction. That retires the earlier fallback, which resolved the path
 * against `request.url` and could therefore echo a forged `Host` into
 * `Location`. The request's origin now has no path into a redirect destination
 * on any branch — authenticated, unauthenticated, rejected or failed.
 */
export function oauthRedirectLocation(destination: OAuthDestination, env: NodeJS.ProcessEnv = process.env): string {
  const path = DESTINATION_PATHS[destination];
  const origin = oauthOrigin(env);
  return origin ? new URL(path, origin).toString() : path;
}

/**
 * Allowlisted diagnostic codes.
 *
 * SEO-OAUTH-FIX-01-R replaced the logging of `error.message`, which could have
 * carried a Prisma query detail, a crypto internal or a provider URL into the
 * application log. Classification reads the error but emits only a member of
 * this union, so the log is a closed vocabulary that no exception text can
 * widen.
 */
export type OAuthFailureCode =
  | 'not-configured' | 'state-invalid' | 'state-replayed' | 'callback-mismatch'
  | 'token-exchange-rejected' | 'no-token-returned' | 'forbidden' | 'unexpected';

const FAILURE_PATTERNS: Array<[RegExp, OAuthFailureCode]> = [
  [/^OAuth state is invalid or expired\.$/, 'state-invalid'],
  [/^OAuth state has already been used\.$/, 'state-replayed'],
  [/^OAuth callback URI does not match the configured URI\.$/, 'callback-mismatch'],
  [/^OAuth token exchange failed \(\d{3}\)\.$/, 'token-exchange-rejected'],
  [/^OAuth provider returned no access token\.$/, 'no-token-returned'],
  [/ OAuth is not configured on the server\.$/, 'not-configured'],
];

export function oauthFailureCode(error: unknown): OAuthFailureCode {
  const code = typeof error === 'object' && error && 'code' in error ? (error as { code: unknown }).code : null;
  if (code === 'forbidden' || code === 'unauthenticated') return 'forbidden';
  const message = error instanceof Error ? error.message : '';
  for (const [pattern, failure] of FAILURE_PATTERNS) if (pattern.test(message)) return failure;
  // Anything unrecognised — a database error, a decryption failure, a network
  // fault — is reported as its category only. Its text never reaches the log.
  return 'unexpected';
}

/** Path equality that tolerates `trailingSlash: true` normalising the inbound path. */
const samePath = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

export type CallbackRejection = 'missing-parameters' | 'wrong-path' | 'state-mismatch';

/**
 * Validates an inbound callback *without* consulting the request's origin.
 *
 * The path check is defence in depth: it keeps the Google handler from
 * processing a Bing callback even if a redirect were ever misconfigured. It is
 * compared against the configured callback's path, not the request's authority.
 */
export function inspectOAuthCallback(input: {
  requestUrl: string;
  callbackUri: string;
  state: string | null;
  code: string | null;
  storedStateDigest: string | undefined;
}): CallbackRejection | null {
  if (!input.state || !input.code) return 'missing-parameters';
  if (!samePath(new URL(input.requestUrl).pathname, new URL(input.callbackUri).pathname)) return 'wrong-path';
  if (!oauthStateCookieMatches(input.state, input.storedStateDigest)) return 'state-mismatch';
  return null;
}
