/**
 * Web-Mercator tile arithmetic for the venue map.
 *
 * WHY THE MAP IS BUILT FROM TILES RATHER THAN AN EMBED
 *
 * The obvious way to put OpenStreetMap on a page is its `export/embed.html`
 * iframe. This codebase cannot: `frame-src` is `'self'`, and TWO guardrails
 * (`stage06-frame-headers`, `stage09-ownership-and-privacy`) exist specifically
 * to stop a host being appended to it. That restriction is also doing real
 * work here — an embed would hand every venue-page visitor's IP address to a
 * third party on page load.
 *
 * So the map is assembled from map tiles that OUR origin serves
 * (`/api/map-tile/...`), which keeps `img-src 'self'` sufficient, leaves the
 * CSP untouched, and means only our server ever talks to openstreetmap.org.
 * The trade is that the result does not pan or zoom; it is a picture of a
 * place, which is what a venue page needs.
 *
 * Everything here is pure so the geometry can be tested without a browser,
 * a network or a DOM.
 */

/** One OSM tile is 256x256 CSS pixels at every zoom level. */
export const TILE_SIZE = 256;

/**
 * Zoom bounds.
 *
 * Below 2 the whole world repeats horizontally inside one viewport and the
 * marker stops meaning anything; above 19 the public OSM tile servers have no
 * data for most of the planet. Callers pass intent, not a trusted number — the
 * route handler takes `z` straight off a URL — so this is a clamp, not an
 * assertion.
 */
export const MIN_ZOOM = 2;
export const MAX_ZOOM = 19;

/** Latitude beyond which the Mercator projection runs off to infinity. */
const MAX_LATITUDE = 85.05112878;

export interface TilePlacement {
  /** Tile coordinates, already wrapped/clamped into the valid range for `z`. */
  z: number;
  x: number;
  y: number;
  /** Where this tile's top-left corner sits inside the viewport, in CSS px. */
  left: number;
  top: number;
}

export interface MapPlan {
  zoom: number;
  width: number;
  height: number;
  tiles: TilePlacement[];
  /** The requested point, in viewport pixels — where the marker is drawn. */
  markerLeft: number;
  markerTop: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** True only for a finite coordinate pair inside the real world's bounds. */
export function isUsableCoordinate(lat: unknown, lon: unknown): lat is number {
  return (
    typeof lat === 'number' && Number.isFinite(lat) && Math.abs(lat) <= 90 &&
    typeof lon === 'number' && Number.isFinite(lon) && Math.abs(lon) <= 180
  );
}

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return MIN_ZOOM;
  return clamp(Math.round(z), MIN_ZOOM, MAX_ZOOM);
}

/**
 * Project a coordinate to GLOBAL pixel space at `zoom` — the whole world is
 * `256 * 2^zoom` pixels square, with (0,0) at the north-west corner.
 */
export function project(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const n = TILE_SIZE * 2 ** zoom;
  const safeLat = clamp(lat, -MAX_LATITUDE, MAX_LATITUDE);
  const rad = (safeLat * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    // The standard Mercator y, written with Math.log(tan + sec) rather than
    // atanh(sin) because the two disagree in the last bits near the poles and
    // this is the form every tile server's own documentation uses.
    y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
  };
}

/**
 * Is this a tile that could exist at this zoom?
 *
 * `x` wraps (the world is a cylinder) but `y` does not — asking for a row
 * above the north edge is a malformed request, not a wrap. The route handler
 * uses this to refuse a URL before making any outbound call, so a crafted
 * path cannot turn our origin into a general-purpose proxy.
 */
export function isValidTile(z: number, x: number, y: number): boolean {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (z < MIN_ZOOM || z > MAX_ZOOM) return false;
  const n = 2 ** z;
  return x >= 0 && x < n && y >= 0 && y < n;
}

/**
 * Work out every tile needed to fill a `width` x `height` viewport centred on
 * a coordinate, and where each one goes.
 *
 * The viewport is centred on the point, so the marker is always at the middle
 * — but the TILES are not aligned to it, which is the whole reason this
 * function exists: each tile is offset by the fractional part of the centre's
 * position, so the map is seamless instead of snapping to a 256px grid.
 */
export function planMap(
  lat: number,
  lon: number,
  zoom: number,
  width: number,
  height: number,
): MapPlan {
  const z = clampZoom(zoom);
  const n = 2 ** z;
  const centre = project(lat, lon, z);

  // North-west corner of the viewport, in global pixels.
  const originX = centre.x - width / 2;
  const originY = centre.y - height / 2;

  const firstCol = Math.floor(originX / TILE_SIZE);
  const lastCol = Math.floor((originX + width - 1) / TILE_SIZE);
  const firstRow = Math.floor(originY / TILE_SIZE);
  const lastRow = Math.floor((originY + height - 1) / TILE_SIZE);

  const tiles: TilePlacement[] = [];
  for (let col = firstCol; col <= lastCol; col += 1) {
    for (let row = firstRow; row <= lastRow; row += 1) {
      // Rows off the top or bottom of the world have no tile; the backdrop
      // shows through, which is correct — there is nothing there to draw.
      if (row < 0 || row >= n) continue;
      tiles.push({
        z,
        // Columns wrap: a viewport straddling the antimeridian is ordinary.
        x: ((col % n) + n) % n,
        y: row,
        left: col * TILE_SIZE - originX,
        top: row * TILE_SIZE - originY,
      });
    }
  }

  return { zoom: z, width, height, tiles, markerLeft: width / 2, markerTop: height / 2 };
}

/**
 * A link to the same place on openstreetmap.org, for a reader who wants to pan,
 * zoom or get directions. A LINK, not an embed: nothing is requested from
 * openstreetmap.org until the reader chooses to go there.
 */
export function osmPlaceUrl(lat: number, lon: number, zoom = 15): string {
  const z = clampZoom(zoom);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=${z}/${lat}/${lon}`;
}
