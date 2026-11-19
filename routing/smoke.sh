#!/usr/bin/env bash
# Routing smoke check: Habima → Tel Aviv University with bicycle costing must
# return a route. Needs the stack up (docker compose -f routing/docker-compose.yml up -d).
# Valhalla takes lat/lon objects; the app itself keeps GeoJSON [lng, lat].
set -euo pipefail

URL="${VALHALLA_URL:-http://localhost:8002}"

# Wait for the service (graph load takes a few seconds).
for _ in $(seq 1 60); do
  curl -fs "$URL/status" >/dev/null && break
  sleep 2
done
curl -fs "$URL/status" >/dev/null || { echo "Valhalla not reachable at $URL" >&2; exit 1; }

REQ='{"locations":[{"lon":34.7799,"lat":32.0727},{"lon":34.8044,"lat":32.1133}],"costing":"bicycle","units":"kilometers"}'
RES="$(curl -fsS -X POST "$URL/route" -H 'Content-Type: application/json' -d "$REQ")"

STATUS="$(jq -r '.trip.status' <<<"$RES")"
KM="$(jq -r '.trip.summary.length' <<<"$RES")"
MIN="$(jq -r '(.trip.summary.time / 60 | floor)' <<<"$RES")"
SHAPE_LEN="$(jq -r '.trip.legs[0].shape | length' <<<"$RES")"

if [[ "$STATUS" != "0" || "$SHAPE_LEN" -lt 10 ]]; then
  echo "route failed: status=$STATUS shape_len=$SHAPE_LEN" >&2
  echo "$RES" | head -c 2000 >&2
  exit 1
fi
# Sanity bound: the straight line is ~5 km; a bike route over 15 km means a broken graph.
if ! jq -e '.trip.summary.length > 4 and .trip.summary.length < 15' <<<"$RES" >/dev/null; then
  echo "route length out of bounds: ${KM} km" >&2
  exit 1
fi
echo "OK Habima → TAU by bicycle: ${KM} km, ~${MIN} min"
