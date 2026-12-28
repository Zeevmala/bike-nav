/**
 * Plane geometry for the ride scene: ring clipping and classification in tile units, and a
 * segment grid in scene metres used for collisions, street lookups and placing decoration.
 * Everything here is 2D; `Pt` is `[x, y]` in whatever plane the caller works in.
 */
export type Pt = readonly [number, number]
export type Ring = readonly Pt[]

/** Shoelace area (positive when the ring runs counter-clockwise in a y-up plane). */
export function signedArea(ring: Ring): number {
  let a = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  return a / 2
}

/** Drop a closing duplicate and consecutive repeats. */
export function cleanRing(ring: Ring): Pt[] {
  const out: Pt[] = []
  for (const p of ring) {
    const last = out[out.length - 1]
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p)
  }
  if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop()
  return out
}

/**
 * Clip a ring to the square [lo, hi]² (Sutherland–Hodgman). Tiles carry a buffer beyond their
 * edge, so every polygon is clipped back to the tile square before it is meshed; otherwise
 * neighbouring tiles would draw the overlap twice. Returns an open ring, or [] when nothing
 * is left. A concave ring can come back with zero-width bridges along the boundary; they have
 * no area and their edges lie on the boundary, where no wall is built.
 */
export function clipRing(ring: Ring, lo: number, hi: number): Pt[] {
  let pts = cleanRing(ring)
  const edges: readonly [axis: 0 | 1, bound: number, keepBelow: boolean][] = [
    [0, lo, false], [0, hi, true], [1, lo, false], [1, hi, true],
  ]
  for (const [axis, bound, keepBelow] of edges) {
    if (pts.length < 3) return []
    const inside = (p: Pt) => (keepBelow ? p[axis] <= bound : p[axis] >= bound)
    const cut = (a: Pt, b: Pt): Pt => {
      const t = (bound - a[axis]) / (b[axis] - a[axis])
      return axis === 0 ? [bound, a[1] + t * (b[1] - a[1])] : [a[0] + t * (b[0] - a[0]), bound]
    }
    const next: Pt[] = []
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]
      const b = pts[(i + 1) % pts.length]
      const ia = inside(a)
      const ib = inside(b)
      if (ia) next.push(a)
      if (ia !== ib) next.push(cut(a, b))
    }
    pts = cleanRing(next)
  }
  return pts.length >= 3 ? pts : []
}

/** True when both ends of an edge sit on the same side of the square [lo, hi]²: a clip seam. */
export function onBoundary(a: Pt, b: Pt, lo: number, hi: number): boolean {
  return (
    (a[0] === lo && b[0] === lo) || (a[0] === hi && b[0] === hi) || (a[1] === lo && b[1] === lo) || (a[1] === hi && b[1] === hi)
  )
}

export interface Polygon {
  outer: Pt[]
  holes: Pt[][]
}

/**
 * Group a vector-tile polygon's rings into polygons. Per the MVT spec the first ring is an
 * exterior, and a ring winding the same way as it starts a new polygon; the others are holes
 * of the polygon before them. Rings with no area are dropped.
 */
export function classifyRings(rings: readonly Ring[]): Polygon[] {
  const out: Polygon[] = []
  let sign = 0
  for (const r of rings) {
    const ring = cleanRing(r)
    if (ring.length < 3) continue
    const a = signedArea(ring)
    if (a === 0) continue
    if (sign === 0) sign = Math.sign(a)
    if (Math.sign(a) === sign) out.push({ outer: ring, holes: [] })
    else if (out.length) out[out.length - 1].holes.push(ring)
  }
  return out
}

/** Even-odd point-in-ring test. */
export function pointInRing(x: number, y: number, ring: Ring): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

export const pointInPolygon = (x: number, y: number, p: Polygon): boolean =>
  pointInRing(x, y, p.outer) && !p.holes.some((h) => pointInRing(x, y, h))

/** Area-weighted centroid of a ring (falls back to the vertex mean for a zero-area ring). */
export function ringCentroid(ring: Ring): [number, number] {
  let a = 0
  let cx = 0
  let cy = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
    a += f
    cx += (ring[j][0] + ring[i][0]) * f
    cy += (ring[j][1] + ring[i][1]) * f
  }
  if (a === 0) {
    const n = ring.length || 1
    return [ring.reduce((s, p) => s + p[0], 0) / n, ring.reduce((s, p) => s + p[1], 0) / n]
  }
  return [cx / (3 * a), cy / (3 * a)]
}

/** Closest point on segment a→b to p, with its parameter and squared distance. */
export function closestOnSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
  const x = ax + t * dx
  const y = ay + t * dy
  return { x, y, t, d2: (px - x) ** 2 + (py - y) ** 2 }
}

export interface SegHit {
  /** Index of the segment, as returned by `add`. */
  index: number
  /** Closest point on it. */
  x: number
  y: number
  distance: number
  /** Segment ends. */
  ax: number
  ay: number
  bx: number
  by: number
  /** The caller's tag for the segment (a wall owner, a road index). */
  tag: number
}

/**
 * Uniform grid of line segments for nearest-segment and circle-overlap queries. Segments are
 * stored once and referenced from every cell their bounding box touches.
 */
export class SegGrid {
  private readonly cells = new Map<number, number[]>()
  private readonly seg: number[] = []
  private readonly tags: number[] = []
  private readonly cell: number

  constructor(cell = 24) {
    this.cell = cell
  }

  get size(): number {
    return this.tags.length
  }

  private key(cx: number, cy: number): number {
    // Cell indices fit comfortably in 16 bits each for a scene tens of km across.
    return ((cx + 32768) << 16) | ((cy + 32768) & 0xffff)
  }

  add(ax: number, ay: number, bx: number, by: number, tag = 0): number {
    const index = this.tags.length
    this.seg.push(ax, ay, bx, by)
    this.tags.push(tag)
    const c = this.cell
    const x0 = Math.floor(Math.min(ax, bx) / c)
    const x1 = Math.floor(Math.max(ax, bx) / c)
    const y0 = Math.floor(Math.min(ay, by) / c)
    const y1 = Math.floor(Math.max(ay, by) / c)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = this.key(cx, cy)
        const list = this.cells.get(k)
        if (list) list.push(index)
        else this.cells.set(k, [index])
      }
    }
    return index
  }

  /** Every segment within `radius` of (x, y), nearest first. */
  within(x: number, y: number, radius: number): SegHit[] {
    const c = this.cell
    const hits: SegHit[] = []
    const seen = new Set<number>()
    for (let cx = Math.floor((x - radius) / c); cx <= Math.floor((x + radius) / c); cx++) {
      for (let cy = Math.floor((y - radius) / c); cy <= Math.floor((y + radius) / c); cy++) {
        const list = this.cells.get(this.key(cx, cy))
        if (!list) continue
        for (const index of list) {
          if (seen.has(index)) continue
          seen.add(index)
          const o = index * 4
          const ax = this.seg[o]
          const ay = this.seg[o + 1]
          const bx = this.seg[o + 2]
          const by = this.seg[o + 3]
          const q = closestOnSegment(x, y, ax, ay, bx, by)
          if (q.d2 <= radius * radius) {
            hits.push({ index, x: q.x, y: q.y, distance: Math.sqrt(q.d2), ax, ay, bx, by, tag: this.tags[index] })
          }
        }
      }
    }
    return hits.sort((a, b) => a.distance - b.distance)
  }

  nearest(x: number, y: number, radius: number): SegHit | null {
    return this.within(x, y, radius)[0] ?? null
  }

  /**
   * Push a circle out of every segment it overlaps (a rider against walls). Returns the
   * corrected centre and whether anything was hit. Two passes settle a corner.
   */
  resolveCircle(x: number, y: number, radius: number): { x: number; y: number; hit: boolean } {
    let hit = false
    for (let pass = 0; pass < 2; pass++) {
      for (const h of this.within(x, y, radius)) {
        const q = closestOnSegment(x, y, h.ax, h.ay, h.bx, h.by)
        const d = Math.sqrt(q.d2)
        if (d >= radius) continue
        hit = true
        if (d > 1e-6) {
          x = q.x + ((x - q.x) / d) * radius
          y = q.y + ((y - q.y) / d) * radius
        } else {
          // Dead centre on the wall: step off along its normal.
          const len = Math.hypot(h.bx - h.ax, h.by - h.ay) || 1
          x += (-(h.by - h.ay) / len) * radius
          y += ((h.bx - h.ax) / len) * radius
        }
      }
    }
    return { x, y, hit }
  }
}

/** Points every `step` metres along a polyline, starting `start` metres in. */
export function alongLine(line: Ring, step: number, start = 0): { x: number; y: number; dx: number; dy: number }[] {
  const out: { x: number; y: number; dx: number; dy: number }[] = []
  let next = start
  let walked = 0
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i]
    const [bx, by] = line[i + 1]
    const len = Math.hypot(bx - ax, by - ay)
    if (len === 0) continue
    const dx = (bx - ax) / len
    const dy = (by - ay) / len
    while (next <= walked + len) {
      const t = next - walked
      out.push({ x: ax + dx * t, y: ay + dy * t, dx, dy })
      next += step
    }
    walked += len
  }
  return out
}

export function lineLength(line: Ring): number {
  let d = 0
  for (let i = 0; i + 1 < line.length; i++) d += Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1])
  return d
}
