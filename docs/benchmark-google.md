# Head-to-head vs Google Maps bike directions

The go/no-go test Ze'ev chose on 2026-12-28 ("Narrow, then test vs Google"): before building
more, compare our routes with Google's on 20 Tel Aviv trips, and stop if we don't clearly win.

- Trips: [`specs/google-benchmark.json`](../specs/google-benchmark.json). The first 12 are the
  golden-route cases; 8 more cover east-side commutes, the south and long north-south trips.
- Runner: `npm run bench:google` (Valhalla on `VALHALLA_URL`, default http://localhost:8002).
  Runs in Routing CI after the golden gate; the table is in the job summary and
  `scripts/routes/out/benchmark-google.json`. Informational: it never fails a build.
- Logic and tests: `src/lib/benchmark.ts`, `src/lib/benchmark.test.ts`.

## One yardstick for both routes

Both lines are scored by the same classifier the app uses to explain a route
(`classifyEdge` in `src/lib/explain.ts`) on the edges of our Valhalla graph:

| measure | meaning |
|---|---|
| bike infrastructure share | km on `dedicated` + `lane` + `shared_path` ÷ route km |
| busy km | km on primary/secondary/tertiary roads with no bike facility (high traffic stress) |
| km | route length |

Our route is routed with the rider profile (`ACTIVE_PROFILE`). Google's line is rebuilt on our
graph from the captured points: origin → pins (`through`) → destination, with
`shortest: true`, so the legs between pins follow geometry and not our preferences. The rebuild
counts only when its length is within **3%** of the km Google showed; otherwise the trip is
reported as "add pins" and not scored.

## Rules (proposed by the thread, Ze'ev may change them)

Per trip, ours vs Google:

- **loss** if ours is more than 10% longer, whatever else holds;
- busy km: better/worse when the difference is ≥ 0.2 km (one or two blocks);
- bike infrastructure share: better/worse when the difference is ≥ 10 percentage points;
- **win** = better on one, not worse on the other; **loss** = worse on one, not better on the
  other; **mixed** = better on one and worse on the other; **tie** = neither.

Overall **clear win** = at least 15 trips scored, ≥ 60% wins and ≤ 15% losses (with 20 trips:
12 wins, at most 3 losses).

## Known biases

- **The yardstick is ours.** Our router optimises roughly what we score, so a win on these
  measures is necessary, not sufficient. Ride the trips where the two lines differ most before
  calling it.
- **OSM gaps favour us.** Google uses the city's bike-path data; in the 2026-11-19 audit only
  67% of 2025 paths were in OSM. A Google stretch on a path we lack is rebuilt onto a road
  (and scores as busy) or detours (caught by the 3% check). Treat a win that depends on such a
  stretch as a data gap, not a routing win.
- **Endpoints snap differently.** Small km differences at the ends are noise; the 3% check and
  the 10% cap absorb them.

## Capturing Google's route (manual)

Pulling routes through Google's APIs for a competing benchmark conflicts with the Google Maps
Platform terms, so captures are manual and stay in this file for internal evaluation only:
never shown in the app, never merged into OSM-derived data.

On google.com/maps (desktop):

1. Directions, bicycle mode. Enter the trip's coordinates as `lat, lng` (the JSON holds
   `[lng, lat]`, so swap them). Keep Google's first suggestion; note its km and minutes.
2. Right-click the blue line at each turn where it changes street (4–8 points; more where two
   parallel streets are close) and click the coordinates to copy them.
3. Add to the trip, pins swapped back to `[lng, lat]`, in riding order:

```json
"google": {
  "capturedAt": "2026-12-29",
  "method": "web-pins",
  "reportedKm": 4.2,
  "reportedMin": 16,
  "via": [[34.7801, 32.0745], [34.7770, 32.0690]]
}
```

`method` is `web-pins`, `screenshot` (pins traced from an app screenshot) or `gpx` (pins
sampled from a recorded ride of Google's route). `validateBenchSet` rejects swapped pairs.
