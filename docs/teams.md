# Teams

Who owns what in this repository. Department ids match the check prefixes in `.factory/evals.sh`
and the release gate in the factory's `brain/playbooks/pm.md`.

| Department | Id | Owns | Release gate items | Where it shows |
|---|---|---|---|---|
| **Project management** | `pm` | The milestone, the release gate, the critical path, the owner's questions | All; signs off release | "Road to production" issue (`pm-report`), `.claude/agents/project-manager.md`, `PROJECT_STATE.md` (sprint history) |
| Development | `dev` | Code, build, tests | Gate, CI | `.factory/check.sh` (`npm run verify`), `.github/workflows/ci.yml`, `dev.*` evals |
| QA | `qa` | Acceptance criteria, regression tests, the review checklist | Regression evals, review queue | `.factory/review-checklist.md`, `src/lib/*.test.ts`, `scripts/qa/smoke.mjs`, `qa.*` evals |
| Data | `data` | Sources, licences, fetch and rebuild scripts, freshness | Data provenance | `pipeline/osm-extract.env` (pinned OSM extract), `pipeline/`, `routing/build.sh`, `BUILD_INFO` artifacts, README attributions, `data.*` evals |
| Spatial | `geo` | CRS, geometry validity, coordinate order, units, extents | Spatial | `src/lib/region.ts`, `specs/golden-routes.json`, `.github/workflows/routing.yml` (golden-route and overlay gates), `geo.*` evals |
| Design | `design` | The interface and the map: brand book, accessibility, phone and desktop layout | Design | `src/lib/basemap.ts` (style), `src/map/`, `docs/designs/`, `design.*` evals and screenshots |
| Platform | `site` | Hosting, HTTPS, headers, size budget, uptime | Live | `.github/workflows/pages.yml` (GitHub Pages), `site.*` evals |

The project manager does not build. It reads every department's evidence once a day, keeps the
"Road to production" issue current and asks the owner only what the owner alone can decide.
