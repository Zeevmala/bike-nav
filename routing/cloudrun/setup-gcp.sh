#!/usr/bin/env bash
# One-time Google Cloud setup for the public routing service. Run it once, as the project
# owner, in Google Cloud Shell (https://shell.cloud.google.com: gcloud is already signed in):
#
#   bash setup-gcp.sh PROJECT_ID [REGION]        REGION default me-west1 (Tel Aviv)
#
# It is idempotent (safe to re-run) and creates no long-lived keys:
#   - enables Cloud Run, Artifact Registry, IAM credentials/STS (and Budgets when it can);
#   - an Artifact Registry repo `bike-nav` that keeps only the 3 newest images;
#   - a runtime service account with no roles, and a deploy service account that GitHub
#     Actions impersonates through Workload Identity Federation, accepted only for this
#     repository (by numeric id, so a rename or a fork cannot use it) on refs/heads/main;
#   - a monthly budget alert (default USD 10) on the project's billing account. A budget only
#     emails; the hard cost cap is the service's --max-instances in the deploy workflow.
# It prints the four repository variables to set in GitHub.
set -euo pipefail

PROJECT_ID="${1:?usage: setup-gcp.sh PROJECT_ID [REGION]}"
REGION="${2:-me-west1}"
GITHUB_REPO="${GITHUB_REPO:-Zeevmala/bike-nav}"
GITHUB_REPO_ID="${GITHUB_REPO_ID:-1463158521}"   # gh api repos/Zeevmala/bike-nav --jq .id
BUDGET_USD="${BUDGET_USD:-10}"
AR_REPO=bike-nav
POOL=github
PROVIDER=bike-nav
DEPLOY_SA="bike-nav-deploy@${PROJECT_ID}.iam.gserviceaccount.com"
RUN_SA="bike-nav-routing@${PROJECT_ID}.iam.gserviceaccount.com"

log() { printf '\n[setup] %s\n' "$*"; }

gcloud config set project "$PROJECT_ID" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
BILLING="$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingAccountName)' 2>/dev/null || true)"
if [[ -z "$BILLING" ]]; then
  echo "Project $PROJECT_ID has no billing account linked. Cloud Run needs one (usage at" >&2
  echo "this scale stays inside the free tier). Link it at" >&2
  echo "  https://console.cloud.google.com/billing/linkedaccount?project=$PROJECT_ID" >&2
  echo "then run this script again." >&2
  exit 1
fi

log "enabling APIs"
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  iamcredentials.googleapis.com sts.googleapis.com iam.googleapis.com

log "Artifact Registry repo $AR_REPO in $REGION (keeps the 3 newest images)"
gcloud artifacts repositories describe "$AR_REPO" --location "$REGION" >/dev/null 2>&1 ||
  gcloud artifacts repositories create "$AR_REPO" --location "$REGION" \
    --repository-format docker --description "bike-nav routing images"
POLICY="$(mktemp)"
cat > "$POLICY" <<'JSON'
[
  {"name": "keep-newest-3", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 3}},
  {"name": "delete-older", "action": {"type": "Delete"}, "condition": {"olderThan": "1d"}}
]
JSON
gcloud artifacts repositories set-cleanup-policies "$AR_REPO" --location "$REGION" \
  --policy "$POLICY"
rm -f "$POLICY"

log "service accounts"
gcloud iam service-accounts describe "$RUN_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create bike-nav-routing --display-name "bike-nav routing (runtime, no roles)"
gcloud iam service-accounts describe "$DEPLOY_SA" >/dev/null 2>&1 ||
  gcloud iam service-accounts create bike-nav-deploy --display-name "bike-nav deploy (GitHub Actions)"
for role in roles/run.admin roles/artifactregistry.writer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --condition=None \
    --member "serviceAccount:$DEPLOY_SA" --role "$role" >/dev/null
done
# The deployer may run revisions as the runtime account, and only that one.
gcloud iam service-accounts add-iam-policy-binding "$RUN_SA" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/iam.serviceAccountUser >/dev/null

log "Workload Identity Federation for $GITHUB_REPO (id $GITHUB_REPO_ID), main only"
gcloud iam workload-identity-pools describe "$POOL" --location global >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create "$POOL" --location global --display-name "GitHub Actions"
gcloud iam workload-identity-pools providers describe "$PROVIDER" --location global \
  --workload-identity-pool "$POOL" >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --location global \
    --workload-identity-pool "$POOL" --display-name "bike-nav repo" \
    --issuer-uri "https://token.actions.githubusercontent.com" \
    --attribute-mapping "google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref" \
    --attribute-condition "assertion.repository_id == '${GITHUB_REPO_ID}' && assertion.ref == 'refs/heads/main'"
gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/attribute.repository_id/${GITHUB_REPO_ID}" >/dev/null
WIF_PROVIDER="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/providers/${PROVIDER}"

log "budget alert (USD $BUDGET_USD / month)"
if gcloud services enable billingbudgets.googleapis.com 2>/dev/null &&
   ! gcloud billing budgets list --billing-account "${BILLING#billingAccounts/}" \
       --format='value(displayName)' 2>/dev/null | grep -qx "bike-nav routing"; then
  gcloud billing budgets create --billing-account "${BILLING#billingAccounts/}" \
    --display-name "bike-nav routing" --budget-amount "${BUDGET_USD}USD" \
    --filter-projects "projects/$PROJECT_ID" \
    --threshold-rule percent=0.5 --threshold-rule percent=0.9 --threshold-rule percent=1.0 ||
    echo "(could not create the budget; add one at https://console.cloud.google.com/billing/budgets)"
else
  echo "(budget exists already, or Budgets API not available to you; check https://console.cloud.google.com/billing/budgets)"
fi

cat <<OUT

Done. Set these repository variables in GitHub
(https://github.com/${GITHUB_REPO}/settings/variables/actions → New repository variable):

  GCP_PROJECT_ID   = ${PROJECT_ID}
  GCP_REGION       = ${REGION}
  GCP_WIF_PROVIDER = ${WIF_PROVIDER}
  GCP_DEPLOY_SA    = ${DEPLOY_SA}

Then run the "Deploy routing" workflow (Actions tab). Its summary prints the service URL;
set it as ROUTING_URL and re-run "Deploy preview link" so the shared link can route.
OUT
