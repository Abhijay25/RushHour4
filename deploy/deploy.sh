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
cd "$(dirname "$0")/.."

echo "==> Deploying ${SERVICE} to ${REGION} in ${PROJECT}"
gcloud run deploy "$SERVICE" --source . --project "$PROJECT" --region "$REGION" \
  --service-account "$SA" --allow-unauthenticated \
  --memory 1Gi --timeout 300 \
  --set-env-vars "GCP_PROJECT=${PROJECT},GCP_LOCATION=${GCP_LOCATION},GCS_BUCKET=${BUCKET},GEMINI_MODEL=${GEMINI_MODEL},SAMPLE_VIDEO_PATH=${SAMPLE_VIDEO_PATH},SAMPLE_VIDEO_DURATION_SEC=${SAMPLE_VIDEO_DURATION_SEC}"

echo "==> Service URL"
gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
