# CLAUDE.md — operating rules (read every run)

Bicycle navigation map that has to beat Google Maps bike directions, launching in
Tel Aviv-Yafo. OSM data, MapLibre GL client, self-hosted Valhalla routing with our own
cost tuning, and every route explains itself.

Anchor files: [VISION.md](VISION.md) north star · [docs/architecture.md](docs/architecture.md)
locked decisions · [specs/TODO.md](specs/TODO.md) work queue + loop contract ·
[PROMPT.md](PROMPT.md) per-tick iteration prompt · [PROJECT_STATE.md](PROJECT_STATE.md)
sprint history / PM log.

## Stack

React 19 + TypeScript (strict) + Vite · MapLibre GL JS 5 · three.js (3D ride only, lazy chunk) · Zustand · Vitest ·
Valhalla (Docker, bicycle costing) · OSM via Geofabrik `israel-and-palestine` extract ·
Planetiler → PMTiles for the basemap (OpenFreeMap only as a keyless dev fallback).

## Commands

| Command | Role |
|---|---|
| `npm run verify` | **The verifier** — `eslint .` → `vitest run` → `tsc -b && vite build`; exit 0 = green |
| `npm run dev` | Vite dev server (http://localhost:5173) |
| `npm test` | Unit tests only |
| `npm run qa:smoke` | Render smoke gate — builds with the `window.__map` QA oracle, serves `vite preview`, headless Chromium (playwright-core) must see MapLibre `load` with 0 console/page errors; screenshot → `scripts/qa/out/smoke.png`. With the own basemap (default) it needs `public/basemap.pmtiles` and `public/bike-overlay.pmtiles` and fails unless both PMTiles sources rendered features, the © OpenStreetMap attribution is visible, and a one-sided painted lane hit-tests on its tagged side at z17.5 (screenshot → `scripts/qa/out/lane.png`; `VITE_BIKE_OVERLAY_URL=off` skips the overlay checks). `VITE_BASEMAP_STYLE` overrides the style URL, `VITE_BASEMAP=openfreemap` uses the dev fallback; `QA_CHROMIUM_PATH` picks a local Chromium. Runs in CI after verify and the tile build |
| `npm run build:tiles` | `pipeline/build_tiles.sh`: Planetiler (OpenMapTiles profile, pinned `PLANETILER_IMAGE`) on the pinned extract (`pipeline/osm-extract.env`, shared with routing) clipped to `BASEMAP_BBOX` (= `LAUNCH_REGION.bbox`) → `public/basemap.pmtiles`; provenance + size in `pipeline/BUILD_INFO` (both gitignored). Needs docker, curl, md5sum |
| `npm run build:overlay` | `pipeline/build_overlay.sh`: bike overlay tileset. Planetiler `verify` on the schema's examples first (fails on any FAIL; 0.8.3 exits 0 on failures, so the summary is checked), then `generate-custom --schema=pipeline/bike-overlay.yml` (pinned `PLANETILER_IMAGE`) on the same pinned extract and `BASEMAP_BBOX` as the basemap (shared fetch/pins in `pipeline/lib.sh`) → `public/bike-overlay.pmtiles` (one `bike` line layer). Provenance in `pipeline/BUILD_INFO.overlay` (extract date + md5, engine, schema sha256, size, km per `class` × `side` measured from the z14 tiles by `scripts/overlay/measure-overlay.ts`, tile-clipped so buffers are not double-counted); both gitignored. `PLANETILER_JAR` runs a local jar instead of docker. Needs docker (or java), curl, md5sum, node. Runs in CI after `build:tiles` |
| `npm run build:ride` | `pipeline/build_ride.sh`: ride scene tileset for the 3D ride ([design](docs/designs/ride-3d.md)). Planetiler `verify` on the examples in `pipeline/ride-scene.yml` first, then `generate-custom` at z15 only (pinned `PLANETILER_IMAGE`) on the same pinned extract and `BASEMAP_BBOX` as the basemap, plus the OSM water polygons the basemap build caches in `pipeline/.cache/sources` (downloaded here when missing) → `public/ride.pmtiles` (layers `sea`, `building`, `road`, `area`, `line`, `point`, `place`; raw OSM tags, nothing derived). Provenance in `pipeline/BUILD_INFO.ride`: extract date + md5, engine, schema sha256, size, and what the tiles hold as the browser builds it (`scripts/ride/measure-ride.ts`: buildings by height source, km of ways, mapped vs rule-placed trees, triangles); both gitignored. `PLANETILER_JAR` runs a local jar. A build of the app made without `public/ride.pmtiles` has no ride. Runs in CI after `build:overlay` |
| `npm run qa:ride` | **3D ride gate** — builds with the `window.__ride` QA oracle, serves `vite preview`, opens `#ride` in headless Chromium (software WebGL) and fails unless: the ride reaches street level with 0 console/page errors; buildings are drawn and each has a height source; © OpenStreetMap is visible; two named streets, read from the tileset by the gate's own decoder and Web Mercator formulas, are drawn within 1 m of their EPSG:4326 position with their name in the HUD and the WGS 84 geodesic distance apart (0.1%); 10 s of pedalling covers the same distance in scene metres as between the reported positions (0.5%); the autopilot stays on a route laid along a street; the up arrow moves the bike; rides in eight directions never end overlapping a wall; the data-source legend shows the shares the counts give; Esc returns to the map; one dropped tile request is retried; with every tile request failing the ride shows an error and the way back. Needs `public/ride.pmtiles` (and `public/basemap.pmtiles`, or `QA_RIDE_ALONE=1` to run without a basemap). Screenshots → `scripts/qa/out/ride-overview.png`, `ride.png`, `ride-source.png`. `QA_RIDE_START=lng,lat[,bearing]` picks the start. Runs in its own workflow, `.github/workflows/ride.yml` |
| `routing/build.sh` | Builds Valhalla bicycle tiles with elevation from the pinned Geofabrik `israel-and-palestine` extract (`EXTRACT_DATE`, YYMMDD, in `pipeline/osm-extract.env`) using the pinned image (`VALHALLA_IMAGE`); output in `routing/data/`, provenance in `routing/BUILD_INFO` (both gitignored). Needs docker, curl, md5sum |
| `docker compose -f routing/docker-compose.yml up -d` | Local Valhalla on http://localhost:8002 serving `routing/data/` |
| `routing/cloudrun/prepare.sh` · `check-live.sh` · `setup-gcp.sh` | **Public router** ([docs/routing-hosting.md](docs/routing-hosting.md)): `prepare.sh` stages the Cloud Run image context from `routing/data/` (tile extract, elevation, a hardened `valhalla.json`: only route/trace_attributes/height/locate/status, bicycle ≤ 100 km and 10 locations) into gitignored `routing/cloudrun/context/`; `check-live.sh URL` runs the smoke, the CORS header check, `/trace_attributes` and `/height`, and checks `/isochrone` is refused; `setup-gcp.sh PROJECT_ID [REGION]` is the owner's one-time Google Cloud setup (Artifact Registry, service accounts, Workload Identity Federation for this repo's main branch, budget alert) and prints the repo variables. `.github/workflows/routing-deploy.yml` builds, gates (smoke + `verify:routes` on the image, then on the live URL) and deploys to Cloud Run |
| `routing/smoke.sh` | Routing smoke: Habima → TAU `/route` with `costing=bicycle` must return a 4–15 km route (needs jq; `VALHALLA_URL` overrides) |
| `npm run gen:overlay-schema` | Regenerates `pipeline/bike-overlay.yml` (Planetiler custom-map schema: one `bike` line layer, min zoom 12, `class`/`side`/`surface`/`oneway`/`name:he`/`name`) from the shared table `src/lib/bikeTags.ts`, with `specs/bike-tag-fixtures.json` as its `examples`. The YAML is committed but generated: `src/lib/overlaySchema.test.ts` fails `npm run verify` on any diff and checks the emitted expressions reproduce `classifyWay` (fixtures + seeded fuzz). Run it after any `bikeTags.ts` or fixture change |
| `npm run verify:overlay` | **Overlay ↔ router consistency gate** — reads `public/bike-overlay.pmtiles` (z14, tile-clipped and stitched per way × class × side), map-matches a seeded sample of each class (400, or all; `OVERLAY_SAMPLE=all`) on the local Valhalla (`/trace_attributes` `map_snap`, bicycle costing) in its drawn direction (left-side facilities ridden against the way; one-sided features try both directions) and compares `classifyEdge` of the way's matched edges with the drawn class, length-weighted. Fails when the overlay draws `dedicated`/`lane`/`shared_path` where the router's class is lower on > 2% of sampled length; known disagreements are XFAIL by way id in `specs/overlay-known.json`. Prints agreement % and mismatch km by router edge attributes and by OSM tag pattern; mismatches (way id, OSM tags via `OVERLAY_OSM_PBF` + osmium, drawn vs router classes) → `scripts/overlay/out/report.json`; `VALHALLA_URL` overrides. Runs in Routing CI after the golden gate |
| `npm run verify:routes` | **Golden-route gate** — for each O/D in `specs/golden-routes.json`: `/route` + `/trace_attributes` (edge_walk) on the local Valhalla; fails on no route, length over `maxKm`, motorway/trunk (trunk OK only on a separated track), a shape that does not re-match under strict bicycle costing (access/`bicycle=no`/wrong-way one-way), or a missing required street (Rothschild). Negative control (car + `use_highways: 1`) must be caught. Bicycle cases route with the rider profile (`src/lib/profile.ts` `ACTIVE_PROFILE`), which must beat Valhalla's default costing on the set (higher dedicated-infra share, ≤ 10% extra distance); a `use_roads` sweep and each case's explain breakdown are printed (informational). Report → `scripts/routes/out/report.json`; `VALHALLA_URL` overrides. Must pass on any routing/costing/graph change |
| `specs/route-baseline.json` | **Route-quality ratchet** checked by `npm run verify:routes` (`src/lib/ratchet.ts`): the active profile's dedicated and dedicated + lane shares may not drop > 0.5 pp, nor total distance grow > 2%, vs the last accepted live numbers; an improvement prints the baseline to commit with the change; a new extract or case count reports "not comparable" instead of failing. Loosening it needs a human `Judge-Change:` |
| `node --experimental-strip-types scripts/factory/judge-guard.ts [base] [head]` | **Judge guard** (defaults `origin/main` `HEAD`): fails when the range deletes/skips tests, adds `eslint-disable`/`@ts-ignore`, loosens the golden set, the route baseline or the profile gate's thresholds, changes the verify/lint/test/build scripts, lowers TS strictness, or edits the protected files in `src/lib/judgeGuard.ts`, unless a commit carries a human `Judge-Change: <reason>` trailer. PR check in `.github/workflows/judge-guard.yml`. See [docs/factory.md](docs/factory.md) |

Commands added by queue items (routing stack, golden-route gate, tile build, render QA)
must be added to this table in the same commit that creates them.

CI: `.github/workflows/ci.yml` runs `npm run verify`, then `npm run build:tiles`, `npm run build:overlay` and `npm run qa:smoke` on the own basemap, on every push and PR;
`.github/workflows/ride.yml` runs `npm run build:ride` and `npm run qa:ride` on every push and PR, apart from CI so that the ride never holds back a deploy of the map;
`.github/workflows/pages.yml` publishes the preview link (GitHub Pages) after CI is green on main: basemap, overlay and ride tiles rebuilt (the map is published without the ride if its tiles fail to build), `--base` = the Pages path, routing from the repo variable `ROUTING_URL` (unset = view-only build that says so), then checks the live page and a PMTiles range request (206);
`.github/workflows/routing.yml` runs `routing/build.sh` → compose up → `routing/smoke.sh` → `npm run verify:routes`
→ `npm run build:overlay` → `npm run verify:overlay` when `routing/**`, the golden set, a gate, costing
(`src/lib/profile.ts`), the ratchet (`src/lib/ratchet.ts`, `specs/route-baseline.json`), or the overlay table/schema/build (`src/lib/bikeTags.ts`, `pipeline/bike-overlay.yml`) changes;
`.github/workflows/routing-deploy.yml` deploys the router to Cloud Run on main pushes that touch `routing/**` or the extract pin (skipped until the GCP repo variables exist; the preview link routes once `ROUTING_URL` is set to its URL);
`.github/workflows/judge-guard.yml` runs the judge guard on every PR.

## Invariants (violations are P0)

- **Routing correctness beats routing speed.** A route that sends a bike onto a motorway,
  against a one-way without `oneway:bicycle=no`, or through `access=no`/`bicycle=no` is a P0
  bug, not a tuning issue. Once the golden-route gate exists, it must pass on every change
  that touches routing, costing, or the graph build.
- **Every route explains itself.** A route shown to a rider carries per-segment reasons
  (infrastructure type, surface, grade, traffic exposure). No opaque "fastest" line.
- **Coordinates:** EPSG:4326, GeoJSON axis order `[lng, lat]` everywhere in the app and API.
  The 3D ride alone builds geometry in a local metric frame (`src/lib/ride/frame.ts`, a
  Transverse Mercator on WGS 84); it converts at its edge and never builds from tile units.
  Israeli municipal data arrives in ITM (EPSG:2039); reproject explicitly in the pipeline,
  never in the client, and never guess a CRS from coordinate ranges.
- **Licensing:** OSM data is ODbL. "© OpenStreetMap contributors" stays visible on the map.
  User-generated data (saved routes, reports) lives in a separate store and is never merged
  into an OSM-derived database (share-alike would attach to it).
- **No secrets in the client.** No API keys in `src/**` or `index.html`; no paid basemap
  that needs one.
- **Hebrew first-class:** the RTL text plugin is registered before any map renders; labels
  prefer `name:he`, fall back to `name`, with `name:en` available.
- **Generated data is never committed:** OSM extracts, Valhalla tiles, PMTiles are rebuilt
  from pinned scripts and gitignored. Record the extract date with every build.

## Conventions

- Conventional commits. Autonomous work lands on `loop/auto` behind a PR; never push to `main`.
  Ticks never merge. `.github/workflows/factory-automerge.yml` merges the `loop/auto` PR once
  every check on its head commit is green (CI `verify`, judge `guard`, and Routing when it
  ran; decided by Ze'ev 2026-11-26). Label a PR `no-automerge` to hold it for review.
- Functional React components + hooks; Zustand for state.
- Pure logic (costing, geometry, parsing) goes in `src/lib/**` with Vitest tests next to it.
- Progress is marked only in `specs/TODO.md` (`[x]` / `BLOCKED:`); every tick's outcome is
  one row in `specs/results.tsv`; sprint-level summaries go to `PROJECT_STATE.md`. The agent
  forgets — the repo doesn't.
- Judges are fixed for autonomous ticks: tests, gates, the golden set and
  `specs/route-baseline.json` may be extended or tightened, never weakened, and only a human
  writes a `Judge-Change:` trailer ([docs/factory.md](docs/factory.md)).

<!-- factory:start -->
## Factory

This repo is built by a design-gated factory. Humans approve designs and merge pull requests. Unattended runs build one ticket at a time and give it a first review.

- Approved designs live in `docs/designs/`, indexed by `docs/designs/SITEMAP.md`. A ticket implements one slice of one design and links it.
- EGM artifact directory: docs/designs/drafts
- The gate is `bash .factory/check.sh`.
- Ticket labels: `needs-triage`, `needs-info`, `ready-for-agent`, `agent-in-progress`, `in-review`, `ready-for-human`. Release labels: `pm-report`, `release-ready`, `release-blocked`.

### Brain
Shared context lives in the factory repository's `brain/` (unattended runs get a copy in `.factory-run/brain/`); this project's own is `docs/brain/`.
- Read `brain/FACTS.md`, `brain/PRINCIPLES.md`, `brain/STACK.md` and the playbook for your role before any task, and `docs/brain/DECISIONS.md` and `docs/brain/lessons/` before changing this project. Search the decisions and lessons for the ticket's key terms before you design anything. Unattended runs also get `.factory-run/decisions-current.md` (decisions in force) and `.factory-run/lessons-index.md` (one line per lesson), compiled from these files at the start of the run.
- Never overwrite a brain entry. Add a new dated entry that says what it replaces: `(replaces YYYY-MM-DD)`, plus that entry's opening words when the date has more than one. Replace a shared decision from this project only when the ticket asks for it.
- Always date: entries start with `YYYY-MM-DD`; new lesson files are named `docs/brain/lessons/YYYY-MM-DD-issue-N.md` and start with YAML frontmatter (`date`, `ticket`, `tags`).
- State facts about the owner or the project only if they are in `brain/FACTS.md` or provable from the code. Otherwise leave them out.

### Project manager and evals
- Every factory repo has a project manager (`docs/teams.md`). Once a day it updates the one issue labelled `pm-report`, "Road to production": the next milestone, the release gate from the factory's `brain/playbooks/pm.md` with evidence for each item, the critical path, what is stuck, and at most five questions for the owner. Answer a question in a comment there; the next run reads it. It may file up to three tickets labelled `proposal`; they wait for `ready-for-agent` like any other.
- `.factory/evals.sh` measures what "works" means here (geometry, data, build size, the page at phone and desktop size). Check ids start with a department: `pm`, `dev`, `qa`, `data`, `geo`, `design`, `site`. A `regression` check that fails blocks a release; a `capability` check is a target. When a bug is fixed, add the check that would have caught it. See the factory's `evals/README.md`.
- In a session, the `project-manager` agent in `.claude/agents/` gives the same view on demand.
- Before a design is approved, or a hard-to-reverse decision is made, run the `design-skeptic` agent on it. It appends a "Challenges" section to the design doc; each challenge is resolved there (changed, kept or checked) before approval, and a resolution that sets a rule goes into `docs/brain/DECISIONS.md`.
- Code whose bugs are about order (presence, sync, retries, reconnects, timers) is checked with a model-based test, a manual-clock scenario or a TLA+ spec, picked by the factory's `brain/playbooks/state-machines.md`.
- `.factory/scenarios/` holds scenarios that drive the app (see the factory's `evals/DRIVE.md`). A user-facing change is checked by using the app, not only by unit tests.

### Always
- Write the failing test before the code that makes it pass.
- Run the gate commands and report what they printed before saying anything passes.
- Use the terms in `GLOSSARY.md` for names. Keep changes inside the ticket.

### Ask first
In a session with a person, ask. In an unattended run, write the question to `.factory-run/BLOCKED.md` and stop.
- Adding or upgrading a dependency the design does not name.
- Changing a public interface, a database schema, or a data format.
- Anything the ticket and the design disagree about.

### Never
- Edit `.github/` or `.factory/` from an unattended run.
- Weaken or delete a test, lint rule or type check to get to green.
- Commit credentials, `.env` files, model weights or data files.
- Push to the default branch or merge a pull request.
<!-- factory:end -->
