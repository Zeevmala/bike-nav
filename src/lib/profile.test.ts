import { describe, expect, it } from 'vitest'
import {
  ACTIVE_PROFILE,
  compareRuns,
  MAX_EXTRA_DISTANCE_PCT,
  PROFILE_SWEEP,
  profileVerdict,
  toCostingOptions,
  VALHALLA_DEFAULT_OPTIONS,
  type ProfileRun,
} from './profile.ts'

const run = (caseId: string, km: number, dedicatedKm: number, bikeInfraKm = dedicatedKm): ProfileRun => ({
  caseId,
  km,
  dedicatedKm,
  bikeInfraKm,
  edgeKm: km,
})

describe('toCostingOptions', () => {
  it('maps tolerances to Valhalla knobs (surface tolerance is inverted)', () => {
    expect(
      toCostingOptions({ bicycle: 'City', speedKmh: 16, trafficTolerance: 0.2, hillTolerance: 0.7, roughSurfaceTolerance: 0.1 }),
    ).toEqual({ bicycle_type: 'City', cycling_speed: 16, use_roads: 0.2, use_hills: 0.7, avoid_bad_surfaces: 0.9 })
  })

  it('reproduces Valhalla defaults from neutral preferences', () => {
    expect(
      toCostingOptions({ bicycle: 'Hybrid', speedKmh: 18, trafficTolerance: 0.5, hillTolerance: 0.5, roughSurfaceTolerance: 0.75 }),
    ).toEqual(VALHALLA_DEFAULT_OPTIONS)
  })

  it('rejects out-of-range input instead of clamping', () => {
    const p = ACTIVE_PROFILE.prefs
    expect(() => toCostingOptions({ ...p, trafficTolerance: 1.2 })).toThrow(/trafficTolerance/)
    expect(() => toCostingOptions({ ...p, hillTolerance: -0.1 })).toThrow(/hillTolerance/)
    expect(() => toCostingOptions({ ...p, roughSurfaceTolerance: NaN })).toThrow(/roughSurfaceTolerance/)
    expect(() => toCostingOptions({ ...p, speedKmh: 80 })).toThrow(/speedKmh/)
  })

  it('active profile and every sweep candidate are valid and prefer infrastructure over Valhalla default', () => {
    for (const prof of [ACTIVE_PROFILE, ...PROFILE_SWEEP]) {
      const o = toCostingOptions(prof.prefs)
      expect(o.use_roads).toBeLessThan(VALHALLA_DEFAULT_OPTIONS.use_roads)
    }
    expect(new Set(PROFILE_SWEEP.map((p) => p.id)).size).toBe(PROFILE_SWEEP.length)
  })
})

describe('compareRuns / profileVerdict', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `c${i}`)
  const baseline = ids.map((id) => run(id, 2, 0.5))

  it('weights shares and extra distance by length over the compared cases', () => {
    const cand = ids.map((id, i) => run(id, i === 0 ? 2.4 : 2, 1, 1.2))
    const c = compareRuns(baseline, cand)
    expect(c.cases).toBe(10)
    expect(c.baselineDedicatedPct).toBeCloseTo(25)
    expect(c.candidateDedicatedPct).toBeCloseTo((10 / 20.4) * 100)
    expect(c.candidateBikeInfraPct).toBeCloseTo((12 / 20.4) * 100)
    expect(c.extraDistancePct).toBeCloseTo(2)
    expect(c.maxCaseExtraPct).toBeCloseTo(20)
    expect(c.maxCaseId).toBe('c0')
    expect(profileVerdict(c)).toEqual({ ok: true, reasons: [] })
  })

  it('skips cases without a route or attributes on either side', () => {
    const cand = ids.map((id) => run(id, 2, 1))
    cand[3] = { ...cand[3], km: null }
    const base = [...baseline]
    base[5] = { ...base[5], dedicatedKm: null }
    const c = compareRuns(base, cand)
    expect(c.cases).toBe(8)
    expect(c.skipped).toEqual(['c3', 'c5'])
  })

  it('rejects too much detour, no gain, or too few comparable cases', () => {
    const detour = compareRuns(baseline, ids.map((id) => run(id, 2 * (1 + (MAX_EXTRA_DISTANCE_PCT + 1) / 100), 1)))
    expect(profileVerdict(detour).reasons.join()).toMatch(/extra distance/)
    const same = compareRuns(baseline, baseline)
    expect(profileVerdict(same).reasons.join()).toMatch(/did not rise/)
    const few = compareRuns(baseline.slice(0, 3), ids.map((id) => run(id, 2, 1)))
    expect(profileVerdict(few).reasons.join()).toMatch(/comparable cases/)
  })
})
