/**
 * Golden-route gate (`npm run verify:routes`).
 *
 * For every case in specs/golden-routes.json: POST /route, then POST /trace_attributes
 * (edge_walk) on the returned shape and assert the expectations via src/lib/golden.ts.
 * Shapes from a non-bicycle request are additionally map-matched under bicycle costing; a
 * failed match or ways the bicycle match will not use (access, bicycle=no, motorway) count
 * as not bike-traversable (edge_walk does not enforce access; see src/lib/golden.ts).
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
import { buildExplainTraceRequest, explain } from '../../src/lib/explain.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const URL_BASE = process.env.VALHALLA_URL ?? 'http://localhost:8002'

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
async function explainLine(shape: string): Promise<string> {
  try {
    const x = explain((await post('/trace_attributes', buildExplainTraceRequest(shape))).json)
    const sum = x.infra.reduce((s, r) => s + r.pct, 0)
    return `${x.infra.map((r) => `${r.key} ${r.pct.toFixed(1)}%`).join(' · ')} (Σ ${sum.toFixed(2)}%)`
  } catch (err) {
    return `explain failed: ${err instanceof Error ? err.message : String(err)}`
  }
}

async function observe(c: GoldenCase): Promise<{ obs: CaseObservation; streets: string[]; explain?: string }> {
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
  return {
    obs: { routeKm: trip.summary.length, edges, bikeTraversable, bikeTraversableError },
    streets: topStreetNames(edges),
    explain: costing === 'bicycle' ? await explainLine(shape) : undefined,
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

  const rows: Row[] = []
  for (const c of set.cases) {
    const { obs, streets, explain: explainSummary } = await observe(c)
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
  const failed = rows.filter((r) => !r.pass)
  const outDir = resolve(root, 'scripts/routes/out')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(
    resolve(outDir, 'report.json'),
    JSON.stringify({ valhalla: URL_BASE, at: new Date().toISOString(), rows }, null, 2),
  )
  const xfail = rows.filter((r) => r.tag === 'XFAIL').length
  console.log(
    `\n${rows.length - failed.length}/${rows.length} passed${xfail ? ` (${xfail} as known findings)` : ''} (${set.cases.length} cases, ${set.negativeControls.length} negative controls)`,
  )
  return failed.length ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)
