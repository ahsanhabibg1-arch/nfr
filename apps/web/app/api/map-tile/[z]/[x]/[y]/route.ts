import { NextResponse } from 'next/server';
import { isValidTile } from '@/lib/geo/slippyTiles';

/**
 * Serve one OpenStreetMap tile from OUR origin.
 *
 * WHY THIS ROUTE EXISTS AT ALL
 *
 * A venue map could be an openstreetmap.org iframe in two lines. It is this
 * instead for two reasons, in this order:
 *
 *   1. `frame-src` is `'self'`, and two guardrails exist to keep it that way.
 *      An embed would need a host appended to it.
 *   2. An embed — or even a direct <img> to tile.openstreetmap.org — sends
 *      every venue-page visitor's IP address, and the page they are on, to a
 *      third party before they have asked for a map. Proxying means only this
 *      server ever contacts OSM. Visitors stay our business.
 *
 * WHAT KEEPS THIS FROM BECOMING AN OPEN PROXY
 *
 * The upstream URL is BUILT here from three integers, never taken from the
 * request, and `isValidTile` rejects anything that is not a real tile address
 * at a sane zoom before a single byte goes out. There is no path, host or
 * query parameter a caller can influence.
 *
 * CACHING IS A CONDITION OF USE, NOT AN OPTIMISATION
 *
 * The OSM Foundation runs its tile servers on donations and its usage policy
 * requires that a consumer cache and identify itself. Tiles are immutable for
 * our purposes, so the response is cached hard at every layer and the outbound
 * request carries a `User-Agent` naming this application. The site has a
 * handful of venues; after the first visitor the cache serves essentially all
 * of them.
 */

/** Upstream tile host. Never interpolated from a request — see above. */
const TILE_HOST = 'https://tile.openstreetmap.org';

/**
 * OSM asks consumers to identify themselves. Deliberately the APPLICATION's
 * name and nothing else: no operator email, no account, no per-visitor detail.
 */
const USER_AGENT = 'NFRGuide-VenueMap/1.0';

/** A tile never changes meaningfully; a year is the policy-friendly maximum. */
const CACHE_CONTROL = 'public, max-age=31536000, s-maxage=31536000, immutable';

/** Don't let a slow tile server hold a request open. */
const UPSTREAM_TIMEOUT_MS = 8000;

/**
 * A 1x1 transparent PNG, served when a tile cannot be fetched.
 *
 * A failed tile must not produce a broken-image icon or a 500 on a page whose
 * actual subject is a rodeo venue: the map simply has a gap, the surrounding
 * card still renders, and the coordinates and the outbound link still work.
 */
const BLANK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function blank(status: number): NextResponse {
  return new NextResponse(new Uint8Array(BLANK_PNG), {
    status,
    headers: {
      'Content-Type': 'image/png',
      // Briefly, not for a year: a transient upstream failure should not be
      // frozen into every cache in front of us.
      'Cache-Control': 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ z: string; x: string; y: string }> },
) {
  const { z, x, y } = await params;

  // `y` arrives with the extension that makes the URL look like an image.
  const zNum = Number(z);
  const xNum = Number(x);
  const yNum = Number(y.replace(/\.png$/i, ''));

  if (!isValidTile(zNum, xNum, yNum)) return blank(400);

  try {
    const upstream = await fetch(`${TILE_HOST}/${zNum}/${xNum}/${yNum}.png`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'image/png,image/*' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      // Next's own fetch cache, on top of the response headers below.
      next: { revalidate: 31536000 },
    });

    if (!upstream.ok) return blank(502);

    const body = await upstream.arrayBuffer();
    return new NextResponse(body, {
      status: 200,
      headers: {
        'Content-Type': upstream.headers.get('content-type') ?? 'image/png',
        'Cache-Control': CACHE_CONTROL,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    // Timeout, DNS, upstream down — all the same to the page: a missing tile.
    return blank(504);
  }
}
