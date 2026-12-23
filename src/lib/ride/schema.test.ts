import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assumedLevels, buildingHeight, CANOPY_M, displayName, hash32, isOneway, isTunnel, LEVELS_EXTRA_M, parseCount, parseMetres, rand01,
  RIDE_BIKE_KEYS, RIDE_LAYERS, RIDE_SCHEMA, roadBike, roadSurface, roadWidth, STOREY_M, wallStyle,
} from './schema.ts'

const yml = readFileSync(new URL('../../../pipeline/ride-scene.yml', import.meta.url), 'utf8')

describe('length and count tags', () => {
  it('reads metres, with or without a unit, and feet', () => {
    expect(parseMetres('12')).toBe(12)
    expect(parseMetres('12.5 m')).toBe(12.5)
    expect(parseMetres('12,5m')).toBe(12.5)
    expect(parseMetres("40'")).toBeCloseTo(12.192, 3)
    expect(parseMetres('40 ft')).toBeCloseTo(12.192, 3)
  })
  it('treats an unreadable, zero or negative tag as no tag', () => {
    for (const v of ['', 'tall', '-3', '0', '3 storeys', undefined]) expect(parseMetres(v)).toBeNull()
  })
  it('reads counts and takes the first of a list', () => {
    expect(parseCount('4')).toBe(4)
    expect(parseCount('2;3')).toBe(2)
    expect(parseCount('4.5')).toBe(4.5)
    expect(parseCount('0')).toBeNull()
    expect(parseCount('many')).toBeNull()
  })
})

describe('building height keeps its provenance', () => {
  it('uses a mapped height first', () => {
    expect(buildingHeight({ height: '14.5', 'building:levels': '9' }, 1)).toEqual({ top: 14.5, base: 0, source: 'height' })
  })
  it('falls back to levels with the stated storey assumption', () => {
    expect(buildingHeight({ 'building:levels': '4' }, 1)).toEqual({ top: 4 * STOREY_M + LEVELS_EXTRA_M, base: 0, source: 'levels' })
  })
  it('flags a building with no height and no levels as assumed', () => {
    const h = buildingHeight({ kind: 'yes' }, 42)
    expect(h.source).toBe('assumed')
    expect(h.top).toBeGreaterThanOrEqual(3 * STOREY_M)
    expect(h.top).toBeLessThanOrEqual(5 * STOREY_M + LEVELS_EXTRA_M)
  })
  it('gives the same assumed height to the same id (a building split across tiles must match)', () => {
    expect(buildingHeight({ kind: 'yes' }, 123456)).toEqual(buildingHeight({ kind: 'yes' }, 123456))
    expect(assumedLevels('garage', 9)).toBe(1)
    expect(assumedLevels('house', 9)).toBe(2)
  })
  it('starts a part at its min_height and never returns a roof below the base', () => {
    expect(buildingHeight({ height: '120', min_height: '40' }, 1)).toEqual({ top: 120, base: 40, source: 'height' })
    const odd = buildingHeight({ height: '10', min_height: '30' }, 1)
    expect(odd.top).toBeGreaterThan(odd.base)
  })
  it('clamps an absurd height', () => {
    expect(buildingHeight({ height: '9000' }, 1).top).toBeLessThanOrEqual(450)
  })
  it('picks a facade family', () => {
    expect(wallStyle({ kind: 'yes' }, { top: 160, base: 0, source: 'height' })).toBe('glass')
    expect(wallStyle({ kind: 'garage' }, { top: 3, base: 0, source: 'assumed' })).toBe('plain')
    expect(wallStyle({ kind: 'apartments' }, { top: 14, base: 0, source: 'levels' })).toBe('plaster')
  })
})

describe('open structures and passages', () => {
  it('draws a canopy with no mapped base as a slab at roof height, not a block from the ground', () => {
    const roof = buildingHeight({ kind: 'roof' }, 7)
    expect(roof.source).toBe('assumed')
    expect(roof.top - roof.base).toBeCloseTo(CANOPY_M)
    expect(roof.base).toBeGreaterThan(2.5)
    const tall = buildingHeight({ kind: 'roof', height: '6' }, 7)
    expect(tall).toEqual({ top: 6, base: 6 - CANOPY_M, source: 'height' })
    expect(buildingHeight({ kind: 'carport', 'building:levels': '1' }, 7).base).toBeGreaterThan(2.5)
  })
  it('keeps a mapped base on a canopy and leaves ordinary buildings on the ground', () => {
    expect(buildingHeight({ kind: 'roof', height: '6', min_height: '4' }, 7)).toEqual({ top: 6, base: 4, source: 'height' })
    expect(buildingHeight({ kind: 'apartments', height: '6' }, 7).base).toBe(0)
  })
  it('skips ways below ground but draws a building passage, which is at street level', () => {
    expect(isTunnel({ tunnel: 'yes' })).toBe(true)
    expect(isTunnel({ tunnel: 'culvert' })).toBe(true)
    expect(isTunnel({ tunnel: 'building_passage' })).toBe(false)
    expect(isTunnel({ tunnel: 'no' })).toBe(false)
    expect(isTunnel({})).toBe(false)
  })
})

describe('roads', () => {
  it('takes a mapped width, then lanes, then the assumed table, and says which', () => {
    expect(roadWidth({ kind: 'tertiary', width: '9' })).toEqual({ width: 9, source: 'width' })
    expect(roadWidth({ kind: 'tertiary', lanes: '2' }).source).toBe('lanes')
    expect(roadWidth({ kind: 'residential' })).toEqual({ width: 6, source: 'assumed' })
    expect(roadWidth({ kind: 'footway', lanes: '2' }).source).toBe('assumed')
  })
  it('sorts highway types into drawing surfaces', () => {
    expect(roadSurface('primary')).toBe('car')
    expect(roadSurface('cycleway')).toBe('cycle')
    expect(roadSurface('path')).toBe('foot')
    expect(roadSurface('rail')).toBe('rail')
  })
  it('reads oneway', () => {
    expect(isOneway({ kind: 'residential', oneway: 'yes' })).toBe(true)
    expect(isOneway({ kind: 'residential' })).toBe(false)
    expect(isOneway({ kind: 'motorway' })).toBe(true)
  })
  it('classifies bike infrastructure with the shared table', () => {
    expect(roadBike({ kind: 'tertiary', 'cycleway:right': 'lane' })).toEqual([{ class: 'lane', side: 'right', surface: 'unknown' }])
    expect(roadBike({ kind: 'cycleway', surface: 'asphalt' })).toEqual([{ class: 'dedicated', side: 'both', surface: 'smooth' }])
    expect(roadBike({ kind: 'path', bicycle: 'designated', foot: 'designated', segregated: 'no' })[0].class).toBe('shared_path')
    expect(roadBike({ kind: 'residential' })).toEqual([])
    expect(roadBike({ kind: 'rail' })).toEqual([])
  })
  it('prefers the Hebrew name', () => {
    expect(displayName({ name: 'Rothschild', 'name:he': 'שדרות רוטשילד' })).toBe('שדרות רוטשילד')
    expect(displayName({ name: 'Rothschild' })).toBe('Rothschild')
    expect(displayName({})).toBeNull()
  })
})

describe('the tile schema carries what the client reads', () => {
  it('names the schema version the client expects', () => {
    expect(yml).toContain(`schema_name: "${RIDE_SCHEMA}"`)
  })
  it('exports every tag key the shared bike table reads on the road layer', () => {
    expect(RIDE_BIKE_KEYS.length).toBeGreaterThan(8)
    for (const k of RIDE_BIKE_KEYS) expect(yml, `pipeline/ride-scene.yml lacks key "${k}"`).toContain(`- key: "${k}"`)
  })
  it('declares every layer the client reads, at one zoom', () => {
    for (const id of RIDE_LAYERS) expect(yml).toContain(`- id: "${id}"`)
    expect(yml.match(/min_zoom: (\d+)/g)?.every((m) => m === 'min_zoom: 15')).toBe(true)
  })
  it('keeps the OpenStreetMap attribution', () => {
    expect(yml).toContain('openstreetmap.org/copyright')
  })
})

describe('seeded randomness', () => {
  it('is deterministic and spread over [0, 1)', () => {
    expect(hash32(5)).toBe(hash32(5))
    const xs = Array.from({ length: 2000 }, (_, i) => rand01(i, 3))
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...xs)).toBeLessThan(1)
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length
    expect(mean).toBeGreaterThan(0.45)
    expect(mean).toBeLessThan(0.55)
  })
})
