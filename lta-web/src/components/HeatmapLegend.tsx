import { CONGESTION_SCALE } from '../constants/map';

export function HeatmapLegend() {
  return (
    <div className="pointer-events-auto absolute bottom-4 left-4 z-10 rounded-xl border border-slate-800/80 bg-slate-950/85 px-3 py-2.5 shadow-lg backdrop-blur">
      <div className="mb-1.5 flex items-center justify-between gap-4">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">
          Congestion
        </span>
        <span className="text-[10px] text-slate-500">Free → Gridlock</span>
      </div>

      <div
        className="mb-1.5 h-2 w-48 rounded-full border border-slate-700/60"
        style={{
          background:
            'linear-gradient(90deg, #FFFFFF 0%, #2ECC71 22%, #F1C40F 44%, #E67E22 65%, #E74C3C 83%, #8E44AD 100%)',
        }}
      />

      <div className="flex items-center justify-between text-[10px] text-slate-400">
        {CONGESTION_SCALE.filter((_, idx) => idx === 0 || idx === 2 || idx === 5).map((tier) => (
          <span key={tier.label}>{tier.label}</span>
        ))}
      </div>
    </div>
  );
}
