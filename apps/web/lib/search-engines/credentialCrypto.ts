import 'server-only';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface EncryptedSecret {
  ciphertext: Uint8Array<ArrayBuffer>;
  nonce: Uint8Array<ArrayBuffer>;
  tag: Uint8Array<ArrayBuffer>;
  keyVersion: string;
}
function keyRing(env: NodeJS.ProcessEnv = process.env): { active: string; keys: Map<string, Buffer> } {
  const active = env.SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION?.trim();
  const raw = env.SEARCH_CREDENTIAL_MASTER_KEYS?.trim();
  if (!active || !raw) throw new Error('Search credential encryption is not configured.');
  const keys = new Map<string, Buffer>();
  for (const entry of raw.split(',')) {
    const split = entry.indexOf(':');
    if (split < 1) throw new Error('Search credential key ring is invalid.');
    const version = entry.slice(0, split).trim();
    const key = Buffer.from(entry.slice(split + 1).trim(), 'base64');
    if (!version || key.length !== 32) throw new Error('Search credential keys must be 32-byte base64 values.');
    keys.set(version, key);
  }
  if (!keys.has(active)) throw new Error('The active search credential key version is unavailable.');
  return { active, keys };
}

export function credentialAad(provider: string, connectionId: string, purpose: 'access' | 'refresh' | 'pkce'): Buffer {
  return Buffer.from(`nfrguide:search-credential:v1:${provider}:${connectionId}:${purpose}`, 'utf8');
}

export function encryptSecret(plaintext: string, aad: Buffer, env: NodeJS.ProcessEnv = process.env): EncryptedSecret {
  const ring = keyRing(env);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ring.keys.get(ring.active)!, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  // Copy into ArrayBuffer-backed views. Prisma's Bytes input intentionally does
  // not accept views that may be backed by SharedArrayBuffer.
  return {
    ciphertext: new Uint8Array(ciphertext),
    nonce: new Uint8Array(nonce),
    tag: new Uint8Array(cipher.getAuthTag()),
    keyVersion: ring.active,
  };
}

export function decryptSecret(secret: EncryptedSecret, aad: Buffer, env: NodeJS.ProcessEnv = process.env): string {
  const key = keyRing(env).keys.get(secret.keyVersion);
  if (!key) throw new Error('Credential key version is unavailable.');
  const decipher = createDecipheriv('aes-256-gcm', key, secret.nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(secret.tag);
  return Buffer.concat([decipher.update(secret.ciphertext), decipher.final()]).toString('utf8');
}

export function credentialEncryptionReady(env: NodeJS.ProcessEnv = process.env): boolean {
  try { keyRing(env); return true; } catch { return false; }
}
