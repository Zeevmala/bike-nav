/**
 * Golden-route gate (`npm run verify:routes`).
 *
 * For every case in specs/golden-routes.json: POST /route, then POST /trace_attributes
 * (edge_walk) on the returned shape and assert the expectations via src/lib/golden.ts.
 * Shapes from a non-bicycle request are additionally map-matched under bicycle costing; a
 * failed match or ways the bicycle match will not use (access, bicycle=no, motorway) count
 * as not bike-traversable (edge_walk does not enforce access; see src/lib/golden.ts).
 * Bicycle cases are routed with the app's rider profile (src/lib/profile.ts ACTIVE_PROFILE;
 * a case's own costingOptions win). The profile must also beat Valhalla's default bicycle
 * costing on the set (more distance on dedicated infrastructure, ≤ 10% extra distance);
 * PROFILE_SWEEP candidates are measured too and printed as tuning evidence.
 * Ratchet: the profile's numbers must not fall below specs/route-baseline.json beyond noise
 * (src/lib/ratchet.ts); an improvement prints the baseline to commit with the change.
 * Negative controls are deliberately bad requests the gate must catch. Cases with listed
 * knownFailures report XFAIL (quality findings only; legality violations always fail).
 *
 * Needs the local stack (routing/build.sh, then docker compose up). VALHALLA_URL overrides
 * http://localhost:8002. Report → scripts/routes/out/report.json. Exit 1 on any failure.
 * Runs on Node ≥ 22.6 via type stripping (no build step).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assessBikeRematch,
  buildRouteRequest,
  classifyCase,
  buildTraceRequest,
  evaluateCase,
  negativeControlCaught,
  topStreetNames,
  validateGoldenSet,
  type CaseObservation,
  type GoldenCase,
  type GoldenSet,
  type TraceEdge,
  type Violation,
} from '../../src/lib/golden.ts'
import { buildExplainTraceRequest, explain, type Explanation } from '../../src/lib/explain.ts'
import {
  ACTIVE_PROFILE,
  compareRuns,
  formatComparison,
  PROFILE_SWEEP,
  profileVerdict,
  toCostingOptions,
  type BicycleCostingOptions,
  type ProfileComparison,
  type ProfileRun,
} from '../../src/lib/profile.ts'
import { parseBaseline, ratchetVerdict } from '../../src/lib/ratchet.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const URL_BASE = process.env.VALHALLA_URL ?? 'http://localhost:8002'

/** EXTRACT_DATE as the build scripts resolve it: environment first, then the shared pin. */
function extractDate(): string {
  if (process.env.EXTRACT_DATE) return process.env.EXTRACT_DATE
  const env = readFileSync(resolve(root, 'pipeline/osm-extract.env'), 'utf8')
  const m = /^EXTRACT_DATE="\$\{EXTRACT_DATE:-(\d{6})\}"/m.exec(env)
  if (!m) throw new Error('pipeline/osm-extract.env: EXTRACT_DATE pin not found')
  return m[1]
}

async function post(path: string, body: unknown): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  const res = await fetch(`${URL_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = { error: text.slice(0, 300) }
  }
  return { ok: res.ok, json }
}

const errText = (j: Record<string, unknown>) => String(j.error ?? j.error_code ?? 'unknown error')

async function waitForService(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${URL_BASE}/status`)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`Valhalla not reachable at ${URL_BASE}`)
}

/**
 * Explainable-route evidence on the live graph (informational, never fails the gate):
 * the same infrastructure breakdown the app shows, for each bicycle case.
 */
async function explainShape(shape: string): Promise<{ x: Explanation | null; line: string }> {
  try {
    const x = explain((await post('/trace_attributes', buildExplainTraceRequest(shape))).json)
    const sum = x.infra.reduce((s, r) => s + r.pct, 0)
    return { x, line: `${x.infra.map((r) => `${r.key} ${r.pct.toFixed(1)}%`).join(' · ')} (Σ ${sum.toFixed(2)}%)` }
  } catch (err) {
    return { x: null, line: `explain failed: ${err instanceof Error ? err.message : String(err)}` }
  }
}

function profileRun(caseId: string, km: number | null, x: Explanation | null): ProfileRun {
  const kmOf = (...keys: string[]) => (x ? x.infra.filter((r) => keys.includes(r.key)).reduce((s, r) => s + r.km, 0) : null)
  return {
    caseId,
    km,
    dedicatedKm: kmOf('dedicated'),
    bikeInfraKm: kmOf('dedicated', 'lane'),
    edgeKm: x ? x.infra.reduce((s, r) => s + r.km, 0) : null,
  }
}

/** A bicycle case under the given costing options (undefined = Valhalla defaults). */
function withOptions(c: GoldenCase, options: BicycleCostingOptions | undefined): GoldenCase {
  const merged = { ...(options ?? {}), ...(c.costingOptions ?? {}) }
  return { ...c, costingOptions: Object.keys(merged).length ? merged : undefined }
}

/** Route + infrastructure breakdown only (no legality checks): baseline and sweep runs. */
async function measure(c: GoldenCase): Promise<ProfileRun> {
  const route = await post('/route', buildRouteRequest(c))
  const trip = route.json.trip as { status: number; summary: { length: number }; legs: { shape: string }[] } | undefined
  if (!route.ok || !trip || trip.status !== 0 || trip.legs.length !== 1) return profileRun(c.id, null, null)
  return profileRun(c.id, trip.summary.length, (await explainShape(trip.legs[0].shape)).x)
}

async function observe(
  c: GoldenCase,
): Promise<{ obs: CaseObservation; streets: string[]; explain?: string; run?: ProfileRun }> {
  const costing = c.costing ?? 'bicycle'
  const route = await post('/route', buildRouteRequest(c))
  const trip = route.json.trip as
    | { status: number; summary: { length: number }; legs: { shape: string }[] }
    | undefined
  if (!route.ok || !trip || trip.status !== 0 || trip.legs.length !== 1) {
    return { obs: { routeKm: null, routeError: errText(route.json), edges: null, bikeTraversable: null }, streets: [] }
  }
  const shape = trip.legs[0].shape
  const attrs = await post('/trace_attributes', buildTraceRequest(shape, costing))
  const edges = attrs.ok && Array.isArray(attrs.json.edges) ? (attrs.json.edges as TraceEdge[]) : null

  let bikeTraversable: boolean
  let bikeTraversableError: string | undefined
  if (costing === 'bicycle') {
    bikeTraversable = edges !== null
    if (!bikeTraversable) bikeTraversableError = errText(attrs.json)
  } else {
    const bike = await post('/trace_attributes', buildTraceRequest(shape, 'bicycle', 'map_snap'))
    const bikeEdges = bike.ok && Array.isArray(bike.json.edges) ? (bike.json.edges as TraceEdge[]) : null
    ;({ bikeTraversable, bikeTraversableError } = assessBikeRematch(edges, {
      ok: bike.ok,
      edges: bikeEdges,
      error: bike.ok ? undefined : errText(bike.json),
    }))
  }
  const ex = costing === 'bicycle' ? await explainShape(shape) : undefined
  return {
    obs: { routeKm: trip.summary.length, edges, bikeTraversable, bikeTraversableError },
    streets: topStreetNames(edges),
    explain: ex?.line,
    run: ex ? profileRun(c.id, trip.summary.length, ex.x) : undefined,
  }
}

interface Row {
  id: string
  kind: 'case' | 'negative-control'
  km: number | null
  pass: boolean
  tag: 'PASS' | 'FAIL' | 'XFAIL'
  violations: Violation[]
  stale: string[]
  streets: string[]
  explain?: string
}

async function main(): Promise<number> {
  const set = JSON.parse(readFileSync(resolve(root, 'specs/golden-routes.json'), 'utf8')) as GoldenSet
  const problems = validateGoldenSet(set)
  if (problems.length) {
    console.error('golden-routes.json is invalid:\n  ' + problems.join('\n  '))
    return 1
  }
  await waitForService()

  const isBike = (c: GoldenCase) => (c.costing ?? 'bicycle') === 'bicycle'
  const active = toCostingOptions(ACTIVE_PROFILE.prefs)
  const rows: Row[] = []
  const activeRuns: ProfileRun[] = []
  for (const c0 of set.cases) {
    const c = isBike(c0) ? withOptions(c0, active) : c0
    const { obs, streets, explain: explainSummary, run } = await observe(c)
    if (run) activeRuns.push(run)
    const violations = evaluateCase(set, c, obs)
    const { outcome, stale } = classifyCase(c, violations)
    const tag = outcome === 'pass' ? 'PASS' : outcome === 'xfail' ? 'XFAIL' : 'FAIL'
    rows.push({ id: c.id, kind: 'case', km: obs.routeKm, pass: outcome !== 'fail', tag, violations, stale, streets, explain: explainSummary })
  }
  for (const n of set.negativeControls) {
    const { obs, streets } = await observe(n)
    const violations = evaluateCase(set, n, obs)
    const pass = negativeControlCaught(n, violations)
    rows.push({ id: n.id, kind: 'negative-control', km: obs.routeKm, pass, tag: pass ? 'PASS' : 'FAIL', violations, stale: [], streets })
  }

  for (const r of rows) {
    const km = r.km === null ? '   —  ' : `${r.km.toFixed(2).padStart(5)} km`
    const what = r.kind === 'negative-control' ? (r.pass ? 'caught: ' : 'NOT caught: ') : ''
    const detail = r.violations.map((v) => `${v.kind} (${v.detail})`).join('; ')
    console.log(`${r.tag.padEnd(5)}  ${km}  ${r.id}${detail || what ? `  ${what}${detail}` : ''}`)
    if (r.tag !== 'PASS' && r.streets.length) console.log(`         via ${r.streets.join(' · ')}`)
    if (r.explain) console.log(`         explain: ${r.explain}`)
    if (r.stale.length) console.log(`         known finding no longer occurs (remove it): ${r.stale.join(', ')}`)
  }

  // Cost profile vs Valhalla's default bicycle costing on the same bicycle cases.
  const bikeCases = set.cases.filter(isBike)
  const baseline: ProfileRun[] = []
  for (const c of bikeCases) baseline.push(await measure(withOptions(c, undefined)))
  const activeCmp = compareRuns(baseline, activeRuns)
  const verdict = profileVerdict(activeCmp)
  const sweep: { id: string; options: BicycleCostingOptions; cmp: ProfileComparison }[] = []
  for (const p of PROFILE_SWEEP) {
    const options = toCostingOptions(p.prefs)
    const runs: ProfileRun[] = []
    for (const c of bikeCases) runs.push(await measure(withOptions(c, options)))
    sweep.push({ id: p.id, options, cmp: compareRuns(baseline, runs) })
  }
  console.log(`\nCost profile vs Valhalla default bicycle costing (${bikeCases.length} bicycle cases):`)
  console.log(`  ${formatComparison(ACTIVE_PROFILE.id, activeCmp)}  ${verdict.ok ? 'ACCEPT' : `REJECT: ${verdict.reasons.join('; ')}`}`)
  console.log(`  active options: ${JSON.stringify(active)}`)
  console.log('  sweep (informational):')
  for (const s of sweep) console.log(`    ${formatComparison(s.id, s.cmp)}  ${profileVerdict(s.cmp).ok ? 'ok' : 'x'}`)
  if (activeCmp.skipped.length) console.log(`  not comparable: ${activeCmp.skipped.join(', ')}`)

  // Ratchet against the committed baseline (keep-or-discard signal for routing changes).
  const baselineFile = resolve(root, 'specs/route-baseline.json')
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : `local ${URL_BASE}`
  const ratchet = ratchetVerdict(parseBaseline(JSON.parse(readFileSync(baselineFile, 'utf8'))), activeCmp, {
    profileId: ACTIVE_PROFILE.id,
    extractDate: extractDate(),
    source: `${new Date().toISOString().slice(0, 10)} ${runUrl}`,
  })
  const ratchetLine = {
    regressed: `REGRESSED vs specs/route-baseline.json: ${ratchet.reasons.join('; ')}`,
    held: 'held (within noise of specs/route-baseline.json)',
    improved: `IMPROVED (${ratchet.reasons.join('; ')}): commit this as specs/route-baseline.json`,
    'not-comparable': `not comparable (${ratchet.reasons.join('; ')}): re-record specs/route-baseline.json`,
  }[ratchet.status]
  console.log(`\nRatchet: ${ratchetLine}`)
  if (ratchet.status === 'improved' || ratchet.status === 'not-comparable') {
    console.log(JSON.stringify(ratchet.proposed, null, 2))
  }

  const failed = rows.filter((r) => !r.pass)
  const outDir = resolve(root, 'scripts/routes/out')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(
    resolve(outDir, 'report.json'),
    JSON.stringify(
      {
        valhalla: URL_BASE,
        at: new Date().toISOString(),
        rows,
        profile: { id: ACTIVE_PROFILE.id, options: active, comparison: activeCmp, verdict, baseline, runs: activeRuns, sweep },
        ratchet,
      },
      null,
      2,
    ),
  )
  const xfail = rows.filter((r) => r.tag === 'XFAIL').length
  console.log(
    `\n${rows.length - failed.length}/${rows.length} passed${xfail ? ` (${xfail} as known findings)` : ''} (${set.cases.length} cases, ${set.negativeControls.length} negative controls)`,
  )
  if (!verdict.ok) console.log(`FAIL  cost profile ${ACTIVE_PROFILE.id}: ${verdict.reasons.join('; ')}`)
  if (!ratchet.ok) console.log(`FAIL  ratchet: ${ratchet.reasons.join('; ')}`)
  return failed.length || !verdict.ok || !ratchet.ok ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)
