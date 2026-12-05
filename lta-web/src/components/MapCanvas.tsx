import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  buildBasemapStyle,
  SINGAPORE_CENTER,
  SINGAPORE_DEFAULT_ZOOM,
  SINGAPORE_MAX_BOUNDS,
} from '../constants/map';
import { renderCfdAveragedRaster, SG_RASTER_COORDINATES } from '../utils/cfdHeatmap';
import type {
  BasemapStyle,
  BoundingBox,
  CommuterReport,
  TrafficGridResponse,
} from '../types/map';

interface MapCanvasProps {
  basemapStyle: BasemapStyle;
  gridData: TrafficGridResponse | null;
  reports: CommuterReport[];
  activeSnapshotId: string | null;
  isSelectingBox: boolean;
  selectedBox: BoundingBox | null;
  onBoxSelected: (box: BoundingBox) => void;
}

const CFD_RASTER_SOURCE_ID = 'traffic-cfd-raster-source';
const CFD_RASTER_LAYER_ID = 'traffic-cfd-raster-layer';

const ROADS_SOURCE_ID = 'traffic-viewport-roads-source';
const ROADS_LINE_LAYER_ID = 'traffic-viewport-roads-line';

const REPORTS_SOURCE_ID = 'commuter-reports-source';
const REPORTS_HALO_LAYER_ID = 'commuter-reports-halo';
const REPORTS_PIN_LAYER_ID = 'commuter-reports-pin';

const BBOX_SOURCE_ID = 'selection-bbox-source';
const BBOX_FILL_LAYER_ID = 'selection-bbox-fill';
const BBOX_LINE_LAYER_ID = 'selection-bbox-line';

const ROAD_ZOOM_THRESHOLD = 13.2;

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

const CONGESTION_COLOR_EXPR: maplibregl.ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['get', 'congestion_score'],
  0.0,
  '#FFFFFF',
  0.2,
  '#2ECC71',
  0.42,
  '#F1C40F',
  0.62,
  '#E67E22',
  0.8,
  '#E74C3C',
  0.94,
  '#8E44AD',
];

function bboxToGeoJSON(box: BoundingBox | null): GeoJSON.FeatureCollection {
  if (!box) return EMPTY_FC;
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [box.minLng, box.minLat],
              [box.maxLng, box.minLat],
              [box.maxLng, box.maxLat],
              [box.minLng, box.maxLat],
              [box.minLng, box.minLat],
            ],
          ],
        },
      },
    ],
  };
}

function ensureTrafficLayers(
  map: maplibregl.Map,
  rasterUrl: string,
  roadsGeoJson: GeoJSON.FeatureCollection
) {
  // 1. Zoomed-out CFD-style truly-averaged 2D raster heatmap (on top of basemap, translucent)
  if (!map.getSource(CFD_RASTER_SOURCE_ID)) {
    map.addSource(CFD_RASTER_SOURCE_ID, {
      type: 'image',
      url: rasterUrl,
      coordinates: SG_RASTER_COORDINATES,
    });
  }

  if (!map.getLayer(CFD_RASTER_LAYER_ID)) {
    map.addLayer({
      id: CFD_RASTER_LAYER_ID,
      type: 'raster',
      source: CFD_RASTER_SOURCE_ID,
      paint: {
        'raster-resampling': 'linear',
        'raster-opacity': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10.5,
          0.55,
          13.0,
          0.48,
          13.8,
          0.0,
        ],
      },
    });
  }

  // 2. Zoomed-in OSM curved roads (on top of basemap, clean translucent highlight)
  if (!map.getSource(ROADS_SOURCE_ID)) {
    map.addSource(ROADS_SOURCE_ID, {
      type: 'geojson',
      data: roadsGeoJson,
    });
  }

  if (!map.getLayer(ROADS_LINE_LAYER_ID)) {
    map.addLayer({
      id: ROADS_LINE_LAYER_ID,
      type: 'line',
      source: ROADS_SOURCE_ID,
      minzoom: 13.0,
      layout: {
        'line-cap': 'butt',
        'line-join': 'round',
      },
      paint: {
        'line-color': CONGESTION_COLOR_EXPR,
        'line-width': ['interpolate', ['linear'], ['zoom'], 13.0, 2.5, 15.0, 4.5, 17.5, 7.5],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 13.0, 0.0, 13.6, 0.72],
      },
    });
  }
}

function reportsToGeoJSON(reports: CommuterReport[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: reports.map((r) => ({
      type: 'Feature',
      properties: {
        uploadId: r.uploadId,
        label: r.label,
        summary: r.summary,
        createdAt: r.createdAt,
      },
      geometry: {
        type: 'Point',
        coordinates: [r.lng, r.lat],
      },
    })),
  };
}

function ensureReportsLayers(map: maplibregl.Map, reports: CommuterReport[]) {
  if (!map.getSource(REPORTS_SOURCE_ID)) {
    map.addSource(REPORTS_SOURCE_ID, {
      type: 'geojson',
      data: reportsToGeoJSON(reports),
    });
  }
  if (!map.getLayer(REPORTS_HALO_LAYER_ID)) {
    map.addLayer({
      id: REPORTS_HALO_LAYER_ID,
      type: 'circle',
      source: REPORTS_SOURCE_ID,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10.5, 9, 15, 14],
        'circle-color': '#22d3ee',
        'circle-opacity': 0.28,
      },
    });
  }
  if (!map.getLayer(REPORTS_PIN_LAYER_ID)) {
    map.addLayer({
      id: REPORTS_PIN_LAYER_ID,
      type: 'circle',
      source: REPORTS_SOURCE_ID,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10.5, 4.5, 15, 6.5],
        'circle-color': '#06b6d4',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2,
      },
    });
  }
}

function ensureSelectionLayers(map: maplibregl.Map, box: BoundingBox | null) {
  if (!map.getSource(BBOX_SOURCE_ID)) {
    map.addSource(BBOX_SOURCE_ID, {
      type: 'geojson',
      data: bboxToGeoJSON(box),
    });
  }
  if (!map.getLayer(BBOX_FILL_LAYER_ID)) {
    map.addLayer({
      id: BBOX_FILL_LAYER_ID,
      type: 'fill',
      source: BBOX_SOURCE_ID,
      paint: {
        'fill-color': '#38bdf8',
        'fill-opacity': 0.14,
      },
    });
  }
  if (!map.getLayer(BBOX_LINE_LAYER_ID)) {
    map.addLayer({
      id: BBOX_LINE_LAYER_ID,
      type: 'line',
      source: BBOX_SOURCE_ID,
      paint: {
        'line-color': '#38bdf8',
        'line-width': 2,
        'line-dasharray': [3, 2],
      },
    });
  }
}

function congestionLabel(score: number): { text: string; color: string } {
  if (score >= 0.9) return { text: 'Gridlock', color: '#a855f7' };
  if (score >= 0.75) return { text: 'Congested', color: '#ef4444' };
  if (score >= 0.55) return { text: 'Heavy', color: '#f97316' };
  if (score >= 0.35) return { text: 'Moderate', color: '#eab308' };
  if (score >= 0.15) return { text: 'Smooth', color: '#22c55e' };
  return { text: 'Free Flow', color: '#f8fafc' };
}

export function MapCanvas({
  basemapStyle,
  gridData,
  reports,
  activeSnapshotId,
  isSelectingBox,
  selectedBox,
  onBoxSelected,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const currentStyleRef = useRef<BasemapStyle>(basemapStyle);

  const rasterUrl = useMemo(() => renderCfdAveragedRaster(gridData), [gridData]);
  const rasterUrlRef = useRef<string>(rasterUrl);
  rasterUrlRef.current = rasterUrl;

  const roadsGeoJsonRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const reportsRef = useRef<CommuterReport[]>(reports);
  reportsRef.current = reports;
  const snapshotIdRef = useRef<string | null>(activeSnapshotId);
  snapshotIdRef.current = activeSnapshotId;

  const selectedBoxRef = useRef<BoundingBox | null>(selectedBox);
  selectedBoxRef.current = selectedBox;

  const isSelectingRef = useRef<boolean>(isSelectingBox);
  isSelectingRef.current = isSelectingBox;

  const fetchAbortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const [dragRect, setDragRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const fetchViewportRoads = (map: maplibregl.Map) => {
    if (map.getZoom() < ROAD_ZOOM_THRESHOLD) return;
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);

    debounceTimerRef.current = window.setTimeout(async () => {
      if (!mapRef.current || mapRef.current.getZoom() < ROAD_ZOOM_THRESHOLD) return;
      const bounds = mapRef.current.getBounds();
      const params = new URLSearchParams({
        min_lng: bounds.getWest().toFixed(5),
        min_lat: bounds.getSouth().toFixed(5),
        max_lng: bounds.getEast().toFixed(5),
        max_lat: bounds.getNorth().toFixed(5),
      });
      if (snapshotIdRef.current) {
        params.set('snapshot_id', snapshotIdRef.current);
      }

      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      try {
        const res = await fetch(`/api/traffic/roads/viewport?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const fc = (await res.json()) as GeoJSON.FeatureCollection;
        roadsGeoJsonRef.current = fc;
        const source = mapRef.current?.getSource(ROADS_SOURCE_ID) as
          | maplibregl.GeoJSONSource
          | undefined;
        source?.setData(fc);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          console.error(err);
        }
      }
    }, 220);
  };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: buildBasemapStyle(basemapStyle),
      center: SINGAPORE_CENTER,
      zoom: SINGAPORE_DEFAULT_ZOOM,
      minZoom: 10.2,
      maxZoom: 19,
      maxBounds: SINGAPORE_MAX_BOUNDS,
      attributionControl: { compact: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 10,
      className: 'rushhour-popup',
    });
    popupRef.current = popup;

    map.on('style.load', () => {
      ensureTrafficLayers(map, rasterUrlRef.current, roadsGeoJsonRef.current);
      ensureReportsLayers(map, reportsRef.current);
      ensureSelectionLayers(map, selectedBoxRef.current);
      fetchViewportRoads(map);
    });

    map.on('moveend', () => {
      fetchViewportRoads(map);
    });

    map.on('mousemove', ROADS_LINE_LAYER_ID, (e) => {
      if (isSelectingRef.current || map.getZoom() < ROAD_ZOOM_THRESHOLD) {
        popup.remove();
        return;
      }
      const feature = e.features?.[0];
      if (!feature || !feature.properties) return;

      map.getCanvas().style.cursor = 'pointer';
      const p = feature.properties as Record<string, string | number>;
      const score = Number(p.congestion_score ?? 0);
      const badge = congestionLabel(score);

      popup
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-family:ui-sans-serif,system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:8px 10px;border-radius:8px;border:1px solid #334155;font-size:11px;min-width:170px;">
            <div style="font-weight:600;color:#f8fafc;margin-bottom:2px;">${p.road_name}</div>
            <div style="color:#94a3b8;font-size:10px;margin-bottom:6px;">${p.road_category} · ${p.lanes} lanes</div>
            <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:2px;">
              <span style="color:#94a3b8;">Avg Speed</span>
              <span style="font-family:monospace;color:#f8fafc;">${p.avg_speed_kmh} / ${p.max_speed_kmh} km/h</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:2px;">
              <span style="color:#94a3b8;">Density</span>
              <span style="font-family:monospace;color:#f8fafc;">${p.density_veh_km} veh/km</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;margin-top:4px;padding-top:4px;border-top:1px solid #1e293b;">
              <span style="color:#94a3b8;">Status</span>
              <span style="font-weight:600;color:${badge.color};">${badge.text} (${Math.round(score * 100)}%)</span>
            </div>
          </div>`
        )
        .addTo(map);
    });

    map.on('mouseleave', ROADS_LINE_LAYER_ID, () => {
      if (!isSelectingRef.current) {
        map.getCanvas().style.cursor = '';
      }
      popup.remove();
    });

    map.on('mousemove', REPORTS_PIN_LAYER_ID, (e) => {
      if (isSelectingRef.current) {
        popup.remove();
        return;
      }
      const feature = e.features?.[0];
      if (!feature || !feature.properties) return;

      map.getCanvas().style.cursor = 'pointer';
      const p = feature.properties as Record<string, string>;
      popup
        .setLngLat(e.lngLat)
        .setHTML(
          `<div style="font-family:ui-sans-serif,system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:8px 10px;border-radius:8px;border:1px solid #06b6d4;font-size:11px;max-width:220px;">
            <div style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#22d3ee;margin-bottom:2px;">Commuter Report</div>
            <div style="font-weight:600;color:#f8fafc;margin-bottom:4px;">${p.label || 'Traffic Incident'}</div>
            <div style="color:#cbd5e1;line-height:1.4;">${p.summary || ''}</div>
          </div>`
        )
        .addTo(map);
    });

    map.on('mouseleave', REPORTS_PIN_LAYER_ID, () => {
      if (!isSelectingRef.current) {
        map.getCanvas().style.cursor = '';
      }
      popup.remove();
    });

    mapRef.current = map;

    return () => {
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
      fetchAbortRef.current?.abort();
      popup.remove();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Switch basemap style
  useEffect(() => {
    const map = mapRef.current;
    if (!map || currentStyleRef.current === basemapStyle) return;
    currentStyleRef.current = basemapStyle;
    map.setStyle(buildBasemapStyle(basemapStyle));
  }, [basemapStyle]);

  // Update zoomed-out CFD averaged raster image & refresh zoomed-in roads when snapshot changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    ensureTrafficLayers(map, rasterUrl, roadsGeoJsonRef.current);
    const imgSource = map.getSource(CFD_RASTER_SOURCE_ID) as maplibregl.ImageSource | undefined;
    imgSource?.updateImage({ url: rasterUrl, coordinates: SG_RASTER_COORDINATES });
    fetchViewportRoads(map);
  }, [rasterUrl, activeSnapshotId]);

  // Update commuter report pins GeoJSON
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    ensureReportsLayers(map, reports);
    const source = map.getSource(REPORTS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    source?.setData(reportsToGeoJSON(reports));
  }, [reports]);

  // Update selection box GeoJSON
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    ensureSelectionLayers(map, selectedBox);
    const source = map.getSource(BBOX_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    source?.setData(bboxToGeoJSON(selectedBox));
  }, [selectedBox]);

  // Disable map drag-pan while drawing a selection box
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (isSelectingBox) {
      map.dragPan.disable();
      popupRef.current?.remove();
    } else {
      map.dragPan.enable();
      setDragRect(null);
      dragStartRef.current = null;
    }
  }, [isSelectingBox]);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSelectingBox || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    dragStartRef.current = { x, y };
    setDragRect({ left: x, top: y, width: 0, height: 0 });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSelectingBox || !dragStartRef.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const start = dragStartRef.current;
    setDragRect({
      left: Math.min(start.x, x),
      top: Math.min(start.y, y),
      width: Math.abs(x - start.x),
      height: Math.abs(y - start.y),
    });
  };

  const handleMouseUp = () => {
    if (!isSelectingBox || !dragStartRef.current || !dragRect || !mapRef.current) {
      dragStartRef.current = null;
      setDragRect(null);
      return;
    }

    if (dragRect.width >= 12 && dragRect.height >= 12) {
      const map = mapRef.current;
      const sw = map.unproject([dragRect.left, dragRect.top + dragRect.height]);
      const ne = map.unproject([dragRect.left + dragRect.width, dragRect.top]);
      onBoxSelected({
        minLng: Math.min(sw.lng, ne.lng),
        minLat: Math.min(sw.lat, ne.lat),
        maxLng: Math.max(sw.lng, ne.lng),
        maxLat: Math.max(sw.lat, ne.lat),
      });
    }

    dragStartRef.current = null;
    setDragRect(null);
  };

  return (
    <div
      className={`relative h-full w-full ${isSelectingBox ? 'cursor-crosshair select-none' : ''}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      <div ref={containerRef} className="h-full w-full" />

      {dragRect && (
        <div
          className="pointer-events-none absolute z-20 border-2 border-dashed border-sky-400 bg-sky-400/15"
          style={{
            left: dragRect.left,
            top: dragRect.top,
            width: dragRect.width,
            height: dragRect.height,
          }}
        />
      )}

      {isSelectingBox && (
        <div className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full border border-sky-500/40 bg-slate-950/90 px-3.5 py-1.5 text-xs font-medium text-sky-300 shadow-lg backdrop-blur">
          Click and drag on the map to highlight an area for analysis
        </div>
      )}
    </div>
  );
}
