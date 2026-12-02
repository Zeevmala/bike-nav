/**
 * Line length measured from vector tiles, for the overlay build's km-per-class table
 * (scripts/overlay/measure-overlay.ts → pipeline/BUILD_INFO.overlay).
 *
 * Planetiler writes each line once per tile it crosses, with a buffer beyond the tile edge,
 * so summing raw tile geometry double-counts every buffer. Each tile's lines are clipped to
 * the tile square [0, extent]² first; the clipped pieces of one way then sum to its length
 * (up to z14 simplification, which shortens a curve slightly).
 */
import { haversineKm } from './golden.ts'
import type { LngLat } from './region.ts'

export interface TilePoint {
  x: number
  y: number
}

/**
 * Clip a polyline to the square [lo, hi]² (Liang–Barsky per segment). Returns the inside
 * pieces in order; a line that leaves and re-enters yields several pieces.
 */
export function clipLine(line: readonly TilePoint[], lo: number, hi: number): TilePoint[][] {
  const pieces: TilePoint[][] = []
  let cur: TilePoint[] = []
  const flush = () => {
    if (cur.length >= 2) pieces.push(cur)
    cur = []
  }
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]
    const b = line[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    let t0 = 0
    let t1 = 1
    let inside = true
    for (const [p, q] of [
      [-dx, a.x - lo],
      [dx, hi - a.x],
      [-dy, a.y - lo],
      [dy, hi - a.y],
    ] as const) {
      if (p === 0) {
        if (q < 0) inside = false
        continue
      }
      const r = q / p
      if (p < 0) t0 = Math.max(t0, r)
      else t1 = Math.min(t1, r)
    }
    if (!inside || t0 > t1) {
      flush()
      continue
    }
    const s = { x: a.x + t0 * dx, y: a.y + t0 * dy }
    const e = { x: a.x + t1 * dx, y: a.y + t1 * dy }
    const last = cur[cur.length - 1]
    if (t0 > 0 || !last || last.x !== s.x || last.y !== s.y) {
      flush()
      cur.push(s)
    }
    cur.push(e)
    if (t1 < 1) flush()
  }
  flush()
  return pieces
}

/** Tile-local pixel (z/x/y, extent) → [lng, lat] (Web Mercator inverse). */
export function tilePointToLngLat(z: number, tx: number, ty: number, extent: number, p: TilePoint): LngLat {
  const n = 2 ** z
  const lng = ((tx + p.x / extent) / n) * 360 - 180
  const my = Math.PI * (1 - (2 * (ty + p.y / extent)) / n)
  const lat = (Math.atan(Math.sinh(my)) * 180) / Math.PI
  return [lng, lat]
}

/** Length in km of the parts of `lines` (tile pixel coords) that lie inside the tile. */
export function tileLinesKm(z: number, tx: number, ty: number, extent: number, lines: readonly TilePoint[][]): number {
  let km = 0
  for (const line of lines) {
    for (const piece of clipLine(line, 0, extent)) {
      let prev = tilePointToLngLat(z, tx, ty, extent, piece[0])
      for (let i = 1; i < piece.length; i++) {
        const next = tilePointToLngLat(z, tx, ty, extent, piece[i])
        km += haversineKm(prev, next)
        prev = next
      }
    }
  }
  return km
}

/** km keyed by `class` then `side`. */
export type KmTable = Record<string, Record<string, number>>

export function addKm(table: KmTable, cls: string, side: string, km: number): void {
  const row = (table[cls] ??= {})
  row[side] = (row[side] ?? 0) + km
}

/**
 * `key=value` lines for BUILD_INFO: `km.<class>.<side>`, `km.<class>.total`, `km.total`,
 * classes and sides sorted, values to 0.1 km.
 */
export function formatKmTable(table: KmTable): string[] {
  const out: string[] = []
  let total = 0
  for (const cls of Object.keys(table).sort()) {
    let clsTotal = 0
    for (const side of Object.keys(table[cls]).sort()) {
      const km = table[cls][side]
      clsTotal += km
      out.push(`km.${cls}.${side}=${km.toFixed(1)}`)
    }
    total += clsTotal
    out.push(`km.${cls}.total=${clsTotal.toFixed(1)}`)
  }
  out.push(`km.total=${total.toFixed(1)}`)
  return out
}

/** z/x/y range of the tiles covering a lon/lat bbox at zoom z (inclusive). */
export function tileRange(z: number, [minLng, minLat, maxLng, maxLat]: readonly [number, number, number, number]) {
  const n = 2 ** z
  const tx = (lng: number) => Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)))
  const ty = (lat: number) => {
    const r = (lat * Math.PI) / 180
    const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n
    return Math.min(n - 1, Math.max(0, Math.floor(y)))
  }
  return { minX: tx(minLng), maxX: tx(maxLng), minY: ty(maxLat), maxY: ty(minLat) }
}
