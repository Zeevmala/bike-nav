# PROJECT_STATE — `bike-nav`

> PM tracker. Source of truth for sprint status and iteration loop.
> Last updated: 2026-11-18.

## Product

Bicycle navigation map for Tel Aviv-Yafo that beats Google Maps bike directions on route
quality and explainability. See [`VISION.md`](VISION.md) and
[`docs/architecture.md`](docs/architecture.md).

## Status: Sprint 0 — repo + factory scaffold ✅

| # | Task | State |
|---|---|---|
| 1 | Vite + React + TS + MapLibre shell centred on Tel Aviv (OpenFreeMap prototype basemap, RTL plugin) | ✅ done |
| 2 | Verifier `npm run verify` (eslint + vitest + tsc + build) and CI | ✅ done |
| 3 | Factory files: CLAUDE.md, VISION.md, architecture, TODO queue + loop contract, PROMPT.md, ralph runner, `/loop` default | ✅ done |

### Verification log (Sprint 0)
- `npm run verify` exit 0 locally (3 unit tests incl. an axis-order guard).
- Not yet verified: the map rendering in a browser (no render smoke gate yet; first queue item).

## Iteration loop

Human / sprint cadence:
1. Pull a backlog item into a sprint task. 2. Architecture note if non-trivial →
`docs/architecture.md`. 3. Implement. 4. Verify. 5. Update this file + commit.

Autonomous cadence (same factory as `world-population-globe`):
- **Queue + loop contract:** [`specs/TODO.md`](specs/TODO.md) — one item = one tick = one commit.
- **Per-tick prompt:** [`PROMPT.md`](PROMPT.md); **runner:** [`Invoke-RalphLoop.ps1`](Invoke-RalphLoop.ps1)
  (max-iter cap, no-progress ×3 halt, line-anchored `BLOCKED:` sentinel, per-iteration logs; worktree-only).
- **`/loop` maintenance default:** [`.claude/loop.md`](.claude/loop.md).
- **Scheduled Routine:** not created yet. When created: fresh session every N hours, takes
  the first queue item, pushes `loop/auto`, opens/updates a PR, never pushes to `main`.

## Decisions log

- 2026-11-18 — Launch region Tel Aviv-Yafo. OSM + Planetiler/PMTiles + MapLibre; Valhalla
  self-hosted (GraphHopper runner-up). Repo private.
