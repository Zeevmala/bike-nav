import { describe, expect, it } from 'vitest'
import { alongLine, classifyRings, clipRing, lineLength, onBoundary, pointInPolygon, pointInRing, ringCentroid, SegGrid, signedArea, type Pt } from './geom.ts'

const square = (x: number, y: number, s: number): Pt[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]]

describe('rings', () => {
  it('measures signed area and centroid', () => {
    expect(signedArea(square(0, 0, 10))).toBe(100)
    expect(signedArea([...square(0, 0, 10)].reverse())).toBe(-100)
    expect(ringCentroid(square(2, 4, 10))).toEqual([7, 9])
  })

  it('clips to the tile square and keeps the area inside it', () => {
    const clipped = clipRing(square(-50, 100, 200), 0, 4096)
    expect(Math.abs(signedArea(clipped))).toBe(150 * 200)
    expect(clipped.every(([x, y]) => x >= 0 && x <= 4096 && y >= 0 && y <= 4096)).toBe(true)
    expect(clipRing(square(-300, -300, 100), 0, 4096)).toEqual([])
    expect(clipRing(square(10, 10, 20), 0, 4096)).toEqual(square(10, 10, 20))
  })

  it('two neighbouring tiles clip one building into pieces that add up to it', () => {
    // A building straddling the edge x = 4096 of the left tile (= x = 0 of the right one).
    const b = square(4000, 500, 300)
    const left = clipRing(b, 0, 4096)
    const right = clipRing(b.map(([x, y]) => [x - 4096, y] as Pt), 0, 4096)
    expect(Math.abs(signedArea(left)) + Math.abs(signedArea(right))).toBe(300 * 300)
    // The cut edge is on the boundary in both pieces, so neither builds a wall there.
    const seam = (ring: Pt[]) => ring.filter((p, i) => onBoundary(p, ring[(i + 1) % ring.length], 0, 4096)).length
    expect(seam(left)).toBe(1)
    expect(seam(right)).toBe(1)
  })

  it('groups rings into polygons with holes by winding', () => {
    const outer = square(0, 0, 100)
    const hole = [...square(40, 40, 20)].reverse()
    const second = square(200, 0, 50)
    const polys = classifyRings([outer, hole, second])
    expect(polys).toHaveLength(2)
    expect(polys[0].holes).toHaveLength(1)
    expect(pointInPolygon(10, 10, polys[0])).toBe(true)
    expect(pointInPolygon(50, 50, polys[0])).toBe(false)
    expect(pointInRing(210, 10, polys[1].outer)).toBe(true)
  })

  it('drops rings with no area', () => {
    expect(classifyRings([[[0, 0], [10, 0], [20, 0]]])).toEqual([])
  })
})

describe('segment grid', () => {
  it('finds the nearest segment and ignores far ones', () => {
    const g = new SegGrid(10)
    g.add(0, 0, 100, 0, 7)
    g.add(0, 50, 100, 50, 8)
    const hit = g.nearest(30, 4, 20)
    expect(hit?.tag).toBe(7)
    expect(hit?.distance).toBeCloseTo(4)
    expect(g.nearest(30, 25, 5)).toBeNull()
    expect(g.within(30, 25, 30).map((h) => h.tag).sort()).toEqual([7, 8])
  })

  it('pushes a circle out of a wall and leaves a clear one alone', () => {
    const g = new SegGrid(10)
    g.add(0, 0, 100, 0)
    const pushed = g.resolveCircle(50, 0.2, 0.5)
    expect(pushed.hit).toBe(true)
    expect(pushed.y).toBeCloseTo(0.5)
    expect(g.resolveCircle(50, 3, 0.5)).toEqual({ x: 50, y: 3, hit: false })
  })

  it('keeps a rider out of a closed building however they approach (seeded walk)', () => {
    const g = new SegGrid(8)
    const b = square(10, 10, 20)
    b.forEach((p, i) => {
      const q = b[(i + 1) % 4]
      g.add(p[0], p[1], q[0], q[1])
    })
    let seed = 12345
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
    for (let trial = 0; trial < 200; trial++) {
      let x = rnd() * 60 - 10
      let y = -5
      const heading = (rnd() * 0.8 + 0.1) * Math.PI
      for (let step = 0; step < 400; step++) {
        x += Math.cos(heading) * 0.15
        y += Math.sin(heading) * 0.15
        const r = g.resolveCircle(x, y, 0.45)
        x = r.x
        y = r.y
        expect(pointInRing(x, y, b), `inside at ${x},${y}`).toBe(false)
      }
    }
  })
})

describe('polylines', () => {
  it('walks a line at a fixed step', () => {
    const pts = alongLine([[0, 0], [10, 0], [10, 10]], 5, 2.5)
    expect(pts.map((p) => [p.x, p.y])).toEqual([[2.5, 0], [7.5, 0], [10, 2.5], [10, 7.5]])
    expect(lineLength([[0, 0], [10, 0], [10, 10]])).toBe(20)
  })
})
