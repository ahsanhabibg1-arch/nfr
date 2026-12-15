/**
 * SEO-OAUTH-FIX-01 — the one callback handler both providers run.
 *
 * Google and Bing previously had byte-identical copies of this logic in their
 * route files, so the production origin defect existed twice and a fix applied
 * to one would have silently left the other broken. The provider now differs
 * only by its enum value.
 */
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getActor } from '@/lib/cms/guard';
import { completeSearchProviderOAuth } from '@/lib/cms/searchEngineIntelligenceService';
import type { SearchProvider } from './capabilities';
import { oauthStateCookieName } from './oauthState';
import {
  inspectOAuthCallback, oauthCallbackUri, oauthFailureCode, oauthRedirectLocation,
  type OAuthDestination,
} from './oauthCallback';

/**
 * SEO-OAUTH-FIX-01-R. The response is constructed directly rather than through
 * `NextResponse.redirect`, which validates its argument as an absolute URL and
 * so cannot express the relative `Location` used when no public origin is
 * configured. Same type and same status, so the framework still applies the
 * outgoing cookie store — including the state-cookie deletion below — to it.
 * This is the pattern BLD-01 established in the Builder preview route.
 */
const redirect = (destination: OAuthDestination): NextResponse =>
  new NextResponse(null, { status: 307, headers: { Location: oauthRedirectLocation(destination) } });

export async function handleSearchOAuthCallback(provider: SearchProvider, request: Request): Promise<Response> {
  const actor = await getActor();
  const callback = oauthCallbackUri(provider);
  // Unauthenticated, or OAuth not configured on this deployment: there is
  // nothing to validate and nothing to log, since neither state says anything
  // about the request beyond what the admin already sees.
  if (!actor || !callback) return redirect('login');

  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');

  // Deleted before validation, so a rejected attempt cannot be replayed against
  // the same cookie.
  const jar = await cookies();
  const cookieName = oauthStateCookieName(provider);
  const stored = jar.get(cookieName)?.value;
  jar.delete(cookieName);

  const rejection = inspectOAuthCallback({ requestUrl: request.url, callbackUri: callback, state, code, storedStateDigest: stored });
  if (rejection) {
    // Allowlisted reason code only. Never the authorization code, the state
    // value, the cookie digest, a token or any credential material.
    console.warn(`[search-oauth] ${provider} callback rejected: ${rejection}`);
    return redirect('invalid');
  }

  try {
    await completeSearchProviderOAuth(actor, provider, { state: state!, code: code!, callback });
    return redirect('connected');
  } catch (error) {
    console.warn(`[search-oauth] ${provider} connection failed: ${oauthFailureCode(error)}`);
    return redirect('failed');
  }
}
