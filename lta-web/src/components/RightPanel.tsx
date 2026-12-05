import {
  ArrowRight,
  Clock,
  RefreshCw,
  Sparkles,
  SquareDashedMousePointer,
  Trash2,
} from 'lucide-react';
import type { BoundingBox, TrafficSnapshot } from '../types/map';

interface RightPanelProps {
  isSelectingBox: boolean;
  selectedBox: BoundingBox | null;
  onToggleSelectBox: () => void;
  onClearBox: () => void;
  snapshots: TrafficSnapshot[];
  activeSnapshot: TrafficSnapshot | null;
  onSelectSnapshot: (snapshotId: string) => void;
  onRefreshLive: () => void;
  loadingHeatmap: boolean;
  refreshingLive: boolean;
}

function formatSgtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('en-SG', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function RightPanel({
  isSelectingBox,
  selectedBox,
  onToggleSelectBox,
  onClearBox,
  snapshots,
  activeSnapshot,
  onSelectSnapshot,
  onRefreshLive,
  loadingHeatmap,
  refreshingLive,
}: RightPanelProps) {
  const ordered = [...snapshots].reverse();
  const activeIdx = activeSnapshot
    ? Math.max(
        0,
        ordered.findIndex((s) => s.snapshot_id === activeSnapshot.snapshot_id)
      )
    : 0;

  return (
    <aside className="z-10 flex h-full w-84 shrink-0 flex-col border-l border-slate-800/80 bg-slate-950/95 backdrop-blur">
      {/* Section 1: Area Box Selector */}
      <div className="border-b border-slate-800/80 p-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Area Selector
          </h2>
          {selectedBox && (
            <button
              type="button"
              onClick={onClearBox}
              className="flex items-center gap-1 text-[11px] text-slate-400 transition hover:text-rose-400"
            >
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>

        <p className="mb-3 text-xs text-slate-400">
          Highlight a road corridor or junction on the map to evaluate traffic flow and generate
          layout improvements.
        </p>

        <button
          type="button"
          onClick={onToggleSelectBox}
          className={`flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition ${
            isSelectingBox
              ? 'border-sky-400 bg-sky-500/20 text-sky-200'
              : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-500/60 hover:text-white'
          }`}
        >
          <SquareDashedMousePointer className="h-4 w-4" />
          {isSelectingBox
            ? 'Cancel Box Selection'
            : selectedBox
              ? 'Redraw Selection Box'
              : 'Draw Selection Box'}
        </button>

        {selectedBox && (
          <div className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/5 p-2.5">
            <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-sky-300">
              Selected Bounding Box
            </div>
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] text-slate-300">
              <div>
                SW: {selectedBox.minLat.toFixed(4)}, {selectedBox.minLng.toFixed(4)}
              </div>
              <div>
                NE: {selectedBox.maxLat.toFixed(4)}, {selectedBox.maxLng.toFixed(4)}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Section 2: Gemini Suggestions */}
      <div className="flex flex-1 flex-col overflow-y-auto p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-purple-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Gemini Suggestions
            </h2>
          </div>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
            UI Preview
          </span>
        </div>

        <button
          type="button"
          disabled={!selectedBox}
          title={selectedBox ? 'Gemini analysis will be wired next' : 'Draw a box on the map first'}
          className={`mb-4 flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
            selectedBox
              ? 'bg-gradient-to-r from-sky-500 to-purple-600 text-white opacity-85 hover:opacity-100'
              : 'cursor-not-allowed border border-slate-800 bg-slate-900 text-slate-500'
          }`}
        >
          <span>Analyze Selected Area</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>

        {!selectedBox ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-6 text-center">
            <Sparkles className="mb-2 h-6 w-6 text-slate-600" />
            <p className="text-xs font-medium text-slate-300">No area selected yet</p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              Use the box selector above to highlight a congested zone. Gemini will combine OSM lane
              geometry, LTA traffic metrics, and citizen reports to recommend flow improvements.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
              <div className="text-[11px] font-medium text-slate-200">
                Ready for Traffic Math + Gemini Analysis
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                Once the math engine and Gemini endpoint are connected, clicking{' '}
                <span className="text-slate-200">Analyze Selected Area</span> will populate:
              </p>
              <ul className="mt-2 space-y-1 text-[11px] text-slate-400">
                <li>• BPR2 Volume-to-Capacity (V/C) &amp; CTM headroom</li>
                <li>• Multi-hop spillover-verified lane redesigns</li>
                <li>• Projected speed &amp; throughput gains (90% CI)</li>
                <li>• Evidence from citizen photos &amp; videos inside the box</li>
              </ul>
            </div>
          </div>
        )}
      </div>

      {/* Section 3: Timelogged Snapshot Scrubber */}
      <div className="border-t border-slate-800/80 bg-slate-900/40 p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <Clock className="h-3.5 w-3.5 text-sky-400" />
            <span>Traffic Timeline</span>
          </div>
          <button
            type="button"
            onClick={onRefreshLive}
            disabled={refreshingLive}
            title="Fetch a fresh live snapshot from LTA DataMall and log it to DuckDB"
            className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-slate-200 transition hover:border-sky-500/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-2.5 w-2.5 ${refreshingLive ? 'animate-spin text-sky-400' : ''}`} />
            <span>{refreshingLive ? 'Fetching…' : 'Log Live'}</span>
          </button>
        </div>

        <div className="mb-2 flex items-center justify-between text-[11px]">
          {activeSnapshot ? (
            <>
              <span className="font-mono text-slate-200">
                {formatSgtTime(activeSnapshot.captured_at)} SGT
              </span>
              <span className="text-slate-400">
                {activeSnapshot.segment_count.toLocaleString()} links
              </span>
            </>
          ) : (
            <span className="text-slate-400">
              {loadingHeatmap ? 'Loading live LTA traffic…' : 'No snapshots yet'}
            </span>
          )}
        </div>

        {ordered.length > 1 && (
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={ordered.length - 1}
              value={activeIdx}
              onChange={(e) => {
                const target = ordered[Number(e.target.value)];
                if (target) onSelectSnapshot(target.snapshot_id);
              }}
              aria-label="Timelogged traffic snapshot scrubber"
              className="h-1.5 flex-1 cursor-pointer accent-sky-400"
            />
            <span className="font-mono text-[10px] text-slate-400">
              {activeIdx + 1}/{ordered.length}
            </span>
          </div>
        )}
      </div>
    </aside>
  );
}
