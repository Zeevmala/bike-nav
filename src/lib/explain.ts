/**
 * Explainable route v0: why this line, segment by segment.
 *
 * Pure logic. The app calls Valhalla `/trace_attributes` (edge_walk, bicycle costing) on the
 * route's own shape and `/height` on the same shape, then this module classifies every edge
 * by cycling infrastructure, builds coloured segments, and summarises distance share per
 * class, surface and climb. All coordinates are GeoJSON [lng, lat].
 *
 * Valhalla vocabulary (edge fields as serialised by trace_attributes):
 *   use        "cycleway", "road", "footway", "path", "living_street", "service_road", ...
 *   cycle_lane "none" | "shared" (sharrows) | "dedicated" (painted lane) | "separated" (cycle track)
 *   road_class "motorway" … "tertiary", "unclassified", "residential", "service_other"
 *   surface    "paved_smooth" | "paved" | "paved_rough" | "compacted" | "dirt" | "gravel" | "path" | "impassable"
 * Note the naming clash: on a road, Valhalla's cycle_lane "dedicated" is a PAINTED lane; our
 * class "dedicated" means physically away from cars (a cycleway or a separated track).
 * On a car-free path (`highway=path|footway` + `bicycle=designated` → use "path"/"footway"),
 * Valhalla's cycle_lane instead says how the path is split with pedestrians: "dedicated" /
 * "separated" = a segregated bike part (our `dedicated`), "shared" = one surface shared with
 * people walking (our `shared_path`). Observed live by the overlay consistency gate 2026-11-27.
 */
import { decodePolyline } from './routing.ts'

export type InfraClass = 'dedicated' | 'lane' | 'shared_path' | 'quiet' | 'busy' | 'unknown'

/** Display order, safest first. */
export const INFRA_CLASSES: readonly InfraClass[] = ['dedicated', 'lane', 'shared_path', 'quiet', 'busy', 'unknown']

export const INFRA_LABEL_HE: Record<InfraClass, string> = {
  dedicated: 'שביל אופניים',
  lane: 'נתיב צבוע',
  shared_path: 'שביל משותף להולכי רגל',
  quiet: 'רחוב שקט',
  busy: 'כביש סואן',
  unknown: 'לא ידוע',
}

export const INFRA_COLOR: Record<InfraClass, string> = {
  dedicated: '#1a7f37',
  lane: '#0a9396',
  shared_path: '#8250df',
  quiet: '#0969da',
  busy: '#d1242f',
  unknown: '#8c959f',
}

export interface ExplainEdge {
  names?: string[]
  use?: string
  road_class?: string
  cycle_lane?: string
  surface?: string
  /** km (request units: kilometers). */
  length?: number
  begin_shape_index?: number
  end_shape_index?: number
  way_id?: number
}

export const EXPLAIN_ATTRIBUTES = [
  'shape',
  'edge.names',
  'edge.use',
  'edge.road_class',
  'edge.cycle_lane',
  'edge.surface',
  'edge.length',
  'edge.begin_shape_index',
  'edge.end_shape_index',
  'edge.way_id',
] as const

/** `/trace_attributes` body for a bicycle route's own shape. */
export function buildExplainTraceRequest(encodedPolyline: string) {
  return {
    encoded_polyline: encodedPolyline,
    // edge_walk replays the route's exact edges; the shape came from bicycle costing, so
    // legality is already established by /route (and by the golden gate's strict re-match).
    shape_match: 'edge_walk',
    costing: 'bicycle',
    units: 'kilometers',
    filters: { attributes: [...EXPLAIN_ATTRIBUTES], action: 'include' },
  }
}

/** `/height` body: elevation profile with cumulative distance along the shape. */
export function buildHeightRequest(encodedPolyline: string) {
  return { encoded_polyline: encodedPolyline, range: true, resample_distance: 30 }
}

/** Car-free uses on which Valhalla's cycle_lane describes the split with pedestrians. */
const SHARED_WITH_FOOT_USES = new Set(['path', 'footway', 'sidewalk', 'pedestrian', 'bridleway'])
const OFF_ROAD_USES = new Set(['footway', 'path', 'pedestrian', 'sidewalk', 'track', 'steps', 'bridleway', 'pedestrian_crossing'])
const QUIET_USES = new Set(['living_street', 'service_road', 'driveway', 'alley', 'parking_aisle'])
const BUSY_ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary'])
const QUIET_ROAD_CLASSES = new Set(['unclassified', 'residential', 'service_other'])

/**
 * Classify one edge. Order matters: physical separation first, then paint, then the
 * motor-traffic exposure implied by the road class. Missing data is "unknown", never
 * silently "quiet".
 */
export function classifyEdge(e: ExplainEdge): InfraClass {
  if (e.use === 'cycleway' || e.use === 'mountain_bike' || e.cycle_lane === 'separated') return 'dedicated'
  // Designated car-free path: segregated bike part vs one surface shared with pedestrians.
  if (e.use && SHARED_WITH_FOOT_USES.has(e.use)) {
    if (e.cycle_lane === 'dedicated') return 'dedicated'
    if (e.cycle_lane === 'shared') return 'shared_path'
  }
  if (e.cycle_lane === 'dedicated') return 'lane'
  // Car-free but shared with pedestrians (footways, park paths): low traffic stress.
  if (e.use && (OFF_ROAD_USES.has(e.use) || QUIET_USES.has(e.use))) return 'quiet'
  if (e.road_class && BUSY_ROAD_CLASSES.has(e.road_class)) return 'busy'
  if (e.road_class && QUIET_ROAD_CLASSES.has(e.road_class)) return 'quiet'
  return 'unknown'
}

export type SurfaceClass = 'smooth' | 'rough' | 'unpaved' | 'unknown'

export const SURFACE_LABEL_HE: Record<SurfaceClass, string> = {
  smooth: 'סלול',
  rough: 'סלול משובש',
  unpaved: 'לא סלול',
  unknown: 'לא ידוע',
}

export function classifySurface(surface: string | undefined): SurfaceClass {
  switch (surface) {
    case 'paved_smooth':
    case 'paved':
      return 'smooth'
    case 'paved_rough':
    case 'compacted':
      return 'rough'
    case 'dirt':
    case 'gravel':
    case 'path':
    case 'impassable':
      return 'unpaved'
    default:
      return 'unknown'
  }
}

export interface ShareRow<K extends string> {
  key: K
  km: number
  /** Exact share of total edge length, 0–100. */
  pct: number
  /** Whole-percent share for display; the rows sum to exactly 100 (largest remainder). */
  pctRounded: number
}

/** Distance share per key, in the given key order, keys with zero length dropped. */
export function shareBy<K extends string>(
  edges: readonly ExplainEdge[],
  keyOf: (e: ExplainEdge) => K,
  order: readonly K[],
): ShareRow<K>[] {
  const km = new Map<K, number>()
  let total = 0
  for (const e of edges) {
    const len = e.length ?? 0
    if (!(len > 0)) continue
    const k = keyOf(e)
    km.set(k, (km.get(k) ?? 0) + len)
    total += len
  }
  if (total <= 0) return []
  const rows = order
    .filter((k) => (km.get(k) ?? 0) > 0)
    .map((k) => {
      const pct = ((km.get(k) ?? 0) / total) * 100
      return { key: k, km: km.get(k) ?? 0, pct, pctRounded: Math.floor(pct) }
    })
  // Largest-remainder rounding so the displayed bar never reads 99% or 101%.
  let missing = 100 - rows.reduce((s, r) => s + r.pctRounded, 0)
  const byRemainder = [...rows].sort((a, b) => b.pct - Math.floor(b.pct) - (a.pct - Math.floor(a.pct)))
  for (const r of byRemainder) {
    if (missing <= 0) break
    r.pctRounded += 1
    missing -= 1
  }
  return rows
}

export interface ClimbSummary {
  ascentM: number
  descentM: number
  /** Steepest uphill over any ≥ GRADE_WINDOW_M stretch, in percent (0 when flat). */
  maxGradePct: number
}

/** Elevation changes smaller than this are treated as DEM noise when summing climb. */
export const CLIMB_NOISE_M = 2
export const GRADE_WINDOW_M = 100

/**
 * Climb from a Valhalla `/height` range profile: [[distance_m, height_m], ...].
 * Null heights (no DEM coverage) are skipped. Returns null with fewer than 2 valid samples.
 */
export function summarizeClimb(profile: readonly (readonly [number, number | null])[]): ClimbSummary | null {
  // Valhalla reports "no DEM data" as null (or the -32768 no-data value on some builds).
  const pts = profile.filter(
    (p): p is readonly [number, number] => Number.isFinite(p[0]) && p[1] !== null && Number.isFinite(p[1]) && p[1] > -1000,
  )
  if (pts.length < 2) return null
  let ascentM = 0
  let descentM = 0
  let ref = pts[0][1]
  for (const [, h] of pts) {
    if (h - ref >= CLIMB_NOISE_M) {
      ascentM += h - ref
      ref = h
    } else if (ref - h >= CLIMB_NOISE_M) {
      descentM += ref - h
      ref = h
    }
  }
  let maxGradePct = 0
  let j = 0
  for (let i = 0; i < pts.length; i++) {
    if (j < i) j = i
    while (j < pts.length && pts[j][0] - pts[i][0] < GRADE_WINDOW_M) j++
    if (j >= pts.length) break
    const grade = ((pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0])) * 100
    if (grade > maxGradePct) maxGradePct = grade
  }
  return { ascentM, descentM, maxGradePct }
}

export interface ExplainSegment {
  infra: InfraClass
  surface: SurfaceClass
  names: string[]
  km: number
  coordinates: [number, number][]
}

/**
 * Coloured segments: consecutive edges with the same infrastructure class are merged.
 * `shape` is the trace's own decoded shape; edge begin/end indices point into it.
 */
export function buildSegments(edges: readonly ExplainEdge[], shape: readonly [number, number][]): ExplainSegment[] {
  const segments: ExplainSegment[] = []
  for (const e of edges) {
    const b = e.begin_shape_index
    const end = e.end_shape_index
    if (b === undefined || end === undefined || b < 0 || end >= shape.length || end <= b) continue
    const coords = shape.slice(b, end + 1).map((c) => [c[0], c[1]] as [number, number])
    const infra = classifyEdge(e)
    const last = segments.at(-1)
    if (last && last.infra === infra && last.coordinates.at(-1)?.[0] === coords[0][0] && last.coordinates.at(-1)?.[1] === coords[0][1]) {
      last.coordinates.push(...coords.slice(1))
      last.km += e.length ?? 0
      for (const n of e.names ?? []) if (!last.names.includes(n)) last.names.push(n)
    } else {
      segments.push({ infra, surface: classifySurface(e.surface), names: [...(e.names ?? [])], km: e.length ?? 0, coordinates: coords })
    }
  }
  return segments
}

export interface Explanation {
  segments: ExplainSegment[]
  infra: ShareRow<InfraClass>[]
  surface: ShareRow<SurfaceClass>[]
  /** null when the elevation profile is unavailable. */
  climb: ClimbSummary | null
}

interface TraceResponse {
  edges?: ExplainEdge[]
  shape?: string
  error?: string
  error_code?: number
}

/** Combine a `/trace_attributes` response and an optional `/height` response. */
export function explain(traceBody: unknown, heightBody?: unknown): Explanation {
  const t = (traceBody ?? {}) as TraceResponse
  if (t.error || t.error_code) throw new Error(`explain: ${t.error ?? 'error'}${t.error_code ? ` (${t.error_code})` : ''}`)
  if (!Array.isArray(t.edges) || t.edges.length === 0) throw new Error('explain: trace_attributes returned no edges')
  if (typeof t.shape !== 'string') throw new Error('explain: trace_attributes returned no shape')
  const edges = t.edges
  const infra = shareBy(edges, classifyEdge, INFRA_CLASSES)
  if (infra.length === 0) throw new Error('explain: edges carry no length')
  const range = (heightBody as { range_height?: [number, number | null][] } | undefined)?.range_height
  return {
    segments: buildSegments(edges, decodePolyline(t.shape, 6)),
    infra,
    surface: shareBy(edges, (e) => classifySurface(e.surface), ['smooth', 'rough', 'unpaved', 'unknown'] as const),
    climb: Array.isArray(range) ? summarizeClimb(range) : null,
  }
}

async function postJson(url: string, body: unknown, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<unknown> {
  // text/plain keeps it a CORS "simple request" (no preflight); Valhalla parses the body as
  // JSON regardless of content type.
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(body),
    signal,
  })
  try {
    return await res.json()
  } catch {
    throw new Error(`explain: HTTP ${res.status} with a non-JSON body`)
  }
}

/**
 * Fetch and build the explanation for a route shape. Elevation is best effort: a failed
 * `/height` call yields `climb: null`; a failed `/trace_attributes` call throws.
 */
export async function fetchExplanation(
  baseUrl: string,
  encodedShape: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Explanation> {
  const base = baseUrl.replace(/\/+$/, '')
  const [trace, height] = await Promise.all([
    postJson(`${base}/trace_attributes`, buildExplainTraceRequest(encodedShape), fetchImpl, signal),
    postJson(`${base}/height`, buildHeightRequest(encodedShape), fetchImpl, signal).catch((err: unknown) => {
      if (signal?.aborted) throw err
      return undefined
    }),
  ])
  return explain(trace, height)
}

/** One-line Hebrew summary of surface and climb. */
export function formatSurfaceClimb(x: Pick<Explanation, 'surface' | 'climb'>): string {
  const surface = x.surface.map((r) => `${r.pctRounded}% ${SURFACE_LABEL_HE[r.key]}`).join(' · ')
  const climb = x.climb
    ? `טיפוס ${Math.round(x.climb.ascentM)} מ׳ · שיפוע מרבי ${x.climb.maxGradePct.toFixed(1)}%`
    : 'טיפוס: אין נתוני גובה'
  return `${surface} | ${climb}`
}
