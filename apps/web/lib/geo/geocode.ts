/**
 * Address → coordinates, via OpenStreetMap's Nominatim service.
 *
 * SCOPE, DELIBERATELY NARROW
 *
 * This runs only when a signed-in editor presses "Find on map" in the venue
 * form. It is never called while rendering a public page, never called in a
 * loop, and never called on save. Nominatim is a donated service with a hard
 * rule against bulk or automated use, and an editor filling in one venue is
 * precisely the interactive case it is meant for.
 *
 * WHY IT IS SERVER-SIDE
 *
 * Calling from the browser would need `connect-src` widened and would send
 * each editor's IP and browser to a third party. From here the only thing
 * that leaves is the address text the editor typed, under a `User-Agent` that
 * names the APPLICATION and nothing else — no operator email, no account, no
 * contact details. Nominatim asks consumers to identify themselves; it does
 * not need to know who any particular person is.
 */

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'NFRGuide-VenueMap/1.0';
const TIMEOUT_MS = 8000;

/** Nominatim's published limit is one request per second. */
const COURTESY_GAP_MS = 1100;

export interface AddressParts {
  name?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
}

export interface GeocodeHit {
  latitude: number;
  longitude: number;
  /** Nominatim's own formatted name, shown so the editor can confirm the match. */
  label: string;
  /**
   * Which attempt produced this.
   *
   * `venue` means the named place itself was found. `area` means it was not,
   * and this is the town — close, but not the building. The editor is told
   * which, because a pin on a city centre presented as the arena is worse
   * than no pin at all.
   */
  precision: 'venue' | 'area';
}

export type GeocodeOutcome =
  | { ok: true; hit: GeocodeHit }
  | { ok: false; reason: 'empty-query' | 'not-found' | 'unavailable' };

/**
 * Build a search string from the parts of the venue form.
 *
 * Exported so the composition is testable without network.
 */
export function buildGeocodeQuery(parts: AddressParts): string {
  return [parts.name, parts.city, parts.state, parts.country]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean)
    .join(', ');
}

/**
 * The queries to try, best first.
 *
 * The venue NAME leads, because "Pendleton Round-Up Stadium, Pendleton,
 * Oregon" lands on the stadium while the address alone only ever lands on the
 * town. But OSM does not know every arena by the name an editor uses — real
 * example: it has "Frontier Park" and no "Frontier Park Arena" — and a single
 * named query simply returns nothing in that case. So the address alone is
 * the fallback, reported as `area` rather than passed off as the venue.
 *
 * Pure and exported: the fallback ORDER is the interesting part and it is
 * tested directly, without going near the network.
 */
export function geocodeAttempts(parts: AddressParts): { query: string; precision: GeocodeHit['precision'] }[] {
  const named = buildGeocodeQuery(parts);
  const area = buildGeocodeQuery({ city: parts.city, state: parts.state, country: parts.country });

  const attempts: { query: string; precision: GeocodeHit['precision'] }[] = [];
  if (named) attempts.push({ query: named, precision: 'venue' });
  // Only worth a second call when it actually differs from the first.
  if (area && area !== named) attempts.push({ query: area, precision: 'area' });
  return attempts;
}

/** Narrow an unknown Nominatim payload to the one row we use. */
export function readFirstHit(payload: unknown): Omit<GeocodeHit, 'precision'> | null {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  const row = payload[0] as Record<string, unknown>;
  const lat = Number(row?.lat);
  const lon = Number(row?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return {
    latitude: lat,
    longitude: lon,
    label: typeof row?.display_name === 'string' ? row.display_name : '',
  };
}

async function searchOnce(query: string): Promise<Omit<GeocodeHit, 'precision'> | null | 'unavailable'> {
  const url = new URL(NOMINATIM_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '1');
  // Ask for the English name so the label an editor confirms is readable to
  // them regardless of where the place is.
  url.searchParams.set('accept-language', 'en');

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (!res.ok) return 'unavailable';
    return readFirstHit(await res.json());
  } catch {
    // Timeout, DNS, service down — all indistinguishable to the caller.
    return 'unavailable';
  }
}

export async function geocodeVenue(parts: AddressParts): Promise<GeocodeOutcome> {
  const attempts = geocodeAttempts(parts);
  if (attempts.length === 0) return { ok: false, reason: 'empty-query' };

  let sawFailure = false;

  for (const [i, attempt] of attempts.entries()) {
    // At most two calls, a second apart, from one deliberate button press.
    if (i > 0) await new Promise((r) => setTimeout(r, COURTESY_GAP_MS));

    const result = await searchOnce(attempt.query);
    if (result === 'unavailable') { sawFailure = true; continue; }
    if (result) return { ok: true, hit: { ...result, precision: attempt.precision } };
  }

  // "Not found" and "could not ask" are different problems for the editor:
  // one means fix the address, the other means try again later.
  return { ok: false, reason: sawFailure ? 'unavailable' : 'not-found' };
}
