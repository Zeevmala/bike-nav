import { describe, expect, it, vi } from 'vitest'
import {
  buildRouteRequest,
  decodePolyline,
  DEFAULT_ROUTING_URL,
  fetchRoute,
  formatDistance,
  formatDuration,
  nextTripPoints,
  parseRouteResponse,
  resolveRoutingUrl,
  routeUrl,
} from './routing.ts'
import type { LngLat } from './region.ts'
import { ACTIVE_PROFILE, toCostingOptions } from './profile.ts'

const HABIMA: LngLat = [34.7799, 32.0727]
const TAU: LngLat = [34.8044, 32.1133]
// Habima → (34.781234, 32.075001) → TAU at precision 6, encoded by an independent encoder.
const HABIMA_TAU_6 = 'w~pd|@wnxiaAynCkrAuxiA{fl@'

describe('decodePolyline', () => {
  it("decodes Google's reference polyline at precision 5 into [lng, lat]", () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5)).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ])
  })

  it('decodes a Valhalla polyline6 shape (default precision)', () => {
    const pts = decodePolyline(HABIMA_TAU_6)
    expect(pts).toHaveLength(3)
    expect(pts[0]).toEqual([34.7799, 32.0727])
    expect(pts[1][0]).toBeCloseTo(34.781234, 6)
    expect(pts[1][1]).toBeCloseTo(32.075001, 6)
    expect(pts[2]).toEqual([34.8044, 32.1133])
  })

  it('returns no points for an empty string and throws on truncated or invalid input', () => {
    expect(decodePolyline('')).toEqual([])
    expect(() => decodePolyline(HABIMA_TAU_6.slice(0, 3))).toThrow(/truncated/)
    expect(() => decodePolyline('~~~ ')).toThrow(/invalid/)
  })
})

describe('buildRouteRequest / routeUrl', () => {
  it('builds a bicycle request with Valhalla lat/lon order', () => {
    const req = buildRouteRequest(HABIMA, TAU)
    expect(req.costing).toBe('bicycle')
    expect(req.locations).toEqual([
      { lat: 32.0727, lon: 34.7799, type: 'break' },
      { lat: 32.1133, lon: 34.8044, type: 'break' },
    ])
  })

  it('costs the route with the active rider profile', () => {
    const req = buildRouteRequest(HABIMA, TAU)
    expect(req.costing_options).toEqual({ bicycle: toCostingOptions(ACTIVE_PROFILE.prefs) })
    const json = JSON.parse(decodeURIComponent(routeUrl('http://x', req).split('?json=')[1]))
    expect(json.costing_options.bicycle.use_roads).toBe(ACTIVE_PROFILE.prefs.trafficTolerance)
  })

  it('rejects non-finite coordinates', () => {
    expect(() => buildRouteRequest([NaN, 32], TAU)).toThrow(/non-finite/)
  })

  it('encodes the request as a GET ?json= URL and trims trailing slashes', () => {
    const url = routeUrl('http://localhost:8002/', buildRouteRequest(HABIMA, TAU))
    expect(url.startsWith('http://localhost:8002/route?json=')).toBe(true)
    const json = JSON.parse(decodeURIComponent(url.split('?json=')[1]))
    expect(json.costing).toBe('bicycle')
  })
})

describe('parseRouteResponse', () => {
  const ok = { trip: { status: 0, summary: { length: 5.123, time: 1260 }, legs: [{ shape: HABIMA_TAU_6 }] } }

  it('returns coordinates, distance and time', () => {
    const r = parseRouteResponse(ok)
    expect(r.distanceKm).toBe(5.123)
    expect(r.durationS).toBe(1260)
    expect(r.coordinates[0]).toEqual(HABIMA)
    expect(r.coordinates.at(-1)).toEqual(TAU)
  })

  it('joins multi-leg shapes without duplicating the junction', () => {
    const leg = { shape: HABIMA_TAU_6 }
    const r = parseRouteResponse({ trip: { summary: { length: 1, time: 1 }, legs: [leg, leg] } })
    expect(r.coordinates).toHaveLength(5)
  })

  it("surfaces Valhalla's error message", () => {
    expect(() => parseRouteResponse({ error_code: 442, error: 'No path could be found for input' })).toThrow(
      /No path could be found.*442/,
    )
  })

  it('throws on a malformed response', () => {
    expect(() => parseRouteResponse({})).toThrow(/malformed/)
    expect(() => parseRouteResponse({ trip: { summary: { length: 1, time: 1 }, legs: [{}] } })).toThrow(/shape/)
  })
})

describe('fetchRoute', () => {
  it('requests the Valhalla URL and parses the body', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ trip: { summary: { length: 5, time: 1200 }, legs: [{ shape: HABIMA_TAU_6 }] } }),
    )
    const r = await fetchRoute('http://v:8002', HABIMA, TAU, fetchImpl as unknown as typeof fetch)
    expect(r.distanceKm).toBe(5)
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toMatch(/^http:\/\/v:8002\/route\?json=/)
  })

  it('reports a 400 with a Valhalla error body as that error', async () => {
    const fetchImpl = async () => Response.json({ error_code: 171, error: 'No suitable edges near location' }, { status: 400 })
    await expect(fetchRoute('http://v', HABIMA, TAU, fetchImpl as typeof fetch)).rejects.toThrow(/No suitable edges/)
  })

  it('reports a non-JSON failure by HTTP status', async () => {
    const fetchImpl = async () => new Response('Bad Gateway', { status: 502 })
    await expect(fetchRoute('http://v', HABIMA, TAU, fetchImpl as typeof fetch)).rejects.toThrow(/HTTP 502/)
  })
})

describe('formatting', () => {
  it('formats distance in metres under 1 km, else km with one decimal', () => {
    expect(formatDistance(0.85)).toBe('850 מ׳')
    expect(formatDistance(5.123)).toBe('5.1 ק״מ')
  })

  it('formats duration in minutes, then hours and minutes', () => {
    expect(formatDuration(10)).toBe('1 דק׳')
    expect(formatDuration(1260)).toBe('21 דק׳')
    expect(formatDuration(3900)).toBe('1 ש׳ 05 דק׳')
  })
})

describe('nextTripPoints', () => {
  it('sets origin, then destination, then restarts from the next tap', () => {
    let s = nextTripPoints({ origin: null, destination: null }, HABIMA)
    expect(s).toEqual({ origin: HABIMA, destination: null })
    s = nextTripPoints(s, TAU)
    expect(s).toEqual({ origin: HABIMA, destination: TAU })
    s = nextTripPoints(s, [34.77, 32.06])
    expect(s).toEqual({ origin: [34.77, 32.06], destination: null })
  })
})

describe('resolveRoutingUrl', () => {
  it('uses VITE_ROUTING_URL when set, in dev and production', () => {
    expect(resolveRoutingUrl({ VITE_ROUTING_URL: 'https://route.example' }, false)).toBe('https://route.example')
    expect(resolveRoutingUrl({ VITE_ROUTING_URL: 'https://route.example' }, true)).toBe('https://route.example')
  })
  it('falls back to the local Valhalla only on a dev server', () => {
    expect(resolveRoutingUrl({}, true)).toBe(DEFAULT_ROUTING_URL)
    expect(resolveRoutingUrl({ VITE_ROUTING_URL: '' }, true)).toBe(DEFAULT_ROUTING_URL)
  })
  it('has no routing in a production build without a URL, or when switched off', () => {
    expect(resolveRoutingUrl({}, false)).toBeNull()
    expect(resolveRoutingUrl({ VITE_ROUTING_URL: '  ' }, false)).toBeNull()
    expect(resolveRoutingUrl({ VITE_ROUTING_URL: 'off' }, true)).toBeNull()
  })
})
