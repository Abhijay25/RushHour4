from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field


class ActionType(str, Enum):
    NO_OP = "NO_OP"
    CLEAR_OBSTRUCTION_BAY = "CLEAR_OBSTRUCTION_BAY"
    RESTRIPE_SHARED_LANE = "RESTRIPE_SHARED_LANE"
    DEDICATED_TURN_POCKET = "DEDICATED_TURN_POCKET"
    TIDAL_REVERSIBLE_LANE = "TIDAL_REVERSIBLE_LANE"
    ADD_LANE = "ADD_LANE"
    ESCALATE_CORRIDOR = "ESCALATE_CORRIDOR"


@dataclass
class SolverConfig:
    tau_safe: float = 0.85
    alpha_bpr2: float = 0.5
    beta_bpr2: float = 4.0
    jam_density_per_lane: float = 120.0
    shockwave_speed_kmh: float = 18.0
    w_focal: float = 1.5
    w_branch: float = 1.0
    lambda_sat: float = 12.0
    lambda_spill: float = 15.0
    gamma_var: float = 1.5
    weave_friction: float = 0.94
    turn_pocket_capacity_boost: float = 1.15
    monte_carlo_trials: int = 400
    monte_carlo_hops: int = 3
    dirichlet_kappa: float = 25.0
    probit_noise_std: float = 0.08
    min_spillover_safe_prob: float = 0.85
    max_p95_downstream_vc: float = 0.95
    min_focal_vc_reduction: float = 0.05
    min_focal_speed_gain_pct: float = 8.0
    random_seed: int = 42


class RoadEdge(BaseModel):
    edge_id: str
    u: str
    v: str
    link_id: str | None = None
    osm_way_id: int | None = None
    road_name: str = "Unnamed Road"
    road_category: str = "Arterial"
    length_km: float = Field(gt=0.0, default=0.15)
    lanes: int = Field(ge=1, default=2)
    v_free: float = Field(gt=0.0, default=60.0)
    min_speed_kmh: float = Field(ge=0.0, default=20.0)
    max_band_speed_kmh: float = Field(ge=0.0, default=30.0)
    avg_speed_kmh: float = Field(ge=0.0, default=25.0)
    oneway: bool = False
    bearing_deg: float = 0.0
    blocked_lanes: float = Field(ge=0.0, default=0.0)
    friction_factor: float = Field(gt=0.5, le=1.0, default=1.0)
    opposing_edge_id: str | None = None


class RoadGraph(BaseModel):
    edges: list[RoadEdge]


class CandidateSpec(BaseModel):
    action: ActionType
    target_edge_id: str | None = None
    description: str
    intervention_cost: float
    focal_lanes_after: float
    focal_capacity_multiplier: float = 1.0
    focal_friction_after: float | None = None
    opposing_lanes_after: float | None = None
    allow_split_shift: bool = False
    max_target_shift: float = 0.0
    protect_target_branch: bool = False


class CandidateEvaluation(BaseModel):
    action: ActionType
    target_edge_id: str | None = None
    description: str
    intervention_cost: float
    objective_value: float
    focal_vc_before: float
    focal_vc_after: float
    focal_vc_reduction: float
    focal_speed_before_kmh: float
    focal_speed_after_kmh: float
    focal_speed_gain_pct: float
    focal_speed_gain_ci90: tuple[float, float]
    throughput_gain_veh_hr: float
    throughput_gain_ci90: tuple[float, float]
    delay_saved_veh_hr: float
    spillover_safe_prob: float
    p95_max_downstream_vc: float
    spillover_safe: bool
    pass_fail_reason: str
    target_splits: dict[str, float] = Field(default_factory=dict)


class DownstreamEdgeImpact(BaseModel):
    edge_id: str
    road_name: str
    hop: int
    vc_before: float
    vc_after: float
    speed_before_kmh: float
    speed_after_kmh: float
    ctm_headroom_veh_hr: float


class TeammateHandoff(BaseModel):
    focal_edge_id: str
    recommended_action: ActionType
    updated_edge_capacities_veh_hr: dict[str, float]
    target_turning_splits: dict[str, float]
    unabsorbed_residual_demand_veh_hr: float
    failed_downstream_edges: list[str] = Field(default_factory=list)


class RedesignReport(BaseModel):
    focal_edge_id: str
    focal_road_name: str
    recommended_action: ActionType
    recommended_candidate: CandidateEvaluation | None = None
    escalated: bool = False
    escalation_reason: str | None = None
    all_candidates: list[CandidateEvaluation]
    downstream_impact_map: list[DownstreamEdgeImpact]
    teammate_handoff: TeammateHandoff
    gemini_context: dict[str, Any]
    runtime_ms: float
