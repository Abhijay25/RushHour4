#!/usr/bin/env bash
# Builds from source with Cloud Build and deploys to Cloud Run. Run deploy/setup.sh once first.
# Usage: PROJECT=my-project BUCKET=my-bucket GEMINI_MODEL=<model id> SAMPLE_VIDEO_DURATION_SEC=180 deploy/deploy.sh
set -euo pipefail

PROJECT="${PROJECT:?Set PROJECT to the Google Cloud project ID}"
REGION="${REGION:-us-central1}"
BUCKET="${BUCKET:?Set BUCKET to the uploads bucket name}"
SERVICE="${SERVICE:-rushhour4}"
SA_NAME="${SA_NAME:-rushhour4-run}"
GEMINI_MODEL="${GEMINI_MODEL:?Set GEMINI_MODEL to the Vertex AI model ID}"
GCP_LOCATION="${GCP_LOCATION:-$REGION}"
SAMPLE_VIDEO_PATH="${SAMPLE_VIDEO_PATH:-samples/junction.mp4}"
SAMPLE_VIDEO_DURATION_SEC="${SAMPLE_VIDEO_DURATION_SEC:?Set SAMPLE_VIDEO_DURATION_SEC to the sample video length in seconds}"

SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
# Must match the account deploy/setup.sh granted roles/run.builder to.
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
BUILD_SA="${BUILD_SA:-${PROJECT_NUMBER}-compute@developer.gserviceaccount.com}"
cd "$(dirname "$0")/.."

# Gemini 4 is served to the event project only through the Interactions API with a key. When .env.deploy
# has GEMINI_API_KEY, it goes into Secret Manager and the service uses it instead of Vertex AI.
SECRET_FLAGS=()
GEMINI_KEY="$(grep -sE '^GEMINI_API_KEY=' .env.deploy | head -1 | cut -d= -f2- | tr -d '"'"'"' \r\n' || true)"
if [[ -n "$GEMINI_KEY" ]]; then
  echo "==> Gemini key into Secret Manager (gemini-api-key)"
  gcloud services enable secretmanager.googleapis.com --project "$PROJECT"
  gcloud secrets describe gemini-api-key --project "$PROJECT" >/dev/null 2>&1 \
    || gcloud secrets create gemini-api-key --project "$PROJECT" --replication-policy automatic
  printf '%s' "$GEMINI_KEY" | gcloud secrets versions add gemini-api-key --project "$PROJECT" --data-file=- >/dev/null
  gcloud secrets add-iam-policy-binding gemini-api-key --project "$PROJECT" \
    --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
  SECRET_FLAGS=(--set-secrets "GEMINI_API_KEY=gemini-api-key:latest")
fi
unset GEMINI_KEY

echo "==> Deploying ${SERVICE} to ${REGION} in ${PROJECT}"
gcloud run deploy "$SERVICE" --source . --project "$PROJECT" --region "$REGION" \
  --service-account "$SA" --build-service-account "projects/${PROJECT}/serviceAccounts/${BUILD_SA}" \
  --allow-unauthenticated \
  --memory 2Gi --timeout 300 ${SECRET_FLAGS[@]+"${SECRET_FLAGS[@]}"} \
  --set-env-vars "GCP_PROJECT=${PROJECT},GCP_LOCATION=${GCP_LOCATION},GCS_BUCKET=${BUCKET},GEMINI_MODEL=${GEMINI_MODEL},SAMPLE_VIDEO_PATH=${SAMPLE_VIDEO_PATH},SAMPLE_VIDEO_DURATION_SEC=${SAMPLE_VIDEO_DURATION_SEC}"

echo "==> Service URL"
gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
