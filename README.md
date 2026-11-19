# bike-nav

Bicycle navigation map for Tel Aviv-Yafo, built to beat Google Maps bike directions on
route quality and on explaining *why* a route was chosen.

- **Data:** OpenStreetMap (© OpenStreetMap contributors, ODbL)
- **Map:** MapLibre GL JS (prototype basemap: OpenFreeMap; target: own Planetiler → PMTiles)
- **Routing:** self-hosted Valhalla with a tuned bicycle cost profile *(in progress)*

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm run verify   # lint + unit tests + typecheck + build — one exit code
npm run qa:smoke # render smoke gate (headless Chromium, map must load with 0 errors)
```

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
