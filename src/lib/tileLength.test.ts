import { describe, expect, it } from 'vitest'
import { addKm, clipLine, formatKmTable, tileLinesKm, tilePointToLngLat, tileRange, type KmTable } from './tileLength.ts'
import { haversineKm } from './golden.ts'

const P = (x: number, y: number) => ({ x, y })
const interpolateX = (a: { x: number; y: number }, b: { x: number; y: number }, x: number) =>
  P(x, a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x))

describe('clipLine', () => {
  it('keeps a line that is fully inside', () => {
    expect(clipLine([P(1, 1), P(5, 5), P(9, 1)], 0, 10)).toEqual([[P(1, 1), P(5, 5), P(9, 1)]])
  })

  it('cuts the buffer off both ends', () => {
    expect(clipLine([P(-5, 5), P(15, 5)], 0, 10)).toEqual([[P(0, 5), P(10, 5)]])
  })

  it('splits a line that leaves and re-enters', () => {
    expect(clipLine([P(2, 2), P(2, 14), P(8, 14), P(8, 2)], 0, 10)).toEqual([
      [P(2, 2), P(2, 10)],
      [P(8, 10), P(8, 2)],
    ])
  })

  it('drops a line that is fully outside', () => {
    expect(clipLine([P(-5, -5), P(-1, 20)], 0, 10)).toEqual([])
  })
})

describe('tileLinesKm', () => {
  const z = 14
  const extent = 4096
  // A way crossing two adjacent tiles; each tile carries it with a 256 px buffer, as
  // Planetiler does. The clipped halves must sum to the way's true length.
  it('sums a buffered line split across two tiles to its true length', () => {
    const { minX: tx, minY: ty } = tileRange(z, [34.78, 32.07, 34.78, 32.07])
    const a = tilePointToLngLat(z, tx, ty, extent, P(1000, 2000))
    const b = tilePointToLngLat(z, tx + 1, ty, extent, P(3000, 2100))
    // the same way in both tiles' pixel spaces, extended past the edge by the buffer
    const inLeft = [P(1000, 2000), P(4096 + 3000, 2100)]
    const inRight = [P(1000 - 4096, 2000), P(3000, 2100)]
    const bufLeft = [inLeft[0], interpolateX(inLeft[0], inLeft[1], 4096 + 256)]
    const bufRight = [interpolateX(inRight[0], inRight[1], -256), inRight[1]]
    const left = tileLinesKm(z, tx, ty, extent, [bufLeft])
    const right = tileLinesKm(z, tx + 1, ty, extent, [bufRight])
    // straight in Mercator ≈ straight on the ground over ~3 km
    expect(left + right).toBeCloseTo(haversineKm(a, b), 2)
    // without clipping, the two buffers (2 × 256 px ≈ 0.26 km) would be counted twice
    const naive =
      haversineKm(tilePointToLngLat(z, tx, ty, extent, bufLeft[0]), tilePointToLngLat(z, tx, ty, extent, bufLeft[1])) +
      haversineKm(tilePointToLngLat(z, tx + 1, ty, extent, bufRight[0]), tilePointToLngLat(z, tx + 1, ty, extent, bufRight[1]))
    expect(naive - (left + right)).toBeGreaterThan(0.2)
  })

  it('measures a z14 tile edge as ~2.07 km at Tel Aviv latitude', () => {
    const { minX: tx, minY: ty } = tileRange(z, [34.78, 32.07, 34.78, 32.07])
    const km = tileLinesKm(z, tx, ty, extent, [[P(0, 2048), P(4096, 2048)]])
    // 40075 km · cos(32.07°) / 2^14
    expect(km).toBeCloseTo((40075.017 * Math.cos((32.07 * Math.PI) / 180)) / 2 ** 14, 1)
  })
})

describe('tileRange', () => {
  it('covers the launch bbox at z14 with a few dozen tiles', () => {
    const r = tileRange(14, [34.73, 32.0, 34.86, 32.15])
    const n = (r.maxX - r.minX + 1) * (r.maxY - r.minY + 1)
    expect(n).toBeGreaterThan(30)
    expect(n).toBeLessThan(100)
    const nw = tilePointToLngLat(14, r.minX, r.minY, 4096, P(0, 0))
    const se = tilePointToLngLat(14, r.maxX + 1, r.maxY + 1, 4096, P(0, 0))
    expect(nw[0]).toBeLessThanOrEqual(34.73)
    expect(nw[1]).toBeGreaterThanOrEqual(32.15)
    expect(se[0]).toBeGreaterThanOrEqual(34.86)
    expect(se[1]).toBeLessThanOrEqual(32.0)
  })
})

describe('formatKmTable', () => {
  it('sorts classes and sides and adds totals', () => {
    const t: KmTable = {}
    addKm(t, 'lane', 'right', 1.04)
    addKm(t, 'dedicated', 'both', 10)
    addKm(t, 'lane', 'left', 0.5)
    addKm(t, 'lane', 'right', 1)
    expect(formatKmTable(t)).toEqual([
      'km.dedicated.both=10.0',
      'km.dedicated.total=10.0',
      'km.lane.left=0.5',
      'km.lane.right=2.0',
      'km.lane.total=2.5',
      'km.total=12.5',
    ])
  })
})
