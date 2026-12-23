/**
 * Scene frame of the 3D ride: a local Transverse Mercator on the WGS 84 ellipsoid, in metres.
 *
 * Why not tile coordinates: vector tiles are Web Mercator, whose scale factor is 1/cos(lat).
 * At Tel Aviv (32.1° N) a Mercator "metre" is 0.847 m on the ground, so a street built
 * straight from tile units comes out 18% too long and a speed of 20 km/h covers 16.9.
 * A Transverse Mercator centred on the city (k0 = 1) is conformal and true to scale to about
 * 1 part per million within 10 km of its central meridian, which is the whole launch region.
 *
 * App and API coordinates stay EPSG:4326 `[lng, lat]`; this frame exists only inside the
 * renderer (the same role Web Mercator has inside MapLibre). It is not ITM (EPSG:2039): ITM
 * is on the Israeli datum and belongs to the pipeline, never to the client.
 *
 * Axes: `e` east, `n` north, metres from the frame origin. The renderer maps (e, n) to
 * three.js (x, z) = (e, -n), with y up.
 *
 * Projection: Krüger n-series to third order (Karney 2011, eqs. 35 and 36), accurate to
 * well under a millimetre here; checked against PROJ in frame.test.ts.
 */
import type { LngLat } from '../region.ts'

/** WGS 84 ellipsoid. */
const A = 6378137
const F = 1 / 298.257223563

const N3 = F / (2 - F)
const N3_2 = N3 * N3
const N3_3 = N3_2 * N3
/** Rectifying radius. */
const RECT = (A / (1 + N3)) * (1 + N3_2 / 4 + (N3_2 * N3_2) / 64)
const ALPHA = [N3 / 2 - (2 * N3_2) / 3 + (5 * N3_3) / 16, (13 * N3_2) / 48 - (3 * N3_3) / 5, (61 * N3_3) / 240]
const BETA = [N3 / 2 - (2 * N3_2) / 3 + (37 * N3_3) / 96, N3_2 / 48 + N3_3 / 15, (17 * N3_3) / 480]
const DELTA = [2 * N3 - (2 * N3_2) / 3 - 2 * N3_3, (7 * N3_2) / 3 - (8 * N3_3) / 5, (56 * N3_3) / 15]
const E_CONF = (2 * Math.sqrt(N3)) / (1 + N3)

const RAD = Math.PI / 180

/** A point in the scene frame: metres east and north of the frame origin. */
export type Local = readonly [e: number, n: number]

export interface Frame {
  /** Frame origin, EPSG:4326 `[lng, lat]`. Its meridian is the central meridian. */
  readonly origin: LngLat
  toLocal(p: LngLat): [number, number]
  toLngLat(p: Local): [number, number]
}

/** Unscaled Transverse Mercator (ξ, η) of a geodetic point, relative to the meridian `lng0`. */
function forward(lng: number, lat: number, lng0: number): [xi: number, eta: number] {
  const phi = lat * RAD
  const dl = (lng - lng0) * RAD
  const s = Math.sin(phi)
  const t = Math.sinh(Math.atanh(s) - E_CONF * Math.atanh(E_CONF * s))
  const xi1 = Math.atan2(t, Math.cos(dl))
  const eta1 = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t))
  let xi = xi1
  let eta = eta1
  for (let j = 1; j <= 3; j++) {
    xi += ALPHA[j - 1] * Math.sin(2 * j * xi1) * Math.cosh(2 * j * eta1)
    eta += ALPHA[j - 1] * Math.cos(2 * j * xi1) * Math.sinh(2 * j * eta1)
  }
  return [xi, eta]
}

/**
 * Local Transverse Mercator centred on `origin` (central meridian through it, scale 1 there,
 * false origin at `origin`). Meant for a region a few tens of km across.
 */
export function makeFrame(origin: LngLat): Frame {
  const [lng0, lat0] = origin
  if (!Number.isFinite(lng0) || !Number.isFinite(lat0) || Math.abs(lat0) >= 89) {
    throw new Error(`makeFrame: bad origin ${String(origin)}`)
  }
  const xi0 = forward(lng0, lat0, lng0)[0]
  return {
    origin,
    toLocal([lng, lat]) {
      const [xi, eta] = forward(lng, lat, lng0)
      return [RECT * eta, RECT * (xi - xi0)]
    },
    toLngLat([e, n]) {
      const xi = n / RECT + xi0
      const eta = e / RECT
      let xi1 = xi
      let eta1 = eta
      for (let j = 1; j <= 3; j++) {
        xi1 -= BETA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta)
        eta1 -= BETA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta)
      }
      const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1))
      let phi = chi
      for (let j = 1; j <= 3; j++) phi += DELTA[j - 1] * Math.sin(2 * j * chi)
      const lng = lng0 + Math.atan2(Math.sinh(eta1), Math.cos(xi1)) / RAD
      return [lng, phi / RAD]
    },
  }
}

// --- Web Mercator tile addressing (the tileset's own grid) ---------------------------------

export interface TileId {
  z: number
  x: number
  y: number
}

/** Fractional tile coordinates of an EPSG:4326 point at zoom `z` (x east, y south). */
export function lngLatToTileXY([lng, lat]: LngLat, z: number): [number, number] {
  const n = 2 ** z
  const x = ((lng + 180) / 360) * n
  const y = ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * n
  return [x, y]
}

/** EPSG:4326 `[lng, lat]` of fractional tile coordinates at zoom `z`. */
export function tileXYToLngLat(x: number, y: number, z: number): [number, number] {
  const n = 2 ** z
  const lng = (x / n) * 360 - 180
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) / RAD
  return [lng, lat]
}

/** The tile that holds an EPSG:4326 point. */
export function tileAt(p: LngLat, z: number): TileId {
  const [x, y] = lngLatToTileXY(p, z)
  return { z, x: Math.floor(x), y: Math.floor(y) }
}

export const tileKey = (t: TileId): string => `${t.z}/${t.x}/${t.y}`

/**
 * Maps one tile's integer units (0..extent, y down) to the scene frame.
 *
 * The four tile corners are projected exactly; inside the tile the mapping is bilinear.
 * Neighbouring tiles share their corners and a bilinear map is linear along each edge, so
 * tiles meet with no gap. Inside a z15 tile at this latitude the bilinear map departs from
 * the exact projection by under 2 cm (frame.test.ts), far below the 0.25 m tile unit.
 */
export interface TileProjector {
  /** Tile centre in the scene frame; `project` returns offsets from it. */
  readonly center: Local
  /** Scene-frame offset (east, north) of a tile-unit point from `center`, metres. */
  project(tx: number, ty: number): [number, number]
  /** Ground metres per tile unit at the tile centre (east-west). */
  readonly metresPerUnit: number
}

export function tileProjector(frame: Frame, tile: TileId, extent: number): TileProjector {
  const corner = (dx: number, dy: number) => frame.toLocal(tileXYToLngLat(tile.x + dx, tile.y + dy, tile.z))
  const nw = corner(0, 0)
  const ne = corner(1, 0)
  const sw = corner(0, 1)
  const se = corner(1, 1)
  const center: Local = [(nw[0] + ne[0] + sw[0] + se[0]) / 4, (nw[1] + ne[1] + sw[1] + se[1]) / 4]
  return {
    center,
    metresPerUnit: Math.hypot(ne[0] - nw[0], ne[1] - nw[1]) / extent,
    project(tx, ty) {
      const u = tx / extent
      const v = ty / extent
      const top0 = nw[0] + (ne[0] - nw[0]) * u
      const top1 = nw[1] + (ne[1] - nw[1]) * u
      const bot0 = sw[0] + (se[0] - sw[0]) * u
      const bot1 = sw[1] + (se[1] - sw[1]) * u
      return [top0 + (bot0 - top0) * v - center[0], top1 + (bot1 - top1) * v - center[1]]
    },
  }
}

/** Tiles at zoom `z` within `ring` tiles of the one that holds `p`, nearest first. */
export function tilesAround(p: LngLat, z: number, ring: number): TileId[] {
  const c = tileAt(p, z)
  const out: TileId[] = []
  for (let dx = -ring; dx <= ring; dx++) {
    for (let dy = -ring; dy <= ring; dy++) out.push({ z, x: c.x + dx, y: c.y + dy })
  }
  return out.sort(
    (a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y) || a.x - b.x || a.y - b.y,
  )
}
