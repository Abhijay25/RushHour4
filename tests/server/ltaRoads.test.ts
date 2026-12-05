import { describe, expect, it } from "vitest";
import { segmentsFromLtaRoads } from "../../src/server/ltaRoads";

const feature = (coords: [number, number][], avg: unknown) => ({
  type: "Feature",
  geometry: { type: "LineString", coordinates: coords },
  properties: { link_id: "103000000", road_name: "CLEMENTI AVENUE 3", avg_speed_kmh: avg },
});

describe("segmentsFromLtaRoads (the LTA map's /api/traffic/heatmap features)", () => {
  it("turns each pair of points on a road line into a speed segment, lng/lat order flipped", () => {
    const out = segmentsFromLtaRoads({
      type: "FeatureCollection",
      features: [feature([[103.764, 1.315], [103.765, 1.316], [103.766, 1.317]], 18)],
    });
    expect(out).toEqual([
      { lat1: 1.315, lng1: 103.764, lat2: 1.316, lng2: 103.765, speedKmh: 18 },
      { lat1: 1.316, lng1: 103.765, lat2: 1.317, lng2: 103.766, speedKmh: 18 },
    ]);
  });

  it("accepts a bare list of features too", () => {
    expect(segmentsFromLtaRoads([feature([[103.764, 1.315], [103.765, 1.316]], 40)])).toHaveLength(1);
  });

  it("skips features with no usable speed or geometry instead of failing", () => {
    const out = segmentsFromLtaRoads([
      feature([[103.764, 1.315], [103.765, 1.316]], null),
      feature([[103.764, 1.315], [103.765, 1.316]], -5),
      feature([[103.764, 1.315]], 30),
      { type: "Feature", geometry: { type: "Point", coordinates: [103.7, 1.3] }, properties: { avg_speed_kmh: 30 } },
      null,
      feature([[103.764, 1.315], [103.765, 1.316]], 30),
    ]);
    expect(out).toHaveLength(1);
  });

  it("returns a message when the input is not features at all", () => {
    expect(segmentsFromLtaRoads("roads")).toBe("ltaRoads must be the GeoJSON FeatureCollection from /api/traffic/heatmap, or its features.");
    expect(segmentsFromLtaRoads({ type: "FeatureCollection" })).toBe(
      "ltaRoads must be the GeoJSON FeatureCollection from /api/traffic/heatmap, or its features.",
    );
  });

  it("stops at the segment limit", () => {
    const many = Array.from({ length: 10 }, () => feature([[103.764, 1.315], [103.765, 1.316], [103.766, 1.317]], 30));
    expect(segmentsFromLtaRoads(many, 5)).toHaveLength(5);
  });
});
