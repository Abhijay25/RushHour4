import type { TrafficGridResponse } from '../types/map';

// Bounding box covering mainland Singapore for the zoomed-out CFD-style averaged raster
export const SG_RASTER_BOUNDS = {
  minLng: 103.59,
  maxLng: 104.06,
  minLat: 1.21,
  maxLat: 1.48,
};

// MapLibre image source corners: [top-left, top-right, bottom-right, bottom-left]
export const SG_RASTER_COORDINATES: [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
] = [
  [SG_RASTER_BOUNDS.minLng, SG_RASTER_BOUNDS.maxLat],
  [SG_RASTER_BOUNDS.maxLng, SG_RASTER_BOUNDS.maxLat],
  [SG_RASTER_BOUNDS.maxLng, SG_RASTER_BOUNDS.minLat],
  [SG_RASTER_BOUNDS.minLng, SG_RASTER_BOUNDS.minLat],
];

const COLOR_STOPS: [number, [number, number, number]][] = [
  [0.0, [255, 255, 255]], // White (Free Flow)
  [0.2, [46, 204, 113]],  // Green (Smooth)
  [0.42, [241, 196, 15]], // Yellow (Moderate)
  [0.62, [230, 126, 34]], // Orange (Heavy)
  [0.8, [231, 76, 60]],   // Red (Congested)
  [0.95, [142, 68, 173]], // Purple (Gridlock)
];

function sampleColormap(t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < COLOR_STOPS.length - 1; i++) {
    const [t0, c0] = COLOR_STOPS[i];
    const [t1, c1] = COLOR_STOPS[i + 1];
    if (clamped <= t1) {
      const u = (clamped - t0) / Math.max(t1 - t0, 1e-6);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * u),
        Math.round(c0[1] + (c1[1] - c0[1]) * u),
        Math.round(c0[2] + (c1[2] - c0[2]) * u),
      ];
    }
  }
  return COLOR_STOPS[COLOR_STOPS.length - 1][1];
}

/**
 * Renders a smooth, CFD-style truly-averaged 2D raster heatmap onto an offscreen canvas.
 * Uses Gaussian kernel weighted averaging: avg(x,y) = sum(w_i * score_i) / sum(w_i)
 * so overlapping green roads ALWAYS stay green (never additive purple blow-out).
 */
export function renderCfdAveragedRaster(
  gridData: TrafficGridResponse | null,
  width = 560,
  height = 340
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx || !gridData || gridData.features.length === 0) {
    return canvas.toDataURL('image/png');
  }

  const size = width * height;
  const scoreSum = new Float32Array(size);
  const weightSum = new Float32Array(size);

  const lngSpan = SG_RASTER_BOUNDS.maxLng - SG_RASTER_BOUNDS.minLng;
  const latSpan = SG_RASTER_BOUNDS.maxLat - SG_RASTER_BOUNDS.minLat;

  // Precompute a compact Gaussian kernel (radius = 6px -> smooth continuous blending)
  const radius = 6;
  const sigma = 2.6;
  const kernelSize = radius * 2 + 1;
  const kernel = new Float32Array(kernelSize * kernelSize);
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const d2 = dx * dx + dy * dy;
      kernel[(dy + radius) * kernelSize + (dx + radius)] = Math.exp(-d2 / (2 * sigma * sigma));
    }
  }

  for (const f of gridData.features) {
    const [lng, lat] = f.geometry.coordinates;
    const score = f.properties.congestion_score;
    const px = Math.round(((lng - SG_RASTER_BOUNDS.minLng) / lngSpan) * (width - 1));
    const py = Math.round(((SG_RASTER_BOUNDS.maxLat - lat) / latSpan) * (height - 1));

    if (px < -radius || px >= width + radius || py < -radius || py >= height + radius) {
      continue;
    }

    const yMin = Math.max(0, py - radius);
    const yMax = Math.min(height - 1, py + radius);
    const xMin = Math.max(0, px - radius);
    const xMax = Math.min(width - 1, px + radius);

    for (let y = yMin; y <= yMax; y++) {
      const kRow = (y - py + radius) * kernelSize;
      const rowOffset = y * width;
      for (let x = xMin; x <= xMax; x++) {
        const w = kernel[kRow + (x - px + radius)];
        const idx = rowOffset + x;
        scoreSum[idx] += w * score;
        weightSum[idx] += w;
      }
    }
  }

  const img = ctx.createImageData(width, height);
  const data = img.data;

  for (let i = 0; i < size; i++) {
    const w = weightSum[i];
    if (w < 0.08) continue;

    // TRUE weighted average — guaranteed in [0, 1]
    const avgScore = scoreSum[i] / w;
    const [r, g, b] = sampleColormap(avgScore);

    // Smooth alpha ramp at road corridor edges so water/parks stay completely clean
    const edgeAlpha = Math.min(1, (w - 0.08) / 0.55);
    const alpha = Math.round(edgeAlpha * 195);

    const p = i * 4;
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
    data[p + 3] = alpha;
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}
