import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  MapPin,
  TrafficCone,
  X,
} from 'lucide-react';
import type { LaneSchematic, LayoutBlueprint } from '../types/map';

export interface ScreenBoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
  containerWidth: number;
  containerHeight: number;
}

interface LayoutBlueprintOverlayProps {
  blueprint: LayoutBlueprint;
  boxRect: ScreenBoxRect;
  onClose: () => void;
}

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:ring-offset-1 focus-visible:ring-offset-slate-950';

// Predicted congestion color scale: lowest congestion = solid White (#FFFFFF), NEVER transparent
const AFTER_VC_COLOR_EXPR: maplibregl.ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['get', 'vc_after'],
  0.0,
  '#FFFFFF',
  0.35,
  '#2ECC71',
  0.6,
  '#F1C40F',
  0.8,
  '#E67E22',
  0.95,
  '#E74C3C',
  1.2,
  '#8E44AD',
];

function statusStyle(status: LaneSchematic['status']): {
  bg: string;
  border: string;
  badge: string;
  badgeText: string;
  stroke: string;
} {
  switch (status) {
    case 'added':
      return {
        bg: 'bg-emerald-500/10',
        border: 'border-emerald-500/40',
        badge: 'bg-emerald-500/20 text-emerald-300',
        badgeText: 'NEW',
        stroke: '#34d399',
      };
    case 'restriped':
      return {
        bg: 'bg-sky-500/10',
        border: 'border-sky-500/40',
        badge: 'bg-sky-500/20 text-sky-300',
        badgeText: 'RESTRIPE',
        stroke: '#38bdf8',
      };
    case 'cleared':
      return {
        bg: 'bg-cyan-500/10',
        border: 'border-cyan-500/40',
        badge: 'bg-cyan-500/20 text-cyan-300',
        badgeText: 'CLEARED',
        stroke: '#22d3ee',
      };
    case 'tidal':
      return {
        bg: 'bg-purple-500/10',
        border: 'border-purple-500/40',
        badge: 'bg-purple-500/20 text-purple-300',
        badgeText: 'TIDAL',
        stroke: '#c084fc',
      };
    default:
      return {
        bg: 'bg-slate-900/90',
        border: 'border-slate-800',
        badge: 'bg-slate-800 text-slate-300',
        badgeText: 'BASE',
        stroke: '#e2e8f0',
      };
  }
}

function LaneArrowsSvg({ lane, stroke }: { lane: LaneSchematic; stroke: string }) {
  if (lane.direction === 'pudo_bay') {
    return (
      <svg viewBox="0 0 40 48" className="h-9 w-8" aria-hidden="true">
        <rect
          x="6"
          y="6"
          width="28"
          height="36"
          rx="5"
          fill="none"
          stroke={stroke}
          strokeWidth="2"
          strokeDasharray="4 3"
        />
        <text
          x="20"
          y="29"
          textAnchor="middle"
          fill={stroke}
          fontSize="14"
          fontWeight="700"
          fontFamily="ui-monospace, monospace"
        >
          P
        </text>
      </svg>
    );
  }

  const hasLeft = lane.movements.includes('left');
  const hasStraight = lane.movements.includes('straight');
  const hasRight = lane.movements.includes('right');
  const isTidal = lane.direction === 'reversible';

  return (
    <svg viewBox="0 0 44 48" className="h-9 w-8" fill="none" aria-hidden="true">
      <line x1="22" y1="42" x2="22" y2="20" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
      {hasStraight && (
        <>
          <line x1="22" y1="22" x2="22" y2="8" stroke={stroke} strokeWidth="2.4" strokeLinecap="round" />
          <polyline
            points="17,13 22,7 27,13"
            stroke={stroke}
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {hasLeft && (
        <>
          <path d="M 22 28 Q 22 18 11 18" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" />
          <polyline
            points="14,14 9,18 14,22"
            stroke={stroke}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {hasRight && (
        <>
          <path d="M 22 28 Q 22 18 33 18" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" />
          <polyline
            points="30,14 35,18 30,22"
            stroke={stroke}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {isTidal && (
        <polyline
          points="17,37 22,43 27,37"
          stroke={stroke}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.75"
        />
      )}
    </svg>
  );
}

export function LayoutBlueprintOverlay({
  blueprint,
  boxRect,
  onClose,
}: LayoutBlueprintOverlayProps) {
  const [showSpecifics, setShowSpecifics] = useState(false);

  const miniMapContainerRef = useRef<HTMLDivElement | null>(null);
  const miniMapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Mount live predicted AFTER-CHANGE road map copy for this exact location
  useEffect(() => {
    if (!miniMapContainerRef.current) return;

    const [minLng, minLat, maxLng, maxLat] = blueprint.preview_bbox;
    const mini = new maplibregl.Map({
      container: miniMapContainerRef.current,
      style: 'https://tiles.openfreemap.org/styles/dark',
      bounds: [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      fitBoundsOptions: { padding: 26, maxZoom: 16.5 },
      attributionControl: false,
      interactive: true,
    });

    mini.on('style.load', () => {
      mini.addSource('preview-roads', {
        type: 'geojson',
        data: blueprint.preview_roads,
      });

      // Surrounding & downstream roads showing predicted AFTER-CHANGE congestion (white = free flow)
      mini.addLayer({
        id: 'preview-roads-base',
        type: 'line',
        source: 'preview-roads',
        filter: ['!=', ['get', 'role'], 'focal'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': AFTER_VC_COLOR_EXPR,
          'line-width': ['interpolate', ['linear'], ['get', 'lanes_after'], 1, 3.0, 4, 6.0],
          'line-opacity': 0.94,
        },
      });

      // Soft highlight halo around the modified focal road
      mini.addLayer({
        id: 'preview-focal-halo',
        type: 'line',
        source: 'preview-roads',
        filter: ['==', ['get', 'role'], 'focal'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': blueprint.signal_plan ? '#f59e0b' : '#34d399',
          'line-width': ['interpolate', ['linear'], ['get', 'lanes_after'], 1, 10, 4, 16],
          'line-blur': 4,
          'line-opacity': 0.45,
        },
      });

      // Modified focal road colored by its predicted AFTER-CHANGE V/C and widened to lanes_after
      mini.addLayer({
        id: 'preview-focal-line',
        type: 'line',
        source: 'preview-roads',
        filter: ['==', ['get', 'role'], 'focal'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': AFTER_VC_COLOR_EXPR,
          'line-width': ['interpolate', ['linear'], ['get', 'lanes_after'], 1, 5.0, 4, 9.5],
          'line-opacity': 0.98,
        },
      });

      // Pin at exact intervention / traffic signal junction point
      const pinLng = blueprint.signal_plan ? blueprint.signal_plan.lng : blueprint.focal_point.lng;
      const pinLat = blueprint.signal_plan ? blueprint.signal_plan.lat : blueprint.focal_point.lat;

      mini.addSource('preview-focal-pin', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: {
                type: 'Point',
                coordinates: [pinLng, pinLat],
              },
            },
          ],
        },
      });

      mini.addLayer({
        id: 'preview-focal-pin-ring',
        type: 'circle',
        source: 'preview-focal-pin',
        paint: {
          'circle-radius': 12,
          'circle-color': blueprint.signal_plan ? '#f59e0b' : '#10b981',
          'circle-opacity': 0.3,
        },
      });

      mini.addLayer({
        id: 'preview-focal-pin-dot',
        type: 'circle',
        source: 'preview-focal-pin',
        paint: {
          'circle-radius': 5.5,
          'circle-color': blueprint.signal_plan ? '#f59e0b' : '#10b981',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      });
    });

    miniMapRef.current = mini;
    return () => {
      mini.remove();
      miniMapRef.current = null;
    };
  }, [blueprint]);

  // Strict viewport clamping so expanding specifics NEVER overflows off the bottom of the screen
  const cardWidth = Math.max(350, Math.min(420, Math.round(boxRect.width)));
  const gap = 14;
  const safeLeft = 56;
  const safeTop = 14;
  const safeBottom = 14;

  const fitsRight = boxRect.left + boxRect.width + gap + cardWidth <= boxRect.containerWidth - 16;
  const rawLeft = fitsRight
    ? boxRect.left + boxRect.width + gap
    : boxRect.left - gap - cardWidth;
  const left = Math.max(safeLeft, Math.min(rawLeft, boxRect.containerWidth - cardWidth - 16));

  // Estimate desired height; shift top upward when expanded so card always stays 100% on-screen
  const desiredHeight = showSpecifics ? 540 : blueprint.signal_plan ? 420 : 350;
  const availableHeight = Math.max(280, boxRect.containerHeight - safeTop - safeBottom);
  const clampedHeight = Math.min(desiredHeight, availableHeight);
  const top = Math.max(
    safeTop,
    Math.min(boxRect.top, boxRect.containerHeight - clampedHeight - safeBottom)
  );
  const maxHeight = Math.max(260, boxRect.containerHeight - top - safeBottom);

  const vcImproved = blueprint.vc_after <= 0.85;

  return (
    <div
      role="dialog"
      aria-label="Predicted post-change road map preview"
      className="pointer-events-auto absolute z-30 flex flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/95 shadow-2xl shadow-black/75 backdrop-blur-md"
      style={{
        left,
        top,
        width: cardWidth,
        maxHeight,
      }}
    >
      {/* Header */}
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-400">
            <MapPin className="h-3 w-3 text-emerald-400" />
            <span>Predicted After-Change Map</span>
          </div>
          <div className="truncate text-xs font-semibold text-slate-100">
            {blueprint.road_name}{' '}
            <span className="font-normal text-slate-400">· {blueprint.road_category}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close predicted map preview"
          title="Close (Esc)"
          className={`rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Live Predicted After-Change Road Map Copy */}
      <div className="relative h-44 w-full shrink-0 border-b border-slate-800 bg-slate-900">
        <div ref={miniMapContainerRef} className="h-full w-full" />

        {/* On-Map Modification Callout Badge */}
        <div className="pointer-events-none absolute top-2.5 left-2.5 z-10 flex items-center gap-1.5 rounded-lg border border-slate-700/90 bg-slate-950/92 px-2.5 py-1 text-[11px] font-semibold text-slate-100 shadow-lg backdrop-blur">
          {blueprint.signal_plan ? (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          )}
          <span>{blueprint.change_tag}</span>
        </div>

        {/* Predicted State Label */}
        <div className="pointer-events-none absolute right-2.5 bottom-2.5 z-10 rounded-md border border-emerald-500/30 bg-slate-950/90 px-2 py-0.5 text-[11px] font-medium text-emerald-300 shadow backdrop-blur">
          Predicted Congestion
        </div>
      </div>

      {/* Scrollable Body (bounded strictly inside viewport) */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
        {/* Before -> After Metrics (omit arrow when value is unchanged) */}
        <div className="grid shrink-0 grid-cols-3 gap-2 rounded-lg border border-slate-800 bg-slate-900/80 p-2 text-center">
          <div>
            <div className="text-[11px] text-slate-400">Lanes</div>
            <div className="font-mono text-xs font-semibold tabular-nums text-slate-100">
              {blueprint.lanes_before === blueprint.lanes_after ? (
                <span>{blueprint.lanes_after}</span>
              ) : (
                <>
                  {blueprint.lanes_before}→
                  <span className="text-emerald-400">{blueprint.lanes_after}</span>
                </>
              )}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Avg Speed</div>
            <div className="font-mono text-xs font-semibold tabular-nums text-slate-100">
              {blueprint.speed_before_kmh === blueprint.speed_after_kmh ? (
                <span>{blueprint.speed_after_kmh}</span>
              ) : (
                <>
                  {blueprint.speed_before_kmh}→
                  <span className="text-emerald-400">{blueprint.speed_after_kmh}</span>
                </>
              )}{' '}
              <span className="text-[11px] font-normal text-slate-400">km/h</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Congestion</div>
            <div className="font-mono text-xs font-semibold tabular-nums text-slate-100">
              {Math.round(blueprint.vc_before * 100) === Math.round(blueprint.vc_after * 100) ? (
                <span>{Math.round(blueprint.vc_after * 100)}%</span>
              ) : (
                <>
                  {Math.round(blueprint.vc_before * 100)}%→
                  <span className={vcImproved ? 'text-emerald-400' : 'text-amber-300'}>
                    {Math.round(blueprint.vc_after * 100)}%
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Exact Traffic Signal Timing Specification (when signal retiming is recommended) */}
        {blueprint.signal_plan && (
          <div className="shrink-0 rounded-lg border border-amber-500/35 bg-amber-500/8 p-2.5">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                <TrafficCone className="h-3.5 w-3.5" />
                Signal Timing Spec
              </span>
              <span className="font-mono text-[11px] tabular-nums text-slate-300">
                {blueprint.signal_plan.cycle_length_sec}s cycle
              </span>
            </div>
            <div className="text-xs font-medium text-slate-100">
              Junction: {blueprint.signal_plan.junction_name}
            </div>
            <div className="mt-1 grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums text-slate-300">
              <div>
                Green: {blueprint.signal_plan.green_split_before_pct}%→
                <strong className="text-emerald-400">
                  {blueprint.signal_plan.green_split_after_pct}%
                </strong>{' '}
                ({blueprint.signal_plan.green_time_sec}s)
              </div>
              <div>
                Metering:{' '}
                <strong className="text-sky-300">
                  {blueprint.signal_plan.metering_rate_veh_min} veh/min
                </strong>
              </div>
            </div>
            <p className="mt-1 text-[11px] leading-snug text-slate-400">
              {blueprint.signal_plan.phase_note}
            </p>
          </div>
        )}

        {/* Toggle for Detailed Lane-by-Lane Specifics */}
        <button
          type="button"
          onClick={() => setShowSpecifics((prev) => !prev)}
          aria-expanded={showSpecifics}
          className={`flex w-full shrink-0 items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800 ${FOCUS_RING}`}
        >
          <span>Lane-by-Lane Specifics &amp; Branch Splits</span>
          {showSpecifics ? (
            <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          )}
        </button>

        {showSpecifics && (
          <div className="space-y-3">
            <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-900/70 p-2">
              <div
                className="grid min-w-full gap-1.5 rounded-md border-x-2 border-slate-600 bg-slate-950/90 p-2"
                style={{
                  gridTemplateColumns: `repeat(${Math.max(1, blueprint.lanes.length)}, minmax(60px, 1fr))`,
                }}
              >
                {blueprint.lanes.map((lane, idx) => {
                  const st = statusStyle(lane.status);
                  return (
                    <div
                      key={`${lane.lane_number}-${idx}`}
                      className={`flex flex-col items-center justify-between rounded-md border px-1 py-1.5 text-center ${st.bg} ${st.border}`}
                    >
                      <span className={`rounded px-1 py-0.5 text-[11px] font-semibold ${st.badge}`}>
                        {st.badgeText}
                      </span>
                      <div className="my-1">
                        <LaneArrowsSvg lane={lane} stroke={st.stroke} />
                      </div>
                      <div className="text-[11px] font-medium leading-tight text-slate-200">
                        {lane.label}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {blueprint.branch_splits.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Target Branch Splits
                </div>
                {blueprint.branch_splits.map((b) => (
                  <div key={b.edge_id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-slate-200">{b.road_name}</span>
                      <span className="shrink-0 font-mono tabular-nums text-slate-300">
                        {b.split_pct.toFixed(0)}% · {Math.round(b.vc_after * 100)}% congestion
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-sky-400"
                        style={{ width: `${Math.min(100, Math.max(4, b.split_pct))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Turn Down / Dismiss Action */}
        <div className="mt-auto flex shrink-0 items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className={`rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
          >
            Turn Down / Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}
