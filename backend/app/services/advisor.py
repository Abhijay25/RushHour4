from __future__ import annotations

import json
import math
from typing import Any

from google import genai
from google.genai import types

from traffic_math import RedesignReport, RoadEdge, RoadGraph, evaluate_focal_redesign

from ..config import get_gemini_api_key
from ..db import db_lock, get_connection

LTA_SYSTEM_PROMPT = """You are a Senior Traffic Flow Engineer and Transport Planner advising Singapore's Land Transport Authority (LTA).

You are given:
1. A user-selected bounding box in Singapore and live road telemetry from LTA DataMall v4 TrafficSpeedBands + OpenStreetMap road attributes (lanes, speed limits, categories).
2. The exact mathematical output of RushHour4's Local Road Redesign & Downstream Spillover Verification Engine:
   - Modified BPR2 Volume-Delay Calibration (alpha=0.5, beta=4, 2*beta=8 above saturation)
   - Daganzo Cell Transmission Model (CTM, 1994) downstream receiving headroom
   - IPF / Furness structural turning probability estimation
   - Wong & Wong (2003) lane-based local redesign candidates
   - SLSQP spillover-penalized load balancing + 400-trial Monte Carlo multi-hop Probit verification

Your strict rules:
- NEVER contradict the mathematical spillover safety gate. If an option (like ADD_LANE or RESTRIPE_SHARED_LANE) was rejected for downstream spillover risk, explain why it was rejected rather than recommending it.
- Prefer balanced interventions that keep BOTH the focal road and downstream connecting branches (2-3 hops away) moving smoothly below saturation (V/C <= 0.85) over emptying the focal road and clogging downstream arms.
- If the engine returned ESCALATE_CORRIDOR, clearly explain which downstream roads are saturated and outline practical Singapore LTA corridor-level measures (upstream signal metering, ERP/VMS diversion messaging, bus-lane/turn-phase coordination).
- Be concise, concrete, and directly actionable for LTA planners. Use real road names and exact numbers from the provided JSON.

Format your response in clean Markdown with these exact 4 short sections:
### 1. Bottleneck Diagnosis
### 2. Recommended Intervention
### 3. Projected Impact & Spillover Verification
### 4. Downstream Watchlist & LTA Next Steps
"""


def _bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return max(0.02, 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a)))


def _node_id(lon: float, lat: float) -> str:
    # ~25m spatial node snap to form clean connected directed road graph
    return f"n_{int(round(lon * 4500.0))}_{int(round(lat * 4500.0))}"


def extract_bbox_graph_and_focal(
    min_lng: float,
    min_lat: float,
    max_lng: float,
    max_lat: float,
    snapshot_id: str | None = None,
) -> tuple[RoadGraph, str, dict[str, Any]]:
    """
    Extracts the directed road sub-graph from DuckDB Spatial covering the user's bounding box
    plus a ~400m downstream buffer, and selects the most congested focal edge inside the box.
    """
    buffer_deg = 0.0036  # ~400m in Singapore

    with db_lock():
        conn = get_connection()
        if not snapshot_id:
            latest = conn.execute(
                """
                SELECT snapshot_id, captured_at
                FROM traffic_snapshots
                ORDER BY captured_at DESC
                LIMIT 1
                """
            ).fetchone()
            if not latest:
                raise ValueError("No traffic snapshots available in DuckDB yet.")
            snapshot_id = latest[0]
            captured_at = latest[1].isoformat() if hasattr(latest[1], "isoformat") else str(latest[1])
        else:
            row = conn.execute(
                "SELECT captured_at FROM traffic_snapshots WHERE snapshot_id = ?",
                [snapshot_id],
            ).fetchone()
            captured_at = row[0].isoformat() if row and hasattr(row[0], "isoformat") else ""

        rows = conn.execute(
            """
            SELECT
                link_id,
                road_name,
                road_category,
                lanes,
                max_speed_kmh,
                min_speed_kmh,
                max_band_speed_kmh,
                avg_speed_kmh,
                speed_band,
                density_veh_km,
                congestion_score,
                ST_X(ST_StartPoint(geom)) AS start_lon,
                ST_Y(ST_StartPoint(geom)) AS start_lat,
                ST_X(ST_EndPoint(geom)) AS end_lon,
                ST_Y(ST_EndPoint(geom)) AS end_lat,
                ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?)) AS in_user_box
            FROM road_segments
            WHERE snapshot_id = ?
              AND ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
            LIMIT 450
            """,
            [
                min_lng,
                min_lat,
                max_lng,
                max_lat,
                snapshot_id,
                min_lng - buffer_deg,
                min_lat - buffer_deg,
                max_lng + buffer_deg,
                max_lat + buffer_deg,
            ],
        ).fetchall()

    if not rows:
        raise ValueError("No road segments found inside the selected bounding box.")

    edges: list[RoadEdge] = []
    in_box_candidates: list[tuple[float, str]] = []
    pair_lookup: dict[tuple[str, str], str] = {}
    out_degree: dict[str, int] = {}
    road_summaries: list[dict[str, Any]] = []

    for r in rows:
        link_id = str(r[0])
        road_name = str(r[1])
        road_cat = str(r[2])
        lanes = max(1, int(r[3]))
        v_free = max(30.0, float(r[4]))
        min_sp = max(1.0, float(r[5]))
        max_sp = max(min_sp + 1.0, float(r[6]))
        avg_sp = max(1.0, float(r[7]))
        congestion = float(r[10])
        s_lon, s_lat, e_lon, e_lat = float(r[11]), float(r[12]), float(r[13]), float(r[14])
        in_box = bool(r[15])

        u = _node_id(s_lon, s_lat)
        v = _node_id(e_lon, e_lat)
        if u == v:
            continue

        length_km = _haversine_km(s_lat, s_lon, e_lat, e_lon)
        bearing = _bearing_deg(s_lat, s_lon, e_lat, e_lon)

        edge = RoadEdge(
            edge_id=link_id,
            u=u,
            v=v,
            link_id=link_id,
            road_name=road_name,
            road_category=road_cat,
            length_km=round(length_km, 4),
            lanes=lanes,
            v_free=v_free,
            min_speed_kmh=min_sp,
            max_band_speed_kmh=max_sp,
            avg_speed_kmh=avg_sp,
            bearing_deg=round(bearing, 1),
        )
        edges.append(edge)
        pair_lookup[(u, v)] = link_id
        out_degree[u] = out_degree.get(u, 0) + 1

        if in_box:
            in_box_candidates.append((congestion, link_id))
            road_summaries.append(
                {
                    "road_name": road_name,
                    "category": road_cat,
                    "lanes": lanes,
                    "avg_speed_kmh": avg_sp,
                    "max_speed_kmh": v_free,
                    "density_veh_km": float(r[9]),
                    "congestion_score": congestion,
                }
            )

    if not edges or not in_box_candidates:
        raise ValueError("No valid directed road segments found inside the selected bounding box.")

    # Wire opposing_edge_id for bidirectional roads (enables TIDAL_REVERSIBLE_LANE checks)
    for edge in edges:
        opp_id = pair_lookup.get((edge.v, edge.u))
        if opp_id and opp_id != edge.edge_id:
            edge.opposing_edge_id = opp_id

    # Prefer the most congested edge inside the user's box that actually has downstream branches
    edges_by_id = {e.edge_id: e for e in edges}
    in_box_candidates.sort(
        key=lambda item: (
            1 if out_degree.get(edges_by_id[item[1]].v, 0) > 0 else 0,
            item[0],
        ),
        reverse=True,
    )
    focal_edge_id = in_box_candidates[0][1]

    # Top unique congested roads inside the drawn box for Gemini context
    road_summaries.sort(key=lambda x: x["congestion_score"], reverse=True)
    seen_names: set[str] = set()
    top_roads: list[dict[str, Any]] = []
    for item in road_summaries:
        if item["road_name"] not in seen_names:
            seen_names.add(item["road_name"])
            top_roads.append(item)
        if len(top_roads) >= 8:
            break

    area_context = {
        "bbox": [round(min_lng, 5), round(min_lat, 5), round(max_lng, 5), round(max_lat, 5)],
        "snapshot_captured_at_sgt": captured_at,
        "segments_in_box": len(in_box_candidates),
        "segments_with_400m_buffer": len(edges),
        "top_congested_roads_in_box": top_roads,
    }

    return RoadGraph(edges=edges), focal_edge_id, area_context


def generate_gemini_advisory(
    report: RedesignReport,
    area_context: dict[str, Any],
) -> tuple[str, str]:
    """
    Calls Gemini with our LTA Traffic Engineering system prompt + mathematical RedesignReport.
    Returns (advisory_markdown, model_used).
    """
    api_key = get_gemini_api_key()
    payload = {
        "area_context": area_context,
        "math_engine_report": report.gemini_context,
    }

    if not api_key:
        fallback = _build_fallback_advisory(report, area_context)
        return fallback, "math-only-fallback"

    client = genai.Client(api_key=api_key)
    user_prompt = (
        "Analyze the following Singapore bounding-box traffic data and mathematical redesign "
        "verification report, and provide your structured LTA advisory:\n\n"
        f"```json\n{json.dumps(payload, indent=2)}\n```"
    )

    candidate_models = ["gemini-4-hydrogen", "gemini-flash-latest", "gemini-2.5-flash"]
    last_exc: Exception | None = None
    for model_name in candidate_models:
        try:
            response = client.models.generate_content(
                model=model_name,
                contents=user_prompt,
                config=types.GenerateContentConfig(
                    system_instruction=LTA_SYSTEM_PROMPT,
                    temperature=0.3,
                ),
            )
            text = (response.text or "").strip()
            if text:
                return text, model_name
        except Exception as exc:
            last_exc = exc
            continue

    fallback = _build_fallback_advisory(report, area_context)
    return f"{fallback}\n\n*(Gemini API fallback triggered: {last_exc})*", "math-only-fallback"


def _build_fallback_advisory(report: RedesignReport, area_context: dict[str, Any]) -> str:
    rec = report.recommended_candidate
    if report.escalated or rec is None:
        return (
            f"### 1. Bottleneck Diagnosis\n"
            f"Focal corridor **{report.focal_road_name}** ({area_context['segments_in_box']} segments analyzed) "
            f"is congested with saturated downstream arms.\n\n"
            f"### 2. Recommended Intervention\n"
            f"**{report.recommended_action.value}** — {report.escalation_reason}\n"
        )
    return (
        f"### 1. Bottleneck Diagnosis\n"
        f"Focal road **{report.focal_road_name}** is operating at V/C `{rec.focal_vc_before:.2f}` "
        f"({rec.focal_speed_before_kmh:.1f} km/h).\n\n"
        f"### 2. Recommended Intervention\n"
        f"**{rec.action.value}**: {rec.description}\n\n"
        f"### 3. Projected Impact & Spillover Verification\n"
        f"- Projected Speed Gain: **+{rec.focal_speed_gain_pct:.1f}%** (90% CI: {rec.focal_speed_gain_ci90[0]:.1f}% to {rec.focal_speed_gain_ci90[1]:.1f}%)\n"
        f"- Spillover-Safe Probability: **{rec.spillover_safe_prob * 100:.0f}%** (p95 downstream V/C: `{rec.p95_max_downstream_vc:.2f}`)\n"
    )


def analyze_bounding_box(
    min_lng: float,
    min_lat: float,
    max_lng: float,
    max_lat: float,
    snapshot_id: str | None = None,
) -> dict[str, Any]:
    graph, focal_edge_id, area_context = extract_bbox_graph_and_focal(
        min_lng=min_lng,
        min_lat=min_lat,
        max_lng=max_lng,
        max_lat=max_lat,
        snapshot_id=snapshot_id,
    )
    report = evaluate_focal_redesign(graph, focal_edge_id)
    advisory_md, model_used = generate_gemini_advisory(report, area_context)

    return {
        "area_context": area_context,
        "math_report": report.model_dump(),
        "advisory_markdown": advisory_md,
        "model_used": model_used,
    }
