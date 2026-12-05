# RushHour4
*Where got time* — Singapore Traffic Intelligence, Spillover-Safe Road Redesign & Commuter Incident Platform for LTA.

## Overview

RushHour4 combines **live Singapore LTA DataMall v4 telemetry**, **DuckDB Spatial**, **spillover-verified traffic flow math**, **Gemini 4 Hydrogen/Neon engineering advisory**, a **Frank-Wolfe corridor simulator**, and **citizen video incident reporting** into a single workflow:

- **Island-Wide CFD Congestion Heatmap & Zoomed Curved Roads** — Truly averaged 2D Gaussian congestion field (`White → Green → Yellow → Orange → Red → Purple`) when zoomed out, automatically transitioning to OpenStreetMap curved road segments when zoomed in (`zoom >= 13.2`).
- **Timelogged Traffic Timeline** — 10 full-island (~143k-link) snapshots stored in DuckDB Spatial with gzip-compressed caching and background pre-warming for instant scrubbing.
- **Spillover-Safe Local Redesign Engine (`backend/traffic_math/`)** — Modified BPR2 calibration, Daganzo CTM downstream receiving headroom, IPF/Furness turning splits, Wong & Wong lane-based candidates, SLSQP load balancing, and 400-trial Common-Random-Number Monte Carlo verification. Blocks one-way/expressway tidal-lane hallucinations and escalates to corridor-level Webster signal timing when downstream arms are saturated.
- **Visual After-Change Blueprint Popup** — Drops a pin on the exact intervention point and renders a side-by-side MapLibre preview of predicted post-change road congestion, Webster signal timing specs, and expandable lane-by-lane schematics.
- **Commuter Reports & Frank-Wolfe Corridor Simulator (`src/`)** — Citizens upload dashcam/phone incident clips (verified via Gemini), plotted as cyan pins on the LTA map and fused with a Wardrop/Frank-Wolfe corridor testbed.

---

## Repository Layout

```text
RushHour4/
├── lta-web/              # Desktop-first LTA Traffic Intelligence web app (React + Vite + MapLibre GL)
├── backend/              # FastAPI + DuckDB Spatial + traffic_math engine + Gemini advisory (:8000)
│   ├── app/              # API routers, DuckDB queries, LTA/OSM ingestion, Gemini advisor
│   ├── traffic_math/     # BPR2, CTM, IPF, SLSQP optimizer, Monte Carlo verifier
│   └── tests/            # pytest verification suite
├── src/                  # Commuter reporting client + Node server & Frank-Wolfe box simulator (:8080)
├── deploy/               # GCP Cloud Run deployment scripts
└── PRODUCT_DESIGN.md     # Full product & mathematical specification
```

---

## Run Locally

### 1. Configure API Keys (`backend/.env`)

Create `backend/.env`:

```env
LTA_DATAMALL_API_KEY=<your-lta-datamall-account-key>
GEMINI_API_KEY=<your-gemini-api-key>
```

### 2. Start the Python Backend (FastAPI + DuckDB Spatial on `:8000`)

```sh
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload --reload-dir app
```

*(On NixOS, run `./backend/run.sh`, which automatically adds Nix `libstdc++` paths for DuckDB/NumPy/SciPy.)*

**Automatic First-Run Bootstrap:**
Because `backend/data/rushhour4.duckdb` is gitignored (>100 MB), the first time the frontend hits `GET /api/traffic/grid` on a fresh setup, the backend automatically:
1. Fetches live LTA DataMall v4 `TrafficSpeedBands` (~143k Singapore road links, ~15s).
2. Seeds 10 full-island diurnal timeline snapshots in DuckDB.
3. Downloads and caches Singapore's curved OpenStreetMap roads (~89k ways) via DuckDB `ST_ReadOSM`.

You can also trigger these manually at any time:
```sh
curl -X POST http://127.0.0.1:8000/api/traffic/refresh
curl -X POST http://127.0.0.1:8000/api/traffic/seed-timeline
curl -X POST http://127.0.0.1:8000/api/traffic/osm/sync-island
```

### 3. Start the Citizen Reporting & Corridor Simulator Server (`:8080`)

No cloud account needed. `FAKE_CLOUD=1` keeps uploads on local disk and returns a canned video check after 3 seconds.

```sh
pnpm install
FAKE_CLOUD=1 GEMINI_MODEL=gemini-4-hydrogen PORT=8080 pnpm exec tsx watch src/server/main.ts
```

*(Or run the standalone commuter app directly with `FAKE_CLOUD=1 GEMINI_MODEL=fake pnpm dev`.)*

### 4. Start the LTA Traffic Intelligence Frontend (`:5173`)

```sh
cd lta-web
npm install
npm run dev
```

Open **http://localhost:5173**. Vite automatically proxies `/api/traffic`, `/api/analyze`, and `/api/health` to `:8000`, and `/api/reports`, `/api/boxes`, and `/api/uploads` to `:8080`.

---

## Testing

```sh
# Backend traffic_math verification suite (4 tests: spillover trap, escalation, blocked lane, <300ms benchmark)
cd backend && pytest tests/test_traffic_math.py

# Frontend typecheck & production build
cd lta-web && npm run build
```

---

## Deploy (Cloud Run)

Needs `gcloud` signed in to the hackathon project.

```sh
export PROJECT=<project id> BUCKET=<bucket name>
SAMPLE_FILE=<local sample .mp4> deploy/setup.sh   # once: APIs, private bucket, service account
GEMINI_MODEL=<model id> SAMPLE_VIDEO_DURATION_SEC=<seconds> deploy/deploy.sh
```
