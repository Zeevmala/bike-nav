import { RIDE_AVAILABLE, useRide } from '../state/ride.ts'
import { useTrip } from '../state/trip.ts'

/**
 * Opens the 3D ride from the map: along the planned route when there is one, else from the map
 * centre. Absent on a build without ride tiles.
 */
export default function RideButton() {
  const openRide = useRide((s) => s.openRide)
  const route = useTrip((s) => s.route)
  if (!RIDE_AVAILABLE) return null
  return (
    <button
      type="button"
      className="ride-open"
      dir="rtl"
      onClick={() => openRide(route ? route.coordinates[0] : undefined)}
      data-testid="ride-open"
    >
      {route ? 'רכבו על המסלול בתלת־ממד' : 'רכיבה בתלת־ממד מכאן'}
    </button>
  )
}
