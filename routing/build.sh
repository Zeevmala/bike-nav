#!/usr/bin/env bash
# Build Valhalla bicycle routing tiles (with elevation) for the launch region.
#
# Inputs are pinned so every build is reproducible:
#   - OSM: Geofabrik `israel-and-palestine` dated extract (EXTRACT_DATE, YYMMDD)
#   - Engine: the Valhalla image tag in docker-compose.yml (VALHALLA_IMAGE)
#   - Elevation: SRTM-derived tiles for ELEVATION_BBOX via valhalla_build_elevation
# Everything generated lands in routing/data/ (gitignored). The extract date and
# provenance are written to routing/BUILD_INFO (also gitignored) and to data/BUILD_INFO.
#
# Usage: routing/build.sh            (from anywhere; needs docker, curl, md5sum)
#        EXTRACT_DATE=261201 routing/build.sh   (bump the pin deliberately)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="$HERE/data"

# --- pins -------------------------------------------------------------------
EXTRACT_DATE="${EXTRACT_DATE:-261118}"            # YYMMDD, Geofabrik dated file
# md5 of the pinned extract, recorded when it was first verified against Geofabrik's
# published .md5 (CI 2026-11-19/20). Pinned because Geofabrik's .md5 for this dated file
# changed on 2026-11-20 while the file we built from did not; a republished file must be
# a deliberate pin bump, not a silent input change. Set EXTRACT_MD5= (empty) when bumping
# EXTRACT_DATE to fall back to Geofabrik's published .md5, then pin what it prints.
EXTRACT_MD5="${EXTRACT_MD5-fff2d42677062d36f5c296b937bc8d4d}"
REGION="asia/israel-and-palestine"
VALHALLA_IMAGE="${VALHALLA_IMAGE:-ghcr.io/valhalla/valhalla:3.9.3}"
# lon/lat bbox of the extract (whole country: Valhalla needs elevation for every
# edge it builds, not just the launch city). minx,miny,maxx,maxy
ELEVATION_BBOX="${ELEVATION_BBOX:-34.0,29.4,35.95,33.45}"
# ----------------------------------------------------------------------------

PBF_NAME="israel-and-palestine-${EXTRACT_DATE}.osm.pbf"
PBF_URL="https://download.geofabrik.de/${REGION}-${EXTRACT_DATE}.osm.pbf"

log() { printf '\n[build] %s\n' "$*"; }

for bin in docker curl md5sum; do
  command -v "$bin" >/dev/null || { echo "missing dependency: $bin" >&2; exit 1; }
done

mkdir -p "$DATA"

# Run a Valhalla tool inside the pinned image as the calling user, so files in
# the bind-mounted data dir stay owned by us.
vrun() {
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$DATA:/data" -w /data --entrypoint "$1" "$VALHALLA_IMAGE" "${@:2}"
}

# 1. OSM extract (pinned date, checksum-verified) ------------------------------
if [[ ! -s "$DATA/$PBF_NAME" ]]; then
  log "downloading $PBF_URL"
  curl -fL --retry 3 -o "$DATA/$PBF_NAME.part" "$PBF_URL" || {
    echo "Could not download the pinned extract ($EXTRACT_DATE). Geofabrik prunes old" >&2
    echo "dated files; bump EXTRACT_DATE in routing/build.sh deliberately." >&2
    exit 1
  }
  mv "$DATA/$PBF_NAME.part" "$DATA/$PBF_NAME"
fi
PBF_MD5="$(md5sum "$DATA/$PBF_NAME" | cut -d' ' -f1)"
if [[ -n "$EXTRACT_MD5" ]]; then
  if [[ "$EXTRACT_MD5" != "$PBF_MD5" ]]; then
    echo "md5 mismatch for $PBF_NAME (got $PBF_MD5, pinned $EXTRACT_MD5)." >&2
    echo "Geofabrik may have republished this dated extract; bump the pin deliberately." >&2
    rm -f "$DATA/$PBF_NAME"
    exit 1
  fi
  log "md5 ok, matches pin ($PBF_MD5)"
  if PUBLISHED_MD5="$(curl -fsL --retry 3 "$PBF_URL.md5" | cut -d' ' -f1)" && [[ -n "$PUBLISHED_MD5" && "$PUBLISHED_MD5" != "$PBF_MD5" ]]; then
    log "note: Geofabrik now publishes md5 $PUBLISHED_MD5 for this date (pinned file differs)"
  fi
elif EXPECTED_MD5="$(curl -fsL --retry 3 "$PBF_URL.md5" | cut -d' ' -f1)" && [[ -n "$EXPECTED_MD5" ]]; then
  if [[ "$EXPECTED_MD5" != "$PBF_MD5" ]]; then
    echo "md5 mismatch for $PBF_NAME (got $PBF_MD5, want $EXPECTED_MD5)" >&2
    rm -f "$DATA/$PBF_NAME"
    exit 1
  fi
  log "md5 ok against Geofabrik ($PBF_MD5); pin it as EXTRACT_MD5"
else
  log "no pinned or published md5 for $PBF_NAME; recording computed md5 only"
fi

# 2. Pull the pinned engine ----------------------------------------------------
log "pulling $VALHALLA_IMAGE"
docker pull -q "$VALHALLA_IMAGE"

# 3. Config: tiles, admins, elevation all under /data --------------------------
log "writing valhalla.json"
vrun valhalla_build_config \
  --mjolnir-tile-dir /data/valhalla_tiles \
  --mjolnir-tile-extract /data/valhalla_tiles.tar \
  --mjolnir-admin /data/admins.sqlite \
  --mjolnir-timezone /data/timezones.sqlite \
  --additional-data-elevation /data/elevation \
  > "$DATA/valhalla.json"

# 4. Elevation first: it is attached to edges while the graph is built ---------
log "fetching elevation tiles for bbox $ELEVATION_BBOX"
vrun valhalla_build_elevation --from-bbox="$ELEVATION_BBOX" \
  --outdir /data/elevation --decompress --parallelism 4 -v

# 5. Admin areas (country-specific default access rules) + graph tiles --------
log "building admins"
vrun valhalla_build_admins --config /data/valhalla.json "/data/$PBF_NAME"
log "building tiles (bicycle needs no special build flags; costing is per request)"
rm -rf "$DATA/valhalla_tiles" "$DATA/valhalla_tiles.tar"
vrun valhalla_build_tiles -c /data/valhalla.json "/data/$PBF_NAME"
log "packing tile extract"
vrun valhalla_build_extract -c /data/valhalla.json -v

# 6. Provenance -------------------------------------------------------------------
cat > "$DATA/BUILD_INFO" <<INFO
extract_region=${REGION}
extract_date=20${EXTRACT_DATE:0:2}-${EXTRACT_DATE:2:2}-${EXTRACT_DATE:4:2}
extract_url=${PBF_URL}
extract_md5=${PBF_MD5}
valhalla_image=${VALHALLA_IMAGE}
elevation_bbox=${ELEVATION_BBOX}
built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
INFO
cp "$DATA/BUILD_INFO" "$HERE/BUILD_INFO"
log "done"; cat "$HERE/BUILD_INFO"
