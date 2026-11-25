import { describe, expect, it } from 'vitest'
import fixturesJson from '../../specs/bike-tag-fixtures.json'
import {
  classifyWay,
  OSM_SURFACE_TO_VALHALLA,
  OVERLAY_CLASSES,
  ruleMatches,
  SIDE_RULES,
  surfaceFromTags,
  WAY_RULES,
  type BikeFeature,
  type BikeRule,
} from './bikeTags.ts'
import { classifyEdge, classifySurface, INFRA_COLOR, type ExplainEdge } from './explain.ts'

interface Fixture {
  id: string
  note?: string
  tags: Record<string, string>
  overlay: BikeFeature[]
  valhalla: ExplainEdge
}
const FIXTURES = (fixturesJson as { fixtures: Fixture[] }).fixtures
const ALL_RULES: BikeRule[] = [...WAY_RULES, ...SIDE_RULES]

describe('bike-tag-fixtures.json', () => {
  it('has at least 15 uniquely named fixtures', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(15)
    expect(new Set(FIXTURES.map((f) => f.id)).size).toBe(FIXTURES.length)
  })

  it.each(FIXTURES.map((f) => [f.id, f] as const))('%s: classifyWay gives the expected overlay', (_id, f) => {
    expect(classifyWay(f.tags)).toEqual(f.overlay)
  })

  it.each(FIXTURES.filter((f) => f.overlay.length > 0).map((f) => [f.id, f] as const))(
    '%s: the router counts the drawn class (classifyEdge === overlay class)',
    (_id, f) => {
      for (const feat of f.overlay) expect(classifyEdge(f.valhalla)).toBe(feat.class)
    },
  )

  it.each(FIXTURES.filter((f) => f.valhalla.surface !== undefined).map((f) => [f.id, f] as const))(
    '%s: overlay surface agrees with the router surface',
    (_id, f) => {
      for (const feat of f.overlay) expect(feat.surface).toBe(classifySurface(f.valhalla.surface))
    },
  )

  it('never draws lane/dedicated where the router edge is shared or none on a non-cycleway', () => {
    const offenders = FIXTURES.filter(
      (f) =>
        f.valhalla.use !== 'cycleway' &&
        (f.valhalla.cycle_lane === 'shared' || f.valhalla.cycle_lane === 'none') &&
        f.overlay.some((o) => o.class === 'lane' || o.class === 'dedicated'),
    )
    expect(offenders.map((f) => f.id)).toEqual([])
    // ...and the fixture set actually exercises that guard.
    expect(FIXTURES.filter((f) => f.valhalla.cycle_lane === 'shared').length).toBeGreaterThanOrEqual(2)
  })

  it('never draws a class the router ranks lower (any fixture)', () => {
    for (const f of FIXTURES) {
      const routerClass = classifyEdge(f.valhalla)
      if (!(OVERLAY_CLASSES as readonly string[]).includes(routerClass)) expect(f.overlay, f.id).toEqual([])
    }
  })
})

describe('rule table', () => {
  it('is plain JSON data (the schema generator serialises it)', () => {
    expect(JSON.parse(JSON.stringify(ALL_RULES))).toEqual(ALL_RULES)
  })
  it('has unique ids, only overlay classes, and a colour per class', () => {
    expect(new Set(ALL_RULES.map((r) => r.id)).size).toBe(ALL_RULES.length)
    for (const r of ALL_RULES) {
      expect(OVERLAY_CLASSES).toContain(r.class)
      expect(INFRA_COLOR[r.class]).toMatch(/^#[0-9a-f]{6}$/)
      expect(r.surfaceKeys.length).toBeGreaterThan(0)
    }
  })
  it('maps every OSM surface to a Valhalla surface classifySurface knows', () => {
    for (const v of Object.values(OSM_SURFACE_TO_VALHALLA)) expect(classifySurface(v)).not.toBe('unknown')
  })
})

describe('ruleMatches', () => {
  const rule: BikeRule = { id: 't', class: 'lane', side: 'both', when: { highway: ['residential'], cycleway: ['*'] }, unless: { bicycle: ['no'] }, surfaceKeys: ['surface'] }
  it('needs every when-key', () => {
    expect(ruleMatches(rule, { highway: 'residential' })).toBe(false)
    expect(ruleMatches(rule, { highway: 'residential', cycleway: 'anything' })).toBe(true)
  })
  it('is vetoed by any unless-key', () => {
    expect(ruleMatches(rule, { highway: 'residential', cycleway: 'lane', bicycle: 'no' })).toBe(false)
  })
})

describe('classifyWay', () => {
  it('way rules win over side tags (a cycleway never also draws a lane on itself)', () => {
    expect(classifyWay({ highway: 'cycleway', cycleway: 'lane' })).toEqual([{ class: 'dedicated', side: 'both', surface: 'unknown' }])
  })
  it('drops bike-forbidden and private ways', () => {
    expect(classifyWay({ highway: 'cycleway', bicycle: 'no' })).toEqual([])
    expect(classifyWay({ highway: 'cycleway', access: 'private' })).toEqual([])
    expect(classifyWay({ highway: 'path', bicycle: 'designated', access: 'no' })).toEqual([])
    expect(classifyWay({ highway: 'residential', cycleway: 'lane', bicycle: 'no' })).toEqual([])
  })
  it('never draws on motorways or non-road ways', () => {
    expect(classifyWay({ highway: 'motorway', cycleway: 'lane' })).toEqual([])
    expect(classifyWay({ highway: 'footway', cycleway: 'lane' })).toEqual([])
  })
  it('keeps different classes on different sides apart', () => {
    expect(classifyWay({ highway: 'primary', 'cycleway:right': 'track', 'cycleway:left': 'lane' })).toEqual([
      { class: 'dedicated', side: 'right', surface: 'unknown' },
      { class: 'lane', side: 'left', surface: 'unknown' },
    ])
  })
  it('a both-sides tag absorbs a same-class single side', () => {
    expect(classifyWay({ highway: 'tertiary', cycleway: 'lane', 'cycleway:right': 'lane' })).toEqual([
      { class: 'lane', side: 'both', surface: 'unknown' },
    ])
  })
  it('emits nothing for sharrows, busways, separate and no on any side', () => {
    for (const v of ['shared_lane', 'share_busway', 'separate', 'no', 'opposite', 'shoulder'])
      for (const k of ['cycleway', 'cycleway:both', 'cycleway:left', 'cycleway:right'])
        expect(classifyWay({ highway: 'secondary', [k]: v }), `${k}=${v}`).toEqual([])
  })
})

describe('surfaceFromTags', () => {
  it('takes the first present key', () => {
    expect(surfaceFromTags({ 'cycleway:surface': 'gravel', surface: 'asphalt' }, ['cycleway:surface', 'surface'])).toBe('unpaved')
    expect(surfaceFromTags({ surface: 'asphalt' }, ['cycleway:surface', 'surface'])).toBe('smooth')
  })
  it('is unknown when absent or unmapped', () => {
    expect(surfaceFromTags({}, ['surface'])).toBe('unknown')
    expect(surfaceFromTags({ surface: 'nonsense' }, ['surface'])).toBe('unknown')
  })
})
