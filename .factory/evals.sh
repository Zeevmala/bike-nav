#!/usr/bin/env bash
# Evals: what "works" means for this project, measured, so the project manager can gate a release
# on numbers instead of impressions. The factory runs the default branch's copy of this file daily
# (pm.yml) on a read-only runner; unattended build runs cannot edit it, so the loop never grades
# itself. Every line records one check into $EVALS_OUT; see the factory's evals/README.md.
#
# Run it yourself:  FACTORY_EVALS=../factory/evals bash .factory/evals.sh && node ../factory/evals/bin/evals-report.mjs
#
# Check ids start with a department: dev, qa, data, geo, design, site, pm.
# --kind regression (default) must keep passing; --kind capability is a target you are climbing.
#
# Not here (they need docker, the Geofabrik download or a running Valhalla, and stay in CI):
# build:tiles / build:overlay and the render smoke gate (ci.yml), the live golden-route gate
# `npm run verify:routes` and the overlay <-> router gate `npm run verify:overlay` (routing.yml).
set -uo pipefail
E="${FACTORY_EVALS:-../factory/evals}/bin"
EVALS_OUT="$(realpath -m "${EVALS_OUT:-.factory-run/evals.json}")"
export EVALS_OUT
export CI=true NO_COLOR=1 FORCE_COLOR=0
APP_DIR=.   # monorepo: the folder that holds package.json, e.g. apps/web
rm -f "$EVALS_OUT"
cd "$APP_DIR" || { echo "evals: no folder $APP_DIR" >&2; exit 0; }
mkdir -p .factory-run

# Launch region from src/lib/region.ts (Tel Aviv-Yafo plus a ride-in margin), EPSG:4326 [lng, lat].
REGION_BBOX="$(node -e '
  const s = require("fs").readFileSync("src/lib/region.ts", "utf8");
  const m = /bbox:\s*\[([^\]]+)\]/.exec(s);
  if (!m) process.exit(1);
  console.log(m[1].split(",").map((v) => Number(v.trim())).join(","));
')" || REGION_BBOX=""

# Build once (tsc -b && vite build); the size budget and the page check read dist/.
node "$E/run-check.mjs" --id dev.build -- npm run build
node "$E/run-check.mjs" --id dev.lint -- npm run lint

# All unit tests (vitest): bike tag table, overlay schema, routing client, explanations, tile length.
node "$E/run-check.mjs" --id qa.unit-tests -- npx vitest run

# Golden routes, offline: the golden set is valid [lng, lat], has >= 10 cases and a negative control,
# and the case evaluator (length cap, forbidden road classes, must-use streets) grades correctly.
node "$E/run-check.mjs" --id geo.golden-routes -- npx vitest run src/lib/golden.test.ts src/lib/region.test.ts

# Every golden-route endpoint lies inside the launch region the basemap is clipped to. Negative
# controls are left out on purpose (the car control ends at Ben Gurion Airport, outside the region).
# shellcheck disable=SC2016  # JavaScript template literal, not a shell expansion
node -e '
  const g = require("./specs/golden-routes.json");
  const features = g.cases.flatMap((c) => ["from", "to"].map((k) => ({
    type: "Feature", id: `${c.id}:${k}`, properties: { name: c[k].name },
    geometry: { type: "Point", coordinates: c[k].lngLat } })));
  require("fs").writeFileSync(process.argv[1], JSON.stringify({ type: "FeatureCollection", features }));
' .factory-run/golden-endpoints.geojson
node "$E/geo-check.mjs" --id geo.golden-endpoints --file .factory-run/golden-endpoints.geojson \
  --bbox "${REGION_BBOX:-34.73,32.0,34.86,32.15}" --min-features 20

# The basemap and overlay are clipped to BASEMAP_BBOX (pipeline/lib.sh); it must equal LAUNCH_REGION.bbox.
# shellcheck disable=SC2016  # matches the literal ${BASEMAP_BBOX:-...} default in lib.sh
PIPE_BBOX="$(sed -n 's/^BASEMAP_BBOX="\${BASEMAP_BBOX:-\([^}]*\)}"$/\1/p' pipeline/lib.sh)"
if [ -n "$REGION_BBOX" ] && [ -n "$PIPE_BBOX" ] && node -e '
  const [a, b] = process.argv.slice(1).map((s) => s.split(",").map(Number));
  process.exit(a.length === 4 && a.every((v, i) => v === b[i]) ? 0 : 1);
' "$REGION_BBOX" "$PIPE_BBOX"; then bbox_status=pass; else bbox_status=fail; fi
node "$E/record.mjs" --id geo.basemap-bbox --status "$bbox_status" --value 0 \
  --threshold "BASEMAP_BBOX == LAUNCH_REGION.bbox" \
  --evidence "pipeline/lib.sh ${PIPE_BBOX:-missing}; src/lib/region.ts ${REGION_BBOX:-missing}"

# Provenance of the one dataset everything is built from: a dated Geofabrik extract pinned by md5.
# Fresh enough means the pin is no older than 180 days; bump it deliberately (osm-extract.env).
EXTRACT="$(bash -c 'source pipeline/osm-extract.env && printf "%s|%s|%s" "$EXTRACT_DATE" "$EXTRACT_MD5" "$PBF_URL"')"
IFS='|' read -r ex_date ex_md5 ex_url <<< "$EXTRACT"
ex_age="$(node -e '
  const d = process.argv[1];
  if (!/^\d{6}$/.test(d)) { console.log(""); process.exit(0); }
  const t = Date.UTC(2000 + Number(d.slice(0, 2)), Number(d.slice(2, 4)) - 1, Number(d.slice(4, 6)));
  console.log(Math.floor((Date.now() - t) / 86400000));
' "$ex_date")"
if [ -n "$ex_age" ] && [ -n "$ex_md5" ] && [ "$ex_age" -le 180 ]; then ex_status=pass; else ex_status=fail; fi
node "$E/record.mjs" --id data.osm-extract --status "$ex_status" --value "${ex_age:-null}" \
  --threshold "dated extract + md5 pinned, <= 180 days old" \
  --evidence "pipeline/osm-extract.env: EXTRACT_DATE=${ex_date:-unset} (${ex_age:-?} days), $(wc -w <<< "$ex_md5") md5 pinned, ${ex_url:-no url}"

# OSM is ODbL: the README names the source and licence and the map credits the contributors.
node "$E/run-check.mjs" --id data.attribution -- bash -c \
  'grep -q "OpenStreetMap" README.md && grep -q "ODbL" README.md && grep -q "openstreetmap.org/copyright" src/lib/basemap.ts'

# What a visitor downloads, gzip, JS and CSS (glyph PBFs and PMTiles load on demand), in two
# budgets that together cover every JS and CSS file in dist/ (owner's decision, 2026-12-23):
#   site.bundle-budget     the first load: the files dist/index.html itself names (the entry
#                          script, its stylesheet and anything Vite preloads with them).
#                          Measured 370 KB on 2026-12-13 and 374 KB on 2026-12-23; budget is the
#                          first plus ~20%, unchanged. Lower it as you trim.
#   site.on-demand-budget  everything else: chunks that load only when a feature opens. Today
#                          that is the 3D ride (three.js) and its tile worker, 174 KB on
#                          2026-12-23; budget is that plus ~20%.
# A file moves between the two only by how the page loads it, never by its name, so a chunk
# that starts loading up front counts against the first load again.
if [ -d dist ]; then
  rm -rf .factory-run/budget
  mkdir -p .factory-run/budget/first-load .factory-run/budget/on-demand
  node -e '
    const fs = require("fs"), path = require("path");
    const [dist, out] = process.argv.slice(1);
    const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
    const first = new Set();
    for (const m of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/gi)) {
      // References are absolute to the base path; the file is the part under dist/.
      const rel = m[1].replace(/^[a-z]+:\/\/[^/]+/i, "").split("/").filter(Boolean);
      for (let i = 0; i < rel.length; i++) {
        const p = path.join(dist, ...rel.slice(i));
        if (fs.existsSync(p) && fs.statSync(p).isFile()) { first.add(path.resolve(p)); break; }
      }
    }
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    let n = 0;
    for (const f of walk(dist)) {
      if (![".js", ".css"].includes(path.extname(f).toLowerCase())) continue;
      const to = path.join(out, first.has(path.resolve(f)) ? "first-load" : "on-demand", `${n++}-${path.basename(f)}`);
      fs.copyFileSync(f, to);
    }
  ' dist .factory-run/budget
  node "$E/budget-check.mjs" --id site.bundle-budget --dir .factory-run/budget/first-load --ext .js,.css --max-kb 450
  if [ -n "$(ls -A .factory-run/budget/on-demand)" ]; then
    node "$E/budget-check.mjs" --id site.on-demand-budget --dir .factory-run/budget/on-demand --ext .js,.css --max-kb 210
  else
    node "$E/record.mjs" --id site.on-demand-budget --status pass --value 0 \
      --threshold "<= 210 kB gzip" --evidence "no on-demand JS or CSS in dist"
  fi
fi

# The page draws at phone and desktop size, with no console errors and no serious accessibility
# violation. The local build uses Vite's default base (/); Pages rebuilds with --base=/bike-nav/.
# Without dist/basemap.pmtiles (npm run build:tiles: docker + network) the basemap source 404s,
# which would read as an app error, so the three checks record skip with the reason instead.
if [ -f dist/basemap.pmtiles ]; then
  node "$E/page-check.mjs" --dir dist --base / --prefix design.home --wait-for .maplibregl-canvas
elif [ -d dist ]; then
  for n in console-clean a11y map-visible; do
    node "$E/record.mjs" --id "design.home.$n" --status skip \
      --evidence "dist/basemap.pmtiles missing: run npm run build:tiles (docker + network) before the evals to draw the page"
  done
fi

# The owner's scenarios: the app driven with a fixed seed, clock and position (factory evals/DRIVE.md).
# They drive a build of their own, as .github/workflows/scenarios.yml makes it: the QA oracle on, and the
# basemap style and Valhalla answered from .factory/scenarios/fixtures (no basemap.pmtiles, no router).
if [ -d .factory/scenarios ] && VITE_QA_ORACLE=1 VITE_BASEMAP_STYLE=https://basemap.fixture.test/style.json \
    VITE_ROUTING_URL=https://valhalla.fixture.test npx vite build --logLevel warn --outDir .factory-run/scenario-dist --emptyOutDir >/dev/null; then
  node "$E/drive.mjs" --dir .factory-run/scenario-dist --base / --scenarios .factory/scenarios --repeat 2
fi

exit 0
