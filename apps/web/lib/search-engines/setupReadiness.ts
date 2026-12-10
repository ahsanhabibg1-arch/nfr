/**
 * SEO-INT-07 — Connection configuration readiness.
 *
 * The owner could not tell why a Connect button was disabled, because the
 * server-side preconditions were invisible in the browser. This module turns
 * those preconditions into a *presence-only* report: every field is a boolean
 * or a variable NAME. No credential value, no key material and no secret
 * length is ever derived here, so the result is safe to serialize to a client
 * component.
 */
import { credentialEncryptionReady } from './credentialCrypto';
import { SEARCH_PROVIDER_CAPABILITIES, type SearchProvider } from './capabilities';

export type SetupItemKey = 'encryption' | 'oauthBaseUrl' | 'google' | 'bing' | 'indexnow';

export interface SetupItem {
  key: SetupItemKey;
  label: string;
  ready: boolean;
  /** Exact environment variable names, never their values. */
  variables: Array<{ name: string; present: boolean }>;
  /** What stays unavailable while `ready` is false. */
  blocks: string;
  consoleUrl: string | null;
  consoleLabel: string | null;
}

export interface SearchEngineSetup {
  items: SetupItem[];
  /** OAuth redirect URIs to register, derived from SEARCH_OAUTH_BASE_URL. */
  callbacks: Array<{ provider: SearchProvider; label: string; url: string | null; path: string }>;
  indexNowKeyFileUrl: string | null;
  allReady: boolean;
}

const present = (value: string | undefined) => Boolean(value && value.trim());

export const OAUTH_CALLBACK_PATHS: Record<SearchProvider, string> = {
  GOOGLE_SEARCH_CONSOLE: '/api/admin/search-engines/oauth/google/callback',
  BING_WEBMASTER: '/api/admin/search-engines/oauth/bing/callback',
};

/** `true` only when the value parses as an absolute URL, matching `oauthConfig`. */
export function oauthOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.SEARCH_OAUTH_BASE_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** Mirrors `submitIndexNow`'s key format check without revealing the key. */
export function indexNowKeyWellFormed(env: NodeJS.ProcessEnv = process.env): boolean {
  const key = env.INDEXNOW_KEY?.trim();
  return Boolean(key && /^[A-Za-z0-9_-]{8,128}$/.test(key));
}

export function searchEngineSetup(
  env: NodeJS.ProcessEnv = process.env,
  siteUrl?: string,
): SearchEngineSetup {
  const encryption = credentialEncryptionReady(env);
  const origin = oauthOrigin(env);
  const googleId = present(env.GOOGLE_SEARCH_CONSOLE_CLIENT_ID);
  const googleSecret = present(env.GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET);
  const bingId = present(env.BING_WEBMASTER_CLIENT_ID);
  const bingSecret = present(env.BING_WEBMASTER_CLIENT_SECRET);
  const indexnow = indexNowKeyWellFormed(env);

  const items: SetupItem[] = [
    {
      key: 'encryption',
      label: 'Credential encryption key ring',
      ready: encryption,
      variables: [
        { name: 'SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION', present: present(env.SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION) },
        { name: 'SEARCH_CREDENTIAL_MASTER_KEYS', present: present(env.SEARCH_CREDENTIAL_MASTER_KEYS) },
      ],
      blocks: 'Every connection. Tokens are stored encrypted, so both providers fail closed without a valid key ring.',
      consoleUrl: null,
      consoleLabel: null,
    },
    {
      key: 'oauthBaseUrl',
      label: 'OAuth callback base URL',
      ready: Boolean(origin),
      variables: [{ name: 'SEARCH_OAUTH_BASE_URL', present: present(env.SEARCH_OAUTH_BASE_URL) }],
      blocks: 'Both Connect buttons. The callback URL registered with each provider is derived from this origin and must match exactly.',
      consoleUrl: null,
      consoleLabel: null,
    },
    {
      key: 'google',
      label: `${SEARCH_PROVIDER_CAPABILITIES.GOOGLE_SEARCH_CONSOLE.label} OAuth client`,
      ready: encryption && Boolean(origin) && googleId && googleSecret,
      variables: [
        { name: 'GOOGLE_SEARCH_CONSOLE_CLIENT_ID', present: googleId },
        { name: 'GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET', present: googleSecret },
      ],
      blocks: 'Google Connect, property discovery, URL Inspection and Search Analytics synchronization.',
      consoleUrl: 'https://console.cloud.google.com/apis/credentials',
      consoleLabel: 'Google Cloud Console — Credentials',
    },
    {
      key: 'bing',
      label: `${SEARCH_PROVIDER_CAPABILITIES.BING_WEBMASTER.label} OAuth client`,
      ready: encryption && Boolean(origin) && bingId && bingSecret,
      variables: [
        { name: 'BING_WEBMASTER_CLIENT_ID', present: bingId },
        { name: 'BING_WEBMASTER_CLIENT_SECRET', present: bingSecret },
      ],
      blocks: 'Bing Connect, property discovery, URL Inspection, performance synchronization and Bing URL submission.',
      consoleUrl: 'https://www.bing.com/webmasters/',
      consoleLabel: 'Bing Webmaster Tools — API access',
    },
    {
      key: 'indexnow',
      label: 'IndexNow key',
      ready: indexnow,
      variables: [{ name: 'INDEXNOW_KEY', present: present(env.INDEXNOW_KEY) }],
      blocks: 'IndexNow submission only. IndexNow needs no OAuth connection, but the key file must be reachable on the public site origin.',
      consoleUrl: 'https://www.indexnow.org/',
      consoleLabel: 'IndexNow — key generation',
    },
  ];

  let keyFileUrl: string | null = null;
  if (siteUrl) {
    try {
      keyFileUrl = new URL('/indexnow-key.txt', new URL(siteUrl).origin).href;
    } catch {
      keyFileUrl = null;
    }
  }

  return {
    items,
    callbacks: (Object.keys(OAUTH_CALLBACK_PATHS) as SearchProvider[]).map((provider) => ({
      provider,
      label: SEARCH_PROVIDER_CAPABILITIES[provider].label,
      path: OAUTH_CALLBACK_PATHS[provider],
      url: origin ? `${origin}${OAUTH_CALLBACK_PATHS[provider]}` : null,
    })),
    indexNowKeyFileUrl: keyFileUrl,
    allReady: items.every((item) => item.ready),
  };
}
