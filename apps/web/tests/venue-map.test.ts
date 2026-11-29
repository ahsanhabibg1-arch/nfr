import { describe, it, expect } from 'vitest';
import {
  planMap,
  project,
  isValidTile,
  clampZoom,
  isUsableCoordinate,
  osmPlaceUrl,
  TILE_SIZE,
  MIN_ZOOM,
  MAX_ZOOM,
} from '../lib/geo/slippyTiles';
import { buildGeocodeQuery, geocodeAttempts, readFirstHit } from '../lib/geo/geocode';

/**
 * The venue map is assembled from tiles our own origin serves, because
 * `frame-src` is `'self'` and an OpenStreetMap iframe would need that widened
 * — and because an embed hands every visitor's IP to a third party on page
 * load. That decision puts the map's geometry in our code, so it is tested
 * here rather than trusted to a library.
 */
describe('venue map — Web Mercator projection', () => {
  it('puts the origin of the world at the north-west corner', () => {
    // At zoom 0 the whole world is one 256px tile: (-180, ~85.05) is its corner.
    const nw = project(85.05112878, -180, 0);
    expect(nw.x).toBeCloseTo(0, 5);
    expect(nw.y).toBeCloseTo(0, 5);
  });

  it('puts null island at the exact centre of the world', () => {
    const c = project(0, 0, 0);
    expect(c.x).toBeCloseTo(TILE_SIZE / 2, 6);
    expect(c.y).toBeCloseTo(TILE_SIZE / 2, 6);
  });

  it('doubles the world with every zoom level', () => {
    const a = project(40, -100, 5);
    const b = project(40, -100, 6);
    expect(b.x).toBeCloseTo(a.x * 2, 6);
    expect(b.y).toBeCloseTo(a.y * 2, 6);
  });

  it('clamps beyond the Mercator limit rather than returning Infinity', () => {
    // tan(90°) is unbounded; an unclamped projection returns Infinity here and
    // every tile offset downstream becomes NaN.
    for (const lat of [90, -90, 89.9, -89.9]) {
      const p = project(lat, 0, 10);
      expect(Number.isFinite(p.y), `lat ${lat} must project finitely`).toBe(true);
    }
  });
});

describe('venue map — tile validation refuses anything that is not a tile', () => {
  it('accepts a real tile address', () => {
    expect(isValidTile(15, 5000, 12000)).toBe(true);
  });

  it('refuses out-of-range rows and columns', () => {
    expect(isValidTile(2, -1, 0)).toBe(false);
    expect(isValidTile(2, 0, -1)).toBe(false);
    expect(isValidTile(2, 4, 0)).toBe(false); // 2^2 = 4, so 4 is one past the end
    expect(isValidTile(2, 0, 4)).toBe(false);
  });

  it('refuses zooms outside the supported band', () => {
    expect(isValidTile(MIN_ZOOM - 1, 0, 0)).toBe(false);
    expect(isValidTile(MAX_ZOOM + 1, 0, 0)).toBe(false);
  });

  it('refuses non-integers, which is what a crafted URL supplies', () => {
    for (const bad of [NaN, Infinity, 1.5]) {
      expect(isValidTile(10, bad, 10), `x=${bad}`).toBe(false);
      expect(isValidTile(10, 10, bad), `y=${bad}`).toBe(false);
      expect(isValidTile(bad, 10, 10), `z=${bad}`).toBe(false);
    }
  });

  it('clamps a zoom rather than trusting it', () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
    expect(clampZoom(NaN)).toBe(MIN_ZOOM);
    expect(clampZoom(15)).toBe(15);
  });
});

describe('venue map — the plan covers the viewport and centres the marker', () => {
  const lat = 41.1399;
  const lon = -104.8202; // Frontier Park Arena, Cheyenne

  it('places the marker at the centre, which is where the coordinate is', () => {
    const plan = planMap(lat, lon, 15, 720, 320);
    expect(plan.markerLeft).toBe(360);
    expect(plan.markerTop).toBe(160);
  });

  it('emits tiles that cover every pixel of the viewport with no hole', () => {
    const plan = planMap(lat, lon, 15, 720, 320);
    // Sample a grid of points; each must fall inside some tile's box.
    for (let px = 0; px < 720; px += 40) {
      for (let py = 0; py < 320; py += 40) {
        const covered = plan.tiles.some(
          (t) => px >= t.left && px < t.left + TILE_SIZE && py >= t.top && py < t.top + TILE_SIZE,
        );
        expect(covered, `pixel ${px},${py} is uncovered`).toBe(true);
      }
    }
  });

  it('emits only addressable tiles, so every URL the page builds is valid', () => {
    for (const [la, lo] of [[41.1, -104.8], [0, 0], [-33.9, 151.2], [64.1, -21.9]]) {
      const plan = planMap(la, lo, 15, 720, 320);
      for (const t of plan.tiles) {
        expect(isValidTile(t.z, t.x, t.y), `${t.z}/${t.x}/${t.y} from ${la},${lo}`).toBe(true);
      }
    }
  });

  it('wraps columns at the antimeridian instead of asking for a negative tile', () => {
    const plan = planMap(0, 180, 4, 720, 320);
    expect(plan.tiles.length).toBeGreaterThan(0);
    for (const t of plan.tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThan(2 ** 4);
    }
  });

  it('omits rows off the top of the world rather than requesting them', () => {
    // Zoomed right out near the north edge, the viewport extends past row 0.
    const plan = planMap(85, 0, MIN_ZOOM, 720, 320);
    for (const t of plan.tiles) {
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThan(2 ** MIN_ZOOM);
    }
  });
});

describe('venue map — coordinates are only used when they are real', () => {
  it('accepts a genuine pair', () => {
    expect(isUsableCoordinate(41.1399, -104.8202)).toBe(true);
    expect(isUsableCoordinate(0, 0)).toBe(true);
  });

  it('rejects absent, non-numeric and out-of-range values', () => {
    // Every venue in the database had both fields null, so this is the
    // ordinary case, not an edge one: the map must simply not render.
    expect(isUsableCoordinate(null, null)).toBe(false);
    expect(isUsableCoordinate(undefined, undefined)).toBe(false);
    expect(isUsableCoordinate('41.1', '-104.8')).toBe(false);
    expect(isUsableCoordinate(NaN, 0)).toBe(false);
    expect(isUsableCoordinate(91, 0)).toBe(false);
    expect(isUsableCoordinate(0, 181)).toBe(false);
  });

  it('links out to OpenStreetMap rather than embedding it', () => {
    const url = osmPlaceUrl(41.1399, -104.8202, 15);
    expect(url.startsWith('https://www.openstreetmap.org/')).toBe(true);
    expect(url).toContain('mlat=41.1399');
    expect(url).toContain('mlon=-104.8202');
  });
});

describe('venue geocoding — query composition and response reading', () => {
  it('leads with the venue name, so the pin lands on the arena not the town', () => {
    const q = buildGeocodeQuery({ name: 'Frontier Park Arena', city: 'Cheyenne', state: 'Wyoming', country: 'United States' });
    expect(q).toBe('Frontier Park Arena, Cheyenne, Wyoming, United States');
  });

  it('skips the parts an editor has not filled in', () => {
    expect(buildGeocodeQuery({ name: 'GMC Stadium', city: '', state: null, country: 'Canada' }))
      .toBe('GMC Stadium, Canada');
    expect(buildGeocodeQuery({})).toBe('');
  });

  it('reads the first hit and converts the string coordinates', () => {
    const hit = readFirstHit([{ lat: '41.1399', lon: '-104.8202', display_name: 'Frontier Park, Cheyenne' }]);
    expect(hit).toEqual({ latitude: 41.1399, longitude: -104.8202, label: 'Frontier Park, Cheyenne' });
  });

  /*
    The fallback is not hypothetical. Checked against the live service while
    building this: "Pendleton Round-Up Stadium, Pendleton, Oregon, United
    States" and "GMC Stadium, Calgary, Alberta, Canada" both resolve to the
    venue, but "Frontier Park Arena, Cheyenne, Wyoming, United States" returns
    NOTHING — OSM holds that place as "Frontier Park". Without a second,
    address-only attempt that venue could never get a pin.
  */
  it('falls back from the named venue to the address alone', () => {
    expect(geocodeAttempts({ name: 'Frontier Park Arena', city: 'Cheyenne', state: 'Wyoming', country: 'United States' }))
      .toEqual([
        { query: 'Frontier Park Arena, Cheyenne, Wyoming, United States', precision: 'venue' },
        { query: 'Cheyenne, Wyoming, United States', precision: 'area' },
      ]);
  });

  it('does not ask the same question twice when there is no venue name', () => {
    expect(geocodeAttempts({ city: 'Cheyenne', state: 'Wyoming', country: 'United States' }))
      .toEqual([{ query: 'Cheyenne, Wyoming, United States', precision: 'venue' }]);
  });

  it('has nothing to try when the form is empty', () => {
    expect(geocodeAttempts({})).toEqual([]);
    expect(geocodeAttempts({ name: '  ' })).toEqual([]);
  });

  it('returns null for an empty, malformed or out-of-range response', () => {
    expect(readFirstHit([])).toBeNull();
    expect(readFirstHit(null)).toBeNull();
    expect(readFirstHit({ lat: '1', lon: '2' })).toBeNull(); // object, not an array
    expect(readFirstHit([{ lat: 'nowhere', lon: '2' }])).toBeNull();
    expect(readFirstHit([{ lat: '95', lon: '2' }])).toBeNull();
  });
});
