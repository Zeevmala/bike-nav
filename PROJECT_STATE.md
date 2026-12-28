# PROJECT_STATE — `bike-nav`

> 2026-12-13: the current state now lives in the daily "Road to production" issue (label `pm-report`), kept by the factory's project manager; this file keeps the sprint history.
> PM tracker. Source of truth for sprint status and iteration loop.
> Last updated: 2026-11-18.

## Product

Bicycle navigation map for Tel Aviv-Yafo that beats Google Maps bike directions on route
quality and explainability. See [`VISION.md`](VISION.md) and
[`docs/architecture.md`](docs/architecture.md).

## Status: Sprint 0 — repo + factory scaffold ✅

| # | Task | State |
|---|---|---|
| 1 | Vite + React + TS + MapLibre shell centred on Tel Aviv (OpenFreeMap prototype basemap, RTL plugin) | ✅ done |
| 2 | Verifier `npm run verify` (eslint + vitest + tsc + build) and CI | ✅ done |
| 3 | Factory files: CLAUDE.md, VISION.md, architecture, TODO queue + loop contract, PROMPT.md, ralph runner, `/loop` default | ✅ done |

### Verification log (Sprint 0)
- `npm run verify` exit 0 locally (3 unit tests incl. an axis-order guard).
- Not yet verified: the map rendering in a browser (no render smoke gate yet; first queue item).

## Golden-route gate (factory tick 2026-11-19)

- `specs/golden-routes.json`: 12 Tel Aviv O/D pairs + 1 negative control; `npm run verify:routes`
  in the Routing CI job after the smoke route. Pure checks in `src/lib/golden.ts` (15 tests).
- First live run (Routing CI, 2026-11-19 12:39 UTC, extract 2026-11-18): 10/13. Fixed in the
  factory tick of 2026-11-19 18:34 UTC:
  - **Gate bug (P0-class):** the negative control's car route (22.8 km motorway, 2.4 km trunk)
    *edge-walked cleanly under bicycle costing*, so `not-bike-traversable` never fired.
    Valhalla's `edge_walk` replays edges without enforcing the costing's access rules on
    interior edges. The road-class check still caught it, but the access / `bicycle=no`
    check was blind. The legality re-match now uses `map_snap` under bicycle costing and
    flags > 100 m of the line on OSM ways the bicycle match does not use.
  - **F1 — habima-rothschild-herzl:** 1.86 km route uses no edge named Rothschild. The rerun
    shows 1692 m on *unnamed* edges (+ Yavne 151 m): the route does ride the Rothschild
    centre-median path, which has no `name` in OSM. So this is a test-design gap, not a
    routing fault: the must-use check needs OSM way ids or a geometric corridor, not names.
    Marked as a known finding (XFAIL) until then.
  - **F2 — hahagana-neve-tzedek:** 4.08 km vs 3.6 km cap (1.9× straight line), probably the
    Ayalon/rail barrier. Known finding (XFAIL).
  - Known findings live in `knownFailures` per case; only quality kinds (`too-long`,
    `missing-required-street`) may be listed. Legality kinds always fail. A finding that
    stops occurring is printed as stale. F1/F2 are inputs to "Cost profile v0".

## Cost profile v0 (factory tick 2026-11-20)

- `src/lib/profile.ts`: rider preferences as tolerances (traffic, hills, rough surface,
  speed, bike type) → Valhalla bicycle `costing_options`. `ACTIVE_PROFILE` = `comfort-v0`
  (Hybrid, 18 km/h, `use_roads` 0.15, `use_hills` 0.4, `avoid_bad_surfaces` 0.5 vs Valhalla's
  0.5 / 0.5 / 0.25). The app's `/route` requests and the golden gate both use it, so the gate
  checks what riders get.
- `npm run verify:routes` now also routes every bicycle case under Valhalla's default
  costing and fails unless the profile raises the distance-weighted share of dedicated
  infrastructure with ≤ 10% extra distance over the set (≥ 8 comparable cases). It prints a
  sweep of `use_roads` ∈ {0.4, 0.25, 0.15, 0.05} as tuning evidence; full numbers are in the
  `golden-routes-report` artifact (`profile`).
- Routing CI went red on the profile push before reaching the gate: Geofabrik's published
  `.md5` for the dated `261118` extract changed (now `1f5f812c…`) while the cached file we
  had verified at 06:40 UTC (`fff2d426…`) did not. `routing/build.sh` now pins
  `EXTRACT_MD5` and only logs a differing published md5; the cache gained a `restore-keys`
  fallback so editing build.sh does not force a re-download of a republished file.
- Live before/after (Routing CI 2026-11-20 12:39 UTC, extract 261118, 12 bicycle cases,
  distance-weighted; baseline = Valhalla default bicycle costing):

  | Costing | Dedicated | Dedicated + painted lane | Total distance |
  |---|---|---|---|
  | Valhalla default (`use_roads` 0.5) | 44.7% | 57.4% | 50.60 km |
  | `use_roads` 0.4 | 42.4% | 54.6% | 49.84 km (−1.5%) |
  | `use_roads` 0.25 | 45.0% | 57.7% | 50.18 km (−0.8%) |
  | **`use_roads` 0.15 (comfort-v0)** | **46.2%** | **60.0%** | 50.18 km (−0.8%, worst case +0.4%) |
  | `use_roads` 0.05 | 46.2% | 60.0% | 50.18 km |

  (non-traffic knobs fixed at comfort-v0: `use_hills` 0.4, `avoid_bad_surfaces` 0.5)
- Reading: accepted, but the lever is weak. `use_roads` saturates at ≤ 0.15, and the
  surface/hill knobs alone make routes slightly *shorter* and less dedicated (0.4 is below
  the default). Busy-road share stays high on azrieli-dizengoff-sq (46%), hahagana-neve-tzedek
  (46%) and medina-gordon (37%): Valhalla's `use_roads` penalises roads roughly uniformly
  and does not see traffic stress by class/lanes/speed. Real gains need the backlog LTS
  model (OSM lanes/maxspeed/class → edge cost), not more knob tuning. F1/F2 unchanged.

## Own basemap (factory tick 2026-11-20)

- `pipeline/build_tiles.sh` (`npm run build:tiles`): Planetiler OpenMapTiles profile on the
  pinned extract (pins moved to `pipeline/osm-extract.env`, now shared by routing and basemap),
  clipped to `LAUNCH_REGION.bbox`, z0–14, names `he,en,ar` → `public/basemap.pmtiles`;
  `pipeline/BUILD_INFO` records extract date/md5, image, bbox, size and Planetiler source md5s.
- App: `pmtiles://` protocol + bike-first style (`src/lib/basemap.ts`, 10 tests): cycleways
  above all roads in the "dedicated" green, busy roads warm-tinted, labels `name:he` first,
  attribution "© OpenMapTiles © OpenStreetMap contributors". Glyphs self-hosted from
  `smp-noto-glyphs` (Vite plugin serves them in dev, emits `dist/glyphs/`). OpenFreeMap only
  behind `VITE_BASEMAP=openfreemap`.
- `qa:smoke` now fails unless the PMTiles source rendered features (and fails fast with a
  hint when the file is missing). Local proof on a synthetic OMT-schema PMTiles: PASS,
  25 basemap features, 0 errors; a 404 tile URL fails. Live CI (2026-11-20 18:50 UTC):
  Planetiler 0.8.3 built **6.4 MB** (6,440,927 bytes) for the launch bbox; `qa:smoke` PASS
  with 10,123 rendered basemap features, 0 console errors.
- Input change: Geofabrik republished the 261118 extract itself on 2026-11-20 (old md5
  fff2d426… no longer served; now 1f5f812c…). The shared pin was bumped deliberately, and both
  build scripts now re-download a cached copy that no longer matches the pin instead of
  failing. Routing graph and golden gate re-run on the new bytes in the PR's Routing CI.
- 2026-11-24 main CI red after PR #1 merged (both CI and Routing): Geofabrik served the
  261118 extract with the *old* md5 fff2d426… again (cache miss on the first main run, fresh
  download). The dated file flaps between two byte versions, so the pin is now an allowlist
  (`EXTRACT_MD5` space-separated, both verified md5s; an unseen md5 still fails). The md5
  used is still recorded per build in BUILD_INFO. Routing cache key now includes
  `pipeline/osm-extract.env`. Real fix (immutable mirror) added to the backlog.
- Gap: painted lanes (`cycleway=lane` on roads) are not in the OpenMapTiles schema, so the
  basemap shows only dedicated paths; showing lanes needs a custom Planetiler profile.

## Bike overlay build (factory tick 2026-11-26)

- `npm run build:overlay` (`pipeline/build_overlay.sh`): Planetiler 0.8.3 `verify` on the
  generated schema's 20 examples, then `generate-custom` on the shared pinned extract and
  launch bbox → `public/bike-overlay.pmtiles`; provenance + km per class × side in
  `pipeline/BUILD_INFO.overlay`. Extract fetch/pins factored into `pipeline/lib.sh`, now
  sourced by both Planetiler builds (`routing/build.sh` keeps its own copy for now).
- First time Planetiler parsed `pipeline/bike-overlay.yml`: run locally with the 0.8.3 jar
  (ghcr is blocked in the agent sandbox, GitHub releases are not): **20/20 examples PASS**.
  Finding: 0.8.3's `verify` exits 0 even when examples FAIL (checked with a broken copy),
  so the script fails on the summary line instead of the exit code.
- km are measured from the z14 tiles with each tile's geometry clipped to the tile square
  (`src/lib/tileLength.ts`), since Planetiler repeats each line in every tile's buffer.
  Local end-to-end on a synthetic 4-way PBF (cycleway across tile edges, right lane, both
  lanes, a sharrow): dedicated 1.1 km, lane right 0.9 / both 0.5 km, sharrow absent — all
  within 0.05 km of the ways' true lengths.
- Live build (CI run 45730369493, 2026-11-26 00:43 UTC, extract 261118 md5 fff2d426…,
  Planetiler 0.8.3 image): schema examples 20/20 PASS in the image too; build 31 s;
  **0.15 MB** (149,965 bytes), 1,762 `bike` features in 48 z14 tiles. km over the launch bbox:

  | class | both | left | right | total |
  |---|---|---|---|---|
  | dedicated | 307.1 | 0.3 | 0.8 | **308.2** |
  | lane | 0.6 | 1.0 | 0.3 | **1.8** |
  | all | | | | **310.0** |

  Sanity: dedicated is the same order as the 2026-11-19 audit's ~206 km, which covered
  TA-Yafo only; the bbox also takes in Ramat Gan, Givatayim, Bnei Brak and the Yarkon park
  paths, and the overlay counts footway/path + `bicycle=designated`. Lane km > 0, but only
  1.8 km: painted on-road lanes are rare in OSM here (Tel Aviv builds sidewalk/median tracks).
  The consistency-gate item will say whether that is OSM reality or a missed tagging pattern.

## Bike overlay on screen (factory tick 2026-11-26, 12:34 UTC)

- `src/lib/basemap.ts`: second `pmtiles://` source `bike-overlay` + `bike-halo`/`bike` line
  layers (INFRA_COLOR per class, zoom-ramped widths, `line-offset` by side: right = positive
  along the way direction, `both` centred, ~1 px at z12 → 8 px at z18). They take the slot
  of the basemap's `cycleway-halo`/`cycleway`, which are dropped when the overlay is present
  (above roads and casings, below labels; the route line is added on top at runtime).
- `MapView` reads the overlay's PMTiles header before creating the map; a missing or
  unreadable file falls back to the basemap's own cycleway layers (dev-only warning). The
  browser's own 404 line for the probe still appears in the console in that case.
- `qa:smoke` now also requires overlay features, a visible © OpenStreetMap attribution, and
  hit-tests across a one-sided painted lane at z17.5 (positive offset = right of direction).
- Live CI run 45821678937: basemap 10,071 + overlay 1,457 rendered features; the picked lane
  (left lane on שדרות יהודית, 34.79102,32.06993) was hit only on its left, 6–22.5 px from the
  centreline. 22.5 px is wider than one 3.5 px line at ~6.5 px offset, so a second same-side
  lane feature is probably nearby; the side check holds either way. Screenshots are in the
  `qa-smoke` artifact (smoke.png, lane.png); the agent sandbox cannot download artifacts, so
  the lane screenshot has not been looked at yet.

## Overlay ↔ router consistency gate (factory tick 2026-11-27, 00:34 UTC)

- `npm run verify:overlay` (src/lib/overlayCheck.ts + scripts/overlay/verify-overlay.ts) runs in
  Routing CI after the golden gate, on an overlay built from routing/data's extract. Seeded
  sample of 400 dedicated + all 19 lane features (of 1,353 ≥ 15 m), map-matched under bicycle
  costing; only the way's own matched edges are compared; mismatched ways get their OSM tags
  from the extract via osmium.
- **Live result (run 45918474643): FAIL, agreement 69.5% of 98.6 km sampled** (limit: ≤ 2%
  mismatch). Lane: 19/19, 100%. Dedicated: 68.9%; 30.1 km drawn `dedicated` that the router
  ranks lower, 182 ways, none unmatched.
- Root cause is one wrong assumption in `bikeTags.ts` (flagged as hand-derived in item 1):
  `highway=path|footway + bicycle=designated` does **not** become Valhalla `use=cycleway`. In the
  pinned Valhalla it is `use=path` with
  - `cycle_lane=dedicated` → our `lane`: 20.1 km (mostly `segregated=yes`), and
  - `cycle_lane=shared` → our `quiet`: 9.0 km (`segregated=no` or untagged);
  - small rest: footway sidewalks without cycle_lane (0.8 km), a residential road (0.2 km).
  Top tag patterns: `highway=path bicycle=designated foot=designated segregated=yes` 19.1 km,
  `… (no segregated)` 4.5 km, `… segregated=no` 3.4 km. These are Tel Aviv's sidewalk and
  park bike paths, so this is a classification decision, not noise; XFAILing 182 ways would
  hide it. Full list in the `overlay-consistency-report` artifact.
- Routing CI on PR 5 stays red until the classification is fixed (queued as the next items).

## Shared-path class, router side (factory tick 2026-11-27, 12:34 UTC)

`classifyEdge` now reads Valhalla's `cycle_lane` on car-free uses (path, footway, sidewalk,
pedestrian, bridleway) as the split with pedestrians: `dedicated`/`separated` → our
`dedicated`, `shared` → new class `shared_path` (שביל משותף להולכי רגל, ranked between
`lane` and `quiet`). Costing untouched. Live Routing CI run 46000174448 (extract 261118):

| Metric (12 bicycle golden cases) | Before | After |
|---|---|---|
| Default costing dedicated share | 44.7% | 57.4% |
| comfort-v0 dedicated share | 46.2% | 60.0% |
| comfort-v0 bike infra (dedicated + lane) | 60.0% | 60.0% |
| comfort-v0 distance | 50.18 km | 50.18 km |
| Golden gate | 13/13 (2 XFAIL) | 13/13 (2 XFAIL), profile ACCEPT |
| Overlay gate, `dedicated` agreement | 69.5% | 89.6% (10.04 km mismatch, 400 sampled) |

Finding: the 13.8 pp the explanation used to call "painted lane" on comfort-v0 routes was
segregated designated paths (`use=path`, `cycle_lane=dedicated`), not paint; bike-infra share
is unchanged because those km only moved from `lane` to `dedicated`. Shared paths now show
separately (0.6–7.5% per route). Remaining overlay mismatch is almost all
`highway=path|footway + bicycle=designated` drawn `dedicated` where Valhalla says
`cycle_lane=shared` (9.2 km) — the overlay-side item fixes that; Routing CI stays red until then.

## Shared-path class, overlay side (factory tick 2026-11-28, 00:34 UTC)

The overlay now classifies designated paths the way the pinned Valhalla 3.9.3 graph Lua does
(`lua/graph.lua`): `foot=no`-like → use=cycleway, cycle_lane=separated (dedicated);
`highway=path|footway + bicycle=designated` → segregated=yes → dedicated, else → new overlay
class `shared_path` (purple, width between lane and dedicated); `footway=sidewalk|crossing`
and bridleways draw nothing (Valhalla gives them their own use without a path cycle_lane).
Expected effect on the gate: the 9.2 km of `cycle_lane=shared` paths move from drawn
`dedicated` to drawn `shared_path` (agreement), and 0.8 km of designated sidewalks stop being
drawn. Live Routing CI run 46088961312 (extract 261118): Planetiler schema examples 25/25
PASS; golden gate 13/13 (2 XFAIL), comfort-v0 ACCEPT, numbers unchanged; **overlay gate
PASS, 99.98% agreement of 144.5 km sampled** (was 89.6%, red):

| Class | Features sampled | km | Agreement |
|---|---|---|---|
| dedicated | 400 | 106.7 | 100.0% |
| lane | 19 (all) | 1.8 | 100.0% |
| shared_path | 290 (all) | 36.0 | 99.9% |

Only leftover: way 1230288700 (22 m shared_path, segregated=no) snaps to a turn channel, not
its own way, 0.02 km; well under the 2% limit, so no XFAIL entry. Routing CI on PR 5 is green.

Finding (not acted on, router side): Valhalla also sets cycle_lane=shared on any path or
footway where bikes are merely allowed (path default, `bicycle=yes`), so `classifyEdge`
credits those as `shared_path` too. The overlay draws only designated ones, which keeps the
gate one-sided-safe, but the route explanation may over-credit plain footways; worth a look
when the LTS model lands.

## 3D ride v0 (session with the owner, 2026-12-22)

Ze'ev asked for a street-level 3D Tel Aviv to cycle through, modelled on a Manhattan bike
ride in the browser. Built as [`docs/designs/ride-3d.md`](docs/designs/ride-3d.md) proposes:
own z15 tileset from the pinned extract (`npm run build:ride`), geometry built in a web
worker in a local Transverse Mercator frame, three.js in a lazy chunk, `npm run qa:ride` in
its own workflow (`.github/workflows/ride.yml`).

Verified in the session (Geofabrik is blocked there, so on a stand-in extract rebuilt from
Overture release 2026-12-16.0, OpenStreetMap-sourced buildings only, through the committed
schema, build script and pinned Planetiler 0.8.3 jar). The pull request's "3D ride" workflow
then built and rode the real pinned extract, green: 221 tiles, 4.4 MB, 79,102 building and
48,063 way features, heights 1.2% / 9.1% / 89.7%, 2,146 mapped trees, two streets within 1 m
of their tileset positions and 801.47 m apart in the scene and on the ellipsoid. The table
below is the stand-in:

| Check | Result |
|---|---|
| Schema examples (`planetiler verify`) | 13/13 |
| Tileset | 221 tiles, 3.8 MB; 73,397 building and 52,148 way features |
| Height source, whole bbox | 1.1% mapped height, 9.4% mapped levels, 89.5% assumed |
| Height source, nine tiles around Habima | 3% / 24% / 72% |
| Trees | 1,881 mapped; about 180,000 placed by rule (hidden in the data-source view) |
| Scene builder | 5.3 s for all tiles in node; worst tile 116 ms, 27,656 surface triangles |
| Triangles, whole region | 1.70 M surfaces; 9.64 M instanced models, nearly all rule-placed trees; heaviest tile 189,130 with models |
| Scale, in the running app | 10 s of pedalling: 58.82 m in the scene, 58.76 m between the reported coordinates (haversine) |
| Placement, in the running app | two streets read from the tileset drawn within 1 m of their coordinates; 475.29 m apart in the scene and on the WGS 84 ellipsoid |
| `qa:ride` | PASS in headless Chromium (software WebGL), 0 console errors; fails when tile geometry is scaled by 1.18 |
| Dropped tile request | retried, 9 of 9 tiles loaded; with every tile request failing: error screen and back to the map |
| Seen drawn | Habima Square, Rothschild, the Gordon beach front, Azrieli, Rabin Square (screenshots) |
| Bundle, gzip | first load 374 KB (was 369); ride chunk 149 KB + worker 25 KB on demand |

Not verified: a real
phone or GPU (frame rate is unknown; touch devices start without shadows and with half the
rule-placed trees, and more is given up when frames run long), and a route from a live
Valhalla (checked against the scenario fixtures and a route laid along a street).

A design-skeptic read (2026-12-22) raised five challenges, recorded with their resolutions
at the end of the design doc: phone cost, the route preview claim, the ride in the map's
release path, a gate that could not fail, and a dropped request that hung the ride.

Findings:
- OSM holds 65,323 of the 78,999 building footprints Overture lists in the launch bbox; the
  other 13,676 are machine-traced (Microsoft) and are not in the ride.
- `site.bundle-budget` (450 KB for all JS and CSS in `dist/`) failed at 548 KB although
  the first load grew by 5 KB. Decided by the owner on 2026-12-23: the check now budgets the
  first load (450 KB, measured 374) and on-demand chunks (`site.on-demand-budget`, 210 KB,
  measured 174) separately.

## Iteration loop

Human / sprint cadence:
1. Pull a backlog item into a sprint task. 2. Architecture note if non-trivial →
`docs/architecture.md`. 3. Implement. 4. Verify. 5. Update this file + commit.

Autonomous cadence (same factory as `world-population-globe`):
- **Queue + loop contract:** [`specs/TODO.md`](specs/TODO.md) — one item = one tick = one commit.
- **Per-tick prompt:** [`PROMPT.md`](PROMPT.md); **runner:** [`Invoke-RalphLoop.ps1`](Invoke-RalphLoop.ps1)
  (max-iter cap, no-progress ×3 halt, line-anchored `BLOCKED:` sentinel, per-iteration logs; worktree-only).
- **`/loop` maintenance default:** [`.claude/loop.md`](.claude/loop.md).
- **Scheduled Routine:** "bike-nav factory tick", every 12 h at 00:34 and 12:34 UTC (6-hourly from
  2026-11-18, 12-hourly since 2026-11-24),
  fresh session each fire. Takes the first queue item, runs `npm run verify`, pushes
  `loop/auto`, opens/updates a PR. **Never pushes to `main`** and never merges itself;
  since 2026-11-26 `.github/workflows/factory-automerge.yml` merges that PR once every check
  on its head commit is green (Ze'ev's decision; `no-automerge` label holds one).
- **Design + audit:** [`docs/factory.md`](docs/factory.md) maps the factory to Karpathy's
  autoresearch loop (fixed judge, ratchet, keep/discard, per-tick log). Per-tick outcomes:
  [`specs/results.tsv`](specs/results.tsv).

## Decisions log

- 2026-11-18 — Launch region Tel Aviv-Yafo. OSM + Planetiler/PMTiles + MapLibre; Valhalla
  self-hosted (GraphHopper runner-up). Repo private.
