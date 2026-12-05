export type BasemapStyle = 'OneMapGrey' | 'OneMapNight' | 'OneMapDefault' | 'Dark';
export type HeatmapDisplayMode = 'heatmap' | 'roads';

export interface CongestionTier {
  label: string;
  range: string;
  color: string;
  minScore: number;
}

export interface BoundingBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

export interface TrafficSnapshot {
  snapshot_id: string;
  captured_at: string;
  source: string;
  segment_count: number;
}

export interface TrafficSegmentProperties {
  link_id: string;
  road_name: string;
  road_category: string;
  lanes: number;
  max_speed_kmh: number;
  min_speed_kmh: number;
  max_band_speed_kmh: number;
  avg_speed_kmh: number;
  speed_band: number;
  density_veh_km: number;
  congestion_score: number;
}

export interface TrafficHeatmapResponse {
  type: 'FeatureCollection';
  snapshot: TrafficSnapshot | null;
  features: GeoJSON.Feature<GeoJSON.LineString, TrafficSegmentProperties>[];
}

export interface TrafficGridCellProperties {
  congestion_score: number;
  avg_speed_kmh: number;
  link_count: number;
}

export interface TrafficGridResponse {
  type: 'FeatureCollection';
  snapshot: TrafficSnapshot | null;
  features: GeoJSON.Feature<GeoJSON.Point, TrafficGridCellProperties>[];
}

export interface CandidateEvaluation {
  action: string;
  target_edge_id: string | null;
  description: string;
  focal_vc_before: number;
  focal_vc_after: number;
  focal_speed_before_kmh: number;
  focal_speed_after_kmh: number;
  focal_speed_gain_pct: number;
  throughput_gain_veh_hr: number;
  delay_saved_veh_hr: number;
  spillover_safe_prob: number;
  p95_max_downstream_vc: number;
  spillover_safe: boolean;
  pass_fail_reason: string;
}

export interface LaneSchematic {
  lane_number: number;
  direction: 'forward' | 'opposing' | 'reversible' | 'pudo_bay';
  movements: ('left' | 'straight' | 'right' | 'bus' | 'dropoff')[];
  status: 'unchanged' | 'restriped' | 'added' | 'cleared' | 'tidal';
  label: string;
}

export interface BranchSplitSummary {
  edge_id: string;
  road_name: string;
  split_pct: number;
  vc_after: number;
  speed_after_kmh: number;
}

export interface SignalPlan {
  junction_name: string;
  lng: number;
  lat: number;
  cycle_length_sec: number;
  green_split_before_pct: number;
  green_split_after_pct: number;
  green_time_sec: number;
  green_delta_sec: number;
  metering_rate_veh_min: number;
  phase_note: string;
}

export interface LayoutBlueprint {
  road_name: string;
  road_category: string;
  action: string;
  intervention_type: 'lane_increase' | 'lane_direction' | 'signal_control' | 'obstruction_bay';
  change_tag: string;
  signal_plan: SignalPlan | null;
  escalated: boolean;
  focal_point: { lng: number; lat: number };
  preview_bbox: [number, number, number, number];
  preview_roads: GeoJSON.FeatureCollection;
  lanes_before: number;
  lanes_after: number;
  vc_before: number;
  vc_after: number;
  speed_before_kmh: number;
  speed_after_kmh: number;
  speed_gain_pct: number;
  spillover_safe_prob: number;
  lanes: LaneSchematic[];
  branch_splits: BranchSplitSummary[];
  summary_caption: string;
}

export interface BboxAnalysisResponse {
  area_context: {
    bbox: [number, number, number, number];
    snapshot_captured_at_sgt: string;
    segments_in_box: number;
    segments_with_400m_buffer: number;
  };
  math_report: {
    focal_edge_id: string;
    focal_road_name: string;
    recommended_action: string;
    recommended_candidate: CandidateEvaluation | null;
    escalated: boolean;
    escalation_reason: string | null;
    runtime_ms: number;
  };
  layout_blueprint: LayoutBlueprint;
  advisory_markdown: string;
  model_used: string;
}

export interface CommuterReport {
  uploadId: string;
  label: string;
  lat: number;
  lng: number;
  summary: string;
  createdAt: string;
}

export interface TeammateSimResult {
  id?: string;
  title: string;
  why: string;
  score: {
    totalVehHoursChangePct: number;
    newHotspots?: { linkId?: string; name?: string; vc?: number }[];
    lostOds?: unknown[];
  };
  roads?: GeoJSON.FeatureCollection;
}

export interface TeammateBoxSimulation {
  boxId: string;
  diagnosis?: string;
  totalVehHours?: number;
  usedLtaSpeeds?: boolean;
  results: TeammateSimResult[];
}
