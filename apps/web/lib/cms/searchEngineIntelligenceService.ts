import 'server-only';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AnalyticsProvider } from '@prisma/client';
import { prisma } from '../db';
import { SITE_URL } from '../seo';
import { roleHasPermission } from '../auth/rbac';
import { audit, type Actor } from './guard';
import { ServiceError } from './articleService';
import { getSeoUrlInventory } from './seoService';
import { SEARCH_PROVIDER_CAPABILITIES, type SearchProvider } from '../search-engines/capabilities';
import { oauthCallbackUri } from '../search-engines/oauthCallback';
import { bingWebmasterAdapter, googleSearchConsoleAdapter, type InspectionEvidence, type SearchProviderAdapter, type SitemapDatum } from '../search-engines/adapters';
import { credentialAad, credentialEncryptionReady, decryptSecret, encryptSecret } from '../search-engines/credentialCrypto';
import { parseOfficialIndexingCsv } from '../search-engines/reportImport';
import { indexNowKeyLocation, submissionConfirmationToken, submissionIneligibility, submissionLifecycle, submitIndexNow, type SubmissionCandidate, type SubmissionProvider } from '../search-engines/submission';
import { mergeFindingDetail } from '../seo-intel/issueCenter';
import { conservativeQuotaPolicy, propertyQuotaScope, type QuotaOperation } from '../search-engines/quota';
import { oauthAttemptMatches } from '../search-engines/oauthState';
import { chunk, dedupePerformanceRows, runIsStale, startSyncBudget, PROVIDER_REQUEST_TIMEOUT_MS, SYNC_MAX_ROWS_PER_GRAIN, SYNC_MIN_PERSIST_MS, SYNC_MIN_PROVIDER_MS, type PerformanceRowInput, type SyncOutcome } from '../search-engines/syncBudget';
import { searchEngineSetup, type SearchEngineSetup } from '../search-engines/setupReadiness';

const SEARCH_PROVIDERS: SearchProvider[] = ['GOOGLE_SEARCH_CONSOLE', 'BING_WEBMASTER'];
const SUBMISSION_PENDING_REVIEW_MS = 10 * 60_000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const need = (actor: Actor, permission: Parameters<typeof roleHasPermission>[1]) => {
  if (!roleHasPermission(actor.roles, permission)) throw new ServiceError('forbidden', `Not permitted (${permission}).`);
};
/**
 * SEO-INT-10 §04 — the adapter is resolved per call, with an optional override.
 *
 * The override exists so the monitoring execution path can be verified end to
 * end against a MOCKED provider: production callers pass nothing and get the
 * real adapter, and there is no mutable module state a request could poison.
 * It is not a credential bypass — `accessToken` still has to produce a token.
 */
const providerAdapter = (provider: SearchProvider, override?: SearchProviderAdapter): SearchProviderAdapter =>
  override ?? (provider === 'GOOGLE_SEARCH_CONSOLE' ? googleSearchConsoleAdapter() : bingWebmasterAdapter());
const providerLabel = (provider: SearchProvider) => SEARCH_PROVIDER_CAPABILITIES[provider].label;

function retryAt(value: unknown): Date {
  const text = typeof value === 'string' ? value : '';
  const seconds = Number(text);
  const parsed = Number.isFinite(seconds) && seconds >= 0 ? Date.now() + seconds * 1000 : Date.parse(text);
  return new Date(Number.isFinite(parsed) ? parsed : Date.now() + 60_000);
}

export async function reserveProviderRequest(connectionId: string, provider: SearchProvider, propertyRef: string, operation: QuotaOperation) {
  const scope = propertyQuotaScope(provider, propertyRef, operation); const policy = conservativeQuotaPolicy(provider, operation); const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nfrguide:search-quota:${connectionId}:${scope}`}))`;
    const state = await tx.searchProviderQuotaState.findUnique({ where: { connectionId_scope: { connectionId, scope } } });
    if (state?.retryAfter && state.retryAfter > now) throw new ServiceError('validation', `Provider backoff is active until ${state.retryAfter.toISOString()}.`);
    if (!state || !state.resetAt || state.resetAt <= now) {
      await tx.searchProviderQuotaState.upsert({ where: { connectionId_scope: { connectionId, scope } }, create: { connectionId, provider: provider as AnalyticsProvider, scope, used: 1, limit: policy.limit, resetAt: new Date(now.getTime() + policy.windowMs) }, update: { used: 1, limit: policy.limit, resetAt: new Date(now.getTime() + policy.windowMs), retryAfter: null } }); return;
    }
    if (state.used >= policy.limit) throw new ServiceError('validation', `Conservative provider request budget is exhausted until ${state.resetAt.toISOString()}.`);
    await tx.searchProviderQuotaState.update({ where: { connectionId_scope: { connectionId, scope } }, data: { used: { increment: 1 }, limit: policy.limit } });
  });
}

async function recordProviderError(connectionId: string, provider: SearchProvider, propertyRef: string, operation: QuotaOperation, error: unknown) {
  const status = typeof error === 'object' && error && 'status' in error ? Number(error.status) : 0;
  const retryAfter = status === 429 && typeof error === 'object' && error && 'retryAfter' in error ? retryAt(error.retryAfter) : null;
  if (!retryAfter) return; const scope = propertyQuotaScope(provider, propertyRef, operation); const policy = conservativeQuotaPolicy(provider, operation);
  await prisma.searchProviderQuotaState.upsert({ where: { connectionId_scope: { connectionId, scope } }, create: { connectionId, provider: provider as AnalyticsProvider, scope, used: 1, limit: policy.limit, retryAfter }, update: { retryAfter } });
}

function validateDateRange(from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new ServiceError('validation', 'Use valid ISO dates.');
  const start = new Date(`${from}T00:00:00Z`); const end = new Date(`${to}T00:00:00Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end || end.getTime() - start.getTime() > 366 * 86400000) throw new ServiceError('validation', 'Date range must be ordered and no longer than 366 days.');
}

function oauthConfig(provider: SearchProvider) {
  const prefix = provider === 'GOOGLE_SEARCH_CONSOLE' ? 'GOOGLE_SEARCH_CONSOLE' : 'BING_WEBMASTER';
  const clientId = process.env[`${prefix}_CLIENT_ID`]?.trim();
  const clientSecret = process.env[`${prefix}_CLIENT_SECRET`]?.trim();
  const base = process.env.SEARCH_OAUTH_BASE_URL?.trim();
  if (!clientId || !clientSecret || !base || !credentialEncryptionReady()) throw new ServiceError('validation', `${providerLabel(provider)} OAuth is not configured on the server.`);
  // One definition of the callback URI, shared with the route handler, so the
  // URI registered with the provider, the URI hashed onto the attempt row and
  // the URI presented at token exchange can never drift apart.
  const callback = oauthCallbackUri(provider);
  if (!callback) throw new ServiceError('validation', `${providerLabel(provider)} OAuth is not configured on the server.`);
  return { clientId, clientSecret, callback };
}

export async function startSearchProviderOAuth(actor: Actor, provider: SearchProvider): Promise<{ authorizationUrl: string }> {
  need(actor, 'analytics.provider.manage');
  const config = oauthConfig(provider);
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const id = randomUUID();
  const encrypted = encryptSecret(verifier, credentialAad(provider, id, 'pkce'));
  await prisma.searchOAuthAttempt.create({ data: {
    id, provider: provider as AnalyticsProvider, stateHash: sha256(state), verifierCiphertext: encrypted.ciphertext,
    verifierNonce: encrypted.nonce, verifierTag: encrypted.tag, keyVersion: encrypted.keyVersion,
    redirectUriHash: sha256(config.callback), createdById: actor.id, expiresAt: new Date(Date.now() + 10 * 60_000),
  } });
  const params = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.callback, response_type: 'code', state, code_challenge: challenge, code_challenge_method: 'S256' });
  if (provider === 'GOOGLE_SEARCH_CONSOLE') {
    params.set('scope', SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.scope); params.set('access_type', 'offline'); params.set('prompt', 'consent');
    return { authorizationUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params}` };
  }
  params.set('scope', SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.scope);
  return { authorizationUrl: `https://www.bing.com/webmasters/oauth/authorize?${params}` };
}

async function exchangeCode(provider: SearchProvider, code: string, verifier: string, callback: string) {
  const config = oauthConfig(provider);
  if (config.callback !== callback) throw new ServiceError('validation', 'OAuth callback URI does not match the configured URI.');
  const body = new URLSearchParams({ code, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: callback, grant_type: 'authorization_code', code_verifier: verifier });
  const endpoint = provider === 'GOOGLE_SEARCH_CONSOLE' ? 'https://oauth2.googleapis.com/token' : 'https://www.bing.com/webmasters/oauth/token';
  // SEO-SYNC-FIX-01-R. This call does not go through the adapter's `json()`
  // helper, so it carried no timeout at all: an OAuth endpoint that accepted
  // the connection and went quiet would hold the request open indefinitely.
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, cache: 'no-store', signal: AbortSignal.timeout(PROVIDER_REQUEST_TIMEOUT_MS) });
  if (!response.ok) throw new ServiceError('validation', `OAuth token exchange failed (${response.status}).`);
  const token = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!token.access_token) throw new ServiceError('validation', 'OAuth provider returned no access token.');
  return { ...token, access_token: token.access_token };
}

export async function completeSearchProviderOAuth(actor: Actor, provider: SearchProvider, input: { state: string; code: string; callback: string }): Promise<void> {
  need(actor, 'analytics.provider.manage');
  const stateHash = sha256(input.state);
  const attempt = await prisma.searchOAuthAttempt.findUnique({ where: { stateHash } });
  if (!oauthAttemptMatches(attempt, { provider, actorId: actor.id, callbackHash: sha256(input.callback) })) throw new ServiceError('validation', 'OAuth state is invalid or expired.');
  const consumed = await prisma.searchOAuthAttempt.updateMany({ where: { id: attempt.id, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() } });
  if (consumed.count !== 1) throw new ServiceError('validation', 'OAuth state has already been used.');
  const verifier = decryptSecret({ ciphertext: attempt.verifierCiphertext, nonce: attempt.verifierNonce, tag: attempt.verifierTag, keyVersion: attempt.keyVersion }, credentialAad(provider, attempt.id, 'pkce'));
  const token = await exchangeCode(provider, input.code, verifier, input.callback);
  const connection = await prisma.analyticsProviderConnection.upsert({
    where: { provider: provider as AnalyticsProvider },
    create: { provider: provider as AnalyticsProvider, displayName: providerLabel(provider), status: 'CONNECTED', configuredById: actor.id, lastHealthAt: new Date(), authExpiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null },
    update: { status: 'CONNECTED', configuredById: actor.id, lastHealthAt: new Date(), authErrorCode: null, lastError: null, authExpiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null },
  });
  const existing = await prisma.searchProviderCredential.findUnique({ where: { connectionId: connection.id }, select: { refreshCiphertext: true, refreshNonce: true, refreshTag: true, keyVersion: true } });
  const access = encryptSecret(token.access_token, credentialAad(provider, connection.id, 'access'));
  const preservedRefresh = !token.refresh_token && existing?.refreshCiphertext && existing.refreshNonce && existing.refreshTag
    ? decryptSecret({ ciphertext: existing.refreshCiphertext, nonce: existing.refreshNonce, tag: existing.refreshTag, keyVersion: existing.keyVersion }, credentialAad(provider, connection.id, 'refresh')) : null;
  const refresh = token.refresh_token || preservedRefresh ? encryptSecret(token.refresh_token ?? preservedRefresh!, credentialAad(provider, connection.id, 'refresh')) : null;
  await prisma.searchProviderCredential.upsert({ where: { connectionId: connection.id }, create: {
    connectionId: connection.id, accessCiphertext: access.ciphertext, accessNonce: access.nonce, accessTag: access.tag,
    refreshCiphertext: refresh?.ciphertext, refreshNonce: refresh?.nonce, refreshTag: refresh?.tag, keyVersion: access.keyVersion,
    expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null,
  }, update: {
    accessCiphertext: access.ciphertext, accessNonce: access.nonce, accessTag: access.tag, keyVersion: access.keyVersion,
    ...(refresh ? { refreshCiphertext: refresh.ciphertext, refreshNonce: refresh.nonce, refreshTag: refresh.tag } : {}),
    expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null, refreshVersion: { increment: 1 },
  } });
  await audit(actor.id, 'search.provider.connect', 'search_provider', provider, 'OAuth connection established; credentials encrypted.');
}

async function accessToken(provider: SearchProvider): Promise<{ token: string; connection: { id: string; propertyRef: string | null } }> {
  const connection = await prisma.analyticsProviderConnection.findUnique({ where: { provider: provider as AnalyticsProvider }, select: { id: true, propertyRef: true, credential: true } });
  if (!connection?.credential) throw new ServiceError('validation', `${providerLabel(provider)} is not connected.`);
  const credential = connection.credential;
  if (credential.expiresAt && credential.expiresAt.getTime() <= Date.now() + 120_000) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nfrguide:search-token:${connection.id}`}))`;
      const fresh = await tx.searchProviderCredential.findUniqueOrThrow({ where: { connectionId: connection.id } });
      if (!fresh.expiresAt || fresh.expiresAt.getTime() > Date.now() + 120_000) return { token: decryptSecret({ ciphertext: fresh.accessCiphertext, nonce: fresh.accessNonce, tag: fresh.accessTag, keyVersion: fresh.keyVersion }, credentialAad(provider, connection.id, 'access')), connection: { id: connection.id, propertyRef: connection.propertyRef } };
      if (!fresh.refreshCiphertext || !fresh.refreshNonce || !fresh.refreshTag) throw new ServiceError('validation', 'OAuth access expired and no refresh token is available.');
      const refreshToken = decryptSecret({ ciphertext: fresh.refreshCiphertext, nonce: fresh.refreshNonce, tag: fresh.refreshTag, keyVersion: fresh.keyVersion }, credentialAad(provider, connection.id, 'refresh'));
      const config = oauthConfig(provider); const body = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
      const endpoint = provider === 'GOOGLE_SEARCH_CONSOLE' ? 'https://oauth2.googleapis.com/token' : 'https://www.bing.com/webmasters/oauth/token';
      // SEO-SYNC-FIX-01-R. The credential refresh runs INSIDE the
      // synchronization budget's measurement window, so an unbounded fetch here
      // was the one way the budget could be exceeded before any budget check
      // ran. Prisma's own transaction timeout bounded the transaction, not the
      // socket.
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, cache: 'no-store', signal: AbortSignal.timeout(PROVIDER_REQUEST_TIMEOUT_MS) });
      if (!response.ok) { await tx.analyticsProviderConnection.update({ where: { id: connection.id }, data: { status: 'ERROR', authErrorCode: `refresh_${response.status}`, lastError: 'Credential refresh failed.' } }); throw new ServiceError('validation', `Credential refresh failed (${response.status}).`); }
      const next = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!next.access_token) throw new ServiceError('validation', 'Credential refresh returned no access token.');
      const access = encryptSecret(next.access_token, credentialAad(provider, connection.id, 'access'));
      // Re-encrypt the preserved token under the active key as well. A provider
      // may omit a replacement refresh token, but this model deliberately keeps
      // one key version for the credential pair.
      const replacement = encryptSecret(next.refresh_token ?? refreshToken, credentialAad(provider, connection.id, 'refresh'));
      await tx.searchProviderCredential.update({ where: { connectionId: connection.id }, data: { accessCiphertext: access.ciphertext, accessNonce: access.nonce, accessTag: access.tag, keyVersion: access.keyVersion, expiresAt: next.expires_in ? new Date(Date.now() + next.expires_in * 1000) : null, refreshCiphertext: replacement.ciphertext, refreshNonce: replacement.nonce, refreshTag: replacement.tag, refreshVersion: { increment: 1 } } });
      await tx.analyticsProviderConnection.update({ where: { id: connection.id }, data: { status: 'CONNECTED', authExpiresAt: next.expires_in ? new Date(Date.now() + next.expires_in * 1000) : null, authErrorCode: null, lastError: null } });
      return { token: next.access_token, connection: { id: connection.id, propertyRef: connection.propertyRef } };
    }, { timeout: 20_000 });
  }
  return { token: decryptSecret({ ciphertext: credential.accessCiphertext, nonce: credential.accessNonce, tag: credential.accessTag, keyVersion: credential.keyVersion }, credentialAad(provider, connection.id, 'access')), connection: { id: connection.id, propertyRef: connection.propertyRef } };
}

export async function disconnectSearchProvider(actor: Actor, provider: SearchProvider): Promise<void> {
  need(actor, 'analytics.provider.manage');
  const row = await prisma.analyticsProviderConnection.findUnique({ where: { provider: provider as AnalyticsProvider }, select: { id: true } });
  if (!row) return;
  await prisma.$transaction([prisma.searchProviderCredential.deleteMany({ where: { connectionId: row.id } }), prisma.analyticsProviderConnection.update({ where: { id: row.id }, data: { status: 'NOT_CONNECTED', propertyRef: null, authExpiresAt: null, authErrorCode: null, lastError: null } })]);
  await audit(actor.id, 'search.provider.disconnect', 'search_provider', provider, 'Encrypted credentials removed.');
}

export async function discoverSearchProperties(actor: Actor, provider: SearchProvider) {
  need(actor, 'analytics.provider.manage'); const auth = await accessToken(provider);
  return providerAdapter(provider).discoverProperties(auth.token);
}
export async function selectSearchProperty(actor: Actor, provider: SearchProvider, propertyRef: string): Promise<void> {
  need(actor, 'analytics.provider.manage'); const properties = await discoverSearchProperties(actor, provider);
  if (!properties.some((p) => p.id === propertyRef && p.verified)) throw new ServiceError('validation', 'Select a verified property returned by the provider.');
  await prisma.analyticsProviderConnection.update({ where: { provider: provider as AnalyticsProvider }, data: { propertyRef, lastHealthAt: new Date(), status: 'CONNECTED' } });
  await audit(actor.id, 'search.provider.property', 'search_provider', provider, propertyRef);
}

async function upsertExternalFinding(actor: Actor, provider: SearchProvider, propertyRef: string, evidence: InspectionEvidence, ruleCode: string, message: string) {
  const definitions: Record<string, { title: string; severity: 'HIGH' | 'MEDIUM'; category: string; recommendation: string }> = {
    EXT_CANONICAL: { title: 'Unexpected search-engine canonical', severity: 'HIGH', category: 'technical', recommendation: 'Inspect the provider evidence and canonical signals; do not change the canonical automatically.' },
    EXT_CRAWL_FAILURE: { title: 'Confirmed provider crawl failure', severity: 'HIGH', category: 'technical', recommendation: 'Inspect the public URL response and provider details.' },
    EXT_INDEXING_MISMATCH: { title: 'Website policy and provider indexing mismatch', severity: 'MEDIUM', category: 'technical', recommendation: 'Review current website policy and fresh provider evidence.' },
  };
  const def = definitions[ruleCode]; if (!def) return;
  const rule = await prisma.seoRule.upsert({ where: { code: ruleCode }, create: { code: ruleCode, group: def.category, category: def.category, title: def.title, severity: def.severity, description: def.title, defaultKind: 'DEFECT' }, update: { title: def.title, severity: def.severity } });
  const fingerprint = sha256([ruleCode, provider, propertyRef, evidence.url].join('|'));
  const detail = { provider, propertyRef, inspectedAt: new Date().toISOString(), externalEvidence: true, verdict: evidence.verdict, coverageState: evidence.coverageState } as Prisma.InputJsonValue;
  const existing = await prisma.seoFinding.findUnique({ where: { fingerprint }, select: { id: true, status: true } });
  if (!existing) await prisma.seoFinding.create({ data: { ruleId: rule.id, ruleCode, fingerprint, severity: def.severity, category: def.category, entityType: 'route', entityId: evidence.url, affectedUrl: evidence.url, evidence: message, recommendation: def.recommendation, detail } });
  else await prisma.seoFinding.update({ where: { id: existing.id }, data: { evidence: message, detail, lastSeenAt: new Date(), ...(existing.status === 'RESOLVED' ? { status: 'REOPENED', resolvedAt: null, resolvedById: null, resolutionNote: null } : {}) } });
  await audit(actor.id, 'search.evidence.finding', 'seo_finding', existing?.id ?? fingerprint, `${provider}:${ruleCode}`);
}

export async function reconcileSitemapFinding(actor: Actor, provider: SearchProvider, propertyRef: string, item: SitemapDatum, observedAt: Date) {
  const ruleCode = 'EXT_SITEMAP_PROCESSING'; const fingerprint = sha256([ruleCode, provider, propertyRef, item.url].join('|'));
  const existing = await prisma.seoFinding.findUnique({ where: { fingerprint }, select: { id: true, status: true, detail: true } });
  const failedStatus = Boolean(item.status && /error|fail|could not|blocked|unreachable/i.test(item.status)); const hasError = (item.errors ?? 0) > 0 || failedStatus;
  const staleDays = Math.max(1, Math.min(365, Number(process.env.SEARCH_EVIDENCE_STALE_DAYS) || 30));
  const detail = { provider, propertyRef, sitemapUrl: item.url, status: item.status ?? null, errors: item.errors ?? null, warnings: item.warnings ?? null,
    observedAt: observedAt.toISOString(), externalEvidenceExpiresAt: new Date(observedAt.getTime() + staleDays * 86400000).toISOString(), externalEvidence: true,
    discoveryCountsAreNotIndexingConfirmation: true } as Prisma.InputJsonValue;
  if (hasError) {
    const rule = await prisma.seoRule.upsert({ where: { code: ruleCode }, create: { code: ruleCode, group: 'technical', category: 'technical', title: 'Provider-reported sitemap processing error', severity: 'HIGH', description: 'Fresh provider sitemap evidence reports a processing error.', defaultKind: 'DEFECT' }, update: { title: 'Provider-reported sitemap processing error', severity: 'HIGH' } });
    const evidence = `${providerLabel(provider)} reported ${item.errors ?? 'an unknown number of'} error(s)${item.status ? ` with status ${item.status}` : ''} for ${item.url} at ${observedAt.toISOString()}. Discovery/submission counts are not indexing confirmation.`;
    if (!existing) await prisma.seoFinding.create({ data: { ruleId: rule.id, ruleCode, fingerprint, severity: 'HIGH', category: 'technical', entityType: 'sitemap', entityId: `${provider}:${propertyRef}:${item.url}`, affectedUrl: item.url, evidence, recommendation: 'Open Search Engines, synchronize this provider, and verify the sitemap response before resolving.', detail } });
    else if (existing.status !== 'IGNORED') await prisma.seoFinding.update({ where: { id: existing.id }, data: { evidence, detail, lastSeenAt: observedAt, ...(existing.status === 'RESOLVED' ? { status: 'REOPENED', resolvedAt: null, resolvedById: null, resolutionNote: null } : {}) } });
    return;
  }
  if (existing && ['OPEN', 'IN_PROGRESS', 'REOPENED'].includes(existing.status)) {
    const at = observedAt.toISOString(); const resolvedDetail = mergeFindingDetail(existing.detail, detail, { append: { at, event: 'verified-resolved', by: actor.id, note: 'A targeted provider sitemap synchronization returned no processing error.' }, resolution: { mode: 'VERIFIED', at, by: actor.id, engineVersion: 'seo-int-07' } });
    await prisma.seoFinding.update({ where: { id: existing.id }, data: { status: 'RESOLVED', resolvedAt: observedAt, resolvedById: actor.id, resolutionNote: 'Verified by fresh provider sitemap synchronization.', detail: resolvedDetail as Prisma.InputJsonValue } });
  }
}

export async function inspectSearchUrls(actor: Actor, provider: SearchProvider, rawUrls: string[], options: { adapter?: SearchProviderAdapter } = {}) {
  need(actor, 'seo.audit.run'); const urls = [...new Set(rawUrls)].slice(0, 25);
  if (!urls.length || rawUrls.length > 25) throw new ServiceError('validation', 'Inspect between 1 and 25 distinct URLs.');
  const auth = await accessToken(provider); if (!auth.connection.propertyRef) throw new ServiceError('validation', 'Select a verified provider property first.');
  const property = auth.connection.propertyRef; const adapter = providerAdapter(provider, options.adapter);
  const allowed = new Map<string, Awaited<ReturnType<typeof getSeoUrlInventory>>['rows'][number]>();
  for (const raw of urls) {
    const resolved = new URL(raw, SITE_URL); const inventory = await getSeoUrlInventory(actor, { q: resolved.pathname, size: 100 });
    const exact = inventory.rows.find((row) => row.path === resolved.pathname); if (exact) allowed.set(new URL(exact.path, SITE_URL).href, exact);
  }
  const results: InspectionEvidence[] = [];
  for (const raw of urls) {
    const url = new URL(raw, SITE_URL).href; if (!allowed.has(url)) throw new ServiceError('validation', `URL is outside the current public inventory: ${url}`);
    let evidence: InspectionEvidence;
    try { await reserveProviderRequest(auth.connection.id, provider, property, 'url-inspection'); evidence = await adapter.inspectUrl(auth.token, property, url); }
    catch (error) { await recordProviderError(auth.connection.id, provider, property, 'url-inspection', error); throw error; }
    const inspectedAt = new Date(); const rawFingerprint = sha256(JSON.stringify(evidence));
    await prisma.searchUrlInspection.create({ data: { connectionId: auth.connection.id, provider: provider as AnalyticsProvider, propertyRef: property, inspectedUrl: url, verdict: evidence.verdict, coverageState: evidence.coverageState, robotsState: evidence.robotsState, indexingState: evidence.indexingState, pageFetchState: evidence.pageFetchState, lastCrawlAt: evidence.lastCrawlAt ? new Date(evidence.lastCrawlAt) : null, declaredCanonical: evidence.declaredCanonical, providerCanonical: evidence.providerCanonical, sitemaps: evidence.sitemaps as Prisma.InputJsonValue | undefined, referringUrls: evidence.referringUrls as Prisma.InputJsonValue | undefined, rawFingerprint, inspectedAt } });
    const own = allowed.get(url)!;
    if (evidence.providerCanonical && evidence.providerCanonical !== url && evidence.providerCanonical !== evidence.declaredCanonical) await upsertExternalFinding(actor, provider, property, evidence, 'EXT_CANONICAL', `${providerLabel(provider)} selected ${evidence.providerCanonical} instead of ${url}.`);
    if (evidence.pageFetchState && /fail|error|blocked/i.test(evidence.pageFetchState)) await upsertExternalFinding(actor, provider, property, evidence, 'EXT_CRAWL_FAILURE', `${providerLabel(provider)} reports page fetch state ${evidence.pageFetchState}.`);
    if (evidence.verdict === 'NOT_INDEXED' && own.indexing === 'permitted') await upsertExternalFinding(actor, provider, property, evidence, 'EXT_INDEXING_MISMATCH', `Website policy permits indexing, but ${providerLabel(provider)} currently reports not indexed (${evidence.coverageState ?? 'reason unavailable'}).`);
    results.push(evidence);
  }
  await prisma.analyticsProviderConnection.update({ where: { id: auth.connection.id }, data: { lastHealthAt: new Date(), lastSuccessAt: new Date(), lastSyncAt: new Date(), status: 'CONNECTED' } });
  return results;
}

/**
 * SEO-SYNC-FIX-01 — persist one chunk of performance rows in ONE statement.
 *
 * Replaces a per-row `prisma.searchPerformanceRow.upsert` loop. The semantics
 * are deliberately identical — insert, or update the same five fields on the
 * existing row — but 500 rows now cost one database round trip instead of 500.
 *
 * `ON CONFLICT` names the COLUMNS of the unique index rather than a constraint
 * name: Prisma implements `@@unique` as a unique index, which has no constraint
 * name to reference, and naming the columns keeps this independent of how the
 * index is spelled. Every value is a bound parameter, so no provider string is
 * ever interpolated into SQL.
 */
async function persistPerformanceChunk(
  rows: readonly PerformanceRowInput[],
  context: { connectionId: string; syncRunId: string; provider: SearchProvider; propertyRef: string; grain: string },
): Promise<number> {
  if (!rows.length) return 0;
  const values = rows.map((row) => Prisma.sql`(
    ${randomUUID()}, ${context.connectionId}, ${context.syncRunId},
    ${context.provider}::"AnalyticsProvider", ${context.propertyRef},
    ${`${row.day}T00:00:00Z`}::timestamptz::date, ${context.grain},
    ${row.query ?? ''}, ${row.page ?? ''}, ${row.country ?? ''}, ${row.device ?? ''},
    ${row.clicks}, ${row.impressions}, ${row.ctr ?? null}, ${row.position ?? null},
    NOW(), NOW()
  )`);
  await prisma.$executeRaw`
    INSERT INTO "SearchPerformanceRow" (
      "id","connectionId","syncRunId","provider","propertyRef","day","grain",
      "query","page","country","device","clicks","impressions","ctr","position",
      "createdAt","updatedAt"
    ) VALUES ${Prisma.join(values)}
    ON CONFLICT ("provider","propertyRef","day","grain","query","page","country","device")
    DO UPDATE SET
      "syncRunId"   = EXCLUDED."syncRunId",
      "clicks"      = EXCLUDED."clicks",
      "impressions" = EXCLUDED."impressions",
      "ctr"         = EXCLUDED."ctr",
      "position"    = EXCLUDED."position",
      "updatedAt"   = NOW()
  `;
  return rows.length;
}

/**
 * Gate 01-D test seam: the batched writer, reachable without a provider.
 *
 * Exported solely so the identical-input benchmark can drive the SAME code the
 * synchronization path runs, rather than a copy of it that could drift.
 */
export async function syncPerformanceRowsForBenchmark(
  rows: readonly PerformanceRowInput[],
  context: { connectionId: string; syncRunId: string; provider: SearchProvider; propertyRef: string; grain: string },
): Promise<number> {
  let count = 0;
  for (const batch of chunk(rows)) count += await persistPerformanceChunk(batch, context);
  return count;
}

/**
 * SEO-SYNC-FIX-01-R — how a run reports itself to the caller.
 *
 * `reused` is kept for the monitoring runner, which already reads it. `outcome`
 * is the field the workspace shows, because `reused: true` could not tell an
 * already-complete range apart from one another run is still working on.
 */
export interface SyncEvidenceResult {
  reused: boolean;
  rows: number;
  partial: boolean;
  outcome: SyncOutcome;
}

const reuseResult = (prior: { rowsIngested: number; partial: boolean; status: string }): SyncEvidenceResult => ({
  reused: true,
  rows: prior.rowsIngested,
  partial: prior.partial,
  // An ACTIVE run is never reported as a synchronization that happened.
  outcome: prior.status === 'running' ? 'in-progress' : prior.partial ? 'partial' : 'already-synchronized',
});

export async function syncSearchEvidence(actor: Actor, provider: SearchProvider, input: { from: string; to: string; grains: string[] }, options: {
  adapter?: SearchProviderAdapter;
  signal?: AbortSignal;
  /** Test seam: shorten the budget so deadline behaviour is assertable. */
  budgetMs?: number;
} = {}): Promise<SyncEvidenceResult> {
  need(actor, 'seo.audit.run');
  // SEO-SYNC-FIX-01-R. The clock starts BEFORE the first await, so the access
  // token refresh — a network call inside a transaction of its own — is inside
  // the budget instead of preceding it.
  const budget = startSyncBudget(Date.now(), options.budgetMs);
  const auth = await accessToken(provider); const property = auth.connection.propertyRef;
  if (!property) throw new ServiceError('validation', 'Select a verified provider property first.');
  validateDateRange(input.from, input.to);
  const grains = [...new Set(input.grains)].filter((g) => ['DATE', 'QUERY', 'PAGE', 'COUNTRY', 'DEVICE'].includes(g) && (provider === 'GOOGLE_SEARCH_CONSOLE' || !['COUNTRY', 'DEVICE'].includes(g))).slice(0, 5);
  const dedupeKey = sha256(JSON.stringify([provider, property, input.from, input.to, grains]));
  const prior = await prisma.analyticsSyncRun.findUnique({ where: { dedupeKey } });

  /*
    WHEN A PRIOR RUN RELEASES ITS CLAIM ON THIS RANGE.

    - `failed`                       always: a failure is meant to be retried.
    - `running` past the stale window the process that owned it is gone.
    - `completed` AND `partial`      SEO-SYNC-FIX-01-R. A bounded run held the
                                     dedupe key as a COMPLETED run, so every
                                     later attempt returned `reused: true` and
                                     the missing grains could never be
                                     collected. A partial run is by definition
                                     unfinished, so it must not block its own
                                     completion.

    A `completed` run that is NOT partial still blocks, which is the whole point
    of the dedupe key: an identical, exhaustive range is not re-requested.
  */
  const reclaimable = prior !== null && (
    prior.status === 'failed'
    || (prior.status === 'running' && runIsStale(prior.startedAt))
    || (prior.status === 'completed' && prior.partial)
  );
  if (prior && !reclaimable) return reuseResult(prior);
  if (prior && reclaimable) {
    // SEO-SYNC-FIX-01-R — compare-and-swap, not read-then-write.
    //
    // `status` and `startedAt` are in the WHERE, so of two retries racing to
    // reclaim the same abandoned run exactly one can succeed. The loser does
    // not create a second run: it re-reads the key and defers to the winner.
    const released = await prisma.analyticsSyncRun.updateMany({
      where: { id: prior.id, dedupeKey, status: prior.status, startedAt: prior.startedAt, partial: prior.partial },
      data: {
        dedupeKey: null,
        status: prior.status === 'running' ? 'failed' : prior.status,
        errorCategory: prior.status === 'running' ? 'abandoned' : prior.errorCategory,
        completedAt: prior.completedAt ?? new Date(),
      },
    });
    if (released.count !== 1) {
      const winner = await prisma.analyticsSyncRun.findUnique({ where: { dedupeKey } });
      if (winner) return reuseResult(winner);
    }
  }

  let run;
  try { run = await prisma.analyticsSyncRun.create({ data: { connectionId: auth.connection.id, provider: provider as AnalyticsProvider, status: 'running', syncKind: 'search-intelligence', dedupeKey } }); }
  catch (error) { const concurrent = await prisma.analyticsSyncRun.findUnique({ where: { dedupeKey } }); if (concurrent) return reuseResult(concurrent); throw error; }

  let count = 0; let requests = 0; let partial = false;
  /** Tightened per request, so no provider call outlives the budget. */
  const bounds = () => ({ signal: options.signal, timeoutMs: budget.providerTimeoutMs() });
  try {
    for (const grain of grains) {
      // Checked before EVERY provider request, not once per run.
      if (!budget.allows(SYNC_MIN_PROVIDER_MS)) { partial = true; break; }
      await reserveProviderRequest(auth.connection.id, provider, property, 'synchronization');
      const data = await providerAdapter(provider, options.adapter).fetchPerformance(auth.token, property, input.from, input.to, grain, bounds()); requests++;
      // Deduplicated because one INSERT cannot touch the same unique tuple
      // twice, then capped.
      const unique = dedupePerformanceRows(data);
      const accepted = unique.slice(0, SYNC_MAX_ROWS_PER_GRAIN);
      // SEO-SYNC-FIX-01-R. `>=`, not `>`. A response that exactly FILLS the
      // limit it was given is evidence of nothing beyond it, so it is reported
      // as possibly incomplete rather than presented as exhaustive.
      if (unique.length >= SYNC_MAX_ROWS_PER_GRAIN) partial = true;
      for (const batch of chunk(accepted)) {
        // Checked before every batch, so a slow database stops cleanly.
        if (!budget.allows(SYNC_MIN_PERSIST_MS)) { partial = true; break; }
        count += await persistPerformanceChunk(batch, { connectionId: auth.connection.id, syncRunId: run.id, provider, propertyRef: property, grain });
      }
    }

    // The sitemap pass is budgeted too: it is a provider request plus a
    // reconciliation write per sitemap, and it used to run unconditionally
    // after the grain loop however little time was left.
    let sitemaps: SitemapDatum[] = [];
    if (budget.allows(SYNC_MIN_PROVIDER_MS)) {
      await reserveProviderRequest(auth.connection.id, provider, property, 'synchronization');
      sitemaps = await providerAdapter(provider, options.adapter).fetchSitemaps(auth.token, property, bounds()); requests++;
      for (const item of sitemaps) {
        if (!budget.allows(SYNC_MIN_PERSIST_MS)) { partial = true; break; }
        const fingerprint = sha256(JSON.stringify(item)); const observedAt = new Date();
        await prisma.searchSitemapSnapshot.upsert({ where: { provider_propertyRef_sitemapUrl_fingerprint: { provider: provider as AnalyticsProvider, propertyRef: property, sitemapUrl: item.url, fingerprint } }, create: { connectionId: auth.connection.id, provider: provider as AnalyticsProvider, propertyRef: property, sitemapUrl: item.url, status: item.status, lastSubmittedAt: item.lastSubmittedAt ? new Date(item.lastSubmittedAt) : null, lastProcessedAt: item.lastProcessedAt ? new Date(item.lastProcessedAt) : null, errors: item.errors, warnings: item.warnings, discoveredUrls: item.discoveredUrls, submittedUrls: item.submittedUrls, indexedUrls: item.indexedUrls, fingerprint, observedAt }, update: {} });
        await reconcileSitemapFinding(actor, provider, property, item, observedAt);
      }
    } else { partial = true; }

    /*
      FENCED FINALISATION (SEO-SYNC-FIX-01-R).

      `status: 'running'` is in the WHERE. A worker that was declared abandoned
      and had its run reclaimed cannot come back and stamp that run
      `completed` — its own row is no longer `running`, so the update matches
      nothing and it reports `in-progress` instead of a false success. Without
      this fence the late worker overwrote the `abandoned` category with
      `completed`, which is precisely the misreporting this work set out to end.
      The connection's own timestamps are only touched by the worker that wins
      the fence.
    */
    const finalOutcome: SyncOutcome = partial ? 'partial' : 'completed';
    const won = await prisma.$transaction(async (tx) => {
      const fenced = await tx.analyticsSyncRun.updateMany({
        where: { id: run.id, status: 'running' },
        data: { status: 'completed', completedAt: new Date(), rowsIngested: count, requestsMade: requests, partial, summary: { sitemaps: sitemaps.length, grains, grainsRequested: grains.length, grainsFetched: requests > 0 ? Math.min(requests, grains.length) : 0, partial, outcome: finalOutcome, budgetMsRemaining: budget.remainingMs() } },
      });
      if (fenced.count !== 1) return false;
      await tx.analyticsProviderConnection.update({ where: { id: auth.connection.id }, data: { lastSyncAt: new Date(), lastSuccessAt: new Date(), status: 'CONNECTED' } });
      return true;
    });
    if (!won) return { reused: true, rows: count, partial, outcome: 'in-progress' };
    return { reused: false, rows: count, partial, outcome: finalOutcome };
  } catch (error) {
    await recordProviderError(auth.connection.id, provider, property, 'synchronization', error);
    // Fenced for the same reason, so a reclaimed run is not re-stamped either.
    await prisma.analyticsSyncRun.updateMany({ where: { id: run.id, status: 'running' }, data: { status: 'failed', completedAt: new Date(), rowsIngested: count, requestsMade: requests, partial: count > 0, errorCategory: typeof error === 'object' && error && 'status' in error ? `provider_${error.status}` : error instanceof Error ? error.name : 'provider_error' } });
    throw error;
  }
}

async function planSubmission(actor: Actor, provider: SubmissionProvider, rawUrls: string[]) {
  need(actor, 'seo.audit.run');
  const limit = provider === 'BING_WEBMASTER' ? 10 : 100; const unique = [...new Set(rawUrls)];
  if (!unique.length || unique.length > limit) throw new ServiceError('validation', `Choose between 1 and ${limit} distinct URLs.`);
  const siteOrigin = new URL(SITE_URL).origin; const candidates: SubmissionCandidate[] = [];
  for (const raw of unique) {
    const parsed = new URL(raw, SITE_URL);
    if (parsed.origin !== siteOrigin || parsed.search || parsed.hash) throw new ServiceError('validation', `Only clean URLs on ${siteOrigin} are allowed.`);
    const inventory = await getSeoUrlInventory(actor, { q: parsed.pathname, size: 100 }); const row = inventory.rows.find((item) => item.path === parsed.pathname);
    if (!row) throw new ServiceError('validation', `URL is outside the current inventory: ${parsed.href}`);
    candidates.push({ url: new URL(row.path, SITE_URL).href, publication: row.publication, indexing: row.indexing, sitemap: row.sitemap, canonical: row.canonical });
  }
  const propertyRef = provider === 'INDEXNOW' ? siteOrigin : (await prisma.analyticsProviderConnection.findUnique({ where: { provider: 'BING_WEBMASTER' }, select: { propertyRef: true } }))?.propertyRef;
  if (!propertyRef) throw new ServiceError('validation', 'Connect Bing and select a verified property first.');
  return { propertyRef, candidates, token: submissionConfirmationToken(actor.id, provider, propertyRef, candidates) };
}

export async function previewSearchSubmission(actor: Actor, provider: SubmissionProvider, urls: string[]) {
  const plan = await planSubmission(actor, provider, urls);
  return { token: plan.token, rows: plan.candidates.map((candidate) => ({ url: candidate.url, eligible: !submissionIneligibility(candidate), reason: submissionIneligibility(candidate) })) };
}

export async function applySearchSubmission(actor: Actor, provider: SubmissionProvider, urls: string[], confirmationToken: string) {
  const plan = await planSubmission(actor, provider, urls); const reason = plan.candidates.map(submissionIneligibility).find(Boolean);
  if (reason) throw new ServiceError('validation', reason); if (confirmationToken !== plan.token) throw new ServiceError('validation', 'Submission changed or was not explicitly confirmed. Preview again.');
  const requestHash = sha256(JSON.stringify([provider, plan.propertyRef, plan.candidates.map((row) => row.url)])); const idempotencyKey = sha256(`${requestHash}:${confirmationToken}`);
  const prior = await prisma.searchSubmissionAttempt.findUnique({ where: { idempotencyKey } });
  if (prior) { const lifecycle = submissionLifecycle(prior.status, prior.submittedAt, new Date(), SUBMISSION_PENDING_REVIEW_MS); return { accepted: prior.status === 'accepted', status: prior.responseCode ?? 0, message: lifecycle.needsManualReview ? 'The provider outcome is unknown. Review it manually; it will not be retried.' : prior.responseDetail ?? 'The identical confirmed submission was already recorded.', reused: true, uncertain: lifecycle.needsManualReview }; }
  let connection: { id: string } | null = null; let perform: () => Promise<{ accepted: boolean; status: number }>;
  if (provider === 'BING_WEBMASTER') {
    const auth = await accessToken('BING_WEBMASTER'); connection = { id: auth.connection.id };
    const submit = providerAdapter('BING_WEBMASTER').submitUrls; if (!submit) throw new ServiceError('validation', 'Bing URL submission is unavailable.');
    perform = async () => {
      try { await reserveProviderRequest(auth.connection.id, 'BING_WEBMASTER', plan.propertyRef, 'submission'); return await submit(auth.token, plan.propertyRef, plan.candidates.map((row) => row.url)); }
      catch (error) { await recordProviderError(auth.connection.id, 'BING_WEBMASTER', plan.propertyRef, 'submission', error); throw error; }
    };
  } else {
    const key = process.env.INDEXNOW_KEY?.trim(); if (!key) throw new ServiceError('validation', 'IndexNow is not configured on the server.');
    perform = () => submitIndexNow(plan.candidates.map((row) => row.url), { siteUrl: SITE_URL, key, keyLocation: indexNowKeyLocation(SITE_URL) });
  }
  let attempt;
  try { attempt = await prisma.searchSubmissionAttempt.create({ data: { connectionId: connection?.id, provider: provider as AnalyticsProvider, propertyRef: plan.propertyRef, method: provider === 'INDEXNOW' ? 'INDEXNOW' : 'BING_SUBMIT_URL_BATCH', urls: plan.candidates.map((row) => row.url), requestHash, idempotencyKey, status: 'pending', responseDetail: 'Reserved by one application instance; external request has not completed.', confirmedById: actor.id } }); }
  catch (error) { const concurrent = await prisma.searchSubmissionAttempt.findUnique({ where: { idempotencyKey } }); if (concurrent) return { accepted: concurrent.status === 'accepted', status: concurrent.responseCode ?? 0, message: concurrent.responseDetail ?? 'An identical submission is already in progress.', reused: true }; throw error; }
  let result: { accepted: boolean; status: number };
  try { result = await perform(); }
  catch (error) { const notSent = error instanceof ServiceError; await prisma.searchSubmissionAttempt.update({ where: { id: attempt.id }, data: { status: notSent ? 'not_sent' : 'uncertain', responseDetail: notSent ? 'The local safety check refused the request before provider submission.' : 'The request outcome is unknown. Review the provider dashboard; do not blindly retry.' } }); throw error; }
  const responseDetail = result.accepted ? 'Provider accepted the submission request; indexing is not confirmed.' : 'Provider did not accept the submission request.';
  attempt = await prisma.searchSubmissionAttempt.update({ where: { id: attempt.id }, data: { status: result.accepted ? 'accepted' : 'rejected', responseCode: result.status, responseDetail } });
  await audit(actor.id, 'search.url.submit', 'search_submission', attempt.id, `${provider}:${plan.candidates.length}:${attempt.status}`);
  return { accepted: result.accepted, status: result.status, message: attempt.responseDetail };
}

export async function acknowledgeUncertainSubmission(actor: Actor, id: string, note: string) {
  need(actor, 'seo.audit.run'); const row = await prisma.searchSubmissionAttempt.findUnique({ where: { id } });
  if (!row) throw new ServiceError('not_found', 'Submission attempt not found.');
  const abandoned = row.status === 'pending' && row.submittedAt.getTime() <= Date.now() - SUBMISSION_PENDING_REVIEW_MS;
  if (!abandoned && row.status !== 'uncertain') throw new ServiceError('validation', 'Only uncertain or abandoned submissions require manual review.');
  const cleanNote = note.trim().slice(0, 500); if (!cleanNote) throw new ServiceError('validation', 'Record what was checked in the provider dashboard.');
  await prisma.searchSubmissionAttempt.update({ where: { id }, data: { status: 'reviewed_uncertain', responseDetail: `Manual review recorded; provider outcome remains unconfirmed. ${cleanNote}` } });
  await audit(actor.id, 'search.submission.manual_review', 'search_submission', id, 'Uncertain provider outcome reviewed; no retry performed.');
}

export async function importOfficialSearchReport(actor: Actor, input: { provider: SearchProvider; reportDate: string; originalName: string; csv: string }) {
  need(actor, 'seo.finding.manage'); const connection = await prisma.analyticsProviderConnection.findUnique({ where: { provider: input.provider as AnalyticsProvider } });
  if (!connection?.propertyRef) throw new ServiceError('validation', 'Connect the provider and select a verified property first.');
  const parsed = parseOfficialIndexingCsv(input.csv, { provider: input.provider, propertyRef: connection.propertyRef, reportDate: input.reportDate });
  const report = await prisma.searchReportImport.create({ data: { connectionId: connection.id, provider: input.provider as AnalyticsProvider, propertyRef: connection.propertyRef, reportType: parsed.format, reportDate: new Date(`${parsed.reportDate}T00:00:00Z`), originalName: input.originalName.slice(0, 255), fileHash: parsed.fileHash, importedById: actor.id, aggregate: { mode: parsed.mode, counts: parsed.aggregate }, rowCount: parsed.rows.length, rows: { create: parsed.rows.map((row) => ({ url: row.url, status: row.status, reason: row.reason, count: row.count, rowFingerprint: row.fingerprint })) } } });
  await audit(actor.id, 'search.report.import', 'search_report_import', report.id, `${input.provider}:${parsed.format}:${parsed.rows.length} rows`); return { id: report.id, rows: parsed.rows.length, aggregate: parsed.aggregate, format: parsed.format, mode: parsed.mode };
}

export async function getSearchEnginesWorkspace(actor: Actor) {
  need(actor, 'seo.audit.view');
  const [connections, inspections, performance, breakdowns, sitemaps, syncRuns, imports, submissions, quotaStates, inventory] = await Promise.all([
    prisma.analyticsProviderConnection.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, select: { id: true, provider: true, displayName: true, status: true, propertyRef: true, lastSyncAt: true, lastSuccessAt: true, lastHealthAt: true, authExpiresAt: true, authErrorCode: true, lastError: true, _count: { select: { inspections: true } } } }),
    prisma.searchUrlInspection.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { inspectedAt: 'desc' }, distinct: ['provider', 'propertyRef', 'inspectedUrl'], take: 500 }),
    prisma.searchPerformanceRow.findMany({ where: { grain: 'DATE', provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { day: 'desc' }, take: 180 }),
    prisma.searchPerformanceRow.findMany({ where: { grain: { in: ['QUERY', 'PAGE', 'COUNTRY', 'DEVICE'] }, provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: [{ impressions: 'desc' }, { day: 'desc' }], take: 1000 }),
    prisma.searchSitemapSnapshot.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { observedAt: 'desc' }, distinct: ['provider', 'propertyRef', 'sitemapUrl'], take: 50 }),
    prisma.analyticsSyncRun.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { startedAt: 'desc' }, take: 20, select: { id: true, provider: true, syncKind: true, status: true, startedAt: true, completedAt: true, rowsIngested: true, requestsMade: true, partial: true, errorCategory: true } }),
    prisma.searchReportImport.findMany({ orderBy: { importedAt: 'desc' }, take: 10, select: { id: true, provider: true, propertyRef: true, reportType: true, reportDate: true, originalName: true, importedAt: true, rowCount: true, aggregate: true } }),
    prisma.searchSubmissionAttempt.findMany({ orderBy: { submittedAt: 'desc' }, take: 20, select: { id: true, provider: true, method: true, status: true, responseCode: true, responseDetail: true, submittedAt: true, urls: true } }),
    prisma.searchProviderQuotaState.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, select: { provider: true, scope: true, used: true, retryAfter: true, resetAt: true, updatedAt: true } }),
    getSeoUrlInventory(actor, { size: 25 }),
  ]);
  const selectedProperty = new Map(connections.map((row) => [row.provider, row.propertyRef]));
  const selectedInspections = inspections.filter((row) => row.propertyRef === selectedProperty.get(row.provider));
  const staleDays = Math.max(1, Math.min(365, Number(process.env.SEARCH_EVIDENCE_STALE_DAYS) || 30)); const freshAfter = Date.now() - staleDays * 86400000;
  const byProvider = SEARCH_PROVIDERS.map((provider) => {
    const connection = connections.find((c) => c.provider === provider); const allEvidence = selectedInspections.filter((i) => i.provider === provider); const evidence = allEvidence.filter((i) => i.inspectedAt.getTime() >= freshAfter);
    const inspectedUrls = new Set(evidence.map((i) => i.inspectedUrl));
    return { provider, ...SEARCH_PROVIDER_CAPABILITIES[provider], connection: connection ? { status: connection.status, propertyRef: connection.propertyRef, lastSyncAt: connection.lastSyncAt?.toISOString() ?? null, lastSuccessAt: connection.lastSuccessAt?.toISOString() ?? null, lastHealthAt: connection.lastHealthAt?.toISOString() ?? null, authExpiresAt: connection.authExpiresAt?.toISOString() ?? null, error: connection.lastError, authErrorCode: connection.authErrorCode, inspectionCount: inspectedUrls.size } : { status: 'NOT_CONNECTED', propertyRef: null, lastSyncAt: null, lastSuccessAt: null, lastHealthAt: null, authExpiresAt: null, error: null, authErrorCode: null, inspectionCount: 0 }, indexed: evidence.filter((i) => i.verdict === 'INDEXED').length, notIndexed: evidence.filter((i) => i.verdict === 'NOT_INDEXED').length, staleEvidence: allEvidence.length - evidence.length, unknown: Math.max(0, inventory.total - inspectedUrls.size), denominator: inventory.total };
  });
  const breakdownMap = new Map<string, { provider: AnalyticsProvider; day: string; grain: string; label: string; clicks: number; impressions: number; weightedPosition: number; positionWeight: number }>();
  for (const row of breakdowns.filter((item) => item.propertyRef === selectedProperty.get(item.provider))) {
    const label = row.query || row.page || row.country || row.device; const key = `${row.provider}\u0000${row.grain}\u0000${label}`;
    const current = breakdownMap.get(key) ?? { provider: row.provider, day: row.day.toISOString().slice(0, 10), grain: row.grain, label, clicks: 0, impressions: 0, weightedPosition: 0, positionWeight: 0 };
    current.clicks += row.clicks; current.impressions += row.impressions; if (row.position != null && row.impressions > 0) { current.weightedPosition += row.position * row.impressions; current.positionWeight += row.impressions; }
    if (row.day.toISOString().slice(0, 10) > current.day) current.day = row.day.toISOString().slice(0, 10); breakdownMap.set(key, current);
  }
  const aggregatedBreakdowns = [...breakdownMap.values()].map((row) => ({ provider: row.provider, day: row.day, grain: row.grain, label: row.label, clicks: row.clicks, impressions: row.impressions, ctr: row.impressions ? row.clicks / row.impressions : null, position: row.positionWeight ? row.weightedPosition / row.positionWeight : null })).sort((a, b) => b.impressions - a.impressions);
  return {
    providers: byProvider,
    latestInspections: selectedInspections.slice(0, 50).map((i) => ({ id: i.id, provider: i.provider, propertyRef: i.propertyRef, url: i.inspectedUrl, verdict: i.verdict, coverageState: i.coverageState, lastCrawlAt: i.lastCrawlAt?.toISOString() ?? null, robotsState: i.robotsState, indexingState: i.indexingState, pageFetchState: i.pageFetchState, declaredCanonical: i.declaredCanonical, providerCanonical: i.providerCanonical, inspectedAt: i.inspectedAt.toISOString(), stale: i.inspectedAt.getTime() < freshAfter, source: i.source })),
    performance: performance.filter((p) => p.propertyRef === selectedProperty.get(p.provider)).map((p) => ({ provider: p.provider, day: p.day.toISOString().slice(0, 10), clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position })),
    breakdowns: aggregatedBreakdowns,
    sitemaps: sitemaps.filter((s) => s.propertyRef === selectedProperty.get(s.provider)).map((s) => ({ id: s.id, provider: s.provider, url: s.sitemapUrl, status: s.status, lastProcessedAt: s.lastProcessedAt?.toISOString() ?? null, errors: s.errors, warnings: s.warnings, discoveredUrls: s.discoveredUrls, submittedUrls: s.submittedUrls, indexedUrls: s.indexedUrls, observedAt: s.observedAt.toISOString() })),
    syncRuns: syncRuns.map((r) => ({ ...r, startedAt: r.startedAt.toISOString(), completedAt: r.completedAt?.toISOString() ?? null })),
    imports: imports.map((i) => ({ ...i, reportDate: i.reportDate.toISOString().slice(0, 10), importedAt: i.importedAt.toISOString() })),
    submissions: submissions.map((s) => { const lifecycle = submissionLifecycle(s.status, s.submittedAt, new Date(), SUBMISSION_PENDING_REVIEW_MS); return { ...s, status: lifecycle.displayStatus, needsManualReview: lifecycle.needsManualReview, submittedAt: s.submittedAt.toISOString(), urlCount: Array.isArray(s.urls) ? s.urls.length : 0, urls: undefined }; }),
    quotaStates: quotaStates.map((q) => ({ ...q, retryAfter: q.retryAfter?.toISOString() ?? null, resetAt: q.resetAt?.toISOString() ?? null, updatedAt: q.updatedAt.toISOString() })),
    credentialEncryptionReady: credentialEncryptionReady(), setup: searchEngineSetup(process.env, SITE_URL), population: { label: 'Current URL Inventory', total: inventory.total, evidenceStaleAfterDays: staleDays },
  };
}

export type SearchEnginesWorkspace = Awaited<ReturnType<typeof getSearchEnginesWorkspace>>;

/**
 * SEO-INT-07 — the configuration report on its own, for the Settings tab.
 *
 * Deliberately does no provider I/O and reads no credential rows: it reports
 * only which server variables are PRESENT, so the Settings tab can explain a
 * disabled Connect button without the cost of the whole engines workspace.
 */
export async function getSearchEngineSetup(actor: Actor): Promise<SearchEngineSetup> {
  need(actor, 'seo.audit.view');
  return searchEngineSetup(process.env, SITE_URL);
}
