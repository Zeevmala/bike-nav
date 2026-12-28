#!/usr/bin/env bash
# Checks a running public routing service the way the deployed app uses it.
#   routing/cloudrun/check-live.sh URL     (needs curl, jq)
# - the routing smoke (Habima → TAU by bicycle, 4–15 km);
# - a browser GET /route?json= from the Pages origin gets Access-Control-Allow-Origin
#   (the app sends only CORS simple requests, so no preflight is involved);
# - /trace_attributes and /height answer (the route explanation needs both);
# - an action the app never uses (/isochrone) is refused, i.e. the hardened config is live.
set -euo pipefail
URL="${1:?usage: check-live.sh URL}"; URL="${URL%/}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ORIGIN="${CHECK_ORIGIN:-https://zeevmala.github.io}"

VALHALLA_URL="$URL" "$HERE/../smoke.sh"

REQ='{"locations":[{"lon":34.7799,"lat":32.0727},{"lon":34.7745,"lat":32.0636}],"costing":"bicycle"}'
HDRS="$(curl -fsS -D - -o /dev/null -H "Origin: $ORIGIN" -G "$URL/route" --data-urlencode "json=$REQ")"
grep -qi '^access-control-allow-origin: \*' <<<"$HDRS" || {
  echo "no Access-Control-Allow-Origin on /route; the browser would block the app" >&2
  echo "$HDRS" >&2; exit 1; }
echo "OK CORS: /route allows any origin"

SHAPE='{"shape":[{"lon":34.7799,"lat":32.0727},{"lon":34.7790,"lat":32.0700}],"costing":"bicycle","shape_match":"map_snap"}'
curl -fsS -X POST -H 'Content-Type: text/plain;charset=UTF-8' -d "$SHAPE" "$URL/trace_attributes" |
  jq -e '.edges | length > 0' >/dev/null || { echo "/trace_attributes returned no edges" >&2; exit 1; }
echo "OK /trace_attributes"
curl -fsS -X POST -H 'Content-Type: text/plain;charset=UTF-8' \
  -d '{"shape":[{"lon":34.7799,"lat":32.0727}],"range":false}' "$URL/height" |
  jq -e '.height[0] | type == "number"' >/dev/null || { echo "/height returned no elevation" >&2; exit 1; }
echo "OK /height (elevation is in the image)"

ISO='{"locations":[{"lon":34.7799,"lat":32.0727}],"costing":"bicycle","contours":[{"time":5}]}'
code="$(curl -s -o /dev/null -w '%{http_code}' -G "$URL/isochrone" --data-urlencode "json=$ISO")"
[[ "$code" != 200 ]] || { echo "/isochrone answered 200: the hardened config is not live" >&2; exit 1; }
echo "OK /isochrone refused ($code)"
