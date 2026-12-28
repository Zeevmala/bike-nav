# Hosting the router (Cloud Run)

The preview link (GitHub Pages) is static. Route planning needs a Valhalla it can reach over
HTTPS; `pages.yml` bakes the repository variable `ROUTING_URL` into the build. This page is how
that Valhalla is hosted.

## Shape

```
pinned extract ─ routing/build.sh ─ routing/data/ ─ routing/cloudrun/prepare.sh ─ image
                                                          (hardened valhalla.json)   │
           smoke + CORS + golden-route gate on the image ─────────────────────────────┤
                                                                                       ▼
                         Artifact Registry ─ Cloud Run `bike-nav-routing` (me-west1) ─ HTTPS URL
                                                                                       │
                                              repo variable ROUTING_URL ─ pages.yml ─ preview link
```

- **One image per deploy, data baked in.** Engine tag + graph + elevation are one immutable
  revision; a rollback is a revision switch, never a data/engine mismatch. No volume, no bucket.
- **Same gate as Routing CI.** The deploy workflow runs `routing/smoke.sh`, the CORS and
  endpoint checks and `npm run verify:routes` on the exact image before it is pushed, and again
  on the live URL after deploy.
- **Hardened public config** (`prepare.sh`): only `route`, `trace_attributes`, `height`,
  `locate`, `status` are served; bicycle requests are capped at 100 km and 10 locations, traces
  at 100 km. Valhalla already sends `Access-Control-Allow-Origin: *`, and the app only makes
  CORS simple requests, so no proxy is needed.
- **Cost bound.** `--min-instances 0` (nothing billed idle; the first request after a quiet
  spell waits for a cold start), `--max-instances 2` (hard cap on spend, even if the URL is
  abused), 1 vCPU / 2 GiB. Personal and test use fits Cloud Run's monthly free allowance. The
  setup script adds a USD 10/month budget alert; a budget only emails, the instance cap is the
  real limit. Raise `MIN_INSTANCES` to 1 in the workflow to remove cold starts (a few USD to
  tens of USD a month, check the region's price).
- **Keyless deploy.** GitHub Actions impersonates a deploy service account through Workload
  Identity Federation, accepted only for this repository's numeric id on `refs/heads/main`.
  No JSON key exists anywhere. The service itself runs as an account with no roles.

## One-time setup (owner)

1. In Google Cloud: create (or pick) a project and link a billing account.
2. Open Cloud Shell (https://shell.cloud.google.com), then:
   ```bash
   git clone https://github.com/Zeevmala/bike-nav.git && cd bike-nav   # or upload the script
   bash routing/cloudrun/setup-gcp.sh YOUR_PROJECT_ID              # region default me-west1
   ```
   It is safe to re-run. It prints four values.
3. GitHub → Settings → Secrets and variables → Actions → **Variables**: add `GCP_PROJECT_ID`,
   `GCP_REGION`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA` with those values.
4. Actions → **Deploy routing** → Run workflow (on main). Its summary prints the service URL.
5. Add the variable `ROUTING_URL` = that URL, then re-run **Deploy preview link**.

After that, every push to main that touches `routing/**` or the extract pin redeploys; the
service URL stays the same, so `ROUTING_URL` is set once.

## Checking a live service

`routing/cloudrun/check-live.sh https://…run.app` runs the smoke, the CORS check, the two
explanation endpoints and checks that `/isochrone` is refused.

## Why Cloud Run

Alternatives considered: a small always-on VM (cheapest at steady load, but it is a server to
patch and has no scale-to-zero), Fly.io / Render (similar model, smaller free allowance and a
second vendor), a managed routing API (no access to our costing; ruled out in the routing
research). Cloud Run gives scale-to-zero, HTTPS and revisions with no server to run, and has a
Tel Aviv region.
