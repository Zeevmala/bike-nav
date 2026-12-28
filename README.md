# bike-nav

Bicycle navigation map for Tel Aviv-Yafo, built to beat Google Maps bike directions on
route quality and on explaining *why* a route was chosen.

- **Data:** OpenStreetMap (© OpenStreetMap contributors, ODbL)
- **Map:** MapLibre GL JS on our own Planetiler → PMTiles basemap with a bike-first style
  (OpenFreeMap only as a dev fallback)
- **Routing:** self-hosted Valhalla with a tuned bicycle cost profile *(local stack: see below; profile in progress)*
- **3D ride:** a street-level Tel Aviv to cycle through, built in the browser from the same OSM data (three.js, loaded on demand)

## Quick start

```bash
npm install
npm run build:tiles  # own basemap → public/basemap.pmtiles (docker; see "Basemap" below)
npm run dev      # http://localhost:5173  (no tiles yet? VITE_BASEMAP=openfreemap npm run dev)
npm run verify   # lint + unit tests + typecheck + build — one exit code
npm run qa:smoke # render smoke gate (headless Chromium, map must load with 0 errors)
```

## Basemap (Planetiler → PMTiles)

`pipeline/build_tiles.sh` (`npm run build:tiles`) runs [Planetiler](https://github.com/onthegomap/planetiler)
(OpenMapTiles profile, pinned image `PLANETILER_IMAGE`) on the **same pinned extract as the
router** (`pipeline/osm-extract.env`, md5-checked; a copy already in `routing/data/` is reused),
clipped to the launch bbox (`BASEMAP_BBOX` = `LAUNCH_REGION.bbox`, z0–14, names `he,en,ar`).

- **Output:** `public/basemap.pmtiles`, served by Vite as a static file and read by MapLibre via
  the `pmtiles://` protocol (HTTP range requests, no tile server). Provenance and file size go
  to `pipeline/BUILD_INFO`. Both are gitignored (ODbL-derived, rebuildable); downloads are
  cached in `pipeline/.cache/`.
- **Style:** `src/lib/basemap.ts`, a quiet light canvas where dedicated cycleways (green, same
  colour as the route's "dedicated" class) sit above every road, busy roads
  (motorway/trunk/primary) are tinted warm for traffic exposure, bike parking/rental shows from
  z15, and labels prefer `name:he`. Painted lanes are not in the OpenMapTiles schema, so the
  basemap cannot show them yet (needs a custom Planetiler profile).
- **Glyphs** are self-hosted: Noto Sans SDF ranges from `smp-noto-glyphs` (OFL-1.1) are served
  in dev and emitted to `dist/glyphs/` at build time. No font host, no API key.
- **Flags:** `VITE_BASEMAP=openfreemap` switches to the keyless OpenFreeMap prototype style
  (dev fallback when no tiles are built); `VITE_BASEMAP_URL` points at a PMTiles file hosted
  elsewhere (e.g. a CDN).
- CI builds the basemap on every push/PR and runs the render smoke gate against it, which
  also requires the PMTiles source to have rendered features.

## 3D ride

Tap **רכיבה בתלת־ממד מכאן** on the map (or open `#ride=lng,lat`) to cycle through Tel Aviv at
street level: handlebar view, street name, mini-map, bike infrastructure in the route
explanation's own colours. With a planned route the button rides that route. Design and
limits: [`docs/designs/ride-3d.md`](docs/designs/ride-3d.md).

```bash
npm run build:ride   # ride scene tiles → public/ride.pmtiles (docker; same pinned extract)
npm run dev          # the ride button appears once the tiles are there
npm run qa:ride      # headless ride gate: street level, streets where the data puts them, walls, retries
```

- **Controls:** arrows or WASD, space to brake, Esc for the map. On a phone: hold to pedal,
  drag sideways to steer, the red button brakes.
- **Data:** `pipeline/build_ride.sh` runs the Planetiler YAML schema `pipeline/ride-scene.yml`
  on the pinned extract at z15 only (a tile is about 1 km wide here): buildings, ways, ground
  areas and street furniture with their raw OSM tags, plus the sea from the OSM water
  polygons. Output and `pipeline/BUILD_INFO.ride` are gitignored (ODbL-derived, rebuildable).
- **Real metres:** geometry is built in a local Transverse Mercator frame, not in tile units
  (Web Mercator is 18% too long at this latitude).
- **What is a guess:** OSM has a height or a level count for about one building in ten in the
  launch region, so most heights are assumed, and most trees are placed by rule. The
  **מקור הנתונים** button tints each building by where its height came from and hides the
  rule-placed trees. Terrain is flat; bridges and tunnels are not modelled.
- **Phones:** not yet measured on one. Touch devices start without sun shadows and with half
  the rule-placed trees, and the ride gives up more of both when frames run long.
- A build made without `public/ride.pmtiles` has no ride button (`VITE_RIDE_URL` points at
  tiles hosted elsewhere, `off` hides the ride).

## Local routing (Valhalla)

Self-hosted [Valhalla](https://github.com/valhalla/valhalla) with bicycle costing, built
from a pinned OSM extract so every graph is reproducible.

```bash
routing/build.sh                                   # extract + elevation + tiles → routing/data/
docker compose -f routing/docker-compose.yml up -d # http://localhost:8002
routing/smoke.sh                                   # Habima → TAU must route by bicycle
npm run verify:routes                              # golden-route gate (12 TLV O/D pairs)
```

- **In the app:** with Valhalla up, `npm run dev` and tap the map twice (origin, then
  destination) to get a bicycle route with distance and riding time. The app calls
  `VITE_ROUTING_URL` (dev default `http://localhost:8002`; a build without it is view-only and says so) with `GET /route?json=…` so the
  browser sends no CORS preflight.
- **Inputs are pinned:** Geofabrik `israel-and-palestine-<YYMMDD>.osm.pbf` (`EXTRACT_DATE`
  in `pipeline/osm-extract.env`, shared with the basemap, md5-checked) and the Valhalla image tag (`VALHALLA_IMAGE`; keep
  `docker-compose.yml` on the same tag). Bump either deliberately, never to "latest".
- **Elevation** (SRTM via `valhalla_build_elevation`) is fetched before the graph build so
  every edge carries grade; admin areas are built for country-specific access defaults.
- **Provenance:** each build writes `routing/BUILD_INFO` (extract date, URL, md5, image,
  build time). `routing/data/` and `BUILD_INFO` are gitignored (ODbL-derived, rebuildable).
- **Online:** the preview link routes through a Valhalla on Cloud Run; setup and design in
  [docs/routing-hosting.md](docs/routing-hosting.md).
- Needs docker, curl, md5sum and jq (on Windows: run from WSL or Git Bash). Costing is per
  request, so tuning the bike profile never needs a rebuild.
- **Golden-route gate:** `specs/golden-routes.json` holds Tel Aviv O/D pairs with a length
  cap, forbidden road classes (motorway always; trunk unless on a separated track) and,
  where known, a street the route must use (Rothschild Blvd). The gate re-matches each
  shape edge-by-edge under strict bicycle costing, so any `access=no`, `bicycle=no` or
  wrong-way one-way edge fails it. A negative control (car costing with `use_highways: 1`;
  bicycle costing itself cannot be told to use motorways) proves the gate catches a bad
  route. Report: `scripts/routes/out/report.json`.
- CI (`.github/workflows/routing.yml`) runs these steps on any change to `routing/**`, the
  golden set, the gate, or the costing profile.

## How work happens here

Read [`CLAUDE.md`](CLAUDE.md) (rules + invariants), [`VISION.md`](VISION.md) (goal),
[`docs/architecture.md`](docs/architecture.md) (decisions). Work is queued in
[`specs/TODO.md`](specs/TODO.md), one item per loop tick, run by
[`Invoke-RalphLoop.ps1`](Invoke-RalphLoop.ps1) in a separate worktree:

```powershell
git worktree add ..\bike-nav-loop -b loop/auto
cd ..\bike-nav-loop; npm ci
pwsh .\Invoke-RalphLoop.ps1
```

Sprint history lives in [`PROJECT_STATE.md`](PROJECT_STATE.md).
