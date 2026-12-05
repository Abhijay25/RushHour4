import type { StyleSpecification } from 'maplibre-gl';
import type { BasemapStyle, BoundingBox, CommuterReport, CongestionTier } from '../types/map';

export const SINGAPORE_CENTER: [number, number] = [103.8198, 1.3521];
export const SINGAPORE_DEFAULT_ZOOM = 11.1;

export interface DemoBoxPreset {
  id: string;
  label: string;
  tag: string;
  area: string;
  box: BoundingBox;
}

export const DEMO_BOX_PRESETS: DemoBoxPreset[] = [
  {
    id: 'katong-signals',
    label: 'Signal Timing / Metering',
    tag: 'Signals',
    area: 'Katong / East Coast Rd',
    box: {
      minLng: 103.90383360375466,
      minLat: 1.305095808218482,
      maxLng: 103.9076165574997,
      maxLat: 1.3081634061830414,
    },
  },
  {
    id: 'bugis-lane-add',
    label: 'Lane Increase (+1 Lane)',
    tag: '+1 Lane',
    area: 'Bugis / Bencoolen Link',
    box: {
      minLng: 103.8512,
      minLat: 1.2986,
      maxLng: 103.8562,
      maxLat: 1.3028,
    },
  },
  {
    id: 'mce-slip-widen',
    label: 'Expressway Slip (+1 Lane)',
    tag: 'One-way',
    area: 'Marina Coastal / Kallang',
    box: {
      minLng: 103.8708,
      minLat: 1.2905,
      maxLng: 103.8752,
      maxLat: 1.2945,
    },
  },
  {
    id: 'toh-tuck-turn-pocket',
    label: 'Dedicated Turn Pocket',
    tag: 'Turn Pocket',
    area: 'Bukit Timah / Toh Tuck',
    box: {
      minLng: 103.753,
      minLat: 1.324,
      maxLng: 103.758,
      maxLat: 1.328,
    },
  },
];

export const DEMO_DEFAULT_BOX: BoundingBox = DEMO_BOX_PRESETS[0].box;

// Example commuter reports near each demo box (visual ground-truth context for demo)
export const DEMO_COMMUTER_REPORTS: CommuterReport[] = [
  {
    uploadId: 'demo-katong-01',
    label: 'Unauthorized Drop-off / Queue',
    lat: 1.3068,
    lng: 103.9056,
    summary:
      'Private-hire cars stopping along Chapel Close near East Coast Rd junction blocking kerbside flow during peak hours.',
    createdAt: '2026-12-05T14:12:00+08:00',
  },
  {
    uploadId: 'demo-bugis-01',
    label: 'Illegal Parking / Bottleneck',
    lat: 1.3009,
    lng: 103.8539,
    summary:
      'Delivery vans double-parked along Bencoolen Link squeezing 2 lanes down to 1 and backing up into Bugis.',
    createdAt: '2026-12-05T14:25:00+08:00',
  },
  {
    uploadId: 'demo-mce-01',
    label: 'Slip Road Merge Spillback',
    lat: 1.2918,
    lng: 103.8744,
    summary:
      'Heavy expressway merge queue backing up along the Marina Coastal Expressway slip road.',
    createdAt: '2026-12-05T14:30:00+08:00',
  },
  {
    uploadId: 'demo-tohtuck-01',
    label: 'Turn Queue Blocking Straight Lane',
    lat: 1.3261,
    lng: 103.7554,
    summary:
      'Right-turning vehicles at Toh Tuck Ave overflowing out of the turning lane and stalling through traffic.',
    createdAt: '2026-12-05T14:18:00+08:00',
  },
];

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
