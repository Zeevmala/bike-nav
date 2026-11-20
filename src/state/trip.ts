import { create } from 'zustand'
import type { LngLat } from '../lib/region.ts'
import { fetchExplanation, type Explanation } from '../lib/explain.ts'
import { DEFAULT_ROUTING_URL, encodePolyline, fetchRoute, nextTripPoints, type Route } from '../lib/routing.ts'

const ROUTING_URL = import.meta.env.VITE_ROUTING_URL || DEFAULT_ROUTING_URL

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
    inflight?.abort()
    inflight = null
    const next = nextTripPoints(get(), p)
    set({ ...next, ...NO_ROUTE })
    if (!next.origin || !next.destination) return
    const ctrl = new AbortController()
    inflight = ctrl
    set({ status: 'loading' })
    fetchRoute(ROUTING_URL, next.origin, next.destination, fetch, ctrl.signal).then(
      (route) => {
        if (inflight !== ctrl) return
        set({ route, status: 'ready', explainStatus: 'loading' })
        // Every route explains itself: classify its own edges right after it draws.
        fetchExplanation(ROUTING_URL, encodePolyline(route.coordinates), fetch, ctrl.signal).then(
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
