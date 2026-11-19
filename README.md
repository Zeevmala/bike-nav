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
```

- **Inputs are pinned:** Geofabrik `israel-and-palestine-<YYMMDD>.osm.pbf` (`EXTRACT_DATE`
  in `routing/build.sh`, md5-checked) and the Valhalla image tag (`VALHALLA_IMAGE`; keep
  `docker-compose.yml` on the same tag). Bump either deliberately, never to "latest".
- **Elevation** (SRTM via `valhalla_build_elevation`) is fetched before the graph build so
  every edge carries grade; admin areas are built for country-specific access defaults.
- **Provenance:** each build writes `routing/BUILD_INFO` (extract date, URL, md5, image,
  build time). `routing/data/` and `BUILD_INFO` are gitignored (ODbL-derived, rebuildable).
- Needs docker, curl, md5sum and jq (on Windows: run from WSL or Git Bash). Costing is per
  request, so tuning the bike profile never needs a rebuild.
- CI (`.github/workflows/routing.yml`) runs the same three steps on any `routing/**` change.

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
