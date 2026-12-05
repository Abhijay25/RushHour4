import type { StyleSpecification } from 'maplibre-gl';
import type { BasemapStyle, CongestionTier } from '../types/map';

export const SINGAPORE_CENTER: [number, number] = [103.8198, 1.3521];
export const SINGAPORE_DEFAULT_ZOOM = 11.1;

export const SINGAPORE_MAX_BOUNDS: [[number, number], [number, number]] = [
  [103.45, 1.08],
  [104.2, 1.56],
];

export const BASEMAP_STYLES: { id: BasemapStyle; label: string; description: string }[] = [
  { id: 'OneMapGrey', label: 'OneMap Grey', description: 'Clean monochrome OneMap SG (best for heatmap)' },
  { id: 'OneMapNight', label: 'OneMap Night', description: 'Dark OneMap SG' },
  { id: 'OneMapDefault', label: 'OneMap SG', description: 'Standard OneMap SG' },
  { id: 'Dark', label: 'Minimal Dark', description: 'Minimal OpenFreeMap dark canvas' },
];

export function buildBasemapStyle(style: BasemapStyle): string | StyleSpecification {
  if (style === 'Dark') {
    return 'https://tiles.openfreemap.org/styles/dark';
  }

  const oneMapVariant =
    style === 'OneMapGrey' ? 'Grey' : style === 'OneMapNight' ? 'Night' : 'Default';
  return {
    version: 8,
    sources: {
      basemap: {
        type: 'raster',
        tiles: [`https://www.onemap.gov.sg/maps/tiles/${oneMapVariant}/{z}/{x}/{y}.png`],
        tileSize: 256,
        minzoom: 11,
        maxzoom: 19,
        attribution:
          'Map data &copy; contributors, <a href="https://www.sla.gov.sg/" target="_blank" rel="noreferrer">Singapore Land Authority</a> | OneMap',
      },
    },
    layers: [{ id: 'basemap-layer', type: 'raster', source: 'basemap' }],
  };
}

export const CONGESTION_SCALE: CongestionTier[] = [
  { label: 'Free Flow', range: '0.00 – 0.15', color: '#FFFFFF', minScore: 0.0 },
  { label: 'Smooth', range: '0.15 – 0.35', color: '#2ECC71', minScore: 0.15 },
  { label: 'Moderate', range: '0.35 – 0.55', color: '#F1C40F', minScore: 0.35 },
  { label: 'Heavy', range: '0.55 – 0.75', color: '#E67E22', minScore: 0.55 },
  { label: 'Congested', range: '0.75 – 0.90', color: '#E74C3C', minScore: 0.75 },
  { label: 'Gridlock', range: '0.90 – 1.00', color: '#8E44AD', minScore: 0.9 },
];
