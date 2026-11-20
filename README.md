# bike-nav

Bicycle navigation map for Tel Aviv-Yafo, built to beat Google Maps bike directions on
route quality and on explaining *why* a route was chosen.

- **Data:** OpenStreetMap (© OpenStreetMap contributors, ODbL)
- **Map:** MapLibre GL JS (prototype basemap: OpenFreeMap; target: own Planetiler → PMTiles)
- **Routing:** self-hosted Valhalla with a tuned bicycle cost profile *(local stack: see below; profile in progress)*

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm run verify   # lint + unit tests + typecheck + build — one exit code
npm run qa:smoke # render smoke gate (headless Chromium, map must load with 0 errors)
```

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
  `VITE_ROUTING_URL` (default `http://localhost:8002`) with `GET /route?json=…` so the
  browser sends no CORS preflight.
- **Inputs are pinned:** Geofabrik `israel-and-palestine-<YYMMDD>.osm.pbf` (`EXTRACT_DATE`
  in `routing/build.sh`, md5-checked) and the Valhalla image tag (`VALHALLA_IMAGE`; keep
  `docker-compose.yml` on the same tag). Bump either deliberately, never to "latest".
- **Elevation** (SRTM via `valhalla_build_elevation`) is fetched before the graph build so
  every edge carries grade; admin areas are built for country-specific access defaults.
- **Provenance:** each build writes `routing/BUILD_INFO` (extract date, URL, md5, image,
  build time). `routing/data/` and `BUILD_INFO` are gitignored (ODbL-derived, rebuildable).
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
