# 3D ride: cycle through Tel Aviv at street level

Status: **approved** on 2026-12-23, when the owner merged the pull request that added it
(proposed 2026-12-22). Asked for by Ze'ev on 2026-12-22, with a browser game that lets you
cycle through Manhattan as the reference for the experience (nothing of it is copied: no
code, models or textures).

## Goal

A rider opens the map, taps "ride from here" and is on a bicycle in a 3D Tel Aviv built from
the same data as the map and the router: first-person handlebar view, the street's name on
screen, a north-up mini-map, the city seen from above while it loads. That free ride is the
experience the owner asked for, and it is what this version delivers and checks.

Where it touches the product (VISION.md): the ride paints bike infrastructure with the same
classes and colours as the route explanation, so "why this route" can be seen, not only
read. With a planned route the ride draws it on the street and can follow it. That route
ride is a first step, not a checked preview: the published site has no routing until
`ROUTING_URL` is set, the gate rides a route laid along a street rather than one planned by
Valhalla, and a route through a building passage rides through a drawn wall (see "Not in
this version").

## Decisions

| Question | Decision | Why |
|---|---|---|
| Where the 3D data comes from | Its own tileset, `public/ride.pmtiles`: one zoom (z15), built by Planetiler's YAML engine from `pipeline/ride-scene.yml` on the same pinned extract, engine and bbox as the basemap and overlay (`pipeline/build_ride.sh`) | Same pattern as the bike overlay: no new source, no new pin, the map, router and ride never disagree about what exists. The OpenMapTiles basemap could not serve: it drops raw heights, levels, lane tags and trees, and its z14 tile units are 0.5 m. |
| What the tiles carry | Raw OSM tags as strings (height, `building:levels`, width, lanes, the bike tags). The pipeline decides nothing | Every guess then happens in one tested place (`src/lib/ride/schema.ts`) and can carry its source. |
| Geometry frame | A local Transverse Mercator on WGS 84, centred on `LAUNCH_REGION.center`, metres (`src/lib/ride/frame.ts`) | Tile units are Web Mercator: 18% too long at this latitude. The frame matches PROJ to under 1 mm across the launch bbox and keeps distances to about 1 ppm. App and API coordinates stay EPSG:4326 `[lng, lat]`. It is not ITM and does no datum work. |
| Geometry build | In the browser, in a web worker, per tile as the rider moves (`src/lib/ride/tileScene.ts`, renderer-free and unit-tested) | Small download (tags, not meshes), styling stays in code, and the whole launch region is rideable without baking anything. Worst tile: about 28,000 surface triangles and 130 ms to build; with its trees and furniture about 190,000 triangles. |
| Drawing cost | No budget is promised yet: no phone has run this. Touch devices start without sun shadows and with half the rule-placed trees; a frame-time watchdog then gives up, in order, shadows, half the rule-placed trees, resolution, half the trees again (`RideEngine.adaptQuality`). `BUILD_INFO.ride` counts surface and model triangles apart | Rule-placed trees are most of the triangles (about 10.8 M of 12.6 M in the whole region, about 0.5 M of 0.7 M in the nine tiles around Habima), and they are decoration, so they are the first thing to give up. Measuring a mid-range phone is the first follow-up. |
| A tile that fails to load | Retried after 1 s, 3 s and 9 s, a request with no answer for 20 s counts as failed, and a tile that used up its retries starts again after 30 s. An answer counts only for the tile's current request. If the tile under the start gives up, the ride says so and offers the way back to the map (`src/lib/ride/tileLoads.ts`) | A dropped range request used to leave the rider on the loading screen for good. The state machine is pure and takes the time as an argument, so late, repeated and missing answers are tested with a manual clock and with generated orders. |
| Tile schema version | The archive's metadata `name` carries it (`bike-nav ride scene v1`, `RIDE_SCHEMA`); the ride refuses tiles of another version | The file keeps one URL, so a cached copy of the app could otherwise misread newer tiles. |
| Ride link | `#ride=lng,lat[,bearing]`: a start only. Opening a ride adds a history entry, so Back closes it | A route is not in the link: a shared or reloaded route ride opens as a free ride at its start. Carrying a route would need the trip in the URL, which the 2D app does not have either. |
| Where it is gated | Its own workflow, `.github/workflows/ride.yml`, on every push and pull request. Pages builds the ride tiles too, and publishes the map without the ride when that build fails | Pages deploys when the CI workflow is green. Inside CI, a ride failure would hold back a routing or safety fix of the map. |
| Renderer | three.js, in a lazy chunk that loads only when a ride opens; MapLibre stays the map client | First-person street level needs facades, instancing, fog and a cockpit, which a map renderer does not offer. The map's own bundle grows by 2 KB. |
| Bike infrastructure | `classifyWay` from `src/lib/bikeTags.ts` on each way's tags, colours from `INFRA_COLOR` | The design rule already in force: the map never draws a class the router does not count. `schema.test.ts` fails if the tile schema drops a tag key the table reads. |
| Heights | Mapped `height`, else mapped `building:levels` × 3.1 m + 1 m, else assumed from the building type and its id. Each building records which | In the launch bbox OSM gives a height or level count for about 1 building in 10 (measured, below). A guessed block and a measured one look the same once drawn, so the source has to survive to the screen. |
| Showing the guesses | A "data source" view tints every building by height source and hides rule-placed trees; its legend gives the shares for the loaded area | The owner's own rule from the knowledge base: height is the scarce column, and provenance must not be lost at render time. |
| Terrain | Flat ground | Tel Aviv is close to flat; a surface model would lift the ground under buildings. Noted as a limit, not hidden. |
| First extent | The whole launch region (`LAUNCH_REGION.bbox`, 221 tiles) | Streaming makes the extent free; quality follows OSM tagging and is best in the central city. The default start is Habima Square. |
| Availability | Decided at build time: a build made without `public/ride.pmtiles` has no ride button and never requests the file | Mirrors routing ("a build without it is view-only and says so") and keeps the existing gates and scenarios free of 404s. |

## Data flow

```
pinned Geofabrik extract ─┐
OSM water polygons ───────┴► Planetiler (ride-scene.yml, z15, launch bbox) ─► public/ride.pmtiles
ride.pmtiles ─► worker: decode tile ─► buildTileScene (clip to tile, project to the frame,
                extrude, paint ground layers, place furniture) ─► typed arrays
typed arrays ─► RideEngine (three.js): upload, camera, bike model, collisions, HUD
trip route (Valhalla, when the build has routing) ─► route line on the street + autopilot
```

## What is data and what is a guess

| On screen | Source |
|---|---|
| Building footprints, streets, paths, rails, parks, water, beach, the sea | OSM geometry |
| Bike lanes, tracks, shared paths and their side of the road | OSM tags through `bikeTags.ts` |
| Street and neighbourhood names (Hebrew first) | OSM `name:he`, `name` |
| Traffic signals, crossings, lamps, benches, bus stops, bike racks, bike-share docks | OSM nodes; a node mapped on the carriageway is moved to the kerb |
| Building height | Mapped, from levels, or assumed; recorded per building |
| Road width | Mapped `width`, else `lanes` × 3.1 m, else a table by highway type |
| Trees | Mapped trees and tree rows are data. Street and park trees placed by rule are decoration: counted apart and hidden in the data-source view |
| Facades, colours, the cockpit | Procedural, drawn in code. `building:colour` is used when mapped |

## Measured on 2026-12-22

From the pinned Geofabrik extract (2026-11-18), built and ridden by the "3D ride" workflow on
the pull request (`BUILD_INFO.ride` of that run, Planetiler 0.8.3, 13 of 13 schema examples):

- Tileset: 221 tiles, 4.4 MB. 79,102 building features, 48,063 way features, 4,280 km of drawn ways.
- Heights, counted per drawn piece (a building cut by a tile edge counts once per tile): 1.2%
  from a mapped height, 9.1% from mapped levels, 89.7% assumed. Around Habima Square (nine
  tiles, 8,264 buildings): 3%, 24%, 72%.
- Trees: 2,146 mapped in the whole bbox; about 200,000 placed by rule.
- Triangles: 1.85 M of surfaces (walls, roofs, ground) and 10.77 M of instanced models, nearly
  all rule-placed trees, in the whole region. The heaviest tile: 189,000 with its models.
- The gate on those tiles: Rothschild Boulevard and a second street drawn within 1 m of their
  tileset positions, 801.47 m apart in the scene and on the WGS 84 ellipsoid.

The session that wrote the code could not reach Geofabrik and developed against a stand-in
extract rebuilt from Overture release 2026-12-16.0 (its OpenStreetMap-sourced features); the
stand-in gave nearly the same shares (1.1%, 9.4%, 89.5%). Measured on Overture itself:

- A height or a level count for 8.2% of buildings in the bbox, 17.9% in the central city, 25%
  within 1 km of Habima.
- OSM is the source of 65,323 of the 78,999 footprints Overture lists in the bbox; the other
  13,676 are machine-traced and are not in the ride.
- Headless Chromium drew about 0.4 to 0.85 M triangles at a time around the starts that were tried.
- Bundle (gzip): first load 374 KB (369 KB before); the ride chunk 149 KB and its worker
  25 KB load only when a ride opens.
- Not measured: frame rate on any phone or real GPU (software WebGL only).

## How it is checked

- Unit tests beside the code (`src/lib/ride/*.test.ts`): the frame against PROJ and a geodesic
  length; tile seams; clipping; wall and roof orientation; height provenance; canopies and
  passages; lane side; kerb moves; rule-placed trees never in a building, road or water; the
  bike model; collisions; tile loading with a manual clock.
- Generated inputs (`properties.test.ts`, fast-check, fixed seed): frame round trip and
  orientation, tile placement within 2 cm of the exact projection for any point of any tile,
  ring area and clipping, line offsets, the bike's speed and step limits, and any order of
  tile asks, answers, failures and time.
- `npm run build:ride` runs Planetiler's `verify` on the schema's 13 examples before building,
  and fails on tiles without buildings, roads or sea, or of another schema version.
- `npm run qa:ride` (the "3D ride" workflow, after the tile build) opens a ride in headless
  Chromium and requires: street level with 0 errors; every drawn building with a recorded
  height source; visible attribution; two named streets, read from the tileset by the gate's
  own decoder and its own Web Mercator formulas, drawn within 1 m of their EPSG:4326 position
  with their name in the HUD, and the right WGS 84 geodesic distance apart (0.1%); ten
  seconds of pedalling equal in scene and ground metres; an autopilot ride that stays on a
  route laid along one of those streets; a rider that never ends up overlapping a wall; the
  data-source legend showing the shares the counts give; one dropped tile request retried;
  and, with every tile request failing, an error with the way back to the map.
  Scaling the tile geometry by 1.18 (the Web Mercator error) makes it fail, as tried on
  2026-12-22.
- What the gate cannot fail for: a rider deep inside a building (it tests overlap with wall
  lines, not containment), a route planned by a live Valhalla, and frame rate.

## Not in this version

- Municipal measured heights (Tel Aviv GIS layer 513): no licence is named for it, so it is
  not merged. With the owner's decision it would enter at build time as its own column.
- Terrain, bridges and tunnels (everything is drawn at grade; tunnels are skipped).
- Building passages: the way is drawn, but the building over it is a solid block, so a free
  rider is stopped at the wall and a route ride passes through it. A canopy (`building=roof`,
  a carport) without a mapped base is drawn as a slab at roof height with nothing to hit.
- A building mapped in parts that straddles a tile edge can show its outline on one side and
  its parts on the other.
- A measured drawing budget for phones (see "Drawing cost").
- Roof shapes, shop fronts, parked cars, people, sound.
- Turn-by-turn in the ride; the route line and autopilot only.
- A scenario in `.factory/scenarios/` (the driver has no fixture for a PMTiles archive yet).

## Open for the owner

1. **Bundle budget.** `.factory/evals.sh` allows 450 KB gzip for all JS and CSS in `dist/`.
   With the on-demand ride chunk the total is 548 KB, so `site.bundle-budget`, a regression
   check, fails on a build that has the ride, although the first load grows by 5 KB only.
   This pull request leaves the eval untouched: the check is the owner's. Options: budget
   the first load and the on-demand ride chunk separately, or raise the one number. Until one
   is chosen, merging turns that check red.
   **Decided by the owner on 2026-12-23: count the ride chunk apart.** `site.bundle-budget`
   now measures the first load (the files `dist/index.html` names, 450 KB as before) and a new
   `site.on-demand-budget` measures every other JS and CSS file (210 KB; the ride chunk and
   its worker are 174 KB). Every file is in exactly one of the two.
2. **New dependencies.** Runtime: `three`, `earcut`, and `@mapbox/vector-tile` and `pbf`, which
   move from development to runtime dependencies (the ride worker decodes tiles with them;
   all three besides `three` were already installed for MapLibre). Development: `@types/three`,
   `@types/earcut`, and `fast-check` for the generated-input tests (the factory's
   `brain/STACK.md` names it for this and asks only that it be named). CLAUDE.md asks before
   adding one; this pull request is the ask.
3. **Phones.** Nobody has seen this on a phone. Opening the ride on one is the first thing
   worth doing after the tiles are built.

## Challenges (design-skeptic, 2026-12-22)

1. **Phone cost is unknown, and the figure given leaves out most of the scene.** VISION.md says "Mobile-first", but no phone or GPU has run this; `PROJECT_STATE.md` says so ("frame rate is unknown") and this doc does not. "Worst tile: about 28,000 triangles" is `stats.triangles` (`src/lib/ride/tileScene.ts:593`): walls, roofs and ground only. Trees are about 50 triangles each (`src/ride/models.ts`, `tree`). On the stand-in tileset the most wooded tile has 3,537 trees, so about 177,000 triangles of trees alone; the nine tiles around Habima hold about 190,000 scene triangles plus about 506,000 of trees, and trees are also drawn into the shadow map. The 2D map stays mounted underneath (`src/App.tsx`), so a phone also holds two WebGL contexts. Cheapest check: open Habima and the most wooded tile on one mid-range Android phone and one iPhone, ride for two minutes each, and record frame rate and whether the tab survives. If right: state a frame-rate and triangle budget here, count instances in `BUILD_INFO.ride`, and thin the rule-placed trees or start without shadows on phones.
   - Resolution: changed: the doc and `BUILD_INFO.ride` now count model triangles apart from surfaces (10.77 M against 1.85 M on the real extract; the heaviest tile 189,000 with its models). Touch devices start without sun shadows and with half the rule-placed trees, and the frame-time watchdog thins trees before it lowers resolution ("Drawing cost" above). The frame rate on a real phone is still unknown; that is now said in "Measured" and in "Open for the owner", and no budget is promised until it is measured. The 2D map stays mounted under the ride so that closing is instant; MapLibre repaints only when its view changes, but it does hold a second WebGL context, which a phone test must cover.
2. **The reason the ride belongs in this product is neither checked nor available on the published site.** The Goal rests on previewing a planned route. `scripts/qa/ride.mjs` never plans one, no scenario does ("Not in this version"), and the Pages build is view-only while `ROUTING_URL` is unset (`.github/workflows/pages.yml:5-7`). The preview can also mislead: autopilot returns before the collision step (`src/ride/RideEngine.ts:605-623`), so it passes through whatever is drawn across the route; tunnels, including building passages, are skipped (`tileScene.ts:391`); and all 160 `building=roof` features in the stand-in lack `min_height`, so each canopy becomes a solid block from the ground up (`schema.ts:95`, `tileScene.ts:344`). There, 475 of 34,517 rideable way pieces (1.4%) pass through a drawn wall or within a rider's 0.45 m of one. Simpler alternative: preview the route in MapLibre with a pitched camera and `fill-extrusion` buildings from the basemap already shipped. It needs no new tileset, dependency or CI step; it gives up facades, trees, the handlebar view and free riding, which is the experience Ze'ev asked for. Cheapest check: ask the owner whether the ride is a product feature or a showpiece, and add a `qa:ride` step that opens a ride on the scenario fixture route, runs autopilot to the end and counts wall crossings. If right: build the MapLibre preview first, or keep the ride, reword the Goal, and draw roofs and passages as open.
   - Resolution: kept: the owner asked for this experience by name (a first-person ride like the Manhattan one, "in Tel Aviv"), so the MapLibre extrusion preview is not built in its place; it stays a good, cheaper follow-up for route preview. changed: the Goal now says the free ride is what is delivered and checked and that the route ride is a first step; `building=roof` and carports without a mapped base are slabs at roof height with nothing to hit; building passages are drawn and their limit is listed; `qa:ride` rides the autopilot along a route laid on a real street and requires it to stay within 1.5 m. Not done: a route planned by a live Valhalla in the gate, and counting wall crossings along it.
3. **Merging makes the whole map's release depend on the ride.** `build:ride` and `qa:ride` run in the only CI job (`.github/workflows/ci.yml`, job `verify`), Pages deploys only when CI succeeds or by hand (`pages.yml:25`) and builds the ride tiles again with no fallback, so a ride failure blocks a routing or safety fix. These steps have never run on their real inputs: no docker run, no pinned extract, and the local water file is an 18 KB stand-in for the worldwide one. An empty sea would pass, because `scripts/ride/measure-ride.ts` fails only on no buildings or no roads. Separately, `site.bundle-budget` is a regression check (`.factory/evals.sh`, no `--kind`), and the factory's `brain/playbooks/pm.md:31` needs every regression check to pass before a release, so merging with "Open" item 1 unanswered turns the release gate red. Cheapest check: read this pull request's CI run on the real extract (step times, `features.sea`, height shares) before approving. If right: move the ride to its own CI job, let Pages publish without the ride when `build:ride` fails (a build without the file is already supported), require a non-zero `features.sea`, and settle the budget in the same merge.
   - Resolution: changed: the ride has its own workflow (`.github/workflows/ride.yml`, 40-minute limit) and `ci.yml` is as it was, so Pages no longer waits for the ride; Pages publishes the map without the ride when the ride tiles fail to build; the build fails on tiles with no sea or of another schema version. The first run on the real extract was this pull request's "3D ride" run: green, with 66 sea features, and its numbers are the ones in "Measured". kept: the water polygons URL is undated, as for the basemap; its md5 is recorded in `BUILD_INFO.ride`. Open with the owner: the bundle budget ("Open for the owner" 1), which this pull request does not edit.
4. **`qa:ride` cannot fail for several things this doc says it requires.** Tested in a scratch copy with all tile geometry scaled by 1.18 (the exact Web Mercator error the frame exists to avoid) and every street name removed: `qa:ride` still printed PASS. "A scene metre equal to a ground metre" compares the bike with `frame.toLngLat` of the same bike (`scripts/qa/ride.mjs:122-126`, `RideEngine.ts:273`), so tile placement is never tested. "A named street" checks text that always has a fallback (`src/ride/RideView.tsx`, `ride-street`). "Recorded height sources" sums the sources and calls the sum the building count (`ride.mjs:98`), and three rounded shares of one total always land within 99 to 101 (`ride.mjs:160`). `frame.test.ts` does cover the projection in isolation; nothing covers it in the running app. Cheapest check: repeat that mutation. If right: assert that a street with a known OSM position is within 1 m of it in the loaded scene, assert the expected street name at the default start, compare the building count with the tile's own, and correct "How it is checked".
   - Resolution: changed: the gate now reads two named streets from the tileset itself and requires each drawn within 1 m of its EPSG:4326 position, its name in the HUD, and the WGS 84 geodesic distance between them; it compares the drawn building count with the count of recorded sources and the legend with the counts. checked: with tile geometry scaled by 1.18 the gate fails on placement (70.8 m and 42.4 m off) and on the street name. "How it is checked" now lists what the gate still cannot fail for.
5. **One dropped request can leave the rider on the loading screen for good.** A failed tile is only logged (`RideEngine.ts:371`); its entry stays `'pending'`, is never requested again (`:392`) and is never evicted (`:398`), and the ride cannot start until the centre tile arrives (`:663`). Tested in a scratch copy by aborting one range request: after 60 s the phase was still `loading`, 8 of 9 tiles were loaded, no further request was made and no error was shown. A tile lost mid-ride likewise stays a hole with no walls. The factory's `state-machines.md` asks for a model-based or manual-clock check where bugs are about retries and order, and this doc names no failure behaviour. Cheapest check: that aborted request as a `qa:ride` step. If right: add a failed state with a bounded, spaced retry, an error with a way back to the map when the centre tile gives up, and a manual-clock test of late, repeated and missing tiles.
   - Resolution: changed: `src/lib/ride/tileLoads.ts` (bounded, spaced retries, a timeout, a fresh round after a cooldown, stale and repeated answers dropped), an error with the way back to the map when the tile under the start gives up, and the worker opens a fresh archive after a failed read. checked: manual-clock tests and a generated-order test of asks, answers, failures and time; `qa:ride` aborts one tileset request and requires all nine tiles after the retry, then aborts every tile request and requires the error screen and the return to the map.

Smaller findings from the same read, all changed on 2026-12-22: the HUD no longer gives a
cycleway the shared table rejects the "dedicated" colour; Back closes the ride instead of
leaving the app; the tile schema has a version; generated-input tests were added; the
dependency list above is complete; the height shares in `schema.ts` point here instead of
quoting a second figure.
