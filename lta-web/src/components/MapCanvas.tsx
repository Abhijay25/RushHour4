import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Loader2 } from 'lucide-react';
import {
  buildBasemapStyle,
  SINGAPORE_CENTER,
  SINGAPORE_DEFAULT_ZOOM,
  SINGAPORE_MAX_BOUNDS,
} from '../constants/map';
import { renderCfdAveragedRaster, SG_RASTER_COORDINATES } from '../utils/cfdHeatmap';
import { LayoutBlueprintOverlay, type ScreenBoxRect } from './LayoutBlueprintOverlay';
import type {
  BasemapStyle,
  BoundingBox,
  CommuterReport,
  LayoutBlueprint,
  TrafficGridResponse,
} from '../types/map';

interface MapCanvasProps {
  basemapStyle: BasemapStyle;
  gridData: TrafficGridResponse | null;
  reports: CommuterReport[];
  activeSnapshotId: string | null;
  loadingHeatmap: boolean;
  isSelectingBox: boolean;
  selectedBox: BoundingBox | null;
  focusBoxSignal: number;
  focalPoint: { lng: number; lat: number; label: string; escalated: boolean } | null;
  layoutBlueprint: LayoutBlueprint | null;
  onCancelSelectBox: () => void;
  onOpenBlueprint: () => void;
  onCloseBlueprint: () => void;
  onBoxSelected: (box: BoundingBox) => void;
  onZoomModeChange: (isRoadZoom: boolean) => void;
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

const SUGGESTION_PIN_SOURCE_ID = 'suggestion-focal-pin-source';
const SUGGESTION_PIN_HALO_ID = 'suggestion-focal-pin-halo';
const SUGGESTION_PIN_DOT_ID = 'suggestion-focal-pin-dot';

const ROAD_ZOOM_THRESHOLD = 13.2;

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

const CONGESTION_COLOR_EXPR: maplibregl.ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['get', 'congestion_score'],
  0.0,
  '#E2E8F0',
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

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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
  rasterUrl: string | null,
  roadsGeoJson: GeoJSON.FeatureCollection
) {
  if (rasterUrl) {
    if (!map.getSource(CFD_RASTER_SOURCE_ID)) {
      map.addSource(CFD_RASTER_SOURCE_ID, {
        type: 'image',
        url: rasterUrl,
        coordinates: SG_RASTER_COORDINATES,
      });
    }

    if (!map.getLayer(CFD_RASTER_LAYER_ID)) {
      const beforeId = map.getLayer(ROADS_LINE_LAYER_ID) ? ROADS_LINE_LAYER_ID : undefined;
      map.addLayer(
        {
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
        },
        beforeId
      );
    }
  }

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

function focalPinToGeoJSON(
  pin: { lng: number; lat: number; label: string; escalated: boolean } | null
): GeoJSON.FeatureCollection {
  if (!pin) return EMPTY_FC;
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { label: pin.label, escalated: pin.escalated ? 1 : 0 },
        geometry: {
          type: 'Point',
          coordinates: [pin.lng, pin.lat],
        },
      },
    ],
  };
}

function ensureSuggestionPinLayers(
  map: maplibregl.Map,
  pin: { lng: number; lat: number; label: string; escalated: boolean } | null
) {
  if (!map.getSource(SUGGESTION_PIN_SOURCE_ID)) {
    map.addSource(SUGGESTION_PIN_SOURCE_ID, {
      type: 'geojson',
      data: focalPinToGeoJSON(pin),
    });
  }
  if (!map.getLayer(SUGGESTION_PIN_HALO_ID)) {
    map.addLayer({
      id: SUGGESTION_PIN_HALO_ID,
      type: 'circle',
      source: SUGGESTION_PIN_SOURCE_ID,
      paint: {
        'circle-radius': 16,
        'circle-color': ['case', ['==', ['get', 'escalated'], 1], '#f59e0b', '#10b981'],
        'circle-opacity': 0.3,
      },
    });
  }
  if (!map.getLayer(SUGGESTION_PIN_DOT_ID)) {
    map.addLayer({
      id: SUGGESTION_PIN_DOT_ID,
      type: 'circle',
      source: SUGGESTION_PIN_SOURCE_ID,
      paint: {
        'circle-radius': 7,
        'circle-color': ['case', ['==', ['get', 'escalated'], 1], '#f59e0b', '#10b981'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2.5,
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
  loadingHeatmap,
  isSelectingBox,
  selectedBox,
  focusBoxSignal,
  focalPoint,
  layoutBlueprint,
  onCancelSelectBox,
  onOpenBlueprint,
  onCloseBlueprint,
  onBoxSelected,
  onZoomModeChange,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef<boolean>(false);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const currentStyleRef = useRef<BasemapStyle>(basemapStyle);

  const rasterCacheRef = useRef<Map<string, string>>(new Map());
  const rasterUrl = useMemo<string | null>(() => {
    if (!gridData || gridData.features.length === 0) return null;
    const snapId = gridData.snapshot?.snapshot_id;
    if (snapId) {
      const cached = rasterCacheRef.current.get(snapId);
      if (cached) return cached;
    }
    const rendered = renderCfdAveragedRaster(gridData);
    if (snapId) {
      rasterCacheRef.current.set(snapId, rendered);
    }
    return rendered;
  }, [gridData]);
  const rasterUrlRef = useRef<string | null>(rasterUrl);
  rasterUrlRef.current = rasterUrl;

  const roadsGeoJsonRef = useRef<GeoJSON.FeatureCollection>(EMPTY_FC);
  const reportsRef = useRef<CommuterReport[]>(reports);
  reportsRef.current = reports;

  const snapshotIdRef = useRef<string | null>(activeSnapshotId);
  snapshotIdRef.current = activeSnapshotId;

  const selectedBoxRef = useRef<BoundingBox | null>(selectedBox);
  selectedBoxRef.current = selectedBox;

  const focalPointRef = useRef(focalPoint);
  focalPointRef.current = focalPoint;

  const onOpenBlueprintRef = useRef(onOpenBlueprint);
  onOpenBlueprintRef.current = onOpenBlueprint;

  const isSelectingRef = useRef<boolean>(isSelectingBox);
  isSelectingRef.current = isSelectingBox;

  const onZoomModeRef = useRef(onZoomModeChange);
  onZoomModeRef.current = onZoomModeChange;

  const fetchAbortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const [dragRect, setDragRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    widthKm: number;
    heightKm: number;
  } | null>(null);
  const dragRectRef = useRef(dragRect);
  dragRectRef.current = dragRect;

  const [boxScreenRect, setBoxScreenRect] = useState<ScreenBoxRect | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const syncBoxScreenRect = useCallback(
    (map: maplibregl.Map | null, box: BoundingBox | null) => {
      if (!map || !box || !containerRef.current) {
        setBoxScreenRect(null);
        return;
      }
      const nw = map.project([box.minLng, box.maxLat]);
      const se = map.project([box.maxLng, box.minLat]);
      const rect = containerRef.current.getBoundingClientRect();
      setBoxScreenRect({
        left: Math.min(nw.x, se.x),
        top: Math.min(nw.y, se.y),
        width: Math.abs(se.x - nw.x),
        height: Math.abs(se.y - nw.y),
        containerWidth: rect.width,
        containerHeight: rect.height,
      });
    },
    []
  );

  const fetchViewportRoads = useCallback((map: maplibregl.Map) => {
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
    }, 90);
  }, []);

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
      styleReadyRef.current = true;
      ensureTrafficLayers(map, rasterUrlRef.current, roadsGeoJsonRef.current);
      ensureReportsLayers(map, reportsRef.current);
      ensureSelectionLayers(map, selectedBoxRef.current);
      ensureSuggestionPinLayers(map, focalPointRef.current);
      fetchViewportRoads(map);
    });

    map.on('move', () => {
      syncBoxScreenRect(map, selectedBoxRef.current);
    });

    map.on('zoom', () => {
      onZoomModeRef.current(map.getZoom() >= ROAD_ZOOM_THRESHOLD);
    });

    map.on('resize', () => {
      syncBoxScreenRect(map, selectedBoxRef.current);
    });

    map.on('moveend', () => {
      onZoomModeRef.current(map.getZoom() >= ROAD_ZOOM_THRESHOLD);
      fetchViewportRoads(map);
      syncBoxScreenRect(map, selectedBoxRef.current);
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
          `<div style="font-family:ui-sans-serif,system-ui,sans-serif;background:rgba(15,23,42,0.95);color:#e2e8f0;padding:8px 10px;border-radius:10px;border:1px solid #334155;font-size:11px;min-width:176px;box-shadow:0 12px 24px rgba(0,0,0,0.45);">
            <div style="font-weight:600;color:#f8fafc;margin-bottom:2px;">${escapeHtml(p.road_name)}</div>
            <div style="color:#94a3b8;font-size:11px;margin-bottom:6px;">${escapeHtml(p.road_category)} · ${escapeHtml(p.lanes)} lanes</div>
            <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:2px;font-variant-numeric:tabular-nums;">
              <span style="color:#94a3b8;">Avg Speed</span>
              <span style="font-family:monospace;color:#f8fafc;">${escapeHtml(p.avg_speed_kmh)} / ${escapeHtml(p.max_speed_kmh)} km/h</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:12px;margin-bottom:2px;font-variant-numeric:tabular-nums;">
              <span style="color:#94a3b8;">Density</span>
              <span style="font-family:monospace;color:#f8fafc;">${escapeHtml(p.density_veh_km)} veh/km</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;margin-top:5px;padding-top:5px;border-top:1px solid #1e293b;font-variant-numeric:tabular-nums;">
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
          `<div style="font-family:ui-sans-serif,system-ui,sans-serif;background:rgba(15,23,42,0.95);color:#e2e8f0;padding:8px 10px;border-radius:10px;border:1px solid rgba(6,182,212,0.6);font-size:11px;max-width:230px;box-shadow:0 12px 24px rgba(0,0,0,0.45);">
            <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#22d3ee;margin-bottom:2px;">Commuter Report</div>
            <div style="font-weight:600;color:#f8fafc;margin-bottom:4px;">${escapeHtml(p.label || 'Traffic Incident')}</div>
            <div style="color:#cbd5e1;line-height:1.4;">${escapeHtml(p.summary || '')}</div>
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

    map.on('click', SUGGESTION_PIN_DOT_ID, () => {
      onOpenBlueprintRef.current();
    });

    map.on('mouseenter', SUGGESTION_PIN_DOT_ID, () => {
      if (!isSelectingRef.current) {
        map.getCanvas().style.cursor = 'pointer';
      }
    });

    map.on('mouseleave', SUGGESTION_PIN_DOT_ID, () => {
      if (!isSelectingRef.current) {
        map.getCanvas().style.cursor = '';
      }
    });

    mapRef.current = map;

    return () => {
      styleReadyRef.current = false;
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
      fetchAbortRef.current?.abort();
      popup.remove();
      map.remove();
      mapRef.current = null;
    };
  }, [fetchViewportRoads, syncBoxScreenRect]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || currentStyleRef.current === basemapStyle) return;
    currentStyleRef.current = basemapStyle;
    styleReadyRef.current = false;
    map.setStyle(buildBasemapStyle(basemapStyle));
  }, [basemapStyle]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    try {
      const existed = Boolean(map.getSource(CFD_RASTER_SOURCE_ID));
      ensureTrafficLayers(map, rasterUrl, roadsGeoJsonRef.current);
      if (existed && rasterUrl) {
        const imgSource = map.getSource(CFD_RASTER_SOURCE_ID) as
          | maplibregl.ImageSource
          | undefined;
        imgSource?.updateImage({ url: rasterUrl, coordinates: SG_RASTER_COORDINATES });
      }
      // Keep pins & selection box cleanly on top of the raster layer
      ensureReportsLayers(map, reportsRef.current);
      ensureSelectionLayers(map, selectedBoxRef.current);
      ensureSuggestionPinLayers(map, focalPointRef.current);
      fetchViewportRoads(map);
    } catch (err) {
      console.warn('Heatmap raster update deferred:', err);
    }
  }, [rasterUrl, activeSnapshotId, fetchViewportRoads]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    ensureReportsLayers(map, reports);
    const source = map.getSource(REPORTS_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    source?.setData(reportsToGeoJSON(reports));
  }, [reports]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    ensureSuggestionPinLayers(map, focalPoint);
    const source = map.getSource(SUGGESTION_PIN_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    source?.setData(focalPinToGeoJSON(focalPoint));
  }, [focalPoint]);

  useEffect(() => {
    const map = mapRef.current;
    syncBoxScreenRect(map, selectedBox);
    if (!map || !styleReadyRef.current) return;
    ensureSelectionLayers(map, selectedBox);
    const source = map.getSource(BBOX_SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    source?.setData(bboxToGeoJSON(selectedBox));
  }, [selectedBox, syncBoxScreenRect]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedBox || focusBoxSignal === 0) return;
    map.fitBounds(
      [
        [selectedBox.minLng, selectedBox.minLat],
        [selectedBox.maxLng, selectedBox.maxLat],
      ],
      { padding: 120, maxZoom: 16.2, duration: 900 }
    );
  }, [focusBoxSignal]);

  const finishDrag = useCallback(() => {
    const currentRect = dragRectRef.current;
    if (!isSelectingRef.current || !dragStartRef.current || !currentRect || !mapRef.current) {
      dragStartRef.current = null;
      setDragRect(null);
      return;
    }

    if (currentRect.width >= 12 && currentRect.height >= 12) {
      const map = mapRef.current;
      const sw = map.unproject([currentRect.left, currentRect.top + currentRect.height]);
      const ne = map.unproject([currentRect.left + currentRect.width, currentRect.top]);
      onBoxSelected({
        minLng: Math.min(sw.lng, ne.lng),
        minLat: Math.min(sw.lat, ne.lat),
        maxLng: Math.max(sw.lng, ne.lng),
        maxLat: Math.max(sw.lat, ne.lat),
      });
    }

    dragStartRef.current = null;
    setDragRect(null);
  }, [onBoxSelected]);

  // Global mouseup & Escape listeners during box selection so dragging outside canvas never sticks
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!isSelectingBox) {
      map.dragPan.enable();
      setDragRect(null);
      dragStartRef.current = null;
      return;
    }

    map.dragPan.disable();
    popupRef.current?.remove();

    const handleWindowMouseUp = () => finishDrag();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dragStartRef.current = null;
        setDragRect(null);
        onCancelSelectBox();
      }
    };

    window.addEventListener('mouseup', handleWindowMouseUp);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mouseup', handleWindowMouseUp);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isSelectingBox, finishDrag, onCancelSelectBox]);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSelectingBox || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    dragStartRef.current = { x, y };
    setDragRect({ left: x, top: y, width: 0, height: 0, widthKm: 0, heightKm: 0 });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isSelectingBox || !dragStartRef.current || !containerRef.current || !mapRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const start = dragStartRef.current;

    const left = Math.min(start.x, x);
    const top = Math.min(start.y, y);
    const width = Math.abs(x - start.x);
    const height = Math.abs(y - start.y);

    const sw = mapRef.current.unproject([left, top + height]);
    const ne = mapRef.current.unproject([left + width, top]);
    const midLatRad = (((sw.lat + ne.lat) / 2) * Math.PI) / 180;
    const heightKm = Math.abs(ne.lat - sw.lat) * 111.32;
    const widthKm = Math.abs(ne.lng - sw.lng) * 111.32 * Math.cos(midLatRad);

    setDragRect({ left, top, width, height, widthKm, heightKm });
  };

  const exceedsDragLimit = dragRect ? dragRect.widthKm > 2.0 || dragRect.heightKm > 2.0 : false;

  return (
    <div
      className={`relative h-full w-full ${isSelectingBox ? 'cursor-crosshair select-none' : ''}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Subtle top-right traffic loading pill */}
      {loadingHeatmap && (
        <div className="pointer-events-none absolute top-3 right-3 z-20 flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-950/90 px-3 py-1 text-[11px] font-medium text-slate-300 shadow-lg backdrop-blur">
          <Loader2 className="h-3 w-3 animate-spin text-sky-400" />
          <span>Updating traffic…</span>
        </div>
      )}

      {/* Live drag box + real-time km x km pill */}
      {dragRect && (
        <>
          <div
            className={`pointer-events-none absolute z-20 border-2 border-dashed ${
              exceedsDragLimit
                ? 'border-amber-400 bg-amber-400/10'
                : 'border-sky-400 bg-sky-400/15'
            }`}
            style={{
              left: dragRect.left,
              top: dragRect.top,
              width: dragRect.width,
              height: dragRect.height,
            }}
          />
          {dragRect.width > 16 && dragRect.height > 16 && (
            <div
              className={`pointer-events-none absolute z-30 rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums shadow-lg backdrop-blur ${
                exceedsDragLimit
                  ? 'border-amber-500/50 bg-slate-950/95 text-amber-300'
                  : 'border-slate-700 bg-slate-950/95 text-slate-100'
              }`}
              style={{
                left: dragRect.left + dragRect.width / 2,
                top: Math.max(8, dragRect.top - 28),
                transform: 'translateX(-50%)',
              }}
            >
              {dragRect.widthKm.toFixed(2)} × {dragRect.heightKm.toFixed(2)} km
            </div>
          )}
        </>
      )}

      {isSelectingBox && (
        <div className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full border border-slate-700 bg-slate-950/95 px-3.5 py-1.5 text-xs font-medium text-slate-200 shadow-lg backdrop-blur">
          Click and drag to select an area · Press <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">Esc</kbd> to cancel
        </div>
      )}

      {layoutBlueprint && boxScreenRect && !isSelectingBox && (
        <LayoutBlueprintOverlay
          blueprint={layoutBlueprint}
          boxRect={boxScreenRect}
          onClose={onCloseBlueprint}
        />
      )}
    </div>
  );
}
