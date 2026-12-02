/**
 * Overlay ↔ router consistency gate (`npm run verify:overlay [bike-overlay.pmtiles]`).
 *
 * Reads the overlay archive's max-zoom (z14) tiles, clips each tile's `bike` lines to the
 * tile square and stitches the pieces back into one feature per (way, class, side). A seeded
 * sample of each class (src/lib/overlayCheck.ts SAMPLE_PER_CLASS, all when fewer) is
 * map-matched on the local Valhalla (`/trace_attributes`, `map_snap`, bicycle costing) in its
 * drawn direction (a left-side facility is ridden against the way; both directions are tried
 * for one-sided features and the better one kept), and the router's `classifyEdge` class of
 * the matched edges is compared with the drawn class, length-weighted. Fails when the overlay
 * draws `dedicated`/`lane`/`shared_path` where the router's class is lower on more than 2% of sampled
 * overlay length. Known disagreements are XFAIL by way id in specs/overlay-known.json.
 *
 * Report (every mismatch: way id, tile tags, drawn vs router classes) →
 * scripts/overlay/out/report.json. VALHALLA_URL overrides http://localhost:8002;
 * OVERLAY_SAMPLE=all checks every feature. OVERLAY_OSM_PBF=<extract> (with `osmium` on PATH)
 * adds each mismatched way's OSM tags to the report and a mismatch-by-tag-pattern table. Needs the overlay build (npm run build:overlay)
 * and the routing stack (routing/build.sh + docker compose up).
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PMTiles, type RangeResponse, type Source } from 'pmtiles'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { clipLine, tilePointToLngLat, tileRange } from '../../src/lib/tileLength.ts'
import type { ExplainEdge } from '../../src/lib/explain.ts'
import type { OverlayClass, Side } from '../../src/lib/bikeTags.ts'
import type { LngLat } from '../../src/lib/region.ts'
import {
  buildOverlayTraceRequest,
  featureResult,
  lineKm,
  lowerEdgeShares,
  MAX_MISMATCH_SHARE,
  mismatchBreakdown,
  parseOplWay,
  tagPattern,
  mergeScores,
  MIN_FEATURE_KM,
  SAMPLE_PER_CLASS,
  SAMPLE_SEED,
  sampleByClass,
  scoreEdges,
  stitch,
  traceDirections,
  verdict,
  wayIdFromTileId,
  type EdgeScore,
  type KnownMismatch,
  type OverlayFeature,
} from '../../src/lib/overlayCheck.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const path = process.argv[2] ?? resolve(root, 'public/bike-overlay.pmtiles')
const URL_BASE = process.env.VALHALLA_URL ?? 'http://localhost:8002'
const SAMPLE = process.env.OVERLAY_SAMPLE === 'all' ? Infinity : SAMPLE_PER_CLASS

const known: KnownMismatch[] = (
  JSON.parse(readFileSync(resolve(root, 'specs/overlay-known.json'), 'utf8')) as { knownMismatches: KnownMismatch[] }
).knownMismatches
const knownMap = new Map(known.map((k) => [k.wayId, k.reason]))

// --- 1. Overlay features from the z14 tiles -------------------------------------------
const fh = await open(path, 'r')
const source: Source = {
  getKey: () => path,
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await fh.read(buf, 0, length, offset)
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) }
  },
}
const archive = new PMTiles(source)
const header = await archive.getHeader()
const z = header.maxZoom
const range = tileRange(z, [header.minLon, header.minLat, header.maxLon, header.maxLat])
const groups = new Map<string, { wayId: number | null; class: OverlayClass; side: Side; props: Record<string, string>; pieces: LngLat[][] }>()
let missingIds = 0
for (let x = range.minX; x <= range.maxX; x++) {
  for (let y = range.minY; y <= range.maxY; y++) {
    const resp = await archive.getZxy(z, x, y)
    if (!resp) continue
    const layer = new VectorTile(new Pbf(new Uint8Array(resp.data))).layers.bike
    if (!layer) continue
    for (let i = 0; i < layer.length; i++) {
      const tf = layer.feature(i)
      if (tf.type !== 2) continue
      const props = Object.fromEntries(Object.entries(tf.properties).map(([k, v]) => [k, String(v)]))
      const cls = props.class as OverlayClass
      const side = props.side as Side
      const wayId = wayIdFromTileId(tf.id)
      if (wayId === null) missingIds++
      const key = `${wayId ?? `t${z}/${x}/${y}#${i}`}|${cls}|${side}`
      const g = groups.get(key) ?? { wayId, class: cls, side, props, pieces: [] }
      for (const line of tf.loadGeometry()) {
        for (const piece of clipLine(line, 0, tf.extent)) g.pieces.push(piece.map((p) => tilePointToLngLat(z, x, y, tf.extent, p)))
      }
      groups.set(key, g)
    }
  }
}
await fh.close()
const features: OverlayFeature[] = [...groups.entries()].map(([key, g]) => {
  const lines = stitch(g.pieces)
  return { key, wayId: g.wayId, class: g.class, side: g.side, props: g.props, lines, km: lines.reduce((s, l) => s + lineKm(l), 0) }
})
const eligible = features.filter((f) => f.km >= MIN_FEATURE_KM)
const sample = sampleByClass(eligible, SAMPLE, SAMPLE_SEED)
console.log(
  `overlay: ${features.length} features (z${z}), ${eligible.length} ≥ ${MIN_FEATURE_KM * 1000} m, sampled ${sample.length}` +
    (missingIds ? `, ${missingIds} tile features without a way id` : ''),
)
if (sample.length === 0) {
  console.error('no overlay features to check')
  process.exit(1)
}

// --- 2. Map-match each sampled feature under bicycle costing ---------------------------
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

async function trace(line: LngLat[]): Promise<{ edges: ExplainEdge[] | null; error?: string }> {
  const res = await fetch(`${URL_BASE}/trace_attributes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildOverlayTraceRequest(line)),
  })
  const text = await res.text()
  try {
    const j = JSON.parse(text) as { edges?: ExplainEdge[]; error?: string }
    if (!res.ok || !Array.isArray(j.edges)) return { edges: null, error: j.error ?? `HTTP ${res.status}` }
    return { edges: j.edges }
  } catch {
    return { edges: null, error: text.slice(0, 200) }
  }
}

await waitForService()
const results = []
for (const f of sample) {
  const tries: { direction: 'forward' | 'reverse'; score: EdgeScore | null; error?: string }[] = []
  for (const direction of traceDirections(f.side)) {
    const scores: EdgeScore[] = []
    const errors: string[] = []
    for (const line of f.lines) {
      if (lineKm(line) < MIN_FEATURE_KM) continue
      const { edges, error } = await trace(direction === 'forward' ? line : [...line].reverse())
      if (edges) scores.push(scoreEdges(f.class, f.wayId, edges))
      else errors.push(error ?? 'no edges')
    }
    const score = scores.length ? mergeScores(scores) : null
    tries.push({ direction, score, error: errors.join('; ') || undefined })
    if (score && score.comparedKm > 0 && score.lowerKm === 0) break // agrees; no need for the other direction
  }
  results.push(featureResult(f, tries, knownMap))
}

// --- 3. Verdict + report --------------------------------------------------------------
const v = verdict(results, known)
const mismatches = results.filter((r) => r.mismatchKm > 0).sort((a, b) => b.mismatchKm - a.mismatchKm)

// OSM tags of the mismatched ways, from the pinned extract (diagnosis only).
const pbf = process.env.OVERLAY_OSM_PBF
const ids = [...new Set(mismatches.map((r) => r.wayId).filter((id): id is number => id !== null))]
if (pbf && ids.length) {
  try {
    const opl = execFileSync('osmium', ['getid', pbf, ...ids.map((id) => `w${id}`), '-f', 'opl', '-o', '-'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    const tagsById = new Map<number, Record<string, string>>()
    for (const line of opl.split('\n')) {
      const w = parseOplWay(line)
      if (w) tagsById.set(w[0], w[1])
    }
    for (const r of mismatches) if (r.wayId !== null && tagsById.has(r.wayId)) r.osmTags = tagsById.get(r.wayId)
    console.log(`OSM tags found for ${tagsById.size}/${ids.length} mismatched ways`)
  } catch (err) {
    console.log(`OSM tag lookup skipped: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`)
  }
}
const table = (title: string, rows: [string, number][]) => {
  if (!rows.length) return
  console.log(title)
  for (const [k, km] of rows.slice(0, 12)) console.log(`  ${km.toFixed(2).padStart(7)} km  ${k}`)
}
table('mismatch km by router edge (attributes → class):', mismatchBreakdown(results, lowerEdgeShares))
table(
  'mismatch km by OSM tag pattern:',
  mismatchBreakdown(results, (r) => ({ [`${r.class}/${r.side} ← ${r.osmTags ? tagPattern(r.osmTags) : '(tags unavailable)'}`]: r.mismatchKm })),
)
for (const [cls, c] of Object.entries(v.byClass)) {
  console.log(
    `  ${cls.padEnd(9)} ${String(c.features).padStart(4)} features ${c.km.toFixed(1).padStart(6)} km  agreement ${c.agreementPct.toFixed(1)}%` +
      `  (mismatch ${c.mismatchKm.toFixed(2)} km, xfail ${c.xfailKm.toFixed(2)} km)`,
  )
}
for (const r of mismatches.slice(0, 25)) {
  const router = Object.entries(r.routerKm).map(([k, km]) => `${k} ${Number(km ?? 0).toFixed(3)}`).join(', ') || r.error
  console.log(
    `  ${r.xfail ? 'XFAIL' : 'MISMATCH'} way ${r.wayId ?? '?'} drawn ${r.class}/${r.side} ${(r.km * 1000).toFixed(0)} m` +
      ` → router [${router}]${r.sameWay ? '' : ' (way not matched)'} ${r.props['name:he'] ?? r.props.name ?? ''}`,
  )
}
if (mismatches.length > 25) console.log(`  … ${mismatches.length - 25} more in the report`)
if (v.staleXfail.length) console.log(`  stale XFAIL (now agree): ${v.staleXfail.join(', ')}`)
console.log(
  `overlay ↔ router agreement ${v.agreementPct.toFixed(2)}% of ${v.sampledKm.toFixed(1)} km sampled; ` +
    `mismatch ${(100 * v.mismatchShare).toFixed(2)}% (limit ${(100 * MAX_MISMATCH_SHARE).toFixed(0)}%), xfail ${v.xfailKm.toFixed(2)} km → ${v.pass ? 'PASS' : 'FAIL'}`,
)

const outDir = resolve(root, 'scripts/overlay/out')
mkdirSync(outDir, { recursive: true })
writeFileSync(
  resolve(outDir, 'report.json'),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      valhalla: URL_BASE,
      overlay: path,
      zoom: z,
      seed: SAMPLE_SEED,
      samplePerClass: Number.isFinite(SAMPLE) ? SAMPLE : 'all',
      features: features.length,
      sampled: sample.length,
      missingIds,
      verdict: v,
      byRouterEdge: mismatchBreakdown(results, lowerEdgeShares),
      byTagPattern: mismatchBreakdown(results, (r) => ({ [r.osmTags ? tagPattern(r.osmTags) : '(tags unavailable)']: r.mismatchKm })),
      mismatches,
    },
    null,
    2,
  ),
)
process.exit(v.pass ? 0 : 1)
