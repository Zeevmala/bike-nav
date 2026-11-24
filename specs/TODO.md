# TODO — work queue (the loop's spine)

> State lives here, not in any conversation: one queue item = one loop tick = one commit.
> Item format: lines starting `- [ ]` are queued, `- [x]` done; a stuck item gets a line
> starting `BLOCKED:` under **Blocked** below (that exact line-start is the runner's halt
> sentinel — never start a prose line with it).

## Loop contract

```
TRIGGER : Routine "bike-nav factory tick" (every 6 h at :34 UTC, fresh session, PR-gated) |
          manual `pwsh ./Invoke-RalphLoop.ps1` (ralph) | `/loop` tick (.claude/loop.md)
SCOPE   : this repo only, branch loop/auto in a dedicated worktree — never the main checkout;
          src/**, routing/**, pipeline/**, scripts/**, docs/**, specs/**, index.html
ACTION  : take the FIRST unchecked item below → implement exactly that item → verify
VERIFY  : `npm run verify` exit 0 (eslint + vitest + tsc -b + vite build);
          routing/costing touched → golden-route gate (once it exists) must pass
BUDGET  : ≤ 12 iterations/run · 1 item/tick · ≤ 3 sub-agents/tick
STOP    : queue empty | blocked sentinel present | no-progress ×3 (HEAD + dirty-tree hash)
REPORT  : conventional commits + `[x]` flips here; sprint-level summary → PROJECT_STATE.md
```

## Queue

- [x] Render smoke gate: `npm run qa:smoke` — Playwright (`playwright-core`) builds/serves
      `vite preview`, loads the app, waits for the MapLibre `load` event (expose it via a
      `window.__map` dev oracle), fails on any console error or page error, saves a
      screenshot to `scripts/qa/out/`. Add it as a CI step. Accept: passes on `main`, fails
      when `PROTOTYPE_STYLE` is pointed at a 404; `npm run verify` green.
      *(Done 2026-11-19: `scripts/qa/smoke.mjs` + `VITE_BASEMAP_STYLE` override + CI step; verified locally: fails fast on a 404 style, passes on a local background-only style; default OpenFreeMap style is blocked in the agent sandbox, so the pass-on-main proof is the PR's CI run.)*
- [x] Local Valhalla stack: `routing/docker-compose.yml` (official `ghcr.io/valhalla/valhalla`
      image or gis-ops scripted image) + `routing/build.sh` that downloads the Geofabrik
      `israel-and-palestine` extract at a pinned date, builds bicycle tiles with elevation,
      and records the extract date in `routing/BUILD_INFO`. `routing/data/` gitignored.
      Accept: `curl` to `/route` with `costing=bicycle` from Habima (34.7799, 32.0727) to
      Tel Aviv University (34.8044, 32.1133) returns a route; README section documents it.
      *(Done 2026-11-19: `routing/build.sh` (Geofabrik extract pinned 2026-11-18, md5-checked; Valhalla 3.9.3 pinned; elevation + admins; BUILD_INFO) + compose + `routing/smoke.sh` + `routing.yml` CI job; Geofabrik and ghcr blobs are blocked in the agent sandbox, so the Habima → TAU proof is the PR's Routing CI run.)*
- [x] Golden-route gate: `specs/golden-routes.json` with ≥ 10 Tel Aviv O/D pairs and
      expected properties per pair (max distance, must-not-use way classes such as
      motorway/trunk, must-not-contain `bicycle=no`, and where known a street the route must
      use, e.g. the Rothschild Blvd bike path). `npm run verify:routes` queries the local
      Valhalla with `/route` + `/trace_attributes` and asserts each. Accept: all pass on the
      default bicycle costing, or failures are listed as findings in PROJECT_STATE.md; a
      deliberately bad request (`use_roads: 1`, motorway allowed) is caught; documented in
      CLAUDE.md commands.
      *(Done 2026-11-19: 12 O/D pairs + car/`use_highways: 1` negative control in `specs/golden-routes.json`; `npm run verify:routes` (route + edge_walk trace_attributes + strict bicycle re-match) in Routing CI; logic in `src/lib/golden.ts` with 15 tests; runner verified against a mock Valhalla (13/13, negative control caught). Live-graph run is the PR's Routing CI job — Geofabrik/ghcr blocked in the sandbox.)*
- [x] A→B routing in the app: tap to set origin and destination, request Valhalla
      `bicycle` costing (URL from `VITE_ROUTING_URL`, default `http://localhost:8002`),
      draw the route, show distance and time. Pure request/decoding logic (polyline6 decode,
      request builder) in `src/lib/routing.ts` with tests. Accept: Habima → TAU route draws
      in dev; decode test against a known polyline; `npm run verify` green.
      *(Done 2026-11-20: `src/lib/routing.ts` (polyline6 decode, `/route` GET builder, response parser, tap state machine; 16 tests incl. Google's reference polyline) + Zustand `src/state/trip.ts` + markers/route layer in MapView + Hebrew `TripPanel`; verified in dev with real clicks against a mock Valhalla serving a Habima → TAU shape (request had `costing=bicycle`, line rendered, "6.4 ק״מ · 26 דק׳" shown). Live Valhalla is blocked in the sandbox, so a live Habima → TAU draw is still to be eyeballed locally.)*
- [x] Explainable route v0: call `/trace_attributes` on the returned shape, colour route
      segments by infrastructure (dedicated cycleway / painted lane / shared quiet street /
      shared busy road) and show a breakdown bar (% of distance per class) + surface and
      climb summary. Classification logic in `src/lib/explain.ts` with tests. Accept:
      breakdown sums to 100% ± 0.5%; Rothschild segment classified as dedicated; tests green.
      *(Done 2026-11-20: `src/lib/explain.ts` (edge classifier, largest-remainder breakdown, surface groups, climb from `/height` with a 2 m noise floor + steepest 100 m, coloured segments from trace shape indices; `encodePolyline` in routing.ts) + store/map/panel wiring; 26 tests incl. the unnamed Rothschild median cycleway → dedicated and 200 random routes summing to 100 ± 0.5 (rounded rows exactly 100). Verified in dev with real clicks against a mock Valhalla (coloured line, bar 88/4/8%, text/plain POSTs, 0 console errors). `verify:routes` now prints the live breakdown per bicycle case (informational), so the live Rothschild classification shows in the PR's Routing CI log.)*
- [x] Cost profile v0: named profile in `src/lib/profile.ts` mapping our rider preferences
      to Valhalla bicycle costing options (`bicycle_type`, `use_roads`, `use_hills`,
      `avoid_bad_surfaces`, `cycling_speed`). Tune against the golden set; record the
      before/after share of dedicated infrastructure and extra distance in PROJECT_STATE.md.
      Accept: golden gate passes; dedicated-infra share rises vs default with ≤ 10% extra
      distance on the set.
      *(Done 2026-11-20: `src/lib/profile.ts` (tolerances → `bicycle_type`/`cycling_speed`/`use_roads`/`use_hills`/`avoid_bad_surfaces`, throws on out-of-range; `compareRuns` + `profileVerdict`; 7 tests) used by the app's `/route` and by `verify:routes`, which now fails unless `comfort-v0` beats Valhalla's default on dedicated share with ≤ 10% extra distance and prints a `use_roads` sweep. Live Routing CI: gate 13/13 (2 XFAIL), `use_roads` 0.15 chosen from the sweep: dedicated 44.7% → 46.2%, dedicated+lane 57.4% → 60.0%, distance −0.8% on the set; table in PROJECT_STATE.md.)*
- [x] Own basemap: `pipeline/build_tiles.sh` runs Planetiler (OpenMapTiles profile) on the
      same pinned extract clipped to the launch bbox → `basemap.pmtiles`; app loads it via
      the `pmtiles` protocol with a style that emphasises bike infrastructure. Output
      gitignored. Accept: file size recorded; app renders it with 0 console errors under
      `qa:smoke`; OpenFreeMap kept only as a dev fallback flag.
      *(Done 2026-11-20: `pipeline/build_tiles.sh` (Planetiler 0.8.3 image, OMT profile, pinned extract shared via `pipeline/osm-extract.env`, launch bbox, z0–14) → `public/basemap.pmtiles` + `pipeline/BUILD_INFO` with size; `pmtiles://` + bike-first style in `src/lib/basemap.ts` (10 tests), self-hosted Noto glyphs; `VITE_BASEMAP=openfreemap` is the only OpenFreeMap path. `qa:smoke` requires rendered PMTiles features; verified locally on a synthetic OMT PMTiles (PASS, 0 errors; missing/404 tiles fail). Live CI 2026-11-20 18:50 UTC: real build 6.4 MB (6,440,927 bytes, extract 261118 md5 1f5f812c…), `qa:smoke` PASS on it with 10,123 rendered basemap features and 0 console errors.)*

## Backlog (needs breakdown before queueing)

- Hosting/deploy decision (static app host + Valhalla server; budget and region).
- Hebrew/English search: self-hosted Photon vs Nominatim on the same extract.
- Level-of-traffic-stress (LTS) model from OSM tags (lanes, maxspeed, highway class,
  parking) feeding the cost function and the explanation.
- Turn-by-turn guidance + voice in Hebrew; off-route re-routing.
- Benchmark harness vs Google Maps bike directions on the golden set (needs a decision on
  how to obtain Google routes within their terms).
- Tel-O-Fun docking stations layer.
- PWA install + offline basemap for the launch area.
- Immutable OSM input: mirror each pinned extract to storage we control (e.g. a GitHub
  release asset, fetched with the CI token) so builds stop depending on Geofabrik serving
  the same bytes for a dated file (it flipped md5 twice for 261118; see
  `pipeline/osm-extract.env`). Also guarantees routing and basemap use identical bytes.
- Municipal bike-network data integration (an OSM-vs-municipal audit is running separately;
  queue items will come from its findings).

## Blocked

(none)

## Done

(queue established 2026-11-18)
