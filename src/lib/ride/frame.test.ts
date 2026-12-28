import { describe, expect, it } from 'vitest'
import { haversineKm } from '../golden.ts'
import { LAUNCH_REGION, type LngLat } from '../region.ts'
import { lngLatToTileXY, makeFrame, tileAt, tileProjector, tilesAround, tileXYToLngLat } from './frame.ts'

const frame = makeFrame(LAUNCH_REGION.center)

// Reference: PROJ 9 (pyproj), +proj=tmerc +lat_0=32.0853 +lon_0=34.7818 +k=1 +ellps=WGS84.
const PROJ: Record<string, { p: LngLat; e: number; n: number }> = {
  center: { p: [34.7818, 32.0853], e: 0, n: 0 },
  habima: { p: [34.7799, 32.0727], e: -179.39516235298092, n: -1397.1896505195618 },
  tau: { p: [34.8044, 32.1133], e: 2132.914788410342, n: 3105.10298222887 },
  bboxSW: { p: [34.73, 32.0], e: -4894.745041170444, n: -9457.536028705159 },
  bboxNE: { p: [34.86, 32.15], e: 7377.309380028763, n: 7177.188938163912 },
  jaffaPort: { p: [34.7497, 32.0527], e: -3031.4937059217227, n: -3614.498706410128 },
  farEast: { p: [34.95, 32.0853], e: 15879.024468187594, n: 12.380570624336803 },
}

describe('scene frame (local Transverse Mercator, WGS 84)', () => {
  it('matches PROJ to under a millimetre across the launch region', () => {
    for (const [name, ref] of Object.entries(PROJ)) {
      const [e, n] = frame.toLocal(ref.p)
      expect(Math.abs(e - ref.e), `${name} east`).toBeLessThan(1e-3)
      expect(Math.abs(n - ref.n), `${name} north`).toBeLessThan(1e-3)
    }
  })

  it('round-trips to the same coordinates', () => {
    for (const ref of Object.values(PROJ)) {
      const [lng, lat] = frame.toLngLat(frame.toLocal(ref.p))
      // 1e-8 degrees is about a millimetre on the ground.
      expect(Math.abs(lng - ref.p[0])).toBeLessThan(1e-8)
      expect(Math.abs(lat - ref.p[1])).toBeLessThan(1e-8)
    }
  })

  it('keeps real distances: Habima to Tel Aviv University is the geodesic length', () => {
    // WGS 84 geodesic from PROJ: 5061.365 m. A plane distance in the frame must agree to
    // a few parts per million, not the 18% a Web Mercator plane would give.
    const a = frame.toLocal(PROJ.habima.p)
    const b = frame.toLocal(PROJ.tau.p)
    const d = Math.hypot(b[0] - a[0], b[1] - a[1])
    expect(Math.abs(d - 5061.3649715615375)).toBeLessThan(0.02)
    // Corner to corner of the launch bbox, 20.7 km: still within 5 cm.
    const sw = frame.toLocal(PROJ.bboxSW.p)
    const ne = frame.toLocal(PROJ.bboxNE.p)
    expect(Math.abs(Math.hypot(ne[0] - sw[0], ne[1] - sw[1]) - 20671.65319925766)).toBeLessThan(0.05)
  })

  it('differs from raw Web Mercator metres by 1/cos(lat), the error it exists to avoid', () => {
    const R = 6378137
    const merc = ([lng, lat]: LngLat) =>
      [(R * lng * Math.PI) / 180, R * Math.asinh(Math.tan((lat * Math.PI) / 180))] as const
    const a = merc(PROJ.habima.p)
    const b = merc(PROJ.tau.p)
    const ratio = Math.hypot(b[0] - a[0], b[1] - a[1]) / 5061.3649715615375
    expect(ratio).toBeGreaterThan(1.17)
    expect(ratio).toBeLessThan(1.19)
  })

  it('rejects a broken origin', () => {
    expect(() => makeFrame([Number.NaN, 32])).toThrow()
  })
})

describe('tile addressing', () => {
  it('round-trips tile coordinates and finds the tile of a point', () => {
    const [x, y] = lngLatToTileXY(PROJ.habima.p, 15)
    const [lng, lat] = tileXYToLngLat(x, y, 15)
    expect(lng).toBeCloseTo(PROJ.habima.p[0], 10)
    expect(lat).toBeCloseTo(PROJ.habima.p[1], 10)
    expect(tileAt(PROJ.habima.p, 15)).toEqual({ z: 15, x: Math.floor(x), y: Math.floor(y) })
  })

  it('a z15 tile is about 1 km wide here and a tile unit about 0.25 m', () => {
    const t = tileAt(PROJ.habima.p, 15)
    const proj = tileProjector(frame, t, 4096)
    expect(proj.metresPerUnit * 4096).toBeGreaterThan(1020)
    expect(proj.metresPerUnit * 4096).toBeLessThan(1045)
    // Independent check on the width with the repo's own spherical distance (0.3% tolerance).
    const w = haversineKm(tileXYToLngLat(t.x, t.y + 0.5, 15), tileXYToLngLat(t.x + 1, t.y + 0.5, 15)) * 1000
    expect(Math.abs(proj.metresPerUnit * 4096 - w) / w).toBeLessThan(0.004)
  })

  it('bilinear projection inside a tile stays within 2 cm of the exact projection', () => {
    for (const p of [PROJ.habima.p, PROJ.bboxSW.p, PROJ.bboxNE.p]) {
      const t = tileAt(p, 15)
      const proj = tileProjector(frame, t, 4096)
      let worst = 0
      for (let i = 0; i <= 8; i++) {
        for (let j = 0; j <= 8; j++) {
          const tx = (i / 8) * 4096
          const ty = (j / 8) * 4096
          const exact = frame.toLocal(tileXYToLngLat(t.x + tx / 4096, t.y + ty / 4096, 15))
          const [de, dn] = proj.project(tx, ty)
          worst = Math.max(worst, Math.hypot(de + proj.center[0] - exact[0], dn + proj.center[1] - exact[1]))
        }
      }
      expect(worst).toBeLessThan(0.02)
    }
  })

  it('neighbouring tiles meet exactly along their shared edge', () => {
    const t = tileAt(PROJ.habima.p, 15)
    const a = tileProjector(frame, t, 4096)
    const b = tileProjector(frame, { ...t, x: t.x + 1 }, 4096)
    for (const ty of [0, 1000, 2048, 4096]) {
      const pa = a.project(4096, ty)
      const pb = b.project(0, ty)
      expect(pa[0] + a.center[0]).toBeCloseTo(pb[0] + b.center[0], 6)
      expect(pa[1] + a.center[1]).toBeCloseTo(pb[1] + b.center[1], 6)
    }
  })

  it('lists the tiles around a point nearest first', () => {
    const tiles = tilesAround(PROJ.habima.p, 15, 1)
    expect(tiles).toHaveLength(9)
    expect(tiles[0]).toEqual(tileAt(PROJ.habima.p, 15))
  })
})
