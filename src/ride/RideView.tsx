import { useEffect, useRef, useState } from 'react'
import { INFRA_COLOR, INFRA_LABEL_HE } from '../lib/explain.ts'
import { SOURCE_HEX } from '../lib/ride/palette.ts'
import { roadSurface, type HeightSource } from '../lib/ride/schema.ts'
import { RIDE_URL, useRide } from '../state/ride.ts'
import { useTrip } from '../state/trip.ts'
import { RideEngine, type RideHud, type RouteLeg } from './RideEngine.ts'

// QA oracle for `npm run qa:ride`: the engine and its latest HUD state. Only in dev or in a
// build made with VITE_QA_ORACLE=1, never in a normal build.
const QA_ORACLE = import.meta.env.DEV || import.meta.env.VITE_QA_ORACLE === '1'

declare global {
  interface Window {
    __ride?: { engine: RideEngine; hud: RideHud | null }
  }
}

const SOURCE_LABEL_HE: Record<HeightSource, string> = { height: 'גובה ממופה', levels: 'קומות ממופות', assumed: 'גובה משוער' }

function surfaceLabel(hud: RideHud): { text: string; color: string } | null {
  const s = hud.street
  if (!s) return null
  if (s.bike) return { text: INFRA_LABEL_HE[s.bike], color: INFRA_COLOR[s.bike] }
  const surface = roadSurface(s.kind)
  if (surface === 'car') return { text: 'כביש ללא תשתית אופניים', color: '#8c959f' }
  // A cycleway the shared table rejects (bicycle=no, private) gets no infrastructure colour.
  if (surface === 'cycle') return { text: 'שביל שאינו פתוח לרכיבה', color: '#8c959f' }
  return { text: 'שביל להולכי רגל', color: '#8c959f' }
}

/** Route legs for the ride: the explained segments when there are any, else the plain line. */
function tripLegs(): RouteLeg[] {
  const { route, explanation } = useTrip.getState()
  if (!route) return []
  if (explanation?.segments.length) {
    return explanation.segments.map((s) => ({ coordinates: s.coordinates as [number, number][], infra: s.infra }))
  }
  return [{ coordinates: route.coordinates, infra: null }]
}

/** Full-screen street-level ride. Mounted only while a ride is open (lazy chunk with three.js). */
export default function RideView() {
  const host = useRef<HTMLDivElement>(null)
  const minimap = useRef<HTMLCanvasElement>(null)
  const engine = useRef<RideEngine | null>(null)
  const [hud, setHud] = useState<RideHud | null>(null)
  const [hint, setHint] = useState(true)
  const start = useRide((s) => s.start)
  const bearing = useRide((s) => s.bearing)
  const closeRide = useRide((s) => s.closeRide)

  useEffect(() => {
    const el = host.current
    if (!el || RIDE_URL === null) return
    const legs = tripLegs()
    const e = new RideEngine(el, {
      url: RIDE_URL,
      start: legs.length ? legs[0].coordinates[0] : start,
      bearing,
      route: legs,
      minimap: minimap.current,
      onHud: (h) => {
        setHud(h)
        if (window.__ride) window.__ride.hud = h
      },
    })
    engine.current = e
    if (QA_ORACLE) window.__ride = { engine: e, hud: null }
    const hide = window.setTimeout(() => setHint(false), 9000)
    return () => {
      window.clearTimeout(hide)
      if (window.__ride?.engine === e) delete window.__ride
      engine.current = null
      e.dispose()
    }
  }, [start, bearing])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRide()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeRide])

  const phase = hud?.phase ?? 'loading'
  const street = hud?.street ?? null
  const surface = hud ? surfaceLabel(hud) : null
  const total = hud ? hud.heights.height + hud.heights.levels + hud.heights.assumed : 0
  const sub = [street?.cross ? `פינת ${street.cross}` : null, hud?.place ?? null].filter(Boolean).join(' · ')
  const touch = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

  return (
    <div className="ride" dir="rtl" data-testid="ride" data-phase={phase}>
      <div ref={host} className="ride-canvas" />

      <div className="ride-top">
        <canvas ref={minimap} className="ride-minimap" width={192} height={192} aria-label="מפת סביבה, הצפון למעלה" />
        <div className="ride-street" role="status" aria-live="polite">
          <div className="ride-street-name" data-testid="ride-street">
            {phase === 'riding' || phase === 'intro' ? (street?.name ?? (street ? 'שביל ללא שם' : 'תל אביב־יפו')) : 'תל אביב־יפו'}
          </div>
          {sub && <div className="ride-street-sub">{sub}</div>}
          {surface && phase === 'riding' && (
            <div className="ride-chip" data-testid="ride-surface">
              <i style={{ background: surface.color }} />
              {surface.text}
            </div>
          )}
        </div>
        <div className="ride-actions">
          <button type="button" className="ride-btn" onClick={closeRide} aria-label="חזרה למפה" data-testid="ride-close">
            ✕
          </button>
          <button
            type="button"
            className={`ride-btn ride-btn-text${hud?.sourceView ? ' on' : ''}`}
            aria-pressed={hud?.sourceView ?? false}
            onClick={() => engine.current?.setSourceView(!(hud?.sourceView ?? false))}
            data-testid="ride-source"
          >
            מקור הנתונים
          </button>
          {hud?.hasRoute && (
            <button
              type="button"
              className={`ride-btn ride-btn-text${hud.autopilot ? ' on' : ''}`}
              aria-pressed={hud.autopilot}
              onClick={() => engine.current?.setAutopilot(!hud.autopilot)}
              data-testid="ride-autopilot"
            >
              {hud.autopilot ? 'עצירת הרכיבה האוטומטית' : 'רכיבה אוטומטית במסלול'}
            </button>
          )}
        </div>
      </div>

      {hud?.sourceView && total > 0 && (
        <div className="ride-legend" data-testid="ride-legend">
          <div className="ride-legend-title">על מה נשען גובה הבניינים כאן</div>
          {(['height', 'levels', 'assumed'] as const).map((k) => (
            <div key={k} className="ride-legend-row">
              <i style={{ background: SOURCE_HEX[k] }} />
              {SOURCE_LABEL_HE[k]}: {Math.round((100 * hud.heights[k]) / total)}%
            </div>
          ))}
          <div className="ride-legend-note">
            עצים ממופים: {hud.treesMapped}. {hud.treesDecor} עצים שהוצבו לפי כלל מוסתרים בתצוגה הזו.
          </div>
        </div>
      )}

      {(phase === 'loading' || phase === 'intro') && (
        <div className="ride-loading" role="status" data-testid="ride-loading">
          {phase === 'loading' ? 'טוען את תל אביב…' : 'יוצאים לדרך'}
        </div>
      )}
      {phase === 'error' && (
        <div className="ride-error" role="alert" data-testid="ride-error">
          <div>אריחי הרכיבה לא נטענו</div>
          <div className="ride-error-detail" dir="ltr">{hud?.error}</div>
          <button type="button" onClick={closeRide}>
            חזרה למפה
          </button>
        </div>
      )}
      {phase === 'riding' && hint && (
        <div className="ride-hint">{touch ? 'החזיקו כדי לדווש, גררו לצדדים כדי לפנות' : 'חיצים או WASD לרכיבה, רווח לבלימה, Esc לחזרה למפה'}</div>
      )}
      {phase === 'riding' && (
        <button
          type="button"
          className="ride-brake"
          onPointerDown={() => engine.current?.setBrake(true)}
          onPointerUp={() => engine.current?.setBrake(false)}
          onPointerLeave={() => engine.current?.setBrake(false)}
          onPointerCancel={() => engine.current?.setBrake(false)}
          data-testid="ride-brake"
        >
          בלם
        </button>
      )}
      <div className="ride-attribution" dir="ltr">
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
          © OpenStreetMap contributors
        </a>
      </div>
    </div>
  )
}
