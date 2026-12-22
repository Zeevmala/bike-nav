# 3D ride: cycle through Tel Aviv at street level

Status: **proposed** in the pull request that adds it (2026-12-22). Merging that pull request
approves this design. Asked for by Ze'ev on 2026-12-22, with a browser game that lets you
cycle through Manhattan as the reference for the experience (nothing of it is copied: no
code, models or textures).

## Goal

A rider opens the map, taps "ride from here" and is on a bicycle in a 3D Tel Aviv built from
the same data as the map and the router: first-person handlebar view, the street's name on
screen, a north-up mini-map, the city seen from above while it loads. With a planned route,
the ride follows it, so a route can be previewed at street level before riding it.

It serves the product (VISION.md) in one specific way: the ride paints bike infrastructure
with the same classes and colours as the route explanation, so "why this route" can be seen,
not only read.

## Decisions

| Question | Decision | Why |
|---|---|---|
| Where the 3D data comes from | Its own tileset, `public/ride.pmtiles`: one zoom (z15), built by Planetiler's YAML engine from `pipeline/ride-scene.yml` on the same pinned extract, engine and bbox as the basemap and overlay (`pipeline/build_ride.sh`) | Same pattern as the bike overlay: no new source, no new pin, the map, router and ride never disagree about what exists. The OpenMapTiles basemap could not serve: it drops raw heights, levels, lane tags and trees, and its z14 tile units are 0.5 m. |
| What the tiles carry | Raw OSM tags as strings (height, `building:levels`, width, lanes, the bike tags). The pipeline decides nothing | Every guess then happens in one tested place (`src/lib/ride/schema.ts`) and can carry its source. |
| Geometry frame | A local Transverse Mercator on WGS 84, centred on `LAUNCH_REGION.center`, metres (`src/lib/ride/frame.ts`) | Tile units are Web Mercator: 18% too long at this latitude. The frame matches PROJ to under 1 mm across the launch bbox and keeps distances to about 1 ppm. App and API coordinates stay EPSG:4326 `[lng, lat]`. It is not ITM and does no datum work. |
| Geometry build | In the browser, in a web worker, per tile as the rider moves (`src/lib/ride/tileScene.ts`, renderer-free and unit-tested) | Small download (tags, not meshes), styling stays in code, and the whole launch region is rideable without baking anything. Worst tile: about 28,000 triangles and 130 ms to build. |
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

The pinned Geofabrik extract is not reachable from the session that wrote this, so these
come from a stand-in extract rebuilt from Overture release 2026-12-16.0 (OpenStreetMap-sourced
buildings only), run through the committed schema, build script and scene builder. The pull
request's CI run on the real extract replaces them (`pipeline/BUILD_INFO.ride`).

- Tileset: 221 tiles, 3.8 MB. 73,397 building features, 52,148 way features, 3,994 km of drawn ways.
- Heights: 1.1% from a mapped height, 9.4% from mapped levels, 89.5% assumed (per tile piece).
  Around Habima Square (nine tiles): 3%, 24%, 72%.
- Trees: 1,881 mapped in the whole bbox; about 180,000 placed by rule.
- OSM holds 65,323 of the 78,999 footprints Overture lists in the bbox; the other 13,676 are
  machine-traced and are not in the ride.
- Bundle (gzip): map 371.5 KB (369.4 before), ride chunk 146.5 KB and worker 24.9 KB, loaded on demand.

## How it is checked

- Unit tests beside the code (`src/lib/ride/*.test.ts`): the frame against PROJ and a geodesic
  length; tile seams; clipping; wall and roof orientation; height provenance; lane side;
  kerb moves; rule-placed trees never in a building, road or water; the bike model; collisions.
- `npm run build:ride` runs Planetiler's `verify` on the schema's 13 examples before building.
- `npm run qa:ride` (CI, after the tile build): opens a ride in headless Chromium and requires
  street level with 0 errors, buildings with recorded height sources, a named street, visible
  attribution, a scene metre equal to a ground metre, walls that hold, and the data-source view.

## Not in this version

- Municipal measured heights (Tel Aviv GIS layer 513): no licence is named for it, so it is
  not merged. With the owner's decision it would enter at build time as its own column.
- Terrain, bridges and tunnels (everything is drawn at grade; tunnels are skipped).
- Roof shapes, shop fronts, parked cars, people, sound.
- Turn-by-turn in the ride; the route line and autopilot only.
- A scenario in `.factory/scenarios/` (the driver has no fixture for a PMTiles archive yet).

## Open for the owner

1. **Bundle budget.** `.factory/evals.sh` allows 450 KB gzip for all JS and CSS in `dist/`.
   With the on-demand ride chunk the total is 543 KB, so `site.bundle-budget` will fail,
   although the first load is unchanged. This pull request leaves the eval untouched.
   Options: budget the first load and the ride chunk separately, or raise the one number.
2. **New dependencies.** `three` and `earcut` (already installed as a MapLibre dependency).
   CLAUDE.md asks before adding one; this pull request is the ask.
