import { useEffect, useRef } from 'react'
import maplibregl from 'maplibre-gl'
import { LAUNCH_REGION } from '../lib/region.ts'

// Prototype basemap only (keyless, OSM-based). Replaced by our own Planetiler -> PMTiles
// build per docs/architecture.md; never add a basemap that needs a client-side API key.
const PROTOTYPE_STYLE = 'https://tiles.openfreemap.org/styles/liberty'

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
    return () => map.remove()
  }, [])

  return <div ref={container} style={{ position: 'absolute', inset: 0 }} aria-label="Map" />
}
