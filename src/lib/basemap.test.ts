import { describe, expect, it } from 'vitest'
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import {
  BASEMAP_FONT,
  BASEMAP_SOURCE,
  buildBasemapStyle,
  glyphsUrl,
  LABEL,
  OPENFREEMAP_STYLE,
  PALETTE,
  resolveBasemap,
} from './basemap.ts'
import { INFRA_COLOR } from './explain.ts'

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
