import { create } from 'zustand'
import type { LngLat } from '../lib/region.ts'
import { fetchExplanation, type Explanation } from '../lib/explain.ts'
import { encodePolyline, fetchRoute, nextTripPoints, resolveRoutingUrl, type Route } from '../lib/routing.ts'

const ROUTING_URL = resolveRoutingUrl(import.meta.env, import.meta.env.DEV)

/** False on a build with no routing backend (the static preview link): the map is view-only. */
export const ROUTING_AVAILABLE = ROUTING_URL !== null

type Status = 'idle' | 'loading' | 'ready' | 'error'

interface TripState {
  origin: LngLat | null
  destination: LngLat | null
  route: Route | null
  status: Status
  error: string | null
  /** Per-segment reasons for the current route (infrastructure, surface, climb). */
  explanation: Explanation | null
  explainStatus: Status
  explainError: string | null
  /** Map tap: origin, then destination (which requests the route), then a new trip. */
  tap: (p: LngLat) => void
  clear: () => void
}

const NO_ROUTE = {
  route: null,
  status: 'idle',
  error: null,
  explanation: null,
  explainStatus: 'idle',
  explainError: null,
} as const satisfies Partial<TripState>

let inflight: AbortController | null = null

export const useTrip = create<TripState>()((set, get) => ({
  origin: null,
  destination: null,
  route: null,
  status: 'idle',
  error: null,
  explanation: null,
  explainStatus: 'idle',
  explainError: null,
  tap: (p) => {
    // No backend in this build: never place points that would promise a route.
    if (ROUTING_URL === null) return
    inflight?.abort()
    inflight = null
    const next = nextTripPoints(get(), p)
    set({ ...next, ...NO_ROUTE })
    if (!next.origin || !next.destination) return
    const url = ROUTING_URL
    const ctrl = new AbortController()
    inflight = ctrl
    set({ status: 'loading' })
    fetchRoute(url, next.origin, next.destination, fetch, ctrl.signal).then(
      (route) => {
        if (inflight !== ctrl) return
        set({ route, status: 'ready', explainStatus: 'loading' })
        // Every route explains itself: classify its own edges right after it draws.
        fetchExplanation(url, encodePolyline(route.coordinates), fetch, ctrl.signal).then(
          (explanation) => {
            if (inflight === ctrl) set({ explanation, explainStatus: 'ready' })
          },
          (err: unknown) => {
            if (inflight !== ctrl) return
            set({ explainStatus: 'error', explainError: err instanceof Error ? err.message : String(err) })
          },
        )
      },
      (err: unknown) => {
        if (inflight !== ctrl) return
        set({ status: 'error', error: err instanceof Error ? err.message : String(err) })
      },
    )
  },
  clear: () => {
    inflight?.abort()
    inflight = null
    set({ origin: null, destination: null, ...NO_ROUTE })
  },
}))

// Scenario hook (the factory's evals/DRIVE.md): present only when its driver set
// `window.__FACTORY__`. Small plain JSON; points are [lng, lat] (EPSG:4326). `map` is read from
// MapView's QA oracle, which only a build made with VITE_QA_ORACLE=1 has.
if (typeof window !== 'undefined' && (window as { __FACTORY__?: unknown }).__FACTORY__) {
  const r = (p: readonly number[]) => p.map((v) => Math.round(v * 1e5) / 1e5)
  ;(window as { __factory?: { state: () => unknown } }).__factory = {
    state: () => {
      const s = useTrip.getState()
      const oracle = window.__map
      const coords = s.route?.coordinates ?? []
      return {
        routing: ROUTING_AVAILABLE,
        origin: s.origin && r(s.origin),
        destination: s.destination && r(s.destination),
        status: s.status,
        error: s.error,
        route: s.route && {
          points: coords.length,
          start: r(coords[0]),
          end: r(coords[coords.length - 1]),
          distanceKm: s.route.distanceKm,
          durationS: s.route.durationS,
        },
        explainStatus: s.explainStatus,
        explainError: s.explainError,
        infra: s.explanation && Object.fromEntries(s.explanation.infra.map((x) => [x.key, x.pctRounded])),
        segments: s.explanation?.segments.length ?? 0,
        map: oracle ? {
          loaded: oracle.loaded,
          center: r(oracle.map.getCenter().toArray()),
          zoom: Math.round(oracle.map.getZoom() * 100) / 100,
        } : null,
      }
    },
  }
}
