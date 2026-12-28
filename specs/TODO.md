# TODO — work queue (the loop's spine)

> State lives here, not in any conversation: one queue item = one loop tick = one commit.
> Item format: lines starting `- [ ]` are queued, `- [x]` done; a stuck item gets a line
> starting `BLOCKED:` under **Blocked** below (that exact line-start is the runner's halt
> sentinel — never start a prose line with it).

## Loop contract

```
TRIGGER : Routine "bike-nav factory tick" (every 12 h at 00:34 and 12:34 UTC, fresh session,
          PR-gated) | manual `pwsh ./Invoke-RalphLoop.ps1` (ralph) | `/loop` tick (.claude/loop.md)
SCOPE   : this repo only, branch loop/auto in a dedicated worktree — never the main checkout;
          src/**, routing/**, pipeline/**, scripts/**, docs/**, specs/**, index.html
SPEC    : the FIRST unchecked item below, its Accept criteria are the definition of done
JUDGES  : fixed, never weakened by a tick (src/lib/judgeGuard.ts):
          `npm run verify` exit 0 (eslint + vitest + tsc -b + vite build) ·
          judge guard (`scripts/factory/judge-guard.ts`, also a PR check) ·
          routing/costing/graph touched → `npm run verify:routes` in Routing CI, incl. the
          ratchet vs specs/route-baseline.json · CI render smoke on the own basemap
KEEP    : all judges green → commit + `[x]` · else reset, `BLOCKED:` after the same failure ×2
MERGE   : never by the tick; factory-automerge.yml merges the PR when every check is green
LOG     : one row per tick in specs/results.tsv (keep | fix | discard | blocked | empty)
BUDGET  : ≤ 12 iterations/run · 1 item/tick · ≤ 3 sub-agents/tick
STOP    : queue empty | blocked sentinel present | no-progress ×3 (HEAD + dirty-tree hash)
REPORT  : conventional commits + `[x]` flips here; sprint-level summary → PROJECT_STATE.md;
          "Queue low" proposals in the PR body when ≤ 1 item remains (PROMPT.md step 9)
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

### Bike overlay tileset (chosen by Ze'ev 2026-11-24)

Why: the OpenMapTiles profile drops `cycleway=lane` and `cycleway:left/right/both` on
ordinary roads, so painted lanes never reach the basemap. Plan: a separate overlay tileset
(`public/bike-overlay.pmtiles`, one `bike` layer) built by a Planetiler YAML schema (no Java)
from the same pinned extract and bbox, drawn over the unmodified basemap. Design rule for
all five items: **the map never draws a class the router does not count.** One
classification table (`src/lib/bikeTags.ts`) feeds the schema, the style and the route
explanation's vocabulary, and a live gate checks the tiles against Valhalla's own edges.

- [x] Shared OSM bike classification table: `src/lib/bikeTags.ts` — declarative rules (data,
      not ad-hoc code) mapping raw OSM way tags to `{ class: InfraClass, side: 'both' |
      'left' | 'right', surface: SurfaceClass }[]` using the existing `InfraClass` /
      `INFRA_COLOR` / `SurfaceClass` vocabulary from `src/lib/explain.ts` (move shared types
      if needed; do not fork them). Overlay v0 draws only `dedicated` (highway=cycleway;
      path/footway + bicycle=designated; cycleway[:side]=track) and `lane`
      (cycleway[:side]=lane, incl. contraflow `opposite_lane` / `cycleway:left=lane` +
      `oneway:bicycle=no`); `shared_lane`/sharrows, `separate`, `no` and `busway` emit
      nothing (Valhalla's `shared` cycle_lane is not credited by `classifyEdge`, and
      `separate` is drawn by its own way). Fixtures in `specs/bike-tag-fixtures.json`
      (≥ 15 tag sets: the unnamed Rothschild median cycleway, `cycleway:right=lane`,
      `cycleway:both=lane`, `cycleway=lane` on a oneway, contraflow lane, `track`,
      `separate`, `shared_lane`, `bicycle=no` footway, unknown surface, …), each with the
      expected overlay output AND the Valhalla edge (`use`, `cycle_lane`, `road_class`) it
      should become. Accept: tests assert `classifyEdge(fixture.valhalla) === overlay class`
      for every fixture that emits a feature, and that no fixture with a `shared`/`none`
      Valhalla edge emits `lane`/`dedicated`; `npm run verify` green.
      *(Done 2026-11-25: `src/lib/bikeTags.ts` — `WAY_RULES` (cycleway; path/footway/bridleway + bicycle=designated) + `SIDE_RULES` (track/lane per `cycleway`/`:both`/`:left`/`:right`, `opposite_lane`/`opposite_track` → left) as plain JSON data with `when`/`unless` matchers, way rules first, same-class left+right → both, surface via `OSM_SURFACE_TO_VALHALLA` → `classifySurface`; imports `InfraClass`/`SurfaceClass` from explain.ts (no fork). 20 fixtures in `specs/bike-tag-fixtures.json`; 57 tests assert classifyWay = fixture overlay, classifyEdge(valhalla) = drawn class, surfaces agree, nothing drawn where the router edge is shared/none or ranks lower. Valhalla expectations are hand-derived (footway/path + designated → use=cycleway is the main assumption); the live check is the consistency-gate item. `npm run verify` green.)*
- [x] Generated Planetiler schema: `scripts/overlay/gen-schema.ts` (run with
      `node --experimental-strip-types`, like `verify:routes`) emits
      `pipeline/bike-overlay.yml` from the `bikeTags.ts` rules: one `bike` layer, line
      features per side with attributes `class`, `side`, `surface`, `oneway`, `name:he`,
      `name`; min zoom 12; the fixtures emitted as the schema's `examples`. The YAML is
      committed but generated: a Vitest test regenerates it and fails on any diff, so the
      tiles cannot drift from the table. Add `npm run gen:overlay-schema`. Accept: test
      green; a hand edit to the YAML makes `npm run verify` fail; CLAUDE.md commands row.
      *(Done 2026-11-25: `src/lib/overlaySchema.ts` unrolls `classifyWay`'s precedence (way rules first; per class both > left+right→both > left/right) and the surface-key chain into one Planetiler feature block per (source rule, side outcome, surface class) — 56 feature blocks (14 rule outcomes × 4 surface classes), every boolean a single-key map (`__all__`/`__any__`/`__not__`, since Planetiler ORs multi-key maps), all strings quoted so `no` stays a string; `scripts/overlay/gen-schema.ts` writes `pipeline/bike-overlay.yml` (≈3.9k lines) with the 20 fixtures as `examples`. `overlaySchema.test.ts` (28 tests): byte-equal drift check (a hand edit fails verify — checked), and an interpreter of the emitted expressions matches `classifyWay` on all fixtures and 5000 seeded random tag sets. Planetiler itself never ran on it here (ghcr blocked in the sandbox); its `verify` on the examples is the first step of the overlay-build item. `npm run verify` green.)*
- [x] Overlay build: `pipeline/build_overlay.sh` (`npm run build:overlay`) runs the pinned
      `PLANETILER_IMAGE` with `generate-custom --schema=pipeline/bike-overlay.yml` on the
      shared pinned extract (`pipeline/osm-extract.env`, same md5 allowlist + cache reuse as
      `build_tiles.sh`; factor the shared extract fetch into one sourced helper rather than
      copying it) clipped to `BASEMAP_BBOX` → `public/bike-overlay.pmtiles` (gitignored);
      runs Planetiler's schema `verify` on the examples first. Provenance in
      `pipeline/BUILD_INFO.overlay` (extract date + md5, image, schema sha256, size) plus km
      per `class` × `side` measured from the z14 tiles by a small node script. CI step after
      `build:tiles`, with BUILD_INFO in the step summary. Accept: live CI build passes, size
      and km table recorded in PROJECT_STATE.md (sanity: dedicated km in the same order as
      the 2026-11-19 audit's ~206 km for TA-Yafo, lane km > 0); CLAUDE.md commands row.
      *(Done 2026-11-26: `pipeline/build_overlay.sh` + `npm run build:overlay` — Planetiler `verify` gate (fails on the summary line: 0.8.3 exits 0 on FAILs), `generate-custom` on the shared extract/bbox, extract fetch + `PLANETILER_IMAGE`/`BASEMAP_BBOX` pins factored into `pipeline/lib.sh` (sourced by `build_tiles.sh` too); `scripts/overlay/measure-overlay.ts` + `src/lib/tileLength.ts` (tile-clipped z14 lengths, 8 tests) write km per class × side into `pipeline/BUILD_INFO.overlay`; CI step + step summary after `build:tiles`. Verified locally with the 0.8.3 jar (`PLANETILER_JAR`): schema examples 20/20 PASS, end-to-end on a synthetic PBF with km within 0.05 km of truth; live CI 2026-11-26: examples 20/20 PASS in the 0.8.3 image, 0.15 MB, dedicated 308.2 km / lane 1.8 km over the launch bbox (table in PROJECT_STATE.md).)*
- [x] Render the overlay: second `pmtiles://` source + `bike` layers in `src/lib/basemap.ts`,
      colours from `INFRA_COLOR`, `line-offset` by `side` (right = positive along way
      direction; `both` draws centred) with zoom-ramped widths, under the route line and
      above the road casing. The overlay replaces the basemap's own `cycleway`/`cycleway-halo`
      layers (one source of truth on screen). A missing overlay file degrades to basemap-only
      with a console warning only in dev, never an error. Accept: style tests for the new
      layers; `qa:smoke` fails unless overlay features render (like the basemap check) and
      the © OpenStreetMap attribution is still visible; screenshot zoomed on a street with a
      painted lane shows it offset to the correct side; `npm run verify` green.
      *(Done 2026-11-26: `overlayLayers()` + `resolveOverlay` in basemap.ts, header probe in MapView degrades to the basemap's own cycleway layers; 7 style tests evaluate colour/offset/width expressions; qa:smoke requires overlay features, visible OSM attribution and a hit-tested lane side; verify green locally, live render checked in CI.)*
- [x] Overlay ↔ router consistency gate: in Routing CI (build the overlay there too, or reuse
      the CI artifact), `scripts/overlay/verify-overlay.ts` samples overlay features of each
      class (deterministic seed, ≥ 200 features or all), runs `/trace_attributes`
      (`map_snap`, bicycle costing) on each feature's geometry in its drawn direction, and
      compares `classifyEdge` of the matched edges with the drawn class, length-weighted.
      Fail when the overlay draws `lane`/`dedicated` where the router's class is lower on
      more than 2% of overlay length; per-feature mismatches (way id, tags, both classes)
      go to `scripts/overlay/out/report.json`. Known OSM-vs-Valhalla disagreements are
      listed as XFAIL by way id, like the golden set. Add `src/lib/bikeTags.ts`,
      `pipeline/bike-overlay.yml` and the script to `routing.yml` paths. Accept: live run
      prints agreement %; gate passes or findings are recorded in PROJECT_STATE.md;
      CLAUDE.md commands row.
      *(Done 2026-11-27: `src/lib/overlayCheck.ts` (stitch tile-clipped pieces per way × class × side, Planetiler way id = tile id ÷ 10, mulberry32 seeded sample of 400 per class, own-way edges compared when matched else all, best of both directions for one-sided features, 2% length-weighted limit, XFAIL by way id + stale report; 19 tests) + `scripts/overlay/verify-overlay.ts` (`npm run verify:overlay`), `specs/overlay-known.json` (empty), Routing CI builds the overlay from routing/data's extract and runs the gate, paths widened. `npm run verify` green. Live Routing CI 2026-11-27 (run 45918474643): gate FAILS as designed, 69.5% agreement — lane 100%, dedicated 68.9%: Valhalla makes `highway=path + bicycle=designated` `use=path` with `cycle_lane=dedicated` (20.1 km, our `lane`) or `shared` (9.0 km, `quiet`), not `use=cycleway`; findings in PROJECT_STATE.md, fix queued below.)*
- [x] Shared-path class, router side: in `src/lib/explain.ts` add `InfraClass` `shared_path` (car-free, shared with pedestrians; Hebrew label `שביל משותף להולכי רגל`, own `INFRA_COLOR`), ranked between `lane` and `quiet`. `classifyEdge`: `use` ∈ {`path`, `footway`, `sidewalk`, `pedestrian`, `bridleway`} with `cycle_lane` `dedicated`/`separated` → `dedicated` (segregated bike part, no cars); with `cycle_lane` `shared` → `shared_path`. Update explain/profile tests and `infraRank` in `overlayCheck.ts` (shared_path ranks below dedicated and lane, above quiet). Run `npm run verify:routes` (costing untouched; dedicated share is expected to rise) and record old → new numbers in PROJECT_STATE.md. Accept: tests for each new `classifyEdge` branch; golden gate green; `npm run verify` green. *(Done 2026-11-27: `shared_path` InfraClass + path/footway/sidewalk/pedestrian/bridleway `cycle_lane` branches in `classifyEdge`, infraRank dedicated 3 > lane 2 > shared_path 1 > rest 0; 11 new classifyEdge cases, `npm run verify` green locally; golden gate runs in Routing CI on the PR (Geofabrik blocked in the tick sandbox), old → new numbers recorded in PROJECT_STATE.md from that run.)*
- [x] Shared-path class, overlay side: read the pinned `VALHALLA_IMAGE`'s graph Lua for how `highway=path|footway + bicycle=designated` sets `cycle_lane` (`segregated`, `foot`, `footway=sidewalk`) and mirror it in `bikeTags.ts`: the `designated-path` rule splits into `dedicated` (Valhalla `cycle_lane=dedicated`) and `shared_path` (`shared`); `OVERLAY_CLASSES` gains `shared_path`; fixtures get the corrected Valhalla edges (`use=path`, `cycle_lane`); regenerate `pipeline/bike-overlay.yml`; style colour for the new class. Accept: `npm run verify:overlay` passes live (≤ 2% mismatch; leftovers XFAIL by way id with reasons); `npm run verify` green. *(Done 2026-11-28: read the pinned Valhalla 3.9.3 `lua/graph.lua` (use assignment + the cycleway/footway/path `cycle_lane` block) and mirrored it as three way rules in `bikeTags.ts`: `designated-no-foot` (foot=no/agricultural/discouraged/forestry → Valhalla use=cycleway, cycle_lane=separated → dedicated), `designated-path-segregated` (path/footway + segregated=yes → cycle_lane=dedicated → dedicated), `designated-path-shared` (otherwise → cycle_lane=shared → `shared_path`); footway=sidewalk/crossing and bridleway draw nothing (Valhalla gives them their own use, no path cycle_lane). `OVERLAY_CLASSES` gains `shared_path`; fixtures corrected (cycleways cycle_lane=dedicated, designated path/footway use=path/footway + cycle_lane) plus 5 new (segregated, segregated=no, foot=no, sidewalk, bridleway) = 25; `pipeline/bike-overlay.yml` regenerated; style colour/width for `shared_path` with tests. `npm run verify` green (239 tests). Live `verify:overlay` runs in Routing CI on the PR (Geofabrik/ghcr blocked in the tick sandbox); result goes to PROJECT_STATE.md from that run.)*

### Traffic stress (LTS) v0 (queued 2026-11-26, for Ze'ev's review in the factory PR)

Why: the cost-profile tick showed `use_roads` saturates at 0.15 (dedicated 44.7% → 46.2%);
Valhalla's knobs do not see traffic stress by road class, lanes or speed. Busy roads still
carry 37–46% of three golden routes. LTS (level of traffic stress 1–4, Mekuria/Furth
2012) is the standard rider-centred measure and is what our explanation should say about
"traffic exposure". Design rule, same as the overlay: **one LTS function**, fed from both
the router's edges and OSM tags, so the map, the explanation and route choice agree.

- [ ] LTS classifier: `src/lib/lts.ts` — `lts(edge: StressInput): 1 | 2 | 3 | 4` over a
      normalised input (`roadClass`, `use`, `cycleLane`, `speedKph` (posted or inferred
      default per class, flagged `inferred`), `lanes`, `oneway`) with two adapters:
      `fromTraceEdge` (Valhalla `/trace_attributes` edge: `road_class`, `use`,
      `cycle_lane`, `speed_limit`/`speed`, `lane_count`) and `fromOsmTags` (reusing the
      `bikeTags.ts` side logic). Rules as data (like `bikeTags.ts`), documented against the
      Mekuria/Furth tables with the Israeli defaults (50 km/h urban unless signed). Fixtures
      `specs/lts-fixtures.json` (≥ 20: separated track = 1, residential 30 km/h = 1–2,
      painted lane on a 4-lane 50 km/h road = 3, arterial without lane = 4, …), each with
      both an OSM tag set and the Valhalla edge it becomes. Accept: both adapters give the
      fixture's LTS on every fixture; unknown speed never yields LTS 1 on a road with
      ≥ 3 lanes; `npm run verify` green.
- [ ] LTS in the explanation: per-segment LTS on the route (colour ramp toggle next to the
      infrastructure colours), breakdown bar "% of distance at LTS 1/2/3/4", and the
      longest LTS ≥ 3 stretch named by street. `verify:routes` prints each case's LTS
      breakdown and the set's distance-weighted LTS ≥ 3 share for the default costing and
      the active profile (informational this item). Accept: breakdown sums to 100 ± 0.5;
      Rothschild median path is LTS 1; live Routing CI prints the LTS ≥ 3 share; numbers
      recorded in PROJECT_STATE.md.
- [ ] LTS-aware route choice v0: request `alternates: 2` from `/route` and pick the
      candidate with the lowest stress-weighted length `Σ len × w[lts]` (weights in
      `profile.ts`, e.g. 1 / 1.1 / 1.6 / 3) under a ≤ 15% detour cap vs the shortest
      candidate; the app and `verify:routes` use the same chooser (`src/lib/choose.ts`).
      Add `lowStressPct` (LTS ≤ 2 share) to `RouteBaseline` and the ratchet (new field,
      starts unrecorded). If the chooser trades distance past the ratchet's tolerance for
      less stress, that is a product call: record BLOCKED with the numbers, do not loosen.
      Accept: live gate passes; LTS ≥ 3 share falls vs comfort-v0 single-route with ≤ 10%
      extra distance on the set; before/after table in PROJECT_STATE.md. If alternates
      rarely differ, record that as the finding (it means LTS must enter edge cost, which
      needs a Valhalla build-time change: write it up as a backlog item instead).

### 3D ride (asked by Ze'ev 2026-12-22)

Design: [`docs/designs/ride-3d.md`](../docs/designs/ride-3d.md). Built in a session with the
owner, not by the loop; follow-ups are in the backlog until the design is approved.

- [x] 3D street-level ride v0: ride scene tileset (`pipeline/ride-scene.yml`,
      `npm run build:ride` → `public/ride.pmtiles`, z15, raw tags), scene frame in real
      metres, tile → scene builder in a web worker, three.js first-person ride with HUD,
      mini-map, data-source view, route line and autopilot; `npm run qa:ride` in its own
      workflow (`ride.yml`).
      *(Done 2026-12-22: `src/lib/ride/**` (frame vs PROJ < 1 mm, clipping, extrusion, height provenance, bike classes from `bikeTags.ts`, bike model, collisions, tile loading, generated-input properties; 99 tests) + `src/ride/**` + `scripts/qa/ride.mjs`. Verified locally with the pinned Planetiler jar on a stand-in extract rebuilt from Overture 2026-12-16.0 (Geofabrik is blocked in the sandbox): schema examples 13/13, 221 tiles, `qa:ride` PASS in headless Chromium at Habima (9 tiles, 8,249 buildings, 58.82 m ridden vs 58.76 m between coordinates). The PR's "3D ride" workflow run then built and rode the real pinned extract, green (79,102 building features, heights 1.2% / 9.1% / 89.7%). A design-skeptic read the same day raised five challenges; all are resolved in the design doc: tile retries, a lighter start on phones, a gate that checks placement against the tileset, the ride out of CI's deploy path.)*

## Backlog (needs breakdown before queueing)

- Hosting/deploy decision (static app host + Valhalla server; budget and region).
- Hebrew/English search: self-hosted Photon vs Nominatim on the same extract.
- LTS follow-ups once the queued LTS v0 items land: an `lts` attribute on the overlay's
  `bike` layer through the same table (and the consistency gate comparing it), parking and
  bus-lane inputs, and LTS inside edge cost (Valhalla custom costing or a graph-build hook)
  if alternates-based choice saturates the way `use_roads` did.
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
- 3D ride follow-ups (after `docs/designs/ride-3d.md` is approved): measured building heights
  at build time as their own column (Tel Aviv GIS layer 513 has them; no licence is named, so
  it needs the owner's decision first); terrain; bridges and tunnels; roof shapes; a
  `.factory/scenarios/` ride scenario once the driver can serve a PMTiles fixture; frame rate measured on a
  mid-range phone and a drawing budget set from it; building passages a rider can pass; a
  route planned by Valhalla ridden in the gate; a MapLibre pitched-camera route preview as
  the cheap alternative for previewing routes.

## Blocked

(none)

## Done

(queue established 2026-11-18)
