/**
 * Golden-route gate (`npm run verify:routes`).
 *
 * For every case in specs/golden-routes.json: POST /route, then POST /trace_attributes
 * (edge_walk) on the returned shape and assert the expectations via src/lib/golden.ts.
 * Shapes from a non-bicycle request are additionally re-matched under strict bicycle
 * costing, which fails on any edge a bike may not use (access, bicycle=no, motorway,
 * wrong-way one-way). Negative controls are deliberately bad requests the gate must catch.
 *
 * Needs the local stack (routing/build.sh, then docker compose up). VALHALLA_URL overrides
 * http://localhost:8002. Report → scripts/routes/out/report.json. Exit 1 on any failure.
 * Runs on Node ≥ 22.6 via type stripping (no build step).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildRouteRequest,
  buildTraceRequest,
  evaluateCase,
  negativeControlCaught,
  validateGoldenSet,
  type CaseObservation,
  type GoldenCase,
  type GoldenSet,
  type TraceEdge,
  type Violation,
} from '../../src/lib/golden.ts'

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

async function observe(c: GoldenCase): Promise<CaseObservation> {
  const costing = c.costing ?? 'bicycle'
  const route = await post('/route', buildRouteRequest(c))
  const trip = route.json.trip as
    | { status: number; summary: { length: number }; legs: { shape: string }[] }
    | undefined
  if (!route.ok || !trip || trip.status !== 0 || trip.legs.length !== 1) {
    return { routeKm: null, routeError: errText(route.json), edges: null, bikeTraversable: null }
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
    const bike = await post('/trace_attributes', buildTraceRequest(shape, 'bicycle'))
    bikeTraversable = bike.ok && Array.isArray(bike.json.edges)
    if (!bikeTraversable) bikeTraversableError = errText(bike.json)
  }
  return { routeKm: trip.summary.length, edges, bikeTraversable, bikeTraversableError }
}

interface Row {
  id: string
  kind: 'case' | 'negative-control'
  km: number | null
  pass: boolean
  violations: Violation[]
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
    const obs = await observe(c)
    const violations = evaluateCase(set, c, obs)
    rows.push({ id: c.id, kind: 'case', km: obs.routeKm, pass: violations.length === 0, violations })
  }
  for (const n of set.negativeControls) {
    const obs = await observe(n)
    const violations = evaluateCase(set, n, obs)
    rows.push({ id: n.id, kind: 'negative-control', km: obs.routeKm, pass: negativeControlCaught(n, violations), violations })
  }

  for (const r of rows) {
    const tag = r.pass ? 'PASS' : 'FAIL'
    const km = r.km === null ? '   —  ' : `${r.km.toFixed(2).padStart(5)} km`
    const what = r.kind === 'negative-control' ? (r.pass ? 'caught: ' : 'NOT caught: ') : ''
    const detail = r.violations.map((v) => `${v.kind} (${v.detail})`).join('; ')
    console.log(`${tag}  ${km}  ${r.id}${detail || what ? `  ${what}${detail}` : ''}`)
  }
  const failed = rows.filter((r) => !r.pass)
  const outDir = resolve(root, 'scripts/routes/out')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(
    resolve(outDir, 'report.json'),
    JSON.stringify({ valhalla: URL_BASE, at: new Date().toISOString(), rows }, null, 2),
  )
  console.log(`\n${rows.length - failed.length}/${rows.length} passed (${set.cases.length} cases, ${set.negativeControls.length} negative controls)`)
  return failed.length ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)
