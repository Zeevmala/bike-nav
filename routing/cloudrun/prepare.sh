#!/usr/bin/env bash
# Stage the Cloud Run image build context from a finished routing/build.sh output.
#
#   routing/cloudrun/prepare.sh [DATA_DIR] [OUT_DIR]
#     DATA_DIR  default routing/data (output of routing/build.sh)
#     OUT_DIR   default routing/cloudrun/context (gitignored); the Dockerfile is copied in
#
# The public service gets a hardened copy of valhalla.json:
#   - loki.actions: only what the app and the smoke checks call (route, trace_attributes,
#     height, locate, status); isochrones, matrices, tiles etc. are refused, so the endpoint
#     cannot be used as a free general-purpose router;
#   - bicycle and trace limits sized for a city app (MAX_BIKE_KM, default 100 km between
#     locations; MAX_TRACE_KM default 100 km of shape), not Valhalla's continental defaults.
# Only the packed tile extract, elevation and admins go in; the PBF and loose tiles stay out.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="${1:-$HERE/../data}"
OUT="${2:-$HERE/context}"
MAX_BIKE_KM="${MAX_BIKE_KM:-100}"
MAX_TRACE_KM="${MAX_TRACE_KM:-100}"

command -v jq >/dev/null || { echo "missing dependency: jq" >&2; exit 1; }
for f in valhalla.json valhalla_tiles.tar BUILD_INFO; do
  [[ -s "$DATA/$f" ]] || { echo "missing $DATA/$f: run routing/build.sh first" >&2; exit 1; }
done
[[ -d "$DATA/elevation" ]] || { echo "missing $DATA/elevation: run routing/build.sh first" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT/data"
cp "$HERE/Dockerfile" "$OUT/Dockerfile"

jq --argjson bike "$((MAX_BIKE_KM * 1000))" --argjson trace "$((MAX_TRACE_KM * 1000))" '
  .loki.actions = ["route", "trace_attributes", "height", "locate", "status"]
  | .service_limits.bicycle.max_distance = $bike
  | .service_limits.bicycle.max_locations = 10
  | .service_limits.trace.max_distance = $trace
  | .service_limits.skadi.max_shape = 20000
  | .httpd.service.listen = "tcp://*:8002"
' "$DATA/valhalla.json" > "$OUT/data/valhalla.json"

# Paths in the config are absolute under /data, which is where the image puts them.
cp "$DATA/valhalla_tiles.tar" "$DATA/BUILD_INFO" "$OUT/data/"
cp -r "$DATA/elevation" "$OUT/data/elevation"
[[ -s "$DATA/admins.sqlite" ]] && cp "$DATA/admins.sqlite" "$OUT/data/"
[[ -s "$DATA/timezones.sqlite" ]] && cp "$DATA/timezones.sqlite" "$OUT/data/"

echo "staged $(du -sh "$OUT" | cut -f1) in $OUT"
cat "$OUT/data/BUILD_INFO"
