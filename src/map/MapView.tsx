import { useEffect, useRef } from 'react'
import maplibregl from 'maplibre-gl'
import { LAUNCH_REGION } from '../lib/region.ts'

// Prototype basemap only (keyless, OSM-based). Replaced by our own Planetiler -> PMTiles
// build per docs/architecture.md; never add a basemap that needs a client-side API key.
// `VITE_BASEMAP_STYLE` overrides it at build time (the render smoke gate uses this to prove
// it fails on a broken style).
const PROTOTYPE_STYLE =
  import.meta.env.VITE_BASEMAP_STYLE || 'https://tiles.openfreemap.org/styles/liberty'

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

  useEffect(() => {
    if (!container.current) return
    const map = new maplibregl.Map({
      container: container.current,
      style: PROTOTYPE_STYLE,
      center: [...LAUNCH_REGION.center],
      zoom: LAUNCH_REGION.defaultZoom,
      attributionControl: { compact: false },
    })
    map.addControl(new maplibregl.NavigationControl(), 'top-right')
    map.addControl(
      new maplibregl.GeolocateControl({ trackUserLocation: true }),
      'top-right',
    )
    if (QA_ORACLE) {
      const oracle = { map, loaded: false }
      window.__map = oracle
      map.once('load', () => {
        oracle.loaded = true
      })
    }
    return () => {
      if (window.__map?.map === map) delete window.__map
      map.remove()
    }
  }, [])

  return <div ref={container} style={{ position: 'absolute', inset: 0 }} aria-label="Map" />
}
