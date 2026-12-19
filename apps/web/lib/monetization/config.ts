import 'server-only';
import { prisma } from '../db';

/**
 * Monetization configuration (Batch 08 §9/§18/§19). Single JSON row in
 * `MonetizationConfiguration` (key = "settings"). Everything external is OFF by
 * default (owner-gated, §30): no AdSense script, no publisher id, no click tracking.
 */
export interface MonetizationSettings {
  adsenseEnabled: boolean;
  adsensePublisherId: string | null;
  clickTrackingEnabled: boolean;
  siteDisclosureEnabled: boolean;
}

export const DEFAULT_MONETIZATION_SETTINGS: MonetizationSettings = {
  adsenseEnabled: false,
  adsensePublisherId: null,
  clickTrackingEnabled: false,
  siteDisclosureEnabled: true,
};

export const MONETIZATION_CONFIG_KEY = 'settings';

/**
 * NFR-FINAL-01.02 / Workstream C — advertisement DELIVERY is not implemented.
 *
 * WHAT WAS WRONG. `adsenseEnabled` read as an operational switch, and the admin
 * reported a stored publisher id as "Configured" and ticked it in the readiness
 * checklist. Nothing in the codebase ever rendered that id: there is no
 * AdSense loader, no `adsbygoogle` push and no `<ins>` unit anywhere. Enabling
 * ads therefore published a dashed "Ad space reserved" box to real visitors and
 * earned nothing, while the admin presented the integration as ready.
 *
 * WHAT THIS CONSTANT IS. The single, honest answer to "can this deployment
 * serve an advertisement?", and it is `false` because no delivery code exists —
 * not because of a setting. Storing a publisher id, enabling a placement and
 * flipping `adsenseEnabled` are all PLANNING actions; none of them makes this
 * true. Implementing real delivery is deferred by owner decision, and the day
 * it lands this constant is what changes, in the same commit as the loader.
 *
 * Configuration is deliberately preserved and untouched: placements, the
 * publisher id and the enabled flag all keep their stored values so the
 * planning work already done survives.
 */
export const AD_DELIVERY_IMPLEMENTED = false;

/** Shown wherever the admin would otherwise imply ads are operational. */
export const AD_DELIVERY_STATUS_NOTE =
  'Advertisement delivery is not implemented. Placement and publisher-id settings are stored for planning only: no ad script is loaded, no ad unit is rendered, and nothing is served to visitors or earns revenue.';

export async function getMonetizationSettings(): Promise<MonetizationSettings> {
  const row = await prisma.monetizationConfiguration.findUnique({ where: { key: MONETIZATION_CONFIG_KEY } });
  const stored = (row?.value as Partial<MonetizationSettings> | undefined) ?? {};
  return { ...DEFAULT_MONETIZATION_SETTINGS, ...stored };
}
