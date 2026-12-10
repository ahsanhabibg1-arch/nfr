"use client";

/**
 * SEO-INT-07 — Search Engine Configuration.
 *
 * Explains, in the browser, exactly why a Connect button is disabled and what
 * to set to enable it. It receives a presence-only report (booleans and
 * variable NAMES) from `searchEngineSetup`, so no credential, key or secret
 * can reach the client through this component.
 */

import React from "react";
import Link from "next/link";
import type { SearchEngineSetup, SetupItemKey } from "../../lib/search-engines/setupReadiness";

export const SEARCH_SETUP_ANCHOR = "search-engine-configuration";

const STATE = {
  ready: { label: "Ready", className: "border-emerald-300 bg-emerald-50 text-emerald-800" },
  missing: { label: "Not configured", className: "border-amber-300 bg-amber-50 text-amber-900" },
} as const;

/** Per-item setup steps. Written as owner instructions, not developer notes. */
const STEPS: Record<SetupItemKey, string[]> = {
  encryption: [
    "Generate one 32-byte random key and base64-encode it. On this machine: node -e \"console.log(require('node:crypto').randomBytes(32).toString('base64'))\"",
    'Set SEARCH_CREDENTIAL_ACTIVE_KEY_VERSION to a version label, for example v1.',
    'Set SEARCH_CREDENTIAL_MASTER_KEYS to version:key pairs, comma-separated — for example v1:<base64 key>. Keep older versions listed so existing connections can still be decrypted.',
    'Restart the server. The key never leaves the server and is never sent to this page.',
  ],
  oauthBaseUrl: [
    'Set SEARCH_OAUTH_BASE_URL to the origin this admin is reached on — http://localhost:3000 locally, the public https origin in production.',
    'The callback URLs below are derived from that origin. Register them with each provider exactly as shown, including the trailing path.',
    'Restart the server after changing it. A mismatch between this origin and the registered redirect URI makes the token exchange fail.',
  ],
  google: [
    'Open the Google Cloud Console credentials page and select or create a project.',
    'Enable both the Google Search Console API and the Search Console URL Inspection capability for that project.',
    'Create an OAuth 2.0 Client ID of type "Web application".',
    'Add the Google callback URL below as an Authorized redirect URI.',
    'Copy the client ID and client secret into GOOGLE_SEARCH_CONSOLE_CLIENT_ID and GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET, then restart the server.',
    'The signing-in Google account must already have at least read access to the Search Console property you intend to select.',
  ],
  bing: [
    'Open Bing Webmaster Tools and sign in as an owner of the site.',
    'Under Settings → API access, create an OAuth application.',
    'Add the Bing callback URL below as the redirect URI.',
    'Copy the application ID and secret into BING_WEBMASTER_CLIENT_ID and BING_WEBMASTER_CLIENT_SECRET, then restart the server.',
    'The signing-in account must already be an owner or delegated user of the Bing property.',
  ],
  indexnow: [
    'Generate a key of 8–128 characters using only letters, digits, hyphen or underscore.',
    'Set INDEXNOW_KEY to that value and restart the server.',
    'Publish the same key as plain text at the key file URL below, on the public site origin. IndexNow verifies ownership by fetching that file.',
    'IndexNow needs no OAuth connection — only the key and the reachable key file.',
  ],
};

function StateBadge({ ready }: { ready: boolean }) {
  const state = ready ? STATE.ready : STATE.missing;
  return (
    <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${state.className}`}>
      {state.label}
    </span>
  );
}

export function SearchEngineSetupPanel({ setup }: { setup: SearchEngineSetup }) {
  return (
    <section
      id={SEARCH_SETUP_ANCHOR}
      data-testid="search-engine-configuration"
      className="space-y-3 rounded-sm border border-stone-200 bg-white p-4"
      aria-labelledby={`${SEARCH_SETUP_ANCHOR}-heading`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${SEARCH_SETUP_ANCHOR}-heading`} className="text-xs font-bold uppercase tracking-wider text-stone-700">
          Search engine configuration
        </h2>
        <StateBadge ready={setup.allReady} />
      </div>
      <p className="text-[11px] text-ink-muted">
        Connecting Google or Bing needs server-side configuration that cannot be entered from this page.
        Each row below reports whether a variable is <strong>present on the server</strong> — values are
        never read into the browser. Set the missing variables in the server environment
        (<code className="font-mono">apps/web/.env</code> locally, the hosting provider&apos;s environment in
        production), restart, then use Connect on the Search Engines tab.
      </p>

      <div className="space-y-2">
        {setup.items.map((item) => (
          <details
            key={item.key}
            open={!item.ready}
            className="rounded border border-stone-200 bg-stone-50/60 p-3"
          >
            <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-xs font-semibold text-stone-800">
              <span>{item.label}</span>
              <StateBadge ready={item.ready} />
            </summary>
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {item.variables.map((variable) => (
                  <span
                    key={variable.name}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                      variable.present
                        ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                        : "border-amber-300 bg-amber-50 text-amber-900"
                    }`}
                  >
                    {variable.name} · {variable.present ? "set" : "missing"}
                  </span>
                ))}
              </div>
              <p className="text-[10px] text-ink-muted">
                <strong>While not configured:</strong> {item.blocks}
              </p>
              <ol className="list-decimal space-y-1 pl-4 text-[11px] text-stone-700">
                {STEPS[item.key].map((step) => (
                  <li key={step} className="break-words">{step}</li>
                ))}
              </ol>
              {item.consoleUrl && (
                <Link
                  href={item.consoleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block rounded border border-stone-300 px-2 py-1 text-[10px] font-semibold text-stone-800 hover:bg-stone-100"
                >
                  {item.consoleLabel} ↗
                </Link>
              )}
            </div>
          </details>
        ))}
      </div>

      <div className="space-y-2 rounded border border-stone-200 p-3">
        <h3 className="text-[11px] font-bold uppercase tracking-wider text-stone-700">
          Redirect URIs to register
        </h3>
        {setup.callbacks.map((callback) => (
          <div key={callback.provider} className="text-[11px]">
            <div className="font-semibold text-stone-800">{callback.label}</div>
            <code className="block break-all font-mono text-[10px] text-stone-600">
              {callback.url ?? `<SEARCH_OAUTH_BASE_URL origin>${callback.path}`}
            </code>
          </div>
        ))}
        {!setup.callbacks.some((callback) => callback.url) && (
          <p className="text-[10px] text-amber-900">
            Set SEARCH_OAUTH_BASE_URL to see the exact URLs to register.
          </p>
        )}
        <div className="border-t border-stone-200 pt-2 text-[11px]">
          <div className="font-semibold text-stone-800">IndexNow key file</div>
          <code className="block break-all font-mono text-[10px] text-stone-600">
            {setup.indexNowKeyFileUrl ?? "Unavailable — the site URL could not be resolved."}
          </code>
        </div>
      </div>
    </section>
  );
}

export default SearchEngineSetupPanel;
