/**
 * A→B bicycle routing against our self-hosted Valhalla.
 *
 * Pure request building and response decoding live here; the only side effect is
 * `fetchRoute`, which takes `fetch` as a parameter so it can be tested without a network.
 * All coordinates are EPSG:4326, GeoJSON axis order [lng, lat]. Valhalla itself speaks
 * `{lat, lon}` objects and polyline6 shapes with lat first; the conversion happens only here.
 */
import type { LngLat } from './region.ts'
import { ACTIVE_PROFILE, toCostingOptions, type BicycleCostingOptions } from './profile.ts'

export const DEFAULT_ROUTING_URL = 'http://localhost:8002'

/**
 * The Valhalla base URL the app should call, or null when this build has no routing backend.
 * `VITE_ROUTING_URL` wins ('off' disables routing); otherwise only a dev server falls back to
 * the local compose stack. A production build without a URL (e.g. the static preview link)
 * must say routing is unavailable instead of failing every tap against the rider's localhost.
 */
export function resolveRoutingUrl(env: { VITE_ROUTING_URL?: string }, dev: boolean): string | null {
  const url = env.VITE_ROUTING_URL?.trim()
  if (url === 'off') return null
  if (url) return url
  return dev ? DEFAULT_ROUTING_URL : null
}

/**
 * Decode a Google-style encoded polyline into GeoJSON [lng, lat] pairs.
 * Valhalla encodes with precision 6 ("polyline6"); Google's examples use 5.
 * Throws on a truncated string instead of returning a silently wrong shape.
 */
export function decodePolyline(encoded: string, precision = 6): [number, number][] {
  const factor = 10 ** precision
  const coords: [number, number][] = []
  let index = 0
  let lat = 0
  let lng = 0

  const next = (): number => {
    let result = 0
    let shift = 0
    let byte: number
    do {
      if (index >= encoded.length) throw new Error('polyline: truncated input')
      byte = encoded.charCodeAt(index++) - 63
      if (byte < 0 || byte > 63) throw new Error(`polyline: invalid character at ${index - 1}`)
      // Multiplication instead of `<<` keeps precision past 32 bits for precision-6 deltas.
      result += (byte & 0x1f) * 2 ** shift
      shift += 5
    } while (byte >= 0x20)
    return result % 2 === 1 ? -(result + 1) / 2 : result / 2
  }

  while (index < encoded.length) {
    lat += next()
    lng += next()
    coords.push([lng / factor, lat / factor])
  }
  return coords
}

/**
 * Encode GeoJSON [lng, lat] pairs as a Google-style polyline (lat first, like Valhalla).
 * Inverse of decodePolyline at the same precision.
 */
export function encodePolyline(coords: readonly (readonly [number, number])[], precision = 6): string {
  const factor = 10 ** precision
  let out = ''
  let prevLat = 0
  let prevLng = 0
  const put = (delta: number) => {
    // Zig-zag sign encoding without `<<`, which would overflow 32 bits at precision 6.
    let v = delta < 0 ? -delta * 2 - 1 : delta * 2
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | v % 0x20) + 63)
      v = Math.floor(v / 0x20)
    }
    out += String.fromCharCode(v + 63)
  }
  for (const [lng, lat] of coords) {
    const iLat = Math.round(lat * factor)
    const iLng = Math.round(lng * factor)
    put(iLat - prevLat)
    put(iLng - prevLng)
    prevLat = iLat
    prevLng = iLng
  }
  return out
}

export interface RouteRequest {
  locations: { lat: number; lon: number; type: 'break' }[]
  costing: 'bicycle'
  costing_options: { bicycle: BicycleCostingOptions }
  units: 'kilometers'
  directions_type: 'none'
}

/**
 * Build a Valhalla `/route` request body for a bicycle trip from origin to destination,
 * costed with our rider profile (src/lib/profile.ts), the same one the golden gate checks.
 */
export function buildRouteRequest(
  origin: LngLat,
  destination: LngLat,
  costingOptions: BicycleCostingOptions = toCostingOptions(ACTIVE_PROFILE.prefs),
): RouteRequest {
  for (const p of [origin, destination]) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new Error(`routing: non-finite coordinate ${JSON.stringify(p)}`)
    }
  }
  return {
    locations: [origin, destination].map(([lng, lat]) => ({ lat, lon: lng, type: 'break' as const })),
    costing: 'bicycle',
    costing_options: { bicycle: costingOptions },
    units: 'kilometers',
    // Turn-by-turn text is a later queue item; the shape and summary are enough here.
    directions_type: 'none',
  }
}

/**
 * Full `/route` URL. The request goes as `GET ?json=` so the browser sends a simple
 * request with no CORS preflight (Valhalla answers `Access-Control-Allow-Origin: *`).
 */
export function routeUrl(baseUrl: string, request: RouteRequest): string {
  return `${baseUrl.replace(/\/+$/, '')}/route?json=${encodeURIComponent(JSON.stringify(request))}`
}

export interface Route {
  /** GeoJSON LineString coordinates, [lng, lat]. */
  coordinates: [number, number][]
  distanceKm: number
  durationS: number
}

interface ValhallaRouteResponse {
  trip?: {
    status?: number
    summary?: { length?: number; time?: number }
    legs?: { shape?: string }[]
  }
  error?: string
  error_code?: number
}

/** Turn a Valhalla `/route` JSON response into a Route, or throw with Valhalla's message. */
export function parseRouteResponse(body: unknown): Route {
  const res = (body ?? {}) as ValhallaRouteResponse
  if (res.error || res.error_code) {
    throw new Error(`routing: ${res.error ?? 'error'}${res.error_code ? ` (${res.error_code})` : ''}`)
  }
  const trip = res.trip
  const legs = trip?.legs ?? []
  const length = trip?.summary?.length
  const time = trip?.summary?.time
  if (!trip || legs.length === 0 || typeof length !== 'number' || typeof time !== 'number') {
    throw new Error('routing: malformed response (no trip, legs or summary)')
  }
  const coordinates: [number, number][] = []
  for (const leg of legs) {
    if (typeof leg.shape !== 'string') throw new Error('routing: leg without shape')
    const pts = decodePolyline(leg.shape, 6)
    // Consecutive legs share their junction point; drop the duplicate.
    coordinates.push(...(coordinates.length > 0 ? pts.slice(1) : pts))
  }
  if (coordinates.length < 2) throw new Error('routing: route shape has fewer than 2 points')
  return { coordinates, distanceKm: length, durationS: time }
}

export async function fetchRoute(
  baseUrl: string,
  origin: LngLat,
  destination: LngLat,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Route> {
  const res = await fetchImpl(routeUrl(baseUrl, buildRouteRequest(origin, destination)), { signal })
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new Error(`routing: HTTP ${res.status} with a non-JSON body`)
  }
  // Valhalla reports "no route" as HTTP 400 with a JSON error; surface its message.
  if (!res.ok && !(body as ValhallaRouteResponse)?.error) {
    throw new Error(`routing: HTTP ${res.status}`)
  }
  return parseRouteResponse(body)
}

/** "850 מ׳" under a kilometre, otherwise "4.2 ק״מ". */
export function formatDistance(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)} מ׳`
  return `${km.toFixed(1)} ק״מ`
}

/** "12 דק׳", or "1 ש׳ 05 דק׳" from an hour up. Rounds to the nearest minute, minimum 1. */
export function formatDuration(seconds: number): string {
  const mins = Math.max(1, Math.round(seconds / 60))
  if (mins < 60) return `${mins} דק׳`
  return `${Math.floor(mins / 60)} ש׳ ${String(mins % 60).padStart(2, '0')} דק׳`
}

export type TripPoints = { origin: LngLat | null; destination: LngLat | null }

/**
 * Tap state machine: first tap sets the origin, second the destination, a third tap
 * starts a new trip from the tapped point.
 */
export function nextTripPoints(prev: TripPoints, tap: LngLat): TripPoints {
  if (!prev.origin || prev.destination) return { origin: tap, destination: null }
  return { origin: prev.origin, destination: tap }
}
