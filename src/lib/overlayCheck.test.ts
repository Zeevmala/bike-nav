import { describe, expect, it } from 'vitest'
import type { LngLat } from './region.ts'
import {
  buildOverlayTraceRequest,
  featureResult,
  infraRank,
  lineKm,
  lowerEdgeShares,
  mergeScores,
  mismatchBreakdown,
  parseOplWay,
  tagPattern,
  sampleByClass,
  scoreEdges,
  stitch,
  traceDirections,
  verdict,
  wayIdFromTileId,
  type FeatureResult,
} from './overlayCheck.ts'

const f = (over: Partial<FeatureResult> = {}): FeatureResult => ({
  key: 'k',
  wayId: 1,
  class: 'dedicated',
  side: 'both',
  props: {},
  km: 1,
  direction: 'forward',
  lowerShare: 0,
  mismatchKm: 0,
  routerKm: {},
  routerEdges: {},
  sameWay: true,
  ...over,
})

describe('wayIdFromTileId', () => {
  it('decodes Planetiler way ids (×10 + 2) and rejects nodes/relations/missing', () => {
    expect(wayIdFromTileId(1234562)).toBe(123456)
    expect(wayIdFromTileId(1234561)).toBeNull()
    expect(wayIdFromTileId(1234563)).toBeNull()
    expect(wayIdFromTileId(undefined)).toBeNull()
    expect(wayIdFromTileId(0)).toBeNull()
  })
})

describe('infraRank', () => {
  it('orders dedicated > lane > shared_path > everything else', () => {
    expect(infraRank('dedicated')).toBeGreaterThan(infraRank('lane'))
    expect(infraRank('lane')).toBeGreaterThan(infraRank('shared_path'))
    expect(infraRank('shared_path')).toBeGreaterThan(infraRank('quiet'))
    expect(infraRank('quiet')).toBe(infraRank('busy'))
    expect(infraRank('busy')).toBe(infraRank('unknown'))
  })
})

describe('stitch', () => {
  it('joins tile-clipped pieces end to start, in drawn order, whatever the piece order', () => {
    const a: LngLat[] = [[34.77, 32.07], [34.775, 32.07]]
    const b: LngLat[] = [[34.775, 32.07], [34.78, 32.071]]
    const c: LngLat[] = [[34.78, 32.071], [34.785, 32.072]]
    const out = stitch([c, a, b])
    expect(out).toHaveLength(1)
    expect(out[0]).toEqual([a[0], a[1], b[1], c[1]])
    expect(lineKm(out[0])).toBeCloseTo(lineKm(a) + lineKm(b) + lineKm(c), 9)
  })
  it('keeps disjoint parts apart and never reverses a piece', () => {
    const a: LngLat[] = [[34.77, 32.07], [34.775, 32.07]]
    const far: LngLat[] = [[34.8, 32.1], [34.79, 32.1]]
    const rev: LngLat[] = [[34.78, 32.07], [34.775, 32.07]] // ends where a ends
    expect(stitch([a, far, rev])).toHaveLength(3)
  })
})

describe('sampleByClass', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ key: `w${i}`, class: (i % 5 === 0 ? 'lane' : 'dedicated') as 'lane' | 'dedicated' }))
  it('takes up to n per class, all of a smaller class', () => {
    const s = sampleByClass(items, 20, 7)
    expect(s.filter((x) => x.class === 'dedicated')).toHaveLength(20)
    expect(s.filter((x) => x.class === 'lane')).toHaveLength(10)
  })
  it('is deterministic for a seed and independent of input order', () => {
    const a = sampleByClass(items, 20, 7).map((x) => x.key)
    const b = sampleByClass([...items].reverse(), 20, 7).map((x) => x.key)
    expect(a).toEqual(b)
    expect(sampleByClass(items, 20, 8).map((x) => x.key)).not.toEqual(a)
  })
})

describe('traceDirections', () => {
  it('rides a left facility against the way first (right-hand traffic)', () => {
    expect(traceDirections('left')).toEqual(['reverse', 'forward'])
    expect(traceDirections('right')).toEqual(['forward', 'reverse'])
    expect(traceDirections('both')).toEqual(['forward'])
  })
})

describe('scoreEdges', () => {
  const cycleway = { way_id: 10, use: 'cycleway', road_class: 'service_other', length: 0.3 }
  const crossing = { way_id: 99, use: 'road', road_class: 'primary', length: 0.02 }
  it('compares only the feature’s own way when it was matched', () => {
    const s = scoreEdges('dedicated', 10, [crossing, cycleway, crossing])
    expect(s.sameWay).toBe(true)
    expect(s.lowerKm).toBe(0)
    expect(s.comparedKm).toBeCloseTo(0.3)
  })
  it('counts every edge as compared when the way was not matched', () => {
    const s = scoreEdges('dedicated', 10, [crossing, { ...crossing, length: 0.1 }])
    expect(s.sameWay).toBe(false)
    expect(s.lowerKm).toBeCloseTo(0.12)
    expect(s.routerKm.busy).toBeCloseTo(0.12)
  })
  it('a painted lane under a drawn dedicated is lower; a track under a drawn lane is not', () => {
    const lane = { way_id: 5, use: 'road', road_class: 'secondary', cycle_lane: 'dedicated', length: 0.2 }
    const track = { ...lane, cycle_lane: 'separated' }
    expect(scoreEdges('dedicated', 5, [lane]).lowerKm).toBeCloseTo(0.2)
    expect(scoreEdges('lane', 5, [track]).lowerKm).toBe(0)
    expect(scoreEdges('lane', 5, [{ ...lane, cycle_lane: 'shared' }]).lowerKm).toBeCloseTo(0.2)
  })
  it('mergeScores sums per-line scores', () => {
    const a = scoreEdges('dedicated', 10, [cycleway])
    const b = scoreEdges('dedicated', 10, [crossing])
    const m = mergeScores([a, b])
    expect(m.comparedKm).toBeCloseTo(0.32)
    expect(m.lowerKm).toBeCloseTo(0.02)
    expect(m.sameWay).toBe(true)
  })
})

describe('featureResult', () => {
  const feat = { key: 'k', wayId: 7, class: 'lane' as const, side: 'left' as const, props: {}, km: 0.5 }
  const good = { comparedKm: 0.5, lowerKm: 0, routerKm: { lane: 0.5 }, sameWay: true, routerEdges: {} }
  const bad = { comparedKm: 0.5, lowerKm: 0.5, routerKm: { busy: 0.5 }, sameWay: true, routerEdges: {} }
  it('keeps the better direction', () => {
    const r = featureResult(feat, [{ direction: 'reverse', score: bad }, { direction: 'forward', score: good }], new Map())
    expect(r.direction).toBe('forward')
    expect(r.mismatchKm).toBe(0)
  })
  it('an unmatched feature is a full mismatch with the error kept', () => {
    const r = featureResult(feat, [{ direction: 'reverse', score: null, error: 'No suitable edges' }], new Map())
    expect(r.mismatchKm).toBe(0.5)
    expect(r.error).toContain('No suitable edges')
  })
  it('marks a known way as XFAIL only when it mismatches', () => {
    const known = new Map([[7, 'router ignores cycleway:left on oneway']])
    expect(featureResult(feat, [{ direction: 'reverse', score: bad }], known).xfail).toBeDefined()
    expect(featureResult(feat, [{ direction: 'reverse', score: good }], known).xfail).toBeUndefined()
  })
})

describe('verdict', () => {
  it('passes at ≤ 2% mismatched length and fails above', () => {
    const ok = [f({ km: 98 }), f({ wayId: 2, km: 2, mismatchKm: 2, lowerShare: 1 })]
    expect(verdict(ok, []).pass).toBe(true)
    const bad = [f({ km: 97 }), f({ wayId: 2, km: 3, mismatchKm: 3, lowerShare: 1 })]
    const v = verdict(bad, [])
    expect(v.pass).toBe(false)
    expect(v.mismatchShare).toBeCloseTo(0.03)
    expect(v.agreementPct).toBeCloseTo(97)
  })
  it('XFAIL length does not count against the gate but lowers agreement', () => {
    const rs = [f({ km: 90 }), f({ wayId: 2, km: 10, mismatchKm: 10, lowerShare: 1, xfail: 'known' })]
    const v = verdict(rs, [{ wayId: 2, reason: 'known' }])
    expect(v.pass).toBe(true)
    expect(v.xfailKm).toBe(10)
    expect(v.agreementPct).toBeCloseTo(90)
    expect(v.byClass.dedicated.features).toBe(2)
  })
  it('reports sampled XFAIL ways that now agree as stale', () => {
    expect(verdict([f({ wayId: 3 })], [{ wayId: 3, reason: 'x' }, { wayId: 4, reason: 'y' }]).staleXfail).toEqual([3])
  })
  it('an empty sample never passes', () => {
    expect(verdict([], []).pass).toBe(false)
  })
})

describe('buildOverlayTraceRequest', () => {
  it('map-snaps the drawn line under bicycle costing, [lng, lat] → {lon, lat}', () => {
    const r = buildOverlayTraceRequest([[34.77, 32.07], [34.78, 32.08]])
    expect(r.shape[0]).toEqual({ lon: 34.77, lat: 32.07 })
    expect(r.shape_match).toBe('map_snap')
    expect(r.costing).toBe('bicycle')
    expect(r.filters.attributes).toContain('edge.way_id')
  })
})

describe('mismatch diagnosis', () => {
  it('records raw router edge signatures and attributes the lower ones to drawn km', () => {
    const s = scoreEdges('dedicated', 5, [
      { way_id: 5, use: 'footway', cycle_lane: 'shared', road_class: 'service_other', length: 0.3 },
      { way_id: 5, use: 'cycleway', road_class: 'service_other', length: 0.1 },
    ])
    expect(Object.keys(s.routerEdges)).toContain('use=footway cycle_lane=shared road_class=service_other')
    const r = featureResult({ key: 'k', wayId: 5, class: 'dedicated', side: 'both', props: {}, km: 0.4 }, [{ direction: 'forward', score: s }], new Map())
    const shares = lowerEdgeShares(r)
    expect(shares['use=footway cycle_lane=shared road_class=service_other → shared_path']).toBeCloseTo(0.3)
    expect(Object.keys(shares)).toHaveLength(1)
    expect(mismatchBreakdown([r, f()], lowerEdgeShares)[0][1]).toBeCloseTo(0.3)
  })
  it('an unmatched feature is attributed to "unmatched"', () => {
    expect(lowerEdgeShares(f({ km: 0.2, mismatchKm: 0.2, error: 'x' }))).toEqual({ unmatched: 0.2 })
  })
  it('tagPattern keeps the bike-relevant keys in a fixed order', () => {
    expect(tagPattern({ segregated: 'no', highway: 'footway', bicycle: 'designated', name: 'x' })).toBe('highway=footway bicycle=designated segregated=no')
  })
  it('parses osmium OPL way lines, unescaping %xx%', () => {
    const line = 'w123 v4 dV c1 t2020-01-01T00:00:00Z i1 ugeo Thighway=footway,bicycle=designated,name=%5de%%5e1% Nn1,n2'
    expect(parseOplWay(line)).toEqual([123, { highway: 'footway', bicycle: 'designated', name: 'מס' }])
    expect(parseOplWay('n1 v1 Tx=y')).toBeNull()
  })
})
