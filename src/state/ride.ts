import { create } from 'zustand'
import { LAUNCH_REGION, type LngLat } from '../lib/region.ts'
import { DEFAULT_RIDE_START, formatRideHash, parseRideHash, resolveRide } from '../lib/ride/config.ts'

/** URL of the ride tileset, or null on a build without ride tiles (`npm run build:ride`). */
export const RIDE_URL = resolveRide(import.meta.env, import.meta.env.BASE_URL, __RIDE_TILES_BUILT__)
export const RIDE_AVAILABLE = RIDE_URL !== null

interface RideState {
  open: boolean
  /** Where the ride starts, EPSG:4326 `[lng, lat]`. */
  start: LngLat
  /** Compass bearing in degrees, or null to face along the street or the route. */
  bearing: number | null
  /** Last centre of the 2D map, so "ride from here" starts where the rider was looking. */
  mapCenter: LngLat
  setMapCenter: (c: LngLat) => void
  openRide: (start?: LngLat, bearing?: number | null) => void
  closeRide: () => void
}

// A ride link (`#ride=lng,lat[,bearing]`) opens straight into the ride. It carries a start
// only, never a route: a route ride that is reloaded or shared opens as a free ride there.
const link = RIDE_AVAILABLE && typeof window !== 'undefined' ? parseRideHash(window.location.hash) : null

export const useRide = create<RideState>()((set, get) => ({
  open: link !== null,
  start: link?.start ?? DEFAULT_RIDE_START,
  bearing: link?.bearing ?? null,
  mapCenter: LAUNCH_REGION.center,
  setMapCenter: (mapCenter) => set({ mapCenter }),
  openRide: (start, bearing = null) => {
    if (!RIDE_AVAILABLE) return
    const s = start ?? get().mapCenter
    set({ open: true, start: s, bearing })
    // Its own history entry, so the phone's Back button closes the ride instead of leaving the app.
    window.history.pushState({ ride: true }, '', formatRideHash(s, bearing ?? undefined))
  },
  closeRide: () => {
    set({ open: false })
    if ((window.history.state as { ride?: boolean } | null)?.ride) window.history.back()
    else window.history.replaceState(null, '', window.location.pathname + window.location.search)
  },
}))

// Back and Forward move between the map and the ride.
if (RIDE_AVAILABLE && typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    const l = parseRideHash(window.location.hash)
    if (l) useRide.setState({ open: true, start: l.start, bearing: l.bearing })
    else useRide.setState({ open: false })
  })
}
