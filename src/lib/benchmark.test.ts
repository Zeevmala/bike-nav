import { describe, expect, it } from 'vitest'
import {
  benchVerdict,
  buildRebuildRequest,
  rebuildCheck,
  scoreRoute,
  tripVerdict,
  validateBenchSet,
  type BenchSet,
  type RouteScore,
} from './benchmark.ts'
import type { Explanation } from './explain.ts'
import benchJson from '../../specs/google-benchmark.json'

const bench = benchJson as unknown as BenchSet

const x = (rows: [string, number][]): Explanation =>
  ({
    segments: [],
    surface: [],
    climb: null,
    infra: rows.map(([key, km]) => ({ key, km, pct: 0, pctRounded: 0 })),
  }) as unknown as Explanation

const score = (km: number, bikeInfraKm: number, busyKm: number): RouteScore => ({
  km,
  edgeKm: km,
  dedicatedKm: bikeInfraKm,
  bikeInfraKm,
  busyKm,
  unknownKm: 0,
})

describe('specs/google-benchmark.json', () => {
  it('is valid: 20 trips, unique ids, all inside the launch region', () => {
    expect(validateBenchSet(bench)).toEqual([])
    expect(bench.trips.length).toBe(20)
  })
})

describe('validateBenchSet', () => {
  const trip = { id: 'a', from: { name: 'A', lngLat: [34.78, 32.07] }, to: { name: 'B', lngLat: [34.79, 32.08] } }
  it('rejects duplicate ids and points outside the region', () => {
    const bad = { version: 1, trips: [trip, { ...trip, to: { name: 'Haifa', lngLat: [34.99, 32.79] } }] } as unknown as BenchSet
    const p = validateBenchSet(bad)
    expect(p.some((s) => s.includes('duplicate id a'))).toBe(true)
    expect(p.some((s) => s.includes('outside'))).toBe(true)
  })
  it('rejects a capture without a date, km or pins, and swapped [lat, lng] pins', () => {
    const bad = {
      version: 1,
      trips: [{ ...trip, google: { capturedAt: '28/12', method: 'web-pins', reportedKm: 0, via: [[32.07, 34.78]] } }],
    } as unknown as BenchSet
    const p = validateBenchSet(bad).join('\n')
    expect(p).toContain('capturedAt')
    expect(p).toContain('reportedKm')
    expect(p).toContain('via[0]')
  })
})

describe('buildRebuildRequest', () => {
  it('routes from → pins → to as through points with shortest bicycle costing, [lng, lat] → {lat, lon}', () => {
    const r = buildRebuildRequest([34.1, 32.1], [[34.2, 32.2]], [34.3, 32.3])
    expect(r.locations).toEqual([
      { lat: 32.1, lon: 34.1, type: 'break' },
      { lat: 32.2, lon: 34.2, type: 'through' },
      { lat: 32.3, lon: 34.3, type: 'break' },
    ])
    expect(r.costing).toBe('bicycle')
    expect(r.costing_options.bicycle.shortest).toBe(true)
  })
})

describe('rebuildCheck', () => {
  it('accepts a rebuilt line within 3% of the km Google showed, and flags a bigger gap', () => {
    expect(rebuildCheck(4.1, 4.0).ok).toBe(true)
    const off = rebuildCheck(4.3, 4.0)
    expect(off.ok).toBe(false)
    expect(off.gapPct).toBeCloseTo(7.5, 5)
  })
})

describe('scoreRoute', () => {
  it('sums bike infrastructure (dedicated + lane + shared path) and busy km from the explanation', () => {
    const s = scoreRoute(
      5,
      x([
        ['dedicated', 2],
        ['lane', 0.5],
        ['shared_path', 0.5],
        ['quiet', 1],
        ['busy', 0.8],
        ['unknown', 0.2],
      ]),
    )
    expect(s).toEqual({ km: 5, edgeKm: 5, dedicatedKm: 2, bikeInfraKm: 3, busyKm: 0.8, unknownKm: 0.2 })
  })
})

describe('tripVerdict', () => {
  const google = score(4, 2, 1)
  it('wins on less busy road at no more than 10% extra distance', () => {
    expect(tripVerdict(score(4.3, 2, 0.5), google).result).toBe('win')
  })
  it('wins on a higher bike-infrastructure share', () => {
    expect(tripVerdict(score(4, 3, 1), google).result).toBe('win')
  })
  it('loses when more than 10% longer, however calm', () => {
    expect(tripVerdict(score(4.5, 4.5, 0), google).result).toBe('loss')
  })
  it('loses on more busy road', () => {
    expect(tripVerdict(score(4, 2, 1.5), google).result).toBe('loss')
  })
  it('is mixed when better on one measure and worse on the other', () => {
    expect(tripVerdict(score(4, 3, 1.5), google).result).toBe('mixed')
  })
  it('ties within the thresholds', () => {
    expect(tripVerdict(score(4.05, 2.1, 1.1), google).result).toBe('tie')
  })
})

describe('benchVerdict', () => {
  const r = (n: number, result: 'win' | 'loss' | 'tie' | 'mixed') => Array.from({ length: n }, () => result)
  it('is a clear win with ≥ 60% wins, ≤ 15% losses and ≥ 15 trips scored', () => {
    expect(benchVerdict([...r(12, 'win'), ...r(3, 'loss'), ...r(5, 'tie')], 20).status).toBe('clear-win')
  })
  it('is not a clear win with too many losses', () => {
    expect(benchVerdict([...r(12, 'win'), ...r(4, 'loss'), ...r(4, 'tie')], 20).status).toBe('no-clear-win')
  })
  it('is incomplete with fewer than 15 trips scored', () => {
    expect(benchVerdict(r(14, 'win'), 20).status).toBe('incomplete')
  })
})
