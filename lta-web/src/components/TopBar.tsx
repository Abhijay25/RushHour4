import { Activity, Layers, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { BASEMAP_STYLES } from '../constants/map';
import type { BasemapStyle } from '../types/map';

interface TopBarProps {
  basemapStyle: BasemapStyle;
  onBasemapChange: (style: BasemapStyle) => void;
  panelOpen: boolean;
  onTogglePanel: () => void;
}

export function TopBar({
  basemapStyle,
  onBasemapChange,
  panelOpen,
  onTogglePanel,
}: TopBarProps) {
  return (
    <header className="z-20 flex h-13 shrink-0 items-center justify-between border-b border-slate-800/80 bg-slate-950/95 px-4 backdrop-blur">
      {/* Brand */}
      <div className="flex items-center gap-2.5">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-rose-500 via-amber-500 to-purple-600 text-white shadow-sm">
          <Activity className="h-4 w-4" />
        </div>
        <h1 className="text-sm font-semibold tracking-tight text-slate-100">RushHour4</h1>
      </div>

      {/* Controls */}
      <div className="flex items-center gap-2.5">
        {/* Basemap Style Switcher */}
        <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5">
          <Layers className="mx-1.5 h-3.5 w-3.5 text-slate-500" />
          {BASEMAP_STYLES.map((style) => (
            <button
              key={style.id}
              type="button"
              title={style.description}
              onClick={() => onBasemapChange(style.id)}
              className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                basemapStyle === style.id
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {style.label}
            </button>
          ))}
        </div>

        {/* Toggle Right Panel */}
        <button
          type="button"
          onClick={onTogglePanel}
          aria-label="Toggle advisory panel"
          className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-800 bg-slate-900 text-slate-300 transition hover:border-slate-700 hover:text-white"
        >
          {panelOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
        </button>
      </div>
    </header>
  );
}
