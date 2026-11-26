import { describe, expect, it } from 'vitest'
import baselineJson from '../../specs/route-baseline.json'
import { ACTIVE_PROFILE, type ProfileComparison } from './profile.ts'
import { parseBaseline, RATCHET_TOLERANCE, ratchetVerdict, type RouteBaseline } from './ratchet.ts'

const base: RouteBaseline = {
  profileId: 'comfort-v0',
  extractDate: '261118',
  cases: 12,
  dedicatedPct: 46.2,
  bikeInfraPct: 60.0,
  km: 50.18,
  source: 'test',
}
const ctx = { profileId: 'comfort-v0', extractDate: '261118', source: 'now' }

const cmp = (over: Partial<ProfileComparison> = {}): ProfileComparison => ({
  cases: 12,
  skipped: [],
  baselineKm: 50.6,
  candidateKm: 50.18,
  extraDistancePct: -0.8,
  maxCaseExtraPct: 0.4,
  maxCaseId: 'x',
  baselineDedicatedPct: 44.7,
  candidateDedicatedPct: 46.2,
  baselineBikeInfraPct: 57.4,
  candidateBikeInfraPct: 60.0,
  ...over,
})

describe('ratchetVerdict', () => {
  it('holds on the recorded numbers and on noise inside the tolerance', () => {
    expect(ratchetVerdict(base, cmp(), ctx).status).toBe('held')
    const noisy = cmp({ candidateDedicatedPct: 46.2 - RATCHET_TOLERANCE.sharePp + 0.01, candidateKm: 50.18 * 1.019 })
    expect(ratchetVerdict(base, noisy, ctx)).toMatchObject({ status: 'held', ok: true })
  })

  it('fails when the dedicated share drops past the tolerance', () => {
    const v = ratchetVerdict(base, cmp({ candidateDedicatedPct: 45.5 }), ctx)
    expect(v).toMatchObject({ status: 'regressed', ok: false })
    expect(v.reasons.join()).toMatch(/dedicated 46\.2% → 45\.5%/)
  })

  it('fails when the bike-infra share drops or distance grows past the tolerance', () => {
    expect(ratchetVerdict(base, cmp({ candidateBikeInfraPct: 59.0 }), ctx).status).toBe('regressed')
    expect(ratchetVerdict(base, cmp({ candidateKm: 51.5 }), ctx).status).toBe('regressed')
  })

  it('reports an improvement with a rounded baseline to commit', () => {
    const v = ratchetVerdict(base, cmp({ candidateDedicatedPct: 48.04, candidateKm: 50.234 }), ctx)
    expect(v).toMatchObject({ status: 'improved', ok: true })
    expect(v.proposed).toMatchObject({ dedicatedPct: 48, km: 50.23, cases: 12, profileId: 'comfort-v0', source: 'now' })
  })

  it('does not count a share gain bought with distance past the tolerance', () => {
    expect(ratchetVerdict(base, cmp({ candidateDedicatedPct: 50, candidateKm: 53 }), ctx).status).toBe('regressed')
  })

  it('judges a new profile against the old numbers', () => {
    const k = { ...ctx, profileId: 'lts-v1' }
    expect(ratchetVerdict(base, cmp({ candidateDedicatedPct: 40 }), k).status).toBe('regressed')
    expect(ratchetVerdict(base, cmp({ candidateDedicatedPct: 50 }), k)).toMatchObject({ status: 'improved', proposed: { profileId: 'lts-v1' } })
  })

  it('never fails across an extract or case-set change, and says why', () => {
    for (const [c, k] of [
      [cmp({ cases: 13, candidateDedicatedPct: 10 }), ctx],
      [cmp({ candidateDedicatedPct: 10 }), { ...ctx, extractDate: '261201' }],
    ] as const) {
      const v = ratchetVerdict(base, c, k)
      expect(v).toMatchObject({ status: 'not-comparable', ok: true })
      expect(v.reasons.length).toBe(1)
    }
  })
})

describe('specs/route-baseline.json', () => {
  it('is a valid baseline for the active profile', () => {
    const b = parseBaseline(baselineJson)
    expect(b.profileId).toBe(ACTIVE_PROFILE.id)
    expect(b.dedicatedPct).toBeGreaterThan(0)
    expect(b.bikeInfraPct).toBeGreaterThanOrEqual(b.dedicatedPct)
  })

  it('rejects a malformed file', () => {
    expect(() => parseBaseline({ ...base, km: '50' })).toThrow(/km/)
    expect(() => parseBaseline(null)).toThrow()
  })
})
