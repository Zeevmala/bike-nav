/** Where the ride tileset lives, and how a ride is addressed in the URL. Pure; no DOM. */
import { inBBox, LAUNCH_REGION, type LngLat } from '../region.ts'

export interface RideEnv {
  /** URL of the ride PMTiles hosted elsewhere, or `off` to hide the ride. */
  VITE_RIDE_URL?: string
}

/**
 * URL of the ride tileset, or null when this build has no ride: `VITE_RIDE_URL` when set
 * (`off` hides the ride), else `<base>ride.pmtiles` when pipeline/build_ride.sh had written
 * public/ride.pmtiles before the build. Like routing, a build without it simply does not
 * offer the feature; nothing is probed at run time.
 */
export function resolveRide(env: RideEnv, base = '/', tilesBuilt = false): string | null {
  const v = env.VITE_RIDE_URL?.trim()
  if (v === 'off') return null
  if (v) return v
  return tilesBuilt ? `${base.endsWith('/') ? base : `${base}/`}ride.pmtiles` : null
}

/** Where a ride starts when nothing else says: Habima Square, at the head of Rothschild Boulevard. */
export const DEFAULT_RIDE_START: LngLat = [34.7791, 32.0722]

export interface RideLink {
  start: LngLat
  /** Compass bearing in degrees, when the link carries one. */
  bearing: number | null
}

/**
 * Parse `#ride`, `#ride=lng,lat` or `#ride=lng,lat,bearing` (EPSG:4326, GeoJSON order).
 * A point outside the launch region, or anything unreadable, falls back to the default
 * start: a link never drops the rider in an empty scene. Not a ride link → null.
 */
export function parseRideHash(hash: string): RideLink | null {
  const m = /^#?ride(?:=([^&]*))?$/.exec(hash.trim())
  if (!m) return null
  const parts = (m[1] ?? '').split(',').map((s) => Number(s))
  const [lng, lat, bearing] = parts
  if (parts.length >= 2 && Number.isFinite(lng) && Number.isFinite(lat) && inBBox([lng, lat], LAUNCH_REGION.bbox)) {
    return { start: [lng, lat], bearing: parts.length >= 3 && Number.isFinite(bearing) ? ((bearing % 360) + 360) % 360 : null }
  }
  return { start: DEFAULT_RIDE_START, bearing: null }
}

export function formatRideHash(start: LngLat, bearingDeg?: number): string {
  const r = (v: number) => v.toFixed(5)
  return `#ride=${r(start[0])},${r(start[1])}${bearingDeg === undefined ? '' : `,${Math.round(bearingDeg)}`}`
}
