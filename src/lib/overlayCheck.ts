/**
 * Overlay ↔ router consistency (`npm run verify:overlay`, scripts/overlay/verify-overlay.ts).
 *
 * Design rule from bikeTags.ts: the map never draws a class the router does not count. The
 * gate checks it on the live graph: sampled overlay features are map-matched under bicycle
 * costing (`/trace_attributes`, `map_snap`) and the router's `classifyEdge` class of the
 * matched edges is compared with the drawn class, length-weighted. A drawn `lane` or
 * `dedicated` where the router's class ranks lower is a mismatch; the gate fails when
 * mismatched length exceeds `MAX_MISMATCH_SHARE` of the sampled overlay length.
 *
 * Pure logic only (stitching tile pieces into ways, seeded sampling, scoring); the script
 * does the I/O.
 */
import { classifyEdge, type ExplainEdge, type InfraClass } from './explain.ts'
import { haversineKm } from './golden.ts'
import type { LngLat } from './region.ts'
import type { OverlayClass, Side } from './bikeTags.ts'

/** Fail above this share of sampled overlay length drawn higher than the router's class. */
export const MAX_MISMATCH_SHARE = 0.02
/** Features sampled per overlay class (all when a class has fewer). */
export const SAMPLE_PER_CLASS = 400
export const SAMPLE_SEED = 20261127
/** Shorter stitched features are skipped: a map match on a few metres is noise. */
export const MIN_FEATURE_KM = 0.015

/** Rank of a router class against the overlay classes; higher = more bike infrastructure. */
export function infraRank(c: InfraClass): number {
  // shared_path is car-free but shared with pedestrians: below paint for the overlay check
  // (an overlay line drawn as dedicated/lane over a shared path is a mismatch), above quiet.
  switch (c) {
    case 'dedicated':
      return 3
    case 'lane':
      return 2
    case 'shared_path':
      return 1
    default:
      return 0
  }
}

/** Planetiler (feature_source_id_multiplier 10): tile feature id = way id × 10 + 2 for ways. */
export function wayIdFromTileId(id: number | undefined): number | null {
  if (id === undefined || !Number.isFinite(id) || id <= 0) return null
  return id % 10 === 2 ? Math.floor(id / 10) : null
}

export interface OverlayFeature {
  key: string
  wayId: number | null
  class: OverlayClass
  side: Side
  props: Record<string, string>
  /** Stitched polylines in drawn (OSM way) order; a way split by the clip may stay in parts. */
  lines: LngLat[][]
  km: number
}

export function lineKm(line: readonly LngLat[]): number {
  let km = 0
  for (let i = 1; i < line.length; i++) km += haversineKm(line[i - 1], line[i])
  return km
}

/** Tolerance for joining tile-clipped pieces: both tiles compute the boundary crossing. */
const JOIN_KM = 0.002

/**
 * Join tile-clipped pieces of one way back into polylines: a piece whose start is within
 * `JOIN_KM` of another's end continues it. Direction is never flipped (the drawn direction
 * is the OSM way direction).
 */
export function stitch(pieces: readonly LngLat[][]): LngLat[][] {
  const rest = pieces.filter((p) => p.length >= 2).map((p) => [...p])
  const out: LngLat[][] = []
  while (rest.length) {
    // Start from a piece that nothing ends into, so chains are built head first.
    let startIdx = rest.findIndex((p) => !rest.some((q) => q !== p && haversineKm(q[q.length - 1], p[0]) <= JOIN_KM))
    if (startIdx < 0) startIdx = 0
    const line = rest.splice(startIdx, 1)[0]
    for (;;) {
      const end = line[line.length - 1]
      const next = rest.findIndex((q) => haversineKm(end, q[0]) <= JOIN_KM)
      if (next < 0) break
      line.push(...rest.splice(next, 1)[0].slice(1))
    }
    out.push(line)
  }
  return out
}

/** mulberry32: small deterministic PRNG for the sample. */
export function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Up to `n` items of each class, deterministic for a seed (input order is normalised). */
export function sampleByClass<T extends { key: string; class: OverlayClass }>(items: readonly T[], n: number, seed: number): T[] {
  const out: T[] = []
  const classes = [...new Set(items.map((f) => f.class))].sort()
  for (const cls of classes) {
    const pool = items.filter((f) => f.class === cls).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const rnd = prng(seed)
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1))
      ;[pool[i], pool[j]] = [pool[j], pool[i]]
    }
    out.push(...pool.slice(0, n))
  }
  return out
}

/** The direction(s) to trace: a left-side facility is ridden against the way (right-hand traffic). */
export function traceDirections(side: Side): ('forward' | 'reverse')[] {
  return side === 'left' ? ['reverse', 'forward'] : side === 'right' ? ['forward', 'reverse'] : ['forward']
}

export interface EdgeScore {
  /** km of matched edges compared (the way's own edges when matched, else all). */
  comparedKm: number
  /** km of those edges whose router class ranks below the drawn class. */
  lowerKm: number
  /** Router classes seen on the compared edges, km each. */
  routerKm: Partial<Record<InfraClass, number>>
  /** The way's own edges were among the matched edges. */
  sameWay: boolean
  /** km per raw router edge attributes (`edgeSignature`), for diagnosing a class mismatch. */
  routerEdges: Record<string, number>
}

/** Raw Valhalla attributes behind a `classifyEdge` result, e.g. `use=footway cycle_lane=dedicated road_class=service_other`. */
export function edgeSignature(e: ExplainEdge): string {
  return `use=${e.use ?? '-'} cycle_lane=${e.cycle_lane ?? '-'} road_class=${e.road_class ?? '-'}`
}

/**
 * Score matched edges against a drawn class. Only the feature's own way is compared when the
 * match contains it (snapping pulls in a few metres of crossing streets at the ends);
 * otherwise every matched edge counts, so matching the wrong way is not silently forgiven.
 */
export function scoreEdges(drawn: OverlayClass, wayId: number | null, edges: readonly ExplainEdge[]): EdgeScore {
  const own = wayId === null ? [] : edges.filter((e) => e.way_id === wayId)
  const sameWay = own.length > 0
  const compared = sameWay ? own : edges
  const routerKm: Partial<Record<InfraClass, number>> = {}
  const routerEdges: Record<string, number> = {}
  let comparedKm = 0
  let lowerKm = 0
  for (const e of compared) {
    const km = e.length ?? 0
    const cls = classifyEdge(e)
    routerKm[cls] = (routerKm[cls] ?? 0) + km
    const sig = edgeSignature(e)
    routerEdges[sig] = (routerEdges[sig] ?? 0) + km
    comparedKm += km
    if (infraRank(cls) < infraRank(drawn)) lowerKm += km
  }
  return { comparedKm, lowerKm, routerKm, sameWay, routerEdges }
}

/** One feature traced as several stitched lines: sum the per-line scores. */
export function mergeScores(scores: readonly EdgeScore[]): EdgeScore {
  const routerKm: Partial<Record<InfraClass, number>> = {}
  const routerEdges: Record<string, number> = {}
  for (const s of scores) {
    for (const [k, v] of Object.entries(s.routerKm) as [InfraClass, number][]) routerKm[k] = (routerKm[k] ?? 0) + v
    for (const [k, v] of Object.entries(s.routerEdges)) routerEdges[k] = (routerEdges[k] ?? 0) + v
  }
  return {
    routerEdges,
    comparedKm: scores.reduce((a, s) => a + s.comparedKm, 0),
    lowerKm: scores.reduce((a, s) => a + s.lowerKm, 0),
    routerKm,
    sameWay: scores.some((s) => s.sameWay),
  }
}

export interface FeatureResult {
  key: string
  wayId: number | null
  class: OverlayClass
  side: Side
  props: Record<string, string>
  km: number
  direction: 'forward' | 'reverse' | null
  /** Share of the compared edge length the router ranks lower; 1 when nothing matched. */
  lowerShare: number
  /** Drawn km attributed to the mismatch (`lowerShare × km`). */
  mismatchKm: number
  routerKm: Partial<Record<InfraClass, number>>
  routerEdges: Record<string, number>
  sameWay: boolean
  /** The way's OSM tags, when the gate was given the extract (OVERLAY_OSM_PBF + osmium). */
  osmTags?: Record<string, string>
  error?: string
  xfail?: string
}

/** Build a result from the per-direction scores (best direction wins) or a match error. */
export function featureResult(
  f: Pick<OverlayFeature, 'key' | 'wayId' | 'class' | 'side' | 'props' | 'km'>,
  tries: readonly { direction: 'forward' | 'reverse'; score: EdgeScore | null; error?: string }[],
  xfail: ReadonlyMap<number, string>,
): FeatureResult {
  const scored = tries.filter((t) => t.score && t.score.comparedKm > 0)
  const share = (s: EdgeScore) => s.lowerKm / s.comparedKm
  const best = scored.reduce<(typeof scored)[number] | null>((b, t) => {
    if (!b) return t
    const d = share(t.score!) - share(b.score!)
    return d < 0 || (d === 0 && t.score!.sameWay && !b.score!.sameWay) ? t : b
  }, null)
  const lowerShare = best ? share(best.score!) : 1
  const base: FeatureResult = {
    key: f.key,
    wayId: f.wayId,
    class: f.class,
    side: f.side,
    props: f.props,
    km: f.km,
    direction: best?.direction ?? null,
    lowerShare,
    mismatchKm: lowerShare * f.km,
    routerKm: best?.score?.routerKm ?? {},
    routerEdges: best?.score?.routerEdges ?? {},
    sameWay: best?.score?.sameWay ?? false,
  }
  if (!best) base.error = tries.map((t) => t.error).filter(Boolean).join('; ') || 'no edges matched'
  const why = f.wayId !== null ? xfail.get(f.wayId) : undefined
  if (why && base.mismatchKm > 0) base.xfail = why
  return base
}

export interface KnownMismatch {
  wayId: number
  reason: string
}

export interface ClassSummary {
  features: number
  km: number
  mismatchKm: number
  xfailKm: number
  agreementPct: number
}

export interface OverlayVerdict {
  pass: boolean
  sampledKm: number
  mismatchKm: number
  xfailKm: number
  mismatchShare: number
  agreementPct: number
  byClass: Record<string, ClassSummary>
  /** XFAIL way ids that were sampled and now agree (candidates to drop from the list). */
  staleXfail: number[]
}

export function verdict(results: readonly FeatureResult[], known: readonly KnownMismatch[], maxShare = MAX_MISMATCH_SHARE): OverlayVerdict {
  const byClass: Record<string, ClassSummary> = {}
  let sampledKm = 0
  let mismatchKm = 0
  let xfailKm = 0
  for (const r of results) {
    const c = (byClass[r.class] ??= { features: 0, km: 0, mismatchKm: 0, xfailKm: 0, agreementPct: 100 })
    c.features++
    c.km += r.km
    sampledKm += r.km
    if (r.xfail) {
      c.xfailKm += r.mismatchKm
      xfailKm += r.mismatchKm
    } else {
      c.mismatchKm += r.mismatchKm
      mismatchKm += r.mismatchKm
    }
  }
  for (const c of Object.values(byClass)) c.agreementPct = c.km > 0 ? (100 * (c.km - c.mismatchKm - c.xfailKm)) / c.km : 100
  const sampledIds = new Set(results.filter((r) => r.mismatchKm === 0).map((r) => r.wayId))
  const mismatchedIds = new Set(results.filter((r) => r.mismatchKm > 0).map((r) => r.wayId))
  const staleXfail = known.map((k) => k.wayId).filter((id) => sampledIds.has(id) && !mismatchedIds.has(id))
  const mismatchShare = sampledKm > 0 ? mismatchKm / sampledKm : 0
  return {
    pass: sampledKm > 0 && mismatchShare <= maxShare,
    sampledKm,
    mismatchKm,
    xfailKm,
    mismatchShare,
    agreementPct: sampledKm > 0 ? (100 * (sampledKm - mismatchKm - xfailKm)) / sampledKm : 0,
    byClass,
    staleXfail,
  }
}

/** `/trace_attributes` body: bicycle map-match of one drawn line. */
export function buildOverlayTraceRequest(line: readonly LngLat[]) {
  return {
    shape: line.map(([lon, lat]) => ({ lon, lat })),
    shape_match: 'map_snap',
    costing: 'bicycle',
    units: 'kilometers',
    filters: {
      attributes: ['edge.way_id', 'edge.use', 'edge.road_class', 'edge.cycle_lane', 'edge.length'],
      action: 'include',
    },
  }
}

/**
 * Mismatched km grouped by a key (a router edge signature, an OSM tag pattern), largest
 * first: the diagnosis printed after a failing run.
 */
export function mismatchBreakdown(results: readonly FeatureResult[], keysOf: (r: FeatureResult) => Record<string, number>): [string, number][] {
  const acc: Record<string, number> = {}
  for (const r of results) {
    if (r.mismatchKm <= 0 || r.xfail) continue
    for (const [k, w] of Object.entries(keysOf(r))) acc[k] = (acc[k] ?? 0) + w
  }
  return Object.entries(acc).sort((a, b) => b[1] - a[1])
}

/** The lower-ranked router edges of a mismatch, km each, scaled to the drawn length. */
export function lowerEdgeShares(r: FeatureResult): Record<string, number> {
  const total = Object.values(r.routerEdges).reduce((a, b) => a + b, 0)
  if (total <= 0) return { [r.error ? 'unmatched' : 'no edges']: r.mismatchKm }
  const out: Record<string, number> = {}
  for (const [sig, km] of Object.entries(r.routerEdges)) {
    const cls = classifyEdge(parseSignature(sig))
    if (infraRank(cls) < infraRank(r.class)) out[`${sig} → ${cls}`] = (km / total) * r.km
  }
  return out
}

function parseSignature(sig: string): ExplainEdge {
  const m = Object.fromEntries(sig.split(' ').map((kv) => kv.split('=') as [string, string]))
  const v = (k: string) => (m[k] && m[k] !== '-' ? m[k] : undefined)
  return { use: v('use'), cycle_lane: v('cycle_lane'), road_class: v('road_class') }
}

/** Bike-relevant OSM tags of a way, as one pattern string (missing keys omitted). */
export const PATTERN_KEYS = ['highway', 'bicycle', 'foot', 'segregated', 'footway', 'cycleway', 'oneway', 'oneway:bicycle'] as const
export function tagPattern(tags: Readonly<Record<string, string>>): string {
  return PATTERN_KEYS.filter((k) => tags[k] !== undefined).map((k) => `${k}=${tags[k]}`).join(' ') || '(no tags)'
}

/** One `osmium cat -f opl` line → [way id, tags]; null for non-way lines. */
export function parseOplWay(line: string): [number, Record<string, string>] | null {
  const m = /^w(\d+)\s/.exec(line)
  if (!m) return null
  const t = line.split(' ').find((f) => f.startsWith('T'))
  const tags: Record<string, string> = {}
  if (t && t.length > 1) {
    for (const kv of t.slice(1).split(',')) {
      const i = kv.indexOf('=')
      if (i > 0) tags[unescapeOpl(kv.slice(0, i))] = unescapeOpl(kv.slice(i + 1))
    }
  }
  return [Number(m[1]), tags]
}

/** OPL escapes `%`, space, `,`, `=`, `@` and non-ASCII as `%<hex>%`. */
function unescapeOpl(s: string): string {
  return s.replace(/%([0-9a-fA-F]+)%/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
}
