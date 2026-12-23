/**
 * Spatial invariants of the ride's geometry, tested with generated inputs (fast-check, fixed
 * seed so the gate is deterministic). Each generator states its domain.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { LAUNCH_REGION } from '../region.ts'
import { BIKE_LIMITS, stepBike, type BikeState } from './bike.ts'
import { lngLatToTileXY, makeFrame, tileProjector, tileXYToLngLat } from './frame.ts'
import { clipRing, pointInRing, ringCentroid, signedArea, type Pt } from './geom.ts'
import { RIDE_ZOOM } from './schema.ts'
import { LOAD_POLICY, TileLoads, type LoadState } from './tileLoads.ts'
import { offsetLine } from './tileScene.ts'

const RUN = { seed: 20261222, numRuns: 300 } as const
const frame = makeFrame(LAUNCH_REGION.center)
const [W, S, E, N] = LAUNCH_REGION.bbox

/** EPSG:4326 `[lng, lat]` in the launch bbox widened by 0.2° (about 20 km) on every side. */
const lngLat = fc.tuple(
  fc.double({ min: W - 0.2, max: E + 0.2, noNaN: true }),
  fc.double({ min: S - 0.2, max: N + 0.2, noNaN: true }),
)

/**
 * A simple (star-shaped) ring in tile units, anywhere from well inside to well outside a
 * 4096-unit tile: 3 to 12 vertices at increasing angles around a centre.
 */
const starRing = fc
  .record({
    cx: fc.double({ min: -1500, max: 5500, noNaN: true }),
    cy: fc.double({ min: -1500, max: 5500, noNaN: true }),
    radii: fc.array(fc.double({ min: 20, max: 3000, noNaN: true }), { minLength: 3, maxLength: 12 }),
  })
  .map(({ cx, cy, radii }): Pt[] => radii.map((r, i) => {
    const a = (i / radii.length) * 2 * Math.PI
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const
  }))

describe('ride frame (generated points, launch region ± 0.2°)', () => {
  it('returns its input from a round trip within 1e-8° (about 1 mm)', () => {
    fc.assert(fc.property(lngLat, (p) => {
      const back = frame.toLngLat(frame.toLocal(p))
      expect(Math.abs(back[0] - p[0])).toBeLessThan(1e-8)
      expect(Math.abs(back[1] - p[1])).toBeLessThan(1e-8)
    }), RUN)
  })

  it('puts east to the right and north up', () => {
    fc.assert(fc.property(lngLat, (p) => {
      const [e, n] = frame.toLocal(p)
      const [e2] = frame.toLocal([p[0] + 1e-4, p[1]])
      const [, n2] = frame.toLocal([p[0], p[1] + 1e-4])
      expect(e2).toBeGreaterThan(e)
      expect(n2).toBeGreaterThan(n)
    }), RUN)
  })

  it('places any point of any z15 tile within 2 cm of its exact projection', () => {
    const inTile = fc.tuple(lngLat, fc.double({ min: 0, max: 4096, noNaN: true }), fc.double({ min: 0, max: 4096, noNaN: true }))
    fc.assert(fc.property(inTile, ([p, tx, ty]) => {
      const [fx, fy] = lngLatToTileXY(p, RIDE_ZOOM)
      const tile = { z: RIDE_ZOOM, x: Math.floor(fx), y: Math.floor(fy) }
      const proj = tileProjector(frame, tile, 4096)
      const [dx, dy] = proj.project(tx, ty)
      const exact = frame.toLocal(tileXYToLngLat(tile.x + tx / 4096, tile.y + ty / 4096, RIDE_ZOOM))
      expect(Math.hypot(proj.center[0] + dx - exact[0], proj.center[1] + dy - exact[1])).toBeLessThan(0.02)
    }), RUN)
  })
})

describe('ring geometry (generated star-shaped rings, tile units)', () => {
  it('negates the signed area when the ring is reversed', () => {
    fc.assert(fc.property(starRing, (ring) => {
      const a = signedArea(ring)
      expect(signedArea([...ring].reverse())).toBeCloseTo(-a, 3)
    }), RUN)
  })

  it('clips to the tile square: inside it, never larger than the input, and stable when repeated', () => {
    fc.assert(fc.property(starRing, (ring) => {
      const clipped = clipRing(ring, 0, 4096)
      for (const [x, y] of clipped) {
        expect(x).toBeGreaterThanOrEqual(-1e-6)
        expect(x).toBeLessThanOrEqual(4096 + 1e-6)
        expect(y).toBeGreaterThanOrEqual(-1e-6)
        expect(y).toBeLessThanOrEqual(4096 + 1e-6)
      }
      const before = Math.abs(signedArea(ring))
      const after = Math.abs(signedArea(clipped))
      expect(after).toBeLessThanOrEqual(before + 1e-3)
      expect(after).toBeLessThanOrEqual(4096 * 4096 + 1e-3)
      expect(Math.abs(signedArea(clipRing(clipped, 0, 4096)))).toBeCloseTo(after, 3)
    }), RUN)
  })

  it('leaves a ring that is already inside the square unchanged in area', () => {
    const inside = starRing.map((ring) => {
      // Shrink into the middle of the tile: same shape, guaranteed inside.
      const [cx, cy] = ringCentroid(ring)
      return ring.map(([x, y]): Pt => [2048 + (x - cx) * 0.1, 2048 + (y - cy) * 0.1])
    })
    fc.assert(fc.property(inside, (ring) => {
      expect(Math.abs(signedArea(clipRing(ring, 0, 4096)))).toBeCloseTo(Math.abs(signedArea(ring)), 3)
    }), RUN)
  })

  it('finds the centre of a star-shaped ring inside it and a far point outside', () => {
    const withCentre = fc.record({
      radii: fc.array(fc.double({ min: 20, max: 3000, noNaN: true }), { minLength: 3, maxLength: 12 }),
      cx: fc.double({ min: -1500, max: 5500, noNaN: true }),
      cy: fc.double({ min: -1500, max: 5500, noNaN: true }),
    })
    fc.assert(fc.property(withCentre, ({ radii, cx, cy }) => {
      const ring = radii.map((r, i): Pt => {
        const a = (i / radii.length) * 2 * Math.PI
        return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
      })
      // With three or four vertices the generating centre can sit on an edge; skip those.
      fc.pre(radii.length >= 5)
      expect(pointInRing(cx, cy, ring)).toBe(true)
      expect(pointInRing(cx + 1e5, cy + 1e5, ring)).toBe(false)
    }), RUN)
  })
})

describe('offsetLine (generated polylines, scene metres)', () => {
  /** 2 to 20 vertices, steps of 2 to 60 m, turning at most 60° at a vertex. */
  const polyline = fc
    .array(fc.record({ step: fc.double({ min: 2, max: 60, noNaN: true }), turn: fc.double({ min: -Math.PI / 3, max: Math.PI / 3, noNaN: true }) }), { minLength: 1, maxLength: 19 })
    .map((moves): Pt[] => {
      const pts: Pt[] = [[0, 0]]
      let heading = 0
      for (const m of moves) {
        heading += m.turn
        const [x, y] = pts[pts.length - 1]
        pts.push([x + m.step * Math.cos(heading), y + m.step * Math.sin(heading)])
      }
      return pts
    })
  const offset = fc.double({ min: -8, max: 8, noNaN: true })

  it('keeps the vertex count and moves every vertex at least the offset, at most twice it', () => {
    fc.assert(fc.property(polyline, offset, (pts, off) => {
      const out = offsetLine(pts, off)
      expect(out).toHaveLength(pts.length)
      out.forEach((p, i) => {
        const d = Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])
        expect(d).toBeGreaterThanOrEqual(Math.abs(off) - 1e-6)
        expect(d).toBeLessThanOrEqual(Math.abs(off) * 2 + 1e-6)
      })
    }), RUN)
  })

  it('puts opposite offsets on opposite sides of the line', () => {
    fc.assert(fc.property(polyline, fc.double({ min: 0.2, max: 8, noNaN: true }), (pts, off) => {
      const l = offsetLine(pts, off)
      const r = offsetLine(pts, -off)
      const dx = pts[1][0] - pts[0][0]
      const dy = pts[1][1] - pts[0][1]
      const side = (p: Pt) => Math.sign(dx * (p[1] - pts[0][1]) - dy * (p[0] - pts[0][0]))
      expect(side(l[0]) * side(r[0])).toBe(-1)
    }), RUN)
  })
})

describe('bike model (generated inputs)', () => {
  it('never exceeds its top speed or produces a non-finite state', () => {
    const input = fc.record({
      throttle: fc.double({ min: -1, max: 2, noNaN: true }),
      brake: fc.double({ min: -1, max: 2, noNaN: true }),
      steer: fc.double({ min: -3, max: 3, noNaN: true }),
    })
    fc.assert(fc.property(fc.array(input, { minLength: 1, maxLength: 200 }), fc.double({ min: 0.001, max: 0.05, noNaN: true }), (inputs, dt) => {
      let s: BikeState = { x: 0, z: 0, heading: 0, speed: 0, steer: 0 }
      for (const i of inputs) {
        const before = s
        s = stepBike(s, i, dt)
        for (const v of [s.x, s.z, s.heading, s.speed, s.steer]) expect(Number.isFinite(v)).toBe(true)
        expect(Math.abs(s.speed)).toBeLessThanOrEqual(BIKE_LIMITS.maxSpeed + 1e-9)
        // A step never moves the rider further than top speed allows: no tunnelling through walls.
        expect(Math.hypot(s.x - before.x, s.z - before.z)).toBeLessThanOrEqual(BIKE_LIMITS.maxSpeed * dt + 1e-9)
      }
    }), RUN)
  })
})

describe('tile loading (generated orders of asks, answers, failures and time)', () => {
  type Cmd =
    | { t: 'want'; key: number }
    | { t: 'resolve'; pick: number; empty: boolean }
    | { t: 'reject'; pick: number }
    | { t: 'tick'; ms: number }
    | { t: 'forget'; key: number }
  const cmd: fc.Arbitrary<Cmd> = fc.oneof(
    fc.record({ t: fc.constant('want' as const), key: fc.integer({ min: 0, max: 3 }) }),
    fc.record({ t: fc.constant('resolve' as const), pick: fc.nat(), empty: fc.boolean() }),
    fc.record({ t: fc.constant('reject' as const), pick: fc.nat() }),
    fc.record({ t: fc.constant('tick' as const), ms: fc.integer({ min: 0, max: 40000 }) }),
    fc.record({ t: fc.constant('forget' as const), key: fc.integer({ min: 0, max: 3 }) }),
  )

  it('answers count once, only for the current request of a tile that is still wanted', () => {
    fc.assert(fc.property(fc.array(cmd, { maxLength: 80 }), (cmds) => {
      const loads = new TileLoads<number>(LOAD_POLICY)
      // Every request ever sent, answered in any order, any number of times (late and repeated).
      const sent: { id: number; key: string }[] = []
      const current = new Map<string, number>()
      let now = 0
      for (const c of cmds) {
        if (c.t === 'want') {
          const req = loads.want(String(c.key), c.key, now)
          if (req) {
            expect(current.has(req.key)).toBe(false)
            sent.push(req)
            current.set(req.key, req.id)
          }
        } else if (c.t === 'forget') {
          loads.forget(String(c.key))
          current.delete(String(c.key))
        } else if (c.t === 'tick') {
          now += c.ms
          for (const key of loads.keys()) if (loads.state(key) !== 'pending') current.delete(key)
          for (const req of loads.tick(now)) {
            sent.push(req)
            current.set(req.key, req.id)
          }
          for (const key of [...current.keys()]) if (loads.state(key) !== 'pending') current.delete(key)
        } else if (sent.length) {
          const req = sent[c.pick % sent.length]
          const isCurrent = current.get(req.key) === req.id
          const got = c.t === 'resolve' ? loads.resolve(req.id, c.empty ? 'empty' : 'loaded') : loads.reject(req.id, now)
          expect(got).toBe(isCurrent ? req.key : null)
          if (isCurrent) current.delete(req.key)
        }
        // Whatever happened: one pending request at most per tile, and only known states.
        const states: LoadState[] = ['pending', 'waiting', 'loaded', 'empty', 'failed']
        for (const key of loads.keys()) {
          expect(states).toContain(loads.state(key))
          expect(loads.state(key) === 'pending').toBe(current.has(key))
        }
        expect(loads.inFlight()).toBe(loads.keys().filter((k) => loads.state(k) === 'pending' || loads.state(k) === 'waiting').length)
      }
    }), RUN)
  })
})
