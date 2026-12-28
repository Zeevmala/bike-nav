/**
 * What the rider can ask about the loaded part of the city: walls to stay out of, the street
 * under the wheels, the nearest road to start on, the neighbourhood. Built from the tiles'
 * scenes as they load and dropped as they unload. No renderer, no DOM.
 */
import type { OverlayClass, Side } from '../bikeTags.ts'
import { bearingOf } from './bike.ts'
import { SegGrid } from './geom.ts'
import type { RoadInfo, TileScene } from './tileScene.ts'

export interface StreetFix {
  /** Name of the way under the rider, or null when it has none. */
  name: string | null
  /** A differently named street close by: the corner. */
  cross: string | null
  kind: string
  /** Bike infrastructure on that way by the shared table. */
  bike: OverlayClass | null
  bikeSide: Side | null
  /** Metres from the rider to the way's centreline. */
  distance: number
}

interface TileEntry {
  walls: SegGrid
  roadGrid: SegGrid
  roads: RoadInfo[]
  bounds: Float32Array // per road: minX, minZ, maxX, maxZ
  places: TileScene['places']
}

export type WorldTile = Pick<TileScene, 'key' | 'colliders' | 'roads' | 'places'>

export class RideWorld {
  private readonly tiles = new Map<string, TileEntry>()

  addTile(scene: WorldTile): void {
    const walls = new SegGrid(24)
    const c = scene.colliders
    for (let i = 0; i + 3 < c.length; i += 4) walls.add(c[i], c[i + 1], c[i + 2], c[i + 3])
    const roadGrid = new SegGrid(32)
    const bounds = new Float32Array(scene.roads.length * 4)
    scene.roads.forEach((r, index) => {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
      for (let i = 0; i + 1 < r.pts.length; i += 2) {
        minX = Math.min(minX, r.pts[i]); maxX = Math.max(maxX, r.pts[i])
        minZ = Math.min(minZ, r.pts[i + 1]); maxZ = Math.max(maxZ, r.pts[i + 1])
        if (i + 3 < r.pts.length) roadGrid.add(r.pts[i], r.pts[i + 1], r.pts[i + 2], r.pts[i + 3], index)
      }
      bounds.set([minX, minZ, maxX, maxZ], index * 4)
    })
    this.tiles.set(scene.key, { walls, roadGrid, roads: scene.roads, bounds, places: scene.places })
  }

  removeTile(key: string): void {
    this.tiles.delete(key)
  }

  get tileCount(): number {
    return this.tiles.size
  }

  /** Keep a rider of radius `r` out of every wall. */
  collide(x: number, z: number, r: number): { x: number; z: number; hit: boolean } {
    let hit = false
    for (const t of this.tiles.values()) {
      const res = t.walls.resolveCircle(x, z, r)
      if (res.hit) {
        hit = true
        x = res.x
        z = res.y
      }
    }
    return { x, z, hit }
  }

  private nearRoads(x: number, z: number, radius: number) {
    const hits: { road: RoadInfo; distance: number; x: number; z: number; ax: number; az: number; bx: number; bz: number }[] = []
    for (const t of this.tiles.values()) {
      for (const h of t.roadGrid.within(x, z, radius)) {
        hits.push({ road: t.roads[h.tag], distance: h.distance, x: h.x, z: h.y, ax: h.ax, az: h.ay, bx: h.bx, bz: h.by })
      }
    }
    return hits.sort((a, b) => a.distance - b.distance)
  }

  /** The street under the rider and the nearest corner. */
  locate(x: number, z: number): StreetFix | null {
    const hits = this.nearRoads(x, z, 60)
    // Prefer the way the rider is actually on (inside its width), else the nearest named one.
    const here = hits.find((h) => h.distance <= h.road.halfWidth + 1.5) ?? hits.find((h) => h.road.name !== null && h.distance <= 25) ?? null
    if (!here) return null
    const cross = hits.find((h) => h.road.name !== null && h.road.name !== here.road.name && h.road.surface === 'car') ?? null
    return {
      name: here.road.name,
      cross: cross?.road.name ?? null,
      kind: here.road.kind,
      bike: here.road.bike,
      bikeSide: here.road.bikeSide,
      distance: here.distance,
    }
  }

  /** Nearest rideable way to start on, with the bearing along it. */
  snapToRoad(x: number, z: number, radius = 250): { x: number; z: number; heading: number; name: string | null } | null {
    const hit = this.nearRoads(x, z, radius).find((h) => (h.road.surface === 'car' || h.road.surface === 'cycle') && !/^(motorway|trunk)/.test(h.road.kind))
    if (!hit) return null
    return { x: hit.x, z: hit.z, heading: bearingOf(hit.bx - hit.ax, hit.bz - hit.az), name: hit.road.name }
  }

  nearestPlace(x: number, z: number, radius = 1500): string | null {
    let best: string | null = null
    let bestD = radius
    for (const t of this.tiles.values()) {
      for (const p of t.places) {
        const d = Math.hypot(p.x - x, p.z - z)
        if (d < bestD) {
          bestD = d
          best = p.name
        }
      }
    }
    return best
  }

  /** Ways whose bounding box touches the square of half-size `radius` around (x, z): the mini-map's input. */
  roadsNear(x: number, z: number, radius: number): RoadInfo[] {
    const out: RoadInfo[] = []
    for (const t of this.tiles.values()) {
      for (let i = 0; i < t.roads.length; i++) {
        const o = i * 4
        if (t.bounds[o] <= x + radius && t.bounds[o + 2] >= x - radius && t.bounds[o + 1] <= z + radius && t.bounds[o + 3] >= z - radius) out.push(t.roads[i])
      }
    }
    return out
  }
}
