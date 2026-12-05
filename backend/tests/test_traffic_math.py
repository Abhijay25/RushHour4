import math
import time

from traffic_math import ActionType, RoadEdge, RoadGraph, SolverConfig, evaluate_focal_redesign
from traffic_math.calibration import bpr2_speed


def _speed_for_vc(v_free: float, vc: float, cfg: SolverConfig) -> float:
    return bpr2_speed(v_free, vc, cfg)


def test_three_branch_spillover_trap():
    """
    Scenario 1 (Core Acceptance Test):
    Focal link e0 is severely congested (V/C ~ 1.25) with 3 outgoing branches:
      - Branch 1 & 2 are near saturation (V/C ~ 0.82)
      - Branch 3 has moderate spare capacity (V/C ~ 0.55)
    Verify solver rejects aggressive diversion into Branch 1/2 and selects a spillover-safe
    option diverting controlled flow toward Branch 3 so e0 improves while all 3 branches stay safe.
    """
    cfg = SolverConfig()
    v_free = 60.0
    v_e0 = _speed_for_vc(v_free, 1.25, cfg)
    v_b12 = _speed_for_vc(v_free, 0.82, cfg)
    v_b3 = _speed_for_vc(v_free, 0.55, cfg)

    edges = [
        RoadEdge(
            edge_id="e0",
            u="n0",
            v="n1",
            road_name="Orchard Rd",
            road_category="Major Arterial",
            length_km=0.25,
            lanes=3,
            v_free=v_free,
            min_speed_kmh=max(5.0, v_e0 - 2.0),
            max_band_speed_kmh=v_e0 + 2.0,
            avg_speed_kmh=v_e0,
            bearing_deg=90.0,
        ),
        RoadEdge(
            edge_id="b1",
            u="n1",
            v="n2",
            road_name="Paterson Rd",
            road_category="Arterial",
            length_km=0.2,
            lanes=2,
            v_free=v_free,
            min_speed_kmh=v_b12 - 2.0,
            max_band_speed_kmh=v_b12 + 2.0,
            avg_speed_kmh=v_b12,
            bearing_deg=90.0,
        ),
        RoadEdge(
            edge_id="b2",
            u="n1",
            v="n3",
            road_name="Scotts Rd",
            road_category="Arterial",
            length_km=0.2,
            lanes=2,
            v_free=v_free,
            min_speed_kmh=v_b12 - 2.0,
            max_band_speed_kmh=v_b12 + 2.0,
            avg_speed_kmh=v_b12,
            bearing_deg=60.0,
        ),
        RoadEdge(
            edge_id="b3",
            u="n1",
            v="n4",
            road_name="Bideford Rd",
            road_category="Major Arterial",
            length_km=0.25,
            lanes=3,
            v_free=v_free,
            min_speed_kmh=v_b3 - 2.0,
            max_band_speed_kmh=v_b3 + 2.0,
            avg_speed_kmh=v_b3,
            bearing_deg=120.0,
        ),
    ]

    report = evaluate_focal_redesign(RoadGraph(edges=edges), "e0", cfg)
    assert not report.escalated
    assert report.recommended_candidate is not None
    assert report.recommended_candidate.spillover_safe
    assert report.recommended_candidate.p95_max_downstream_vc <= cfg.max_p95_downstream_vc
    assert report.recommended_candidate.focal_vc_reduction > 0.05

    # Restripe targeting saturated b1 or b2 must NOT be chosen over spare-capacity b3
    if report.recommended_action == ActionType.RESTRIPE_SHARED_LANE:
        assert report.recommended_candidate.target_edge_id == "b3"


def test_all_branches_saturated_escalation():
    """
    Scenario 2:
    All outgoing branches have V/C > 0.92. Verify solver does NOT recommend ADD_LANE
    or RESTRIPE_SHARED_LANE into saturated exits, and instead recommends DEDICATED_TURN_POCKET
    (if turn-blocking applies) or ESCALATE_CORRIDOR.
    """
    cfg = SolverConfig()
    v_free = 60.0
    v_e0 = _speed_for_vc(v_free, 1.25, cfg)
    v_sat = _speed_for_vc(v_free, 0.96, cfg)

    # Straight-only saturated exits (no turn pocket eligible) -> must ESCALATE_CORRIDOR
    edges = [
        RoadEdge(
            edge_id="e0",
            u="n0",
            v="n1",
            road_name="CTE Southbound",
            road_category="Expressway",
            length_km=0.3,
            lanes=3,
            v_free=v_free,
            min_speed_kmh=max(5.0, v_e0 - 2.0),
            max_band_speed_kmh=v_e0 + 2.0,
            avg_speed_kmh=v_e0,
            bearing_deg=180.0,
        ),
        RoadEdge(
            edge_id="b1",
            u="n1",
            v="n2",
            road_name="CTE Exit A",
            road_category="Arterial",
            length_km=0.25,
            lanes=2,
            v_free=v_free,
            min_speed_kmh=v_sat - 2.0,
            max_band_speed_kmh=v_sat + 2.0,
            avg_speed_kmh=v_sat,
            bearing_deg=175.0,
        ),
        RoadEdge(
            edge_id="b2",
            u="n1",
            v="n3",
            road_name="CTE Exit B",
            road_category="Arterial",
            length_km=0.25,
            lanes=2,
            v_free=v_free,
            min_speed_kmh=v_sat - 2.0,
            max_band_speed_kmh=v_sat + 2.0,
            avg_speed_kmh=v_sat,
            bearing_deg=185.0,
        ),
    ]

    report = evaluate_focal_redesign(RoadGraph(edges=edges), "e0", cfg)
    assert report.recommended_action not in (ActionType.ADD_LANE, ActionType.RESTRIPE_SHARED_LANE)
    assert report.recommended_action in (ActionType.DEDICATED_TURN_POCKET, ActionType.ESCALATE_CORRIDOR)


def test_citizen_report_blocked_lane_prefers_clear_obstruction():
    """
    Scenario 3:
    e0 has 1 of 3 lanes blocked (blocked_lanes = 1.0) from citizen report evidence.
    Verify CLEAR_OBSTRUCTION_BAY beats ADD_LANE on combined objective + intervention cost.
    """
    cfg = SolverConfig()
    v_free = 60.0
    v_e0 = _speed_for_vc(v_free, 1.15, cfg)
    v_b1 = _speed_for_vc(v_free, 0.50, cfg)

    edges = [
        RoadEdge(
            edge_id="e0",
            u="n0",
            v="n1",
            road_name="Victoria St",
            road_category="Major Arterial",
            length_km=0.2,
            lanes=3,
            blocked_lanes=1.0,
            friction_factor=0.82,
            v_free=v_free,
            min_speed_kmh=max(5.0, v_e0 - 2.0),
            max_band_speed_kmh=v_e0 + 2.0,
            avg_speed_kmh=v_e0,
            bearing_deg=0.0,
        ),
        RoadEdge(
            edge_id="b1",
            u="n1",
            v="n2",
            road_name="Victoria St North",
            road_category="Major Arterial",
            length_km=0.25,
            lanes=3,
            v_free=v_free,
            min_speed_kmh=v_b1 - 2.0,
            max_band_speed_kmh=v_b1 + 2.0,
            avg_speed_kmh=v_b1,
            bearing_deg=0.0,
        ),
    ]

    report = evaluate_focal_redesign(RoadGraph(edges=edges), "e0", cfg)
    assert report.recommended_action == ActionType.CLEAR_OBSTRUCTION_BAY
    clear_ev = next(c for c in report.all_candidates if c.action == ActionType.CLEAR_OBSTRUCTION_BAY)
    add_ev = next(c for c in report.all_candidates if c.action == ActionType.ADD_LANE)
    assert clear_ev.objective_value < add_ev.objective_value


def test_performance_benchmark_250_edges_under_300ms():
    """
    Scenario 4:
    Sub-graph with 250 edges and N = 400 Monte Carlo trials completes in < 300ms.
    """
    cfg = SolverConfig(monte_carlo_trials=400, monte_carlo_hops=3)
    v_free = 60.0
    edges: list[RoadEdge] = []

    # Build a 250-edge directed grid/corridor graph with focal edge e0 at center
    for i in range(250):
        u = f"n_{i // 3}"
        v = f"n_{(i // 3) + 1 + (i % 3)}"
        vc = 1.18 if i == 0 else (0.55 + 0.2 * ((i % 5) / 5.0))
        sp = _speed_for_vc(v_free, vc, cfg)
        edges.append(
            RoadEdge(
                edge_id=f"e_{i}",
                u=u,
                v=v,
                road_name=f"Road {i}",
                road_category="Arterial",
                length_km=0.18,
                lanes=3 if i == 0 else 2,
                v_free=v_free,
                min_speed_kmh=max(5.0, sp - 3.0),
                max_band_speed_kmh=sp + 3.0,
                avg_speed_kmh=sp,
                bearing_deg=float((i * 37) % 360),
            )
        )

    t0 = time.perf_counter()
    report = evaluate_focal_redesign(RoadGraph(edges=edges), "e_0", cfg)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert elapsed_ms < 300.0, f"Expected < 300ms, got {elapsed_ms:.1f}ms"
    assert report.runtime_ms < 300.0
    assert math.isfinite(report.all_candidates[0].objective_value)
