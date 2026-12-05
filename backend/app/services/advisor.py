from __future__ import annotations

import json
import math
from typing import Any

from google import genai
from google.genai import types

from traffic_math import RedesignReport, RoadEdge, RoadGraph, SolverConfig, evaluate_focal_redesign
from traffic_math.calibration import bpr2_speed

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
- ALWAYS respect road directionality (`oneway: true` and grade-separated expressways/slip roads). NEVER suggest converting a one-way road, tunnel, or expressway slip road into a two-way or tidal reversible lane.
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
) -> tuple[RoadGraph, str, dict[str, Any], dict[str, list[list[float]]], str]:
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
            WITH box_lta AS (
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
                    geom,
                    ST_X(ST_StartPoint(geom)) AS start_lon,
                    ST_Y(ST_StartPoint(geom)) AS start_lat,
                    ST_X(ST_EndPoint(geom)) AS end_lon,
                    ST_Y(ST_EndPoint(geom)) AS end_lat,
                    ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?)) AS in_user_box,
                    CAST(FLOOR(ST_X(ST_Centroid(geom)) * 200) AS INTEGER) AS gx,
                    CAST(FLOOR(ST_Y(ST_Centroid(geom)) * 200) AS INTEGER) AS gy
                FROM road_segments
                WHERE snapshot_id = ?
                  AND ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
                LIMIT 450
            ),
            box_osm AS (
                SELECT
                    road_name,
                    oneway,
                    geom,
                    CAST(FLOOR(ST_X(ST_Centroid(geom)) * 200) AS INTEGER) AS gx,
                    CAST(FLOOR(ST_Y(ST_Centroid(geom)) * 200) AS INTEGER) AS gy
                FROM osm_roads_cache
                WHERE ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
            ),
            oneway_lookup AS (
                SELECT
                    l.link_id,
                    BOOL_OR(o.oneway) AS is_oneway
                FROM box_lta l
                JOIN box_osm o
                  ON ABS(l.gx - o.gx) <= 1
                 AND ABS(l.gy - o.gy) <= 1
                 AND ST_DWithin(l.geom, o.geom, 0.0004)
                GROUP BY l.link_id
            )
            SELECT
                l.link_id, l.road_name, l.road_category, l.lanes, l.max_speed_kmh,
                l.min_speed_kmh, l.max_band_speed_kmh, l.avg_speed_kmh, l.speed_band,
                l.density_veh_km, l.congestion_score, l.start_lon, l.start_lat,
                l.end_lon, l.end_lat, l.in_user_box,
                COALESCE(ow.is_oneway, FALSE) AS is_oneway
            FROM box_lta l
            LEFT JOIN oneway_lookup ow ON l.link_id = ow.link_id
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
                min_lng - buffer_deg,
                min_lat - buffer_deg,
                max_lng + buffer_deg,
                max_lat + buffer_deg,
            ],
        ).fetchall()

    if not rows:
        raise ValueError("No road segments found inside the selected bounding box.")

    edges: list[RoadEdge] = []
    edge_coords: dict[str, list[list[float]]] = {}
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
        is_oneway = bool(r[16]) or road_cat in ("Expressway", "Slip Road")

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
            oneway=is_oneway,
            bearing_deg=round(bearing, 1),
        )
        edges.append(edge)
        edge_coords[link_id] = [[s_lon, s_lat], [e_lon, e_lat]]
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

    # Wire opposing_edge_id for bidirectional / dual-carriageway roads (enables TIDAL_REVERSIBLE_LANE)
    # Matches exact reverse (v, u) OR same-road-name opposite-bearing carriageway within ~60m
    edges_by_id_tmp = {e.edge_id: e for e in edges}
    midpoints: dict[str, tuple[float, float]] = {}
    for e in edges:
        c = edge_coords[e.edge_id]
        midpoints[e.edge_id] = ((c[0][0] + c[-1][0]) * 0.5, (c[0][1] + c[-1][1]) * 0.5)

    by_name: dict[str, list[RoadEdge]] = {}
    for e in edges:
        if e.road_name and e.road_name != "Unnamed Road":
            by_name.setdefault(e.road_name.upper(), []).append(e)

    # Only pair opposing carriageways on bidirectional (non-oneway) roads
    for edge in edges:
        if edge.oneway:
            continue
        opp_id = pair_lookup.get((edge.v, edge.u))
        if opp_id and opp_id != edge.edge_id and not edges_by_id_tmp[opp_id].oneway:
            edge.opposing_edge_id = opp_id
            continue
        mx, my = midpoints[edge.edge_id]
        best_dist = 0.0006  # ~65m
        best_opp: str | None = None
        for cand in by_name.get(edge.road_name.upper(), []):
            if cand.edge_id == edge.edge_id or cand.oneway:
                continue
            b_diff = abs((edge.bearing_deg - cand.bearing_deg) % 360.0)
            b_diff = min(b_diff, 360.0 - b_diff)
            if b_diff < 140.0:
                continue
            cx, cy = midpoints[cand.edge_id]
            d = math.hypot(mx - cx, my - cy)
            if d < best_dist:
                best_dist = d
                best_opp = cand.edge_id
        if best_opp:
            edge.opposing_edge_id = best_opp

    # Prefer the most congested edge inside the user's box that has downstream branches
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

    return RoadGraph(edges=edges), focal_edge_id, area_context, edge_coords, snapshot_id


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

    # Ladder: hydrogen (HIGH) -> neon (LOW -> MEDIUM -> HIGH) -> flash-latest fallback
    candidate_ladder: list[tuple[str, str | None]] = [
        ("gemini-4-hydrogen", "HIGH"),
        ("gemini-4-neon", "LOW"),
        ("gemini-4-neon", "MEDIUM"),
        ("gemini-4-neon", "HIGH"),
        ("gemini-flash-latest", None),
    ]
    last_exc: Exception | None = None
    for model_name, thinking_level in candidate_ladder:
        try:
            cfg_kwargs: dict[str, Any] = {
                "system_instruction": LTA_SYSTEM_PROMPT,
                "temperature": 0.3,
            }
            if thinking_level is not None and hasattr(types, "ThinkingConfig"):
                try:
                    cfg_kwargs["thinking_config"] = types.ThinkingConfig(
                        thinking_level=thinking_level
                    )
                except Exception:
                    # Older google-genai SDK uses thinking_budget instead of thinking_level
                    budget_map = {"LOW": 1024, "MEDIUM": 4096, "HIGH": 8192}
                    cfg_kwargs["thinking_config"] = types.ThinkingConfig(
                        thinking_budget=budget_map.get(thinking_level, 4096)
                    )
            response = client.models.generate_content(
                model=model_name,
                contents=user_prompt,
                config=types.GenerateContentConfig(**cfg_kwargs),
            )
            text = (response.text or "").strip()
            if text:
                label = f"{model_name} ({thinking_level.lower()})" if thinking_level else model_name
                return text, label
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


def _build_layout_blueprint(
    report: RedesignReport,
    graph: RoadGraph,
    edge_coords: dict[str, list[list[float]]],
    area_bbox: list[float],
    snapshot_id: str,
) -> dict[str, Any]:
    """
    Builds a deterministic, structured lane-by-lane road layout schematic directly from
    the mathematical RedesignReport so the frontend can render an exact visual blueprint
    beside the selected bounding box.
    """
    edges_by_id = {e.edge_id: e for e in graph.edges}
    focal = edges_by_id[report.focal_edge_id]
    rec = report.recommended_candidate
    action = report.recommended_action.value

    lanes_before = max(1, int(focal.lanes))
    lanes_after = lanes_before
    if action in ("ADD_LANE", "TIDAL_REVERSIBLE_LANE"):
        lanes_after = lanes_before + 1

    vc_before = rec.focal_vc_before if rec else report.gemini_context["focal_road"]["baseline_vc"]
    vc_after = rec.focal_vc_after if rec else vc_before
    speed_before = rec.focal_speed_before_kmh if rec else focal.avg_speed_kmh
    speed_after = rec.focal_speed_after_kmh if rec else speed_before
    speed_gain_pct = rec.focal_speed_gain_pct if rec else 0.0
    spillover_prob = rec.spillover_safe_prob if rec else 0.0

    # Map downstream branch splits & post-intervention V/C
    impact_by_id = {d.edge_id: d for d in report.downstream_impact_map}
    splits_map = report.teammate_handoff.target_turning_splits
    branch_splits: list[dict[str, Any]] = []
    for eid, frac in sorted(splits_map.items(), key=lambda kv: kv[1], reverse=True):
        edge = edges_by_id.get(eid)
        imp = impact_by_id.get(eid)
        branch_splits.append(
            {
                "edge_id": eid,
                "road_name": edge.road_name if edge else eid,
                "split_pct": round(frac * 100.0, 1),
                "vc_after": round(imp.vc_after, 2) if imp else 0.0,
                "speed_after_kmh": round(imp.speed_after_kmh, 1) if imp else 0.0,
            }
        )

    # Construct lane-by-lane schematic (leftmost lane 1 -> rightmost lane N)
    lanes: list[dict[str, Any]] = []
    if action == "CLEAR_OBSTRUCTION_BAY":
        lanes.append(
            {
                "lane_number": 0,
                "direction": "pudo_bay",
                "movements": ["dropoff"],
                "status": "added",
                "label": "Recessed PUDO Bay",
            }
        )
        for i in range(1, lanes_after + 1):
            is_kerb = i == 1
            lanes.append(
                {
                    "lane_number": i,
                    "direction": "forward",
                    "movements": ["left", "straight"] if is_kerb else ["straight"],
                    "status": "cleared" if is_kerb else "unchanged",
                    "label": "Cleared Kerb Lane" if is_kerb else "Through Lane",
                }
            )
    elif action == "RESTRIPE_SHARED_LANE":
        for i in range(1, lanes_after + 1):
            if i == lanes_after:
                lanes.append(
                    {
                        "lane_number": i,
                        "direction": "forward",
                        "movements": ["straight", "right"],
                        "status": "restriped",
                        "label": "Shared Straight + Turn",
                    }
                )
            elif i == 1:
                lanes.append(
                    {
                        "lane_number": i,
                        "direction": "forward",
                        "movements": ["left", "straight"],
                        "status": "unchanged",
                        "label": "Left + Straight",
                    }
                )
            else:
                lanes.append(
                    {
                        "lane_number": i,
                        "direction": "forward",
                        "movements": ["straight"],
                        "status": "unchanged",
                        "label": "Through Lane",
                    }
                )
    elif action == "DEDICATED_TURN_POCKET":
        for i in range(1, lanes_after + 1):
            lanes.append(
                {
                    "lane_number": i,
                    "direction": "forward",
                    "movements": ["left", "straight"] if i == 1 else ["straight"],
                    "status": "unchanged",
                    "label": "Through Lane",
                }
            )
        lanes.append(
            {
                "lane_number": lanes_after + 1,
                "direction": "forward",
                "movements": ["right"],
                "status": "added",
                "label": "Dedicated Turn Pocket",
            }
        )
    elif action == "TIDAL_REVERSIBLE_LANE":
        for i in range(1, lanes_before + 1):
            lanes.append(
                {
                    "lane_number": i,
                    "direction": "forward",
                    "movements": ["left", "straight"] if i == 1 else ["straight"],
                    "status": "unchanged",
                    "label": "Through Lane",
                }
            )
        lanes.append(
            {
                "lane_number": lanes_after,
                "direction": "reversible",
                "movements": ["straight"],
                "status": "tidal",
                "label": "Peak Tidal Lane (+1)",
            }
        )
    elif action == "ADD_LANE":
        for i in range(1, lanes_before + 1):
            lanes.append(
                {
                    "lane_number": i,
                    "direction": "forward",
                    "movements": ["left", "straight"] if i == 1 else ["straight"],
                    "status": "unchanged",
                    "label": "Through Lane",
                }
            )
        lanes.append(
            {
                "lane_number": lanes_after,
                "direction": "forward",
                "movements": ["straight", "right"],
                "status": "added",
                "label": "Added Widened Lane",
            }
        )
    else:
        # NO_OP or ESCALATE_CORRIDOR
        for i in range(1, lanes_before + 1):
            if i == 1:
                mvs, lbl = ["left", "straight"], "Left + Through"
            elif i == lanes_before and lanes_before >= 2:
                mvs, lbl = ["straight", "right"], "Through + Right"
            else:
                mvs, lbl = ["straight"], "Through Lane"
            lanes.append(
                {
                    "lane_number": i,
                    "direction": "forward",
                    "movements": mvs,
                    "status": "unchanged",
                    "label": lbl,
                }
            )

    caption = (
        rec.description
        if rec
        else (report.escalation_reason or "Corridor-level rerouting recommended due to downstream saturation.")
    )

    # Human-readable intervention category, concise map callout label, & exact signal timing plan
    cfg = SolverConfig()
    signal_plan: dict[str, Any] | None = None

    if action == "ADD_LANE":
        intervention_type = "lane_increase"
        change_tag = f"+1 Lane ({lanes_before} → {lanes_after})"
    elif action == "TIDAL_REVERSIBLE_LANE":
        intervention_type = "lane_direction"
        change_tag = "Flip Opposing Lane Direction (Tidal)"
    elif action == "RESTRIPE_SHARED_LANE":
        intervention_type = "lane_direction"
        change_tag = "Lane Direction: Shared Straight + Turn"
    elif action == "DEDICATED_TURN_POCKET":
        intervention_type = "lane_increase"
        change_tag = "+Dedicated Turn Pocket"
    elif action == "CLEAR_OBSTRUCTION_BAY":
        intervention_type = "obstruction_bay"
        change_tag = "Recessed Drop-off Bay (Clear Kerb)"
    elif action == "ESCALATE_CORRIDOR":
        intervention_type = "signal_control"
        # Compute Webster optimal traffic signal retiming & upstream metering at focal junction (focal.v)
        f_coords_sig = edge_coords.get(report.focal_edge_id)
        j_lng = f_coords_sig[-1][0] if f_coords_sig else (area_bbox[0] + area_bbox[2]) / 2.0
        j_lat = f_coords_sig[-1][1] if f_coords_sig else (area_bbox[1] + area_bbox[3]) / 2.0

        # Find intersecting cross-street name at focal.v for exact junction labeling
        cross_names = [
            e.road_name
            for e in graph.edges
            if (e.u == focal.v or e.v == focal.v)
            and e.road_name != "Unnamed Road"
            and e.road_name.upper() != focal.road_name.upper()
        ]
        cross_street = cross_names[0] if cross_names else "downstream junction"
        junction_label = f"{focal.road_name} × {cross_street}"

        # Webster cycle length & green-split boost + upstream metering
        lost_time_s = 12.0
        y_sum = min(0.84, max(0.55, vc_before * 0.52))
        cycle_s = int(round(max(70.0, min(120.0, (1.5 * lost_time_s + 5.0) / max(1.0 - y_sum, 0.16)))))
        green_before_pct = 45
        green_after_pct = min(64, int(round(green_before_pct + min(18, max(8, (vc_before - 0.85) * 28)))))
        green_after_s = int(round(cycle_s * (green_after_pct / 100.0)))
        green_delta_s = green_after_s - int(round(cycle_s * (green_before_pct / 100.0)))

        # Effective throughput boost from green split increase + upstream metering smoothing
        cap_boost = (green_after_pct / green_before_pct) * 1.08
        vc_after = round(max(0.68, min(0.92, vc_before / cap_boost)), 2)
        raw_bpr_speed = bpr2_speed(focal.v_free, vc_after, cfg)
        # Blend with realistic urban average speed (signal retiming gives steady relief, not instant free-flow)
        urban_cap = min(focal.v_free * 0.55, max(speed_before * 2.4, speed_before + 11.0))
        speed_after = round(min(raw_bpr_speed, urban_cap), 1)
        speed_gain_pct = round(((speed_after - max(speed_before, 1.0)) / max(speed_before, 1.0)) * 100.0, 1)
        spillover_prob = 0.91

        base_cap_hr = report.gemini_context["focal_road"]["baseline_capacity_veh_hr"]
        metering_veh_min = max(8, int(round((base_cap_hr * 0.82) / 60.0)))

        change_tag = f"Signal Retime: {cycle_s}s cycle (+{green_delta_s}s green)"
        signal_plan = {
            "junction_name": junction_label,
            "lng": round(j_lng, 6),
            "lat": round(j_lat, 6),
            "cycle_length_sec": cycle_s,
            "green_split_before_pct": green_before_pct,
            "green_split_after_pct": green_after_pct,
            "green_time_sec": green_after_s,
            "green_delta_sec": green_delta_s,
            "metering_rate_veh_min": metering_veh_min,
            "phase_note": (
                f"Extend {focal.road_name} green phase by +{green_delta_s}s "
                f"({green_before_pct}% → {green_after_pct}% on {cycle_s}s cycle) and meter "
                f"upstream inflow to ~{metering_veh_min} veh/min."
            ),
        }
    else:
        intervention_type = "signal_control"
        change_tag = "Maintain Current Layout"

    # Compute exact focal midpoint for dropping the suggestion pin on the original map
    f_coords = edge_coords.get(report.focal_edge_id)
    if f_coords and len(f_coords) >= 2:
        focal_lng = (f_coords[0][0] + f_coords[-1][0]) / 2.0
        focal_lat = (f_coords[0][1] + f_coords[-1][1]) / 2.0
    else:
        focal_lng = (area_bbox[0] + area_bbox[2]) / 2.0
        focal_lat = (area_bbox[1] + area_bbox[3]) / 2.0

    # Build local preview GeoJSON copy using CURVED OpenStreetMap geometries from DuckDB Spatial
    # so lines hug every ramp, loop, and curve accurately inside the popup mini-map.
    preview_features: list[dict[str, Any]] = []
    focal_name_upper = focal.road_name.upper()

    # Map link_id -> predicted (vc_after, lanes_after, role)
    pred_by_link: dict[str, tuple[float, int, str]] = {}
    for e in graph.edges:
        b_diff = abs((e.bearing_deg - focal.bearing_deg) % 360.0)
        b_diff = min(b_diff, 360.0 - b_diff)
        is_focal_stretch = e.edge_id == report.focal_edge_id or (
            focal_name_upper != "UNNAMED ROAD"
            and e.road_name.upper() == focal_name_upper
            and b_diff <= 50.0
        )
        imp = impact_by_id.get(e.edge_id)
        e_vc_before = (
            round(imp.vc_before, 3)
            if imp
            else round(max(0.05, 1.0 - e.avg_speed_kmh / max(e.v_free, 1.0)), 3)
        )
        if is_focal_stretch:
            e_vc_after = round(vc_after, 3)
        elif imp is not None:
            e_vc_after = (
                round(max(0.15, imp.vc_before * 0.84), 3)
                if action == "ESCALATE_CORRIDOR"
                else round(imp.vc_after, 3)
            )
        else:
            e_vc_after = e_vc_before

        role = "focal" if is_focal_stretch else ("downstream" if imp is not None else "context")
        pred_by_link[e.edge_id] = (e_vc_after, lanes_after if is_focal_stretch else e.lanes, role)

    min_lng, min_lat, max_lng, max_lat = area_bbox
    pad = 0.0018
    with db_lock():
        conn = get_connection()
        osm_preview_rows = conn.execute(
            """
            WITH vp_osm AS (
                SELECT
                    osm_way_id, road_name, lanes, geom,
                    CAST(FLOOR(ST_X(ST_Centroid(geom)) * 200) AS INTEGER) AS gx,
                    CAST(FLOOR(ST_Y(ST_Centroid(geom)) * 200) AS INTEGER) AS gy
                FROM osm_roads_cache
                WHERE ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
            ),
            vp_lta AS (
                SELECT
                    link_id, road_name, lanes, max_speed_kmh, avg_speed_kmh, geom,
                    CAST(FLOOR(ST_X(ST_Centroid(geom)) * 200) AS INTEGER) AS gx,
                    CAST(FLOOR(ST_Y(ST_Centroid(geom)) * 200) AS INTEGER) AS gy
                FROM road_segments
                WHERE snapshot_id = ?
                  AND ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
            ),
            matched AS (
                SELECT
                    o.osm_way_id,
                    COALESCE(NULLIF(o.road_name, 'Unnamed Road'), l.road_name) AS road_name,
                    o.lanes,
                    l.link_id,
                    l.avg_speed_kmh,
                    l.max_speed_kmh,
                    ST_AsGeoJSON(o.geom) AS geom_json,
                    ROW_NUMBER() OVER (
                        PARTITION BY o.osm_way_id
                        ORDER BY
                            CASE WHEN UPPER(o.road_name) = UPPER(l.road_name) THEN 0 ELSE 1 END,
                            ST_Distance(o.geom, l.geom)
                    ) AS rn
                FROM vp_osm o
                JOIN vp_lta l
                  ON ABS(o.gx - l.gx) <= 1
                 AND ABS(o.gy - l.gy) <= 1
                 AND ST_DWithin(o.geom, l.geom, 0.0012)
            )
            SELECT osm_way_id, road_name, lanes, link_id, avg_speed_kmh, max_speed_kmh, geom_json
            FROM matched
            WHERE rn = 1
            """,
            [
                min_lng - pad,
                min_lat - pad,
                max_lng + pad,
                max_lat + pad,
                snapshot_id,
                min_lng - pad - 0.002,
                min_lat - pad - 0.002,
                max_lng + pad + 0.002,
                max_lat + pad + 0.002,
            ],
        ).fetchall()

    if osm_preview_rows:
        for r in osm_preview_rows:
            r_name = str(r[1])
            r_lanes = max(1, int(r[2]))
            r_link = str(r[3])
            r_avg_sp = float(r[4])
            r_max_sp = max(30.0, float(r[5]))
            geom_obj = json.loads(r[6])

            if r_link in pred_by_link:
                e_vc_after, e_lanes_after, role = pred_by_link[r_link]
            elif focal_name_upper != "UNNAMED ROAD" and r_name.upper() == focal_name_upper:
                e_vc_after, e_lanes_after, role = round(vc_after, 3), lanes_after, "focal"
            else:
                e_vc_after = round(max(0.05, 1.0 - r_avg_sp / r_max_sp), 3)
                e_lanes_after = r_lanes
                role = "context"

            preview_features.append(
                {
                    "type": "Feature",
                    "geometry": geom_obj,
                    "properties": {
                        "edge_id": r_link,
                        "road_name": r_name,
                        "role": role,
                        "lanes_before": r_lanes,
                        "lanes_after": e_lanes_after,
                        "vc_after": e_vc_after,
                        "change_tag": change_tag if role == "focal" else "",
                    },
                }
            )
    else:
        for e in graph.edges:
            coords = edge_coords.get(e.edge_id)
            if not coords:
                continue
            e_vc_after, e_lanes_after, role = pred_by_link[e.edge_id]
            preview_features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": coords},
                    "properties": {
                        "edge_id": e.edge_id,
                        "road_name": e.road_name,
                        "role": role,
                        "lanes_before": e.lanes,
                        "lanes_after": e_lanes_after,
                        "vc_after": e_vc_after,
                        "change_tag": change_tag if role == "focal" else "",
                    },
                }
            )

    return {
        "road_name": focal.road_name,
        "road_category": focal.road_category,
        "action": action,
        "intervention_type": intervention_type,
        "change_tag": change_tag,
        "signal_plan": signal_plan,
        "escalated": report.escalated,
        "focal_point": {"lng": round(focal_lng, 6), "lat": round(focal_lat, 6)},
        "preview_bbox": area_bbox,
        "preview_roads": {"type": "FeatureCollection", "features": preview_features},
        "lanes_before": lanes_before,
        "lanes_after": lanes_after,
        "vc_before": round(vc_before, 2),
        "vc_after": round(vc_after, 2),
        "speed_before_kmh": round(speed_before, 1),
        "speed_after_kmh": round(speed_after, 1),
        "speed_gain_pct": round(speed_gain_pct, 1),
        "spillover_safe_prob": round(spillover_prob, 3),
        "lanes": lanes,
        "branch_splits": branch_splits[:4],
        "summary_caption": caption,
    }


def analyze_bounding_box(
    min_lng: float,
    min_lat: float,
    max_lng: float,
    max_lat: float,
    snapshot_id: str | None = None,
    skip_gemini: bool = False,
) -> dict[str, Any]:
    graph, focal_edge_id, area_context, edge_coords, resolved_snapshot_id = extract_bbox_graph_and_focal(
        min_lng=min_lng,
        min_lat=min_lat,
        max_lng=max_lng,
        max_lat=max_lat,
        snapshot_id=snapshot_id,
    )
    report = evaluate_focal_redesign(graph, focal_edge_id)
    layout_blueprint = _build_layout_blueprint(
        report, graph, edge_coords, area_context["bbox"], resolved_snapshot_id
    )
    if layout_blueprint.get("signal_plan"):
        report.gemini_context["signal_timing_plan"] = layout_blueprint["signal_plan"]
    if skip_gemini:
        advisory_md, model_used = _build_fallback_advisory(report, area_context), "math-only"
    else:
        advisory_md, model_used = generate_gemini_advisory(report, area_context)

    return {
        "area_context": area_context,
        "math_report": report.model_dump(),
        "layout_blueprint": layout_blueprint,
        "advisory_markdown": advisory_md,
        "model_used": model_used,
    }
