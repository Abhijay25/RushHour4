import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Info,
  LayoutGrid,
  Loader2,
  RefreshCw,
  Sparkles,
  SquareDashedMousePointer,
  Trash2,
} from 'lucide-react';
import { DEMO_BOX_PRESETS } from '../constants/map';
import type {
  BboxAnalysisResponse,
  BoundingBox,
  TeammateBoxSimulation,
  TrafficSnapshot,
} from '../types/map';

interface RightPanelProps {
  isSelectingBox: boolean;
  selectedBox: BoundingBox | null;
  reportsInBoxCount: number;
  showBlueprint: boolean;
  onToggleBlueprint: () => void;
  onToggleSelectBox: () => void;
  onSelectDemoBox: (box: BoundingBox) => void;
  onClearBox: () => void;
  onAnalyzeBox: () => void;
  analyzing: boolean;
  analysisResult: BboxAnalysisResponse | null;
  simResult: TeammateBoxSimulation | null;
  simNotice: string | null;
  analysisError: string | null;
  snapshots: TrafficSnapshot[];
  activeSnapshot: TrafficSnapshot | null;
  onSelectSnapshot: (snapshotId: string) => void;
  onRefreshLive: () => void;
  loadingHeatmap: boolean;
  refreshingLive: boolean;
}

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:ring-offset-1 focus-visible:ring-offset-slate-950';

function boxDimensionsKm(box: BoundingBox): { widthKm: number; heightKm: number } {
  const midLatRad = (((box.minLat + box.maxLat) / 2) * Math.PI) / 180;
  const heightKm = Math.abs(box.maxLat - box.minLat) * 111.32;
  const widthKm = Math.abs(box.maxLng - box.minLng) * 111.32 * Math.cos(midLatRad);
  return { widthKm, heightKm };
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

function renderInlineMarkdown(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, pIdx) => {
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
          className="rounded border border-slate-700/70 bg-slate-800/90 px-1.5 py-0.5 font-mono text-[11px] text-sky-200"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

function renderAdvisoryMarkdown(md: string) {
  type Section = {
    number: string | null;
    title: string | null;
    lines: string[];
  };

  const sections: Section[] = [];
  let current: Section = { number: null, title: null, lines: [] };

  for (const rawLine of md.split('\n')) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('### ') || trimmed.startsWith('## ')) {
      if (current.title !== null || current.lines.length > 0) {
        sections.push(current);
      }
      const headingText = trimmed.replace(/^#{2,3}\s+/, '').trim();
      const numMatch = headingText.match(/^(\d+)\.\s*(.+)$/);
      current = {
        number: numMatch ? numMatch[1] : null,
        title: numMatch ? numMatch[2] : headingText,
        lines: [],
      };
    } else {
      current.lines.push(rawLine);
    }
  }
  if (current.title !== null || current.lines.length > 0) {
    sections.push(current);
  }

  return (
    <div className="space-y-2.5">
      {sections.map((sec, sIdx) => {
        const nonEmptyLines = sec.lines.filter((l) => l.trim().length > 0);
        return (
          <section
            key={sIdx}
            className="rounded-lg border border-slate-800/90 bg-slate-900/70 p-3.5"
          >
            {sec.title && (
              <div className="mb-2.5 flex items-center gap-2 border-b border-slate-800/80 pb-2">
                {sec.number && (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-sky-500/15 font-mono text-[11px] font-semibold text-sky-300">
                    {sec.number}
                  </span>
                )}
                <h3 className="text-xs font-semibold tracking-tight text-slate-100">
                  {sec.title}
                </h3>
              </div>
            )}

            <div className="space-y-2">
              {nonEmptyLines.map((rawLine, lIdx) => {
                const indent = rawLine.length - rawLine.trimStart().length;
                const trimmed = rawLine.trim();

                const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);
                const orderedMatch = trimmed.match(/^(\d+)\.\s+(.+)$/);

                if (bulletMatch) {
                  const isSub = indent >= 2;
                  return (
                    <div
                      key={lIdx}
                      className={`flex items-start gap-2 text-[12px] leading-[1.6] text-slate-300 ${
                        isSub ? 'pl-4 text-slate-400' : ''
                      }`}
                    >
                      <span
                        className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${
                          isSub ? 'bg-slate-500' : 'bg-sky-400/80'
                        }`}
                      />
                      <span className="min-w-0 flex-1">{renderInlineMarkdown(bulletMatch[1])}</span>
                    </div>
                  );
                }

                if (orderedMatch) {
                  return (
                    <div
                      key={lIdx}
                      className="flex items-start gap-2 text-[12px] leading-[1.6] text-slate-300"
                    >
                      <span className="mt-0.5 shrink-0 font-mono text-[11px] font-semibold text-sky-400">
                        {orderedMatch[1]}.
                      </span>
                      <span className="min-w-0 flex-1">{renderInlineMarkdown(orderedMatch[2])}</span>
                    </div>
                  );
                }

                return (
                  <p key={lIdx} className="text-[12px] leading-[1.6] text-slate-300">
                    {renderInlineMarkdown(trimmed)}
                  </p>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function RightPanel({
  isSelectingBox,
  selectedBox,
  reportsInBoxCount,
  showBlueprint,
  onToggleBlueprint,
  onToggleSelectBox,
  onSelectDemoBox,
  onClearBox,
  onAnalyzeBox,
  analyzing,
  analysisResult,
  simResult,
  simNotice,
  analysisError,
  snapshots,
  activeSnapshot,
  onSelectSnapshot,
  onRefreshLive,
  loadingHeatmap,
  refreshingLive,
}: RightPanelProps) {
  const [resultTab, setResultTab] = useState<'advisory' | 'sim'>('advisory');
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const demoMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!demoMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (demoMenuRef.current && !demoMenuRef.current.contains(e.target as Node)) {
        setDemoMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDemoMenuOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [demoMenuOpen]);

  const ordered = [...snapshots].reverse();
  const activeIdx = activeSnapshot
    ? Math.max(
        0,
        ordered.findIndex((s) => s.snapshot_id === activeSnapshot.snapshot_id)
      )
    : 0;

  const rec = analysisResult?.math_report.recommended_candidate ?? null;
  const simCount = simResult?.results.length ?? 0;

  return (
    <aside className="z-10 flex h-full w-80 shrink-0 flex-col border-l border-slate-800 bg-slate-950/95 backdrop-blur lg:w-96">
      {/* Section 1: Area Box Selector */}
      <div className="border-b border-slate-800 p-4">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Area Selector
          </h2>
          {selectedBox && (
            <button
              type="button"
              onClick={onClearBox}
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 transition hover:bg-slate-900 hover:text-rose-400 ${FOCUS_RING}`}
            >
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>

        {/* Collapse helper copy once a box is active to save vertical space */}
        {!selectedBox && (
          <p className="mb-3 text-xs leading-relaxed text-slate-400">
            Select a road corridor or junction on the map to run spillover-safe traffic math and
            generate LTA recommendations.
          </p>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={isSelectingBox}
            onClick={onToggleSelectBox}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${FOCUS_RING} ${
              isSelectingBox
                ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-900 text-slate-200 hover:border-slate-700 hover:bg-slate-800 hover:text-white'
            }`}
          >
            <SquareDashedMousePointer className="h-3.5 w-3.5" />
            {isSelectingBox ? 'Cancel' : selectedBox ? 'Redraw Box' : 'Draw Box'}
          </button>

          <div ref={demoMenuRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={demoMenuOpen}
              onClick={() => setDemoMenuOpen((prev) => !prev)}
              title="Pick a populated Singapore demo scenario"
              className={`flex items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
            >
              <Bookmark className="h-3.5 w-3.5 text-slate-400" />
              <span>Demo Box</span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-slate-400 transition ${demoMenuOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {demoMenuOpen && (
              <div
                role="menu"
                aria-label="Demo scenarios"
                className="absolute right-0 z-40 mt-1.5 w-64 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/98 p-1 shadow-2xl shadow-black/70 backdrop-blur"
              >
                {DEMO_BOX_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setDemoMenuOpen(false);
                      onSelectDemoBox(preset.box);
                    }}
                    className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition hover:bg-slate-800/90 ${FOCUS_RING}`}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-slate-100">
                        {preset.label}
                      </div>
                      <div className="truncate text-[11px] text-slate-400">{preset.area}</div>
                    </div>
                    <span className="mt-0.5 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-medium text-sky-300">
                      {preset.tag}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {selectedBox && (() => {
          const { widthKm, heightKm } = boxDimensionsKm(selectedBox);
          const exceedsSimLimit = widthKm > 2.0 || heightKm > 2.0;
          return (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1.5 text-[11px]">
              <span className="font-mono tabular-nums text-slate-200">
                {widthKm.toFixed(2)} × {heightKm.toFixed(2)} km
              </span>
              <div className="flex items-center gap-2">
                {reportsInBoxCount > 0 && (
                  <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-medium text-cyan-300">
                    {reportsInBoxCount} report{reportsInBoxCount === 1 ? '' : 's'}
                  </span>
                )}
                <span className={exceedsSimLimit ? 'text-amber-300' : 'text-emerald-400'}>
                  {exceedsSimLimit ? '> 2km sim limit' : 'Sim ready'}
                </span>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Section 2: Gemini Advisory & Corridor Sim */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-sky-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Analysis
            </h2>
          </div>
          {analysisResult && (
            <span
              title={`${analysisResult.model_used} · ${analysisResult.math_report.runtime_ms.toFixed(0)}ms`}
              className="max-w-[175px] truncate rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-slate-400"
            >
              {analysisResult.model_used}
            </span>
          )}
        </div>

        {/* Single primary CTA */}
        <button
          type="button"
          onClick={onAnalyzeBox}
          disabled={!selectedBox || analyzing}
          className={`mb-4 flex w-full shrink-0 items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${FOCUS_RING} ${
            selectedBox && !analyzing
              ? 'bg-slate-100 text-slate-950 shadow-xs hover:bg-white'
              : 'cursor-not-allowed border border-slate-800 bg-slate-900 text-slate-400 opacity-60'
          }`}
        >
          {analyzing ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Analyzing Corridor…</span>
            </>
          ) : (
            <>
              <span>Analyze Selected Area</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </>
          )}
        </button>

        {analysisError && (
          <div
            role="alert"
            className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"
          >
            <div className="mb-1 flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
              Analysis Failed
            </div>
            <p className="text-[11px] text-rose-200/90">{analysisError}</p>
          </div>
        )}

        {/* Loading Skeleton (eliminates blank void while analyzing) */}
        {analyzing && (
          <div className="space-y-3" aria-busy="true" aria-label="Running traffic analysis">
            <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-3">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="h-3.5 w-32 animate-pulse rounded bg-slate-800" />
                <div className="h-5 w-24 animate-pulse rounded-full bg-slate-800" />
              </div>
              <div className="grid grid-cols-3 gap-2 border-t border-slate-800 pt-2.5">
                <div className="h-8 animate-pulse rounded bg-slate-800/80" />
                <div className="h-8 animate-pulse rounded bg-slate-800/80" />
                <div className="h-8 animate-pulse rounded bg-slate-800/80" />
              </div>
            </div>
            <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/60 p-3.5">
              <div className="h-3 w-28 animate-pulse rounded bg-slate-800" />
              <div className="h-3 w-full animate-pulse rounded bg-slate-800/70" />
              <div className="h-3 w-11/12 animate-pulse rounded bg-slate-800/70" />
              <div className="h-3 w-4/5 animate-pulse rounded bg-slate-800/70" />
            </div>
          </div>
        )}

        {/* Empty State */}
        {!analysisResult && !analyzing && !analysisError && (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-6 text-center">
            <Sparkles className="mb-2 h-5 w-5 text-slate-400" />
            <p className="text-xs font-medium text-slate-200">
              {selectedBox ? 'Area ready for analysis' : 'No area selected'}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
              {selectedBox
                ? 'Run spillover-safe BPR2/CTM/Monte Carlo math + Gemini to generate a lane blueprint.'
                : 'Draw a box or click Demo Box above to inspect a congested corridor.'}
            </p>
          </div>
        )}

        {/* Results */}
        {analysisResult && !analyzing && (
          <div className="space-y-3">
            {/* Compact Math Verdict Card */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-slate-100">
                  {analysisResult.math_report.focal_road_name}
                </span>
                <span
                  className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    analysisResult.math_report.escalated
                      ? 'bg-amber-500/15 text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-300'
                  }`}
                >
                  {analysisResult.math_report.escalated ? (
                    <AlertTriangle className="h-3 w-3" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3" />
                  )}
                  {formatActionLabel(analysisResult.math_report.recommended_action)}
                </span>
              </div>

              {rec && (
                <div className="mt-2 grid grid-cols-3 gap-2 border-t border-slate-800 pt-2 text-center">
                  <div>
                    <div className="text-[11px] text-slate-400">Speed Gain</div>
                    <div className="font-mono text-xs font-semibold tabular-nums text-emerald-400">
                      {rec.focal_speed_gain_pct >= 0 ? '+' : ''}
                      {rec.focal_speed_gain_pct.toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400">Safe Prob</div>
                    <div className="font-mono text-xs font-semibold tabular-nums text-sky-300">
                      {(rec.spillover_safe_prob * 100).toFixed(0)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400">p95 DS V/C</div>
                    <div className="font-mono text-xs font-semibold tabular-nums text-slate-200">
                      {rec.p95_max_downstream_vc.toFixed(2)}
                    </div>
                  </div>
                </div>
              )}

              {/* Reversible Blueprint Toggle */}
              {analysisResult.layout_blueprint && (
                <button
                  type="button"
                  onClick={onToggleBlueprint}
                  className={`mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-950/70 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
                >
                  <LayoutGrid className="h-3.5 w-3.5 text-sky-400" />
                  <span>{showBlueprint ? 'Hide Lane Blueprint' : 'Show Lane Blueprint'}</span>
                </button>
              )}
            </div>

            {/* shadcn Segmented Tabs: Advisory | Corridor Sim */}
            <div
              role="tablist"
              aria-label="Analysis views"
              className="grid grid-cols-2 rounded-lg border border-slate-800 bg-slate-900/90 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={resultTab === 'advisory'}
                onClick={() => setResultTab('advisory')}
                className={`rounded-md py-1.5 text-[11px] font-medium transition ${FOCUS_RING} ${
                  resultTab === 'advisory'
                    ? 'bg-slate-800 text-slate-100 shadow-xs'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Gemini Advisory
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resultTab === 'sim'}
                onClick={() => setResultTab('sim')}
                className={`rounded-md py-1.5 text-[11px] font-medium transition ${FOCUS_RING} ${
                  resultTab === 'sim'
                    ? 'bg-slate-800 text-slate-100 shadow-xs'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Corridor Sim{simCount > 0 ? ` (${simCount})` : ''}
              </button>
            </div>

            {resultTab === 'advisory' ? (
              renderAdvisoryMarkdown(analysisResult.advisory_markdown)
            ) : simResult && simResult.results.length > 0 ? (
              <div className="space-y-2">
                {simResult.results.slice(0, 5).map((item, idx) => {
                  const pct = item.score?.totalVehHoursChangePct ?? 0;
                  const hotspots = item.score?.newHotspots?.length ?? 0;
                  return (
                    <div
                      key={item.id ?? idx}
                      className="rounded-lg border border-slate-800 bg-slate-900/80 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-100">
                          {idx + 1}. {item.title}
                        </span>
                        <span
                          className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${
                            pct <= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {pct > 0 ? '+' : ''}
                          {pct.toFixed(1)}% veh-hr
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{item.why}</p>
                      {hotspots > 0 && (
                        <div className="mt-1.5 text-[11px] font-medium text-amber-300">
                          {hotspots} new downstream hotspot{hotspots === 1 ? '' : 's'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-[11px] text-slate-400">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>
                  {simNotice ||
                    'No corridor-level simulation results for this box. Draw a box ≤ 2 km × 2 km to test Frank-Wolfe corridor changes.'}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Section 3: Timelogged Snapshot Scrubber */}
      <div className="border-t border-slate-800 bg-slate-900/60 p-3.5">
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
            className={`flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS_RING}`}
          >
            <RefreshCw className={`h-3 w-3 ${refreshingLive ? 'animate-spin text-sky-400' : ''}`} />
            <span>{refreshingLive ? 'Fetching…' : 'Log Live'}</span>
          </button>
        </div>

        <div className="mb-2 flex items-center justify-between text-[11px] tabular-nums">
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
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={activeIdx <= 0}
              onClick={() => {
                const prev = ordered[activeIdx - 1];
                if (prev) onSelectSnapshot(prev.snapshot_id);
              }}
              aria-label="Previous snapshot"
              className={`flex h-6 w-6 items-center justify-center rounded border border-slate-800 bg-slate-900 text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING}`}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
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
              className={`h-1.5 flex-1 cursor-pointer accent-sky-400 ${FOCUS_RING}`}
            />
            <button
              type="button"
              disabled={activeIdx >= ordered.length - 1}
              onClick={() => {
                const next = ordered[activeIdx + 1];
                if (next) onSelectSnapshot(next.snapshot_id);
              }}
              aria-label="Next snapshot"
              className={`flex h-6 w-6 items-center justify-center rounded border border-slate-800 bg-slate-900 text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING}`}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <span className="w-8 text-right font-mono text-[11px] tabular-nums text-slate-400">
              {activeIdx + 1}/{ordered.length}
            </span>
          </div>
        )}
      </div>
    </aside>
  );
}
