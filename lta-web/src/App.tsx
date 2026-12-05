import { useCallback, useEffect, useState } from 'react';
import { HeatmapLegend } from './components/HeatmapLegend';
import { MapCanvas } from './components/MapCanvas';
import { RightPanel } from './components/RightPanel';
import { TopBar } from './components/TopBar';
import type {
  BasemapStyle,
  BboxAnalysisResponse,
  BoundingBox,
  CommuterReport,
  TrafficGridResponse,
  TrafficSnapshot,
} from './types/map';

export default function App() {
  const [basemapStyle, setBasemapStyle] = useState<BasemapStyle>('Dark');
  const [panelOpen, setPanelOpen] = useState(true);
  const [isSelectingBox, setIsSelectingBox] = useState(false);
  const [selectedBox, setSelectedBox] = useState<BoundingBox | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<BboxAnalysisResponse | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [snapshots, setSnapshots] = useState<TrafficSnapshot[]>([]);
  const [gridData, setGridData] = useState<TrafficGridResponse | null>(null);
  const [reports, setReports] = useState<CommuterReport[]>([]);
  const [loadingHeatmap, setLoadingHeatmap] = useState(true);
  const [refreshingLive, setRefreshingLive] = useState(false);

  const loadReports = useCallback(async () => {
    try {
      const res = await fetch('/api/reports?bbox=103.58,1.21,104.08,1.49');
      if (!res.ok) return;
      const data = (await res.json()) as { reports?: CommuterReport[] };
      if (Array.isArray(data.reports)) {
        setReports(data.reports);
      }
    } catch {
      // Teammate's Node server (port 8080) may not be running locally yet
    }
  }, []);

  const loadSnapshots = useCallback(async () => {
    try {
      const res = await fetch('/api/traffic/snapshots');
      if (!res.ok) return;
      const data = (await res.json()) as { snapshots: TrafficSnapshot[] };
      setSnapshots(data.snapshots);
    } catch {
      // ignore transient network errors
    }
  }, []);

  const loadGrid = useCallback(async (snapshotId?: string) => {
    setLoadingHeatmap(true);
    try {
      const q = snapshotId ? `?snapshot_id=${encodeURIComponent(snapshotId)}` : '';
      const res = await fetch(`/api/traffic/grid${q}`);
      if (res.ok) {
        setGridData((await res.json()) as TrafficGridResponse);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingHeatmap(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await loadGrid();
      await loadSnapshots();
      await loadReports();
    })();
  }, [loadGrid, loadSnapshots, loadReports]);

  const handleRefreshLive = async () => {
    setRefreshingLive(true);
    try {
      const res = await fetch('/api/traffic/refresh', { method: 'POST' });
      if (!res.ok) throw new Error('Live refresh failed');
      await loadSnapshots();
      await loadGrid();
    } catch (err) {
      console.error(err);
    } finally {
      setRefreshingLive(false);
    }
  };

  const handleBoxSelected = (box: BoundingBox) => {
    setSelectedBox(box);
    setIsSelectingBox(false);
    setAnalysisResult(null);
    setAnalysisError(null);
  };

  const handleAnalyzeBox = async () => {
    if (!selectedBox) return;
    setAnalyzing(true);
    setAnalysisError(null);
    try {
      const res = await fetch('/api/analyze/bbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          min_lng: selectedBox.minLng,
          min_lat: selectedBox.minLat,
          max_lng: selectedBox.maxLng,
          max_lat: selectedBox.maxLat,
          snapshot_id: gridData?.snapshot?.snapshot_id ?? null,
        }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ detail: 'Analysis request failed' }));
        throw new Error(errBody.detail || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as BboxAnalysisResponse;
      setAnalysisResult(data);
    } catch (err) {
      setAnalysisError((err as Error).message || 'Failed to analyze selected area');
    } finally {
      setAnalyzing(false);
    }
  };

  const reportsInBoxCount = selectedBox
    ? reports.filter(
        (r) =>
          r.lng >= selectedBox.minLng &&
          r.lng <= selectedBox.maxLng &&
          r.lat >= selectedBox.minLat &&
          r.lat <= selectedBox.maxLat
      ).length
    : 0;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <TopBar
        basemapStyle={basemapStyle}
        onBasemapChange={setBasemapStyle}
        panelOpen={panelOpen}
        onTogglePanel={() => setPanelOpen((prev) => !prev)}
      />

      <main className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="relative min-w-0 flex-1">
          <MapCanvas
            basemapStyle={basemapStyle}
            gridData={gridData}
            reports={reports}
            activeSnapshotId={gridData?.snapshot?.snapshot_id ?? null}
            isSelectingBox={isSelectingBox}
            selectedBox={selectedBox}
            onBoxSelected={handleBoxSelected}
          />
          <HeatmapLegend />
        </div>

        {panelOpen && (
          <RightPanel
            isSelectingBox={isSelectingBox}
            selectedBox={selectedBox}
            reportsInBoxCount={reportsInBoxCount}
            onToggleSelectBox={() => setIsSelectingBox((prev) => !prev)}
            onClearBox={() => {
              setSelectedBox(null);
              setIsSelectingBox(false);
              setAnalysisResult(null);
              setAnalysisError(null);
            }}
            onAnalyzeBox={handleAnalyzeBox}
            analyzing={analyzing}
            analysisResult={analysisResult}
            analysisError={analysisError}
            snapshots={snapshots}
            activeSnapshot={gridData?.snapshot ?? null}
            onSelectSnapshot={(id) => loadGrid(id)}
            onRefreshLive={handleRefreshLive}
            loadingHeatmap={loadingHeatmap}
            refreshingLive={refreshingLive}
          />
        )}
      </main>
    </div>
  );
}
