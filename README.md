# RushHour4
Where got time

## Run locally

No cloud account needed. `FAKE_CLOUD=1` keeps uploads on local disk and returns a canned video check after 3 seconds.

```sh
pnpm install
FAKE_CLOUD=1 GEMINI_MODEL=fake pnpm dev
```

Open http://localhost:5173. To try the sample flow, copy a video to the path the server prints at startup.

## Deploy

Needs `gcloud` signed in to the hackathon project.

```sh
export PROJECT=<project id> BUCKET=<bucket name>
SAMPLE_FILE=<local sample .mp4> deploy/setup.sh   # once: APIs, private bucket, service account
GEMINI_MODEL=<model id> SAMPLE_VIDEO_DURATION_SEC=<seconds> deploy/deploy.sh
```
