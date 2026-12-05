import type { SpeedSegment } from "../sim/demand";

const BAD_INPUT = "ltaRoads must be the GeoJSON FeatureCollection from /api/traffic/heatmap, or its features.";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Speed segments from the LTA map's road features (the Python backend's /api/traffic/heatmap),
 * so the map can pass them through as they are. Features without a usable speed or line are skipped.
 */
export function segmentsFromLtaRoads(raw: unknown, max = Infinity): SpeedSegment[] | string {
  const features = Array.isArray(raw) ? raw : (raw as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return BAD_INPUT;

  const out: SpeedSegment[] = [];
  for (const f of features) {
    const geometry = (f as { geometry?: { type?: unknown; coordinates?: unknown } } | null)?.geometry;
    const speedKmh = (f as { properties?: { avg_speed_kmh?: unknown } } | null)?.properties?.avg_speed_kmh;
    if (geometry?.type !== "LineString" || !Array.isArray(geometry.coordinates) || !isNum(speedKmh) || speedKmh <= 0) continue;
    const pts = geometry.coordinates.filter((p): p is [number, number] => Array.isArray(p) && isNum(p[0]) && isNum(p[1]));
    for (let i = 1; i < pts.length; i++) {
      if (out.length >= max) return out;
      const [lng1, lat1] = pts[i - 1];
      const [lng2, lat2] = pts[i];
      out.push({ lat1, lng1, lat2, lng2, speedKmh });
    }
  }
  return out;
}
