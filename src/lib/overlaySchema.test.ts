import { describe, expect, it } from 'vitest'
import committedYaml from '../../pipeline/bike-overlay.yml?raw'
import fixturesJson from '../../specs/bike-tag-fixtures.json'
import { classifyWay, LANE_HIGHWAYS, OSM_SURFACE_TO_VALHALLA, SIDE_RULES, WAY_RULES, type BikeFeature } from './bikeTags.ts'
import {
  buildOverlaySchema,
  COPIED_TAGS,
  OVERLAY_LAYER,
  OVERLAY_MIN_ZOOM,
  overlayBlocks,
  toYaml,
  type PlExpr,
} from './overlaySchema.ts'

interface Fixture {
  id: string
  tags: Record<string, string>
  overlay: BikeFeature[]
}
const FIXTURES = (fixturesJson as { fixtures: Fixture[] }).fixtures

interface PlFeature {
  source: string
  geometry: string
  min_zoom: number
  include_when: PlExpr
  attributes: ({ key: string; value: string } | { key: string; tag_value: string })[]
}
interface PlExample {
  name: string
  input: { source: string; geometry: string; tags: Record<string, string> }
  output: { layer: string; geometry: string; min_zoom: number; tags: Record<string, string> }[]
}
const schema = buildOverlaySchema(FIXTURES) as {
  layers: { id: string; features: PlFeature[] }[]
  examples: PlExample[]
}
const FEATURES = schema.layers[0].features

/**
 * Minimal interpreter of the Planetiler boolean expressions we emit. Rejects multi-key maps
 * (Planetiler ORs their keys — an easy way to turn an AND into an OR by accident).
 */
function evalExpr(e: PlExpr, tags: Record<string, string>): boolean {
  const entries = Object.entries(e)
  if (entries.length !== 1) throw new Error(`multi-key expression: ${JSON.stringify(e)}`)
  const [k, v] = entries[0]
  if (k === '__all__') return (v as PlExpr[]).every((x) => evalExpr(x, tags))
  if (k === '__any__') return (v as PlExpr[]).some((x) => evalExpr(x, tags))
  if (k === '__not__') return !evalExpr(v as PlExpr, tags)
  const t = tags[k]
  if (t === undefined) return false
  return v === '__any__' || (v as string[]).includes(t)
}

/** What Planetiler would emit for one way, in schema order. */
function runSchema(tags: Record<string, string>): Record<string, string>[] {
  return FEATURES.filter((f) => evalExpr(f.include_when, tags)).map((f) => {
    const out: Record<string, string> = {}
    for (const a of f.attributes) {
      if ('value' in a) out[a.key] = a.value
      else if (tags[a.tag_value] !== undefined) out[a.key] = tags[a.tag_value]
    }
    return out
  })
}
const core = (fs: Record<string, string>[]) => fs.map(({ class: c, side, surface }) => ({ class: c, side, surface }))

/** Deterministic tag sets over the rules' own vocabulary plus off-vocabulary values. */
function fuzzTags(n: number, seed = 20261125): Record<string, string>[] {
  let s = seed >>> 0
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]
  const vocab = new Map<string, Set<string>>()
  const add = (k: string, v: string) => (vocab.get(k) ?? vocab.set(k, new Set()).get(k)!).add(v)
  for (const r of [...WAY_RULES, ...SIDE_RULES]) {
    for (const m of [r.when, r.unless ?? {}]) for (const [k, vs] of Object.entries(m)) vs.forEach((v) => add(k, v))
    for (const k of r.surfaceKeys) Object.keys(OSM_SURFACE_TO_VALHALLA).forEach((v) => add(k, v))
  }
  for (const k of ['cycleway', 'cycleway:both', 'cycleway:left', 'cycleway:right'])
    ['lane', 'track', 'opposite_lane', 'opposite_track', 'separate', 'shared_lane', 'no'].forEach((v) => add(k, v))
  ;['motorway', 'path', 'footway', 'bridleway', 'cycleway', ...LANE_HIGHWAYS].forEach((v) => add('highway', v))
  ;['designated', 'yes', 'no', 'dismount'].forEach((v) => add('bicycle', v))
  ;['yes', '-1', 'no'].forEach((v) => add('oneway', v))
  const keys = [...vocab.keys()]
  return Array.from({ length: n }, () => {
    const t: Record<string, string> = { highway: pick([...vocab.get('highway')!]) }
    const extra = 1 + Math.floor(rnd() * 5)
    for (let i = 0; i < extra; i++) {
      const k = pick(keys)
      t[k] = rnd() < 0.1 ? 'zz_unmapped' : pick([...vocab.get(k)!])
    }
    return t
  })
}

describe('pipeline/bike-overlay.yml', () => {
  it('is exactly what the generator emits (run `npm run gen:overlay-schema` after changing bikeTags.ts)', () => {
    expect(committedYaml).toBe(toYaml(buildOverlaySchema(FIXTURES)))
  })

  it('has one `bike` line layer at min zoom 12 with class/side/surface/oneway/name:he/name', () => {
    expect(schema.layers.map((l) => l.id)).toEqual([OVERLAY_LAYER])
    for (const f of FEATURES) {
      expect(f).toMatchObject({ source: 'osm', geometry: 'line', min_zoom: OVERLAY_MIN_ZOOM })
      expect(f.attributes.map((a) => a.key)).toEqual(['class', 'side', 'surface', ...COPIED_TAGS])
    }
  })

  it('never uses a multi-key expression map (Planetiler would OR the keys)', () => {
    for (const f of FEATURES) expect(() => evalExpr(f.include_when, {})).not.toThrow()
  })

  it('quotes YAML 1.1 booleans so `no` stays a string', () => {
    expect(committedYaml).not.toMatch(/(^|[\s[,-])(no|yes|on|off)(,|\]|$)/m)
    expect(committedYaml).toContain('"no"')
  })
})

describe('schema semantics = classifyWay', () => {
  it.each(FIXTURES.map((f) => [f.id, f] as const))('fixture %s', (_, f) => {
    expect(core(runSchema(f.tags))).toEqual(f.overlay)
  })

  it('agrees with classifyWay on 5000 seeded random tag sets', () => {
    const cases = fuzzTags(5000)
    let drawn = 0
    for (const tags of cases) {
      const got = runSchema(tags)
      expect(core(got), JSON.stringify(tags)).toEqual(classifyWay(tags))
      drawn += got.length
    }
    expect(drawn).toBeGreaterThan(500) // the fuzz actually exercises the drawing rules
  })

  it('copies oneway / name:he / name verbatim and omits absent ones', () => {
    const [f] = runSchema({ highway: 'residential', 'cycleway:right': 'lane', oneway: 'yes', 'name:he': 'שינקין' })
    expect(f).toEqual({ class: 'lane', side: 'right', surface: 'unknown', oneway: 'yes', 'name:he': 'שינקין' })
  })

  it('emits every block reachable from classifyWay', () => {
    const ids = overlayBlocks().map((b) => b.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('examples', () => {
  it('are the fixtures, one example each, outputs carrying layer/geometry/min_zoom', () => {
    expect(schema.examples.map((e) => e.name)).toEqual(FIXTURES.map((f) => f.id))
    for (const [i, e] of schema.examples.entries()) {
      expect(e.input).toEqual({ source: 'osm', geometry: 'line', tags: FIXTURES[i].tags })
      expect(e.output.map(({ tags }) => tags)).toEqual(runSchema(FIXTURES[i].tags))
      for (const o of e.output) expect(o).toMatchObject({ layer: OVERLAY_LAYER, geometry: 'line', min_zoom: OVERLAY_MIN_ZOOM })
    }
  })
})
