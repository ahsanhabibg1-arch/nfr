import 'server-only';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AnalyticsProvider } from '@prisma/client';
import { prisma } from '../db';
import { log } from '../logger';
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
import { chunk, dedupePerformanceRows, observedDayRange, runIsStale, snapshotRefreshDue, startSyncBudget, PROVIDER_REQUEST_TIMEOUT_MS, SYNC_MAX_ROWS_PER_GRAIN, SYNC_MIN_PERSIST_MS, SYNC_MIN_PROVIDER_MS, SYNC_SNAPSHOT_REFRESH_MS, type GrainCoverage, type PerformanceRowInput, type SyncBudget, type SyncOutcome, type SyncWindowMode } from '../search-engines/syncBudget';
import { searchEngineSetup, type SearchEngineSetup } from '../search-engines/setupReadiness';
import { accountIndexing, partitionError } from '../search-engines/indexingAccounting';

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
/** A2 — the provider's declared capabilities, including whether it can answer with a verdict at all. */
const capabilityFor = (provider: SearchProvider) => SEARCH_PROVIDER_CAPABILITIES[provider];

function retryAt(value: unknown): Date {
  const text = typeof value === 'string' ? value : '';
  const seconds = Number(text);
  const parsed = Number.isFinite(seconds) && seconds >= 0 ? Date.now() + seconds * 1000 : Date.parse(text);
  return new Date(Number.isFinite(parsed) ? parsed : Date.now() + 60_000);
}

/**
 * NFR-FINAL-01.02 / Workstream B — why a request was refused, as a token.
 *
 * THE DEFECT THIS REPLACES. Both refusals below were raised as a bare
 * `ServiceError`, and the failure path recorded `error.name` as the run's
 * `errorCategory`. `ServiceError` never sets `name`, so it inherited
 * `Error.prototype.name` and every budget refusal was filed as the category
 * `"Error"`. `syncFailureReason` had no branch for that and fell through to
 * "The run failed. See Synchronization History for the recorded category" —
 * which named a category of `Error`, said nothing about which budget had been
 * reached, and discarded the reset instant the application had just computed.
 *
 * The operator's reasonable reading was that Google had rejected them. These
 * two causes are now distinct, and each carries the instant it clears.
 *
 *  - `internal_budget`  — THIS APPLICATION's conservative self-imposed cap.
 *                         Nothing was sent to the provider.
 *  - `provider_backoff` — a real provider 429 recorded earlier; the provider
 *                         itself asked us to wait.
 */
export type BudgetRefusal = { category: 'internal_budget' | 'provider_backoff'; resetAt: string };

const budgetRefusal = (category: BudgetRefusal['category'], resetAt: Date, message: string) =>
  new ServiceError('validation', message, { budget: { category, resetAt: resetAt.toISOString() } satisfies BudgetRefusal });

/** Reads the refusal token back off a thrown error, if it carries one. */
export function budgetRefusalOf(error: unknown): BudgetRefusal | null {
  if (!(error instanceof ServiceError)) return null;
  const details = error.details as { budget?: BudgetRefusal } | undefined;
  return details?.budget ?? null;
}

export async function reserveProviderRequest(connectionId: string, provider: SearchProvider, propertyRef: string, operation: QuotaOperation) {
  const scope = propertyQuotaScope(provider, propertyRef, operation); const policy = conservativeQuotaPolicy(provider, operation); const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nfrguide:search-quota:${connectionId}:${scope}`}))`;
    const state = await tx.searchProviderQuotaState.findUnique({ where: { connectionId_scope: { connectionId, scope } } });
    if (state?.retryAfter && state.retryAfter > now) throw budgetRefusal('provider_backoff', state.retryAfter, `The provider asked us to wait until ${state.retryAfter.toISOString()} after rate-limiting an earlier request.`);
    if (!state || !state.resetAt || state.resetAt <= now) {
      await tx.searchProviderQuotaState.upsert({ where: { connectionId_scope: { connectionId, scope } }, create: { connectionId, provider: provider as AnalyticsProvider, scope, used: 1, limit: policy.limit, resetAt: new Date(now.getTime() + policy.windowMs) }, update: { used: 1, limit: policy.limit, resetAt: new Date(now.getTime() + policy.windowMs), retryAfter: null } }); return;
    }
    if (state.used >= policy.limit) throw budgetRefusal('internal_budget', state.resetAt, `This application's own conservative request budget for ${operation} (${policy.limit} per ${Math.round(policy.windowMs / 60_000)} minutes) is used up. It is not the provider's quota, and no request was sent. The budget resets at ${state.resetAt.toISOString()}.`);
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

/**
 * SEO-SYNC-FIX-02 — token acquisition inside a synchronization budget.
 *
 * WHAT CHANGED AND WHY. `exchangeCode` and this refresh were time-boxed in
 * 78402cc, but to the flat `PROVIDER_REQUEST_TIMEOUT_MS` constant, and the
 * `SyncBudget` was never passed in at all: the refresh therefore ran for up to
 * 20 s regardless of how little of the run's 45 s remained, and the Prisma
 * transaction waited up to its own hard-coded 20 s on top. With the current
 * constants that cannot overrun the budget by arithmetic alone (20 < 45 - 5),
 * but nothing enforced it, and lowering `SYNC_BUDGET_MS` or passing a short
 * `budgetMs` test seam would have spent the finalisation reserve on a token.
 *
 * `budget` is optional so the CONNECT path — `completeSearchProviderOAuth`,
 * which has no run and no deadline — keeps its standalone behaviour unchanged.
 *
 * HONEST SCOPE. This bounds what is STARTED and the socket, exactly as the rest
 * of the budget does. It cannot cancel a database statement already in flight,
 * so it is not a hard wall-clock guarantee; see the note on `SyncBudget`.
 */
async function accessToken(provider: SearchProvider, budget?: SyncBudget): Promise<{ token: string; connection: { id: string; propertyRef: string | null } }> {
  const connection = await prisma.analyticsProviderConnection.findUnique({ where: { provider: provider as AnalyticsProvider }, select: { id: true, propertyRef: true, credential: true } });
  if (!connection?.credential) throw new ServiceError('validation', `${providerLabel(provider)} is not connected.`);
  const credential = connection.credential;
  if (credential.expiresAt && credential.expiresAt.getTime() <= Date.now() + 120_000) {
    // A refresh is a provider request. If there is not enough usable budget to
    // start one, no new work begins and the run fails cleanly instead of
    // starting a call it cannot afford to finish.
    if (budget && !budget.allows(SYNC_MIN_PROVIDER_MS)) {
      throw new ServiceError('validation', 'Not enough synchronization budget remains to refresh provider credentials. Retry; the run was stopped before contacting the provider.');
    }
    // Both bounds come from the budget that is left AFTER the finalisation
    // reserve, because `usableMs()` already holds the reserve back.
    const transactionTimeoutMs = Math.max(1_000, Math.min(20_000, budget ? budget.usableMs() : 20_000));
    return prisma.$transaction(async (tx) => {
      /*
        SEO-SYNC-FIX-02-R / RV-06 — bound the LOCK WAIT, then re-measure.

        Two gaps were open here. First, `pg_advisory_xact_lock` waited without
        limit: when a concurrent worker already held this connection's token
        lock, this transaction blocked for as long as that refresh took, and the
        wait was invisible to the budget. Second, the fetch timeout was computed
        BEFORE `$transaction` was entered, so it did not account for the
        connection-pool acquisition or that lock wait — after a 10 s block the
        refresh still carried the generous timeout measured at t=0 and could run
        straight through the finalisation reserve.

        So the wait is now capped by the usable budget via `lock_timeout` (a
        PostgreSQL-enforced bound that raises `55P03` rather than hanging), and
        every bound used after it is recomputed from the budget at that moment.

        HONEST SCOPE — `lock_timeout` bounds ACQUISITION only. A statement
        already in flight cannot be cancelled from here, so this reduces the
        overrun to the longest single in-flight operation; it is not a hard
        wall-clock guarantee, and nothing below claims one.
      */
      if (budget) {
        const lockWaitMs = Math.max(1, Math.min(budget.usableMs(), transactionTimeoutMs));
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${Math.ceil(lockWaitMs)}ms'`);
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`nfrguide:search-token:${connection.id}`}))`;
      /*
        Re-checked AFTER the lock, not before it. The affordability test above
        ran before the pool wait and the lock wait; this one is the one that
        decides whether a provider request may still start, and it sees the time
        those waits actually cost.
      */
      if (budget && !budget.allows(SYNC_MIN_PROVIDER_MS)) {
        throw new ServiceError('validation', 'Not enough synchronization budget remains to refresh provider credentials. Retry; the run was stopped before contacting the provider.');
      }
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
      //
      // SEO-SYNC-FIX-02-R / RV-06 — measured HERE, immediately before the
      // request, so the lock wait, the credential read and the decryption are
      // all already paid for. `providerTimeoutMs()` is derived from
      // `usableMs()`, which holds the finalisation reserve back, so this
      // request cannot knowingly be given time the reserve needs.
      const tokenTimeoutMs = Math.max(1, budget ? budget.providerTimeoutMs() : PROVIDER_REQUEST_TIMEOUT_MS);
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, cache: 'no-store', signal: AbortSignal.timeout(tokenTimeoutMs) });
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
      /*
        SEO-SYNC-FIX-02-R / RV-06 — `maxWait` bounds ACQUISITION, `timeout`
        bounds execution. Only `timeout` was set, so waiting for a connection
        from the pool used Prisma's own default and was invisible to the budget.
        Both are now derived from the budget left after the finalisation
        reserve, so neither waiting for a transaction nor running one can
        knowingly spend the reserve.
      */
    }, { timeout: transactionTimeoutMs, maxWait: Math.max(1, Math.min(2_000, transactionTimeoutMs)) });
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

/**
 * SEO-SYNC-FIX-02 — `db` is the client the caller's ownership check holds.
 *
 * Defaulting to `prisma` keeps every existing call site valid. The
 * synchronization path now passes its fenced transaction instead, so a finding
 * raised or resolved from provider sitemap evidence is committed in the SAME
 * transaction that proved the run still owns its dedupe key.
 */
export async function reconcileSitemapFinding(actor: Actor, provider: SearchProvider, propertyRef: string, item: SitemapDatum, observedAt: Date, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const ruleCode = 'EXT_SITEMAP_PROCESSING'; const fingerprint = sha256([ruleCode, provider, propertyRef, item.url].join('|'));
  const existing = await db.seoFinding.findUnique({ where: { fingerprint }, select: { id: true, status: true, detail: true } });
  const failedStatus = Boolean(item.status && /error|fail|could not|blocked|unreachable/i.test(item.status)); const hasError = (item.errors ?? 0) > 0 || failedStatus;
  const staleDays = Math.max(1, Math.min(365, Number(process.env.SEARCH_EVIDENCE_STALE_DAYS) || 30));
  const detail = { provider, propertyRef, sitemapUrl: item.url, status: item.status ?? null, errors: item.errors ?? null, warnings: item.warnings ?? null,
    observedAt: observedAt.toISOString(), externalEvidenceExpiresAt: new Date(observedAt.getTime() + staleDays * 86400000).toISOString(), externalEvidence: true,
    discoveryCountsAreNotIndexingConfirmation: true } as Prisma.InputJsonValue;
  if (hasError) {
    const rule = await db.seoRule.upsert({ where: { code: ruleCode }, create: { code: ruleCode, group: 'technical', category: 'technical', title: 'Provider-reported sitemap processing error', severity: 'HIGH', description: 'Fresh provider sitemap evidence reports a processing error.', defaultKind: 'DEFECT' }, update: { title: 'Provider-reported sitemap processing error', severity: 'HIGH' } });
    const evidence = `${providerLabel(provider)} reported ${item.errors ?? 'an unknown number of'} error(s)${item.status ? ` with status ${item.status}` : ''} for ${item.url} at ${observedAt.toISOString()}. Discovery/submission counts are not indexing confirmation.`;
    if (!existing) await db.seoFinding.create({ data: { ruleId: rule.id, ruleCode, fingerprint, severity: 'HIGH', category: 'technical', entityType: 'sitemap', entityId: `${provider}:${propertyRef}:${item.url}`, affectedUrl: item.url, evidence, recommendation: 'Open Search Engines, synchronize this provider, and verify the sitemap response before resolving.', detail } });
    else if (existing.status !== 'IGNORED') await db.seoFinding.update({ where: { id: existing.id }, data: { evidence, detail, lastSeenAt: observedAt, ...(existing.status === 'RESOLVED' ? { status: 'REOPENED', resolvedAt: null, resolvedById: null, resolutionNote: null } : {}) } });
    return;
  }
  if (existing && ['OPEN', 'IN_PROGRESS', 'REOPENED'].includes(existing.status)) {
    const at = observedAt.toISOString(); const resolvedDetail = mergeFindingDetail(existing.detail, detail, { append: { at, event: 'verified-resolved', by: actor.id, note: 'A targeted provider sitemap synchronization returned no processing error.' }, resolution: { mode: 'VERIFIED', at, by: actor.id, engineVersion: 'seo-int-07' } });
    await db.seoFinding.update({ where: { id: existing.id }, data: { status: 'RESOLVED', resolvedAt: observedAt, resolvedById: actor.id, resolutionNote: 'Verified by fresh provider sitemap synchronization.', detail: resolvedDetail as Prisma.InputJsonValue } });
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
  /*
    SEO-SYNC-FIX-02-R / RV-01 — URL inspection proves CONNECTIVITY, not sync.

    This used to stamp `lastSuccessAt` and `lastSyncAt` as well. Both are read
    as synchronization facts — `SearchEnginesWorkspace` prints `lastSuccessAt`
    as "Last successful sync" and `seoService` exports it under that name — so a
    single URL inspection made a provider whose every performance read was
    failing with HTTP 405 display a recent successful sync. That is the exact
    misreport this programme exists to end, so inspection now touches only the
    health clock.
  */
  await prisma.analyticsProviderConnection.update({ where: { id: auth.connection.id }, data: { lastHealthAt: new Date(), status: 'CONNECTED' } });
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
 *
 * SEO-SYNC-FIX-02-R / RV-04 — `day` is cast DIRECTLY to `date`.
 *
 * It used to be cast as `('<day>T00:00:00Z')::timestamptz::date`, which is not
 * timezone-stable: `::timestamptz` fixes an instant, and `::date` then renders
 * that instant in the SESSION's TimeZone. Proven against PostgreSQL — with
 * `TimeZone='America/Chicago'`, `'2026-12-01T00:00:00Z'::timestamptz::date`
 * is 2026-11-30, so every reporting day shifted back one. It never showed
 * locally because this database's TimeZone is `Asia/Dhaka`, east of UTC, where
 * the instant stays on the same day; a production database or pooler set to a
 * US timezone would have corrupted the calendar-day identity of every row.
 *
 * `'2026-12-01'::date` carries no instant and no zone, so it is the same day in
 * every session. `row.day` is already a validated `YYYY-MM-DD` from `isoDay` or
 * `msAjaxDay` and the column is `@db.Date`, so the value stays date-only end to
 * end: a provider REPORTING DAY LABEL, never a UTC timestamp.
 */
async function persistPerformanceChunk(
  rows: readonly PerformanceRowInput[],
  context: { connectionId: string; syncRunId: string; provider: SearchProvider; propertyRef: string; grain: string },
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<number> {
  if (!rows.length) return 0;
  const values = rows.map((row) => Prisma.sql`(
    ${randomUUID()}, ${context.connectionId}, ${context.syncRunId},
    ${context.provider}::"AnalyticsProvider", ${context.propertyRef},
    ${row.day}::date, ${context.grain},
    ${row.query ?? ''}, ${row.page ?? ''}, ${row.country ?? ''}, ${row.device ?? ''},
    ${row.clicks}, ${row.impressions}, ${row.ctr ?? null}, ${row.position ?? null},
    NOW(), NOW()
  )`);
  await db.$executeRaw`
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

/* ===========================================================================
   SEO-SYNC-FIX-02 — stale-worker evidence fencing
   =========================================================================== */

/**
 * Raised when a run discovers it no longer owns its dedupe key.
 *
 * Distinct from `ServiceError` so the caller can tell "this worker was
 * reclaimed" (a correct, expected outcome reported as `in-progress`) apart from
 * a provider or database failure.
 */
class RunReclaimed extends Error {
  constructor() { super('This synchronization run was reclaimed by another worker.'); this.name = 'RunReclaimed'; }
}

/**
 * Run one protected write with ownership PROVEN in the same transaction.
 *
 * THE GAP THIS CLOSES. Before SEO-SYNC-FIX-02 the only fence was on the two
 * finalisation updates, which carry `status: 'running'` in their WHERE. Those
 * protect REPORTING: a reclaimed worker could not stamp its run `completed`.
 * They did nothing for DATA. `persistPerformanceChunk`, the sitemap snapshot
 * upsert and `reconcileSitemapFinding` all wrote unconditionally through the
 * global client, and reclamation deliberately keeps the run row (it only nulls
 * `dedupeKey` and sets `status: 'failed'`), so the stale worker's `syncRunId`
 * foreign key stayed valid and its inserts still succeeded. Because the
 * performance upsert sets `"syncRunId" = EXCLUDED."syncRunId"`, a worker
 * declared abandoned ten minutes earlier could overwrite the winning run's rows
 * and re-point their provenance at its own failed run, and could reopen or
 * resolve Issue Center findings on behalf of a run that no longer existed.
 *
 * HOW IT IS MADE ATOMIC, NOT CHECK-THEN-WRITE. The ownership read is
 * `SELECT ... FOR UPDATE` on the run's own row, inside the same transaction as
 * the write. That is a row-level write lock, so it serialises against
 * reclamation, which UPDATEs the very same row:
 *
 *   - If this transaction takes the lock first, reclamation BLOCKS until this
 *     commits. The write was legitimate — this worker still owned the key when
 *     it was proven — and reclamation then re-evaluates its WHERE under READ
 *     COMMITTED and correctly declares the worker abandoned for everything
 *     after.
 *   - If reclamation commits first, this `SELECT` returns `status: 'failed'`
 *     and the transaction aborts before writing anything.
 *
 * There is no window between the check and the write for the status to change,
 * because the lock is held for the whole transaction.
 *
 * WHAT IS DELIBERATELY NOT ROLLED BACK. Evidence already committed by earlier
 * batches of a since-reclaimed run stays. It was collected and written while
 * the run genuinely owned the key, so it is valid partial evidence; the run
 * itself is recorded `failed`/`abandoned`, so nothing presents it as complete,
 * and the next attempt re-requests the range.
 */
async function withRunOwnership<T>(runId: string, write: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const owned = await tx.$queryRaw<{ status: string }[]>`
      SELECT "status" FROM "AnalyticsSyncRun" WHERE "id" = ${runId} FOR UPDATE
    `;
    if (owned[0]?.status !== 'running') throw new RunReclaimed();
    return write(tx);
  });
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
  /**
   * SEO-SYNC-FIX-02 — what was ASKED FOR versus what was OBSERVED.
   *
   * `window` states whose window the data came from, so a Bing result can never
   * be read as answering a date range the API does not accept. `coverage` is
   * per grain, because the grains are independent operations for Bing and
   * independently truncatable for Google.
   */
  window: SyncWindowMode;
  requested: { from: string; to: string } | null;
  coverage: GrainCoverage[];
  /** When a complete provider-window snapshot may be refreshed again. */
  refreshAvailableAt: string | null;
}

/**
 * SEO-SYNC-FIX-01-R / SEO-SYNC-FIX-02 — how a reused run reports itself.
 *
 * The stored `summary` is the only record of what a prior run observed, so it
 * is read back rather than re-derived: a reused result that dropped the
 * coverage detail would show an operator "already synchronized" with no way to
 * see what that covered.
 */
const reuseResult = (
  prior: { rowsIngested: number; partial: boolean; status: string; completedAt: Date | null; summary: Prisma.JsonValue | null },
  window: SyncWindowMode,
): SyncEvidenceResult => {
  const summary = (prior.summary && typeof prior.summary === 'object' && !Array.isArray(prior.summary) ? prior.summary : {}) as Record<string, unknown>;
  const coverage = Array.isArray(summary.coverage) ? summary.coverage as unknown as GrainCoverage[] : [];
  const requested = summary.requested && typeof summary.requested === 'object' && !Array.isArray(summary.requested)
    ? summary.requested as unknown as { from: string; to: string } : null;
  return {
    reused: true,
    rows: prior.rowsIngested,
    partial: prior.partial,
    // An ACTIVE run is never reported as a synchronization that happened.
    outcome: prior.status === 'running' ? 'in-progress' : prior.partial ? 'partial' : 'already-synchronized',
    window,
    requested,
    coverage,
    refreshAvailableAt: window === 'provider' && prior.completedAt
      ? new Date(prior.completedAt.getTime() + SYNC_SNAPSHOT_REFRESH_MS).toISOString()
      : null,
  };
};

/** Everything `syncSearchEvidence` needs to read back a prior run's claim. */
const PRIOR_RUN_SELECT = { id: true, status: true, startedAt: true, completedAt: true, partial: true, rowsIngested: true, errorCategory: true, summary: true } as const;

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
  const capabilities = SEARCH_PROVIDER_CAPABILITIES[provider];
  /**
   * SEO-SYNC-FIX-02 / B-2 — whose window this is.
   *
   * Google's `searchAnalytics.query` requires `startDate` and `endDate`. Bing's
   * `GetRankAndTrafficStats`, `GetQueryStats` and `GetPageStats` take `siteUrl`
   * and NOTHING else: there is no date parameter in the contract, so a range
   * cannot be requested and must not be implied.
   */
  const window: SyncWindowMode = capabilities.performanceWindow;
  // SEO-SYNC-FIX-02 — the budget now reaches credential refresh.
  const auth = await accessToken(provider, budget); const property = auth.connection.propertyRef;
  if (!property) throw new ServiceError('validation', 'Select a verified provider property first.');
  // Still validated in provider-window mode: the dates are not sent to Bing, but
  // a malformed one would still reach `persistPerformanceChunk` as the
  // last-resort day for a row whose own date could not be parsed.
  validateDateRange(input.from, input.to);
  const grains = [...new Set(input.grains)].filter((g) => (capabilities.grains as readonly string[]).includes(g)).slice(0, 5);
  /**
   * SEO-SYNC-FIX-02 — the dedupe key cannot encode a range the provider ignores.
   *
   * Encoding `from`/`to` for Bing made every run look unique while every run
   * asked Bing for the same provider-chosen window, so the key promised
   * "this range is synchronized" about a range that was never requested.
   * Provider-window runs key on the property and grains alone, and are released
   * again by `snapshotRefreshDue` below so one completed snapshot cannot block
   * Bing forever.
   */
  const dedupeKey = sha256(JSON.stringify(window === 'provider'
    ? [provider, property, 'provider-window', grains]
    : [provider, property, input.from, input.to, grains]));
  const prior = await prisma.analyticsSyncRun.findUnique({ where: { dedupeKey }, select: PRIOR_RUN_SELECT });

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
    - a stale provider-window        SEO-SYNC-FIX-02. There is no range to
      snapshot                       exhaust, so "complete" only ever means
                                     "complete as of then". After
                                     `SYNC_SNAPSHOT_REFRESH_MS` the snapshot may
                                     be taken again.

    A `completed` RANGE run that is not partial still blocks, which is the whole
    point of the dedupe key: an identical, exhaustive range is not re-requested.
  */
  const reclaimable = prior !== null && (
    prior.status === 'failed'
    || (prior.status === 'running' && runIsStale(prior.startedAt))
    || (prior.status === 'completed' && prior.partial)
    || (window === 'provider' && prior.status === 'completed' && snapshotRefreshDue(prior.completedAt))
  );
  if (prior && !reclaimable) return reuseResult(prior, window);
  if (prior && reclaimable) {
    // SEO-SYNC-FIX-01-R — compare-and-swap, not read-then-write.
    //
    // `status` and `startedAt` are in the WHERE, so of two retries racing to
    // reclaim the same abandoned run exactly one can succeed. The loser does
    // not create a second run: it re-reads the key and defers to the winner.
    //
    // SEO-SYNC-FIX-02 — this UPDATE also takes the run row's write lock, which
    // is what `withRunOwnership` serialises against: a stale worker holding
    // that row `FOR UPDATE` blocks this statement until it commits, and a
    // worker that arrives after this commits sees `status: 'failed'` and
    // refuses to write at all.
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
      const winner = await prisma.analyticsSyncRun.findUnique({ where: { dedupeKey }, select: PRIOR_RUN_SELECT });
      if (winner) return reuseResult(winner, window);
    }
  }

  let run;
  try { run = await prisma.analyticsSyncRun.create({ data: { connectionId: auth.connection.id, provider: provider as AnalyticsProvider, status: 'running', syncKind: 'search-intelligence', dedupeKey } }); }
  catch (error) { const concurrent = await prisma.analyticsSyncRun.findUnique({ where: { dedupeKey }, select: PRIOR_RUN_SELECT }); if (concurrent) return reuseResult(concurrent, window); throw error; }

  let count = 0; let requests = 0; let partial = false;
  const coverage: GrainCoverage[] = [];
  /**
   * Tightened per request, so no provider call outlives the budget.
   *
   * SEO-SYNC-FIX-02 — `maxRows` is the per-grain cap. The Google adapter asks
   * for one row MORE than this, so a truncated grain is proven by the extra row
   * instead of inferred from a response that merely filled its limit.
   */
  const bounds = () => ({ signal: options.signal, timeoutMs: budget.providerTimeoutMs(), maxRows: SYNC_MAX_ROWS_PER_GRAIN });
  try {
    for (const grain of grains) {
      // Checked before EVERY provider request, not once per run.
      if (!budget.allows(SYNC_MIN_PROVIDER_MS)) { partial = true; break; }
      await reserveProviderRequest(auth.connection.id, provider, property, 'synchronization');
      const data = await providerAdapter(provider, options.adapter).fetchPerformance(auth.token, property, input.from, input.to, grain, bounds()); requests++;
      // Deduplicated because one INSERT cannot touch the same unique tuple
      // twice, then capped.
      const unique = dedupePerformanceRows(data);
      /*
        SEO-SYNC-FIX-02 — `>`, not `>=`. The adapter asked for cap + 1, so an
        extra row is PROOF that the provider holds more; a response of exactly
        the cap is now known to be complete rather than suspected of truncation.

        SEO-SYNC-FIX-02-R / RV-02 — measured on the RAW rows as well.

        Testing only `unique.length` let deduplication hide provider truncation:
        a grain that returned cap + 1 raw rows of which two shared a unique
        tuple deduplicated to exactly `cap`, so `unique.length > cap` was false
        and the run was reported `completed` and NOT truncated — even though the
        provider had filled a cap + 1 request and demonstrably held more. The
        raw count is the evidence about the PROVIDER; the unique count is the
        evidence about what this schema can store. Either exceeding the cap
        proves the accepted set is not exhaustive, so both are checked and the
        duplicate count is reported beside them.
      */
      const truncated = data.length > SYNC_MAX_ROWS_PER_GRAIN || unique.length > SYNC_MAX_ROWS_PER_GRAIN;
      const accepted = unique.slice(0, SYNC_MAX_ROWS_PER_GRAIN);
      if (truncated) partial = true;
      let persisted = 0;
      for (const batch of chunk(accepted)) {
        // Checked before every batch, so a slow database stops cleanly.
        if (!budget.allows(SYNC_MIN_PERSIST_MS)) { partial = true; break; }
        // SEO-SYNC-FIX-02 — ownership is proven inside this transaction.
        persisted += await withRunOwnership(run.id, (tx) => persistPerformanceChunk(batch, { connectionId: auth.connection.id, syncRunId: run.id, provider, propertyRef: property, grain }, tx));
      }
      count += persisted;
      // Coverage describes what was STORED, so it is measured over the rows that
      // were actually written rather than over everything the provider sent.
      const { firstDay, lastDay } = observedDayRange(accepted.slice(0, persisted));
      coverage.push({ grain, rows: persisted, firstDay, lastDay, truncated, duplicates: data.length - unique.length });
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
        // SEO-SYNC-FIX-02 — the snapshot and the finding it reconciles are one
        // fenced transaction, so a reclaimed worker can neither record evidence
        // nor resolve a finding on the strength of it.
        await withRunOwnership(run.id, async (tx) => {
          await tx.searchSitemapSnapshot.upsert({ where: { provider_propertyRef_sitemapUrl_fingerprint: { provider: provider as AnalyticsProvider, propertyRef: property, sitemapUrl: item.url, fingerprint } }, create: { connectionId: auth.connection.id, provider: provider as AnalyticsProvider, propertyRef: property, sitemapUrl: item.url, status: item.status, lastSubmittedAt: item.lastSubmittedAt ? new Date(item.lastSubmittedAt) : null, lastProcessedAt: item.lastProcessedAt ? new Date(item.lastProcessedAt) : null, errors: item.errors, warnings: item.warnings, discoveredUrls: item.discoveredUrls, submittedUrls: item.submittedUrls, indexedUrls: item.indexedUrls, fingerprint, observedAt }, update: {} });
          await reconcileSitemapFinding(actor, provider, property, item, observedAt, tx);
        });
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
    const requested = window === 'range' ? { from: input.from, to: input.to } : null;
    const completedAt = new Date();
    const won = await prisma.$transaction(async (tx) => {
      const fenced = await tx.analyticsSyncRun.updateMany({
        where: { id: run.id, status: 'running' },
        data: { status: 'completed', completedAt, rowsIngested: count, requestsMade: requests, partial, summary: { sitemaps: sitemaps.length, grains, grainsRequested: grains.length, grainsFetched: coverage.length, partial, outcome: finalOutcome, budgetMsRemaining: budget.remainingMs(), window, requested, coverage } as unknown as Prisma.InputJsonValue },
      });
      if (fenced.count !== 1) return false;
      /*
        SEO-SYNC-FIX-02-R / RV-01 — three distinct facts, not two.

        The previous rule stamped `lastSuccessAt` whenever `count > 0`, which
        conflated EVIDENCE INGESTION with SYNCHRONIZATION COMPLETION: a run that
        was capped at 5,000 rows on its first grain, or stopped by the budget
        with four grains never requested, stored rows and therefore reset the
        "Last successful sync" clock — while `partial: true` sat in the run row
        saying the opposite. An operator reading the card saw a fresh success
        for a synchronization that was known to be incomplete.

        It also got the empty case backwards. A run that requested every grain,
        received them all and found no rows is a COMPLETE and successful
        synchronization — the provider genuinely holds no data for the window —
        yet it was denied a success stamp and displayed as "has never stored
        data".

        So: `lastSyncAt` is every attempt; `lastSuccessAt` is a run that
        completed in full (`!partial`), whatever its row count. Evidence
        ingested by a partial run is not lost from the UI — it is reported
        separately as `lastStoredAt`/`lastStoredRows` off the run history,
        alongside the partial outcome and the per-grain coverage.
      */
      await tx.analyticsProviderConnection.update({ where: { id: auth.connection.id }, data: { lastSyncAt: completedAt, status: 'CONNECTED', ...(partial ? {} : { lastSuccessAt: completedAt }) } });
      return true;
    });
    if (!won) return { reused: true, rows: count, partial, outcome: 'in-progress', window, requested, coverage, refreshAvailableAt: null };
    return {
      reused: false, rows: count, partial, outcome: finalOutcome, window, requested, coverage,
      refreshAvailableAt: window === 'provider' ? new Date(completedAt.getTime() + SYNC_SNAPSHOT_REFRESH_MS).toISOString() : null,
    };
  } catch (error) {
    /**
     * SEO-SYNC-FIX-02 — a reclaimed worker stops; it does not fail the run.
     *
     * `RunReclaimed` means another worker legitimately owns this key. Stamping
     * `failed` here would overwrite the winner's row, so the reclaimed worker
     * reports `in-progress` and writes nothing — the same answer the
     * finalisation fence already gives.
     */
    if (error instanceof RunReclaimed) {
      return { reused: true, rows: count, partial: count > 0, outcome: 'in-progress', window, requested: window === 'range' ? { from: input.from, to: input.to } : null, coverage, refreshAvailableAt: null };
    }
    await recordProviderError(auth.connection.id, provider, property, 'synchronization', error);
    // Fenced for the same reason, so a reclaimed run is not re-stamped either.
    // `lastSyncAt` records the attempt so a failing provider is visibly being
    // tried, while `lastSuccessAt` is left untouched.
    /**
     * Workstream B — the category now identifies the CAUSE, and the reset
     * instant travels with it in the run summary so the panel can tell the
     * operator when to try again instead of only that something refused.
     */
    const refusal = budgetRefusalOf(error);
    const errorCategory = typeof error === 'object' && error && 'status' in error
      ? `provider_${error.status}`
      : refusal ? refusal.category
      : error instanceof Error ? (error.name === 'Error' ? 'application_error' : error.name)
      : 'provider_error';
    await prisma.analyticsSyncRun.updateMany({ where: { id: run.id, status: 'running' }, data: { status: 'failed', completedAt: new Date(), rowsIngested: count, requestsMade: requests, partial: count > 0, errorCategory, summary: { window, grains, coverage, partial: count > 0, ...(refusal ? { budgetResetAt: refusal.resetAt } : {}) } as unknown as Prisma.InputJsonValue } });
    await prisma.analyticsProviderConnection.updateMany({ where: { id: auth.connection.id }, data: { lastSyncAt: new Date() } });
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

/**
 * SEO-SYNC-FIX-02 — a provider failure, in words an operator can act on.
 *
 * `errorCategory` is a machine token (`provider_405`, `abandoned`,
 * `TimeoutError`). The workspace previously showed only the connection's
 * `lastError`, which a provider CONTRACT failure never sets — so the Bing 405
 * was invisible in the UI and the only symptom was a "Never" timestamp beside a
 * CONNECTED badge.
 *
 * Nothing provider-supplied is interpolated: the token is matched, never echoed
 * raw, so a provider cannot put text of its choosing into the admin screen.
 */
/** Workstream B — the reset instant a refused run recorded, if it recorded one. */
function budgetResetOf(summary: unknown): string | null {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return null;
  const value = (summary as { budgetResetAt?: unknown }).budgetResetAt;
  return typeof value === 'string' ? value : null;
}

export function syncFailureReason(errorCategory: string | null, budgetResetAt?: string | null): string | null {
  if (!errorCategory) return null;
  if (errorCategory === 'abandoned') return 'A previous run stopped without finishing and was reclaimed. Retry it.';
  /**
   * Workstream B — the two budget causes, stated as what they are.
   *
   * The distinction matters operationally: an internal budget is this
   * application's own choice and tells the operator nothing is wrong with the
   * connection or the provider account, whereas a provider backoff is the
   * provider's instruction. Neither is "the provider refused the request", the
   * conclusion the old generic text invited.
   */
  const resetSuffix = budgetResetAt ? ` Retry after ${budgetResetAt.slice(0, 16).replace('T', ' ')} UTC.` : '';
  if (errorCategory === 'internal_budget') return `This application's own conservative request budget is used up — not the provider's quota, and no request reached the provider.${resetSuffix || ' The budget resets on a rolling window; see Quota.'}`;
  if (errorCategory === 'provider_backoff') return `The provider rate-limited an earlier request and asked us to wait.${resetSuffix || ' See Quota for the backoff.'}`;
  if (errorCategory === 'application_error') return 'The run stopped on an internal application error, before or between provider requests. This is a defect in this application, not a configuration or quota problem — report it.';
  const status = /^provider_(\d{3})$/.exec(errorCategory);
  if (status) {
    const code = Number(status[1]);
    if (code === 401 || code === 403) return `The provider refused the request (${code}). Re-authorize the connection and confirm the selected property.`;
    if (code === 404) return `The provider did not recognise the request (${code}). Confirm the selected property still exists.`;
    if (code === 405) return `The provider rejected the request method (${code}). This is an API contract defect in this application, not a configuration problem — report it.`;
    if (code === 429) return 'The provider rate-limited the request (429). It will be retried after the backoff shown under Quota.';
    if (code >= 500) return `The provider returned a server error (${code}). Retry later; nothing is wrong with this installation.`;
    return `The provider rejected the request (${code}).`;
  }
  if (/timeout|abort/i.test(errorCategory)) return 'The run exceeded its time budget and was stopped. Retry over a shorter window.';
  if (errorCategory === 'ServiceError') return 'A safety check refused the run before any provider request was made.';
  return 'The run failed. See Synchronization History for the recorded category.';
}

export async function getSearchEnginesWorkspace(actor: Actor) {
  need(actor, 'seo.audit.view');
  const [connections, inspections, performance, breakdowns, sitemaps, syncRuns, imports, submissions, quotaStates, inventory] = await Promise.all([
    prisma.analyticsProviderConnection.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, select: { id: true, provider: true, displayName: true, status: true, propertyRef: true, lastSyncAt: true, lastSuccessAt: true, lastHealthAt: true, authExpiresAt: true, authErrorCode: true, lastError: true, _count: { select: { inspections: true } } } }),
    prisma.searchUrlInspection.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { inspectedAt: 'desc' }, distinct: ['provider', 'propertyRef', 'inspectedUrl'], take: 500 }),
    prisma.searchPerformanceRow.findMany({ where: { grain: 'DATE', provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { day: 'desc' }, take: 180 }),
    prisma.searchPerformanceRow.findMany({ where: { grain: { in: ['QUERY', 'PAGE', 'COUNTRY', 'DEVICE'] }, provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: [{ impressions: 'desc' }, { day: 'desc' }], take: 1000 }),
    prisma.searchSitemapSnapshot.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { observedAt: 'desc' }, distinct: ['provider', 'propertyRef', 'sitemapUrl'], take: 50 }),
    prisma.analyticsSyncRun.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, orderBy: { startedAt: 'desc' }, take: 40, select: { id: true, provider: true, syncKind: true, status: true, startedAt: true, completedAt: true, rowsIngested: true, requestsMade: true, partial: true, errorCategory: true, summary: true } }),
    prisma.searchReportImport.findMany({ orderBy: { importedAt: 'desc' }, take: 10, select: { id: true, provider: true, propertyRef: true, reportType: true, reportDate: true, originalName: true, importedAt: true, rowCount: true, aggregate: true } }),
    prisma.searchSubmissionAttempt.findMany({ orderBy: { submittedAt: 'desc' }, take: 20, select: { id: true, provider: true, method: true, status: true, responseCode: true, responseDetail: true, submittedAt: true, urls: true } }),
    prisma.searchProviderQuotaState.findMany({ where: { provider: { in: SEARCH_PROVIDERS as AnalyticsProvider[] } }, select: { provider: true, scope: true, used: true, retryAfter: true, resetAt: true, updatedAt: true } }),
    getSeoUrlInventory(actor, { size: 25 }),
  ]);
  const selectedProperty = new Map(connections.map((row) => [row.provider, row.propertyRef]));
  const selectedInspections = inspections.filter((row) => row.propertyRef === selectedProperty.get(row.provider));
  const staleDays = Math.max(1, Math.min(365, Number(process.env.SEARCH_EVIDENCE_STALE_DAYS) || 30)); const freshAfter = Date.now() - staleDays * 86400000;
  /**
   * NFR-FINAL-01.02 / A1 — the ONE population every provider figure is counted
   * against. Evidence naming a URL that is not in it is out of scope for the
   * summary (counted as `outOfInventory`) rather than silently inflating a
   * figure shown against the inventory total.
   */
  const inventoryPaths = new Set(inventory.paths);
  const evidencePath = (inspectedUrl: string): string | null => {
    try { return new URL(inspectedUrl, SITE_URL).pathname; } catch { return null; }
  };
  const byProvider = SEARCH_PROVIDERS.map((provider) => {
    const connection = connections.find((c) => c.provider === provider); const allEvidence = selectedInspections.filter((i) => i.provider === provider); const evidence = allEvidence.filter((i) => i.inspectedAt.getTime() >= freshAfter);
    /**
     * A1/A2 — counted over inventory URLs, with the provider's own verdict
     * capability respected.
     *
     * NFR-FINAL-01.03 — the partition is checked but NOT asserted here. This
     * whole workspace renders inside the admin error boundary, so throwing on a
     * numeric invariant would hide the entire SEO tool rather than show figures
     * that fail to add up. Logged loudly and rendered instead.
     */
    const accounting = accountIndexing({
      inventoryPaths, evidence: allEvidence, freshAfter,
      verdictSupported: capabilityFor(provider).indexVerdict, toPath: evidencePath,
    });
    const partitionFault = partitionError(accounting);
    if (partitionFault) log.error('Search engines workspace indexing accounting invariant failed', { provider, detail: partitionFault });
    /*
      SEO-SYNC-FIX-02 — CONNECTION health and DATA health are different things.

      `connection.status` only ever reflected OAuth: Bing reported CONNECTED for
      months because `GetUserSites` (its one working operation) kept succeeding,
      while every data-bearing read returned 405. The operator's only clue was a
      "Never" last-success timestamp next to a green badge.

      This block derives the second, independent signal from the run history:
      the last ATTEMPT, the last run that actually stored rows, the outcome of
      the most recent attempt, and the coverage that run observed.
    */
    const runs = syncRuns.filter((r) => r.provider === provider);
    const latestRun = runs[0] ?? null;
    const lastStored = runs.find((r) => r.status === 'completed' && r.rowsIngested > 0) ?? null;
    /*
      SEO-SYNC-FIX-02-R / RV-01 — "stored something" and "finished in full" are
      different facts and the card now shows both. `lastStored` answers "is
      there any evidence at all" (it may have come from a partial run);
      `lastComplete` answers "did a synchronization ever finish in full", and is
      the one that matches `connection.lastSuccessAt`. A complete run that found
      no rows counts here and is reported as an empty-but-complete result rather
      than as a failure to store data.
    */
    const lastComplete = runs.find((r) => r.status === 'completed' && !r.partial) ?? null;
    /*
      SEO-SYNC-FIX-02-R / RV-05 — the same run the DEDUPE GATE will look at.

      This was based on `lastStored`, while `syncSearchEvidence` gates a
      provider-window refresh on the most recent run holding the key, whatever
      its row count. A Bing run that completed with zero rows was therefore
      blocked by the gate for six hours while this card advertised a refresh as
      available. Reading the last COMPLETED run makes the displayed eligibility
      the same fact the service enforces.
    */
    const lastCompletedAny = runs.find((r) => r.status === 'completed') ?? null;
    const summaryOf = (row: typeof latestRun) => {
      const raw = row?.summary;
      return (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    };
    const latestSummary = summaryOf(lastStored ?? latestRun);
    const capability = SEARCH_PROVIDER_CAPABILITIES[provider];
    const sync = {
      /** Whose window the performance data comes from. */
      window: capability.performanceWindow as 'range' | 'provider',
      lastAttemptAt: latestRun?.startedAt.toISOString() ?? null,
      lastAttemptOutcome: latestRun ? (latestRun.status === 'completed' ? (latestRun.partial ? 'partial' : 'completed') : latestRun.status) : null,
      lastStoredAt: lastStored?.completedAt?.toISOString() ?? null,
      lastStoredRows: lastStored?.rowsIngested ?? 0,
      /** RV-01 — the last run that finished IN FULL, matching `lastSuccessAt`. */
      lastCompleteAt: lastComplete?.completedAt?.toISOString() ?? null,
      /** RV-01 — that run found nothing, and that is a valid, complete answer. */
      lastCompleteWasEmpty: Boolean(lastComplete && lastComplete.rowsIngested === 0),
      failureReason: latestRun && latestRun.status === 'failed' ? syncFailureReason(latestRun.errorCategory, budgetResetOf(latestRun.summary)) : null,
      /** Per-grain observed coverage of the most recent run that stored rows. */
      coverage: Array.isArray(latestSummary.coverage) ? latestSummary.coverage as unknown as GrainCoverage[] : [],
      requested: latestSummary.requested && typeof latestSummary.requested === 'object' && !Array.isArray(latestSummary.requested)
        ? latestSummary.requested as unknown as { from: string; to: string } : null,
      refreshAvailableAt: capability.performanceWindow === 'provider' && lastCompletedAny?.completedAt
        ? new Date(lastCompletedAny.completedAt.getTime() + SYNC_SNAPSHOT_REFRESH_MS).toISOString() : null,
      /** Never reported as healthy on OAuth alone. */
      everStoredData: Boolean(lastStored),
      runs: runs.slice(0, 10).map((r) => ({
        id: r.id, syncKind: r.syncKind, status: r.status, partial: r.partial,
        startedAt: r.startedAt.toISOString(), completedAt: r.completedAt?.toISOString() ?? null,
        rowsIngested: r.rowsIngested, requestsMade: r.requestsMade,
        failureReason: r.status === 'failed' ? syncFailureReason(r.errorCategory, budgetResetOf(r.summary)) : null,
      })),
    };
    return { provider, ...capability, sync, connection: connection ? { status: connection.status, propertyRef: connection.propertyRef, lastSyncAt: connection.lastSyncAt?.toISOString() ?? null, lastSuccessAt: connection.lastSuccessAt?.toISOString() ?? null, lastHealthAt: connection.lastHealthAt?.toISOString() ?? null, authExpiresAt: connection.authExpiresAt?.toISOString() ?? null, error: connection.lastError, authErrorCode: connection.authErrorCode, inspectionCount: accounting.inspected } : { status: 'NOT_CONNECTED', propertyRef: null, lastSyncAt: null, lastSuccessAt: null, lastHealthAt: null, authExpiresAt: null, error: null, authErrorCode: null, inspectionCount: 0 }, indexing: accounting, staleEvidence: accounting.stale, denominator: accounting.total };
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
