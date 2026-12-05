import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  Sparkles,
  SquareDashedMousePointer,
  Trash2,
} from 'lucide-react';
import type { BboxAnalysisResponse, BoundingBox, TrafficSnapshot } from '../types/map';

interface RightPanelProps {
  isSelectingBox: boolean;
  selectedBox: BoundingBox | null;
  reportsInBoxCount: number;
  onToggleSelectBox: () => void;
  onClearBox: () => void;
  onAnalyzeBox: () => void;
  analyzing: boolean;
  analysisResult: BboxAnalysisResponse | null;
  analysisError: string | null;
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

function formatActionLabel(action: string): string {
  return action.replace(/_/g, ' ');
}

function renderSimpleMarkdown(md: string) {
  const lines = md.split('\n');
  return lines.map((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return <div key={idx} className="h-2" />;
    if (trimmed.startsWith('### ')) {
      return (
        <h3
          key={idx}
          className="mt-3 mb-1 text-[11px] font-semibold uppercase tracking-wider text-sky-300 first:mt-0"
        >
          {trimmed.slice(4)}
        </h3>
      );
    }
    if (trimmed.startsWith('## ')) {
      return (
        <h3 key={idx} className="mt-3 mb-1 text-xs font-semibold text-slate-100 first:mt-0">
          {trimmed.slice(3)}
        </h3>
      );
    }

    const isBullet = trimmed.startsWith('- ') || trimmed.startsWith('* ');
    const content = isBullet ? trimmed.slice(2) : trimmed;

    // Render **bold** and `code` spans cleanly
    const parts = content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, pIdx) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <strong key={pIdx} className="font-semibold text-slate-100">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <code
            key={pIdx}
            className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-sky-200"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      return part;
    });

    if (isBullet) {
      return (
        <div key={idx} className="flex gap-1.5 text-[11.5px] leading-relaxed text-slate-300">
          <span className="text-sky-400">•</span>
          <span>{parts}</span>
        </div>
      );
    }

    return (
      <p key={idx} className="text-[11.5px] leading-relaxed text-slate-300">
        {parts}
      </p>
    );
  });
}

export function RightPanel({
  isSelectingBox,
  selectedBox,
  reportsInBoxCount,
  onToggleSelectBox,
  onClearBox,
  onAnalyzeBox,
  analyzing,
  analysisResult,
  analysisError,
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

  const rec = analysisResult?.math_report.recommended_candidate ?? null;

  return (
    <aside className="z-10 flex h-full w-92 shrink-0 flex-col border-l border-slate-800/80 bg-slate-950/95 backdrop-blur">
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
          Highlight a road corridor or junction on the map to run spillover-safe traffic math and
          generate Gemini LTA recommendations.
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
          <div className="mt-2.5 space-y-1.5">
            <div className="flex items-center justify-between rounded-lg border border-sky-500/30 bg-sky-500/5 px-2.5 py-1.5 font-mono text-[10px] text-slate-300">
              <span>
                SW {selectedBox.minLat.toFixed(4)}, {selectedBox.minLng.toFixed(4)}
              </span>
              <span>
                NE {selectedBox.maxLat.toFixed(4)}, {selectedBox.maxLng.toFixed(4)}
              </span>
            </div>
            {reportsInBoxCount > 0 && (
              <div className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-300">
                {reportsInBoxCount} commuter report{reportsInBoxCount === 1 ? '' : 's'} inside box
              </div>
            )}
          </div>
        )}
      </div>

      {/* Section 2: Gemini Suggestions */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-purple-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Gemini Advisory
            </h2>
          </div>
          {analysisResult && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
              {analysisResult.model_used} · {analysisResult.math_report.runtime_ms.toFixed(0)}ms
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onAnalyzeBox}
          disabled={!selectedBox || analyzing}
          className={`mb-4 flex w-full shrink-0 items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
            selectedBox && !analyzing
              ? 'bg-gradient-to-r from-sky-500 to-purple-600 text-white shadow hover:brightness-110'
              : 'cursor-not-allowed border border-slate-800 bg-slate-900 text-slate-500'
          }`}
        >
          {analyzing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Running Traffic Math &amp; Gemini…</span>
            </>
          ) : (
            <>
              <span>Analyze Selected Area</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </>
          )}
        </button>

        {analysisError && (
          <div className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
            <div className="mb-1 flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
              Analysis Failed
            </div>
            <p className="text-[11px] text-rose-200/90">{analysisError}</p>
          </div>
        )}

        {!analysisResult && !analyzing && !analysisError && (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-6 text-center">
            <Sparkles className="mb-2 h-6 w-6 text-slate-600" />
            <p className="text-xs font-medium text-slate-300">
              {selectedBox ? 'Area selected — ready to analyze' : 'No area selected yet'}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              {selectedBox
                ? 'Click Analyze Selected Area to extract the local road graph + 400m downstream buffer, run BPR2/CTM/Monte Carlo verification, and get Gemini recommendations.'
                : 'Use the box selector above to highlight a congested zone on the map.'}
            </p>
          </div>
        )}

        {analysisResult && (
          <div className="space-y-3">
            {/* Compact Math Verdict Summary */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-3">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-slate-100">
                  {analysisResult.math_report.focal_road_name}
                </span>
                <span
                  className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    analysisResult.math_report.escalated
                      ? 'bg-amber-500/15 text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-300'
                  }`}
                >
                  {analysisResult.math_report.escalated ? (
                    <AlertTriangle className="h-2.5 w-2.5" />
                  ) : (
                    <CheckCircle2 className="h-2.5 w-2.5" />
                  )}
                  {formatActionLabel(analysisResult.math_report.recommended_action)}
                </span>
              </div>

              {rec && (
                <div className="mt-2 grid grid-cols-3 gap-2 border-t border-slate-800 pt-2 text-center">
                  <div>
                    <div className="text-[10px] text-slate-500">Speed Gain</div>
                    <div className="font-mono text-xs font-semibold text-emerald-400">
                      {rec.focal_speed_gain_pct >= 0 ? '+' : ''}
                      {rec.focal_speed_gain_pct.toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Spillover Safe</div>
                    <div className="font-mono text-xs font-semibold text-sky-300">
                      {(rec.spillover_safe_prob * 100).toFixed(0)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">p95 DS V/C</div>
                    <div className="font-mono text-xs font-semibold text-slate-200">
                      {rec.p95_max_downstream_vc.toFixed(2)}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Gemini Structured Markdown Text Output */}
            <div className="rounded-lg border border-slate-800/90 bg-slate-900/50 p-3.5">
              {renderSimpleMarkdown(analysisResult.advisory_markdown)}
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
