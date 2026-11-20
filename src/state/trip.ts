import { create } from 'zustand'
import type { LngLat } from '../lib/region.ts'
import { DEFAULT_ROUTING_URL, fetchRoute, nextTripPoints, type Route } from '../lib/routing.ts'

const ROUTING_URL = import.meta.env.VITE_ROUTING_URL || DEFAULT_ROUTING_URL

type Status = 'idle' | 'loading' | 'ready' | 'error'

interface TripState {
  origin: LngLat | null
  destination: LngLat | null
  route: Route | null
  status: Status
  error: string | null
  /** Map tap: origin, then destination (which requests the route), then a new trip. */
  tap: (p: LngLat) => void
  clear: () => void
}

let inflight: AbortController | null = null

export const useTrip = create<TripState>()((set, get) => ({
  origin: null,
  destination: null,
  route: null,
  status: 'idle',
  error: null,
  tap: (p) => {
    inflight?.abort()
    inflight = null
    const next = nextTripPoints(get(), p)
    set({ ...next, route: null, error: null, status: 'idle' })
    if (!next.origin || !next.destination) return
    const ctrl = new AbortController()
    inflight = ctrl
    set({ status: 'loading' })
    fetchRoute(ROUTING_URL, next.origin, next.destination, fetch, ctrl.signal).then(
      (route) => {
        if (inflight === ctrl) set({ route, status: 'ready' })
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
    set({ origin: null, destination: null, route: null, status: 'idle', error: null })
  },
}))
