from __future__ import annotations

import math
from typing import Sequence

import numpy as np

from .models import RoadEdge, SolverConfig

BASE_SATURATION_FLOW: dict[str, float] = {
    "Expressway": 2000.0,
    "Major Arterial": 1750.0,
    "Arterial": 1550.0,
    "Minor Arterial": 1350.0,
    "Small Road": 1150.0,
    "Slip Road": 1150.0,
    "Local Road": 1150.0,
}


def base_saturation_flow(road_category: str) -> float:
    return BASE_SATURATION_FLOW.get(road_category, 1550.0)


def effective_lanes(lanes: float, blocked_lanes: float = 0.0) -> float:
    return max(0.5, float(lanes) - float(blocked_lanes))


def edge_capacity(
    road_category: str,
    lanes: float,
    blocked_lanes: float = 0.0,
    friction_factor: float = 1.0,
    capacity_multiplier: float = 1.0,
) -> float:
    l_eff = effective_lanes(lanes, blocked_lanes)
    return base_saturation_flow(road_category) * l_eff * float(friction_factor) * float(capacity_multiplier)


def bpr2_travel_time(length_km: float, v_free: float, vc: float, cfg: SolverConfig) -> float:
    t0 = length_km / max(v_free, 1.0)
    x = max(0.0, float(vc))
    exp = cfg.beta_bpr2 if x <= 1.0 else 2.0 * cfg.beta_bpr2
    return t0 * (1.0 + cfg.alpha_bpr2 * (x**exp))


def bpr2_speed(v_free: float, vc: float, cfg: SolverConfig) -> float:
    x = max(0.0, float(vc))
    exp = cfg.beta_bpr2 if x <= 1.0 else 2.0 * cfg.beta_bpr2
    return v_free / (1.0 + cfg.alpha_bpr2 * (x**exp))


def bpr2_speed_vec(v_free: np.ndarray, vc: np.ndarray, cfg: SolverConfig) -> np.ndarray:
    x = np.maximum(0.0, vc)
    exp = np.where(x <= 1.0, cfg.beta_bpr2, 2.0 * cfg.beta_bpr2)
    return v_free / (1.0 + cfg.alpha_bpr2 * np.power(x, exp))


def bpr2_travel_time_vec(
    length_km: np.ndarray, v_free: np.ndarray, vc: np.ndarray, cfg: SolverConfig
) -> np.ndarray:
    t0 = length_km / np.maximum(v_free, 1.0)
    x = np.maximum(0.0, vc)
    exp = np.where(x <= 1.0, cfg.beta_bpr2, 2.0 * cfg.beta_bpr2)
    return t0 * (1.0 + cfg.alpha_bpr2 * np.power(x, exp))


def invert_bpr2_vc(v_obs: float, v_free: float, cfg: SolverConfig) -> float:
    r = (v_free / max(float(v_obs), 1.0)) - 1.0
    if r <= 0.0:
        return 0.10
    if r <= cfg.alpha_bpr2:
        return float((r / cfg.alpha_bpr2) ** (1.0 / cfg.beta_bpr2))
    return float((r / cfg.alpha_bpr2) ** (1.0 / (2.0 * cfg.beta_bpr2)))


def invert_bpr2_vc_vec(v_obs: np.ndarray, v_free: np.ndarray, cfg: SolverConfig) -> np.ndarray:
    r = (v_free / np.maximum(v_obs, 1.0)) - 1.0
    vc = np.full_like(r, 0.10, dtype=np.float64)
    low_mask = (r > 0.0) & (r <= cfg.alpha_bpr2)
    high_mask = r > cfg.alpha_bpr2
    vc[low_mask] = np.power(r[low_mask] / cfg.alpha_bpr2, 1.0 / cfg.beta_bpr2)
    vc[high_mask] = np.power(r[high_mask] / cfg.alpha_bpr2, 1.0 / (2.0 * cfg.beta_bpr2))
    return vc


def greenshields_density(
    v_obs: float, v_free: float, l_eff: float, cfg: SolverConfig
) -> tuple[float, float]:
    rho_jam = cfg.jam_density_per_lane * l_eff
    ratio = min(0.98, max(0.0, 1.0 - float(v_obs) / max(float(v_free), 1.0)))
    rho = rho_jam * ratio
    return rho, rho_jam


def ctm_receiving_capacity(
    cap: float, v_obs: float, v_free: float, l_eff: float, cfg: SolverConfig
) -> tuple[float, float, float]:
    """
    Returns (receiving_capacity_R, observed_flow_q, receiving_headroom_dR).
    """
    rho, rho_jam = greenshields_density(v_obs, v_free, l_eff, cfg)
    r_cap = min(cap, cfg.shockwave_speed_kmh * (rho_jam - rho))
    q_obs = rho * max(float(v_obs), 0.0)
    headroom = max(0.0, r_cap - q_obs)
    return r_cap, q_obs, headroom


def angle_diff_deg(b1: float, b2: float) -> float:
    diff = abs((b1 - b2) % 360.0)
    return min(diff, 360.0 - diff)


def solve_ipf_turning_splits(
    incoming_edges: Sequence[RoadEdge],
    outgoing_edges: Sequence[RoadEdge],
    in_demands: Sequence[float],
    out_demands: Sequence[float],
    out_capacities: Sequence[float],
    max_iter: int = 50,
    tol: float = 1e-5,
) -> dict[str, dict[str, float]]:
    """
    Computes baseline turning probabilities p_{a -> b}^{(0)} at a junction using
    structural turn priors + Iterative Proportional Fitting (IPF / Furness method).
    """
    n_in = len(incoming_edges)
    n_out = len(outgoing_edges)
    if n_in == 0 or n_out == 0:
        return {}

    if n_out == 1:
        b_id = outgoing_edges[0].edge_id
        return {a.edge_id: {b_id: 1.0} for a in incoming_edges}

    w = np.zeros((n_in, n_out), dtype=np.float64)
    for i, a in enumerate(incoming_edges):
        for j, b in enumerate(outgoing_edges):
            dtheta = angle_diff_deg(a.bearing_deg, b.bearing_deg)
            same_road = (
                a.road_name != "Unnamed Road"
                and a.road_name.upper() == b.road_name.upper()
            )
            is_uturn = (dtheta > 150.0 and same_road) or (b.v == a.u and a.v == b.u)
            if is_uturn:
                w[i, j] = 0.0
            else:
                cos_val = max(0.0, math.cos(math.radians(dtheta)))
                w[i, j] = max(out_capacities[j], 1.0) * (0.35 + 0.65 * cos_val)

        # Fallback if all exits were flagged as U-turns
        if w[i].sum() <= 0.0:
            w[i, :] = np.maximum(np.asarray(out_capacities, dtype=np.float64), 1.0)

    row_targets = np.maximum(np.asarray(in_demands, dtype=np.float64), 1e-3)
    col_targets = np.maximum(np.asarray(out_demands, dtype=np.float64), 1e-3)

    # Scale marginals proportionally if total incoming != total outgoing
    sum_in = row_targets.sum()
    sum_out = col_targets.sum()
    if sum_out > 0.0:
        col_targets = col_targets * (sum_in / sum_out)

    f = w.copy()
    for _ in range(max_iter):
        f_prev = f.copy()

        row_sums = f.sum(axis=1, keepdims=True)
        row_scale = np.where(row_sums > 1e-12, row_targets[:, None] / row_sums, 0.0)
        f = f * row_scale

        col_sums = f.sum(axis=0, keepdims=True)
        col_scale = np.where(col_sums > 1e-12, col_targets[None, :] / col_sums, 0.0)
        f = f * col_scale

        if np.max(np.abs(f - f_prev)) < tol:
            break

    result: dict[str, dict[str, float]] = {}
    for i, a in enumerate(incoming_edges):
        row_sum = float(f[i].sum())
        if row_sum <= 1e-12:
            probs = np.ones(n_out, dtype=np.float64) / n_out
        else:
            probs = f[i] / row_sum
        result[a.edge_id] = {
            outgoing_edges[j].edge_id: float(probs[j]) for j in range(n_out)
        }
    return result
