import { formatDistance, formatDuration } from '../lib/routing.ts'
import { useTrip } from '../state/trip.ts'

/** Trip summary: what to tap next, then distance and riding time. Hebrew first, RTL. */
export default function TripPanel() {
  const { origin, destination, route, status, error, clear } = useTrip()

  let body: string
  if (!origin) body = 'הקישו על המפה לבחירת נקודת מוצא'
  else if (!destination) body = 'הקישו לבחירת יעד'
  else if (status === 'loading') body = 'מחשב מסלול…'
  else if (status === 'error') body = `לא נמצא מסלול: ${error ?? ''}`
  else if (route) body = `${formatDistance(route.distanceKm)} · ${formatDuration(route.durationS)}`
  else body = ''

  return (
    <div className="trip-panel" dir="rtl" role="status" aria-live="polite">
      <span data-testid="trip-summary">{body}</span>
      {origin && (
        <button type="button" onClick={clear}>
          נקה
        </button>
      )}
    </div>
  )
}
