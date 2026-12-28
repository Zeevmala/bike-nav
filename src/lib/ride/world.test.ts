import { describe, expect, it } from 'vitest'
import type { RoadInfo } from './tileScene.ts'
import { RideWorld, type WorldTile } from './world.ts'

const road = (name: string | null, pts: number[], over: Partial<RoadInfo> = {}): RoadInfo => ({
  name, kind: 'residential', surface: 'car', bike: null, bikeSide: null, halfWidth: 3, pts: new Float32Array(pts), ...over,
})
const tile = (key: string, over: Partial<WorldTile> = {}): WorldTile => ({ key, colliders: new Float32Array(), roads: [], places: [], ...over })

describe('ride world', () => {
  it('names the street under the rider and the corner ahead', () => {
    const w = new RideWorld()
    w.addTile(tile('a', { roads: [road('שדרות רוטשילד', [0, 0, 200, 0], { bike: 'dedicated', bikeSide: 'both' }), road('אלנבי', [150, -100, 150, 100])] }))
    const fix = w.locate(120, 1)
    expect(fix?.name).toBe('שדרות רוטשילד')
    expect(fix?.cross).toBe('אלנבי')
    expect(fix?.bike).toBe('dedicated')
    expect(w.locate(5000, 5000)).toBeNull()
  })

  it('reports an unnamed path as unnamed while the rider is on it', () => {
    const w = new RideWorld()
    w.addTile(tile('a', { roads: [road(null, [0, 0, 100, 0], { kind: 'path', surface: 'foot', halfWidth: 1 }), road('דיזנגוף', [0, 40, 100, 40])] }))
    expect(w.locate(50, 0.5)?.name).toBeNull()
    expect(w.locate(50, 0.5)?.cross).toBe('דיזנגוף')
    // Off every way: falls back to the nearest named street.
    expect(w.locate(50, 20)?.name).toBe('דיזנגוף')
  })

  it('keeps the rider out of walls across tiles and forgets a removed tile', () => {
    const w = new RideWorld()
    w.addTile(tile('a', { colliders: new Float32Array([0, 0, 100, 0]) }))
    expect(w.collide(50, 0.1, 0.45).hit).toBe(true)
    expect(w.collide(50, 0.1, 0.45).z).toBeCloseTo(0.45)
    w.removeTile('a')
    expect(w.collide(50, 0.1, 0.45).hit).toBe(false)
    expect(w.tileCount).toBe(0)
  })

  it('snaps a start point to a rideable street, not a footpath or a motorway', () => {
    const w = new RideWorld()
    w.addTile(tile('a', {
      roads: [
        road(null, [0, 1, 100, 1], { surface: 'foot', kind: 'footway' }),
        road('איילון', [0, 5, 100, 5], { kind: 'motorway' }),
        road('אבן גבירול', [0, 30, 100, 30]),
      ],
    }))
    const s = w.snapToRoad(50, 0)
    expect(s?.name).toBe('אבן גבירול')
    expect(s?.z).toBeCloseTo(30)
    expect(s?.heading).toBeCloseTo(Math.PI / 2) // the way runs east
    expect(w.snapToRoad(50, 0, 10)).toBeNull()
  })

  it('finds the neighbourhood and the roads near the rider', () => {
    const w = new RideWorld()
    w.addTile(tile('a', { places: [{ name: 'לב העיר', x: 100, z: 100 }, { name: 'נווה צדק', x: 900, z: 900 }], roads: [road('a', [0, 0, 10, 0]), road('b', [500, 500, 510, 500])] }))
    expect(w.nearestPlace(120, 80)).toBe('לב העיר')
    expect(w.nearestPlace(5000, 5000)).toBeNull()
    expect(w.roadsNear(0, 0, 50).map((r) => r.name)).toEqual(['a'])
  })
})
