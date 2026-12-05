#!/usr/bin/env bash
# Deploys the LTA planner map (lta-web + backend) as its own Cloud Run service.
# Reads LTA_DATAMALL_API_KEY from backend/.env into Secret Manager; the key never goes in the image.
# Usage: PROJECT=my-project [REGION=asia-southeast1] [NODE_API_URL=https://rushhour4-...run.app] deploy/map/deploy.sh
set -euo pipefail

PROJECT="${PROJECT:?Set PROJECT to the Google Cloud project ID}"
REGION="${REGION:-us-central1}"
SERVICE="${MAP_SERVICE:-rushhour4-map}"
SA_NAME="${MAP_SA_NAME:-rushhour4-map-run}"
NODE_API_URL="${NODE_API_URL:-}"
REPO=rushhour4
SECRET=lta-datamall-api-key
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/${REPO}/${SERVICE}:$(date +%Y%m%d-%H%M%S)"
cd "$(dirname "$0")/../.."
step() { echo; echo "==> $*"; }

step "Enabling APIs"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com --project "$PROJECT"

step "Image repository ${REPO}"
gcloud artifacts repositories describe "$REPO" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud artifacts repositories create "$REPO" --repository-format docker --location "$REGION" --project "$PROJECT"

step "Service account ${SA}"
gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT" --display-name "RushHour4 LTA map"

step "LTA key into Secret Manager (${SECRET})"
KEY="$(grep -E '^LTA_DATAMALL_API_KEY=' backend/.env | head -1 | cut -d= -f2- | tr -d '"'"'"' \r\n')"
[[ -n "$KEY" ]] || { echo "LTA_DATAMALL_API_KEY is missing from backend/.env"; exit 1; }
gcloud secrets describe "$SECRET" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud secrets create "$SECRET" --project "$PROJECT" --replication-policy automatic
printf '%s' "$KEY" | gcloud secrets versions add "$SECRET" --project "$PROJECT" --data-file=- >/dev/null
unset KEY
gcloud secrets add-iam-policy-binding "$SECRET" --project "$PROJECT" \
  --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null

# The advisor (/api/analyze) calls Gemini with the same key the mobile app uses (secret from deploy/deploy.sh).
GEMINI_FLAGS=()
if gcloud secrets describe gemini-api-key --project "$PROJECT" >/dev/null 2>&1; then
  gcloud secrets add-iam-policy-binding gemini-api-key --project "$PROJECT" \
    --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
  GEMINI_FLAGS=(yes)
fi

step "Building ${IMAGE}"
gcloud builds submit . --project "$PROJECT" --config deploy/map/cloudbuild.yaml --substitutions "_IMAGE=${IMAGE}"

step "Deploying ${SERVICE} to ${REGION}"
gcloud run deploy "$SERVICE" --image "$IMAGE" --project "$PROJECT" --region "$REGION" \
  --service-account "$SA" --allow-unauthenticated --memory 2Gi --cpu 1 --timeout 300 --min-instances 1 --max-instances 1 \
  --set-secrets "LTA_DATAMALL_API_KEY=${SECRET}:latest${GEMINI_FLAGS[@]+,GEMINI_API_KEY=gemini-api-key:latest}" \
  --set-env-vars "NODE_API_URL=${NODE_API_URL}"

step "Map URL"
gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
