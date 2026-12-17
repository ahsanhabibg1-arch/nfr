import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * SEO-SYNC-FIX-02 — guardrails on the Search Engines workspace.
 *
 * HONEST SCOPE, STATED UP FRONT. This repository has no React rendering
 * library (`@testing-library/react` is not installed), and the established
 * convention for view coverage here is a source-level guardrail. These are
 * therefore STRUCTURAL assertions over the component source, not rendered-DOM
 * assertions: they prove the control is written, not that a browser paints it.
 * The visual and responsive behaviour was checked separately, by hand, in a
 * headless browser. Treat a pass here as "the regression did not return",
 * never as "the screen was verified".
 */

const SOURCE = readFileSync(join(process.cwd(), 'views/admin/SearchEnginesWorkspace.tsx'), 'utf8');

describe('SEO-SYNC-FIX-02 workspace structure', () => {
  it('drives synchronization per provider rather than from one shared select', () => {
    // Before: a single `provider` select fed both URL Inspection and the one
    // sync panel, so the two providers shared state and looked like one flow.
    expect(SOURCE).toMatch(/data\.providers\.map\(\(item\) => \{/);
    expect(SOURCE).toMatch(/syncSearchEvidenceAction\(item\.provider/);
    // The grains come from the provider's declared capability, never a literal
    // list in the view that could drift from the API contract.
    expect(SOURCE).toMatch(/grains: \[\.\.\.item\.grains\]/);
    expect(SOURCE).not.toMatch(/\["DATE", "QUERY", "PAGE", "COUNTRY", "DEVICE"\]/);
  });

  it('offers a date range only where the provider accepts one', () => {
    // The From/To inputs are inside the `window === "range"` branch, so a
    // provider-window provider is never shown a range it cannot request.
    expect(SOURCE).toMatch(/item\.sync\.window === "range" \?/);
    const rangeBranch = SOURCE.slice(SOURCE.indexOf('item.sync.window === "range" ?'), SOURCE.indexOf('Sync available data'));
    expect(rangeBranch).toMatch(/type="date"/);
    expect(rangeBranch).toMatch(/Synchronize selected range/);
    // The provider-window branch states whose window it is.
    expect(SOURCE).toMatch(/defines its own reporting window/);
    expect(SOURCE).toMatch(/accept a site and no date range/);
  });

  it('separates connection status from data-synchronization health', () => {
    expect(SOURCE).toMatch(/<dt>Connection<\/dt>/);
    expect(SOURCE).toMatch(/<dt>Last attempt<\/dt>/);
    expect(SOURCE).toMatch(/<dt>Last stored data<\/dt>/);
    // The exact production symptom — CONNECTED beside a "Never" — is called out
    // rather than left for the operator to notice.
    expect(SOURCE).toMatch(/authorized but has never stored/);
    expect(SOURCE).toMatch(/not evidence[\s\S]{0,80}data collection works/);
  });

  it('shows a sanitized provider failure reason', () => {
    expect(SOURCE).toMatch(/item\.sync\.failureReason/);
    expect(SOURCE).toMatch(/Last attempt failed:/);
    // The raw errorCategory token is never printed to the operator.
    expect(SOURCE).not.toMatch(/errorCategory/);
  });

  it('reports observed coverage per grain, not the range that was typed', () => {
    expect(SOURCE).toMatch(/Observed days/);
    expect(SOURCE).toMatch(/grain\.firstDay/);
    expect(SOURCE).toMatch(/grain\.lastDay/);
    expect(SOURCE).toMatch(/grain\.truncated/);
    expect(SOURCE).toMatch(/Observed days above are what/);
  });

  it('never colours a partial or failed run as a success', () => {
    expect(SOURCE).toMatch(/const syncTone =/);
    const tone = SOURCE.slice(SOURCE.indexOf('const syncTone ='), SOURCE.indexOf('const today'));
    expect(tone).toMatch(/emerald/);
    expect(tone).toMatch(/amber/);
    expect(tone).toMatch(/rose/);
    // "Never run" must not read as a pass.
    expect(SOURCE).toMatch(/"Never run"/);
  });

  it('gives each provider its own run history and retry control', () => {
    expect(SOURCE).toMatch(/item\.sync\.runs\.map/);
    expect(SOURCE).toMatch(/Recent runs \(/);
    expect(SOURCE).toMatch(/entry\.failureReason/);
  });

  it('keeps the transport-failure recovery that stops the error boundary', () => {
    // SEO-SYNC-FIX-01: an unguarded awaited action let a gateway timeout
    // replace the whole workspace with the (dashboard) error boundary.
    expect(SOURCE).toMatch(/try \{\s*const result = await task;/);
    expect(SOURCE).toMatch(/\} catch \{\s*setNotice\(/);
    expect(SOURCE).toMatch(/did not reply in time/);
  });

  it('words the outcome notice for the provider’s own window', () => {
    expect(SOURCE).toMatch(/result\.window === "provider"/);
    expect(SOURCE).toMatch(/the provider's available data/);
    // "part of the range" must not be said about a provider with no range.
    expect(SOURCE).toMatch(/PART of \$\{scope\}/);
  });

  it('keeps the provider cards usable on a narrow screen', () => {
    // A single-column default that becomes two columns on a wide screen, a
    // wrapping header, and a horizontally scrollable coverage table.
    expect(SOURCE).toMatch(/grid gap-4 xl:grid-cols-2/);
    expect(SOURCE).toMatch(/flex flex-wrap items-start justify-between/);
    expect(SOURCE).toMatch(/overflow-x-auto/);
    expect(SOURCE).toMatch(/min-w-\[20rem\]/);
    expect(SOURCE).toMatch(/w-full rounded bg-\[#0F1115\]/);
  });

  it('still disables every control a provider cannot serve', () => {
    expect(SOURCE).toMatch(/!providerUsable\(item\.provider\)/);
    expect(SOURCE).toMatch(/Boolean\(refreshDue\)/);
    expect(SOURCE).toMatch(/Next refresh available/);
  });
});
