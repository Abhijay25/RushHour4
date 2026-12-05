# RushHour4 — Product Design Specification

> **Tagline:** *Where got time*  
> **Target Stakeholder:** Land Transport Authority (LTA), Singapore  
> **Team:** 2 Developers (Hackathon Build)

---

## 1. Executive Summary

**RushHour4** is a two-part traffic intelligence and road-optimization platform built for Singapore's road network. It combines quantitative road-network traffic data (OpenStreetMap + OneMap) with qualitative, crowdsourced commuter reports to help LTA planners **visualize congestion hotspots**, **diagnose root causes**, and **generate AI- and math-driven road-layout recommendations**.

The system consists of two tightly integrated applications backed by a shared data layer:

1. **LTA Command Desktop App (Member 1):** A desktop map and analytics tool featuring a Singapore traffic heatmap over OneMap/OSM, a distinct overlay for citizen reports, and a bounding-box AI analysis engine that suggests lane and flow improvements.
2. **Citizen Reporter Mobile App (Member 2):** A frictionless mobile app allowing road users to report congestion incidents with location, jam category, and optional photos/videos to give LTA and the AI visual context (e.g., unauthorized passenger drop-offs, lane bottlenecks).

---

## 2. System Architecture

```mermaid
flowchart LR
    subgraph Mobile["Part 2: Citizen Mobile App"]
        M1["GPS + Road Picker"]
        M2["Incident Type & Severity"]
        M3["Photo / Video Capture"]
    end

    subgraph Backend["Shared Backend & Data Layer"]
        API["REST API Server"]
        DB[("Database\n(Reports + Traffic + Analyses)")]
        BLOB[("Media Storage\n(Photos & Videos)")]
        AI["AI + Traffic Math Engine"]
    end

    subgraph External["External Map & Road Data"]
        ONEMAP["OneMap SG\n(Basemap & Geocoding)"]
        OSM["OpenStreetMap\n(Road Graph, Lanes, Speed Limits)"]
        TRAFFIC["Traffic Speed & Density Feed\n(Hourly / LTA DataMall / Sim)"]
    end

    subgraph Desktop["Part 1: LTA Desktop App"]
        D1["OneMap + OSM Heatmap"]
        D2["User Reports Overlay & Drawer"]
        D3["Bounding-Box Selector"]
        D4["AI Suggestion Panel"]
    end

    Mobile -->|"POST /reports + media"| API
    API --> DB
    API --> BLOB

    ONEMAP --> Desktop
    OSM --> Backend
    TRAFFIC --> Backend

    Desktop <-->|"GET /heatmap, /reports\nPOST /analyze/bbox"| API
    API <--> AI
    DB --> AI
    BLOB --> AI
```

---

## 3. Part 1: LTA Desktop App (Analytics & Suggestion Tool)

**Owner:** Member 1  
**Form Factor:** Desktop Application (e.g., Electron / Tauri + React + MapLibre GL JS / Leaflet)

### 3.1 Map & Basemap Layer
- **Basemap:** Singapore **OneMap** tile layer (SLA's official basemap for accurate local roads, expressways, and landmarks).
- **Road Network Graph:** OpenStreetMap (OSM) road geometry and metadata for Singapore (`highway`, `lanes`, `maxspeed`, `oneway`, `junction`, `turn:lanes`).
- **Traffic Data Source:** Hourly road-segment traffic metrics (**average speed** and **traffic density**).
  - *Implementation Note:* OSM provides road geometry and static attributes (`lanes`, `maxspeed`). Hourly speed and density values will be mapped onto OSM road segments (sourced from LTA DataMall Traffic Speed Bands / hourly profiles, or seeded/simulated hourly datasets for reliable hackathon demos).

### 3.2 Congestion Heatmap Specification
Each road segment is assigned a normalized **Congestion Index** $C \in [0, 1]$ derived from average speed relative to free-flow speed and traffic density:

$$C = w_s \cdot \left(1 - \frac{v_{\text{avg}}}{v_{\text{free}}}\right) + w_d \cdot \left(\frac{\rho}{\rho_{\text{jam}}}\right)$$

*(clamped to $[0, 1]$, where higher density + lower speed = higher $C$, with default weights e.g. $w_s = 0.6, w_d = 0.4$).*

| Congestion Level | Score Range | Color | Hex (Suggested) | Meaning |
| :--- | :--- | :--- | :--- | :--- |
| Free Flow | `0.00 – 0.15` | **White** | `#FFFFFF` | High speed, minimal density |
| Smooth | `0.15 – 0.35` | **Green** | `#2ECC71` | Light traffic, steady flow |
| Moderate | `0.35 – 0.55` | **Yellow** | `#F1C40F` | Noticeable slowdown |
| Heavy | `0.55 – 0.75` | **Orange** | `#E67E22` | Slow moving, high density |
| Congested | `0.75 – 0.90` | **Red** | `#E74C3C` | Severe slowdown, queue forming |
| Gridlock | `0.90 – 1.00` | **Purple** | `#8E44AD` | Near-standstill bottleneck |

- **Time Scrubber (Optional P1):** Allow LTA planners to scrub across hourly snapshots (e.g., 08:00 AM peak vs. 02:00 PM off-peak).

### 3.3 Citizen Report Visualization (Distinct from Heatmap)
Because citizen report volume is much lower than continuous hourly road-segment telemetry, reports are **not** averaged directly into the heatmap color scale (which would wash them out). Instead:
- **Distinct Map Overlay:** Render citizen reports as high-contrast, toggleable **clustered pins / pulsing alert markers** styled by incident category (e.g., drop-off icon, roadblock icon, jam icon).
- **Local Attention Halo:** Optional subtle ring/badge around road segments with active user reports so planners immediately spot ground-truth issues.
- **Report Inspector Drawer:** Clicking a marker opens a side panel displaying:
  - Timestamp, GPS coordinates, and road name
  - Incident category & severity
  - User notes
  - **Attached photo gallery / video player**

### 3.4 Bounding-Box Selection & AI Traffic-Flow Suggestions
1. **Box Selection Tool:** The LTA user activates a "Select Area" tool and draws a rectangular bounding box over any congested corridor or junction on the map.
2. **Context Extraction:** The backend gathers all data inside the bounding box:
   - OSM road segments, lane counts, speed limits, and intersection topology
   - Current/hourly speed & density metrics for those segments
   - All citizen reports and attached photos/videos within the box
3. **Math + AI Analysis Pipeline:**
   - **Traffic Flow Math Module:** Computes quantitative bottleneck diagnostics inside the box:
     - **Capacity & Volume-to-Capacity ($V/C$) Ratio** per segment (e.g., BPR / Greenshields flow-density estimation)
     - **Lane-Drop & Merge Bottleneck Detection** (identifying where `lanes` drops from $N$ to $N-1$ under high density)
     - **Level of Service (LOS A–F)** grading and queue spillback risk
   - **Multimodal AI Reasoning Module:** Combines the mathematical diagnostics with OSM geometry and **visual analysis of user-submitted photos/videos** (e.g., spotting unauthorized passenger drop-offs blocking the leftmost lane, illegal parking, or poorly placed bus bays).
4. **Structured Suggestion Output:** Displayed in a dedicated **Suggestions Panel** with:
   - **Root Cause Summary:** Synthesizes both telemetry (math) and citizen media evidence.
   - **Actionable Interventions:** Ranked list of specific proposals, such as:
     - *Lane Layout Changes:* Add dedicated left/right turn pocket, adjust merge taper, introduce peak-hour tidal/reversible lane.
     - *Lane Addition / Removal / Reallocation:* Convert shoulder or underused median, reallocate bus/drop-off lane geometry.
     - *Operational / Enforcement Measures:* Add designated pick-up/drop-off (PUDO) bay, bollards, or ERP/camera enforcement where media reveals unauthorized drop-offs.
   - **Projected Impact:** Estimated speed gain (%), throughput increase (veh/hr), and confidence level.

---

## 4. Part 2: Citizen Mobile App (Incident Reporting)

**Owner:** Member 2  
**Form Factor:** Mobile App (e.g., React Native / Expo, Flutter, or Mobile-First PWA)

### 4.1 Core UX Principles
- **Under-15-Second Reporting:** Minimal taps, smart defaults, zero mandatory text fields.
- **Safety First:** Large tap targets and quick presets suitable for passengers, pedestrians, or safely parked commuters.

### 4.2 Reporting Flow
1. **Location Capture (Auto + Adjustable):**
   - Automatically fetches device GPS coordinates.
   - Reverse-geocodes to a human-readable Singapore road/landmark name (via OneMap Search/RevGeocode API).
   - Allows dragging a pin on a mini-map to refine the exact spot.
2. **Incident Category Selection (Single-Tap Chips):**
   - `Heavy Congestion / Bottleneck`
   - `Unauthorized Drop-off / Pick-up`
   - `Illegal Parking / Obstruction`
   - `Lane Closure / Roadworks`
   - `Accident / Breakdown`
   - `Traffic Light / Junction Issue`
   - `Other`
3. **Severity Selection:** `Mild` | `Moderate` | `Severe`
4. **Media Attachment (Optional):**
   - Take a live photo or short video (e.g., up to 10–15s), or pick from the device photo catalogue.
   - Uploaded to shared media storage and linked to the report so LTA planners and the AI engine can inspect the exact on-ground cause.
5. **Optional Note:** Brief free-text field for extra context (e.g., *"Cars stopping outside MRT exit blocking lane 1"*).
6. **Submit & Confirm:**
   - Sends report to the shared backend.
   - Displays confirmation and immediately makes the report visible on the LTA Desktop App.

### 4.3 Secondary Views (P1 / Nice-to-Have)
- **My Reports:** List of past submissions with status (`Submitted`, `Reviewed by LTA`).
- **Nearby Alerts:** Simple feed/map of recent community reports nearby.

---

## 5. Shared Data Model & API Contract

Agreeing on this contract early lets both teammates build and test independently from Day 1.

### 5.1 Database Schema (Conceptual — PostgreSQL/PostGIS or SQLite/Supabase)

#### `user_reports`
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | `UUID` (PK) | Unique report identifier |
| `created_at` | `TIMESTAMP` | Submission time (UTC / SGT) |
| `lat` | `DOUBLE` | Latitude (WGS84) |
| `lng` | `DOUBLE` | Longitude (WGS84) |
| `road_name` | `TEXT` | Reverse-geocoded Singapore road name |
| `category` | `TEXT` | Incident category enum |
| `severity` | `TEXT` | `mild` \| `moderate` \| `severe` |
| `description` | `TEXT` (nullable) | Optional user note |
| `status` | `TEXT` | `open` \| `reviewed` \| `resolved` |

#### `report_media`
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | `UUID` (PK) | Unique media identifier |
| `report_id` | `UUID` (FK) | References `user_reports.id` |
| `media_type` | `TEXT` | `image` \| `video` |
| `url` | `TEXT` | Storage URL / path |
| `ai_caption` | `TEXT` (nullable) | Cached AI visual summary of the cause |

#### `traffic_segments`
| Column | Type | Description |
| :--- | :--- | :--- |
| `osm_way_id` | `BIGINT` (PK) | OpenStreetMap way ID |
| `name` | `TEXT` | Road name |
| `geometry` | `GEOJSON / GEOM` | LineString coordinates |
| `lanes` | `INT` | Number of lanes (from OSM) |
| `max_speed_kmh` | `INT` | Speed limit (from OSM) |
| `avg_speed_kmh` | `FLOAT` | Current/hourly average speed |
| `density_veh_km` | `FLOAT` | Estimated traffic density |
| `congestion_score` | `FLOAT` | Computed $C \in [0, 1]$ |
| `updated_at` | `TIMESTAMP` | Last hourly update |

#### `bbox_analyses` (Optional cache/history)
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | `UUID` (PK) | Analysis ID |
| `bbox` | `JSONB` | `[minLng, minLat, maxLng, maxLat]` |
| `metrics_summary` | `JSONB` | Computed math diagnostics ($V/C$, LOS, bottlenecks) |
| `suggestions` | `JSONB` | Structured AI recommendations |
| `created_at` | `TIMESTAMP` | Timestamp |

### 5.2 Core REST API Endpoints

| Method | Endpoint | Consumer | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/reports` | Mobile App | Submit a new incident report (metadata) |
| `POST` | `/api/reports/:id/media` | Mobile App | Upload photo(s) or video attached to a report |
| `GET` | `/api/reports?bbox=...&since=...` | LTA Desktop | Fetch active citizen reports (with media URLs) |
| `GET` | `/api/traffic/heatmap?bbox=...&hour=...` | LTA Desktop | Fetch GeoJSON road segments with speed, density & congestion score |
| `POST` | `/api/analyze/bbox` | LTA Desktop | Run traffic-math + multimodal AI analysis for a selected bounding box |

#### Example `POST /api/analyze/bbox` Response
```json
{
  "bbox": [103.8310, 1.3020, 103.8410, 1.3080],
  "math_diagnostics": {
    "segment_count": 18,
    "avg_speed_kmh": 14.2,
    "estimated_los": "E",
    "bottleneck_segments": [
      { "osm_way_id": 123456, "name": "Orchard Road", "vc_ratio": 1.18, "issue": "Lane drop (4 -> 3) with high density" }
    ]
  },
  "user_reports_included": 3,
  "suggestions": [
    {
      "title": "Relocate Unauthorized Drop-off Zone & Add Recessed PUDO Bay",
      "category": "lane_layout",
      "evidence": "2 user photos show private-hire vehicles stopping in Lane 1 outside mall entrance, reducing effective capacity by ~25%.",
      "estimated_impact": "+18% average speed, +320 veh/hr throughput",
      "confidence": "high"
    },
    {
      "title": "Convert Left-Most Merge Taper to Dedicated Turn Pocket",
      "category": "lane_reallocation",
      "evidence": "OSM shows 4-to-3 lane drop 80m before junction with V/C = 1.18.",
      "estimated_impact": "+12% junction clearance rate",
      "confidence": "medium"
    }
  ]
}
```

---

## 6. Hackathon Scope & Prioritization

### P0 — Must Have (Core Demo)
- [ ] **Shared Backend:** API + DB + media storage live and reachable by both apps.
- [ ] **LTA Desktop App:** OneMap basemap + OSM road segments colored with the 6-tier heatmap (`White -> Green -> Yellow -> Orange -> Red -> Purple`).
- [ ] **Citizen Mobile App:** Submit report with GPS location, jam type, and photo/video upload.
- [ ] **Live Sync:** Newly submitted mobile reports appear on the LTA map as distinct markers with media preview.
- [ ] **Bounding-Box AI Suggestions:** Draw a box on the LTA map -> run math + AI analysis (incorporating OSM data, traffic metrics, and user media) -> display actionable lane/flow suggestions.

### P1 — Strong Differentiators
- [ ] Hourly time-slider on the LTA heatmap (compare morning peak vs. off-peak).
- [ ] Multimodal vision analysis that explicitly extracts cause tags from uploaded photos/videos (e.g., `"unauthorized_dropoff"`).
- [ ] Before/after projected flow metrics visualization in the suggestion panel.

### P2 — Stretch Goals (Post-Hackathon)
- [ ] Live LTA DataMall streaming ingestion pipeline.
- [ ] Interactive lane-layout visual preview / schematic overlay on the map.
- [ ] Report status feedback loop back to citizens.

---

## 7. Parallel Team Workflow

| Phase | Member 1 (LTA Desktop + AI) | Member 2 (Mobile App + Ingestion) |
| :--- | :--- | :--- |
| **Phase 1: Setup** | Scaffold desktop app + OneMap basemap; extract sample Singapore OSM corridor (e.g., Orchard / CBD / PIE) | Scaffold mobile app; set up shared DB, media storage, and `POST /api/reports` |
| **Phase 2: Core** | Implement 6-tier congestion heatmap + `GET /api/reports` distinct marker overlay & media drawer | Build GPS + OneMap reverse-geocode picker, category chips, and photo/video upload flow |
| **Phase 3: Intelligence** | Build bounding-box selector + traffic math calculations + AI suggestion engine | Polish mobile UX, add confirmation/history screen, seed realistic test reports with photos |
| **Phase 4: Integration & Demo** | End-to-end integration test, tune heatmap thresholds & AI prompts, rehearse demo | End-to-end test from phone -> LTA desktop, prepare demo photos/scenarios |

---

## 8. End-to-End Hackathon Demo Script

1. **The Problem:** Open the LTA Desktop App showing Singapore's OneMap with the live congestion heatmap highlighting a red/purple bottleneck along a busy Singapore corridor.
2. **Ground-Truth Citizen Report:** On the mobile app, submit a report at that hotspot (`Unauthorized Drop-off / Pick-up`, `Severe`) and attach a photo showing cars blocking the leftmost lane.
3. **Real-Time Visibility:** Switch back to the LTA Desktop App — the new distinct report marker pops up on the corridor without being drowned out by the heatmap. Click it to view the photo and details.
4. **AI + Math Diagnosis:** Draw a bounding box around the congested zone and click **Analyze Flow**.
5. **Actionable Output:** Present the generated mathematical bottleneck metrics ($V/C$ ratio, LOS) alongside concrete AI-driven recommendations (e.g., recessed drop-off bay + lane reallocation) with projected speed and throughput improvements.
