# VISION — bike-nav

The bicycle navigation map a Tel Aviv rider actually trusts: it picks the route a local
would ride (protected lanes, quiet streets, decent surface, no surprise highway crossings),
says *why* it picked it, and gets you there with clear turn-by-turn guidance.
Google Maps bike directions are the baseline to beat.

## What "better than Google Maps" means (measurable)

- **Route quality:** on a fixed golden set of Tel Aviv origin/destination pairs, our route
  has a higher share of distance on dedicated bike infrastructure and fewer high-stress
  segments, at no more than ~10% extra distance.
- **Zero illegal or dangerous routing:** no motorway, no wrong-way, no `bicycle=no`.
- **Explainability:** every route shows its makeup (lane / quiet street / shared road /
  surface / climb) and the reason it beat the alternatives.
- **Local truth:** OSM bike infrastructure for Tel Aviv kept accurate and fresh.

## Constraints (non-negotiable)

- Open data (OSM, ODbL) with attribution; self-hosted routing; no client-side API keys.
- Hebrew and English, RTL-correct.
- Mobile-first: one-handed use on a phone mount, readable in sunlight.

## Out of scope for launch

- Cities other than Tel Aviv-Yafo metro.
- Car or transit routing.
