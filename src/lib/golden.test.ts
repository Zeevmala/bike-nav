import { describe, expect, it } from 'vitest'
import {
  assessBikeRematch,
  bikeDivergenceKm,
  buildRouteRequest,
  buildTraceRequest,
  classifyCase,
  evaluateCase,
  haversineKm,
  negativeControlCaught,
  topStreetNames,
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
  it('attribute trace uses edge_walk', () => {
    expect(buildTraceRequest('abc', 'bicycle')).toMatchObject({ shape_match: 'edge_walk', encoded_polyline: 'abc' })
  })
  it('legality re-match uses map_snap with tight trace options', () => {
    expect(buildTraceRequest('abc', 'bicycle', 'map_snap')).toMatchObject({
      shape_match: 'map_snap',
      costing: 'bicycle',
      trace_options: { search_radius: 25, gps_accuracy: 5 },
    })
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

describe('bicycle re-match (edge_walk does not enforce access)', () => {
  const car = [
    { way_id: 1, road_class: 'secondary', length: 2 },
    { way_id: 2, road_class: 'motorway', length: 22.8 },
    { way_id: 3, road_class: 'tertiary', length: 1 },
  ]
  it('measures length on ways the bicycle match avoids', () => {
    expect(bikeDivergenceKm(car, [{ way_id: 1 }, { way_id: 7 }, { way_id: 3 }])).toBeCloseTo(22.8)
  })
  it('flags a motorway the bicycle match detours around', () => {
    const r = assessBikeRematch(car, { ok: true, edges: [{ way_id: 1 }, { way_id: 7 }, { way_id: 3 }] })
    expect(r.bikeTraversable).toBe(false)
    expect(r.bikeTraversableError).toMatch(/22800 m/)
  })
  it('flags a failed bicycle match', () => {
    expect(assessBikeRematch(car, { ok: false, edges: null, error: 'no path' })).toEqual({
      bikeTraversable: false,
      bikeTraversableError: 'no path',
    })
  })
  it('tolerates tiny divergence at the ends', () => {
    const short = [...car.slice(0, 1), { way_id: 9, length: 0.05 }]
    expect(assessBikeRematch(short, { ok: true, edges: [{ way_id: 1 }] }).bikeTraversable).toBe(true)
  })
})

describe('known failures (XFAIL)', () => {
  const hahagana = golden.cases.find((c) => c.id === 'hahagana-neve-tzedek')!
  const tooLong = { kind: 'too-long' as const, detail: '4.08 km > max 3.6 km' }
  it('a listed quality finding is XFAIL, not a failure', () => {
    expect(classifyCase(hahagana, [tooLong])).toEqual({ outcome: 'xfail', stale: [] })
  })
  it('an unlisted violation alongside it still fails', () => {
    const v = [tooLong, { kind: 'forbidden-road-class' as const, detail: '10 m on motorway' }]
    expect(classifyCase(hahagana, v).outcome).toBe('fail')
  })
  it('reports a known finding that no longer occurs as stale', () => {
    expect(classifyCase(hahagana, [])).toEqual({ outcome: 'pass', stale: ['too-long'] })
  })
  it('refuses P0 kinds as known failures', () => {
    const bad = structuredClone(golden)
    bad.cases[0].knownFailures = [{ kind: 'forbidden-road-class', finding: 'x' }]
    expect(validateGoldenSet(bad).join()).toMatch(/is P0/)
    expect(classifyCase(bad.cases[0], [{ kind: 'forbidden-road-class', detail: '' }]).outcome).toBe('fail')
  })
})

describe('topStreetNames', () => {
  it('ranks names by length and labels unnamed edges', () => {
    expect(
      topStreetNames([{ names: ['Ibn Gabirol'], length: 0.3 }, { length: 0.5 }, { names: ['Ibn Gabirol'], length: 0.4 }], 2),
    ).toEqual(['Ibn Gabirol 700 m', '(unnamed) 500 m'])
  })
})

describe('haversineKm', () => {
  it('Habima → TAU is ~5 km', () => {
    expect(haversineKm([34.7799, 32.0727], [34.8044, 32.1133])).toBeCloseTo(5.11, 1)
  })
})
