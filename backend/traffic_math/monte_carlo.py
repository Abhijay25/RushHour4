from __future__ import annotations

from collections import deque
from typing import Any

import numpy as np

from .calibration import (
    bpr2_speed_vec,
    bpr2_travel_time_vec,
    edge_capacity,
    invert_bpr2_vc_vec,
)
from .models import ActionType, CandidateSpec, RoadEdge, SolverConfig
from .optimizer import candidate_focal_capacity


def collect_downstream_dag(
    focal_edge_id: str,
    edges_by_id: dict[str, RoadEdge],
    outgoing_by_node: dict[str, list[RoadEdge]],
    max_hops: int = 3,
) -> tuple[list[str], dict[str, int], dict[str, list[str]]]:
    """
    BFS up to H hops downstream from focal_edge_id, returning:
      - ordered_downstream_ids: topological hop-order list of downstream edge IDs (excluding focal)
      - hop_map: edge_id -> hop distance (1..H)
      - dag_children: edge_id -> downstream child edge_ids at strictly greater hop (acyclic)
    """
    focal = edges_by_id[focal_edge_id]
    hop_map: dict[str, int] = {focal_edge_id: 0}
    dag_children: dict[str, list[str]] = {focal_edge_id: []}
    ordered_downstream: list[str] = []

    q: deque[tuple[str, int]] = deque([(focal_edge_id, 0)])
    while q:
        eid, h = q.popleft()
        if h >= max_hops:
            continue
        edge = edges_by_id[eid]
        children: list[str] = []
        for nxt in outgoing_by_node.get(edge.v, []):
            nid = nxt.edge_id
            # Prevent immediate U-turns back onto the originating node
            if nid == eid or nxt.v == edge.u:
                continue
            if nid not in hop_map:
                hop_map[nid] = h + 1
                ordered_downstream.append(nid)
                children.append(nid)
                q.append((nid, h + 1))
            elif hop_map[nid] > h:
                children.append(nid)
        dag_children[eid] = children

    return ordered_downstream, hop_map, dag_children


def run_monte_carlo_verification(
    focal_edge_id: str,
    cand: CandidateSpec,
    p_opt: np.ndarray,
    p0: np.ndarray,
    edges_by_id: dict[str, RoadEdge],
    outgoing_by_node: dict[str, list[RoadEdge]],
    ipf_splits: dict[str, dict[str, float]],
    baseline_cap: dict[str, float],
    cfg: SolverConfig,
) -> dict[str, Any]:
    """
    Vectorized NumPy Monte Carlo multi-hop spillover & robustness simulator (N = 400 trials).
    """
    n_trials = cfg.monte_carlo_trials
    rng = np.random.default_rng(cfg.random_seed)

    downstream_ids, hop_map, dag_children = collect_downstream_dag(
        focal_edge_id, edges_by_id, outgoing_by_node, max_hops=cfg.monte_carlo_hops
    )
    all_ids = [focal_edge_id] + downstream_ids
    id_to_idx = {eid: idx for idx, eid in enumerate(all_ids)}
    n_edges = len(all_ids)

    v_free = np.array([edges_by_id[eid].v_free for eid in all_ids], dtype=np.float64)
    lengths = np.array([edges_by_id[eid].length_km for eid in all_ids], dtype=np.float64)
    min_sp = np.array([edges_by_id[eid].min_speed_kmh for eid in all_ids], dtype=np.float64)
    max_sp = np.array([edges_by_id[eid].max_band_speed_kmh for eid in all_ids], dtype=np.float64)
    avg_sp = np.array([edges_by_id[eid].avg_speed_kmh for eid in all_ids], dtype=np.float64)

    # Ensure valid speed sampling bounds [lo, hi]
    lo_sp = np.where(max_sp > min_sp, min_sp, np.maximum(1.0, avg_sp * 0.9))
    hi_sp = np.where(max_sp > min_sp, max_sp, np.maximum(lo_sp + 1.0, avg_sp * 1.1))

    # 1. Sample current speeds v_e^(k) ~ Uniform(lo, hi) -> shape (N, M)
    v_obs = rng.uniform(lo_sp[None, :], hi_sp[None, :], size=(n_trials, n_edges))
    vc_before = invert_bpr2_vc_vec(v_obs, v_free[None, :], cfg)

    cap_before = np.array([baseline_cap[eid] for eid in all_ids], dtype=np.float64)
    d_before = vc_before * cap_before[None, :]
    t_before = bpr2_travel_time_vec(lengths[None, :], v_free[None, :], vc_before, cfg)

    # Post-intervention capacities
    cap_after = cap_before.copy()
    focal_edge = edges_by_id[focal_edge_id]
    cap_after[0] = candidate_focal_capacity(focal_edge, cand)

    if (
        cand.action == ActionType.TIDAL_REVERSIBLE_LANE
        and focal_edge.opposing_edge_id in id_to_idx
        and cand.opposing_lanes_after is not None
    ):
        opp = edges_by_id[focal_edge.opposing_edge_id]
        cap_after[id_to_idx[opp.edge_id]] = edge_capacity(
            opp.road_category,
            lanes=cand.opposing_lanes_after,
            blocked_lanes=opp.blocked_lanes,
            friction_factor=opp.friction_factor,
        )

    # Physical CTM sending flow leaving e_0: S_e0 = min(d_focal, cap)
    d_focal_before = d_before[:, 0]
    q_focal_before = np.minimum(d_focal_before, cap_before[0])

    if cand.action in (ActionType.NO_OP, ActionType.DEDICATED_TURN_POCKET, ActionType.RESTRIPE_SHARED_LANE):
        q_focal_discharge = q_focal_before
    else:
        q_focal_discharge = np.minimum(d_focal_before, cap_after[0])

    delta_d = np.zeros((n_trials, n_edges), dtype=np.float64)

    # Direct hop-1 branches leaving focal_edge_id
    hop1_ids = [cid for cid in dag_children.get(focal_edge_id, []) if hop_map.get(cid) == 1]
    m = len(hop1_ids)

    if m > 0 and len(p_opt) == m and len(p0) == m:
        if cand.action == ActionType.NO_OP:
            p0_k = np.tile(p0[None, :], (n_trials, 1))
            p_realized = p0_k
        else:
            # Paired Common-Random-Number Dirichlet draws:
            # Marginals match Dirichlet(kappa * p0) and Dirichlet(kappa * p_opt) exactly
            # while eliminating artificial uncoupled variance on unchanged branches.
            p_shared = np.minimum(p0, p_opt)
            rem_0 = np.maximum(0.0, p0 - p_shared)
            rem_opt = np.maximum(0.0, p_opt - p_shared)

            g_shared = rng.gamma(
                np.maximum(cfg.dirichlet_kappa * p_shared, 1e-4)[None, :],
                1.0,
                size=(n_trials, m),
            )
            g_rem_0 = np.where(
                rem_0[None, :] > 1e-6,
                rng.gamma(np.maximum(cfg.dirichlet_kappa * rem_0, 1e-4)[None, :], 1.0, size=(n_trials, m)),
                0.0,
            )
            g_rem_opt = np.where(
                rem_opt[None, :] > 1e-6,
                rng.gamma(np.maximum(cfg.dirichlet_kappa * rem_opt, 1e-4)[None, :], 1.0, size=(n_trials, m)),
                0.0,
            )

            raw_0 = g_shared + g_rem_0
            raw_opt = g_shared + g_rem_opt
            p0_k = raw_0 / np.maximum(np.sum(raw_0, axis=1, keepdims=True), 1e-9)
            p_realized = raw_opt / np.maximum(np.sum(raw_opt, axis=1, keepdims=True), 1e-9)

        for j, cid in enumerate(hop1_ids):
            c_idx = id_to_idx[cid]
            delta_d[:, c_idx] += p_realized[:, j] * q_focal_discharge - p0_k[:, j] * q_focal_before

        # 2. Multi-hop forward propagation (hops 1 -> 2 -> 3) with Probit travel-time noise
        for h in range(1, cfg.monte_carlo_hops):
            hop_nodes = [eid for eid in downstream_ids if hop_map[eid] == h]
            for eid in hop_nodes:
                e_idx = id_to_idx[eid]
                children = dag_children.get(eid, [])
                if not children:
                    continue
                flow_delta = delta_d[:, e_idx]
                if not np.any(np.abs(flow_delta) > 1e-6):
                    continue

                child_indices = [id_to_idx[c] for c in children]
                base_probs = np.array(
                    [ipf_splits.get(eid, {}).get(c, 1.0 / len(children)) for c in children],
                    dtype=np.float64,
                )
                bp_sum = base_probs.sum()
                base_probs = base_probs / bp_sum if bp_sum > 1e-9 else np.ones(len(children)) / len(children)

                # Probit route-choice perturbation over noisy BPR2 travel times
                noise = rng.normal(0.0, cfg.probit_noise_std, size=(n_trials, len(children)))
                noisy_tt = t_before[:, child_indices] * (1.0 + noise)
                # Softmax utility: log(base_prob) - normalized travel time perturbation
                tt_norm = noisy_tt / np.maximum(np.mean(noisy_tt, axis=1, keepdims=True), 1e-6)
                logits = np.log(np.maximum(base_probs[None, :], 1e-6)) - 0.5 * (tt_norm - 1.0)
                logits -= np.max(logits, axis=1, keepdims=True)
                exp_l = np.exp(logits)
                split_probs = exp_l / np.sum(exp_l, axis=1, keepdims=True)

                for j, c_idx in enumerate(child_indices):
                    delta_d[:, c_idx] += flow_delta * split_probs[:, j]

    # Compute post-intervention V/C and speeds across all trials
    d_after = np.maximum(0.0, d_before + delta_d)
    vc_after = d_after / np.maximum(cap_after[None, :], 1.0)

    # Apply shared-lane queue relief on focal edge if RESTRIPE_SHARED_LANE shifts flow cleanly
    if cand.action == ActionType.RESTRIPE_SHARED_LANE and m > 0 and len(p_opt) == m:
        shift_gain = float(np.sum(np.maximum(0.0, p_opt - p0)))
        vc_after[:, 0] *= max(0.72, 1.0 - 0.85 * shift_gain)

    v_after = bpr2_speed_vec(v_free[None, :], vc_after, cfg)
    t_after = bpr2_travel_time_vec(lengths[None, :], v_free[None, :], vc_after, cfg)

    # 3. Safety & Performance Aggregation
    if n_edges > 1:
        ds_vc_before = vc_before[:, 1:]
        ds_vc_after = vc_after[:, 1:]

        # Safe condition per downstream edge:
        # if before <= tau_safe -> after <= tau_safe
        # if before > tau_safe -> after <= before + 0.05
        safe_mask = np.where(
            ds_vc_before <= cfg.tau_safe,
            ds_vc_after <= cfg.tau_safe,
            ds_vc_after <= ds_vc_before + 0.05,
        )
        trial_safe = np.all(safe_mask, axis=1)
        spillover_safe_prob = float(np.mean(trial_safe))
        p95_max_downstream_vc = float(np.percentile(np.max(ds_vc_after, axis=1), 95))
    else:
        spillover_safe_prob = 1.0
        p95_max_downstream_vc = 0.0

    # Focal speed gain (%)
    v_f_before = bpr2_speed_vec(v_free[0:1], vc_before[:, 0:1], cfg)[:, 0]
    v_f_after = v_after[:, 0]
    speed_gain_pct = ((v_f_after - v_f_before) / np.maximum(v_f_before, 1.0)) * 100.0
    mean_speed_gain = float(np.mean(speed_gain_pct))
    speed_ci90 = (
        float(np.percentile(speed_gain_pct, 5)),
        float(np.percentile(speed_gain_pct, 95)),
    )

    # Throughput gain (net effective discharged flow across focal edge)
    q_before_f = np.minimum(d_before[:, 0], cap_before[0]) * (v_f_before / max(v_free[0], 1.0))
    q_after_f = np.minimum(d_after[:, 0], cap_after[0]) * (v_f_after / max(v_free[0], 1.0))
    tp_gain = q_after_f - q_before_f
    mean_tp_gain = float(np.mean(tp_gain))
    tp_ci90 = (float(np.percentile(tp_gain, 5)), float(np.percentile(tp_gain, 95)))

    # Delay saved (veh-hr) across focal + downstream DAG
    delay_before = np.sum(d_before * t_before, axis=1)
    delay_after = np.sum(d_after * t_after, axis=1)
    delay_saved = float(np.mean(delay_before - delay_after))

    # Mean per-edge before/after for downstream impact map
    mean_vc_before = np.mean(vc_before, axis=0)
    mean_vc_after = np.mean(vc_after, axis=0)
    mean_v_before = np.mean(bpr2_speed_vec(v_free[None, :], vc_before, cfg), axis=0)
    mean_v_after = np.mean(v_after, axis=0)

    # Identify any downstream edges that failed safety in > 15% of trials
    failed_edges: list[str] = []
    if n_edges > 1:
        edge_fail_rates = 1.0 - np.mean(safe_mask, axis=0)
        for j, eid in enumerate(downstream_ids):
            if edge_fail_rates[j] > 0.15:
                failed_edges.append(eid)

    return {
        "spillover_safe_prob": round(spillover_safe_prob, 4),
        "p95_max_downstream_vc": round(p95_max_downstream_vc, 4),
        "focal_vc_before": round(float(mean_vc_before[0]), 4),
        "focal_vc_after": round(float(mean_vc_after[0]), 4),
        "focal_speed_before_kmh": round(float(mean_v_before[0]), 2),
        "focal_speed_after_kmh": round(float(mean_v_after[0]), 2),
        "focal_speed_gain_pct": round(mean_speed_gain, 2),
        "focal_speed_gain_ci90": (round(speed_ci90[0], 2), round(speed_ci90[1], 2)),
        "throughput_gain_veh_hr": round(mean_tp_gain, 1),
        "throughput_gain_ci90": (round(tp_ci90[0], 1), round(tp_ci90[1], 1)),
        "delay_saved_veh_hr": round(delay_saved, 2),
        "all_ids": all_ids,
        "hop_map": hop_map,
        "mean_vc_before": mean_vc_before,
        "mean_vc_after": mean_vc_after,
        "mean_v_before": mean_v_before,
        "mean_v_after": mean_v_after,
        "failed_downstream_edges": failed_edges,
    }
