/**
 * Head-to-head vs Google Maps bike directions (`npm run bench:google`). Informational: it
 * never fails CI on the comparison itself, only on an invalid trip file or no Valhalla.
 *
 * For each trip in specs/google-benchmark.json: our route with the rider profile
 * (src/lib/profile.ts ACTIVE_PROFILE) and its explain() breakdown; when the trip has a
 * manual Google capture, Google's line rebuilt from its pins (src/lib/benchmark.ts) and
 * scored the same way. Prints one row per trip and the go/no-go verdict.
 * Report → scripts/routes/out/benchmark-google.json; a Markdown table goes to
 * $GITHUB_STEP_SUMMARY when set. VALHALLA_URL overrides http://localhost:8002.
 * Method and scoring rules: docs/benchmark-google.md.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  benchVerdict,
  buildRebuildRequest,
  rebuildCheck,
  scoreRoute,
  tripVerdict,
  validateBenchSet,
  type BenchSet,
  type BenchTrip,
  type RouteScore,
  type TripVerdict,
} from '../../src/lib/benchmark.ts'
import { buildExplainTraceRequest, explain } from '../../src/lib/explain.ts'
import { buildRouteRequest } from '../../src/lib/golden.ts'
import { ACTIVE_PROFILE, toCostingOptions } from '../../src/lib/profile.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const URL_BASE = process.env.VALHALLA_URL ?? 'http://localhost:8002'

async function post(path: string, body: unknown): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  const res = await fetch(`${URL_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  try {
    return { ok: res.ok, json: JSON.parse(text) as Record<string, unknown> }
  } catch {
    return { ok: false, json: { error: text.slice(0, 300) } }
  }
}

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

type Trip = { status: number; summary: { length: number }; legs: { shape: string }[] }

/** /route → explain() on the route's own edges. Multi-leg trips (rebuilds) are explained per leg. */
async function routeAndScore(body: unknown): Promise<{ score?: RouteScore; error?: string }> {
  const r = await post('/route', body)
  const trip = r.json.trip as Trip | undefined
  if (!r.ok || !trip || trip.status !== 0) return { error: String(r.json.error ?? 'no route') }
  const totals: RouteScore = { km: trip.summary.length, edgeKm: 0, dedicatedKm: 0, bikeInfraKm: 0, busyKm: 0, unknownKm: 0 }
  for (const leg of trip.legs) {
    try {
      const s = scoreRoute(0, explain((await post('/trace_attributes', buildExplainTraceRequest(leg.shape))).json))
      for (const k of ['edgeKm', 'dedicatedKm', 'bikeInfraKm', 'busyKm', 'unknownKm'] as const) totals[k] += s[k]
    } catch (err) {
      return { error: `explain failed: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  return { score: totals }
}

interface Row {
  id: string
  ours?: RouteScore
  oursError?: string
  google?: RouteScore & { reportedKm: number; gapPct: number }
  googleStatus: 'not captured' | 'scored' | 'rebuild off' | 'rebuild failed'
  googleError?: string
  verdict?: TripVerdict
}

const pct = (s: RouteScore | undefined) => (s && s.edgeKm > 0 ? `${((s.bikeInfraKm / s.edgeKm) * 100).toFixed(0)}%` : '—')
const km = (v: number | undefined) => (v === undefined ? '—' : v.toFixed(2))

async function runTrip(t: BenchTrip, options: ReturnType<typeof toCostingOptions>): Promise<Row> {
  const oursReq = buildRouteRequest({ id: t.id, from: t.from, to: t.to, maxKm: Infinity, costingOptions: { ...options } })
  const ours = await routeAndScore(oursReq)
  const row: Row = { id: t.id, ours: ours.score, oursError: ours.error, googleStatus: 'not captured' }
  if (!t.google) return row
  const g = await routeAndScore(buildRebuildRequest(t.from.lngLat, t.google.via, t.to.lngLat))
  if (!g.score) return { ...row, googleStatus: 'rebuild failed', googleError: g.error }
  const check = rebuildCheck(g.score.km, t.google.reportedKm)
  row.google = { ...g.score, reportedKm: t.google.reportedKm, gapPct: check.gapPct }
  if (!check.ok) return { ...row, googleStatus: 'rebuild off' }
  row.googleStatus = 'scored'
  if (row.ours) row.verdict = tripVerdict(row.ours, g.score)
  return row
}

async function main(): Promise<number> {
  const set = JSON.parse(readFileSync(resolve(root, 'specs/google-benchmark.json'), 'utf8')) as BenchSet
  const problems = validateBenchSet(set)
  if (problems.length) {
    console.error('google-benchmark.json is invalid:\n  ' + problems.join('\n  '))
    return 1
  }
  await waitForService()
  const options = toCostingOptions(ACTIVE_PROFILE.prefs)
  const rows: Row[] = []
  for (const t of set.trips) rows.push(await runTrip(t, options))

  const lines = [
    '| trip | ours km | ours bike infra | ours busy km | Google km (rebuilt / shown) | Google bike infra | Google busy km | result |',
    '|---|---|---|---|---|---|---|---|',
  ]
  for (const r of rows) {
    const g = r.google
    const gKm = g ? `${km(g.km)} / ${km(g.reportedKm)} (${g.gapPct.toFixed(1)}%)` : '—'
    const result = r.verdict
      ? `**${r.verdict.result}**${r.verdict.reasons.length ? `: ${r.verdict.reasons.join('; ')}` : ''}`
      : r.oursError
        ? `our route failed: ${r.oursError}`
        : r.googleStatus === 'rebuild off'
          ? 'Google rebuild off by > 3%: add pins'
          : r.googleStatus === 'rebuild failed'
            ? `Google rebuild failed: ${r.googleError}`
            : r.googleStatus
    lines.push(`| ${r.id} | ${km(r.ours?.km)} | ${pct(r.ours)} | ${km(r.ours?.busyKm)} | ${gKm} | ${g ? pct(g) : '—'} | ${km(g?.busyKm)} | ${result} |`)
  }
  const verdicts = rows.flatMap((r) => (r.verdict ? [r.verdict.result] : []))
  const v = benchVerdict(verdicts, set.trips.length)
  const summary =
    `${v.scored}/${v.of} trips scored: ${v.win} win, ${v.loss} loss, ${v.tie} tie, ${v.mixed} mixed → ${v.status}` +
    (v.status === 'incomplete' ? ` (needs ≥ 15 scored; capture Google's routes per docs/benchmark-google.md)` : '')
  const header = `Head-to-head vs Google Maps bike directions, profile ${ACTIVE_PROFILE.id} (${JSON.stringify(options)})`
  console.log(`${header}\n\n${lines.join('\n')}\n\n${summary}`)

  const outDir = resolve(root, 'scripts/routes/out')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(
    resolve(outDir, 'benchmark-google.json'),
    JSON.stringify({ valhalla: URL_BASE, at: new Date().toISOString(), profile: ACTIVE_PROFILE.id, options, rows, verdict: v }, null, 2),
  )
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## ${header}\n\n${lines.join('\n')}\n\n${summary}\n`)
  }
  return 0
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)
