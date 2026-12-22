/**
 * The ride tileset's vocabulary (pipeline/ride-scene.yml → public/ride.pmtiles) and how its
 * raw OSM tags become numbers.
 *
 * The pipeline copies tags as strings and decides nothing. Every number the scene needs is
 * derived here, and wherever the data is silent the result says so (`source: 'assumed'`),
 * so a guessed building can always be told from a mapped one. In the launch region OSM gives
 * a height or a level count for roughly one building in ten, more in the centre; the rest are
 * assumed. The measured shares of each build are in pipeline/BUILD_INFO.ride, and the
 * figures behind the design are in docs/designs/ride-3d.md.
 */
import { classifyWay, SIDE_RULES, WAY_RULES, type BikeFeature, type OsmTags } from '../bikeTags.ts'

/**
 * Name and version of the tile schema, written into the archive's metadata as `name`
 * (`schema_name` in pipeline/ride-scene.yml; schema.test.ts keeps the two equal). Raise the
 * number when a layer or an attribute changes meaning: the ride refuses tiles of another
 * version instead of misreading them.
 */
export const RIDE_SCHEMA = 'bike-nav ride scene v1'

/** The tileset has one zoom: Planetiler's maximum. A tile is about 1 km wide in Tel Aviv. */
export const RIDE_ZOOM = 15

export const RIDE_LAYERS = ['sea', 'building', 'road', 'area', 'line', 'point', 'place'] as const
export type RideLayer = (typeof RIDE_LAYERS)[number]

/** Vector tile feature properties as decoded (strings as tagged, numbers for constants). */
export type Props = Readonly<Record<string, string | number | boolean | undefined>>

const str = (v: Props[string]): string | undefined => (v === undefined || v === null ? undefined : String(v))

/**
 * A length tag in metres. Accepts `12`, `12.5`, `12 m`, `12m`, and feet (`40 ft`, `40'`).
 * Anything else, zero and negatives → null: an unreadable tag is treated as no tag.
 */
export function parseMetres(v: Props[string]): number | null {
  const s = str(v)?.trim().toLowerCase().replace(',', '.')
  if (!s) return null
  const m = /^(\d+(?:\.\d+)?)\s*(m|meter|meters|metre|metres|ft|feet|')?$/.exec(s)
  if (!m) return null
  const n = Number(m[1]) * (m[2] === 'ft' || m[2] === 'feet' || m[2] === "'" ? 0.3048 : 1)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** A count tag (`building:levels`, `lanes`). `2;3` takes the first value. Non-positive → null. */
export function parseCount(v: Props[string]): number | null {
  const s = str(v)?.split(';')[0].trim().replace(',', '.')
  if (!s || !/^\d+(?:\.\d+)?$/.test(s)) return null
  const n = Number(s)
  return n > 0 ? n : null
}

/** Deterministic 32-bit hash of a feature id, so one building looks the same in every tile. */
export function hash32(n: number): number {
  let h = (Math.trunc(n) ^ 0x9e3779b9) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** Uniform [0, 1) from a seed and a stream index. */
export const rand01 = (seed: number, stream = 0): number => hash32(seed + Math.imul(stream + 1, 0x6d2b79f5)) / 4294967296

// --- Buildings -----------------------------------------------------------------------------

/** Where a building's height came from. Only `height` is a mapped measurement. */
export type HeightSource = 'height' | 'levels' | 'assumed'
export const HEIGHT_SOURCES: readonly HeightSource[] = ['height', 'levels', 'assumed']

/** Assumption: metres per storey when only a level count is mapped. */
export const STOREY_M = 3.1
/** Assumption: parapet and raised ground floor added on top of levels × STOREY_M. */
export const LEVELS_EXTRA_M = 1
/** Taller than this is treated as a tagging error and clamped. */
export const MAX_HEIGHT_M = 450
/** Assumption: thickness of a canopy (`building=roof`, a carport) with no mapped `min_height`. */
export const CANOPY_M = 0.4

/** Building values that are single-storey structures when nothing says otherwise. */
const LOW_KINDS = new Set(['garage', 'garages', 'shed', 'roof', 'hut', 'kiosk', 'carport', 'service', 'toilets', 'greenhouse', 'container'])
/** Open structures: a roof on posts, with nothing to ride into underneath. */
const CANOPY_KINDS = new Set(['roof', 'carport'])
const HOUSE_KINDS = new Set(['house', 'detached', 'semidetached_house', 'bungalow', 'terrace'])

/** Levels assumed for a building with no height and no level count, from its type and id. */
export function assumedLevels(kind: string | undefined, seed: number): number {
  if (kind && LOW_KINDS.has(kind)) return 1
  if (kind && HOUSE_KINDS.has(kind)) return 2
  const r = rand01(seed, 7)
  // Typical Tel Aviv street: three to five storeys.
  return r < 0.45 ? 3 : r < 0.85 ? 4 : 5
}

export interface BuildingHeight {
  /** Roof height above ground, metres. */
  top: number
  /** Where the walls start (a part hanging above ground), metres. */
  base: number
  source: HeightSource
}

/** Roof and base height of a building or building part from its raw tags. */
export function buildingHeight(props: Props, seed: number): BuildingHeight {
  const baseTag = parseMetres(props['min_height'])
  const minLevel = parseCount(props['building:min_level'])
  let base = Math.min(baseTag ?? (minLevel !== null ? minLevel * STOREY_M : 0), MAX_HEIGHT_M - STOREY_M)
  const h = parseMetres(props['height'])
  const levels = parseCount(props['building:levels'])
  let top: number
  let source: HeightSource
  if (h !== null) {
    top = h
    source = 'height'
  } else if (levels !== null) {
    top = levels * STOREY_M + LEVELS_EXTRA_M
    source = 'levels'
  } else {
    top = base + assumedLevels(str(props['kind']), seed) * STOREY_M + LEVELS_EXTRA_M
    source = 'assumed'
  }
  top = Math.min(top, MAX_HEIGHT_M)
  if (top <= base) top = base + STOREY_M
  // A canopy mapped without `min_height` is a slab at roof height, not a block from the ground.
  const kind = str(props['kind'])
  if (baseTag === null && minLevel === null && kind && CANOPY_KINDS.has(kind)) base = Math.max(0, top - CANOPY_M)
  return { top, base, source }
}

export type WallStyle = 'plaster' | 'glass' | 'plain'

/** Facade family: glass for towers and offices, plain for sheds, plaster for the rest. */
export function wallStyle(props: Props, h: BuildingHeight): WallStyle {
  const kind = str(props['kind'])
  const material = str(props['building:material'])
  if (kind && LOW_KINDS.has(kind)) return 'plain'
  if (kind === 'industrial' || kind === 'warehouse' || kind === 'parking') return 'plain'
  if (material === 'glass') return 'glass'
  const tall = h.top - h.base
  if (tall >= 38) return 'glass'
  if ((kind === 'office' || kind === 'commercial') && tall >= 18) return 'glass'
  return 'plaster'
}

// --- Roads ---------------------------------------------------------------------------------

/** How a `road` feature is drawn. */
export type RoadSurface = 'car' | 'cycle' | 'foot' | 'steps' | 'track' | 'rail'

const FOOT_KINDS = new Set(['footway', 'path', 'pedestrian', 'bridleway'])

export function roadSurface(kind: string): RoadSurface {
  if (kind === 'rail') return 'rail'
  if (kind === 'cycleway') return 'cycle'
  if (kind === 'steps') return 'steps'
  if (kind === 'track') return 'track'
  if (FOOT_KINDS.has(kind)) return 'foot'
  return 'car'
}

/** Assumption: metres per marked lane when only `lanes` is mapped. */
export const LANE_M = 3.1

/**
 * Assumed carriageway width by highway type, metres, for ways with no `width` and no
 * `lanes`. Dual carriageways are two one-way ways in OSM, so these are per way.
 */
export const DEFAULT_ROAD_WIDTH: Readonly<Record<string, number>> = {
  motorway: 11, motorway_link: 6, trunk: 10, trunk_link: 6, primary: 9.5, primary_link: 6,
  secondary: 8.5, secondary_link: 5.5, tertiary: 7.5, tertiary_link: 5, unclassified: 6.5,
  residential: 6, living_street: 5, service: 3.6, road: 6, busway: 4, pedestrian: 5,
  cycleway: 2.6, footway: 2, path: 2, bridleway: 2, steps: 2, track: 3, rail: 3,
}

export type WidthSource = 'width' | 'lanes' | 'assumed'

export function roadWidth(props: Props): { width: number; source: WidthSource } {
  const kind = str(props['kind']) ?? 'road'
  const w = parseMetres(props['width'])
  if (w !== null && w >= 1 && w <= 60) return { width: w, source: 'width' }
  const lanes = parseCount(props['lanes'])
  if (lanes !== null && lanes <= 12 && roadSurface(kind) === 'car') return { width: lanes * LANE_M + 0.6, source: 'lanes' }
  return { width: DEFAULT_ROAD_WIDTH[kind] ?? 5, source: 'assumed' }
}

/** `oneway` as a rider meets it: true for yes/1/-1 and for motorways and links. */
export function isOneway(props: Props): boolean {
  const v = str(props['oneway'])
  if (v === 'yes' || v === '1' || v === '-1' || v === 'true') return true
  if (v === 'no' || v === '0' || v === 'false') return false
  const kind = str(props['kind'])
  return kind === 'motorway' || kind === 'motorway_link'
}

/**
 * Below ground, so not drawn. A building passage is at street level and is drawn; the
 * building above it is still a solid block (docs/designs/ride-3d.md, not in this version).
 */
export const isTunnel = (props: Props): boolean => {
  const v = str(props['tunnel'])
  return v !== undefined && v !== 'no' && v !== 'building_passage'
}

/**
 * Tag keys the shared bike table reads (besides `highway`, which the tileset carries as
 * `kind`). pipeline/ride-scene.yml must export every one of them on `road`
 * (schema.test.ts), or the ride would classify lanes differently from the overlay.
 */
export const RIDE_BIKE_KEYS: readonly string[] = [
  ...new Set(
    [...WAY_RULES, ...SIDE_RULES].flatMap((r) => [...Object.keys(r.when), ...Object.keys(r.unless ?? {}), ...r.surfaceKeys]),
  ),
]
  .filter((k) => k !== 'highway')
  .sort()

/** The OSM tags of a `road` feature, as `classifyWay` expects them. */
export function roadTags(props: Props): OsmTags {
  const tags: Record<string, string> = {}
  const kind = str(props['kind'])
  if (kind && kind !== 'rail') tags.highway = kind
  for (const k of RIDE_BIKE_KEYS) {
    const v = str(props[k])
    if (v !== undefined) tags[k] = v
  }
  return tags
}

/** Bike infrastructure on a `road` feature, by the same table as the overlay and the router. */
export const roadBike = (props: Props): BikeFeature[] => classifyWay(roadTags(props))

/** Hebrew first, then the default name (CLAUDE.md: labels prefer `name:he`, then `name`). */
export function displayName(props: Props): string | null {
  return str(props['name:he']) || str(props['name']) || str(props['name:en']) || null
}
