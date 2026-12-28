/**
 * Route-quality ratchet: the golden set's live numbers for the active rider profile may
 * only move forward. `specs/route-baseline.json` records the last accepted numbers;
 * `npm run verify:routes` fails when a change makes them worse beyond measurement noise,
 * and prints a ready-to-commit baseline when they improve (the change that improved them
 * commits the new baseline, so the bar rises with every gain).
 *
 * This is the factory's scalar keep-or-discard signal for routing work: pass/fail gates
 * stop illegal routes, the ratchet stops silent quality regressions.
 */
import type { ProfileComparison } from './profile.ts'

export interface RouteBaseline {
  /** Profile the numbers were measured with (ACTIVE_PROFILE.id). Informational: a new
   *  profile must beat the old one's numbers, so a profile change stays comparable. */
  profileId: string
  /** Extract the graph was built from (EXTRACT_DATE, YYMMDD). */
  extractDate: string
  /** Number of compared bicycle cases. A different count means a different set. */
  cases: number
  /** Distance-weighted share of attributed edges classified `dedicated`, %. */
  dedicatedPct: number
  /** Share classified `dedicated` or `lane`, %. */
  bikeInfraPct: number
  /** Total route length over the compared cases, km. */
  km: number
  /** Where the numbers came from (CI run URL or date). */
  source: string
}

/** Noise allowance. Shares in percentage points; distance as % of the baseline. */
export const RATCHET_TOLERANCE = { sharePp: 0.5, distancePct: 2 } as const

export type RatchetStatus = 'regressed' | 'held' | 'improved' | 'not-comparable'

export interface RatchetVerdict {
  status: RatchetStatus
  /** Fails the gate only on `regressed`. */
  ok: boolean
  reasons: string[]
  /** Numbers to commit as the new baseline (on `improved` or `not-comparable`). */
  proposed: RouteBaseline
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d

export function proposeBaseline(c: ProfileComparison, profileId: string, extractDate: string, source: string): RouteBaseline {
  return {
    profileId,
    extractDate,
    cases: c.cases,
    dedicatedPct: round(c.candidateDedicatedPct, 1),
    bikeInfraPct: round(c.candidateBikeInfraPct, 1),
    km: round(c.candidateKm, 2),
    source,
  }
}

/**
 * Compare the active profile's run with the committed baseline. A changed extract or case
 * count is not comparable (different graph or different question): it never fails here,
 * it reports, and the change that causes it re-records the baseline, which the judge guard
 * checks. A changed profile IS comparable: the new profile has to beat the old numbers.
 */
export function ratchetVerdict(
  baseline: RouteBaseline,
  c: ProfileComparison,
  ctx: { profileId: string; extractDate: string; source: string },
): RatchetVerdict {
  const proposed = proposeBaseline(c, ctx.profileId, ctx.extractDate, ctx.source)
  const mismatch: string[] = []
  if (baseline.extractDate !== ctx.extractDate) mismatch.push(`extract ${baseline.extractDate} → ${ctx.extractDate}`)
  if (baseline.cases !== c.cases) mismatch.push(`cases ${baseline.cases} → ${c.cases}`)
  if (mismatch.length) return { status: 'not-comparable', ok: true, reasons: mismatch, proposed }

  const t = RATCHET_TOLERANCE
  const reasons: string[] = []
  const ded = c.candidateDedicatedPct - baseline.dedicatedPct
  const infra = c.candidateBikeInfraPct - baseline.bikeInfraPct
  const distPct = baseline.km > 0 ? ((c.candidateKm - baseline.km) / baseline.km) * 100 : 0
  if (ded < -t.sharePp) reasons.push(`dedicated ${baseline.dedicatedPct.toFixed(1)}% → ${c.candidateDedicatedPct.toFixed(1)}%`)
  if (infra < -t.sharePp) reasons.push(`bike infra ${baseline.bikeInfraPct.toFixed(1)}% → ${c.candidateBikeInfraPct.toFixed(1)}%`)
  if (distPct > t.distancePct) reasons.push(`distance ${baseline.km.toFixed(2)} → ${c.candidateKm.toFixed(2)} km (+${distPct.toFixed(1)}%)`)
  if (reasons.length) return { status: 'regressed', ok: false, reasons, proposed }

  // Improved = a share rose past the noise band without paying more than the noise in distance.
  const gains: string[] = []
  if (ded > t.sharePp) gains.push(`dedicated +${ded.toFixed(1)} pp`)
  if (infra > t.sharePp) gains.push(`bike infra +${infra.toFixed(1)} pp`)
  if (distPct < -t.distancePct) gains.push(`distance ${distPct.toFixed(1)}%`)
  return gains.length
    ? { status: 'improved', ok: true, reasons: gains, proposed }
    : { status: 'held', ok: true, reasons: [], proposed }
}

/** Shape check for the committed file; throws with the offending field. */
export function parseBaseline(json: unknown): RouteBaseline {
  if (!json || typeof json !== 'object') throw new Error('route baseline: not an object')
  const o = json as Record<string, unknown>
  for (const k of ['profileId', 'extractDate', 'source'] as const) {
    if (typeof o[k] !== 'string') throw new Error(`route baseline: ${k} must be a string`)
  }
  for (const k of ['cases', 'dedicatedPct', 'bikeInfraPct', 'km'] as const) {
    if (typeof o[k] !== 'number' || !Number.isFinite(o[k])) throw new Error(`route baseline: ${k} must be a finite number`)
  }
  return o as unknown as RouteBaseline
}
