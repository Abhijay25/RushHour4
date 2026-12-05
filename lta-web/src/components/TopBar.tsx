import { Activity, Layers, PanelRightClose, PanelRightOpen } from 'lucide-react';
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
        <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-700/80 bg-slate-900 text-sky-400 shadow-xs">
          <Activity className="h-4 w-4" />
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
