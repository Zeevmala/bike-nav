/**
 * Map legend for the bike infrastructure drawn on the main map.
 *
 * Pure. The rows are read from the tables the map style is built from (`OVERLAY_LINE`,
 * `PALETTE` in basemap.ts) and the labels from the trip breakdown's (`INFRA_LABEL_HE`), so the
 * legend cannot name a class the map does not draw, or draw it differently.
 * `legend.test.ts` evaluates the style's own paint expressions against these rows.
 */
import { OVERLAY_LINE, OVERLAY_WIDTH_ZOOMS, PALETTE } from './basemap.ts'
import { OVERLAY_CLASSES, type OverlayClass } from './bikeTags.ts'
import { INFRA_LABEL_HE } from './explain.ts'

/**
 * Which bike layers are on the map: the overlay tileset, the basemap's own cycleway layers
 * (overlay file missing or switched off), or a foreign style whose layers are not ours.
 */
export type BikeLayers = 'overlay' | 'basemap' | 'foreign'

/** Swatches show the line at the style's last width stop, where the classes differ most. */
export const LEGEND_ZOOM = OVERLAY_WIDTH_ZOOMS[1]

export interface LegendRow {
  key: OverlayClass
  /** Hebrew, the same wording as the trip breakdown. */
  label: string
  color: string
  /** Line width in px at `LEGEND_ZOOM`. */
  width: number
  haloColor: string
  /** Halo (casing) width in px at `LEGEND_ZOOM`. */
  haloWidth: number
}

const row = (key: OverlayClass): LegendRow => ({
  key,
  label: INFRA_LABEL_HE[key],
  color: OVERLAY_LINE[key].color,
  width: OVERLAY_LINE[key].width[1],
  haloColor: PALETTE.cyclewayHalo,
  haloWidth: OVERLAY_LINE[key].halo[1],
})

/** One row per class the map draws, safest first; empty when the bike layers are not ours. */
export function legendRows(drawn: BikeLayers): LegendRow[] {
  if (drawn === 'overlay') return OVERLAY_CLASSES.map(row)
  // The basemap's own `cycleway` layers draw dedicated infrastructure only, in the same
  // colour and (at LEGEND_ZOOM) the same widths as the overlay's dedicated class.
  if (drawn === 'basemap') return [row('dedicated')]
  return []
}
