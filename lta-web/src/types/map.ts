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
