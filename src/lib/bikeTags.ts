/**
 * Shared OSM bike classification table: raw OSM way tags → bike overlay features.
 *
 * One table, three consumers: the Planetiler overlay schema is generated from these rules
 * (scripts/overlay/gen-schema.ts), the overlay style colours them with `INFRA_COLOR`, and the
 * route explanation (`classifyEdge` in explain.ts) uses the same `InfraClass` vocabulary.
 * Design rule: **the map never draws a class the router does not count.** The overlay draws
 * `dedicated`, `lane` and `shared_path`; sharrows (`shared_lane`), `share_busway`, `separate` (drawn by
 * its own way) and `no` emit nothing, because `classifyEdge` credits none of them.
 *
 * The rules are plain data (JSON-serialisable, no functions) so the schema generator can
 * translate each one 1:1 into a Planetiler `include_when` / `exclude_when` block.
 * Matching semantics, shared by `applyRules` and the generated schema:
 *   - `when`:   every key must be present with one of the listed values (`'*'` = any value).
 *   - `unless`: the rule is skipped if ANY listed key has one of its listed values.
 *   - Way rules (the way itself is bike infrastructure) are tried first; the first match wins
 *     and side rules are not consulted, so a cycleway never also draws a "lane" on itself.
 *   - Otherwise every matching side rule emits; per class, `left` + `right` collapse to
 *     `both`, and `both` absorbs a same-class `left`/`right`.
 *   - Surface: the first present key in `surfaceKeys`, mapped through Valhalla's surface
 *     vocabulary and `classifySurface`, so the overlay and the explanation agree.
 */
import { classifySurface, type InfraClass, type SurfaceClass } from './explain.ts'

/** The classes the overlay draws (v0). Every other `InfraClass` is router-only. */
export type OverlayClass = Extract<InfraClass, 'dedicated' | 'lane' | 'shared_path'>
export const OVERLAY_CLASSES: readonly OverlayClass[] = ['dedicated', 'lane', 'shared_path']

/** Side relative to the OSM way direction; `both` draws centred. */
export type Side = 'both' | 'left' | 'right'

export type OsmTags = Readonly<Record<string, string>>

/** key → accepted values; `'*'` accepts any value of a present key. */
export type TagMatch = Readonly<Record<string, readonly string[]>>

export interface BikeRule {
  id: string
  class: OverlayClass
  side: Side
  when: TagMatch
  unless?: TagMatch
  /** Surface source keys in priority order. */
  surfaceKeys: readonly string[]
}

export interface BikeFeature {
  class: OverlayClass
  side: Side
  surface: SurfaceClass
}

/** Bike access values that make a way unusable for the router (and so for the overlay). */
const NO_BIKE = ['no', 'dismount', 'private', 'use_sidepath']
const NO_ACCESS = ['no', 'private']
/** `foot` values Valhalla 3.9.3 maps to pedestrian_forward=false (graph.lua `foot` table). */
const FOOT_FALSE = ['no', 'agricultural', 'discouraged', 'forestry']
/** `footway` values that give Valhalla its own use (sidewalk, crossing), not use=footway. */
const NOT_A_PATH_FOOTWAY = ['sidewalk', 'crossing']

/** Roads that can carry an on-street lane or track (motorways excluded: never ridden). */
export const LANE_HIGHWAYS: readonly string[] = [
  'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service', 'road',
]

const ROAD_UNLESS: TagMatch = { bicycle: NO_BIKE, access: NO_ACCESS }

function sideSurface(side: 'left' | 'right' | 'both' | null): string[] {
  return side ? [`cycleway:${side}:surface`, 'cycleway:surface', 'surface'] : ['cycleway:surface', 'surface']
}

/** The way itself is bike infrastructure. Order = precedence. */
export const WAY_RULES: readonly BikeRule[] = [
  {
    id: 'cycleway',
    class: 'dedicated',
    side: 'both',
    when: { highway: ['cycleway'] },
    unless: { bicycle: NO_BIKE, access: NO_ACCESS },
    surfaceKeys: ['surface'],
  },
  // Designated paths mirror the pinned Valhalla 3.9.3 graph Lua (lua/graph.lua, `use` and
  // the "special use cases for cycle lanes when on a cycleway, footway, or path" block):
  //   - foot=no-like (pedestrian_forward false) + bike access, no cars → use=cycleway,
  //     cycle_lane=separated → dedicated. Checked before the footway=sidewalk use, so it
  //     covers sidewalks and bridleways too.
  //   - footway=sidewalk → use=sidewalk, footway=crossing → use=pedestrian_crossing,
  //     bridleway → use=bridleway: none get the path cycle_lane, so nothing is drawn.
  //   - path / footway: segregated=yes → cycle_lane=dedicated → dedicated; segregated=no or
  //     untagged → cycle_lane=shared → shared_path.
  {
    id: 'designated-no-foot',
    class: 'dedicated',
    side: 'both',
    when: { highway: ['path', 'footway', 'bridleway'], bicycle: ['designated'], foot: FOOT_FALSE },
    unless: { access: NO_ACCESS },
    surfaceKeys: ['surface'],
  },
  {
    id: 'designated-path-segregated',
    class: 'dedicated',
    side: 'both',
    when: { highway: ['path', 'footway'], bicycle: ['designated'], segregated: ['yes'] },
    unless: { access: NO_ACCESS, footway: NOT_A_PATH_FOOTWAY },
    surfaceKeys: ['surface'],
  },
  {
    id: 'designated-path-shared',
    class: 'shared_path',
    side: 'both',
    when: { highway: ['path', 'footway'], bicycle: ['designated'] },
    unless: { access: NO_ACCESS, footway: NOT_A_PATH_FOOTWAY },
    surfaceKeys: ['surface'],
  },
]

/** Infrastructure on one or both sides of a road. All matching rules emit. */
export const SIDE_RULES: readonly BikeRule[] = [
  // Tracks: physically separated → Valhalla cycle_lane "separated" → dedicated.
  { id: 'track', class: 'dedicated', side: 'both', when: { highway: LANE_HIGHWAYS, cycleway: ['track'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface(null) },
  { id: 'track-both', class: 'dedicated', side: 'both', when: { highway: LANE_HIGHWAYS, 'cycleway:both': ['track'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface('both') },
  { id: 'track-left', class: 'dedicated', side: 'left', when: { highway: LANE_HIGHWAYS, 'cycleway:left': ['track'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface('left') },
  { id: 'track-right', class: 'dedicated', side: 'right', when: { highway: LANE_HIGHWAYS, 'cycleway:right': ['track'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface('right') },
  // Contraflow track on a oneway (deprecated tag; on right-hand traffic it sits on the left).
  { id: 'opposite-track', class: 'dedicated', side: 'left', when: { highway: LANE_HIGHWAYS, cycleway: ['opposite_track'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface(null) },
  // Painted lanes → Valhalla cycle_lane "dedicated" → our "lane".
  { id: 'lane', class: 'lane', side: 'both', when: { highway: LANE_HIGHWAYS, cycleway: ['lane'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface(null) },
  { id: 'lane-both', class: 'lane', side: 'both', when: { highway: LANE_HIGHWAYS, 'cycleway:both': ['lane'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface('both') },
  { id: 'lane-left', class: 'lane', side: 'left', when: { highway: LANE_HIGHWAYS, 'cycleway:left': ['lane'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface('left') },
  { id: 'lane-right', class: 'lane', side: 'right', when: { highway: LANE_HIGHWAYS, 'cycleway:right': ['lane'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface('right') },
  { id: 'opposite-lane', class: 'lane', side: 'left', when: { highway: LANE_HIGHWAYS, cycleway: ['opposite_lane'] }, unless: ROAD_UNLESS, surfaceKeys: sideSurface(null) },
]

/**
 * OSM `surface` → Valhalla's serialised surface value, so the overlay goes through the
 * same `classifySurface` as the explanation. Unlisted values → unknown (never guessed).
 */
export const OSM_SURFACE_TO_VALHALLA: Readonly<Record<string, string>> = {
  asphalt: 'paved_smooth', concrete: 'paved_smooth', 'concrete:lanes': 'paved_smooth', chipseal: 'paved_smooth',
  paved: 'paved', paving_stones: 'paved', 'concrete:plates': 'paved', metal: 'paved', wood: 'paved', rubber: 'paved',
  sett: 'paved_rough', cobblestone: 'paved_rough', unhewn_cobblestone: 'paved_rough', 'cobblestone:flattened': 'paved_rough',
  compacted: 'compacted', fine_gravel: 'compacted',
  dirt: 'dirt', earth: 'dirt', ground: 'dirt', mud: 'dirt', sand: 'dirt', grass: 'dirt', unpaved: 'dirt',
  gravel: 'gravel', pebblestone: 'gravel',
}

export function surfaceFromTags(tags: OsmTags, keys: readonly string[]): SurfaceClass {
  for (const k of keys) {
    const v = tags[k]
    if (v !== undefined) return classifySurface(OSM_SURFACE_TO_VALHALLA[v])
  }
  return 'unknown'
}

function valueMatches(tags: OsmTags, key: string, values: readonly string[]): boolean {
  const v = tags[key]
  return v !== undefined && (values.includes('*') || values.includes(v))
}

export function ruleMatches(rule: BikeRule, tags: OsmTags): boolean {
  for (const [k, vals] of Object.entries(rule.when)) if (!valueMatches(tags, k, vals)) return false
  for (const [k, vals] of Object.entries(rule.unless ?? {})) if (valueMatches(tags, k, vals)) return false
  return true
}

/** Overlay features for one OSM way. Empty = the overlay draws nothing for it. */
export function classifyWay(tags: OsmTags): BikeFeature[] {
  const way = WAY_RULES.find((r) => ruleMatches(r, tags))
  if (way) return [{ class: way.class, side: way.side, surface: surfaceFromTags(tags, way.surfaceKeys) }]

  const out: BikeFeature[] = []
  for (const cls of OVERLAY_CLASSES) {
    const hits = SIDE_RULES.filter((r) => r.class === cls && ruleMatches(r, tags))
    if (hits.length === 0) continue
    const both = hits.find((r) => r.side === 'both')
    const left = hits.find((r) => r.side === 'left')
    const right = hits.find((r) => r.side === 'right')
    if (both || (left && right)) {
      const src = both ?? right!
      out.push({ class: cls, side: 'both', surface: surfaceFromTags(tags, src.surfaceKeys) })
    } else {
      for (const r of [left, right]) if (r) out.push({ class: cls, side: r.side, surface: surfaceFromTags(tags, r.surfaceKeys) })
    }
  }
  return out
}
