import { describe, expect, it } from 'vitest'
import {
  buildRouteRequest,
  buildTraceRequest,
  evaluateCase,
  haversineKm,
  negativeControlCaught,
  validateGoldenSet,
  type CaseObservation,
  type GoldenCase,
  type GoldenSet,
} from './golden.ts'
import goldenJson from '../../specs/golden-routes.json'

const golden = goldenJson as unknown as GoldenSet

const rothschild: GoldenCase = golden.cases.find((c) => c.id === 'habima-rothschild-herzl')!
const ok = (edges: CaseObservation['edges'], km = 1.5): CaseObservation => ({ routeKm: km, edges, bikeTraversable: true })

describe('golden-routes.json', () => {
  it('is structurally valid with ≥ 10 cases and a negative control', () => {
    expect(validateGoldenSet(golden)).toEqual([])
    expect(golden.cases.length).toBeGreaterThanOrEqual(10)
  })
  it('pins the Rothschild Blvd bike path as a required street', () => {
    expect(rothschild.mustUseNames?.[0]).toContain('רוטשילד')
  })
  it('rejects swapped [lat, lng] coordinates', () => {
    const bad = structuredClone(golden)
    const [lng, lat] = bad.cases[0].from.lngLat
    bad.cases[0].from.lngLat = [lat, lng]
    expect(validateGoldenSet(bad).join()).toMatch(/not \[lng, lat\]/)
  })
})

describe('request builders', () => {
  it('converts [lng, lat] to Valhalla {lat, lon}', () => {
    const req = buildRouteRequest(rothschild)
    expect(req.costing).toBe('bicycle')
    expect(req.locations[0]).toEqual({ lat: rothschild.from.lngLat[1], lon: rothschild.from.lngLat[0] })
  })
  it('nests costing options under the costing name', () => {
    const neg = golden.negativeControls[0]
    expect(buildRouteRequest(neg).costing_options).toEqual({ auto: { use_highways: 1 } })
  })
  it('trace request uses edge_walk', () => {
    expect(buildTraceRequest('abc', 'bicycle')).toMatchObject({ shape_match: 'edge_walk', encoded_polyline: 'abc' })
  })
})

describe('evaluateCase', () => {
  const rothEdge = { names: ['שדרות רוטשילד'], road_class: 'residential', use: 'cycleway', length: 1.2 }

  it('passes a clean route on Rothschild', () => {
    expect(evaluateCase(golden, rothschild, ok([rothEdge]))).toEqual([])
  })
  it('matches the English name variant case-insensitively', () => {
    expect(evaluateCase(golden, rothschild, ok([{ ...rothEdge, names: ['ROTHSCHILD Boulevard'] }]))).toEqual([])
  })
  it('flags a motorway edge (P0)', () => {
    const v = evaluateCase(golden, rothschild, ok([rothEdge, { road_class: 'motorway', length: 0.3 }]))
    expect(v).toEqual([{ kind: 'forbidden-road-class', detail: '300 m on motorway' }])
  })
  it('allows trunk only on a separated cycle track', () => {
    expect(evaluateCase(golden, rothschild, ok([rothEdge, { road_class: 'trunk', cycle_lane: 'separated', length: 0.2 }]))).toEqual([])
    const v = evaluateCase(golden, rothschild, ok([rothEdge, { road_class: 'trunk', cycle_lane: 'dedicated', length: 0.2 }]))
    expect(v.map((x) => x.kind)).toEqual(['forbidden-road-class'])
  })
  it('flags a missing required street, an over-long route and a non-bike-traversable shape', () => {
    const v = evaluateCase(golden, rothschild, {
      routeKm: 9,
      edges: [{ names: ['דיזנגוף'], road_class: 'secondary', length: 9 }],
      bikeTraversable: false,
    })
    expect(v.map((x) => x.kind).sort()).toEqual(['missing-required-street', 'not-bike-traversable', 'too-long'])
  })
  it('reports no-route when Valhalla returns no trip', () => {
    expect(evaluateCase(golden, rothschild, { routeKm: null, edges: null, bikeTraversable: null })[0].kind).toBe('no-route')
  })
})

describe('negative control', () => {
  const neg = golden.negativeControls[0]
  it('is caught when a car route uses a motorway and fails the bike re-match', () => {
    const v = evaluateCase(golden, neg, { routeKm: 18, edges: [{ road_class: 'motorway', length: 9 }], bikeTraversable: false })
    expect(negativeControlCaught(neg, v)).toBe(true)
  })
  it('is NOT caught when the bad request produces a clean route', () => {
    const v = evaluateCase(golden, neg, ok([{ road_class: 'residential', length: 18 }], 18))
    expect(negativeControlCaught(neg, v)).toBe(false)
  })
})

describe('haversineKm', () => {
  it('Habima → TAU is ~5 km', () => {
    expect(haversineKm([34.7799, 32.0727], [34.8044, 32.1133])).toBeCloseTo(5.11, 1)
  })
})
