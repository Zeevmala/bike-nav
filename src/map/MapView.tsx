import { useEffect, useRef, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import maplibregl from 'maplibre-gl'
import { PMTiles, Protocol } from 'pmtiles'
import { buildBasemapStyle, glyphsUrl, resolveBasemap, resolveOverlay } from '../lib/basemap.ts'
import { INFRA_CLASSES, INFRA_COLOR } from '../lib/explain.ts'
import { legendRows, type BikeLayers } from '../lib/legend.ts'
import { LAUNCH_REGION } from '../lib/region.ts'
import { useRide } from '../state/ride.ts'
import { useTrip } from '../state/trip.ts'
import MapLegend from './MapLegend.tsx'

// Basemap: our own Planetiler → PMTiles build (`pipeline/build_tiles.sh` → public/basemap.pmtiles)
// with the bike-first style from src/lib/basemap.ts. `VITE_BASEMAP=openfreemap` is the dev
// fallback when no tiles are built; `VITE_BASEMAP_STYLE` overrides the style URL (the render
// smoke gate uses it to prove it fails on a broken style). Never a basemap that needs a key.
// The bike overlay (`pipeline/build_overlay.sh` → public/bike-overlay.pmtiles) replaces the
// basemap's own cycleway layers when its file is there; `VITE_BIKE_OVERLAY_URL=off` drops it.
const BASEMAP = resolveBasemap(import.meta.env, import.meta.env.BASE_URL)
const OVERLAY = resolveOverlay(import.meta.env, import.meta.env.BASE_URL)

// PMTiles are read straight from the static file via HTTP range requests.
const pmtilesProtocol = new Protocol()
maplibregl.addProtocol('pmtiles', pmtilesProtocol.tile)

const abs = (u: string) => new URL(u, window.location.href).href

/**
 * Read the overlay's PMTiles header once. Missing or unreadable → basemap-only (its own
 * cycleway layers), with a warning in dev only: an optional layer is never an app error.
 * On success the instance is shared with the protocol, so the header is not fetched twice.
 */
async function probeOverlay(url: string): Promise<boolean> {
  const tiles = new PMTiles(url)
  try {
    await tiles.getHeader()
    pmtilesProtocol.add(tiles)
    return true
  } catch (err) {
    if (import.meta.env.DEV) console.warn(`bike overlay unavailable at ${url}, drawing basemap only:`, err)
    return false
  }
}

/** The style to load, and which bike layers it draws (what the legend has to explain). */
async function basemapStyle(): Promise<{ style: string | maplibregl.StyleSpecification; bike: BikeLayers }> {
  if (BASEMAP.kind === 'style') return { style: BASEMAP.url, bike: 'foreign' }
  const probed = OVERLAY ? abs(OVERLAY) : null
  const overlayUrl = probed && (await probeOverlay(probed)) ? probed : null
  const style = buildBasemapStyle({
    pmtilesUrl: abs(BASEMAP.url),
    glyphs: glyphsUrl(window.location.origin, import.meta.env.BASE_URL),
    overlayUrl,
  })
  return { style, bike: overlayUrl ? 'overlay' : 'basemap' }
}

// QA oracle for `npm run qa:smoke`: exposes the map and whether its `load` event fired.
// Only present in dev or in a build made with VITE_QA_ORACLE=1, never in a normal build.
const QA_ORACLE = import.meta.env.DEV || import.meta.env.VITE_QA_ORACLE === '1'

declare global {
  interface Window {
    __map?: { map: maplibregl.Map; loaded: boolean }
  }
}

// Hebrew/Arabic labels need the RTL text plugin, registered once before any map renders.
const RTL_PLUGIN =
  'https://unpkg.com/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js'
if (maplibregl.getRTLTextPluginStatus() === 'unavailable') {
  void maplibregl.setRTLTextPlugin(RTL_PLUGIN, true)
}

export default function MapView() {
  const container = useRef<HTMLDivElement>(null)
  const [bike, setBike] = useState<BikeLayers | null>(null)

  useEffect(() => {
    const el = container.current
    if (!el) return
    let cancelled = false
    let teardown = () => {}
    void basemapStyle().then(({ style, bike }) => {
      if (cancelled) return
      setBike(bike)
      teardown = mountMap(el, style)
    })
    return () => {
      cancelled = true
      teardown()
    }
  }, [])

  return (
    <>
      <div ref={container} style={{ position: 'absolute', inset: 0 }} aria-label="Map" />
      {bike && <MapLegend rows={legendRows(bike)} />}
    </>
  )
}

/** Create the map in `el`; returns its teardown. */
function mountMap(el: HTMLDivElement, style: string | maplibregl.StyleSpecification): () => void {
  const map = new maplibregl.Map({
    container: el,
    style,
    center: [...LAUNCH_REGION.center],
    zoom: LAUNCH_REGION.defaultZoom,
    attributionControl: { compact: false },
  })
  map.addControl(new maplibregl.NavigationControl(), 'top-right')
  map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true }), 'top-right')
  // A→B: taps set origin then destination; the trip store fetches the route.
  map.on('click', (e) => useTrip.getState().tap([e.lngLat.lng, e.lngLat.lat]))
  // The 3D ride starts where the map is looking.
  map.on('moveend', () => {
    const c = map.getCenter()
    useRide.getState().setMapCenter([c.lng, c.lat])
  })
  const unbindTrip = bindTripLayers(map)
  if (QA_ORACLE) {
    const oracle = { map, loaded: false }
    window.__map = oracle
    map.once('load', () => {
      oracle.loaded = true
    })
  }
  return () => {
    unbindTrip()
    if (window.__map?.map === map) delete window.__map
    map.remove()
  }
}

const ROUTE_SOURCE = 'trip-route'
const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }

/** Mirror the trip store onto the map: origin/destination markers and the route line. */
function bindTripLayers(map: maplibregl.Map): () => void {
  const origin = new maplibregl.Marker({ color: '#1a7f37' })
  const destination = new maplibregl.Marker({ color: '#cf222e' })

  const ensureLayer = () => {
    if (map.getSource(ROUTE_SOURCE)) return
    map.addSource(ROUTE_SOURCE, { type: 'geojson', data: EMPTY })
    map.addLayer({
      id: 'trip-route-casing',
      type: 'line',
      source: ROUTE_SOURCE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 9 },
    })
    map.addLayer({
      id: 'trip-route-line',
      type: 'line',
      source: ROUTE_SOURCE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      // Coloured by infrastructure class once the explanation arrives; plain blue before.
      paint: {
        'line-color': [
          'match',
          ['get', 'infra'],
          ...INFRA_CLASSES.flatMap((k) => [k, INFRA_COLOR[k]]),
          '#0969da',
        ] as unknown as maplibregl.ExpressionSpecification,
        'line-width': 5,
      },
    })
  }

  const render = () => {
    const { origin: o, destination: d, route, explanation } = useTrip.getState()
    if (o) origin.setLngLat([...o]).addTo(map)
    else origin.remove()
    if (d) destination.setLngLat([...d]).addTo(map)
    else destination.remove()
    if (!map.isStyleLoaded() && !map.getSource(ROUTE_SOURCE)) return
    ensureLayer()
    const src = map.getSource(ROUTE_SOURCE) as maplibregl.GeoJSONSource
    let data: FeatureCollection = EMPTY
    if (route && explanation?.segments.length) {
      data = {
        type: 'FeatureCollection',
        features: explanation.segments.map((s) => ({
          type: 'Feature',
          properties: { infra: s.infra, surface: s.surface, names: s.names.join(', '), km: s.km },
          geometry: { type: 'LineString', coordinates: s.coordinates },
        })),
      }
    } else if (route) {
      data = {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.coordinates } }],
      }
    }
    src.setData(data)
  }

  map.on('load', render)
  const unsubscribe = useTrip.subscribe(render)
  return () => {
    unsubscribe()
    map.off('load', render)
    origin.remove()
    destination.remove()
  }
}
