import { Clock, RefreshCw } from 'lucide-react';
import type { TrafficSnapshot } from '../types/map';

interface TimelineBarProps {
  snapshots: TrafficSnapshot[];
  activeSnapshot: TrafficSnapshot | null;
  onSelectSnapshot: (snapshotId: string) => void;
  onRefreshLive: () => void;
  loading: boolean;
  refreshing: boolean;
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

export function TimelineBar({
  snapshots,
  activeSnapshot,
  onSelectSnapshot,
  onRefreshLive,
  loading,
  refreshing,
}: TimelineBarProps) {
  const ordered = [...snapshots].reverse();
  const activeIdx = activeSnapshot
    ? Math.max(
        0,
        ordered.findIndex((s) => s.snapshot_id === activeSnapshot.snapshot_id)
      )
    : 0;

  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-slate-800/80 bg-slate-950/90 px-3.5 py-2 shadow-xl backdrop-blur">
      <div className="flex items-center gap-2 text-xs">
        <Clock className="h-3.5 w-3.5 text-sky-400" />
        {activeSnapshot ? (
          <div className="flex items-center gap-2 whitespace-nowrap">
            <span className="font-mono font-medium text-slate-100">
              {formatSgtTime(activeSnapshot.captured_at)} SGT
            </span>
            <span className="text-[11px] text-slate-400">
              {activeSnapshot.segment_count.toLocaleString()} links
            </span>
          </div>
        ) : (
          <span className="text-slate-400">{loading ? 'Loading live LTA traffic…' : 'No snapshots'}</span>
        )}
      </div>

      {ordered.length > 1 && (
        <div className="flex items-center gap-2 border-l border-slate-800 pl-3">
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
            className="h-1.5 w-28 cursor-pointer accent-sky-400"
          />
          <span className="font-mono text-[10px] text-slate-400">
            {activeIdx + 1}/{ordered.length}
          </span>
        </div>
      )}

      <button
        type="button"
        onClick={onRefreshLive}
        disabled={refreshing}
        title="Fetch a fresh live snapshot from LTA DataMall and log it to DuckDB"
        className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-sky-500/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
      >
        <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin text-sky-400' : ''}`} />
        <span>{refreshing ? 'Fetching…' : 'Log Live'}</span>
      </button>
    </div>
  );
}
