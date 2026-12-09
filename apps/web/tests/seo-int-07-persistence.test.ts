import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { credentialAad, decryptSecret, encryptSecret } from '../lib/search-engines/credentialCrypto';

const enabled = Boolean(process.env.DATABASE_URL);
const db = enabled ? new PrismaClient() : null;
const env: NodeJS.ProcessEnv = { ...process.env, SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION: 'test-v1', SEARCH_CREDENTIAL_MASTER_KEYS: `test-v1:${Buffer.alloc(32, 11).toString('base64')}` };

describe.skipIf(!enabled)('SEO-INT-07 isolated persistence', () => {
  beforeAll(async () => { await db!.searchSubmissionAttempt.deleteMany({ where: { confirmedById: { in: ['seo-int-07-fixture', 'fixture-user'] } } }); await db!.analyticsProviderConnection.deleteMany({ where: { provider: 'INDEXNOW' } }); });
  afterAll(async () => { await db!.searchSubmissionAttempt.deleteMany({ where: { confirmedById: 'seo-int-07-fixture' } }); await db!.analyticsProviderConnection.deleteMany({ where: { provider: 'INDEXNOW' } }); await db!.$disconnect(); });

  it('persists encrypted credentials, quota and submission provenance without plaintext', async () => {
    const connection = await db!.analyticsProviderConnection.create({ data: { provider: 'INDEXNOW', displayName: 'IndexNow test', status: 'CONNECTED', propertyRef: 'https://nfrguide.test/' } });
    const secret = encryptSecret('isolated-access-token', credentialAad('INDEXNOW', connection.id, 'access'), env);
    await db!.searchProviderCredential.create({ data: { connectionId: connection.id, accessCiphertext: secret.ciphertext, accessNonce: secret.nonce, accessTag: secret.tag, keyVersion: secret.keyVersion } });
    await db!.searchProviderQuotaState.create({ data: { connectionId: connection.id, provider: 'INDEXNOW', scope: 'submission', used: 1 } });
    await db!.searchSubmissionAttempt.create({ data: { connectionId: connection.id, provider: 'INDEXNOW', propertyRef: connection.propertyRef, method: 'INDEXNOW', urls: ['https://nfrguide.test/a/'], requestHash: 'request-hash', idempotencyKey: `seo-int-07-${randomUUID()}`, status: 'accepted', responseCode: 202, responseDetail: 'Accepted is not indexed.', confirmedById: 'seo-int-07-fixture' } });
    const stored = await db!.searchProviderCredential.findUniqueOrThrow({ where: { connectionId: connection.id } });
    expect(Buffer.from(stored.accessCiphertext).includes(Buffer.from('isolated-access-token'))).toBe(false);
    expect(decryptSecret({ ciphertext: stored.accessCiphertext, nonce: stored.accessNonce, tag: stored.accessTag, keyVersion: stored.keyVersion }, credentialAad('INDEXNOW', connection.id, 'access'), env)).toBe('isolated-access-token');
    expect(await db!.searchProviderQuotaState.count({ where: { connectionId: connection.id } })).toBe(1);
    expect(await db!.searchSubmissionAttempt.findFirst({ where: { connectionId: connection.id }, select: { status: true, responseDetail: true } })).toEqual({ status: 'accepted', responseDetail: 'Accepted is not indexed.' });
  });
});
