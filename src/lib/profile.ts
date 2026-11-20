/**
 * Cost profile: our rider preferences → Valhalla `bicycle` costing options.
 *
 * The app and the golden-route gate both route with ACTIVE_PROFILE, so the gate checks the
 * costing riders actually get. Preferences are expressed as tolerances a rider understands
 * (0 = avoid at almost any cost, 1 = don't mind); the mapping to Valhalla's knobs lives only
 * here. Pure logic, no I/O. Tuning evidence (dedicated-infrastructure share and extra
 * distance vs Valhalla's defaults on the golden set) comes from `npm run verify:routes`.
 *
 * Valhalla bicycle costing reference (3.x): bicycle_type Road|Hybrid|City|Cross|Mountain
 * (default Hybrid), cycling_speed km/h (default by type, Hybrid 18), use_roads 0–1 (0.5),
 * use_hills 0–1 (0.5), avoid_bad_surfaces 0–1 (0.25).
 */

export type BicycleType = 'Road' | 'Hybrid' | 'City' | 'Cross' | 'Mountain'

export interface BicycleCostingOptions {
  bicycle_type: BicycleType
  cycling_speed: number
  use_roads: number
  use_hills: number
  avoid_bad_surfaces: number
}

export interface RiderPreferences {
  bicycle: BicycleType
  /** Average cruising speed on flat smooth ground, km/h. */
  speedKmh: number
  /** Willingness to ride in mixed motor traffic instead of on cycle infrastructure. */
  trafficTolerance: number
  /** Willingness to climb. Tel Aviv is flat; this mostly weighs bridges and ramps. */
  hillTolerance: number
  /** Willingness to ride on cobbles, gravel and unpaved ground. */
  roughSurfaceTolerance: number
}

export interface Profile {
  id: string
  labelHe: string
  prefs: RiderPreferences
}

/** Valhalla 3.x bicycle defaults, written out so the baseline is explicit in reports. */
export const VALHALLA_DEFAULT_OPTIONS: Readonly<BicycleCostingOptions> = {
  bicycle_type: 'Hybrid',
  cycling_speed: 18,
  use_roads: 0.5,
  use_hills: 0.5,
  avoid_bad_surfaces: 0.25,
}

export const SPEED_RANGE_KMH = [5, 40] as const

const unit = (name: string, v: number) => {
  if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error(`profile: ${name} must be in [0, 1], got ${v}`)
  return v
}

/** Map rider preferences to Valhalla options. Throws on out-of-range input; never clamps silently. */
export function toCostingOptions(p: RiderPreferences): BicycleCostingOptions {
  const [lo, hi] = SPEED_RANGE_KMH
  if (!Number.isFinite(p.speedKmh) || p.speedKmh < lo || p.speedKmh > hi) {
    throw new Error(`profile: speedKmh must be in [${lo}, ${hi}], got ${p.speedKmh}`)
  }
  return {
    bicycle_type: p.bicycle,
    cycling_speed: p.speedKmh,
    use_roads: unit('trafficTolerance', p.trafficTolerance),
    use_hills: unit('hillTolerance', p.hillTolerance),
    // Valhalla's knob is an aversion; ours is a tolerance.
    avoid_bad_surfaces: 1 - unit('roughSurfaceTolerance', p.roughSurfaceTolerance),
  }
}

/**
 * Comfort v0: an everyday Tel Aviv rider on a hybrid or city bike who prefers bike paths
 * and quiet streets to sharing busy roads, and dislikes broken surfaces. Chosen from the
 * PROFILE_SWEEP run on the golden set (see PROJECT_STATE.md "Cost profile v0").
 */
export const COMFORT_V0: Profile = {
  id: 'comfort-v0',
  labelHe: 'נוח',
  prefs: {
    bicycle: 'Hybrid',
    speedKmh: 18,
    // Sweep on the golden set (Routing CI 2026-11-20): 0.25 → dedicated 45.0%, 0.15 → 46.2%,
    // 0.05 → 46.2% (saturated), all at -0.8% distance vs Valhalla default (44.7%).
    trafficTolerance: 0.15,
    hillTolerance: 0.4,
    roughSurfaceTolerance: 0.5,
  },
}

export const ACTIVE_PROFILE: Profile = COMFORT_V0

/** Candidates the gate also measures on every Routing CI run, to keep the tuning evidence fresh. */
export const PROFILE_SWEEP: readonly Profile[] = [0.4, 0.25, 0.15, 0.05].map((t) => ({
  id: `traffic-${t}`,
  labelHe: `traffic ${t}`,
  prefs: { ...COMFORT_V0.prefs, trafficTolerance: t },
}))

/** One golden case routed under one costing: total length and the part on dedicated infra. */
export interface ProfileRun {
  caseId: string
  /** null when Valhalla returned no route. */
  km: number | null
  /** km on edges classified `dedicated` by src/lib/explain.ts; null if attributes failed. */
  dedicatedKm: number | null
  /** km classified `dedicated` or `lane`. */
  bikeInfraKm: number | null
  /** Total km of the attributed edges (denominator of the shares). */
  edgeKm: number | null
}

export interface ProfileComparison {
  /** Cases with a route and attributes under both costings. */
  cases: number
  skipped: string[]
  baselineKm: number
  candidateKm: number
  /** Aggregate extra distance over the compared cases, % of baseline. */
  extraDistancePct: number
  /** Worst single-case extra distance, %. */
  maxCaseExtraPct: number
  maxCaseId: string | null
  baselineDedicatedPct: number
  candidateDedicatedPct: number
  baselineBikeInfraPct: number
  candidateBikeInfraPct: number
}

const complete = (r: ProfileRun | undefined): r is ProfileRun & { km: number; dedicatedKm: number; bikeInfraKm: number; edgeKm: number } =>
  !!r && r.km !== null && r.dedicatedKm !== null && r.bikeInfraKm !== null && r.edgeKm !== null && r.edgeKm > 0

/** Distance-weighted comparison of a candidate costing against the baseline on the same cases. */
export function compareRuns(baseline: readonly ProfileRun[], candidate: readonly ProfileRun[]): ProfileComparison {
  const cand = new Map(candidate.map((r) => [r.caseId, r]))
  let bKm = 0, cKm = 0, bEdge = 0, cEdge = 0, bDed = 0, cDed = 0, bInfra = 0, cInfra = 0
  let maxCaseExtraPct = -Infinity
  let maxCaseId: string | null = null
  const skipped: string[] = []
  let n = 0
  for (const b of baseline) {
    const c = cand.get(b.caseId)
    if (!complete(b) || !complete(c)) {
      skipped.push(b.caseId)
      continue
    }
    n++
    bKm += b.km
    cKm += c.km
    bEdge += b.edgeKm
    cEdge += c.edgeKm
    bDed += b.dedicatedKm
    cDed += c.dedicatedKm
    bInfra += b.bikeInfraKm
    cInfra += c.bikeInfraKm
    const extra = b.km > 0 ? ((c.km - b.km) / b.km) * 100 : 0
    if (extra > maxCaseExtraPct) {
      maxCaseExtraPct = extra
      maxCaseId = b.caseId
    }
  }
  const pct = (a: number, d: number) => (d > 0 ? (a / d) * 100 : 0)
  return {
    cases: n,
    skipped,
    baselineKm: bKm,
    candidateKm: cKm,
    extraDistancePct: bKm > 0 ? ((cKm - bKm) / bKm) * 100 : 0,
    maxCaseExtraPct: n > 0 ? maxCaseExtraPct : 0,
    maxCaseId,
    baselineDedicatedPct: pct(bDed, bEdge),
    candidateDedicatedPct: pct(cDed, cEdge),
    baselineBikeInfraPct: pct(bInfra, bEdge),
    candidateBikeInfraPct: pct(cInfra, cEdge),
  }
}

export const MAX_EXTRA_DISTANCE_PCT = 10
/** At least this many golden cases must be comparable, or the verdict means nothing. */
export const MIN_COMPARED_CASES = 8

/**
 * Acceptance for a shipped profile: dedicated-infrastructure share strictly rises vs the
 * baseline, with at most MAX_EXTRA_DISTANCE_PCT extra distance over the set.
 */
export function profileVerdict(c: ProfileComparison): { ok: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (c.cases < MIN_COMPARED_CASES) reasons.push(`only ${c.cases} comparable cases (need ${MIN_COMPARED_CASES})`)
  if (!(c.candidateDedicatedPct > c.baselineDedicatedPct)) {
    reasons.push(`dedicated share did not rise (${c.baselineDedicatedPct.toFixed(1)}% → ${c.candidateDedicatedPct.toFixed(1)}%)`)
  }
  if (c.extraDistancePct > MAX_EXTRA_DISTANCE_PCT) {
    reasons.push(`extra distance ${c.extraDistancePct.toFixed(1)}% > ${MAX_EXTRA_DISTANCE_PCT}%`)
  }
  return { ok: reasons.length === 0, reasons }
}

export function formatComparison(id: string, c: ProfileComparison): string {
  const f = (v: number) => v.toFixed(1).padStart(5)
  return (
    `${id.padEnd(14)} dedicated ${f(c.baselineDedicatedPct)}% → ${f(c.candidateDedicatedPct)}%` +
    ` · bike infra ${f(c.baselineBikeInfraPct)}% → ${f(c.candidateBikeInfraPct)}%` +
    ` · distance ${c.baselineKm.toFixed(2)} → ${c.candidateKm.toFixed(2)} km (${c.extraDistancePct >= 0 ? '+' : ''}${c.extraDistancePct.toFixed(1)}%,` +
    ` worst ${c.maxCaseExtraPct.toFixed(1)}% ${c.maxCaseId ?? '—'}) · n=${c.cases}`
  )
}
