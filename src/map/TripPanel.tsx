import { formatSurfaceClimb, INFRA_COLOR, INFRA_LABEL_HE, type Explanation } from '../lib/explain.ts'
import { formatDistance, formatDuration } from '../lib/routing.ts'
import { ROUTING_AVAILABLE, useTrip } from '../state/trip.ts'

/** Trip summary: what to tap next, then distance, riding time and why this route. Hebrew, RTL. */
export default function TripPanel() {
  const { origin, destination, route, status, error, clear, explanation, explainStatus } = useTrip()

  if (!ROUTING_AVAILABLE) {
    return (
      <div className="trip-panel" dir="rtl" role="status" data-testid="routing-unavailable">
        <div className="trip-row">
          <span data-testid="trip-summary">תצוגה מקדימה: מפה ותשתית אופניים בלבד</span>
        </div>
        <div className="trip-note">תכנון מסלולים עדיין לא זמין בקישור הזה</div>
      </div>
    )
  }

  let body: string
  if (!origin) body = 'הקישו על המפה לבחירת נקודת מוצא'
  else if (!destination) body = 'הקישו לבחירת יעד'
  else if (status === 'loading') body = 'מחשב מסלול…'
  else if (status === 'error') body = `לא נמצא מסלול: ${error ?? ''}`
  else if (route) body = `${formatDistance(route.distanceKm)} · ${formatDuration(route.durationS)}`
  else body = ''

  return (
    <div className="trip-panel" dir="rtl" role="status" aria-live="polite">
      <div className="trip-row">
        <span data-testid="trip-summary">{body}</span>
        {origin && (
          <button type="button" onClick={clear}>
            נקה
          </button>
        )}
      </div>
      {route && explainStatus === 'loading' && <div className="trip-note">מנתח את המסלול…</div>}
      {route && explainStatus === 'error' && <div className="trip-note">אין פירוט למסלול זה</div>}
      {route && explanation && <Breakdown x={explanation} />}
    </div>
  )
}

/** Share of distance per infrastructure class as a stacked bar + legend, then surface and climb. */
function Breakdown({ x }: { x: Explanation }) {
  return (
    <div className="breakdown" data-testid="route-breakdown">
      <div className="breakdown-bar" aria-hidden="true">
        {x.infra.map((r) => (
          <span key={r.key} style={{ width: `${r.pct}%`, background: INFRA_COLOR[r.key] }} />
        ))}
      </div>
      <ul className="breakdown-legend">
        {x.infra.map((r) => (
          <li key={r.key}>
            <i style={{ background: INFRA_COLOR[r.key] }} />
            {INFRA_LABEL_HE[r.key]} {r.pctRounded}%
          </li>
        ))}
      </ul>
      <div className="trip-note">{formatSurfaceClimb(x)}</div>
    </div>
  )
}
