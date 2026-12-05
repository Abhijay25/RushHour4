from __future__ import annotations

from typing import Sequence

import numpy as np
from scipy.optimize import minimize

from .calibration import angle_diff_deg, ctm_receiving_capacity, edge_capacity, effective_lanes
from .models import ActionType, CandidateSpec, RoadEdge, SolverConfig


def generate_candidates(
    focal: RoadEdge,
    outgoing: Sequence[RoadEdge],
    baseline_vc: dict[str, float],
    baseline_demand: dict[str, float],
    opposing_edge: RoadEdge | None,
    cfg: SolverConfig,
) -> list[CandidateSpec]:
    """
    Generates the discrete Wong & Wong (2003) local redesign candidate set A for focal edge e_0.
    """
    candidates: list[CandidateSpec] = [
        CandidateSpec(
            action=ActionType.NO_OP,
            description="Keep existing road layout unchanged (baseline).",
            intervention_cost=0.0,
            focal_lanes_after=float(focal.lanes),
            focal_capacity_multiplier=1.0,
            focal_friction_after=focal.friction_factor,
            allow_split_shift=False,
        )
    ]

    # 2. CLEAR_OBSTRUCTION_BAY
    if focal.blocked_lanes > 0.0 or focal.friction_factor < 0.90:
        candidates.append(
            CandidateSpec(
                action=ActionType.CLEAR_OBSTRUCTION_BAY,
                description=(
                    f"Clear obstruction / add recessed drop-off bay on {focal.road_name} "
                    f"(restoring {focal.blocked_lanes:.1f} blocked lane(s))."
                ),
                intervention_cost=0.05,
                focal_lanes_after=float(focal.lanes),
                focal_capacity_multiplier=1.0,
                focal_friction_after=max(focal.friction_factor, 0.95),
                allow_split_shift=False,
            )
        )

    # 3. RESTRIPE_SHARED_LANE (for each outgoing branch when L_e0 >= 2)
    if focal.lanes >= 2 and len(outgoing) >= 2:
        max_shift = min(0.35, 0.5 / float(focal.lanes))
        for branch in outgoing:
            candidates.append(
                CandidateSpec(
                    action=ActionType.RESTRIPE_SHARED_LANE,
                    target_edge_id=branch.edge_id,
                    description=(
                        f"Re-stripe lane markings on {focal.road_name} to add shared movement "
                        f"toward {branch.road_name} (up to +{int(round(max_shift * 100))}% split)."
                    ),
                    intervention_cost=0.08,
                    focal_lanes_after=float(focal.lanes),
                    focal_capacity_multiplier=1.0,
                    focal_friction_after=min(focal.friction_factor, cfg.weave_friction),
                    allow_split_shift=True,
                    max_target_shift=max_shift,
                )
            )

    # 4. DEDICATED_TURN_POCKET (for turning branches with high demand or downstream V/C > 0.85)
    for branch in outgoing:
        dtheta = angle_diff_deg(focal.bearing_deg, branch.bearing_deg)
        branch_vc = baseline_vc.get(branch.edge_id, 0.5)
        is_turn = dtheta >= 25.0
        if is_turn and (branch_vc > cfg.tau_safe or baseline_demand.get(branch.edge_id, 0.0) > 600.0):
            candidates.append(
                CandidateSpec(
                    action=ActionType.DEDICATED_TURN_POCKET,
                    target_edge_id=branch.edge_id,
                    description=(
                        f"Add dedicated turn pocket on {focal.road_name} for {branch.road_name} "
                        f"(+15% through capacity without pushing extra flow into {branch.road_name})."
                    ),
                    intervention_cost=0.18,
                    focal_lanes_after=float(focal.lanes),
                    focal_capacity_multiplier=cfg.turn_pocket_capacity_boost,
                    focal_friction_after=focal.friction_factor,
                    allow_split_shift=False,
                    protect_target_branch=True,
                )
            )

    # 5. TIDAL_REVERSIBLE_LANE (only on bidirectional roads — never one-way streets or slip roads)
    if (
        not focal.oneway
        and focal.road_category != "Slip Road"
        and opposing_edge is not None
        and not opposing_edge.oneway
        and opposing_edge.lanes >= 2
    ):
        opp_cap_after = edge_capacity(
            opposing_edge.road_category,
            lanes=opposing_edge.lanes - 1,
            blocked_lanes=opposing_edge.blocked_lanes,
            friction_factor=opposing_edge.friction_factor,
        )
        opp_vc_after = baseline_demand.get(opposing_edge.edge_id, 0.0) / max(opp_cap_after, 1.0)
        if opp_vc_after <= cfg.tau_safe:
            candidates.append(
                CandidateSpec(
                    action=ActionType.TIDAL_REVERSIBLE_LANE,
                    target_edge_id=opposing_edge.edge_id,
                    description=(
                        f"Reallocate 1 opposing lane from {opposing_edge.road_name} as a peak-hour "
                        f"tidal lane for {focal.road_name} (opposing V/C stays at {opp_vc_after:.2f})."
                    ),
                    intervention_cost=0.20,
                    focal_lanes_after=float(focal.lanes + 1),
                    focal_capacity_multiplier=1.0,
                    focal_friction_after=focal.friction_factor,
                    opposing_lanes_after=float(opposing_edge.lanes - 1),
                    allow_split_shift=len(outgoing) >= 2,
                    max_target_shift=0.15 if len(outgoing) >= 2 else 0.0,
                )
            )

    # 6. ADD_LANE
    candidates.append(
        CandidateSpec(
            action=ActionType.ADD_LANE,
            description=(
                f"Physically widen / add 1 lane on {focal.road_name} "
                f"({focal.lanes} -> {focal.lanes + 1} lanes)."
            ),
            intervention_cost=0.40,
            focal_lanes_after=float(focal.lanes + 1),
            focal_capacity_multiplier=1.0,
            focal_friction_after=focal.friction_factor,
            allow_split_shift=len(outgoing) >= 2,
            max_target_shift=0.15 if len(outgoing) >= 2 else 0.0,
        )
    )

    return candidates


def candidate_focal_capacity(
    focal: RoadEdge,
    cand: CandidateSpec,
) -> float:
    blocked_after = 0.0 if cand.action == ActionType.CLEAR_OBSTRUCTION_BAY else focal.blocked_lanes
    friction_after = (
        cand.focal_friction_after
        if cand.focal_friction_after is not None
        else focal.friction_factor
    )
    return edge_capacity(
        focal.road_category,
        lanes=cand.focal_lanes_after,
        blocked_lanes=blocked_after,
        friction_factor=friction_after,
        capacity_multiplier=cand.focal_capacity_multiplier,
    )


def solve_local_candidate_splits(
    focal: RoadEdge,
    outgoing: Sequence[RoadEdge],
    cand: CandidateSpec,
    p0: np.ndarray,
    baseline_cap: dict[str, float],
    baseline_demand: dict[str, float],
    opposing_edge: RoadEdge | None,
    cfg: SolverConfig,
) -> tuple[np.ndarray, float, float, float]:
    """
    Solves the spillover-safe local load-balancing optimization for candidate a using SLSQP.

    Returns:
        (p_opt, objective_val, focal_vc_after, focal_discharge_after)
    """
    m = len(outgoing)
    c_focal_before = baseline_cap[focal.edge_id]
    d_focal_before = baseline_demand[focal.edge_id]
    c_focal_after = candidate_focal_capacity(focal, cand)

    # Physical CTM sending flow leaving e_0 into downstream branches: S_e0 = min(d_e0, c_e0)
    # Excess latent demand above c_e0 queues on e_0 rather than teleporting downstream.
    q_focal_before = min(d_focal_before, c_focal_before)
    if cand.action in (ActionType.NO_OP, ActionType.DEDICATED_TURN_POCKET, ActionType.RESTRIPE_SHARED_LANE):
        d_discharge = q_focal_before
    else:
        # Capacity expansion increases physical discharge up to min(d_focal_before, c_focal_after)
        d_discharge = min(d_focal_before, c_focal_after)

    if m == 0:
        vc_focal = d_focal_before / max(c_focal_after, 1.0)
        sat_pen = cfg.lambda_sat * max(0.0, vc_focal - cfg.tau_safe) ** 2
        obj = cfg.w_focal * (vc_focal**2) + sat_pen + cand.intervention_cost
        return np.array([], dtype=np.float64), float(obj), float(vc_focal), float(d_discharge)

    branch_caps = np.array([baseline_cap[b.edge_id] for b in outgoing], dtype=np.float64)
    branch_demands = np.array([baseline_demand[b.edge_id] for b in outgoing], dtype=np.float64)
    branch_other = np.maximum(0.0, branch_demands - p0 * q_focal_before)

    # CTM receiving headroom per outgoing branch
    branch_headrooms = np.zeros(m, dtype=np.float64)
    for i, b in enumerate(outgoing):
        l_eff = effective_lanes(b.lanes, b.blocked_lanes)
        _, _, d_r = ctm_receiving_capacity(branch_caps[i], b.avg_speed_kmh, b.v_free, l_eff, cfg)
        branch_headrooms[i] = d_r

    # Opposing edge V/C for tidal lanes
    opp_vc_after = None
    if cand.action == ActionType.TIDAL_REVERSIBLE_LANE and opposing_edge is not None and cand.opposing_lanes_after is not None:
        opp_cap_after = edge_capacity(
            opposing_edge.road_category,
            lanes=cand.opposing_lanes_after,
            blocked_lanes=opposing_edge.blocked_lanes,
            friction_factor=opposing_edge.friction_factor,
        )
        opp_vc_after = baseline_demand.get(opposing_edge.edge_id, 0.0) / max(opp_cap_after, 1.0)

    def _effective_focal_vc(p_vec: np.ndarray) -> float:
        base_vc = d_focal_before / max(c_focal_after, 1.0)
        if cand.action == ActionType.RESTRIPE_SHARED_LANE and cand.target_edge_id is not None:
            # Diverting flow from congested exits onto a newly shared spare-capacity branch
            # relieves lane-queue spillback on e_0
            shift_gain = float(np.sum(np.maximum(0.0, p_vec - p0)))
            relief_factor = max(0.72, 1.0 - 0.85 * shift_gain)
            return base_vc * relief_factor
        return base_vc

    def _objective(p_vec: np.ndarray) -> float:
        vc_focal = _effective_focal_vc(p_vec)
        d_branch_after = branch_other + p_vec * d_discharge
        vc_branches = d_branch_after / np.maximum(branch_caps, 1.0)

        delta_d = np.maximum(0.0, d_branch_after - branch_demands)
        spill_excess = np.maximum(0.0, (delta_d - branch_headrooms) / np.maximum(branch_caps, 1.0))

        all_vc = np.concatenate(([vc_focal], vc_branches))
        weights = np.concatenate(([cfg.w_focal], np.full(m, cfg.w_branch)))
        if opp_vc_after is not None:
            all_vc = np.concatenate((all_vc, [opp_vc_after]))
            weights = np.concatenate((weights, [cfg.w_branch]))

        load_term = float(np.sum(weights * (all_vc**2)))
        sat_term = float(cfg.lambda_sat * np.sum(np.maximum(0.0, all_vc - cfg.tau_safe) ** 2))
        spill_term = float(cfg.lambda_spill * np.sum(spill_excess**2))
        var_term = float(cfg.gamma_var * np.var(all_vc))
        return load_term + sat_term + spill_term + var_term + cand.intervention_cost

    if not cand.allow_split_shift or m <= 1:
        p_opt = p0.copy()
        return p_opt, _objective(p_opt), _effective_focal_vc(p_opt), float(d_discharge)

    # Movement bounds allowed by candidate a
    bounds: list[tuple[float, float]] = []
    for i, b in enumerate(outgoing):
        if cand.action == ActionType.RESTRIPE_SHARED_LANE:
            if b.edge_id == cand.target_edge_id:
                lo = float(p0[i])
                hi = min(1.0, float(p0[i] + cand.max_target_shift))
            else:
                lo = max(0.0, float(p0[i] - cand.max_target_shift))
                hi = float(p0[i])
        else:
            lo = max(0.0, float(p0[i] - cand.max_target_shift))
            hi = min(1.0, float(p0[i] + cand.max_target_shift))
        bounds.append((lo, max(lo, hi)))

    res = minimize(
        _objective,
        x0=p0.copy(),
        method="SLSQP",
        bounds=bounds,
        constraints={"type": "eq", "fun": lambda p: np.sum(p) - 1.0},
        options={"maxiter": 60, "ftol": 1e-6},
    )

    p_opt = np.clip(res.x if res.success else p0.copy(), 0.0, 1.0)
    s = float(p_opt.sum())
    if s > 1e-9:
        p_opt = p_opt / s
    else:
        p_opt = p0.copy()

    return p_opt, _objective(p_opt), _effective_focal_vc(p_opt), float(d_discharge)
