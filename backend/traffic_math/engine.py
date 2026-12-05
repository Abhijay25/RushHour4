from __future__ import annotations

import time
from collections import defaultdict
from typing import Any

import numpy as np

from .calibration import (
    ctm_receiving_capacity,
    edge_capacity,
    effective_lanes,
    invert_bpr2_vc,
    solve_ipf_turning_splits,
)
from .models import (
    ActionType,
    CandidateEvaluation,
    DownstreamEdgeImpact,
    RedesignReport,
    RoadEdge,
    RoadGraph,
    SolverConfig,
    TeammateHandoff,
)
from .monte_carlo import run_monte_carlo_verification
from .optimizer import (
    candidate_focal_capacity,
    generate_candidates,
    solve_local_candidate_splits,
)


def evaluate_focal_redesign(
    graph: RoadGraph,
    focal_edge_id: str,
    config: SolverConfig | None = None,
) -> RedesignReport:
    """
    Top-level entry point for RushHour4's Local Road Redesign & Downstream Spillover
    Verification Engine.
    """
    t0 = time.perf_counter()
    cfg = config or SolverConfig()

    edges_by_id: dict[str, RoadEdge] = {e.edge_id: e for e in graph.edges}
    if focal_edge_id not in edges_by_id:
        raise ValueError(f"focal_edge_id '{focal_edge_id}' not found in graph")

    focal = edges_by_id[focal_edge_id]
    incoming_by_node: dict[str, list[RoadEdge]] = defaultdict(list)
    outgoing_by_node: dict[str, list[RoadEdge]] = defaultdict(list)
    for e in graph.edges:
        outgoing_by_node[e.u].append(e)
        incoming_by_node[e.v].append(e)

    # 1. Baseline calibration: capacities, BPR2 inverse V/C, latent demand, CTM headroom
    baseline_cap: dict[str, float] = {}
    baseline_vc: dict[str, float] = {}
    baseline_demand: dict[str, float] = {}
    baseline_headroom: dict[str, float] = {}

    for e in graph.edges:
        cap = edge_capacity(
            e.road_category,
            lanes=e.lanes,
            blocked_lanes=e.blocked_lanes,
            friction_factor=e.friction_factor,
        )
        vc = invert_bpr2_vc(e.avg_speed_kmh, e.v_free, cfg)
        l_eff = effective_lanes(e.lanes, e.blocked_lanes)
        _, _, headroom = ctm_receiving_capacity(cap, e.avg_speed_kmh, e.v_free, l_eff, cfg)

        baseline_cap[e.edge_id] = cap
        baseline_vc[e.edge_id] = vc
        baseline_demand[e.edge_id] = vc * cap
        baseline_headroom[e.edge_id] = headroom

    # 2. Baseline turning probabilities via IPF / Furness at all relevant junctions
    ipf_splits: dict[str, dict[str, float]] = {}
    for node, in_edges in incoming_by_node.items():
        out_edges = outgoing_by_node.get(node, [])
        if not out_edges:
            continue
        splits = solve_ipf_turning_splits(
            incoming_edges=in_edges,
            outgoing_edges=out_edges,
            in_demands=[baseline_demand[e.edge_id] for e in in_edges],
            out_demands=[baseline_demand[e.edge_id] for e in out_edges],
            out_capacities=[baseline_cap[e.edge_id] for e in out_edges],
        )
        ipf_splits.update(splits)

    # Direct outgoing branches leaving focal edge (excluding immediate U-turn)
    outgoing_focal = [
        e
        for e in outgoing_by_node.get(focal.v, [])
        if e.edge_id != focal_edge_id and e.v != focal.u
    ]

    if outgoing_focal:
        raw_p0 = np.array(
            [ipf_splits.get(focal_edge_id, {}).get(b.edge_id, 1.0 / len(outgoing_focal)) for b in outgoing_focal],
            dtype=np.float64,
        )
        s0 = float(raw_p0.sum())
        p0 = raw_p0 / s0 if s0 > 1e-9 else np.ones(len(outgoing_focal)) / len(outgoing_focal)
    else:
        p0 = np.array([], dtype=np.float64)

    opposing_edge = (
        edges_by_id.get(focal.opposing_edge_id)
        if focal.opposing_edge_id is not None
        else None
    )

    # 3. Generate Wong & Wong discrete candidates
    candidates = generate_candidates(
        focal=focal,
        outgoing=outgoing_focal,
        baseline_vc=baseline_vc,
        baseline_demand=baseline_demand,
        opposing_edge=opposing_edge,
        cfg=cfg,
    )

    # 4. Optimize local splits + run vectorized Monte Carlo verification for each candidate
    evaluations: list[CandidateEvaluation] = []
    mc_by_idx: dict[int, dict[str, Any]] = {}
    cand_by_idx: dict[int, Any] = {}

    for idx, cand in enumerate(candidates):
        p_opt, obj_val, _, _ = solve_local_candidate_splits(
            focal=focal,
            outgoing=outgoing_focal,
            cand=cand,
            p0=p0,
            baseline_cap=baseline_cap,
            baseline_demand=baseline_demand,
            opposing_edge=opposing_edge,
            cfg=cfg,
        )

        mc = run_monte_carlo_verification(
            focal_edge_id=focal_edge_id,
            cand=cand,
            p_opt=p_opt,
            p0=p0,
            edges_by_id=edges_by_id,
            outgoing_by_node=outgoing_by_node,
            ipf_splits=ipf_splits,
            baseline_cap=baseline_cap,
            cfg=cfg,
        )

        vc_red = round(mc["focal_vc_before"] - mc["focal_vc_after"], 4)
        safe = (
            mc["spillover_safe_prob"] >= cfg.min_spillover_safe_prob
            and mc["p95_max_downstream_vc"] <= cfg.max_p95_downstream_vc
        )

        if cand.action == ActionType.NO_OP:
            reason = "Baseline reference (no physical or operational change)."
        elif not safe:
            reason = (
                f"REJECTED (Spillover risk): safe_prob={mc['spillover_safe_prob']:.2f} "
                f"(need >= {cfg.min_spillover_safe_prob:.2f}), "
                f"p95_ds_vc={mc['p95_max_downstream_vc']:.2f} (need <= {cfg.max_p95_downstream_vc:.2f})."
            )
        elif vc_red < cfg.min_focal_vc_reduction and mc["focal_speed_gain_pct"] < cfg.min_focal_speed_gain_pct:
            reason = (
                f"Safe but insufficient focal relief (dVC={vc_red:.2f}, "
                f"speed_gain={mc['focal_speed_gain_pct']:.1f}%)."
            )
        else:
            reason = (
                f"PASS (Spillover-safe): safe_prob={mc['spillover_safe_prob']:.2f}, "
                f"p95_ds_vc={mc['p95_max_downstream_vc']:.2f}, "
                f"speed_gain=+{mc['focal_speed_gain_pct']:.1f}%."
            )

        target_splits = {
            outgoing_focal[i].edge_id: round(float(p_opt[i]), 4)
            for i in range(len(outgoing_focal))
        }

        ev = CandidateEvaluation(
            action=cand.action,
            target_edge_id=cand.target_edge_id,
            description=cand.description,
            intervention_cost=cand.intervention_cost,
            objective_value=round(obj_val, 4),
            focal_vc_before=mc["focal_vc_before"],
            focal_vc_after=mc["focal_vc_after"],
            focal_vc_reduction=vc_red,
            focal_speed_before_kmh=mc["focal_speed_before_kmh"],
            focal_speed_after_kmh=mc["focal_speed_after_kmh"],
            focal_speed_gain_pct=mc["focal_speed_gain_pct"],
            focal_speed_gain_ci90=mc["focal_speed_gain_ci90"],
            throughput_gain_veh_hr=mc["throughput_gain_veh_hr"],
            throughput_gain_ci90=mc["throughput_gain_ci90"],
            delay_saved_veh_hr=mc["delay_saved_veh_hr"],
            spillover_safe_prob=mc["spillover_safe_prob"],
            p95_max_downstream_vc=mc["p95_max_downstream_vc"],
            spillover_safe=safe,
            pass_fail_reason=reason,
            target_splits=target_splits,
        )
        evaluations.append(ev)
        mc_by_idx[idx] = mc
        cand_by_idx[idx] = cand

    # 5. Final selection & Hard Safety Gate
    eligible_indices = [
        idx
        for idx, ev in enumerate(evaluations)
        if ev.action != ActionType.NO_OP
        and ev.spillover_safe
        and (
            ev.focal_vc_reduction >= cfg.min_focal_vc_reduction
            or ev.focal_speed_gain_pct >= cfg.min_focal_speed_gain_pct
        )
    ]

    escalated = False
    escalation_reason: str | None = None
    chosen_idx: int | None = None

    if eligible_indices:
        chosen_idx = min(eligible_indices, key=lambda i: evaluations[i].objective_value)
        recommended_action = evaluations[chosen_idx].action
        recommended_candidate = evaluations[chosen_idx]
    else:
        # Check if focal road wasn't congested in the first place -> NO_OP
        if baseline_vc[focal_edge_id] <= cfg.tau_safe:
            chosen_idx = 0
            recommended_action = ActionType.NO_OP
            recommended_candidate = evaluations[0]
        else:
            escalated = True
            recommended_action = ActionType.ESCALATE_CORRIDOR
            recommended_candidate = None
            failed_set = sorted(
                {eid for mc in mc_by_idx.values() for eid in mc["failed_downstream_edges"]}
            )
            escalation_reason = (
                "No local redesign passed the multi-hop spillover safety gate "
                f"(downstream saturation / CTM receiving headroom exceeded on: "
                f"{', '.join(failed_set) if failed_set else 'outgoing branches'}). "
                "Escalate to corridor-level rerouting."
            )

    # Build downstream impact map from chosen candidate (or baseline if escalated)
    ref_idx = chosen_idx if chosen_idx is not None else 0
    ref_mc = mc_by_idx[ref_idx]
    downstream_impact_map: list[DownstreamEdgeImpact] = []
    for pos, eid in enumerate(ref_mc["all_ids"]):
        e = edges_by_id[eid]
        downstream_impact_map.append(
            DownstreamEdgeImpact(
                edge_id=eid,
                road_name=e.road_name,
                hop=ref_mc["hop_map"][eid],
                vc_before=round(float(ref_mc["mean_vc_before"][pos]), 3),
                vc_after=round(float(ref_mc["mean_vc_after"][pos]), 3),
                speed_before_kmh=round(float(ref_mc["mean_v_before"][pos]), 1),
                speed_after_kmh=round(float(ref_mc["mean_v_after"][pos]), 1),
                ctm_headroom_veh_hr=round(baseline_headroom[eid], 1),
            )
        )

    # Build teammate handoff payload
    updated_caps = {focal_edge_id: round(baseline_cap[focal_edge_id], 1)}
    if chosen_idx is not None:
        chosen_cand = cand_by_idx[chosen_idx]
        updated_caps[focal_edge_id] = round(candidate_focal_capacity(focal, chosen_cand), 1)
        if (
            chosen_cand.action == ActionType.TIDAL_REVERSIBLE_LANE
            and opposing_edge is not None
            and chosen_cand.opposing_lanes_after is not None
        ):
            updated_caps[opposing_edge.edge_id] = round(
                edge_capacity(
                    opposing_edge.road_category,
                    lanes=chosen_cand.opposing_lanes_after,
                    blocked_lanes=opposing_edge.blocked_lanes,
                    friction_factor=opposing_edge.friction_factor,
                ),
                1,
            )

    final_vc = evaluations[chosen_idx].focal_vc_after if chosen_idx is not None else baseline_vc[focal_edge_id]
    residual_demand = max(0.0, (final_vc - cfg.tau_safe) * updated_caps[focal_edge_id])

    teammate_handoff = TeammateHandoff(
        focal_edge_id=focal_edge_id,
        recommended_action=recommended_action,
        updated_edge_capacities_veh_hr=updated_caps,
        target_turning_splits=(
            evaluations[chosen_idx].target_splits
            if chosen_idx is not None
            else {outgoing_focal[i].edge_id: round(float(p0[i]), 4) for i in range(len(outgoing_focal))}
        ),
        unabsorbed_residual_demand_veh_hr=round(residual_demand, 1),
        failed_downstream_edges=ref_mc["failed_downstream_edges"],
    )

    # Sort all_candidates: spillover-safe first, then lowest objective value
    ranked_candidates = sorted(
        evaluations,
        key=lambda ev: (0 if ev.spillover_safe else 1, ev.objective_value),
    )

    runtime_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    gemini_context = {
        "focal_road": {
            "edge_id": focal.edge_id,
            "road_name": focal.road_name,
            "road_category": focal.road_category,
            "oneway": focal.oneway,
            "lanes": focal.lanes,
            "blocked_lanes": focal.blocked_lanes,
            "v_free_kmh": focal.v_free,
            "avg_speed_kmh": focal.avg_speed_kmh,
            "baseline_vc": round(baseline_vc[focal_edge_id], 3),
            "baseline_capacity_veh_hr": round(baseline_cap[focal_edge_id], 1),
        },
        "recommended_action": recommended_action.value,
        "escalated": escalated,
        "escalation_reason": escalation_reason,
        "recommended_metrics": (
            recommended_candidate.model_dump() if recommended_candidate is not None else None
        ),
        "top_candidates": [c.model_dump() for c in ranked_candidates[:5]],
        "downstream_impacts": [d.model_dump() for d in downstream_impact_map[:10]],
        "methods_cited": [
            "Modified BPR2 Volume-Delay Calibration (alpha=0.5, beta=4, 2*beta=8)",
            "Daganzo Cell Transmission Model (CTM, 1994) Receiving Capacity",
            "IPF / Furness Structural Turning Probability Estimation",
            "Wong & Wong (2003) Lane-Based Local Redesign Formulation",
            "Vectorized 400-Trial Monte Carlo Multi-Hop Probit Spillover Verification",
        ],
    }

    return RedesignReport(
        focal_edge_id=focal_edge_id,
        focal_road_name=focal.road_name,
        recommended_action=recommended_action,
        recommended_candidate=recommended_candidate,
        escalated=escalated,
        escalation_reason=escalation_reason,
        all_candidates=ranked_candidates,
        downstream_impact_map=downstream_impact_map,
        teammate_handoff=teammate_handoff,
        gemini_context=gemini_context,
        runtime_ms=runtime_ms,
    )
