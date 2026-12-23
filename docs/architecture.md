# Architecture — `bike-nav`

## 1. Scope

Bicycle routing + map for the Tel Aviv-Yafo metro. Web app first (mobile browser / PWA);
native shells later if needed.

## 2. System decisions

| Layer | Choice | Status | Why |
|---|---|---|---|
| Source data | **OSM**, Geofabrik `israel-and-palestine` extract | locked | Best open bike-infrastructure coverage; Tel Aviv is well mapped. |
| Routing engine | **Valhalla** (self-hosted, Docker) | locked | Dynamic per-request costing (no graph rebuild to retune), `bicycle` costing with `use_roads` / `use_hills` / `avoid_bad_surfaces`, `trace_attributes` for per-edge explanations. Runner-up: GraphHopper (custom models). |
| Differentiator | **Cost function**: traffic stress, infrastructure type, surface, grade, barriers | locked | This is where we beat Google; it must be testable against a golden route set. |
| Map client | **MapLibre GL JS** | locked | Open, vector, RTL plugin, PMTiles protocol. |
| Basemap | **Planetiler → PMTiles** on static hosting (`pipeline/build_tiles.sh`, OpenMapTiles schema, self-hosted Noto glyphs); OpenFreeMap only as a dev fallback flag | locked (own tiles since 2026-11-20) | Own the cartography (bike infra emphasis); no tile API keys. |
| Bike overlay | **Separate Planetiler YAML tileset** (`bike-overlay.pmtiles`, one `bike` layer: class, side, surface) over the unmodified OMT basemap | decided 2026-11-24 (queued) | OMT drops painted lanes; a YAML schema avoids a Java profile. One classification table (`src/lib/bikeTags.ts`) feeds tiles, style and route explanation, and a live gate checks tiles against Valhalla's edges, so the map never draws a lane the router does not count. |
| 3D ride | **Own z15 tileset** (`ride.pmtiles`, Planetiler YAML, raw tags) → geometry built in a web worker in a local Transverse Mercator frame → **three.js** in a lazy chunk; heights keep their source | approved 2026-12-23 ([design](designs/ride-3d.md)) | Street-level preview of the city and of a planned route, with bike infrastructure in the router's own classes. |
| User data | Separate store from OSM-derived data | locked | ODbL share-alike boundary. |
| Hosting / deploy | — | **open** | Private repo + Valhalla server rule out pure GitHub Pages. Decide before first public build. |
| Geocoding (Hebrew/English search) | — | **open** | Candidates: self-hosted Photon or Nominatim on the same extract. |

## 3. Data flow (target)

```
Geofabrik israel-and-palestine.osm.pbf (pinned date)
  ├─► Valhalla build (bicycle tiles, elevation) ─► /route, /trace_attributes
  ├─► Planetiler (TLV bbox, OpenMapTiles profile) ─► basemap.pmtiles ─┐
  └─► Planetiler (TLV bbox, bike-overlay.yml) ─► bike-overlay.pmtiles ─┴► MapLibre
  └─► Planetiler (TLV bbox, ride-scene.yml, z15) ─► ride.pmtiles ─► worker ─► three.js ride
App: origin/destination ─► Valhalla bicycle costing (our profile) ─► route + per-edge attributes
     ─► explainable route rendering (segments coloured by infrastructure/stress)
```

## 4. Verification layers

| Layer | Mechanism | Catches |
|---|---|---|
| Static | `eslint` + `tsc -b` | type/lint regressions |
| Unit | `vitest` on `src/lib/**` | costing/geometry/parsing bugs, axis-order bugs |
| Build | `vite build` | bundler/import failures |
| Golden routes *(queued)* | fixed TLV O/D set with expected properties | routing regressions, illegal routes |
| Render smoke *(queued)* | headless Playwright load, 0 console errors | runtime/render failures |
| 3D ride gate | `npm run qa:ride` (own workflow, `ride.yml`): headless ride from the built tiles | empty or blank scene, streets drawn away from their coordinates, wrong scale, walls that do not hold, a dropped tile request that hangs the ride, lost attribution |
