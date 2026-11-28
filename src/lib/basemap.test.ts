import { describe, expect, it } from 'vitest'
import { expression, latest, validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl'
import {
  BASEMAP_BIKE_LAYERS,
  BASEMAP_FONT,
  BASEMAP_SOURCE,
  buildBasemapStyle,
  glyphsUrl,
  LABEL,
  OPENFREEMAP_STYLE,
  OVERLAY_SOURCE,
  PALETTE,
  resolveBasemap,
  resolveOverlay,
} from './basemap.ts'
import { INFRA_COLOR } from './explain.ts'
import { OVERLAY_CLASSES } from './bikeTags.ts'
import { OVERLAY_LAYER, OVERLAY_MIN_ZOOM } from './overlaySchema.ts'

const style = buildBasemapStyle({
  pmtilesUrl: 'http://127.0.0.1:4179/basemap.pmtiles',
  glyphs: glyphsUrl('http://127.0.0.1:4179'),
})

describe('resolveBasemap', () => {
  it('defaults to our own PMTiles under the Vite base', () => {
    expect(resolveBasemap({})).toEqual({ kind: 'pmtiles', url: '/basemap.pmtiles' })
    expect(resolveBasemap({}, '/app/')).toEqual({ kind: 'pmtiles', url: '/app/basemap.pmtiles' })
    expect(resolveBasemap({ VITE_BASEMAP: 'own', VITE_BASEMAP_URL: 'https://cdn.example/t.pmtiles' })).toEqual({
      kind: 'pmtiles',
      url: 'https://cdn.example/t.pmtiles',
    })
  })

  it('keeps OpenFreeMap only behind the explicit dev fallback flag', () => {
    expect(resolveBasemap({ VITE_BASEMAP: 'openfreemap' })).toEqual({
      kind: 'style',
      url: OPENFREEMAP_STYLE,
      reason: 'openfreemap',
    })
  })

  it('lets a style override win (QA proves the gate fails on a broken style)', () => {
    expect(resolveBasemap({ VITE_BASEMAP_STYLE: 'http://x/404.json', VITE_BASEMAP: 'openfreemap' })).toEqual({
      kind: 'style',
      url: 'http://x/404.json',
      reason: 'override',
    })
  })

  it('rejects an unknown basemap mode instead of silently falling back', () => {
    expect(() => resolveBasemap({ VITE_BASEMAP: 'mapbox' })).toThrow(/VITE_BASEMAP/)
  })
})

describe('buildBasemapStyle', () => {
  it('is a valid MapLibre style', () => {
    expect(validateStyleMin(style)).toEqual([])
  })

  it('reads the PMTiles through the pmtiles:// protocol and credits OSM', () => {
    const src = style.sources[BASEMAP_SOURCE]
    expect(src).toMatchObject({ type: 'vector', url: 'pmtiles://http://127.0.0.1:4179/basemap.pmtiles' })
    expect(JSON.stringify(src)).toContain('© OpenStreetMap contributors')
  })

  it('needs no API key and no third-party host for glyphs', () => {
    expect(style.glyphs).toBe('http://127.0.0.1:4179/glyphs/{fontstack}/{range}.pbf')
    expect(JSON.stringify(style)).not.toMatch(/key=|access_token|openfreemap/i)
  })

  it('labels prefer name:he, then name, with name:en available', () => {
    expect(LABEL.slice(0, 4)).toEqual(['coalesce', ['get', 'name:he'], ['get', 'name'], ['get', 'name:en']])
    const symbols = style.layers.filter((l) => l.type === 'symbol')
    expect(symbols.length).toBeGreaterThan(0)
    for (const l of symbols) {
      expect(l.layout?.['text-field']).toEqual(LABEL)
      expect(l.layout?.['text-font']).toEqual([BASEMAP_FONT])
    }
  })

  it('draws bike infrastructure above every road, in the dedicated-infra colour', () => {
    const ids = style.layers.map((l) => l.id)
    const cycleway = ids.indexOf('cycleway')
    for (const road of ['street', 'street-casing', 'busy-road', 'busy-road-casing', 'path']) {
      expect(ids.indexOf(road)).toBeGreaterThanOrEqual(0)
      expect(ids.indexOf(road)).toBeLessThan(cycleway)
    }
    expect(PALETTE.cycleway).toBe(INFRA_COLOR.dedicated)
  })

  it('every layer uses OpenMapTiles source-layers only', () => {
    const omt = new Set([
      'water', 'waterway', 'landcover', 'landuse', 'park', 'building', 'transportation',
      'transportation_name', 'place', 'water_name', 'poi',
    ])
    for (const l of style.layers) {
      if (l.type === 'background') continue
      expect(omt.has((l as { 'source-layer': string })['source-layer'])).toBe(true)
    }
  })
})

const withOverlay = buildBasemapStyle({
  pmtilesUrl: 'http://127.0.0.1:4179/basemap.pmtiles',
  glyphs: glyphsUrl('http://127.0.0.1:4179'),
  overlayUrl: 'http://127.0.0.1:4179/bike-overlay.pmtiles',
})
const ids = (s: StyleSpecification) => s.layers.map((l) => l.id)
const layer = (s: StyleSpecification, id: string) => s.layers.find((l) => l.id === id) as LayerSpecification & {
  paint: Record<string, unknown>
}

/** Evaluate a line paint property at a zoom for a feature with these properties. */
function evalPaint(prop: 'line-offset' | 'line-width' | 'line-color', value: unknown, zoom: number, props: object) {
  const spec = (latest as unknown as { paint_line: Record<string, never> }).paint_line[prop]
  const parsed = expression.createPropertyExpression(value, spec)
  if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value))
  const out = parsed.value.evaluate({ zoom }, { type: 'LineString', properties: props } as never)
  return typeof out === 'object' && out !== null && 'r' in out ? (out as { toString(): string }).toString() : out
}

describe('resolveOverlay', () => {
  it('probes <base>bike-overlay.pmtiles over our own basemap by default', () => {
    expect(resolveOverlay({})).toBe('/bike-overlay.pmtiles')
    expect(resolveOverlay({}, '/app/')).toBe('/app/bike-overlay.pmtiles')
    expect(resolveOverlay({ VITE_BIKE_OVERLAY_URL: 'https://cdn.example/b.pmtiles' })).toBe('https://cdn.example/b.pmtiles')
  })

  it('is off on request and over a foreign style (its layer ids are not ours to replace)', () => {
    expect(resolveOverlay({ VITE_BIKE_OVERLAY_URL: 'off' })).toBeNull()
    expect(resolveOverlay({ VITE_BASEMAP: 'openfreemap' })).toBeNull()
    expect(resolveOverlay({ VITE_BASEMAP_STYLE: 'http://x/style.json' })).toBeNull()
  })
})

describe('bike overlay layers', () => {
  it('is a valid style with the overlay as a second pmtiles:// source crediting OSM', () => {
    expect(validateStyleMin(withOverlay)).toEqual([])
    expect(withOverlay.sources[OVERLAY_SOURCE]).toMatchObject({
      type: 'vector',
      url: 'pmtiles://http://127.0.0.1:4179/bike-overlay.pmtiles',
    })
    expect(JSON.stringify(withOverlay.sources[OVERLAY_SOURCE])).toContain('© OpenStreetMap contributors')
  })

  it('replaces the basemap cycleway layers (one source of truth on screen)', () => {
    for (const id of BASEMAP_BIKE_LAYERS) {
      expect(ids(style)).toContain(id)
      expect(ids(withOverlay)).not.toContain(id)
    }
    const bike = withOverlay.layers.filter((l) => 'source' in l && l.source === OVERLAY_SOURCE)
    expect(bike.map((l) => l.id)).toEqual(['bike-halo', 'bike'])
    for (const l of bike) {
      expect(l).toMatchObject({ type: 'line', 'source-layer': OVERLAY_LAYER, minzoom: OVERLAY_MIN_ZOOM })
    }
  })

  it('draws above every road and its casing, below every label', () => {
    const order = ids(withOverlay)
    const halo = order.indexOf('bike-halo')
    for (const road of ['street', 'street-casing', 'busy-road', 'busy-road-casing', 'path']) {
      expect(order.indexOf(road)).toBeLessThan(halo)
    }
    const symbols = withOverlay.layers.filter((l) => l.type === 'symbol').map((l) => order.indexOf(l.id))
    expect(Math.min(...symbols)).toBeGreaterThan(order.indexOf('bike'))
  })

  it('colours each class from INFRA_COLOR', () => {
    const color = layer(withOverlay, 'bike').paint['line-color']
    const rgb = (hex: string) => evalPaint('line-color', hex, 16, {})
    expect(evalPaint('line-color', color, 16, { class: 'dedicated' })).toBe(rgb(INFRA_COLOR.dedicated))
    expect(evalPaint('line-color', color, 16, { class: 'lane' })).toBe(rgb(INFRA_COLOR.lane))
    expect(evalPaint('line-color', color, 16, { class: 'shared_path' })).toBe(rgb(INFRA_COLOR.shared_path))
    // every overlay class gets its own colour, never the unknown fallback
    for (const cls of OVERLAY_CLASSES) expect(evalPaint('line-color', color, 16, { class: cls })).not.toBe(rgb(INFRA_COLOR.unknown))
  })

  it('offsets right-side infra to the right of the way direction, left to the left, both centred', () => {
    for (const id of ['bike', 'bike-halo']) {
      const offset = layer(withOverlay, id).paint['line-offset']
      for (const z of [13, 16, 18]) {
        const at = (side: string) => evalPaint('line-offset', offset, z, { class: 'lane', side }) as number
        expect(at('right')).toBeGreaterThan(0)
        expect(at('left')).toBe(-at('right'))
        expect(at('both')).toBe(0)
      }
      const at = (z: number) => evalPaint('line-offset', offset, z, { side: 'right' }) as number
      expect(at(18)).toBeGreaterThan(at(14))
    }
  })

  it('ramps widths with zoom; a painted lane is thinner than a dedicated path; halo wider than line', () => {
    const w = (id: string, z: number, cls: string) =>
      evalPaint('line-width', layer(withOverlay, id).paint['line-width'], z, { class: cls }) as number
    for (const cls of OVERLAY_CLASSES) {
      expect(w('bike', 18, cls)).toBeGreaterThan(w('bike', 13, cls))
      for (const z of [12, 15, 18]) expect(w('bike-halo', z, cls)).toBeGreaterThan(w('bike', z, cls))
    }
    expect(w('bike', 16, 'lane')).toBeLessThan(w('bike', 16, 'dedicated'))
    expect(w('bike', 16, 'shared_path')).toBeLessThan(w('bike', 16, 'dedicated'))
    expect(w('bike', 16, 'shared_path')).toBeGreaterThan(w('bike', 16, 'lane'))
  })

  it('without the overlay, the basemap keeps its own cycleway layers and no overlay source', () => {
    expect(style.sources[OVERLAY_SOURCE]).toBeUndefined()
    expect(ids(style).filter((id) => id.startsWith('bike'))).toEqual([])
  })
})
