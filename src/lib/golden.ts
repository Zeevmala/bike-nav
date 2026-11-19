/**
 * Golden-route gate: pure logic (no I/O). The runner in scripts/routes/verify-routes.ts
 * does the HTTP calls against the local Valhalla and feeds the responses in here.
 *
 * Coordinates in the golden file are GeoJSON order [lng, lat]; Valhalla wants
 * {lat, lon} objects, and the conversion happens only in the request builders below.
 */
import { inBBox, LAUNCH_REGION, type LngLat } from './region.ts'

export interface Place {
  name: string
  lngLat: LngLat
}

export interface GoldenCase {
  id: string
  from: Place
  to: Place
  /** Route length cap in km. */
  maxKm: number
  /** Each entry is a list of name variants; at least one route edge must carry one of them. */
  mustUseNames?: string[][]
  costing?: string
  costingOptions?: Record<string, unknown>
  /**
   * Findings the live graph is known to produce for this case (recorded in PROJECT_STATE.md).
   * They are reported as XFAIL instead of failing the gate, so the gate stays a regression
   * check. Only quality kinds may be listed: legality violations are P0 and always fail.
   */
  knownFailures?: KnownFailure[]
}

export interface KnownFailure {
  kind: ViolationKind
  /** Why this is a known finding, and where it is tracked. */
  finding: string
}

/** Violation kinds that may be accepted as known findings. Everything else is P0. */
export const XFAIL_ALLOWED: readonly ViolationKind[] = ['too-long', 'missing-required-street']

export interface NegativeControl extends GoldenCase {
  /** Violation kinds the gate must report for this deliberately bad request. */
  expectViolations: ViolationKind[]
}

export interface GoldenSet {
  version: 1
  extractNote?: string
  /** Road classes a bike route must never use (Valhalla `edge.road_class`). */
  forbidRoadClasses: string[]
  /** Road classes allowed only when the edge has a physically separated cycle track. */
  allowWhenSeparated?: string[]
  cases: GoldenCase[]
  negativeControls: NegativeControl[]
}

/** Subset of Valhalla `/trace_attributes` edge fields the gate requests. */
export interface TraceEdge {
  names?: string[]
  road_class?: string
  use?: string
  cycle_lane?: string
  length?: number
  way_id?: number
}

export interface CaseObservation {
  /** null when /route returned no trip. */
  routeKm: number | null
  routeError?: string
  /** Edges from /trace_attributes under the case's own costing. */
  edges: TraceEdge[] | null
  /**
   * Result of re-matching the shape under `bicycle` costing (see assessBikeRematch): false
   * means the line uses ways a bicycle match will not follow (access=no, bicycle=no,
   * motorway, ...). null = not checked.
   */
  bikeTraversable: boolean | null
  bikeTraversableError?: string
}

export type ViolationKind =
  | 'no-route'
  | 'too-long'
  | 'forbidden-road-class'
  | 'not-bike-traversable'
  | 'missing-required-street'
  | 'no-attributes'

export interface Violation {
  kind: ViolationKind
  detail: string
}

export const TRACE_ATTRIBUTES = [
  'edge.names',
  'edge.road_class',
  'edge.use',
  'edge.cycle_lane',
  'edge.length',
  'edge.way_id',
] as const

export function haversineKm([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const R = 6371.0088
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

const toValhalla = ([lon, lat]: LngLat) => ({ lat, lon })

export function buildRouteRequest(c: GoldenCase) {
  const costing = c.costing ?? 'bicycle'
  return {
    locations: [toValhalla(c.from.lngLat), toValhalla(c.to.lngLat)],
    costing,
    ...(c.costingOptions ? { costing_options: { [costing]: c.costingOptions } } : {}),
    units: 'kilometers',
  }
}

export type ShapeMatch = 'edge_walk' | 'map_snap'

/**
 * edge_walk replays the exact edges of a Valhalla shape (used for attributes under the
 * route's own costing). It does NOT enforce the costing's access rules on interior edges:
 * on the 2026-11-19 live graph a car route with 22.8 km of motorway edge-walked cleanly under
 * bicycle costing. The legality re-match therefore uses map_snap, whose candidates and
 * transitions both go through the bicycle costing's access filter.
 */
export function buildTraceRequest(encodedPolyline: string, costing: string, shapeMatch: ShapeMatch = 'edge_walk') {
  return {
    encoded_polyline: encodedPolyline,
    shape_match: shapeMatch,
    costing,
    units: 'kilometers',
    ...(shapeMatch === 'map_snap' ? { trace_options: { search_radius: 25, gps_accuracy: 5 } } : {}),
    filters: { attributes: [...TRACE_ATTRIBUTES], action: 'include' },
  }
}

/** Length (km) of `original` edges whose OSM way the bicycle match never uses. */
export function bikeDivergenceKm(original: TraceEdge[], bikeMatched: TraceEdge[]): number {
  const bikeWays = new Set(bikeMatched.map((e) => e.way_id).filter((w) => w !== undefined))
  let km = 0
  for (const e of original) {
    if (e.way_id === undefined || bikeWays.has(e.way_id)) continue
    km += e.length ?? 0
  }
  return km
}

/** Divergence above this is "the bicycle match refused part of the line". */
export const BIKE_DIVERGENCE_TOLERANCE_KM = 0.1

/**
 * Decide bike traversability of a non-bicycle shape from its strict bicycle map_snap.
 * A failed match, or ways carrying > tolerance of the line that the bicycle match avoids,
 * means the line uses something a bicycle may not (the match detours or snaps elsewhere).
 */
export function assessBikeRematch(
  original: TraceEdge[] | null,
  bike: { ok: boolean; edges: TraceEdge[] | null; error?: string },
): { bikeTraversable: boolean; bikeTraversableError?: string } {
  if (!bike.ok || bike.edges === null) {
    return { bikeTraversable: false, bikeTraversableError: bike.error ?? 'bicycle match failed' }
  }
  if (original === null) return { bikeTraversable: true }
  const km = bikeDivergenceKm(original, bike.edges)
  if (km > BIKE_DIVERGENCE_TOLERANCE_KM) {
    return {
      bikeTraversable: false,
      bikeTraversableError: `${(km * 1000).toFixed(0)} m on ways a bicycle match will not use`,
    }
  }
  return { bikeTraversable: true }
}

/** Longest-first street names on the route, for findings and failure output. */
export function topStreetNames(edges: TraceEdge[] | null, n = 6): string[] {
  const byName = new Map<string, number>()
  for (const e of edges ?? []) {
    for (const name of e.names?.length ? e.names : ['(unnamed)']) {
      byName.set(name, (byName.get(name) ?? 0) + (e.length ?? 0))
    }
  }
  return [...byName]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, km]) => `${name} ${(km * 1000).toFixed(0)} m`)
}

/** Structural checks on the golden file itself. Returns problems; empty = valid. */
export function validateGoldenSet(set: GoldenSet, minCases = 10): string[] {
  const problems: string[] = []
  if (set.version !== 1) problems.push(`unsupported version ${String(set.version)}`)
  if (set.cases.length < minCases) problems.push(`need ≥ ${minCases} cases, have ${set.cases.length}`)
  if (set.negativeControls.length < 1) problems.push('need ≥ 1 negative control')
  const ids = new Set<string>()
  for (const c of [...set.cases, ...set.negativeControls]) {
    if (ids.has(c.id)) problems.push(`duplicate id ${c.id}`)
    ids.add(c.id)
    for (const p of [c.from, c.to]) {
      const [lng, lat] = p.lngLat
      // Axis-order guard: in Israel lng ≈ 34–36, lat ≈ 29–33. Swapped pairs land in the sea off Somalia.
      if (!(lng > 34 && lng < 36 && lat > 29 && lat < 34)) {
        problems.push(`${c.id}: ${p.name} [${lng}, ${lat}] is not [lng, lat] inside Israel`)
      }
    }
    if (!(c.maxKm > 0)) problems.push(`${c.id}: maxKm must be > 0`)
    const crow = haversineKm(c.from.lngLat, c.to.lngLat)
    if (c.maxKm < crow) problems.push(`${c.id}: maxKm ${c.maxKm} < straight-line ${crow.toFixed(2)} km`)
  }
  for (const c of set.cases) {
    if ((c.costing ?? 'bicycle') !== 'bicycle') problems.push(`${c.id}: golden cases use bicycle costing`)
    for (const p of [c.from, c.to]) {
      if (!inBBox(p.lngLat, LAUNCH_REGION.bbox)) problems.push(`${c.id}: ${p.name} outside the launch bbox`)
    }
    for (const k of c.knownFailures ?? []) {
      if (!XFAIL_ALLOWED.includes(k.kind)) problems.push(`${c.id}: ${k.kind} is P0 and cannot be a known failure`)
      if (!k.finding.trim()) problems.push(`${c.id}: known failure ${k.kind} needs a finding note`)
    }
  }
  for (const n of set.negativeControls) {
    if (n.expectViolations.length === 0) problems.push(`${n.id}: negative control expects no violation`)
    if (n.knownFailures?.length) problems.push(`${n.id}: negative controls cannot have known failures`)
  }
  return problems
}

const norm = (s: string) => s.normalize('NFC').toLowerCase()

export function evaluateCase(set: GoldenSet, c: GoldenCase, obs: CaseObservation): Violation[] {
  const v: Violation[] = []
  if (obs.routeKm === null) {
    v.push({ kind: 'no-route', detail: obs.routeError ?? 'no trip returned' })
    return v
  }
  if (obs.routeKm > c.maxKm) {
    v.push({ kind: 'too-long', detail: `${obs.routeKm.toFixed(2)} km > max ${c.maxKm} km` })
  }
  if (obs.bikeTraversable === false) {
    v.push({
      kind: 'not-bike-traversable',
      detail: `shape does not re-match under bicycle costing${obs.bikeTraversableError ? `: ${obs.bikeTraversableError}` : ''}`,
    })
  }
  if (obs.edges === null) {
    v.push({ kind: 'no-attributes', detail: 'trace_attributes returned no edges' })
    return v
  }
  const forbidden = new Set(set.forbidRoadClasses)
  const separatedOk = new Set(set.allowWhenSeparated ?? [])
  const hits = new Map<string, number>()
  for (const e of obs.edges) {
    const rc = e.road_class
    if (!rc || !forbidden.has(rc)) continue
    if (separatedOk.has(rc) && (e.cycle_lane === 'separated' || e.use === 'cycleway')) continue
    hits.set(rc, (hits.get(rc) ?? 0) + (e.length ?? 0))
  }
  for (const [rc, km] of hits) {
    v.push({ kind: 'forbidden-road-class', detail: `${(km * 1000).toFixed(0)} m on ${rc}` })
  }
  for (const variants of c.mustUseNames ?? []) {
    const wanted = variants.map(norm)
    const used = obs.edges.some((e) => (e.names ?? []).some((n) => wanted.some((w) => norm(n).includes(w))))
    if (!used) v.push({ kind: 'missing-required-street', detail: `none of ${variants.join(' / ')}` })
  }
  return v
}

export type CaseOutcome = 'pass' | 'xfail' | 'fail'

/**
 * pass = no violations; xfail = every violation is a listed known finding; fail otherwise.
 * `stale` lists known findings that no longer occur (the entry should be removed).
 */
export function classifyCase(c: GoldenCase, violations: Violation[]): { outcome: CaseOutcome; stale: ViolationKind[] } {
  const known = new Set((c.knownFailures ?? []).map((k) => k.kind).filter((k) => XFAIL_ALLOWED.includes(k)))
  const seen = new Set(violations.map((v) => v.kind))
  const stale = [...known].filter((k) => !seen.has(k))
  if (violations.length === 0) return { outcome: 'pass', stale }
  return { outcome: violations.every((v) => known.has(v.kind)) ? 'xfail' : 'fail', stale }
}

/** A negative control passes when every expected violation kind was reported. */
export function negativeControlCaught(n: NegativeControl, found: Violation[]): boolean {
  const kinds = new Set(found.map((f) => f.kind))
  return n.expectViolations.every((k) => kinds.has(k))
}
