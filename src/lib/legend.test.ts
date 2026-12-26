import { describe, expect, it } from 'vitest'
import { expression, latest } from '@maplibre/maplibre-gl-style-spec'
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl'
import { buildBasemapStyle, glyphsUrl, OVERLAY_SOURCE } from './basemap.ts'
import { OVERLAY_CLASSES } from './bikeTags.ts'
import { INFRA_COLOR, INFRA_LABEL_HE } from './explain.ts'
import { LEGEND_ZOOM, legendRows } from './legend.ts'

const base = { pmtilesUrl: 'http://127.0.0.1:4179/basemap.pmtiles', glyphs: glyphsUrl('http://127.0.0.1:4179') }
const basemapOnly = buildBasemapStyle(base)
const withOverlay = buildBasemapStyle({ ...base, overlayUrl: 'http://127.0.0.1:4179/bike-overlay.pmtiles' })

type LineLayer = LayerSpecification & { paint: Record<string, unknown> }
const layer = (s: StyleSpecification, id: string) => s.layers.find((l) => l.id === id) as LineLayer

/** Evaluate a line paint property as MapLibre does, for a feature of this class. */
function evalPaint(prop: 'line-width' | 'line-color', value: unknown, cls?: string) {
  const spec = (latest as unknown as { paint_line: Record<string, never> }).paint_line[prop]
  const parsed = expression.createPropertyExpression(value, spec)
  if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value))
  const out = parsed.value.evaluate({ zoom: LEGEND_ZOOM }, { type: 'LineString', properties: { class: cls } } as never)
  return typeof out === 'object' && out !== null && 'r' in out ? (out as { toString(): string }).toString() : out
}

/** The class values a `['match', ['get', 'class'], label, value, …, fallback]` expression names. */
function matchedClasses(expr: unknown): string[] {
  const e = expr as unknown[]
  expect(e.slice(0, 2)).toEqual(['match', ['get', 'class']])
  return e.slice(2, -1).filter((_, i) => i % 2 === 0).flatMap((label) => label as string | string[])
}

describe('overlay legend ↔ map style parity', () => {
  const rows = legendRows('overlay')

  it('has one row per class the overlay draws, and no row for a class it does not', () => {
    const drawn = matchedClasses(layer(withOverlay, 'bike').paint['line-color'])
    expect(rows.map((r) => r.key).sort()).toEqual([...drawn].sort())
    // … and those are the classes the tiles carry (the overlay schema's vocabulary).
    expect(rows.map((r) => r.key)).toEqual([...OVERLAY_CLASSES])
    // Every layer on the overlay source is one the legend reads its swatch from.
    const overlayIds = withOverlay.layers.filter((l) => 'source' in l && l.source === OVERLAY_SOURCE).map((l) => l.id)
    expect(overlayIds).toEqual(['bike-halo', 'bike'])
  })

  it('draws each swatch as the map draws the line: colour, width and halo at the legend zoom', () => {
    const bike = layer(withOverlay, 'bike').paint
    const halo = layer(withOverlay, 'bike-halo').paint
    for (const r of rows) {
      expect(evalPaint('line-color', r.color)).toBe(evalPaint('line-color', bike['line-color'], r.key))
      expect(r.width).toBe(evalPaint('line-width', bike['line-width'], r.key))
      expect(evalPaint('line-color', r.haloColor)).toBe(evalPaint('line-color', halo['line-color'], r.key))
      expect(r.haloWidth).toBe(evalPaint('line-width', halo['line-width'], r.key))
    }
    // The style uses no dashes; a dash added to the map must be added to the swatch too.
    for (const paint of [bike, halo]) expect(paint).not.toHaveProperty('line-dasharray')
  })

  it('never shows the fallback colour of an unlisted class as if it were a legend class', () => {
    const fallback = evalPaint('line-color', layer(withOverlay, 'bike').paint['line-color'], 'not-a-class')
    for (const r of rows) expect(evalPaint('line-color', r.color)).not.toBe(fallback)
  })

  it('labels and colours come from the trip breakdown legend’s tables', () => {
    for (const r of rows) {
      expect(r.label).toBe(INFRA_LABEL_HE[r.key])
      expect(r.color).toBe(INFRA_COLOR[r.key])
      expect(r.label).toMatch(/[\u0590-\u05FF]/)
    }
    expect(new Set(rows.map((r) => r.label)).size).toBe(rows.length)
  })

  it('tells classes apart by more than hue: no two swatches share a line width', () => {
    expect(new Set(rows.map((r) => r.width)).size).toBe(rows.length)
  })
})

describe('legend without the overlay', () => {
  it('lists only the dedicated class the basemap’s own cycleway layers draw, as they draw it', () => {
    const rows = legendRows('basemap')
    expect(rows.map((r) => r.key)).toEqual(['dedicated'])
    expect(basemapOnly.layers.some((l) => 'source' in l && l.source === OVERLAY_SOURCE)).toBe(false)
    const [r] = rows
    expect(evalPaint('line-color', r.color)).toBe(evalPaint('line-color', layer(basemapOnly, 'cycleway').paint['line-color']))
    expect(r.width).toBe(evalPaint('line-width', layer(basemapOnly, 'cycleway').paint['line-width']))
    expect(evalPaint('line-color', r.haloColor)).toBe(evalPaint('line-color', layer(basemapOnly, 'cycleway-halo').paint['line-color']))
    expect(r.haloWidth).toBe(evalPaint('line-width', layer(basemapOnly, 'cycleway-halo').paint['line-width']))
  })

  it('has no rows over a foreign style, whose bike layers are not ours to describe', () => {
    expect(legendRows('foreign')).toEqual([])
  })
})
