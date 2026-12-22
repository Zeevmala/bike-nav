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
  /** Where ride.pmtiles is served (default `<base>ride.pmtiles`); 'off' hides the 3D ride. */
  readonly VITE_RIDE_URL?: string
  /** '1' exposes `window.__map` and `window.__ride` for the render gates (`qa:smoke`, `qa:ride`). */
  readonly VITE_QA_ORACLE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** True when public/ride.pmtiles existed when the app was built or the dev server started (vite.config.ts). */
declare const __RIDE_TILES_BUILT__: boolean
