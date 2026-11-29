import React from 'react';
import { planMap, osmPlaceUrl, isUsableCoordinate, TILE_SIZE } from '../lib/geo/slippyTiles';

interface VenueMapProps {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  /** Named so the marker and the outbound link say WHICH place this is. */
  name: string;
  /** "Cheyenne, Wyoming, United States" — used in the accessible name. */
  place?: string | null;
  zoom?: number;
  /** The frame's design size. Only its RATIO survives; see the note below. */
  width?: number;
  height?: number;
  className?: string;
}

/**
 * A map of where a venue actually is.
 *
 * It is a PICTURE, not a slippy map: no panning, no zooming, no map library,
 * and no JavaScript at all. Every tile is served by our own origin (see
 * `app/api/map-tile/`), so the page needs no CSP change and no third party
 * learns that someone looked at this venue. A reader who wants to explore has
 * the link underneath — the point at which they CHOOSE to go to OpenStreetMap.
 *
 * HOW IT STAYS RESPONSIVE WITHOUT SCRIPT
 *
 * `planMap` works in pixels, but every position and size below is written as
 * a PERCENTAGE of that planned box, and the box is `w-full` with the planned
 * aspect ratio. So the whole map scales with its column and the marker stays
 * exactly on its coordinate at any width — no transform, no container query,
 * no resize listener. `width`/`height` therefore choose the SHAPE and how much
 * ground is covered, not the rendered size.
 *
 * Renders nothing without usable coordinates, so a venue whose latitude and
 * longitude have not been filled in gets no empty grey box.
 */
export function VenueMap({
  latitude,
  longitude,
  name,
  place,
  zoom = 15,
  width = 720,
  height = 320,
  className = '',
}: VenueMapProps) {
  if (!isUsableCoordinate(latitude, longitude)) return null;
  const lat = latitude as number;
  const lon = longitude as number;

  const plan = planMap(lat, lon, zoom, width, height);
  const pctX = (px: number) => `${(px / plan.width) * 100}%`;
  const pctY = (px: number) => `${(px / plan.height) * 100}%`;

  return (
    <figure className={className}>
      <div
        className="relative w-full overflow-hidden rounded-sm border border-stone-200 bg-stone-200"
        style={{ aspectRatio: `${plan.width} / ${plan.height}` }}
        role="img"
        aria-label={`Map showing the location of ${name}${place ? ` in ${place}` : ''}`}
      >
        {plan.tiles.map((t) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={`${t.z}/${t.x}/${t.y}`}
            src={`/api/map-tile/${t.z}/${t.x}/${t.y}.png`}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
            draggable={false}
            className="absolute max-w-none select-none"
            style={{
              left: pctX(t.left),
              top: pctY(t.top),
              // One extra pixel each way. Percentage positions round
              // independently per tile, and without the overlap that rounding
              // shows as hairline seams across the map on some zoom levels.
              width: pctX(TILE_SIZE + 1),
              height: pctY(TILE_SIZE + 1),
            }}
          />
        ))}

        {/*
          The marker, drawn rather than fetched — a pin image would be another
          request for a few pixels of artwork. `-translate-x-1/2` with a full
          `-translate-y-full` puts the POINT of the pin on the coordinate,
          which is how a reader reads it.
        */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full"
          style={{ left: pctX(plan.markerLeft), top: pctY(plan.markerTop) }}
        >
          <svg width="26" height="34" viewBox="0 0 26 34" fill="none" className="drop-shadow-md">
            <path
              d="M13 1C6.9 1 2 5.9 2 12c0 7.7 9.4 19.2 10.2 20.2a1 1 0 0 0 1.6 0C14.6 31.2 24 19.7 24 12 24 5.9 19.1 1 13 1Z"
              fill="#8B5E3C"
              stroke="#fff"
              strokeWidth="2"
            />
            <circle cx="13" cy="12" r="4.2" fill="#fff" />
          </svg>
        </span>

        {/*
          OSM's licence requires visible credit wherever its tiles are shown,
          so it sits inside the frame, where the tiles are.
        */}
        <span className="absolute bottom-0 right-0 z-10 bg-white/80 px-1.5 py-0.5 text-[10px] text-stone-700">
          ©{' '}
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer nofollow"
            className="underline hover:text-[#8B5E3C]"
          >
            OpenStreetMap
          </a>{' '}
          contributors
        </span>
      </div>

      <figcaption className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-stone-600">
        <span className="font-mono">
          {lat.toFixed(5)}, {lon.toFixed(5)}
        </span>
        <a
          href={osmPlaceUrl(lat, lon, zoom)}
          target="_blank"
          rel="noreferrer nofollow"
          className="font-semibold text-[#8B5E3C] hover:underline"
        >
          Open in maps ↗
        </a>
      </figcaption>
    </figure>
  );
}
