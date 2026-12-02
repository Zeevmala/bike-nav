/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional basemap style URL override (keyless styles only; QA uses it). */
  readonly VITE_BASEMAP_STYLE?: string
  /** 'own' (default: our PMTiles) or 'openfreemap' (dev fallback when no tiles are built). */
  readonly VITE_BASEMAP?: string
  /** Where basemap.pmtiles is served (default `<base>basemap.pmtiles`). */
  readonly VITE_BASEMAP_URL?: string
  /** Valhalla base URL for `/route`; 'off' disables. Unset: localhost:8002 in dev, no routing in a build. */
  readonly VITE_ROUTING_URL?: string
  /** '1' exposes `window.__map` for the render smoke gate. */
  readonly VITE_QA_ORACLE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
