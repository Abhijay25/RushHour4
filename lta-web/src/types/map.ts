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
