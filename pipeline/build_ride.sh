#!/usr/bin/env bash
# Build the ride scene tileset for the 3D street-level ride (src/ride/**): Planetiler's YAML
# custom-map engine runs pipeline/ride-scene.yml on the same pinned OSM extract, engine and
# launch bbox as the basemap and the bike overlay → one zoom (z15) of buildings, ways, ground
# areas and street furniture with their raw OSM tags, in PMTiles.
#
# Steps: (1) Planetiler `verify` checks the schema's examples and fails the build on any FAIL;
# (2) fetch the pinned, md5-checked extract (pipeline/lib.sh, shared with the other builds);
# (3) make sure the OSM water polygons are there (the sea; the file the basemap build
# downloads to pipeline/.cache/sources, fetched here only when it is missing);
# (4) `generate-custom` at z15 only, clipped to BASEMAP_BBOX; (5) provenance in
# pipeline/BUILD_INFO.ride, incl. what the tiles hold as the browser will build it: buildings
# by height source (mapped height, mapped levels, assumed), km of ways, mapped trees
# (scripts/ride/measure-ride.ts).
#
# Output: public/ride.pmtiles (served at /ride.pmtiles) and pipeline/BUILD_INFO.ride, both
# gitignored (ODbL-derived, rebuildable).
#
# Usage: pipeline/build_ride.sh   (or `npm run build:ride`; needs docker, curl, md5sum,
#        node ≥ 22.6). PLANETILER_JAR=/path/planetiler.jar runs that jar with local java
#        instead of the pinned image (same version, for hosts without docker).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
CACHE="$HERE/.cache"

# --- pins (extract, PLANETILER_IMAGE, BASEMAP_BBOX shared with the basemap) ---
# shellcheck source=lib.sh
source "$HERE/lib.sh"
SCHEMA="$HERE/ride-scene.yml"
OUT="${RIDE_OUT:-$ROOT/public/ride.pmtiles}"
INFO="$HERE/BUILD_INFO.ride"
RIDE_ZOOM=15   # Planetiler's maximum; src/lib/ride/schema.ts RIDE_ZOOM must match
WATER_NAME="water-polygons-split-3857.zip"
WATER_URL="${WATER_URL:-https://osmdata.openstreetmap.de/download/$WATER_NAME}"
# ----------------------------------------------------------------------------

log() { printf '\n[ride] %s\n' "$*"; }

need=(curl md5sum node)
[[ -n "${PLANETILER_JAR:-}" ]] && need+=(java) || need+=(docker)
for bin in "${need[@]}"; do
  command -v "$bin" >/dev/null || { echo "missing dependency: $bin" >&2; exit 1; }
done
[[ -s "$SCHEMA" ]] || { echo "missing $SCHEMA" >&2; exit 1; }
mkdir -p "$CACHE/sources" "$(dirname "$OUT")"

# planetiler <args…>: the pinned engine with the cache at /data and the schema dir at
# /schema (paths are rewritten for a local jar).
if [[ -n "${PLANETILER_JAR:-}" ]]; then
  ENGINE="jar:$PLANETILER_JAR"
  planetiler() {
    local args=() a
    for a in "$@"; do a="${a//\/data\//$CACHE/}"; args+=("${a//\/schema\//$HERE/}"); done
    java -Xmx3g -jar "$PLANETILER_JAR" "${args[@]}"
  }
else
  ENGINE="$PLANETILER_IMAGE"
  log "pulling $PLANETILER_IMAGE"
  docker pull -q "$PLANETILER_IMAGE"
  planetiler() {
    docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
      -v "$CACHE:/data" -v "$HERE:/schema:ro" "$PLANETILER_IMAGE" "$@"
  }
fi

# 1. Schema examples. Planetiler 0.8.3's `verify` exits 0 even when examples fail, so the
#    summary line is checked too.
log "verifying schema examples (${SCHEMA#"$ROOT"/})"
VERIFY_OUT="$(planetiler verify /schema/ride-scene.yml 2>&1)" || { echo "$VERIFY_OUT" >&2; exit 1; }
VERIFY_SUMMARY="$(printf '%s\n' "$VERIFY_OUT" | sed 's/\x1b\[[0-9;]*m//g' | grep -E '[0-9]+ passed' | tail -1 || true)"
printf '%s\n' "$VERIFY_OUT" | sed 's/\x1b\[[0-9;]*m//g' | grep -E 'PASS|FAIL|passed|failed' || true
if [[ -z "$VERIFY_SUMMARY" || "$VERIFY_SUMMARY" == *failed* ]]; then
  echo "schema verify failed: ${VERIFY_SUMMARY:-no summary line}" >&2
  echo "$VERIFY_OUT" >&2
  exit 1
fi

# 2. OSM extract ------------------------------------------------------------------------
fetch_pinned_extract log

# 3. Water polygons (the sea) -------------------------------------------------------------
WATER="$CACHE/sources/$WATER_NAME"
if [[ ! -s "$WATER" ]]; then
  log "downloading $WATER_URL (the basemap build caches the same file)"
  curl -fL --retry 3 -o "$WATER.part" "$WATER_URL"
  mv "$WATER.part" "$WATER"
fi
WATER_MD5="$(md5sum "$WATER" | cut -d' ' -f1)"

# 4. Ride tiles, one zoom, clipped to the launch bbox ------------------------------------
log "building ride scene tiles for bbox $BASEMAP_BBOX at z$RIDE_ZOOM"
rm -f "$CACHE/ride.pmtiles"
planetiler generate-custom \
  --schema=/schema/ride-scene.yml \
  --osm_path="/data/$PBF_NAME" \
  --ocean_path="/data/sources/$WATER_NAME" \
  --bounds="$BASEMAP_BBOX" \
  --minzoom="$RIDE_ZOOM" \
  --maxzoom="$RIDE_ZOOM" \
  --tmpdir=/data/tmp-ride \
  --output=/data/ride.pmtiles \
  --force
rm -rf "$CACHE/tmp-ride"
[[ -s "$CACHE/ride.pmtiles" ]] || { echo "Planetiler produced no ride.pmtiles" >&2; exit 1; }
mv "$CACHE/ride.pmtiles" "$OUT"

# 5. Provenance + what the tiles hold ----------------------------------------------------
log "measuring the tiles with the browser's own scene builder"
MEASURED="$(node --experimental-strip-types --no-warnings=ExperimentalWarning \
  "$ROOT/scripts/ride/measure-ride.ts" "$OUT")"
SIZE="$(stat -c %s "$OUT")"
cat > "$INFO" <<INFO
extract_region=${REGION}
extract_date=20${EXTRACT_DATE:0:2}-${EXTRACT_DATE:2:2}-${EXTRACT_DATE:4:2}
extract_url=${PBF_URL}
extract_md5=${PBF_MD5}
water_polygons_url=${WATER_URL}
water_polygons_md5=${WATER_MD5}
planetiler=${ENGINE}
schema=${SCHEMA#"$ROOT"/}
schema_sha256=$(sha256sum "$SCHEMA" | cut -d' ' -f1)
schema_examples=${VERIFY_SUMMARY}
bbox=${BASEMAP_BBOX}
zoom=${RIDE_ZOOM}
output=${OUT#"$ROOT"/}
size_bytes=${SIZE}
${MEASURED}
built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
INFO
log "done: ${OUT#"$ROOT"/} $(awk -v b="$SIZE" 'BEGIN{printf "%.2f MB", b/1e6}')"
cat "$INFO"
