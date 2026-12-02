import { describe, expect, it, vi } from 'vitest'
import {
  buildExplainTraceRequest,
  buildSegments,
  classifyEdge,
  classifySurface,
  explain,
  fetchExplanation,
  formatSurfaceClimb,
  INFRA_CLASSES,
  shareBy,
  summarizeClimb,
  type ExplainEdge,
  type InfraClass,
} from './explain.ts'
import { decodePolyline, encodePolyline } from './routing.ts'

// Habima → Rothschild/Herzl, shaped like the 2026-11-19 live golden run (PROJECT_STATE.md F1):
// a short street out of Habima, 1.69 km on the unnamed Rothschild centre-median cycleway,
// then 151 m on Yavne. Shape points are [lng, lat].
const SHAPE: [number, number][] = [
  [34.7799, 32.0727],
  [34.7793, 32.0722], // edge 0 end: Habima → Rothschild head
  [34.7768, 32.0693],
  [34.7741, 32.0662],
  [34.7718, 32.0636], // edge 1 end: Rothschild median cycleway
  [34.7712, 32.0631], // edge 2 end: Yavne
]
const EDGES: ExplainEdge[] = [
  { names: ['תרס"ט'], use: 'road', road_class: 'residential', cycle_lane: 'none', surface: 'paved_smooth', length: 0.08, begin_shape_index: 0, end_shape_index: 1 },
  // The Rothschild segment: highway=cycleway with no name tag.
  { names: [], use: 'cycleway', road_class: 'service_other', cycle_lane: 'none', surface: 'paved_smooth', length: 1.692, begin_shape_index: 1, end_shape_index: 4 },
  { names: ['יבנה'], use: 'road', road_class: 'tertiary', cycle_lane: 'none', surface: 'paved', length: 0.151, begin_shape_index: 4, end_shape_index: 5 },
]
const TRACE = { edges: EDGES, shape: encodePolyline(SHAPE) }

describe('encodePolyline', () => {
  it('round-trips through decodePolyline at precision 6', () => {
    expect(decodePolyline(encodePolyline(SHAPE))).toEqual(SHAPE)
  })
  it("matches Google's reference encoding at precision 5", () => {
    const pts: [number, number][] = [
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ]
    expect(encodePolyline(pts, 5)).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@')
  })
})

describe('classifyEdge', () => {
  const cases: [string, ExplainEdge, InfraClass][] = [
    ['Rothschild median (unnamed cycleway)', EDGES[1], 'dedicated'],
    ['separated cycle track beside a primary road', { use: 'road', road_class: 'primary', cycle_lane: 'separated' }, 'dedicated'],
    ['painted lane (Valhalla "dedicated") on a secondary road', { use: 'road', road_class: 'secondary', cycle_lane: 'dedicated' }, 'lane'],
    ['sharrows on a primary road are still busy', { use: 'road', road_class: 'primary', cycle_lane: 'shared' }, 'busy'],
    ['residential street', { use: 'road', road_class: 'residential', cycle_lane: 'none' }, 'quiet'],
    ['living street', { use: 'living_street', road_class: 'residential' }, 'quiet'],
    ['park footway', { use: 'footway', road_class: 'service_other' }, 'quiet'],
    ['designated path with a segregated bike part (cycle_lane dedicated)', { use: 'path', road_class: 'service_other', cycle_lane: 'dedicated' }, 'dedicated'],
    ['designated path, separated', { use: 'path', cycle_lane: 'separated' }, 'dedicated'],
    ['designated footway, segregated', { use: 'footway', cycle_lane: 'dedicated' }, 'dedicated'],
    ['sidewalk with a segregated bike part', { use: 'sidewalk', cycle_lane: 'dedicated' }, 'dedicated'],
    ['designated path shared with pedestrians', { use: 'path', road_class: 'service_other', cycle_lane: 'shared' }, 'shared_path'],
    ['shared footway', { use: 'footway', cycle_lane: 'shared' }, 'shared_path'],
    ['shared sidewalk', { use: 'sidewalk', cycle_lane: 'shared' }, 'shared_path'],
    ['shared pedestrian street', { use: 'pedestrian', cycle_lane: 'shared' }, 'shared_path'],
    ['shared bridleway', { use: 'bridleway', cycle_lane: 'shared' }, 'shared_path'],
    ['path without bike designation stays quiet', { use: 'path', cycle_lane: 'none' }, 'quiet'],
    ['track with cycle_lane shared is not a shared path', { use: 'track', cycle_lane: 'shared' }, 'quiet'],
    ['tertiary road', { use: 'road', road_class: 'tertiary', cycle_lane: 'none' }, 'busy'],
    ['no attributes', {}, 'unknown'],
  ]
  it.each(cases)('%s', (_label, edge, expected) => {
    expect(classifyEdge(edge)).toBe(expected)
  })
})

describe('classifySurface', () => {
  it('groups Valhalla surfaces', () => {
    expect(classifySurface('paved_smooth')).toBe('smooth')
    expect(classifySurface('compacted')).toBe('rough')
    expect(classifySurface('gravel')).toBe('unpaved')
    expect(classifySurface(undefined)).toBe('unknown')
  })
})

describe('shareBy', () => {
  it('sums to 100% (exact within 0.5, rounded exactly) on the Rothschild fixture', () => {
    const rows = shareBy(EDGES, classifyEdge, INFRA_CLASSES)
    expect(rows.map((r) => r.key)).toEqual(['dedicated', 'quiet', 'busy'])
    expect(Math.abs(rows.reduce((s, r) => s + r.pct, 0) - 100)).toBeLessThanOrEqual(0.5)
    expect(rows.reduce((s, r) => s + r.pctRounded, 0)).toBe(100)
    expect(rows[0].pct).toBeCloseTo((1.692 / 1.923) * 100, 6)
  })

  it('largest-remainder rounding keeps three equal thirds at 100', () => {
    const thirds: ExplainEdge[] = [
      { use: 'cycleway', length: 1 },
      { road_class: 'residential', length: 1 },
      { road_class: 'primary', length: 1 },
    ]
    const rows = shareBy(thirds, classifyEdge, INFRA_CLASSES)
    expect(rows.map((r) => r.pctRounded).sort()).toEqual([33, 33, 34])
  })

  it('sums to 100 over many random routes', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const kinds: ExplainEdge[] = [{ use: 'cycleway' }, { cycle_lane: 'dedicated' }, { road_class: 'residential' }, { road_class: 'primary' }, {}]
    for (let i = 0; i < 200; i++) {
      const edges = Array.from({ length: 1 + Math.floor(rnd() * 30) }, () => ({ ...kinds[Math.floor(rnd() * kinds.length)], length: rnd() * 2 }))
      const rows = shareBy(edges, classifyEdge, INFRA_CLASSES)
      expect(Math.abs(rows.reduce((s, r) => s + r.pct, 0) - 100)).toBeLessThanOrEqual(0.5)
      expect(rows.reduce((s, r) => s + r.pctRounded, 0)).toBe(100)
    }
  })

  it('ignores zero/missing lengths and returns [] when nothing has length', () => {
    expect(shareBy([{ use: 'cycleway' }, { use: 'cycleway', length: 0 }], classifyEdge, ['dedicated'])).toEqual([])
  })
})

describe('buildSegments', () => {
  it('slices the trace shape per edge and keeps the Rothschild run dedicated', () => {
    const segs = buildSegments(EDGES, SHAPE)
    expect(segs.map((s) => s.infra)).toEqual(['quiet', 'dedicated', 'busy'])
    expect(segs[1].coordinates).toEqual(SHAPE.slice(1, 5))
    expect(segs[1].km).toBeCloseTo(1.692)
  })

  it('merges consecutive edges of the same class into one line', () => {
    const edges: ExplainEdge[] = [
      { use: 'cycleway', length: 0.5, begin_shape_index: 0, end_shape_index: 2, names: ['a'] },
      { use: 'cycleway', length: 0.5, begin_shape_index: 2, end_shape_index: 4, names: ['b'] },
      { road_class: 'primary', length: 0.2, begin_shape_index: 4, end_shape_index: 5 },
    ]
    const segs = buildSegments(edges, SHAPE)
    expect(segs).toHaveLength(2)
    expect(segs[0].coordinates).toEqual(SHAPE.slice(0, 5))
    expect(segs[0].km).toBeCloseTo(1)
    expect(segs[0].names).toEqual(['a', 'b'])
  })

  it('skips edges with out-of-range shape indices', () => {
    expect(buildSegments([{ use: 'cycleway', length: 1, begin_shape_index: 3, end_shape_index: 99 }], SHAPE)).toEqual([])
  })
})

describe('summarizeClimb', () => {
  it('sums ascent and descent above the noise floor and finds the steepest 100 m', () => {
    const profile: [number, number][] = [
      [0, 10],
      [50, 11], // +1 m: noise, ignored
      [100, 15],
      [200, 20],
      [300, 12],
      [400, 12.5],
    ]
    const c = summarizeClimb(profile)
    expect(c).not.toBeNull()
    expect(c!.ascentM).toBeCloseTo(10)
    expect(c!.descentM).toBeCloseTo(8)
    expect(c!.maxGradePct).toBeCloseTo(6) // 50 → 200 m: +9 m over 150 m
  })

  it('skips null / no-data heights and needs two samples', () => {
    expect(summarizeClimb([[0, null], [30, 5]])).toBeNull()
    expect(summarizeClimb([[0, -32768], [30, 5], [60, 5]])?.ascentM).toBe(0)
  })
})

describe('explain', () => {
  it('builds segments, breakdowns and climb from Valhalla responses', () => {
    const x = explain(TRACE, { range_height: [[0, 20], [1000, 26], [1923, 24]] })
    expect(x.infra[0]).toMatchObject({ key: 'dedicated' })
    expect(x.infra.reduce((s, r) => s + r.pctRounded, 0)).toBe(100)
    expect(x.surface).toEqual([expect.objectContaining({ key: 'smooth', pctRounded: 100 })])
    expect(x.climb?.ascentM).toBeCloseTo(6)
    expect(x.segments).toHaveLength(3)
    expect(formatSurfaceClimb(x)).toBe('100% סלול | טיפוס 6 מ׳ · שיפוע מרבי 0.6%')
  })

  it('keeps the explanation when elevation is missing', () => {
    expect(explain(TRACE).climb).toBeNull()
  })

  it("throws Valhalla's error and on edge-less responses", () => {
    expect(() => explain({ error: 'No suitable edges near location', error_code: 171 })).toThrow(/No suitable edges.*171/)
    expect(() => explain({ edges: [], shape: '' })).toThrow(/no edges/)
  })
})

describe('fetchExplanation', () => {
  it('POSTs trace_attributes (edge_walk, bicycle) and height as simple requests', async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      const body = String(url).endsWith('/height') ? { range_height: [[0, 5], [100, 9]] } : TRACE
      return new Response(JSON.stringify(body), { status: 200 })
    }) as unknown as typeof fetch
    const x = await fetchExplanation('http://valhalla:8002/', TRACE.shape, fake)
    expect(calls.map((c) => c.url).sort()).toEqual(['http://valhalla:8002/height', 'http://valhalla:8002/trace_attributes'])
    const trace = calls.find((c) => c.url.endsWith('/trace_attributes'))!
    expect(trace.init.method).toBe('POST')
    expect((trace.init.headers as Record<string, string>)['Content-Type']).toMatch(/^text\/plain/)
    expect(JSON.parse(String(trace.init.body))).toEqual(buildExplainTraceRequest(TRACE.shape))
    expect(x.climb?.ascentM).toBe(4)
  })

  it('treats a failed /height as "no climb data", not as a failed explanation', async () => {
    const fake = (async (url: string | URL | Request) =>
      String(url).endsWith('/height') ? new Response('boom', { status: 500 }) : new Response(JSON.stringify(TRACE))) as typeof fetch
    expect((await fetchExplanation('http://v', TRACE.shape, fake)).climb).toBeNull()
  })
})
