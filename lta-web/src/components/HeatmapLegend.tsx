interface HeatmapLegendProps {
  isRoadZoom: boolean;
  reportsCount: number;
}

export function HeatmapLegend({ isRoadZoom, reportsCount }: HeatmapLegendProps) {
  return (
    <div className="pointer-events-auto absolute bottom-4 left-4 z-10 w-56 rounded-xl border border-slate-800 bg-slate-950/92 px-3.5 py-2.5 shadow-xl backdrop-blur">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-200">
          Congestion
        </span>
        <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-medium text-slate-400">
          {isRoadZoom ? 'Road View' : 'Island Field'}
        </span>
      </div>

      <div
        className="mb-1.5 h-2 w-full rounded-full border border-slate-700/80 shadow-inner"
        style={{
          background:
            'linear-gradient(90deg, #E2E8F0 0%, #2ECC71 22%, #F1C40F 44%, #E67E22 65%, #E74C3C 83%, #8E44AD 100%)',
        }}
      />

      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>Free</span>
        <span>Moderate</span>
        <span>Gridlock</span>
      </div>

      <div className="mt-2 flex items-center justify-between border-t border-slate-800/80 pt-2 text-[11px] text-slate-300">
        <span className="flex items-center gap-2">
          <span className="inline-flex h-2.5 w-2.5 rounded-full border border-white bg-cyan-500" />
          <span>Commuter Reports</span>
        </span>
        <span className="font-mono tabular-nums text-slate-400">{reportsCount}</span>
      </div>
    </div>
  );
}
