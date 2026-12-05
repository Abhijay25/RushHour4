#!/usr/bin/env bash
# One-time Google Cloud setup: APIs, the uploads bucket and the service account Cloud Run runs as.
# Safe to run again. Usage: PROJECT=my-project BUCKET=my-bucket deploy/setup.sh
set -euo pipefail

PROJECT="${PROJECT:?Set PROJECT to the Google Cloud project ID}"
REGION="${REGION:-us-central1}"
BUCKET="${BUCKET:?Set BUCKET to the uploads bucket name}"
SERVICE="${SERVICE:-rushhour4}"
SA_NAME="${SA_NAME:-rushhour4-run}"
# Optional: a local video to upload as the sample, e.g. SAMPLE_FILE=~/junction.mp4
SAMPLE_FILE="${SAMPLE_FILE:-}"
SAMPLE_VIDEO_PATH="${SAMPLE_VIDEO_PATH:-samples/junction.mp4}"

SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
HERE="$(cd "$(dirname "$0")" && pwd)"
step() { echo; echo "==> $*"; }

step "Enabling APIs in ${PROJECT}"
gcloud services enable run.googleapis.com aiplatform.googleapis.com storage.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com iamcredentials.googleapis.com \
  --project "$PROJECT"

step "Creating bucket gs://${BUCKET} (private, uniform access)"
if gcloud storage buckets describe "gs://${BUCKET}" --project "$PROJECT" >/dev/null 2>&1; then
  echo "Bucket already exists"
else
  gcloud storage buckets create "gs://${BUCKET}" --project "$PROJECT" --location "$REGION" \
    --uniform-bucket-level-access --public-access-prevention
fi

# The Cloud Run URL is https://SERVICE-PROJECT_NUMBER.REGION.run.app; set CLOUD_RUN_ORIGIN to override.
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
CLOUD_RUN_ORIGIN="${CLOUD_RUN_ORIGIN:-https://${SERVICE}-${PROJECT_NUMBER}.${REGION}.run.app}"
CORS_FILE="$(mktemp)"
trap 'rm -f "$CORS_FILE"' EXIT
sed "s|__CLOUD_RUN_ORIGIN__|${CLOUD_RUN_ORIGIN}|" "$HERE/cors.json" > "$CORS_FILE"

step "Setting lifecycle (delete uploads/ after 7 days) and CORS for ${CLOUD_RUN_ORIGIN}"
gcloud storage buckets update "gs://${BUCKET}" --project "$PROJECT" \
  --lifecycle-file "$HERE/lifecycle.json" --cors-file "$CORS_FILE"

step "Creating service account ${SA}"
if gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1; then
  echo "Service account already exists"
else
  gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT" --display-name "RushHour4 Cloud Run"
fi

step "Granting Vertex AI user on the project"
gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:${SA}" \
  --role roles/aiplatform.user --condition None >/dev/null \
  || echo "Skipped: no permission to change project roles. Fine when Gemini runs on an API key (.env.deploy)."

step "Granting object admin on gs://${BUCKET} only"
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member "serviceAccount:${SA}" \
  --role roles/storage.objectAdmin >/dev/null

step "Letting the service account sign its own URLs (for /sample.mp4)"
gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$PROJECT" \
  --member "serviceAccount:${SA}" --role roles/iam.serviceAccountTokenCreator >/dev/null \
  || echo "Skipped: no permission to let ${SA} sign URLs."

# deploy.sh builds with Cloud Build, which runs as the Compute Engine default service account.
BUILD_SA="${BUILD_SA:-${PROJECT_NUMBER}-compute@developer.gserviceaccount.com}"
step "Granting Cloud Run builder to the build service account ${BUILD_SA}"
gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:${BUILD_SA}" \
  --role roles/run.builder --condition None >/dev/null \
  || echo "Skipped: no permission to change project roles. Fine when ${BUILD_SA} already has Editor."

if [[ -n "$SAMPLE_FILE" ]]; then
  step "Uploading sample video to gs://${BUCKET}/${SAMPLE_VIDEO_PATH}"
  gcloud storage cp "$SAMPLE_FILE" "gs://${BUCKET}/${SAMPLE_VIDEO_PATH}" --project "$PROJECT"
else
  step "No SAMPLE_FILE given; upload one to gs://${BUCKET}/${SAMPLE_VIDEO_PATH} before the demo"
fi

step "Done. Next: deploy/deploy.sh"
