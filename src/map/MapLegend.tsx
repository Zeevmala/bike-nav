import { PALETTE } from '../lib/basemap.ts'
import type { LegendRow } from '../lib/legend.ts'

const W = 30
const H = 14

/**
 * Always-visible key to the bike infrastructure drawn on the map. Each swatch is the line as
 * the style draws it (colour, width and white halo over the map's ground colour), so two
 * classes close in hue still differ by weight.
 */
export default function MapLegend({ rows }: { rows: readonly LegendRow[] }) {
  if (rows.length === 0) return null
  return (
    <ul className="map-legend" aria-label="מקרא: תשתית אופניים במפה" data-testid="map-legend">
      {rows.map((r) => (
        <li key={r.key} data-class={r.key}>
          <svg aria-hidden="true" focusable="false" width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ background: PALETTE.background }}>
            <line x1={-4} x2={W + 4} y1={H / 2} y2={H / 2} stroke={r.haloColor} strokeWidth={r.haloWidth} />
            <line x1={-4} x2={W + 4} y1={H / 2} y2={H / 2} stroke={r.color} strokeWidth={r.width} />
          </svg>
          <span>{r.label}</span>
        </li>
      ))}
    </ul>
  )
}
