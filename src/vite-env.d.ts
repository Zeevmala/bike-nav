/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional basemap style URL override (keyless styles only). */
  readonly VITE_BASEMAP_STYLE?: string
  /** Valhalla base URL for `/route` (default http://localhost:8002). */
  readonly VITE_ROUTING_URL?: string
  /** '1' exposes `window.__map` for the render smoke gate. */
  readonly VITE_QA_ORACLE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
