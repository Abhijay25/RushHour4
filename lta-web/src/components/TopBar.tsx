import { Layers, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { BASEMAP_STYLES } from '../constants/map';
import type { BasemapStyle } from '../types/map';

interface TopBarProps {
  basemapStyle: BasemapStyle;
  onBasemapChange: (style: BasemapStyle) => void;
  panelOpen: boolean;
  onTogglePanel: () => void;
}

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:ring-offset-1 focus-visible:ring-offset-slate-950';

function RushHourLogo() {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="h-5 w-5"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="rh4-lane-l" x1="4" y1="24" x2="12" y2="4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#22c55e" />
        </linearGradient>
        <linearGradient id="rh4-lane-r" x1="24" y1="24" x2="16" y2="4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
      </defs>
      {/* Converging expressway / arterial corridor lanes */}
      <path
        d="M5 23.5L11.2 4.5"
        stroke="url(#rh4-lane-l)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M23 23.5L16.8 4.5"
        stroke="url(#rh4-lane-r)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      {/* Dashed center lane divider */}
      <path
        d="M14 23V18.5M14 14.5V10.8M14 7.2V5"
        stroke="#e2e8f0"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeOpacity="0.9"
      />
      {/* Directional flow chevron */}
      <path
        d="M10.8 14.2L14 11L17.2 14.2"
        stroke="#38bdf8"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function TopBar({
  basemapStyle,
  onBasemapChange,
  panelOpen,
  onTogglePanel,
}: TopBarProps) {
  return (
    <header className="z-20 flex h-13 shrink-0 items-center justify-between border-b border-slate-800 bg-slate-950/95 px-4 backdrop-blur">
      {/* Brand */}
      <div className="flex items-center gap-2.5">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-900 shadow-xs">
          <RushHourLogo />
        </div>
        <h1 className="text-sm font-semibold tracking-tight text-slate-100">RushHour4</h1>
      </div>

      {/* Controls */}
      <div className="flex items-center gap-2.5">
        {/* Basemap Segmented Control */}
        <div
          role="radiogroup"
          aria-label="Basemap style"
          className="flex items-center rounded-lg border border-slate-800 bg-slate-900/90 p-0.5"
        >
          <Layers className="mx-2 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
          {BASEMAP_STYLES.map((style) => {
            const active = basemapStyle === style.id;
            return (
              <button
                key={style.id}
                type="button"
                role="radio"
                aria-checked={active}
                title={style.description}
                onClick={() => onBasemapChange(style.id)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition ${FOCUS_RING} ${
                  active
                    ? 'bg-slate-800 text-slate-100 shadow-xs'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {style.label}
              </button>
            );
          })}
        </div>

        {/* Toggle Right Panel */}
        <button
          type="button"
          onClick={onTogglePanel}
          aria-label="Toggle advisory panel"
          aria-expanded={panelOpen}
          title={panelOpen ? 'Hide advisory panel' : 'Show advisory panel'}
          className={`flex h-8 w-8 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white ${FOCUS_RING}`}
        >
          {panelOpen ? (
            <PanelRightClose className="h-4 w-4" />
          ) : (
            <PanelRightOpen className="h-4 w-4" />
          )}
        </button>
      </div>
    </header>
  );
}
