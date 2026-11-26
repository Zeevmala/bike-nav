# Shared by the Planetiler builds (pipeline/build_tiles.sh basemap, pipeline/build_overlay.sh
# bike overlay): input pins and the md5-checked fetch of the pinned OSM extract, so both
# tilesets are built from the same bytes, engine and clip. Sourced by bash; every pin can be
# overridden from the environment.
#
# Requires ROOT (repo root) and CACHE (download cache dir) to be set by the caller.

# shellcheck source=osm-extract.env
source "$(dirname "${BASH_SOURCE[0]}")/osm-extract.env"
PLANETILER_IMAGE="${PLANETILER_IMAGE:-ghcr.io/onthegomap/planetiler:0.8.3}"
# minx,miny,maxx,maxy (lon/lat, EPSG:4326) = LAUNCH_REGION.bbox in src/lib/region.ts
BASEMAP_BBOX="${BASEMAP_BBOX:-34.73,32.0,34.86,32.15}"

# fetch_pinned_extract <log-fn>: make "$CACHE/$PBF_NAME" the pinned extract. Reuses the
# cached copy or the routing build's copy, re-downloads a copy that no longer matches the
# pin, and always md5-checks. Sets PBF and PBF_MD5.
fetch_pinned_extract() {
  local log="${1:-echo}" expected
  PBF="$CACHE/$PBF_NAME"
  if [[ ! -s "$PBF" && -s "$ROOT/routing/data/$PBF_NAME" ]]; then
    "$log" "reusing routing/data/$PBF_NAME"
    cp "$ROOT/routing/data/$PBF_NAME" "$PBF"
  fi
  # A cached copy that no longer matches the pin (bumped deliberately) is re-downloaded once.
  if [[ -s "$PBF" && -n "$EXTRACT_MD5" ]] && ! extract_md5_pinned "$(md5sum "$PBF" | cut -d' ' -f1)"; then
    "$log" "cached $PBF_NAME does not match the pinned md5; re-downloading"
    rm -f "$PBF"
  fi
  if [[ ! -s "$PBF" ]]; then
    "$log" "downloading $PBF_URL"
    curl -fL --retry 3 -o "$PBF.part" "$PBF_URL" || {
      echo "Could not download the pinned extract ($EXTRACT_DATE). Geofabrik prunes old" >&2
      echo "dated files; bump EXTRACT_DATE in pipeline/osm-extract.env deliberately." >&2
      return 1
    }
    mv "$PBF.part" "$PBF"
  fi
  PBF_MD5="$(md5sum "$PBF" | cut -d' ' -f1)"
  if [[ -n "$EXTRACT_MD5" ]]; then
    if ! extract_md5_pinned "$PBF_MD5"; then
      echo "md5 mismatch for $PBF_NAME (got $PBF_MD5, pinned: $EXTRACT_MD5); bump the pin deliberately." >&2
      rm -f "$PBF"
      return 1
    fi
    "$log" "md5 ok, matches pin ($PBF_MD5)"
  elif expected="$(curl -fsL --retry 3 "$PBF_URL.md5" | cut -d' ' -f1)" && [[ -n "$expected" ]]; then
    if [[ "$expected" != "$PBF_MD5" ]]; then
      echo "md5 mismatch for $PBF_NAME (got $PBF_MD5, want $expected)" >&2
      rm -f "$PBF"
      return 1
    fi
    "$log" "md5 ok against Geofabrik ($PBF_MD5); pin it as EXTRACT_MD5"
  else
    "$log" "no pinned or published md5 for $PBF_NAME; recording computed md5 only"
  fi
}
