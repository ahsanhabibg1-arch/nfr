import { NextResponse } from 'next/server';
import { getActor } from '@/lib/cms/guard';
import { completeSearchProviderOAuth } from '@/lib/cms/searchEngineIntelligenceService';
import { cookies } from 'next/headers';
import { oauthStateCookieMatches, oauthStateCookieName } from '@/lib/search-engines/oauthState';

export async function GET(request: Request) {
  const actor = await getActor(); const base = process.env.SEARCH_OAUTH_BASE_URL?.trim();
  if (!actor || !base) return NextResponse.redirect(new URL('/admin/login/', request.url));
  const url = new URL(request.url); const state = url.searchParams.get('state'); const code = url.searchParams.get('code');
  const callback = `${new URL(base).origin}/api/admin/search-engines/oauth/google/callback`;
  const jar = await cookies(); const cookieName = oauthStateCookieName('GOOGLE_SEARCH_CONSOLE'); const stored = jar.get(cookieName)?.value; jar.delete(cookieName);
  if (!state || !code || url.origin !== new URL(callback).origin || url.pathname !== new URL(callback).pathname || !oauthStateCookieMatches(state, stored)) return NextResponse.redirect(new URL('/admin/seo/?tab=engines&oauth=invalid', request.url));
  try { await completeSearchProviderOAuth(actor, 'GOOGLE_SEARCH_CONSOLE', { state, code, callback }); return NextResponse.redirect(new URL('/admin/seo/?tab=engines&oauth=connected', request.url)); }
  catch { return NextResponse.redirect(new URL('/admin/seo/?tab=engines&oauth=failed', request.url)); }
}
