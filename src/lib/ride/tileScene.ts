/**
 * One ride tile → everything the renderer needs for it, as flat typed arrays.
 *
 * Pure and renderer-free on purpose: it runs in a web worker (src/ride/tiles.worker.ts), is
 * unit-tested here, and three.js only ever sees its output. Geometry is in scene metres
 * relative to the tile centre (x east, y up, z south); `center` places the tile in the frame.
 *
 * What is data and what is a guess is kept apart all the way to the screen:
 *   - a building's height carries its source (mapped height, mapped levels, assumed) in the
 *     second colour set, which the "data source" view shows;
 *   - trees are split into `tree` (mapped in OSM) and `treeDecor` (placed by rule so streets
 *     and parks are not bare), and the same view hides the second kind.
 */
import earcut from 'earcut'
import type { OverlayClass, Side } from '../bikeTags.ts'
import { clipLine } from '../tileLength.ts'
import type { RawFeature, RawTile } from './decode.ts'
import { tileKey, type Frame, type TileId, tileProjector } from './frame.ts'
import { alongLine, classifyRings, clipRing, lineLength, onBoundary, pointInPolygon, ringCentroid, SegGrid, signedArea, type Polygon, type Pt } from './geom.ts'
import { BIKE, FLAT, GLASS, mix, PLAIN, PLASTER, scale, SOURCE_COLOUR, tagColour, type RGB } from './palette.ts'
import {
  buildingHeight, displayName, hash32, HEIGHT_SOURCES, isOneway, isTunnel, parseCount, rand01, roadBike, roadSurface, roadWidth,
  STOREY_M, wallStyle, type HeightSource, type RoadSurface, type WallStyle,
} from './schema.ts'

export interface MeshData {
  position: Float32Array
  /** Per-vertex normal; absent on flat ground layers (always up). */
  normal?: Float32Array
  /** Walls only: u counts window bays along the wall, v counts storeys. */
  uv?: Float32Array
  color: Float32Array
  /** Buildings only: the height-source colour for the data-source view. */
  color2?: Float32Array
  index: Uint32Array
}

export const INSTANCE_KINDS = ['tree', 'treeDecor', 'lamp', 'signal', 'bench', 'busStop', 'bikeRack', 'bikeShare', 'fountain'] as const
export type InstanceKind = (typeof INSTANCE_KINDS)[number]
/** Floats per instance: x, z (tile-relative metres), scale, rotation about y (radians), tint 0..1. */
export const INSTANCE_STRIDE = 5

export interface RoadInfo {
  name: string | null
  kind: string
  surface: RoadSurface
  /** Best bike class on the way by the shared table, and the side it is on. */
  bike: OverlayClass | null
  bikeSide: Side | null
  halfWidth: number
  /** Centreline in absolute scene coordinates: x0, z0, x1, z1, … */
  pts: Float32Array
}

export interface TileStats {
  buildings: number
  heights: Record<HeightSource, number>
  roads: number
  roadKm: number
  treesMapped: number
  treesDecor: number
  triangles: number
}

export interface TileScene {
  key: string
  /** Tile centre in three.js scene coordinates (x east, z south). */
  center: [x: number, z: number]
  walls: Record<WallStyle, MeshData>
  roofs: MeshData
  /** Ground layers in paint order (sea, areas, kerbs, paths, roads, bike, markings). */
  flat: MeshData
  instances: Record<InstanceKind, Float32Array>
  /** Wall footprints for collision, absolute scene coordinates: ax, az, bx, bz, … */
  colliders: Float32Array
  roads: RoadInfo[]
  places: { name: string; x: number; z: number }[]
  stats: TileStats
}

/** Typed arrays of a scene, for `postMessage` transfer. */
export function transferables(s: TileScene): ArrayBuffer[] {
  const out: ArrayBuffer[] = []
  const add = (a?: Float32Array | Uint32Array) => a && out.push(a.buffer as ArrayBuffer)
  for (const m of [...Object.values(s.walls), s.roofs, s.flat]) {
    add(m.position); add(m.normal); add(m.uv); add(m.color); add(m.color2); add(m.index)
  }
  for (const a of Object.values(s.instances)) add(a)
  add(s.colliders)
  for (const r of s.roads) add(r.pts)
  return [...new Set(out)]
}

class Buf {
  pos: number[] = []
  nor: number[] = []
  uv: number[] = []
  col: number[] = []
  col2: number[] = []
  idx: number[] = []
  get count(): number {
    return this.pos.length / 3
  }
  data(opts: { normal?: boolean; uv?: boolean; color2?: boolean } = {}): MeshData {
    return {
      position: new Float32Array(this.pos),
      normal: opts.normal ? new Float32Array(this.nor) : undefined,
      uv: opts.uv ? new Float32Array(this.uv) : undefined,
      color: new Float32Array(this.col),
      color2: opts.color2 ? new Float32Array(this.col2) : undefined,
      index: new Uint32Array(this.idx),
    }
  }
}

/** Ground layers, bottom to top. Flat triangles are drawn in this order with no depth test. */
const FLAT_LAYERS = ['sea', 'area', 'kerb', 'foot', 'road', 'cycle', 'bike', 'mark', 'rail'] as const
type FlatLayer = (typeof FLAT_LAYERS)[number]

const AREA_COLOUR: Readonly<Record<string, RGB>> = {
  park: FLAT.park, garden: FLAT.park, dog_park: FLAT.grass, grass: FLAT.grass, meadow: FLAT.grass, village_green: FLAT.grass,
  recreation_ground: FLAT.grass, grassland: FLAT.grass, wood: FLAT.wood, forest: FLAT.wood, scrub: FLAT.wood, beach: FLAT.sand,
  sand: FLAT.sand, playground: FLAT.sand, water: FLAT.water, pitch: FLAT.pitch, swimming_pool: FLAT.pool, parking: FLAT.parking,
  plaza: FLAT.plaza, construction: FLAT.construction, pier: FLAT.pier, breakwater: FLAT.pier, cemetery: FLAT.cemetery,
  railway: FLAT.railway,
}
/** Areas that get rule-placed trees: lattice step (m) and the share of lattice points kept. */
const AREA_TREES: Readonly<Record<string, readonly [step: number, keep: number]>> = {
  park: [13, 0.5], garden: [11, 0.5], wood: [8, 0.8], forest: [8, 0.8], scrub: [12, 0.4], cemetery: [16, 0.35], village_green: [14, 0.4],
}
/** Streets that get rule-placed trees along the kerb: share of 11 m slots kept. */
const STREET_TREES: Readonly<Record<string, number>> = { residential: 0.5, living_street: 0.45, tertiary: 0.55, secondary: 0.55, primary: 0.4 }
const POINT_KIND: Readonly<Record<string, InstanceKind>> = {
  tree: 'tree', street_lamp: 'lamp', traffic_signals: 'signal', bench: 'bench', bus_stop: 'busStop', bicycle_parking: 'bikeRack',
  bicycle_rental: 'bikeShare', fountain: 'fountain',
}
const BIKE_RANK: Readonly<Record<OverlayClass, number>> = { dedicated: 3, lane: 2, shared_path: 1 }
const BAY_M = 3.4

/** Left of travel for a direction in the scene plane (x east, z south). */
const leftOf = (dx: number, dz: number): [number, number] => [dz, -dx]

/** Offset a polyline `off` metres to the left of travel (negative: right), mitred. */
export function offsetLine(pts: readonly Pt[], off: number): Pt[] {
  const dir = (a: Pt, b: Pt): [number, number] | null => {
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const l = Math.hypot(dx, dz)
    return l === 0 ? null : [dx / l, dz / l]
  }
  const n = pts.length
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const before = i > 0 ? dir(pts[i - 1], pts[i]) : null
    const after = i < n - 1 ? dir(pts[i], pts[i + 1]) : null
    const d0 = before ?? after ?? [1, 0]
    const d1 = after ?? before ?? [1, 0]
    const [n0x, n0z] = leftOf(d0[0], d0[1])
    const [n1x, n1z] = leftOf(d1[0], d1[1])
    let mx = n0x + n1x
    let mz = n0z + n1z
    const ml = Math.hypot(mx, mz)
    if (ml < 1e-6) {
      mx = n0x
      mz = n0z
    } else {
      mx /= ml
      mz /= ml
    }
    // Mitre: keep the offset width through a bend, capped so a hairpin does not spike.
    const k = off / Math.max(0.4, mx * n0x + mz * n0z)
    out.push([pts[i][0] + mx * k, pts[i][1] + mz * k])
  }
  return out
}

export interface BuildOptions {
  /** Rule-placed street and park trees (default on). */
  decorTrees?: boolean
}

export function buildTileScene(raw: RawTile, tile: TileId, frame: Frame, opts: BuildOptions = {}): TileScene {
  const E = raw.extent
  const proj = tileProjector(frame, tile, E)
  const cx = proj.center[0]
  const cz = -proj.center[1]
  /** Tile units → scene plane, relative to the tile centre. */
  const P = (p: Pt): Pt => {
    const [de, dn] = proj.project(p[0], p[1])
    return [de, -dn]
  }
  const decor = opts.decorTrees !== false

  const walls: Record<WallStyle, Buf> = { plaster: new Buf(), glass: new Buf(), plain: new Buf() }
  const roofs = new Buf()
  const flats = Object.fromEntries(FLAT_LAYERS.map((l) => [l, new Buf()])) as Record<FlatLayer, Buf>
  const inst = Object.fromEntries(INSTANCE_KINDS.map((k) => [k, [] as number[]])) as Record<InstanceKind, number[]>
  const colliders: number[] = []
  const stats: TileStats = {
    buildings: 0,
    heights: Object.fromEntries(HEIGHT_SOURCES.map((s) => [s, 0])) as Record<HeightSource, number>,
    roads: 0, roadKm: 0, treesMapped: 0, treesDecor: 0, triangles: 0,
  }

  // --- flat helpers ------------------------------------------------------------------------
  const flatTri = (b: Buf, a: Pt, c: Pt, d: Pt, col: RGB) => {
    // Keep the face up: n.y = (c - a) x (d - a) in the x/z plane.
    const up = (c[1] - a[1]) * (d[0] - a[0]) - (c[0] - a[0]) * (d[1] - a[1]) >= 0
    const i = b.count
    for (const p of up ? [a, c, d] : [a, d, c]) {
      b.pos.push(p[0], 0, p[1])
      b.col.push(col[0], col[1], col[2])
    }
    b.idx.push(i, i + 1, i + 2)
  }
  const fill = (b: Buf, poly: Polygon, col: RGB) => {
    const flat: number[] = []
    const holes: number[] = []
    for (const p of poly.outer) flat.push(p[0], p[1])
    for (const h of poly.holes) {
      holes.push(flat.length / 2)
      for (const p of h) flat.push(p[0], p[1])
    }
    const tris = earcut(flat, holes, 2)
    const at = (k: number): Pt => [flat[k * 2], flat[k * 2 + 1]]
    for (let t = 0; t < tris.length; t += 3) flatTri(b, at(tris[t]), at(tris[t + 1]), at(tris[t + 2]), col)
  }
  const strip = (b: Buf, pts: readonly Pt[], offA: number, offB: number, col: RGB) => {
    if (pts.length < 2) return
    const L = offsetLine(pts, offA)
    const R = offsetLine(pts, offB)
    for (let i = 0; i + 1 < pts.length; i++) {
      flatTri(b, L[i], R[i], R[i + 1], col)
      flatTri(b, L[i], R[i + 1], L[i + 1], col)
    }
  }
  const quad = (b: Buf, x: number, z: number, dx: number, dz: number, halfLen: number, halfWid: number, col: RGB) => {
    const [lx, lz] = leftOf(dx, dz)
    const c = (s: number, t: number): Pt => [x + dx * s * halfLen + lx * t * halfWid, z + dz * s * halfLen + lz * t * halfWid]
    flatTri(b, c(-1, 1), c(-1, -1), c(1, -1), col)
    flatTri(b, c(-1, 1), c(1, -1), c(1, 1), col)
  }
  const dashes = (b: Buf, pts: readonly Pt[], off: number, width: number, dash: number, gap: number, pad: number, col: RGB) => {
    const line = off === 0 ? pts : offsetLine(pts, off)
    const total = lineLength(line)
    if (total < pad * 2 + dash) return
    for (const s of alongLine(line, dash + gap, pad + dash / 2)) {
      quad(b, s.x, s.y, s.dx, s.dy, dash / 2, width / 2, col)
    }
  }

  /** Clip a polygon feature to the tile and return its polygons in scene and tile coordinates. */
  const polygons = (f: RawFeature): { tile: Polygon; scene: Polygon }[] => {
    const out: { tile: Polygon; scene: Polygon }[] = []
    for (const poly of classifyRings(f.geom)) {
      const outer = clipRing(poly.outer, 0, E)
      if (outer.length < 3 || signedArea(outer) === 0) continue
      const holes = poly.holes.map((h) => clipRing(h, 0, E)).filter((h) => h.length >= 3 && signedArea(h) !== 0)
      out.push({ tile: { outer, holes }, scene: { outer: outer.map(P), holes: holes.map((h) => h.map(P)) } })
    }
    return out
  }
  const lines = (f: RawFeature): Pt[][] =>
    f.geom.flatMap((part) => clipLine(part.map(([x, y]) => ({ x, y })), 0, E)).map((piece) => piece.map((p) => P([p.x, p.y])))

  // --- ground areas ------------------------------------------------------------------------
  for (const f of raw.layers.sea ?? []) for (const p of polygons(f)) fill(flats.sea, p.scene, FLAT.sea)
  const water: Polygon[] = []
  const treeAreas: { poly: Polygon; step: number; keep: number; id: number }[] = []
  const areas = (raw.layers.area ?? [])
    .filter((f) => f.type === 3)
    .flatMap((f) => polygons(f).map((p) => ({ f, scene: p.scene, size: Math.abs(signedArea(p.scene.outer)) })))
    .sort((a, b) => b.size - a.size)
  for (const { f, scene } of areas) {
    const kind = String(f.props.kind ?? '')
    const col = AREA_COLOUR[kind]
    if (!col) continue
    fill(flats.area, scene, col)
    if (kind === 'water' || kind === 'swimming_pool') water.push(scene)
    const trees = AREA_TREES[kind]
    if (trees) treeAreas.push({ poly: scene, step: trees[0], keep: trees[1], id: f.id })
  }

  // --- buildings ---------------------------------------------------------------------------
  const wallGrid = new SegGrid(24)
  const footprints: { poly: Polygon; minX: number; maxX: number; minZ: number; maxZ: number }[] = []
  const buildingFeatures = (raw.layers.building ?? []).filter((f) => f.type === 3)
  const parts = buildingFeatures.filter((f) => f.props.part !== undefined)
  const partCentroids = parts.flatMap((f) => classifyRings(f.geom).map((p) => ringCentroid(p.outer)))
  for (const f of buildingFeatures) {
    const isPart = f.props.part !== undefined
    const pieces = polygons(f)
    if (!pieces.length) continue
    // A building mapped in parts is drawn by its parts; its outline would hide them.
    if (!isPart && partCentroids.length) {
      const outlines = classifyRings(f.geom)
      if (partCentroids.some(([px, py]) => outlines.some((o) => pointInPolygon(px, py, o)))) continue
    }
    const seed = hash32(f.id)
    const h = buildingHeight(f.props, seed)
    const style = wallStyle(f.props, h)
    const palette = style === 'glass' ? GLASS : style === 'plain' ? PLAIN : PLASTER
    const tint = tagColour(f.props['building:colour'] === undefined ? undefined : String(f.props['building:colour']))
      ?? scale(palette[seed % palette.length], 0.93 + rand01(seed, 1) * 0.1)
    const src = SOURCE_COLOUR[h.source]
    stats.buildings++
    stats.heights[h.source]++
    const tall = h.top - h.base
    const storeys = Math.max(1, Math.round(tall / STOREY_M))
    const w = walls[style]
    for (const piece of pieces) {
      const rings: { t: Pt[]; s: Pt[]; hole: boolean }[] = [
        { t: piece.tile.outer, s: piece.scene.outer, hole: false },
        ...piece.tile.holes.map((t, i) => ({ t, s: piece.scene.holes[i], hole: true })),
      ]
      for (const ring of rings) {
        // Outward for an exterior ring; into the courtyard for a hole.
        const sign = Math.sign(signedArea(ring.s)) * (ring.hole ? -1 : 1)
        for (let i = 0; i < ring.s.length; i++) {
          const j = (i + 1) % ring.s.length
          if (onBoundary(ring.t[i], ring.t[j], 0, E)) continue
          const [ax, az] = ring.s[i]
          const [bx, bz] = ring.s[j]
          const dx = bx - ax
          const dz = bz - az
          const len = Math.hypot(dx, dz)
          if (len < 0.05) continue
          const ox = (dz / len) * sign
          const oz = (-dx / len) * sign
          const bays = Math.max(1, Math.round(len / BAY_M))
          const v0 = w.count
          // a-bottom, b-bottom, b-top, a-top
          w.pos.push(ax, h.base, az, bx, h.base, bz, bx, h.top, bz, ax, h.top, az)
          w.uv.push(0, 0, bays, 0, bays, storeys, 0, storeys)
          for (let k = 0; k < 4; k++) {
            w.nor.push(ox, 0, oz)
            const shade = k < 2 ? 0.74 : 1
            w.col.push(tint[0] * shade, tint[1] * shade, tint[2] * shade)
            w.col2.push(src[0] * shade, src[1] * shade, src[2] * shade)
          }
          // (b - a) x up = (-dz, 0, dx): that winding faces outward when it agrees with (ox, oz).
          if (-dz * ox + dx * oz > 0) w.idx.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3)
          else w.idx.push(v0, v0 + 2, v0 + 1, v0, v0 + 3, v0 + 2)
          if (h.base < 2.5) {
            wallGrid.add(ax, az, bx, bz)
            colliders.push(ax + cx, az + cz, bx + cx, bz + cz)
          }
        }
      }
      // Roof.
      const flat: number[] = []
      const holes: number[] = []
      for (const p of piece.scene.outer) flat.push(p[0], p[1])
      for (const hole of piece.scene.holes) {
        holes.push(flat.length / 2)
        for (const p of hole) flat.push(p[0], p[1])
      }
      const tris = earcut(flat, holes, 2)
      const roofCol = scale(mix(tint, [0.55, 0.55, 0.53], style === 'glass' ? 0.6 : 0.3), 0.95)
      const v0 = roofs.count
      for (let k = 0; k < flat.length; k += 2) {
        roofs.pos.push(flat[k], h.top, flat[k + 1])
        roofs.nor.push(0, 1, 0)
        roofs.col.push(roofCol[0], roofCol[1], roofCol[2])
        roofs.col2.push(src[0] * 0.85, src[1] * 0.85, src[2] * 0.85)
      }
      for (let t = 0; t < tris.length; t += 3) {
        const a = tris[t], b = tris[t + 1], c = tris[t + 2]
        const up = (flat[b * 2 + 1] - flat[a * 2 + 1]) * (flat[c * 2] - flat[a * 2]) - (flat[b * 2] - flat[a * 2]) * (flat[c * 2 + 1] - flat[a * 2 + 1]) >= 0
        if (up) roofs.idx.push(v0 + a, v0 + b, v0 + c)
        else roofs.idx.push(v0 + a, v0 + c, v0 + b)
      }
      if (h.base < 2.5) {
        const xs = piece.scene.outer.map((p) => p[0])
        const zs = piece.scene.outer.map((p) => p[1])
        footprints.push({ poly: piece.scene, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) })
      }
    }
  }
  const inBuilding = (x: number, z: number): boolean =>
    footprints.some((b) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInPolygon(x, z, b.poly))

  // --- roads -------------------------------------------------------------------------------
  const roads: RoadInfo[] = []
  /** Every drawn way's centreline, tagged with its index in `roadHalf`, for clearance tests. */
  const roadGrid = new SegGrid(24)
  const carGrid = new SegGrid(24)
  const roadHalf: number[] = []
  const streetTreeLines: { pts: Pt[]; half: number; keep: number; id: number; index: number }[] = []
  for (const f of raw.layers.road ?? []) {
    if (f.type !== 2 || isTunnel(f.props)) continue
    const kind = String(f.props.kind ?? 'road')
    const surface = roadSurface(kind)
    const footway = f.props.footway === undefined ? undefined : String(f.props.footway)
    // Sidewalk and crossing centrelines are not drawn: the ground is pavement already, and
    // crossings are painted from the crossing nodes below.
    if (surface === 'foot' && (footway === 'sidewalk' || footway === 'crossing')) continue
    const { width } = roadWidth(f.props)
    const half = width / 2
    const bike = roadBike(f.props)
    const best = [...bike].sort((a, b) => BIKE_RANK[b.class] - BIKE_RANK[a.class])[0] ?? null
    const wayBike = surface !== 'car' ? best : null
    const oneway = isOneway(f.props)
    const lanes = parseCount(f.props.lanes)
    for (const pts of lines(f)) {
      if (pts.length < 2) continue
      const index = roadHalf.length
      roadHalf.push(half)
      for (let i = 0; i + 1 < pts.length; i++) {
        roadGrid.add(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], index)
        if (surface === 'car') carGrid.add(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], index)
      }
      stats.roads++
      stats.roadKm += lineLength(pts) / 1000
      if (surface === 'rail') {
        strip(flats.rail, pts, 1.5, -1.5, FLAT.railBed)
        strip(flats.rail, pts, 0.7175 + 0.05, 0.7175 - 0.05, FLAT.rail)
        strip(flats.rail, pts, -0.7175 + 0.05, -0.7175 - 0.05, FLAT.rail)
      } else if (surface === 'car') {
        const minor = kind === 'service' || kind === 'living_street'
        strip(flats.kerb, pts, half + 0.22, -half - 0.22, FLAT.kerb)
        strip(flats.road, pts, half, -half, minor ? FLAT.asphaltMinor : FLAT.asphalt)
        // Bike infrastructure on the carriageway, from the shared classification table.
        for (const b of bike) {
          const sides = b.side === 'both' ? [1, -1] : b.side === 'left' ? [1] : [-1]
          for (const s of sides) {
            if (b.class === 'lane') strip(flats.bike, pts, s * (half - 0.25), s * (half - 1.65), BIKE.lane)
            else if (b.class === 'dedicated') strip(flats.bike, pts, s * (half + 2.3), s * (half + 0.5), BIKE.dedicated)
          }
        }
        // Markings: a centre line on two-way distributor roads, lane lines when lanes are mapped.
        if (!minor && kind !== 'residential' && kind !== 'unclassified' || (lanes !== null && lanes >= 2)) {
          if (!oneway) dashes(flats.mark, pts, 0, 0.14, 3, 4.5, 7, FLAT.marking)
          else if (lanes !== null && lanes >= 2) {
            for (let l = 1; l < Math.min(lanes, 5); l++) dashes(flats.mark, pts, -half + (l * width) / lanes, 0.12, 3, 6, 7, FLAT.marking)
          }
        }
        const keep = STREET_TREES[kind]
        if (keep && f.props.bridge === undefined) streetTreeLines.push({ pts, half, keep, id: f.id, index })
      } else if (wayBike) {
        const bucket = wayBike.class === 'shared_path' ? flats.foot : flats.cycle
        strip(bucket, pts, half, -half, BIKE[wayBike.class])
        if (wayBike.class === 'dedicated') dashes(flats.mark, pts, 0, 0.08, 1.2, 3.6, 3, FLAT.marking)
      } else {
        const col = surface === 'steps' ? FLAT.steps : surface === 'track' ? FLAT.track : surface === 'cycle' ? FLAT.asphaltMinor : FLAT.foot
        strip(flats.foot, pts, half, -half, col)
      }
      if (surface !== 'rail') {
        const abs = new Float32Array(pts.length * 2)
        pts.forEach((p, i) => { abs[i * 2] = p[0] + cx; abs[i * 2 + 1] = p[1] + cz })
        roads.push({ name: displayName(f.props), kind, surface, bike: best?.class ?? null, bikeSide: best?.side ?? null, halfWidth: half, pts: abs })
      }
    }
  }
  /** True when (x, z) is on or within `margin` of any drawn way other than `skip`. */
  const onRoad = (x: number, z: number, margin: number, skip = -1): boolean =>
    roadGrid.within(x, z, 14).some((h) => h.tag !== skip && h.distance < roadHalf[h.tag] + margin)

  // --- street furniture --------------------------------------------------------------------
  const put = (kind: InstanceKind, x: number, z: number, s: number, rot: number, tint: number) => inst[kind].push(x, z, s, rot, tint)
  /** Move a point mapped on a carriageway to its kerb; returns the position and the road bearing. */
  const toKerb = (x: number, z: number, seed: number, clear: number): { x: number; z: number; rot: number } => {
    const hit = carGrid.nearest(x, z, 14)
    if (!hit) return { x, z, rot: rand01(seed, 2) * Math.PI * 2 }
    const dx = hit.bx - hit.ax
    const dz = hit.by - hit.ay
    const len = Math.hypot(dx, dz) || 1
    const [lx, lz] = leftOf(dx / len, dz / len)
    const rot = Math.atan2(dx, dz)
    const half = roadHalf[hit.tag]
    if (hit.distance >= half + clear) return { x, z, rot }
    const side = hit.distance > 0.3 ? Math.sign((x - hit.x) * lx + (z - hit.y) * lz) || 1 : rand01(seed, 3) < 0.5 ? 1 : -1
    return { x: hit.x + lx * side * (half + clear), z: hit.y + lz * side * (half + clear), rot: side > 0 ? rot : rot + Math.PI }
  }
  const inside = (p: Pt) => p[0] >= 0 && p[0] < E && p[1] >= 0 && p[1] < E
  for (const f of raw.layers.point ?? []) {
    if (f.type !== 1) continue
    const kind = String(f.props.kind ?? '')
    for (const part of f.geom) {
      for (const t of part) {
        if (!inside(t)) continue
        const [x, z] = P(t)
        const seed = hash32(f.id || Math.round(x * 31 + z * 17))
        if (kind === 'crossing') {
          const hit = carGrid.nearest(x, z, 6)
          if (!hit) continue
          const dx = hit.bx - hit.ax
          const dz = hit.by - hit.ay
          const len = Math.hypot(dx, dz) || 1
          const [lx, lz] = leftOf(dx / len, dz / len)
          const half = roadHalf[hit.tag]
          for (let o = -half + 0.5; o <= half - 0.5 + 1e-6; o += 0.95) {
            quad(flats.mark, hit.x + lx * o, hit.y + lz * o, dx / len, dz / len, 1.5, 0.24, FLAT.zebra)
          }
          continue
        }
        const ik = POINT_KIND[kind]
        if (!ik) continue
        if (ik === 'tree') {
          if (inBuilding(x, z)) continue
          put('tree', x, z, 0.8 + rand01(seed, 4) * 0.6, rand01(seed, 5) * 6.283, rand01(seed, 6))
          stats.treesMapped++
        } else {
          const k = toKerb(x, z, seed, ik === 'busStop' ? 1.6 : 0.7)
          if (inBuilding(k.x, k.z)) continue
          put(ik, k.x, k.z, 1, k.rot, rand01(seed, 6))
        }
      }
    }
  }
  for (const f of raw.layers.line ?? []) {
    if (f.type !== 2 || f.props.kind !== 'tree_row') continue
    const seed = hash32(f.id)
    for (const pts of lines(f)) {
      alongLine(pts, 8, 2).forEach((s, i) => {
        if (inBuilding(s.x, s.y)) return
        put('tree', s.x, s.y, 0.85 + rand01(seed, i * 3) * 0.5, rand01(seed, i * 3 + 1) * 6.283, rand01(seed, i * 3 + 2))
        stats.treesMapped++
      })
    }
  }

  // --- rule-placed trees (decoration, never counted as data) ---------------------------------
  if (decor) {
    const clearOfWalls = (x: number, z: number) => !wallGrid.nearest(x, z, 2.2)
    const inWater = (x: number, z: number) => water.some((w) => pointInPolygon(x, z, w))
    for (const line of streetTreeLines) {
      const seed = hash32(line.id)
      const start = 4 + rand01(seed, 11) * 7
      alongLine(line.pts, 11, start).forEach((s, i) => {
        const [lx, lz] = leftOf(s.dx, s.dy)
        for (const side of [1, -1]) {
          if (rand01(seed, 20 + i * 2 + (side > 0 ? 0 : 1)) > line.keep) continue
          const x = s.x + lx * side * (line.half + 1.7)
          const z = s.y + lz * side * (line.half + 1.7)
          if (Math.abs(x) > proj.metresPerUnit * E * 0.5 + 0.5 || Math.abs(z) > proj.metresPerUnit * E * 0.5 + 0.5) continue
          if (onRoad(x, z, 0.9, line.index) || inBuilding(x, z) || !clearOfWalls(x, z) || inWater(x, z)) continue
          put('treeDecor', x, z, 0.7 + rand01(seed, 40 + i) * 0.5, rand01(seed, 60 + i) * 6.283, rand01(seed, 80 + i))
          stats.treesDecor++
        }
      })
    }
    for (const area of treeAreas) {
      const xs = area.poly.outer.map((p) => p[0])
      const zs = area.poly.outer.map((p) => p[1])
      const step = area.step
      // The lattice is anchored to the scene frame, not the tile, so a park split across
      // tiles gets one continuous pattern.
      const i0 = Math.floor((Math.min(...xs) + cx) / step)
      const i1 = Math.ceil((Math.max(...xs) + cx) / step)
      const j0 = Math.floor((Math.min(...zs) + cz) / step)
      const j1 = Math.ceil((Math.max(...zs) + cz) / step)
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const seed = hash32(Math.imul(i, 73856093) ^ Math.imul(j, 19349663))
          if (rand01(seed, 1) > area.keep) continue
          const x = (i + 0.15 + rand01(seed, 2) * 0.7) * step - cx
          const z = (j + 0.15 + rand01(seed, 3) * 0.7) * step - cz
          if (!pointInPolygon(x, z, area.poly) || onRoad(x, z, 1.2) || inBuilding(x, z) || !clearOfWalls(x, z) || inWater(x, z)) continue
          put('treeDecor', x, z, 0.75 + rand01(seed, 4) * 0.7, rand01(seed, 5) * 6.283, rand01(seed, 6))
          stats.treesDecor++
        }
      }
    }
  }

  // --- places ------------------------------------------------------------------------------
  const places: TileScene['places'] = []
  for (const f of raw.layers.place ?? []) {
    const name = displayName(f.props)
    const t = f.geom[0]?.[0]
    if (!name || !t || !inside(t)) continue
    const [x, z] = P(t)
    places.push({ name, x: x + cx, z: z + cz })
  }

  // --- pack --------------------------------------------------------------------------------
  const flat = new Buf()
  for (const l of FLAT_LAYERS) {
    const b = flats[l]
    const base = flat.count
    for (const v of b.pos) flat.pos.push(v)
    for (const v of b.col) flat.col.push(v)
    for (const i of b.idx) flat.idx.push(i + base)
  }
  const wallData = {
    plaster: walls.plaster.data({ normal: true, uv: true, color2: true }),
    glass: walls.glass.data({ normal: true, uv: true, color2: true }),
    plain: walls.plain.data({ normal: true, uv: true, color2: true }),
  }
  const roofData = roofs.data({ normal: true, color2: true })
  const flatData = flat.data()
  stats.triangles = (wallData.plaster.index.length + wallData.glass.index.length + wallData.plain.index.length + roofData.index.length + flatData.index.length) / 3
  stats.roadKm = Math.round(stats.roadKm * 1000) / 1000
  return {
    key: tileKey(tile),
    center: [cx, cz],
    walls: wallData,
    roofs: roofData,
    flat: flatData,
    instances: Object.fromEntries(INSTANCE_KINDS.map((k) => [k, new Float32Array(inst[k])])) as Record<InstanceKind, Float32Array>,
    colliders: new Float32Array(colliders),
    roads,
    places,
    stats,
  }
}
