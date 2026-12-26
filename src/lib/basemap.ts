/**
 * Our own basemap: Planetiler (OpenMapTiles schema) → `basemap.pmtiles`, built by
 * `pipeline/build_tiles.sh` and loaded through the `pmtiles://` protocol, plus a style that
 * puts bike infrastructure first. OpenFreeMap stays only as an explicit dev fallback.
 *
 * Pure: no DOM, no MapLibre runtime import (types only), so it is unit-tested in Node.
 */
import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  StyleSpecification,
} from 'maplibre-gl'
import { OVERLAY_CLASSES, type OverlayClass } from './bikeTags.ts'
import { INFRA_COLOR } from './explain.ts'
import { OVERLAY_LAYER, OVERLAY_MIN_ZOOM } from './overlaySchema.ts'

/** OpenFreeMap "liberty": keyless prototype style, kept only behind `VITE_BASEMAP=openfreemap`. */
export const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty'

/** The one font stack the style uses; glyphs are self-hosted under `<base>glyphs/` (Noto Sans). */
export const BASEMAP_FONT = 'Noto Sans Regular'

/** Source id of the PMTiles basemap inside the style. */
export const BASEMAP_SOURCE = 'basemap'

/** Source id of the bike overlay PMTiles (`pipeline/build_overlay.sh`) inside the style. */
export const OVERLAY_SOURCE = 'bike-overlay'

export const OSM_ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>'

export const BASEMAP_ATTRIBUTION =
  '<a href="https://openmaptiles.org/" target="_blank">© OpenMapTiles</a> ' + OSM_ATTRIBUTION

export type Basemap =
  | { kind: 'pmtiles'; url: string }
  | { kind: 'style'; url: string; reason: 'override' | 'openfreemap' }

export interface BasemapEnv {
  /** Unset / 'own' → our PMTiles; 'openfreemap' → dev fallback. Anything else is an error. */
  VITE_BASEMAP?: string
  /** Where `basemap.pmtiles` is served (default `<base>basemap.pmtiles`). */
  VITE_BASEMAP_URL?: string
  /** Full style URL override (QA uses it to prove the smoke gate fails on a broken style). */
  VITE_BASEMAP_STYLE?: string
  /** Where `bike-overlay.pmtiles` is served (default `<base>bike-overlay.pmtiles`); 'off' disables it. */
  VITE_BIKE_OVERLAY_URL?: string
}

/** Pick the basemap from build-time env. `base` is Vite's BASE_URL (ends with `/`). */
export function resolveBasemap(env: BasemapEnv, base = '/'): Basemap {
  if (env.VITE_BASEMAP_STYLE) return { kind: 'style', url: env.VITE_BASEMAP_STYLE, reason: 'override' }
  const mode = env.VITE_BASEMAP || 'own'
  if (mode === 'openfreemap') return { kind: 'style', url: OPENFREEMAP_STYLE, reason: 'openfreemap' }
  if (mode !== 'own') throw new Error(`VITE_BASEMAP must be 'own' or 'openfreemap', got '${mode}'`)
  return { kind: 'pmtiles', url: env.VITE_BASEMAP_URL || `${base}basemap.pmtiles` }
}

/**
 * The bike overlay URL to probe, or null when it is switched off. Only drawn over our own
 * basemap: a foreign style (override / OpenFreeMap) has its own layer ids to replace.
 */
export function resolveOverlay(env: BasemapEnv, base = '/'): string | null {
  if (resolveBasemap(env, base).kind !== 'pmtiles') return null
  if (env.VITE_BIKE_OVERLAY_URL === 'off') return null
  return env.VITE_BIKE_OVERLAY_URL || `${base}bike-overlay.pmtiles`
}

/** Glyph URL template for the self-hosted Noto glyphs. `origin` + `base` make it absolute. */
export function glyphsUrl(origin: string, base = '/'): string {
  return `${origin}${base}glyphs/{fontstack}/{range}.pbf`
}

/** Hebrew first, then the local `name`, then English (CLAUDE.md: labels prefer name:he). */
export const LABEL: ExpressionSpecification = [
  'coalesce',
  ['get', 'name:he'],
  ['get', 'name'],
  ['get', 'name:en'],
  ['get', 'name_en'],
]

/** Dedicated bike infrastructure in the OpenMapTiles transportation layer. */
export const CYCLEWAY_FILTER: FilterSpecification = [
  'any',
  ['==', ['get', 'subclass'], 'cycleway'],
  ['all', ['==', ['get', 'class'], 'path'], ['==', ['get', 'bicycle'], 'designated']],
]

// Palette: a quiet, light canvas so bike infrastructure and the route line carry the colour.
// Busy roads (motorway/trunk/primary) get a warm tint: traffic exposure is visible before
// any route is drawn. The dedicated-cycleway green matches INFRA_COLOR.dedicated.
export const PALETTE = {
  background: '#f4f2ee',
  water: '#a8d1e7',
  park: '#d3e8c4',
  wood: '#c2ddb0',
  residential: '#ece9e3',
  building: '#dedad3',
  buildingOutline: '#cfcac1',
  roadCasing: '#cfc9bf',
  road: '#ffffff',
  busyRoad: '#f6d7b8',
  busyRoadCasing: '#e0a878',
  path: '#a39f98',
  cycleway: '#1a7f37',
  cyclewayHalo: '#ffffff',
  rail: '#b5b0a8',
  label: '#3d3a36',
  labelHalo: '#ffffff',
  waterLabel: '#3f6e8c',
} as const

const isClass = (...classes: string[]): FilterSpecification => [
  'in',
  ['get', 'class'],
  ['literal', classes],
]

const BUSY = ['motorway', 'trunk', 'primary']
const STREETS = ['secondary', 'tertiary', 'minor', 'service', 'track']

/** width ramp by zoom: [z, w, z, w, …] */
const ramp = (...stops: number[]): ExpressionSpecification =>
  ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as unknown as ExpressionSpecification

const notTunnel: FilterSpecification = ['!=', ['get', 'brunnel'], 'tunnel']

function layers(): LayerSpecification[] {
  const s = BASEMAP_SOURCE
  const text = (size: ExpressionSpecification | number) => ({
    'text-field': LABEL,
    'text-font': [BASEMAP_FONT],
    'text-size': size,
  })
  return [
    { id: 'background', type: 'background', paint: { 'background-color': PALETTE.background } },
    {
      id: 'landuse-residential',
      type: 'fill',
      source: s,
      'source-layer': 'landuse',
      filter: isClass('residential', 'suburb', 'neighbourhood'),
      paint: { 'fill-color': PALETTE.residential },
    },
    {
      id: 'landcover-wood',
      type: 'fill',
      source: s,
      'source-layer': 'landcover',
      filter: isClass('wood', 'forest'),
      paint: { 'fill-color': PALETTE.wood },
    },
    {
      id: 'landcover-grass',
      type: 'fill',
      source: s,
      'source-layer': 'landcover',
      filter: isClass('grass', 'farmland'),
      paint: { 'fill-color': PALETTE.park, 'fill-opacity': 0.7 },
    },
    {
      id: 'park',
      type: 'fill',
      source: s,
      'source-layer': 'park',
      paint: { 'fill-color': PALETTE.park },
    },
    {
      id: 'water',
      type: 'fill',
      source: s,
      'source-layer': 'water',
      paint: { 'fill-color': PALETTE.water },
    },
    {
      id: 'waterway',
      type: 'line',
      source: s,
      'source-layer': 'waterway',
      paint: { 'line-color': PALETTE.water, 'line-width': ramp(10, 0.5, 16, 4) },
    },
    {
      id: 'building',
      type: 'fill',
      source: s,
      'source-layer': 'building',
      minzoom: 14,
      paint: { 'fill-color': PALETTE.building, 'fill-outline-color': PALETTE.buildingOutline },
    },
    {
      id: 'rail',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      filter: ['all', isClass('rail', 'transit'), notTunnel],
      paint: { 'line-color': PALETTE.rail, 'line-width': ramp(10, 0.5, 16, 2), 'line-dasharray': [3, 2] },
    },
    {
      id: 'path',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      minzoom: 14,
      filter: ['all', isClass('path'), ['!', CYCLEWAY_FILTER], notTunnel],
      paint: { 'line-color': PALETTE.path, 'line-width': ramp(14, 0.5, 18, 2), 'line-dasharray': [2, 2] },
    },
    {
      id: 'street-casing',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      filter: ['all', isClass(...STREETS), notTunnel],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': PALETTE.roadCasing, 'line-width': ramp(12, 1, 18, 18) },
    },
    {
      id: 'street',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      filter: ['all', isClass(...STREETS), notTunnel],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': PALETTE.road, 'line-width': ramp(12, 0.5, 18, 15) },
    },
    {
      id: 'busy-road-casing',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      filter: ['all', isClass(...BUSY), notTunnel],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': PALETTE.busyRoadCasing, 'line-width': ramp(8, 1, 18, 24) },
    },
    {
      id: 'busy-road',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      filter: ['all', isClass(...BUSY), notTunnel],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': PALETTE.busyRoad, 'line-width': ramp(8, 0.5, 18, 20) },
    },
    // Bike infrastructure on top of every road so it reads as the network, not decoration.
    {
      id: 'cycleway-halo',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      filter: CYCLEWAY_FILTER,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': PALETTE.cyclewayHalo, 'line-width': ramp(11, 2, 18, 9) },
    },
    {
      id: 'cycleway',
      type: 'line',
      source: s,
      'source-layer': 'transportation',
      filter: CYCLEWAY_FILTER,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': PALETTE.cycleway, 'line-width': ramp(11, 1, 18, 5) },
    },
    {
      id: 'bicycle-poi',
      type: 'circle',
      source: s,
      'source-layer': 'poi',
      minzoom: 15,
      filter: ['==', ['get', 'class'], 'bicycle'],
      paint: {
        'circle-color': PALETTE.cycleway,
        'circle-radius': 4,
        'circle-stroke-color': PALETTE.cyclewayHalo,
        'circle-stroke-width': 1.5,
      },
    },
    {
      id: 'water-name',
      type: 'symbol',
      source: s,
      'source-layer': 'water_name',
      layout: { ...text(13), 'symbol-placement': 'point' },
      paint: { 'text-color': PALETTE.waterLabel, 'text-halo-color': PALETTE.labelHalo, 'text-halo-width': 1.2 },
    },
    {
      id: 'street-name',
      type: 'symbol',
      source: s,
      'source-layer': 'transportation_name',
      minzoom: 14,
      layout: { ...text(ramp(14, 10, 18, 14)), 'symbol-placement': 'line' },
      paint: { 'text-color': PALETTE.label, 'text-halo-color': PALETTE.labelHalo, 'text-halo-width': 1.5 },
    },
    {
      id: 'place-neighbourhood',
      type: 'symbol',
      source: s,
      'source-layer': 'place',
      minzoom: 13,
      filter: isClass('suburb', 'quarter', 'neighbourhood'),
      layout: { ...text(12), 'text-transform': 'none' },
      paint: { 'text-color': PALETTE.label, 'text-halo-color': PALETTE.labelHalo, 'text-halo-width': 1.5 },
    },
    {
      id: 'place-city',
      type: 'symbol',
      source: s,
      'source-layer': 'place',
      filter: isClass('city', 'town'),
      layout: text(ramp(8, 12, 14, 18)),
      paint: { 'text-color': PALETTE.label, 'text-halo-color': PALETTE.labelHalo, 'text-halo-width': 2 },
    },
  ] as LayerSpecification[]
}

/** The basemap's own bike layers; the overlay replaces them (one source of truth on screen). */
export const BASEMAP_BIKE_LAYERS: readonly string[] = ['cycleway-halo', 'cycleway']

/** +1 right of the OSM way direction, −1 left, 0 for `both` (drawn centred). */
const SIDE_SIGN: ExpressionSpecification = ['match', ['get', 'side'], 'right', 1, 'left', -1, 0]

/** Zoom stops of the overlay's width ramps (exponential between them, clamped outside). */
export const OVERLAY_WIDTH_ZOOMS = [12, 18] as const

/**
 * How each overlay class is drawn: colour, and line / halo width in px at `OVERLAY_WIDTH_ZOOMS`.
 * Dedicated is the wider, stronger line; a painted lane is thinner; a path shared with
 * pedestrians sits between them (car-free, but slower than a dedicated path). The one table
 * behind both the style below and the map legend (`legend.ts`), so they cannot drift apart.
 */
export const OVERLAY_LINE: Record<OverlayClass, { color: string; width: readonly [number, number]; halo: readonly [number, number] }> = {
  dedicated: { color: INFRA_COLOR.dedicated, width: [1.25, 5], halo: [2.5, 9] },
  lane: { color: INFRA_COLOR.lane, width: [1, 3.5], halo: [2, 6.5] },
  shared_path: { color: INFRA_COLOR.shared_path, width: [1.1, 4.25], halo: [2.25, 7.5] },
}

/** Per-class value from `OVERLAY_LINE`; a class the table does not know falls back to `lane`. */
const byClass = (pick: (c: OverlayClass) => number): ExpressionSpecification =>
  ['match', ['get', 'class'], 'dedicated', pick('dedicated'), 'shared_path', pick('shared_path'), pick('lane')]

/** Zoom ramp whose stop values are data expressions (zoom must stay the outer input). */
const dataRamp = (...stops: (number | ExpressionSpecification)[]): ExpressionSpecification =>
  ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as unknown as ExpressionSpecification

/**
 * Overlay offset: one-sided infrastructure sits at the kerb, about half a street width from
 * the centreline (street width ramps 0.5 → 15 px over z12 → z18). Positive line-offset is to
 * the right of the line direction, which Planetiler keeps as the OSM way direction.
 */
export const OVERLAY_OFFSET: ExpressionSpecification = dataRamp(
  12, ['*', SIDE_SIGN, 1],
  18, ['*', SIDE_SIGN, 8],
)

export const OVERLAY_COLOR = [
  'match',
  ['get', 'class'],
  ...OVERLAY_CLASSES.flatMap((c) => [c, OVERLAY_LINE[c].color]),
  INFRA_COLOR.unknown,
] as unknown as ExpressionSpecification

const widthRamp = (key: 'width' | 'halo'): ExpressionSpecification =>
  dataRamp(...OVERLAY_WIDTH_ZOOMS.flatMap((z, i) => [z, byClass((c) => OVERLAY_LINE[c][key][i])]))

/** Halo + line for the `bike` layer of the overlay tileset. */
export function overlayLayers(): LayerSpecification[] {
  const common = {
    type: 'line' as const,
    source: OVERLAY_SOURCE,
    'source-layer': OVERLAY_LAYER,
    minzoom: OVERLAY_MIN_ZOOM,
    layout: { 'line-join': 'round' as const, 'line-cap': 'round' as const },
  }
  return [
    {
      ...common,
      id: 'bike-halo',
      paint: {
        'line-color': PALETTE.cyclewayHalo,
        'line-width': widthRamp('halo'),
        'line-offset': OVERLAY_OFFSET,
      },
    },
    {
      ...common,
      id: 'bike',
      paint: {
        'line-color': OVERLAY_COLOR,
        'line-width': widthRamp('width'),
        'line-offset': OVERLAY_OFFSET,
      },
    },
  ]
}

/**
 * The bike-first style over our PMTiles. URLs must be absolute (http… or /…). With
 * `overlayUrl`, the bike overlay source is added and its layers take the place of the
 * basemap's own cycleway layers: above every road and its casing, below the labels, and
 * below the route line (added at runtime on top). Without it the basemap draws its own.
 */
export function buildBasemapStyle(opts: {
  pmtilesUrl: string
  glyphs: string
  overlayUrl?: string | null
}): StyleSpecification {
  const sources: StyleSpecification['sources'] = {
    [BASEMAP_SOURCE]: {
      type: 'vector',
      url: `pmtiles://${opts.pmtilesUrl}`,
      attribution: BASEMAP_ATTRIBUTION,
    },
  }
  let styleLayers = layers()
  if (opts.overlayUrl) {
    sources[OVERLAY_SOURCE] = { type: 'vector', url: `pmtiles://${opts.overlayUrl}`, attribution: OSM_ATTRIBUTION }
    const at = styleLayers.findIndex((l) => l.id === BASEMAP_BIKE_LAYERS[0])
    styleLayers = [
      ...styleLayers.slice(0, at).filter((l) => !BASEMAP_BIKE_LAYERS.includes(l.id)),
      ...overlayLayers(),
      ...styleLayers.slice(at).filter((l) => !BASEMAP_BIKE_LAYERS.includes(l.id)),
    ]
  }
  return {
    version: 8,
    name: 'bike-nav basemap v0',
    glyphs: opts.glyphs,
    sources,
    layers: styleLayers,
  }
}
