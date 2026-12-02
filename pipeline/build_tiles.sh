#!/usr/bin/env bash
# Build our own vector basemap for the launch region: Planetiler (OpenMapTiles profile) on
# the same pinned OSM extract the router uses, clipped to the launch bbox → PMTiles.
#
# Inputs are pinned so every build is reproducible:
#   - OSM: Geofabrik `israel-and-palestine` dated extract, md5-checked (pipeline/osm-extract.env,
#     shared with routing/build.sh; fetched by pipeline/lib.sh, which reuses a routing copy)
#   - Engine: the Planetiler image tag (PLANETILER_IMAGE)
#   - Clip: BASEMAP_BBOX, the app's LAUNCH_REGION.bbox in src/lib/region.ts (keep in step)
# Planetiler's own low-zoom/ocean sources (OSM water polygons, Natural Earth, lake
# centerlines) are not dated upstream; their md5s are recorded in BUILD_INFO instead.
#
# Output: public/basemap.pmtiles (served by Vite at /basemap.pmtiles) and pipeline/BUILD_INFO,
# both gitignored (ODbL-derived, rebuildable). Downloads are cached in pipeline/.cache/.
#
# Usage: pipeline/build_tiles.sh   (or `npm run build:tiles`; needs docker, curl, md5sum)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
CACHE="$HERE/.cache"

# --- pins -------------------------------------------------------------------
# PLANETILER_IMAGE, BASEMAP_BBOX and the extract pins are shared with the overlay build.
# shellcheck source=lib.sh
source "$HERE/lib.sh"
BASEMAP_MAXZOOM="${BASEMAP_MAXZOOM:-14}"
# Name languages kept in the tiles: Hebrew first (labels prefer name:he), English, Arabic.
BASEMAP_LANGUAGES="${BASEMAP_LANGUAGES:-he,en,ar}"
OUT="${BASEMAP_OUT:-$ROOT/public/basemap.pmtiles}"
# ----------------------------------------------------------------------------

log() { printf '\n[tiles] %s\n' "$*"; }

for bin in docker curl md5sum; do
  command -v "$bin" >/dev/null || { echo "missing dependency: $bin" >&2; exit 1; }
done
mkdir -p "$CACHE" "$(dirname "$OUT")"

# 1. OSM extract: pinned, md5-checked, shared cache (pipeline/lib.sh) -------------------
fetch_pinned_extract log

# 2. Planetiler (OpenMapTiles profile), clipped to the launch bbox ---------------------
log "pulling $PLANETILER_IMAGE"
docker pull -q "$PLANETILER_IMAGE"
log "building basemap for bbox $BASEMAP_BBOX, z0-$BASEMAP_MAXZOOM"
rm -f "$CACHE/basemap.pmtiles"
# The image's working dir is /, so Planetiler's default `data/sources/…` paths land in the
# cache mount: `--download` fetches the water polygons / Natural Earth / lakes once.
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$CACHE:/data" "$PLANETILER_IMAGE" \
  --osm_path="/data/$PBF_NAME" \
  --download \
  --bounds="$BASEMAP_BBOX" \
  --maxzoom="$BASEMAP_MAXZOOM" \
  --languages="$BASEMAP_LANGUAGES" \
  --tmpdir=/data/tmp \
  --output=/data/basemap.pmtiles \
  --force
rm -rf "$CACHE/tmp"
[[ -s "$CACHE/basemap.pmtiles" ]] || { echo "Planetiler produced no basemap.pmtiles" >&2; exit 1; }
mv "$CACHE/basemap.pmtiles" "$OUT"

# 3. Provenance ----------------------------------------------------------------------------
SIZE="$(stat -c %s "$OUT")"
sources=""
for f in "$CACHE"/sources/*; do
  [[ -f "$f" ]] && sources+="source_md5.$(basename "$f")=$(md5sum "$f" | cut -d' ' -f1)"$'\n'
done
cat > "$HERE/BUILD_INFO" <<INFO
extract_region=${REGION}
extract_date=20${EXTRACT_DATE:0:2}-${EXTRACT_DATE:2:2}-${EXTRACT_DATE:4:2}
extract_url=${PBF_URL}
extract_md5=${PBF_MD5}
planetiler_image=${PLANETILER_IMAGE}
profile=openmaptiles
bbox=${BASEMAP_BBOX}
maxzoom=${BASEMAP_MAXZOOM}
languages=${BASEMAP_LANGUAGES}
output=${OUT#"$ROOT"/}
size_bytes=${SIZE}
${sources}built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
INFO
log "done: ${OUT#"$ROOT"/} $(awk -v b="$SIZE" 'BEGIN{printf "%.1f MB", b/1e6}')"
cat "$HERE/BUILD_INFO"
