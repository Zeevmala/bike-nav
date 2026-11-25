/**
 * Planetiler custom-map schema for the bike overlay, generated from the shared table in
 * bikeTags.ts. `scripts/overlay/gen-schema.ts` writes it to `pipeline/bike-overlay.yml`;
 * overlaySchema.test.ts regenerates it and fails on any diff, so the tiles cannot drift
 * from the table the router-facing code uses.
 *
 * Translation rules (the schema must reproduce `classifyWay` exactly; the test checks that
 * with an interpreter of the emitted expressions over the fixtures and a seeded tag fuzz):
 *   - Every boolean expression is a single-key map: `{key: [values]}`, `{__all__: [...]}`,
 *     `{__any__: [...]}`, `{__not__: expr}`. Planetiler ORs the keys of a multi-key map, so
 *     AND is always spelled `__all__`. `'*'` in a rule becomes Planetiler's `__any__` value.
 *   - `classifyWay`'s precedence (way rules first, first match wins; per class `both`
 *     absorbs `left`/`right`, `left` + `right` collapse to `both`) is unrolled into one
 *     feature block per (source rule, side outcome) with explicit exclusions.
 *   - Planetiler attributes are constants or tag copies here, so surface is unrolled too:
 *     each block is emitted once per surface class with the surface-key chain as a
 *     condition (first present key decides; an unmapped value or no key → `unknown`).
 */
import { classifySurface, type SurfaceClass } from './explain.ts'
import {
  OSM_SURFACE_TO_VALHALLA,
  OVERLAY_CLASSES,
  SIDE_RULES,
  WAY_RULES,
  type BikeRule,
  type OverlayClass,
  type Side,
  type TagMatch,
} from './bikeTags.ts'

export const OVERLAY_LAYER = 'bike'
export const OVERLAY_MIN_ZOOM = 12
/** OSM tags copied verbatim onto every feature (absent tag → attribute omitted). */
export const COPIED_TAGS: readonly string[] = ['oneway', 'name:he', 'name']
export const SURFACE_CLASSES: readonly SurfaceClass[] = ['smooth', 'rough', 'unpaved', 'unknown']

/** Planetiler boolean expression, always a single-key map. */
export type PlExpr =
  | { __all__: PlExpr[] }
  | { __any__: PlExpr[] }
  | { __not__: PlExpr }
  | { [tag: string]: string[] | '__any__' }

/** Internal condition AST (simplified before emission). */
type Cond =
  | { op: 'tag'; key: string; values: readonly string[] }
  | { op: 'all'; of: Cond[] }
  | { op: 'any'; of: Cond[] }
  | { op: 'not'; of: Cond }

const tag = (key: string, values: readonly string[]): Cond => ({ op: 'tag', key, values })
const not = (of: Cond): Cond => ({ op: 'not', of })
function all(...of: Cond[]): Cond {
  const flat = of.flatMap((c) => (c.op === 'all' ? c.of : [c]))
  return flat.length === 1 ? flat[0] : { op: 'all', of: flat }
}
function any(...of: Cond[]): Cond {
  if (of.length === 0) throw new Error('empty __any__ would never match')
  const flat = of.flatMap((c) => (c.op === 'any' ? c.of : [c]))
  return flat.length === 1 ? flat[0] : { op: 'any', of: flat }
}
const present = (key: string): Cond => tag(key, ['*'])

function matchCond(m: TagMatch): Cond[] {
  return Object.entries(m).map(([k, v]) => tag(k, v))
}

/** Same semantics as `ruleMatches`: every `when` key matches, no `unless` key matches. */
function ruleCond(r: BikeRule): Cond {
  return all(...matchCond(r.when), ...matchCond(r.unless ?? {}).map(not))
}
/** None of the rules match (`all()` of nothing = always true is never needed: lists are non-empty). */
function noneOf(rules: readonly BikeRule[]): Cond[] {
  return rules.map((r) => not(ruleCond(r)))
}
/** Rule i matches and no earlier rule in the list does (first match wins). */
function firstOf(rules: readonly BikeRule[], i: number): Cond {
  return all(ruleCond(rules[i]), ...noneOf(rules.slice(0, i)))
}

/** OSM surface values grouped by the class `classifySurface` gives them. */
export function surfaceValues(): Record<SurfaceClass, string[]> {
  const out: Record<SurfaceClass, string[]> = { smooth: [], rough: [], unpaved: [], unknown: [] }
  for (const [osm, valhalla] of Object.entries(OSM_SURFACE_TO_VALHALLA)) out[classifySurface(valhalla)].push(osm)
  return out
}

/** Same semantics as `surfaceFromTags`: the first present key decides. */
function surfaceCond(cls: SurfaceClass, keys: readonly string[]): Cond {
  const vals = surfaceValues()
  const firstPresent = (i: number, valueCond: Cond): Cond =>
    all(valueCond, ...keys.slice(0, i).map((p) => not(present(p))))
  if (cls !== 'unknown') return any(...keys.map((k, i) => firstPresent(i, tag(k, vals[cls]))))
  // unknown: the first present key has an unmapped value, or no key is present at all.
  const mapped = SURFACE_CLASSES.filter((c) => c !== 'unknown').flatMap((c) => vals[c])
  return any(
    ...keys.map((k, i) => firstPresent(i, all(present(k), not(tag(k, mapped))))),
    all(...keys.map((k) => not(present(k)))),
  )
}

export interface OverlayBlock {
  /** Source rule id plus outcome, e.g. `lane-right→both`. */
  id: string
  class: OverlayClass
  side: Side
  surfaceKeys: readonly string[]
  cond: Cond
}

/** One block per way that `classifyWay` can produce, in its emission order. */
export function overlayBlocks(): OverlayBlock[] {
  const blocks: OverlayBlock[] = WAY_RULES.map((r, i) => ({
    id: r.id, class: r.class, side: r.side, surfaceKeys: r.surfaceKeys, cond: firstOf(WAY_RULES, i),
  }))
  const noWay = noneOf(WAY_RULES)
  for (const cls of OVERLAY_CLASSES) {
    const of = (side: Side) => SIDE_RULES.filter((r) => r.class === cls && r.side === side)
    const B = of('both'), L = of('left'), R = of('right')
    const block = (r: BikeRule, side: Side, id: string, cond: Cond): OverlayBlock => ({
      id, class: cls, side, surfaceKeys: r.surfaceKeys, cond,
    })
    B.forEach((r, i) => blocks.push(block(r, 'both', r.id, all(...noWay, firstOf(B, i)))))
    // left + right of the same class → both, surface from the right rule (as classifyWay).
    if (L.length && R.length)
      R.forEach((r, i) => blocks.push(block(r, 'both', `${r.id}→both`, all(...noWay, ...noneOf(B), any(...L.map(ruleCond)), firstOf(R, i)))))
    L.forEach((r, i) => blocks.push(block(r, 'left', r.id, all(...noWay, ...noneOf(B), ...noneOf(R), firstOf(L, i)))))
    R.forEach((r, i) => blocks.push(block(r, 'right', r.id, all(...noWay, ...noneOf(B), ...noneOf(L), firstOf(R, i)))))
  }
  return blocks
}

function toPl(c: Cond): PlExpr {
  switch (c.op) {
    case 'tag':
      return { [c.key]: c.values.includes('*') ? '__any__' : [...c.values] }
    case 'all':
      return { __all__: c.of.map(toPl) }
    case 'any':
      return { __any__: c.of.map(toPl) }
    case 'not':
      return { __not__: toPl(c.of) }
  }
}

interface Fixture {
  id: string
  tags: Record<string, string>
  overlay: { class: string; side: string; surface: string }[]
}

/** The whole schema as a plain object (Planetiler custom-map format). */
export function buildOverlaySchema(fixtures: readonly Fixture[]): Record<string, unknown> {
  const copied = COPIED_TAGS.map((k) => ({ key: k, tag_value: k }))
  const features = overlayBlocks().flatMap((b) =>
    SURFACE_CLASSES.map((s) => ({
      source: 'osm',
      geometry: 'line',
      min_zoom: OVERLAY_MIN_ZOOM,
      include_when: toPl(all(b.cond, surfaceCond(s, b.surfaceKeys))),
      attributes: [
        { key: 'class', value: b.class },
        { key: 'side', value: b.side },
        { key: 'surface', value: s },
        ...copied,
      ],
    })),
  )
  const examples = fixtures.map((f) => ({
    name: f.id,
    input: { source: 'osm', geometry: 'line', tags: f.tags },
    output: f.overlay.map((o) => ({
      layer: OVERLAY_LAYER,
      geometry: 'line',
      min_zoom: OVERLAY_MIN_ZOOM,
      tags: {
        class: o.class,
        side: o.side,
        surface: o.surface,
        ...Object.fromEntries(COPIED_TAGS.filter((k) => f.tags[k] !== undefined).map((k) => [k, f.tags[k]])),
      },
    })),
  }))
  return {
    schema_name: 'bike-nav bike overlay',
    schema_description: 'Bike infrastructure (dedicated + painted lanes, per side) for the bike-nav overlay. GENERATED by scripts/overlay/gen-schema.ts from src/lib/bikeTags.ts; do not edit.',
    attribution: '<a href="https://www.openstreetmap.org/copyright" target="_blank">&copy; OpenStreetMap contributors</a>',
    args: {
      osm_path: { description: 'Pinned OSM extract (pipeline/osm-extract.env)', default: 'data/sources/osm.pbf' },
    },
    sources: { osm: { type: 'osm', local_path: '${ args.osm_path }' } },
    layers: [{ id: OVERLAY_LAYER, features }],
    examples,
  }
}

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
const YAML11_BOOL = new Set(['y', 'n', 'yes', 'no', 'on', 'off', 'true', 'false', 'null'])
function key(k: string): string {
  return PLAIN_KEY.test(k) && !YAML11_BOOL.has(k.toLowerCase()) ? k : JSON.stringify(k)
}
/** Scalars and lists of scalars print on one line (flow style). */
function isScalar(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return true
  if (Array.isArray(v)) return v.every((x) => x === null || typeof x !== 'object')
  return Object.keys(v).length === 0
}
/** Every string is double-quoted (JSON escapes are valid YAML), so `no`/`yes` stay strings. */
function scalar(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => JSON.stringify(x)).join(', ')}]`
  if (v !== null && typeof v === 'object') return '{}'
  return JSON.stringify(v)
}
function lines(v: unknown, ind: number): string[] {
  const pad = ' '.repeat(ind)
  if (Array.isArray(v)) {
    return v.flatMap((item) => {
      if (isScalar(item)) return [`${pad}- ${scalar(item)}`]
      const sub = lines(item, ind + 2)
      return [`${pad}- ${sub[0].slice(ind + 2)}`, ...sub.slice(1)]
    })
  }
  return Object.entries(v as Record<string, unknown>).flatMap(([k, val]) =>
    isScalar(val) ? [`${pad}${key(k)}: ${scalar(val)}`] : [`${pad}${key(k)}:`, ...lines(val, ind + 2)],
  )
}

export const SCHEMA_HEADER =
  '# GENERATED by `npm run gen:overlay-schema` (scripts/overlay/gen-schema.ts) from\n' +
  '# src/lib/bikeTags.ts + specs/bike-tag-fixtures.json. Do not edit by hand:\n' +
  '# src/lib/overlaySchema.test.ts fails on any difference.\n'

export function toYaml(v: Record<string, unknown>): string {
  return SCHEMA_HEADER + lines(v, 0).join('\n') + '\n'
}
