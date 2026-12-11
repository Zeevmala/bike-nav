# Review checklist (bike-nav)

A violation of any item is a blocking finding, except an item that starts with `(observe)`: the reviewer reports those without blocking, and you remove the mark once the weekly digest shows the item is right when it fires.

## Routing
- Routing correctness beats speed. Nothing may route a bike onto a motorway, against a one-way without `oneway:bicycle=no`, or through `access=no` or `bicycle=no`.
- A change to routing, costing (`src/lib/profile.ts`), the graph build or the golden set says that `npm run verify:routes` was run, or leaves it to `routing.yml` and says so.
- Every route shown to a rider carries per-segment reasons (infrastructure, surface, grade, traffic exposure).
- A change to `src/lib/bikeTags.ts` or the tag fixtures comes with a regenerated `pipeline/bike-overlay.yml` (`npm run gen:overlay-schema`).

## Spatial
- Coordinates are EPSG:4326 with `[lng, lat]` everywhere in the app and API. ITM (EPSG:2039) data is reprojected explicitly in the pipeline, never in the client, and no CRS is guessed from coordinate ranges.
- Distances are geodesic, never computed on raw degrees.
- (observe) Property tests: new or changed code in `src/lib/**` that computes on coordinates, geometries or costs has a fast-check test for each invariant it is meant to hold, with a fixed seed.

## Data, licensing and client
- "© OpenStreetMap contributors" stays visible on the map. User-generated data stays in a separate store and is never merged into an OSM-derived database.
- OSM extracts, Valhalla tiles and PMTiles are never committed; builds record the extract date.
- No API keys in `src/**` or `index.html`, and no basemap that needs one.
- The RTL text plugin is registered before any map renders; labels prefer `name:he`, then `name`.
- Pure logic lives in `src/lib/**` with a Vitest test beside it.
- A new dependency is justified in the commit message and does not duplicate one already installed.
