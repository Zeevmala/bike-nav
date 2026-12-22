# Decisions

Decisions for this project, and why. Append; never edit an entry. To reverse one, add a new entry that names the one it replaces. Decisions that apply to every project live in the factory's `brain/DECISIONS.md`.

Format: `YYYY-MM-DD — decision. Why. (replaces YYYY-MM-DD, if it does)`

Runs read a compiled view of this log, built by `scripts/brain-views.mjs` in the factory repository, in which a replaced entry no longer binds. For the view to resolve a replacement: when the replaced date has more than one entry, follow the date with that entry's opening words, `(replaces 2026-11-16 No GCP)`; when only part of the entry changes, say so, `(replaces the hosting part of 2026-11-16 No GCP)`, and the old entry stays in force with a pointer to the new one.

- 2026-12-22 — The 3D ride draws from its own single-zoom tileset (`public/ride.pmtiles`, z15, `pipeline/ride-scene.yml`), built from the same pinned extract, engine and bbox as the basemap and overlay, and the tiles carry raw OSM tags only. Why: one source for map, router and ride; every derived number (height, width) is computed in one tested place in the client and keeps its source. (docs/designs/ride-3d.md)
- 2026-12-22 — 3D geometry is built in a local Transverse Mercator frame on WGS 84 centred on `LAUNCH_REGION.center` (`src/lib/ride/frame.ts`), never from tile units. Why: Web Mercator is 18% too long at Tel Aviv's latitude; the frame matches PROJ to under 1 mm in the launch bbox. App and API coordinates stay EPSG:4326 `[lng, lat]`.
- 2026-12-22 — three.js renders the ride only, in a lazy chunk; MapLibre stays the map client. A build without `public/ride.pmtiles` has no ride. Why: street level needs a scene engine, and the map's first load must not pay for it.
- 2026-12-22 — Anything the ride draws that OSM does not state is marked as such: a building height records `height`, `levels` or `assumed`; rule-placed trees are counted apart from mapped ones and hidden in the data-source view. Why: a guessed block and a measured one look the same once drawn.
