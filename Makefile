# RushHour4 - run everything from the repo root. `make help` lists the targets.
#
# Local ports: mobile app 5173 (API 8080), LTA backend 8000, LTA map 5173+ (Vite picks the next free port).
# If 8000 is taken on your laptop: make backend LTA_PORT=8001 and make map MAP_CONFIG=vite.local.config.ts

LTA_PORT ?= 8000
MAP_CONFIG ?= vite.config.ts
FAKE_CLOUD_DIR ?= $(CURDIR)/.fake-cloud

# Cloud settings, passed on the command line: make cloud-setup PROJECT=... BUCKET=...
REGION ?= asia-southeast1
GCP_LOCATION ?= $(REGION)
GEMINI_MODEL ?= gemini-4-neon
SERVICE ?= rushhour4
SAMPLE_FILE ?= $(FAKE_CLOUD_DIR)/samples/junction.mp4
SAMPLE_VIDEO_DURATION_SEC ?= 180

.PHONY: help install install-app install-backend install-map mobile backend map all test typecheck check build cloud-setup cloud-deploy cloud-cache-demo cloud-deploy-map cloud-all

help:
	@echo "Setup"
	@echo "  make install         install the mobile app, LTA backend and LTA map"
	@echo "Run locally"
	@echo "  make mobile          commuter mobile app + box API, fake Gemini and storage (no keys)"
	@echo "  make backend         friend's LTA backend (needs backend/.env with the LTA key)"
	@echo "  make map             friend's LTA planner map"
	@echo "  make all             all three at once (Ctrl+C stops them)"
	@echo "Check"
	@echo "  make test | typecheck | check | build"
	@echo "Cloud (asks nothing, creates real resources)"
	@echo "  make cloud-setup  PROJECT=id BUCKET=name [REGION=asia-southeast1] [SAMPLE_FILE=clip.mp4]"
	@echo "  make cloud-deploy PROJECT=id BUCKET=name GEMINI_MODEL=model SAMPLE_VIDEO_DURATION_SEC=n [GCP_LOCATION=global]"
	@echo "  make cloud-cache-demo BUCKET=name"
	@echo "  make cloud-deploy-map PROJECT=id      LTA map + its Python API (LTA key from backend/.env)"
	@echo "  make cloud-all ...all of the above in order"

# ---- setup ----

install: install-app install-backend install-map

install-app:
	pnpm install

install-backend:
	cd backend && uv venv .venv && uv pip install --python .venv/bin/python -r requirements.txt

install-map:
	cd lta-web && npm install

# ---- run ----

mobile:
	FAKE_CLOUD=1 GEMINI_MODEL=fake FAKE_CLOUD_DIR="$(FAKE_CLOUD_DIR)" pnpm dev

backend:
	@test -f backend/.env || { echo "backend/.env is missing: add LTA_DATAMALL_API_KEY and GEMINI_API_KEY"; exit 1; }
	cd backend && .venv/bin/uvicorn app.main:app --app-dir . --reload-dir app --host 127.0.0.1 --port $(LTA_PORT) --reload

map:
	cd lta-web && npx vite --config $(MAP_CONFIG)

all:
	$(MAKE) -j3 mobile backend map

# ---- check ----

test:
	pnpm test

typecheck:
	pnpm typecheck

check: typecheck test

build:
	pnpm build

# ---- cloud ----

cloud-setup:
	@test -n "$(PROJECT)" -a -n "$(BUCKET)" || { echo "Usage: make cloud-setup PROJECT=id BUCKET=name"; exit 1; }
	PROJECT="$(PROJECT)" BUCKET="$(BUCKET)" REGION="$(REGION)" SAMPLE_FILE="$(SAMPLE_FILE)" deploy/setup.sh

cloud-deploy:
	@test -n "$(PROJECT)" -a -n "$(BUCKET)" -a -n "$(GEMINI_MODEL)" -a -n "$(SAMPLE_VIDEO_DURATION_SEC)" || \
	  { echo "Usage: make cloud-deploy PROJECT=id BUCKET=name GEMINI_MODEL=model SAMPLE_VIDEO_DURATION_SEC=n"; exit 1; }
	PROJECT="$(PROJECT)" BUCKET="$(BUCKET)" REGION="$(REGION)" GCP_LOCATION="$(GCP_LOCATION)" GEMINI_MODEL="$(GEMINI_MODEL)" \
	  SAMPLE_VIDEO_DURATION_SEC="$(SAMPLE_VIDEO_DURATION_SEC)" deploy/deploy.sh

# The LTA map as its own service. It forwards /api calls it doesn't handle to the mobile app's service.
cloud-deploy-map:
	@test -n "$(PROJECT)" || { echo "Usage: make cloud-deploy-map PROJECT=id"; exit 1; }
	@test -f backend/.env || { echo "backend/.env is missing: the LTA key is read from it"; exit 1; }
	PROJECT="$(PROJECT)" REGION="$(REGION)" \
	  NODE_API_URL="$$(gcloud run services describe $(SERVICE) --project $(PROJECT) --region $(REGION) --format 'value(status.url)' 2>/dev/null)" \
	  deploy/map/deploy.sh

# Everything, in order: setup, mobile app, roads cache, map.
cloud-all: cloud-setup cloud-deploy cloud-cache-demo cloud-deploy-map

# Upload the cached OpenStreetMap roads for the demo boxes, so Cloud Run doesn't depend on Overpass.
cloud-cache-demo:
	@test -n "$(BUCKET)" || { echo "Usage: make cloud-cache-demo BUCKET=name"; exit 1; }
	@test -d "$(FAKE_CLOUD_DIR)/boxes/osm" || { echo "No cached roads in $(FAKE_CLOUD_DIR)/boxes/osm: load the box once with make mobile"; exit 1; }
	gcloud storage cp "$(FAKE_CLOUD_DIR)/boxes/osm/*.json" "gs://$(BUCKET)/boxes/osm/"
