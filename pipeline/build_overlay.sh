#!/usr/bin/env bash
# Build the bike overlay tileset: Planetiler's YAML custom-map engine runs the generated
# schema pipeline/bike-overlay.yml (from src/lib/bikeTags.ts, `npm run gen:overlay-schema`)
# on the same pinned OSM extract, engine and launch bbox as the basemap → one `bike` line
# layer in PMTiles, drawn over the unmodified basemap.
#
# Steps: (1) Planetiler `verify` checks the schema's examples (the bikeTags fixtures) and
# fails the build on any FAIL; (2) fetch the pinned, md5-checked extract (pipeline/lib.sh,
# shared with build_tiles.sh); (3) `generate-custom` clipped to BASEMAP_BBOX; (4) provenance
# in pipeline/BUILD_INFO.overlay, incl. km per class × side measured from the z14 tiles
# (scripts/overlay/measure-overlay.ts).
#
# Output: public/bike-overlay.pmtiles (served at /bike-overlay.pmtiles) and
# pipeline/BUILD_INFO.overlay, both gitignored (ODbL-derived, rebuildable).
#
# Usage: pipeline/build_overlay.sh   (or `npm run build:overlay`; needs docker, curl, md5sum,
#        node ≥ 22.6). PLANETILER_JAR=/path/planetiler.jar runs that jar with local java
#        instead of the pinned image (same version, for hosts without docker).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
CACHE="$HERE/.cache"

# --- pins (extract, PLANETILER_IMAGE, BASEMAP_BBOX shared with the basemap) ---
# shellcheck source=lib.sh
source "$HERE/lib.sh"
SCHEMA="$HERE/bike-overlay.yml"
OUT="${OVERLAY_OUT:-$ROOT/public/bike-overlay.pmtiles}"
INFO="$HERE/BUILD_INFO.overlay"
# ----------------------------------------------------------------------------

log() { printf '\n[overlay] %s\n' "$*"; }

need=(curl md5sum node)
[[ -n "${PLANETILER_JAR:-}" ]] && need+=(java) || need+=(docker)
for bin in "${need[@]}"; do
  command -v "$bin" >/dev/null || { echo "missing dependency: $bin" >&2; exit 1; }
done
[[ -s "$SCHEMA" ]] || { echo "missing $SCHEMA (run npm run gen:overlay-schema)" >&2; exit 1; }
mkdir -p "$CACHE" "$(dirname "$OUT")"

# planetiler <args…>: the pinned engine with the cache at /data and the schema dir at
# /schema (paths are rewritten for a local jar).
if [[ -n "${PLANETILER_JAR:-}" ]]; then
  ENGINE="jar:$PLANETILER_JAR"
  planetiler() {
    local args=() a
    for a in "$@"; do a="${a//\/data\//$CACHE/}"; args+=("${a//\/schema\//$HERE/}"); done
    java -Xmx2g -jar "$PLANETILER_JAR" "${args[@]}"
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
VERIFY_OUT="$(planetiler verify /schema/bike-overlay.yml 2>&1)" || { echo "$VERIFY_OUT" >&2; exit 1; }
VERIFY_SUMMARY="$(printf '%s\n' "$VERIFY_OUT" | sed 's/\x1b\[[0-9;]*m//g' | grep -E '[0-9]+ passed' | tail -1 || true)"
printf '%s\n' "$VERIFY_OUT" | sed 's/\x1b\[[0-9;]*m//g' | grep -E 'PASS|FAIL|passed|failed' || true
if [[ -z "$VERIFY_SUMMARY" || "$VERIFY_SUMMARY" == *failed* ]]; then
  echo "schema verify failed: ${VERIFY_SUMMARY:-no summary line}" >&2
  echo "$VERIFY_OUT" >&2
  exit 1
fi

# 2. OSM extract ------------------------------------------------------------------------
fetch_pinned_extract log

# 3. Overlay tiles, clipped to the launch bbox -------------------------------------------
log "building bike overlay for bbox $BASEMAP_BBOX"
rm -f "$CACHE/bike-overlay.pmtiles"
planetiler generate-custom \
  --schema=/schema/bike-overlay.yml \
  --osm_path="/data/$PBF_NAME" \
  --bounds="$BASEMAP_BBOX" \
  --tmpdir=/data/tmp-overlay \
  --output=/data/bike-overlay.pmtiles \
  --force
rm -rf "$CACHE/tmp-overlay"
[[ -s "$CACHE/bike-overlay.pmtiles" ]] || { echo "Planetiler produced no bike-overlay.pmtiles" >&2; exit 1; }
mv "$CACHE/bike-overlay.pmtiles" "$OUT"

# 4. Provenance + km per class × side ----------------------------------------------------
log "measuring overlay length from the max-zoom tiles"
KM="$(node --experimental-strip-types --no-warnings=ExperimentalWarning \
  "$ROOT/scripts/overlay/measure-overlay.ts" "$OUT")"
SIZE="$(stat -c %s "$OUT")"
cat > "$INFO" <<INFO
extract_region=${REGION}
extract_date=20${EXTRACT_DATE:0:2}-${EXTRACT_DATE:2:2}-${EXTRACT_DATE:4:2}
extract_url=${PBF_URL}
extract_md5=${PBF_MD5}
planetiler=${ENGINE}
schema=${SCHEMA#"$ROOT"/}
schema_sha256=$(sha256sum "$SCHEMA" | cut -d' ' -f1)
schema_examples=${VERIFY_SUMMARY}
bbox=${BASEMAP_BBOX}
output=${OUT#"$ROOT"/}
size_bytes=${SIZE}
${KM}
built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
INFO
log "done: ${OUT#"$ROOT"/} $(awk -v b="$SIZE" 'BEGIN{printf "%.2f MB", b/1e6}')"
cat "$INFO"
