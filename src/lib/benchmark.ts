/**
 * Head-to-head benchmark vs Google Maps bike directions: pure logic (no I/O).
 * The runner is scripts/routes/benchmark-google.ts; the method is docs/benchmark-google.md.
 *
 * Both routes are scored with the same yardstick: our explain() classification of the
 * Valhalla edges each line runs on. Google's line is rebuilt on our graph from manually
 * captured points (`via`) with shortest-distance bicycle costing, so the rebuild follows the
 * pins rather than our preferences, and is trusted only when its length is within
 * REBUILD_TOLERANCE_PCT of the km Google showed.
 *
 * Coordinates are GeoJSON [lng, lat]; Valhalla's {lat, lon} appears only in request builders.
 */
import type { Explanation, InfraClass } from './explain.ts'
import { inBBox, LAUNCH_REGION, type LngLat } from './region.ts'

export interface BenchPlace {
  name: string
  lngLat: LngLat
}

export type CaptureMethod = 'web-pins' | 'screenshot' | 'gpx'

export interface GoogleCapture {
  /** YYYY-MM-DD the route was read from Google. */
  capturedAt: string
  method: CaptureMethod
  /** Distance Google showed for its suggested bike route, km. */
  reportedKm: number
  /** Duration Google showed, minutes (informational). */
  reportedMin?: number
  /** Points along Google's line between origin and destination, in riding order. */
  via: LngLat[]
  note?: string
}

export interface BenchTrip {
  id: string
  why?: string
  from: BenchPlace
  to: BenchPlace
  google?: GoogleCapture
}

export interface BenchSet {
  version: 1
  note?: string
  trips: BenchTrip[]
}

/** Rebuilt Google line must be within this % of Google's own km to be scored. */
export const REBUILD_TOLERANCE_PCT = 3
/** Our route may be at most this % longer than Google's. */
export const MAX_EXTRA_KM_PCT = 10
/** Busy-road km difference that counts (about one or two city blocks). */
export const BUSY_KM_MARGIN = 0.2
/** Bike-infrastructure share difference that counts, percentage points. */
export const INFRA_PP_MARGIN = 10
/** Overall: share of scored trips we must win, share we may lose, and trips needed. */
export const CLEAR_WIN_SHARE = 0.6
export const MAX_LOSS_SHARE = 0.15
export const MIN_SCORED_TRIPS = 15

const METHODS: readonly CaptureMethod[] = ['web-pins', 'screenshot', 'gpx']

function placeProblems(where: string, p: LngLat | undefined): string[] {
  if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) return [`${where}: not a [lng, lat] pair`]
  return inBBox(p, LAUNCH_REGION.bbox) ? [] : [`${where}: [${p.join(', ')}] outside the launch region (swapped [lat, lng]?)`]
}

export function validateBenchSet(set: BenchSet): string[] {
  const out: string[] = []
  if (set.version !== 1) out.push('version must be 1')
  if (!Array.isArray(set.trips) || set.trips.length === 0) return [...out, 'no trips']
  const seen = new Set<string>()
  for (const t of set.trips) {
    if (!t.id) out.push('trip without id')
    if (seen.has(t.id)) out.push(`duplicate id ${t.id}`)
    seen.add(t.id)
    out.push(...placeProblems(`${t.id}.from`, t.from?.lngLat), ...placeProblems(`${t.id}.to`, t.to?.lngLat))
    const g = t.google
    if (!g) continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(g.capturedAt ?? '')) out.push(`${t.id}.google.capturedAt: want YYYY-MM-DD`)
    if (!METHODS.includes(g.method)) out.push(`${t.id}.google.method: one of ${METHODS.join(', ')}`)
    if (!(g.reportedKm > 0)) out.push(`${t.id}.google.reportedKm: want km > 0`)
    if (!Array.isArray(g.via) || g.via.length === 0) out.push(`${t.id}.google.via: want at least one point`)
    else g.via.forEach((p, i) => out.push(...placeProblems(`${t.id}.google.via[${i}]`, p)))
  }
  return out
}

const toValhalla = ([lon, lat]: LngLat, type: 'break' | 'through') => ({ lat, lon, type })

/**
 * `/route` body that rebuilds Google's line on our graph: origin → pins → destination.
 * `through` pins forbid a U-turn at the pin; `shortest` makes the legs between pins follow
 * geometry instead of our cost preferences (which would pull the line onto bike paths).
 */
export function buildRebuildRequest(from: LngLat, via: readonly LngLat[], to: LngLat) {
  return {
    locations: [toValhalla(from, 'break'), ...via.map((p) => toValhalla(p, 'through')), toValhalla(to, 'break')],
    costing: 'bicycle' as const,
    costing_options: { bicycle: { shortest: true } },
    units: 'kilometers',
  }
}

export function rebuildCheck(rebuiltKm: number, reportedKm: number): { ok: boolean; gapPct: number } {
  const gapPct = (Math.abs(rebuiltKm - reportedKm) / reportedKm) * 100
  return { ok: gapPct <= REBUILD_TOLERANCE_PCT, gapPct }
}

export interface RouteScore {
  /** Route length as /route reported it. */
  km: number
  /** Sum of classified edge lengths (the denominator for shares). */
  edgeKm: number
  dedicatedKm: number
  /** dedicated + painted lane + path shared with pedestrians. */
  bikeInfraKm: number
  /** Primary/secondary/tertiary (and above) with no bike facility: the high-stress km. */
  busyKm: number
  unknownKm: number
}

const BIKE_INFRA: readonly InfraClass[] = ['dedicated', 'lane', 'shared_path']

export function scoreRoute(km: number, x: Explanation): RouteScore {
  const sum = (keys: readonly InfraClass[]) => x.infra.filter((r) => keys.includes(r.key)).reduce((s, r) => s + r.km, 0)
  return {
    km,
    edgeKm: x.infra.reduce((s, r) => s + r.km, 0),
    dedicatedKm: sum(['dedicated']),
    bikeInfraKm: sum(BIKE_INFRA),
    busyKm: sum(['busy']),
    unknownKm: sum(['unknown']),
  }
}

export type TripResult = 'win' | 'loss' | 'tie' | 'mixed'

export interface TripVerdict {
  result: TripResult
  /** Google busy km − ours (positive = we are calmer). */
  busyGainKm: number
  /** Our bike-infrastructure share − Google's, percentage points. */
  infraGainPp: number
  /** Our km vs Google's, % (positive = we are longer). */
  extraKmPct: number
  reasons: string[]
}

const share = (s: RouteScore) => (s.edgeKm > 0 ? (s.bikeInfraKm / s.edgeKm) * 100 : 0)

/**
 * One trip. Longer than Google by > MAX_EXTRA_KM_PCT is a loss whatever else holds.
 * Otherwise each measure is better, worse or even by its margin: better on one and not worse
 * on the other wins, worse on one and not better on the other loses, both ways is mixed.
 */
export function tripVerdict(ours: RouteScore, google: RouteScore): TripVerdict {
  const busyGainKm = google.busyKm - ours.busyKm
  const infraGainPp = share(ours) - share(google)
  const extraKmPct = ((ours.km - google.km) / google.km) * 100
  const base = { busyGainKm, infraGainPp, extraKmPct }
  if (extraKmPct > MAX_EXTRA_KM_PCT) {
    return { ...base, result: 'loss', reasons: [`${extraKmPct.toFixed(1)}% longer than Google (cap ${MAX_EXTRA_KM_PCT}%)`] }
  }
  const sign = (v: number, margin: number) => (v >= margin ? 1 : v <= -margin ? -1 : 0)
  const busy = sign(busyGainKm, BUSY_KM_MARGIN)
  const infra = sign(infraGainPp, INFRA_PP_MARGIN)
  const reasons: string[] = []
  if (busy) reasons.push(`${Math.abs(busyGainKm).toFixed(2)} km ${busy > 0 ? 'less' : 'more'} busy road`)
  if (infra) reasons.push(`${Math.abs(infraGainPp).toFixed(0)} pp ${infra > 0 ? 'more' : 'less'} bike infrastructure`)
  const better = busy > 0 || infra > 0
  const worse = busy < 0 || infra < 0
  const result: TripResult = better && worse ? 'mixed' : better ? 'win' : worse ? 'loss' : 'tie'
  return { ...base, result, reasons }
}

export type BenchStatus = 'clear-win' | 'no-clear-win' | 'incomplete'

/** The go/no-go: clear win needs enough trips scored, mostly wins, few losses. */
export function benchVerdict(results: readonly TripResult[], tripCount: number) {
  const n = results.length
  const count = (r: TripResult) => results.filter((x) => x === r).length
  const tally = { scored: n, of: tripCount, win: count('win'), loss: count('loss'), tie: count('tie'), mixed: count('mixed') }
  let status: BenchStatus
  if (n < MIN_SCORED_TRIPS) status = 'incomplete'
  else status = tally.win / n >= CLEAR_WIN_SHARE && tally.loss / n <= MAX_LOSS_SHARE ? 'clear-win' : 'no-clear-win'
  return { status, ...tally }
}
