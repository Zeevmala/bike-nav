import { describe, expect, it } from 'vitest'
import { LAUNCH_REGION } from '../region.ts'
import type { RawFeature, RawTile } from './decode.ts'
import { makeFrame, tileAt, tileProjector, tileXYToLngLat } from './frame.ts'
import { pointInRing, type Pt } from './geom.ts'
import { buildTileScene, INSTANCE_STRIDE, offsetLine, transferables, type MeshData } from './tileScene.ts'

const frame = makeFrame(LAUNCH_REGION.center)
const tile = tileAt([34.7799, 32.0727], 15)
const proj = tileProjector(frame, tile, 4096)
const M = proj.metresPerUnit

const sq = (x: number, y: number, s: number): Pt[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]
const building = (id: number, ring: Pt[], props: Record<string, string | number> = {}): RawFeature => ({
  id, type: 3, props: { kind: 'yes', ...props }, geom: [ring],
})
const road = (id: number, pts: Pt[], props: Record<string, string> = {}): RawFeature => ({ id, type: 2, props: { kind: 'residential', ...props }, geom: [pts] })
const point = (id: number, p: Pt, kind: string): RawFeature => ({ id, type: 1, props: { kind }, geom: [[p]] })
const scene = (layers: RawTile['layers'], decorTrees = false) => buildTileScene({ extent: 4096, layers }, tile, frame, { decorTrees })

const tris = (m: MeshData) => m.index.length / 3
function eachTri(m: MeshData, fn: (a: number[], b: number[], c: number[], n?: number[]) => void) {
  const v = (i: number) => [m.position[i * 3], m.position[i * 3 + 1], m.position[i * 3 + 2]]
  for (let t = 0; t < m.index.length; t += 3) {
    const [i, j, k] = [m.index[t], m.index[t + 1], m.index[t + 2]]
    fn(v(i), v(j), v(k), m.normal ? [m.normal[i * 3], m.normal[i * 3 + 1], m.normal[i * 3 + 2]] : undefined)
  }
}
const cross = (a: number[], b: number[], c: number[]) => {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
}

describe('buildings', () => {
  it('extrudes a mapped height in real metres with outward walls and an upward roof', () => {
    const s = scene({ building: [building(1, sq(2000, 2000, 80), { height: '14' })] })
    expect(s.stats.buildings).toBe(1)
    expect(s.stats.heights).toEqual({ height: 1, levels: 0, assumed: 0 })
    const w = s.walls.plaster
    expect(tris(w)).toBe(8) // four walls, two triangles each
    const ys = [...w.position].filter((_, i) => i % 3 === 1)
    expect(Math.max(...ys)).toBe(14)
    expect(Math.min(...ys)).toBe(0)
    // The footprint is 80 tile units ≈ 20 m on the ground, not 80 x a Mercator metre.
    const xs = [...w.position].filter((_, i) => i % 3 === 0)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(80 * M, 1)
    expect(80 * M).toBeGreaterThan(20)
    expect(80 * M).toBeLessThan(20.5)
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2
    const zs = [...w.position].filter((_, i) => i % 3 === 2)
    const cz = (Math.max(...zs) + Math.min(...zs)) / 2
    eachTri(w, (a, b, c, n) => {
      const g = cross(a, b, c)
      const mid = [(a[0] + b[0] + c[0]) / 3 - cx, 0, (a[2] + b[2] + c[2]) / 3 - cz]
      // Geometric normal and stored normal both point away from the building centre.
      expect(g[0] * mid[0] + g[2] * mid[2]).toBeGreaterThan(0)
      expect(n![0] * mid[0] + n![2] * mid[2]).toBeGreaterThan(0)
    })
    eachTri(s.roofs, (a, b, c) => {
      expect(cross(a, b, c)[1]).toBeGreaterThan(0)
      expect(a[1]).toBe(14)
    })
    expect(s.colliders).toHaveLength(16)
  })

  it('counts where each height came from', () => {
    const s = scene({
      building: [
        building(1, sq(100, 100, 40), { height: '20' }),
        building(2, sq(300, 100, 40), { 'building:levels': '5' }),
        building(3, sq(500, 100, 40)),
        building(4, sq(700, 100, 40)),
      ],
    })
    expect(s.stats.heights).toEqual({ height: 1, levels: 1, assumed: 2 })
    // The data-source colours differ between a mapped and an assumed building.
    const c2 = s.walls.plaster.color2!
    expect(new Set([...c2].map((v) => v.toFixed(3))).size).toBeGreaterThan(3)
  })

  it('builds no wall on a tile seam, so a building split by two tiles has no inner wall', () => {
    const whole = scene({ building: [building(1, sq(2000, 2000, 80), { height: '10' })] })
    const cut = scene({ building: [building(1, sq(-40, 2000, 80), { height: '10' })] })
    expect(tris(whole.walls.plaster)).toBe(8)
    expect(tris(cut.walls.plaster)).toBe(6) // three walls: the cut side is open
    const xs = [...cut.walls.plaster.position].filter((_, i) => i % 3 === 0)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(40 * M, 1)
  })

  it('draws a building mapped in parts by its parts, not its outline', () => {
    const outline = building(1, sq(1000, 1000, 200), { height: '60' })
    const part = building(2, sq(1040, 1040, 60), { part: 1, height: '160', min_height: '0' })
    const s = scene({ building: [outline, part] })
    expect(s.stats.buildings).toBe(1)
    expect(tris(s.walls.glass)).toBe(8)
    expect(tris(s.walls.plaster)).toBe(0)
  })

  it('leaves an overhanging part out of the colliders', () => {
    const s = scene({ building: [building(2, sq(1040, 1040, 60), { part: 1, height: '30', min_height: '6' })] })
    expect(s.colliders).toHaveLength(0)
    expect(Math.min(...[...s.walls.plaster.position].filter((_, i) => i % 3 === 1))).toBe(6)
  })

  it('walls of a courtyard face into the courtyard', () => {
    const ring = sq(1000, 1000, 200)
    const hole = [...sq(1060, 1060, 80)].reverse()
    const s = scene({ building: [{ id: 5, type: 3, props: { kind: 'yes', height: '12' }, geom: [ring, hole] }] })
    expect(tris(s.walls.plaster)).toBe(16)
    const w = s.walls.plaster
    const xs = [...w.position].filter((_, i) => i % 3 === 0)
    const zs = [...w.position].filter((_, i) => i % 3 === 2)
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2
    const cz = (Math.max(...zs) + Math.min(...zs)) / 2
    let inward = 0
    eachTri(w, (a, b, c) => {
      const g = cross(a, b, c)
      const mid = [(a[0] + b[0] + c[0]) / 3 - cx, (a[2] + b[2] + c[2]) / 3 - cz]
      if (g[0] * mid[0] + g[2] * mid[1] < 0) inward++
    })
    expect(inward).toBe(8) // the four courtyard walls
  })
})

describe('roads and ground', () => {
  it('draws every ground triangle face-up at ground level', () => {
    const s = scene({
      road: [road(1, [[0, 2000], [4096, 2000]], { kind: 'tertiary', 'cycleway:right': 'lane' }), road(2, [[2000, 0], [2100, 4096]], { kind: 'cycleway' })],
      area: [{ id: 9, type: 3, props: { kind: 'park' }, geom: [sq(500, 500, 600)] }],
      sea: [{ id: 0, type: 3, props: {}, geom: [sq(-64, 3000, 800)] }],
    })
    expect(tris(s.flat)).toBeGreaterThan(20)
    eachTri(s.flat, (a, b, c) => {
      expect(a[1]).toBe(0)
      expect(cross(a, b, c)[1]).toBeGreaterThanOrEqual(0)
    })
  })

  it('reports road centrelines in absolute scene metres with their real length', () => {
    const s = scene({ road: [road(1, [[0, 2000], [4096, 2000]], { name: 'x', 'name:he': 'אלנבי' })] })
    expect(s.roads).toHaveLength(1)
    const r = s.roads[0]
    expect(r.name).toBe('אלנבי')
    const len = Math.hypot(r.pts[2] - r.pts[0], r.pts[3] - r.pts[1])
    // Exact ends of that tile row in the frame. (Mercator scale changes by 5 cm per km across
    // one tile here, so the row is not exactly 4096 x the north edge's metres per unit.)
    const a = frame.toLocal(tileXYToLngLat(tile.x, tile.y + 2000 / 4096, 15))
    const b = frame.toLocal(tileXYToLngLat(tile.x + 1, tile.y + 2000 / 4096, 15))
    const exact = Math.hypot(b[0] - a[0], b[1] - a[1])
    expect(Math.abs(len - exact)).toBeLessThan(0.01)
    expect(Math.abs(len - 4096 * M)).toBeLessThan(0.1)
    expect(s.stats.roadKm).toBeCloseTo(exact / 1000, 2)
    // Absolute: the midpoint is the tile centre's row in the frame.
    expect((r.pts[0] + r.pts[2]) / 2).toBeCloseTo(s.center[0], 0)
  })

  it('classifies bike infrastructure on the way with the shared table', () => {
    const s = scene({
      road: [
        road(1, [[0, 1000], [4096, 1000]], { kind: 'tertiary', 'cycleway:left': 'lane' }),
        road(2, [[0, 2000], [4096, 2000]], { kind: 'cycleway' }),
        road(3, [[0, 3000], [4096, 3000]], { kind: 'path', bicycle: 'designated', foot: 'designated' }),
        road(4, [[0, 3500], [4096, 3500]], { kind: 'residential' }),
      ],
    })
    expect(s.roads.map((r) => [r.bike, r.bikeSide])).toEqual([['lane', 'left'], ['dedicated', 'both'], ['shared_path', 'both'], [null, null]])
  })

  it('a painted lane adds paint on the tagged side only', () => {
    const line: Pt[] = [[0, 2000], [4096, 2000]]
    const plain = scene({ road: [road(1, line, { kind: 'residential' })] })
    const right = scene({ road: [road(1, line, { kind: 'residential', 'cycleway:right': 'lane' })] })
    const left = scene({ road: [road(1, line, { kind: 'residential', 'cycleway:left': 'lane' })] })
    const both = scene({ road: [road(1, line, { kind: 'residential', cycleway: 'lane' })] })
    expect(tris(right.flat) - tris(plain.flat)).toBe(2)
    expect(tris(both.flat) - tris(plain.flat)).toBe(4)
    // Travel is east (+x), so right of travel is south (+z): the paint shifts the mean that way.
    const meanZ = (m: MeshData) => [...m.position].filter((_, i) => i % 3 === 2).reduce((a, v) => a + v, 0) / (m.position.length / 3)
    expect(meanZ(right.flat)).toBeGreaterThan(meanZ(plain.flat))
    expect(meanZ(left.flat)).toBeLessThan(meanZ(plain.flat))
  })

  it('skips tunnels and sidewalk centrelines', () => {
    const s = scene({
      road: [
        road(1, [[0, 1000], [4096, 1000]], { tunnel: 'yes' }),
        road(2, [[0, 2000], [4096, 2000]], { kind: 'footway', footway: 'sidewalk' }),
      ],
    })
    expect(s.roads).toHaveLength(0)
    expect(tris(s.flat)).toBe(0)
  })

  it('offsets to the left of travel', () => {
    // Heading east (+x): left is north, which is -z in the scene.
    expect(offsetLine([[0, 0], [10, 0]], 2)).toEqual([[0, -2], [10, -2]])
    // A right-angle bend keeps the width (mitre).
    const bent = offsetLine([[0, 0], [10, 0], [10, 10]], 1)
    expect(bent[1][0]).toBeCloseTo(11)
    expect(bent[1][1]).toBeCloseTo(-1)
  })
})

describe('street furniture and trees', () => {
  it('keeps mapped trees and moves a signal mapped on the carriageway to the kerb', () => {
    const s = scene({
      road: [road(1, [[0, 2000], [4096, 2000]], { kind: 'tertiary' })],
      point: [point(10, [1000, 1900], 'tree'), point(11, [1500, 2000], 'traffic_signals'), point(12, [5000, 100], 'tree')],
    })
    expect(s.stats.treesMapped).toBe(1) // the third point lies in the buffer, outside the tile
    expect(s.instances.tree).toHaveLength(INSTANCE_STRIDE)
    const sig = s.instances.signal
    expect(sig).toHaveLength(INSTANCE_STRIDE)
    const roadZ = proj.project(1500, 2000)[1] * -1
    expect(Math.abs(sig[1] - roadZ)).toBeGreaterThan(3.75) // half of 7.5 m, plus clearance
  })

  it('paints a zebra across the road at a crossing node', () => {
    const base = scene({ road: [road(1, [[0, 2000], [4096, 2000]], { kind: 'residential' })] })
    const s = scene({ road: [road(1, [[0, 2000], [4096, 2000]], { kind: 'residential' })], point: [point(20, [1000, 2000], 'crossing')] })
    expect(tris(s.flat) - tris(base.flat)).toBeGreaterThanOrEqual(10)
  })

  it('rule-placed trees never stand in a building, on a road or in water, and are counted apart', () => {
    const park: Pt[] = sq(400, 400, 1600)
    const pond: Pt[] = sq(900, 900, 300)
    const house: Pt[] = sq(1400, 600, 200)
    const path: Pt[] = [[400, 1200], [2000, 1200]]
    const s = scene(
      {
        area: [{ id: 1, type: 3, props: { kind: 'park' }, geom: [park] }, { id: 2, type: 3, props: { kind: 'water' }, geom: [pond] }],
        building: [building(3, house, { height: '8' })],
        road: [road(4, path, { kind: 'footway' }), road(5, [[0, 3000], [4096, 3000]], { kind: 'residential' })],
      },
      true,
    )
    expect(s.stats.treesMapped).toBe(0)
    expect(s.stats.treesDecor).toBeGreaterThan(20)
    const toScene = (ring: Pt[]) => ring.map((p) => { const [e, n] = proj.project(p[0], p[1]); return [e, -n] as Pt })
    const pondS = toScene(pond)
    const houseS = toScene(house)
    const pathZ = -proj.project(0, 1200)[1]
    const streetZ = -proj.project(0, 3000)[1]
    const d = s.instances.treeDecor
    for (let i = 0; i < d.length; i += INSTANCE_STRIDE) {
      expect(pointInRing(d[i], d[i + 1], pondS)).toBe(false)
      expect(pointInRing(d[i], d[i + 1], houseS)).toBe(false)
      expect(Math.abs(d[i + 1] - streetZ)).toBeGreaterThan(3)
      if (d[i] > toScene(path)[0][0] && d[i] < toScene(path)[1][0]) expect(Math.abs(d[i + 1] - pathZ)).toBeGreaterThan(1)
    }
    expect(scene({ area: [{ id: 1, type: 3, props: { kind: 'park' }, geom: [park] }] }, false).stats.treesDecor).toBe(0)
  })

  it('is deterministic and hands back transferable buffers', () => {
    const layers = { building: [building(1, sq(2000, 2000, 80))], road: [road(2, [[0, 100], [4096, 300]])] }
    const a = scene(layers, true)
    const b = scene(layers, true)
    expect([...a.walls.plaster.position]).toEqual([...b.walls.plaster.position])
    expect([...a.instances.treeDecor]).toEqual([...b.instances.treeDecor])
    expect(transferables(a).length).toBeGreaterThan(10)
    expect(a.key).toBe(`15/${tile.x}/${tile.y}`)
  })
})
