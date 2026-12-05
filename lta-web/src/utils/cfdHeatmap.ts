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
 * Uses a fast separable 2-pass 1D Gaussian blur on weighted sums:
 *   avg(x,y) = blur(scoreSum) / blur(weightSum)
 * so overlapping green roads ALWAYS stay green (never additive purple blow-out),
 * while running ~15-20x faster than a 2D per-point splat loop.
 */
export function renderCfdAveragedRaster(
  gridData: TrafficGridResponse | null,
  width = 440,
  height = 268
): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx || !gridData || gridData.features.length === 0) {
    return canvas.toDataURL('image/png');
  }

  const size = width * height;
  const rawScore = new Float32Array(size);
  const rawWeight = new Float32Array(size);

  const lngSpan = SG_RASTER_BOUNDS.maxLng - SG_RASTER_BOUNDS.minLng;
  const latSpan = SG_RASTER_BOUNDS.maxLat - SG_RASTER_BOUNDS.minLat;

  // Step 1: O(N) direct splat into pixel grid
  for (let i = 0; i < gridData.features.length; i++) {
    const f = gridData.features[i];
    const [lng, lat] = f.geometry.coordinates;
    const px = Math.round(((lng - SG_RASTER_BOUNDS.minLng) / lngSpan) * (width - 1));
    const py = Math.round(((SG_RASTER_BOUNDS.maxLat - lat) / latSpan) * (height - 1));
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    const idx = py * width + px;
    rawScore[idx] += f.properties.congestion_score;
    rawWeight[idx] += 1.0;
  }

  // Step 2: Precompute 1D Gaussian kernel (radius = 5px, sigma = 2.1)
  const radius = 5;
  const sigma = 2.1;
  const kLen = radius * 2 + 1;
  const kernel = new Float32Array(kLen);
  for (let d = -radius; d <= radius; d++) {
    kernel[d + radius] = Math.exp(-(d * d) / (2 * sigma * sigma));
  }

  // Horizontal 1D pass
  const tmpScore = new Float32Array(size);
  const tmpWeight = new Float32Array(size);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let s = 0;
      let w = 0;
      const xStart = x > radius ? x - radius : 0;
      const xEnd = x + radius < width ? x + radius : width - 1;
      for (let xx = xStart; xx <= xEnd; xx++) {
        const rw = rawWeight[row + xx];
        if (rw === 0) continue;
        const kw = kernel[xx - x + radius];
        s += rawScore[row + xx] * kw;
        w += rw * kw;
      }
      tmpScore[row + x] = s;
      tmpWeight[row + x] = w;
    }
  }

  // Vertical 1D pass -> directly color pixels
  const img = ctx.createImageData(width, height);
  const data = img.data;

  for (let y = 0; y < height; y++) {
    const yStart = y > radius ? y - radius : 0;
    const yEnd = y + radius < height ? y + radius : height - 1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let s = 0;
      let w = 0;
      for (let yy = yStart; yy <= yEnd; yy++) {
        const tw = tmpWeight[yy * width + x];
        if (tw === 0) continue;
        const kw = kernel[yy - y + radius];
        s += tmpScore[yy * width + x] * kw;
        w += tw * kw;
      }
      if (w < 0.08) continue;

      const avgScore = s / w;
      const [r, g, b] = sampleColormap(avgScore);
      const edgeAlpha = Math.min(1, (w - 0.08) / 0.55);
      const alpha = Math.round(edgeAlpha * 195);

      const p = (row + x) * 4;
      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = alpha;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}
