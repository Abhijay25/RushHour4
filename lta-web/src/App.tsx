import { useCallback, useEffect, useRef, useState } from 'react';
import { HeatmapLegend } from './components/HeatmapLegend';
import { MapCanvas } from './components/MapCanvas';
import { RightPanel } from './components/RightPanel';
import { TopBar } from './components/TopBar';
import { DEMO_COMMUTER_REPORTS } from './constants/map';
import type {
  BasemapStyle,
  BboxAnalysisResponse,
  BoundingBox,
  CommuterReport,
  TeammateBoxSimulation,
  TrafficGridResponse,
  TrafficSnapshot,
} from './types/map';

export default function App() {
  const [basemapStyle, setBasemapStyle] = useState<BasemapStyle>('Dark');
  const [panelOpen, setPanelOpen] = useState(true);
  const [isSelectingBox, setIsSelectingBox] = useState(false);
  const [selectedBox, setSelectedBox] = useState<BoundingBox | null>(null);
  const [focusBoxSignal, setFocusBoxSignal] = useState(0);
  const [isRoadZoom, setIsRoadZoom] = useState(false);

  const [analyzing, setAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<BboxAnalysisResponse | null>(null);
  const [showBlueprint, setShowBlueprint] = useState(false);
  const [simResult, setSimResult] = useState<TeammateBoxSimulation | null>(null);
  const [simNotice, setSimNotice] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [snapshots, setSnapshots] = useState<TrafficSnapshot[]>([]);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [gridData, setGridData] = useState<TrafficGridResponse | null>(null);
  const [reports, setReports] = useState<CommuterReport[]>(DEMO_COMMUTER_REPORTS);
  const [loadingHeatmap, setLoadingHeatmap] = useState(false);
  const [refreshingLive, setRefreshingLive] = useState(false);

  const gridCacheRef = useRef<Map<string, TrafficGridResponse>>(new Map());
  const gridAbortRef = useRef<AbortController | null>(null);
  const scrubTimerRef = useRef<number | null>(null);
  const loadingPillTimerRef = useRef<number | null>(null);

  const startLoadingPill = useCallback(() => {
    if (loadingPillTimerRef.current) window.clearTimeout(loadingPillTimerRef.current);
    loadingPillTimerRef.current = window.setTimeout(() => {
      setLoadingHeatmap(true);
    }, 200);
  }, []);

  const stopLoadingPill = useCallback(() => {
    if (loadingPillTimerRef.current) {
      window.clearTimeout(loadingPillTimerRef.current);
      loadingPillTimerRef.current = null;
    }
    setLoadingHeatmap(false);
  }, []);

  const loadReports = useCallback(async () => {
    try {
      const res = await fetch('/api/reports?bbox=103.58,1.21,104.08,1.49');
      if (!res.ok) return;
      const data = (await res.json()) as { reports?: CommuterReport[] };
      if (Array.isArray(data.reports) && data.reports.length > 0) {
        const seen = new Set(data.reports.map((r) => r.uploadId));
        setReports([
          ...data.reports,
          ...DEMO_COMMUTER_REPORTS.filter((d) => !seen.has(d.uploadId)),
        ]);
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

  const loadGrid = useCallback(
    async (snapshotId?: string) => {
      if (snapshotId) {
        setSelectedSnapshotId(snapshotId);
        const cached = gridCacheRef.current.get(snapshotId);
        if (cached) {
          setGridData(cached);
          stopLoadingPill();
          return;
        }
      }

      if (scrubTimerRef.current) window.clearTimeout(scrubTimerRef.current);

      const runFetch = async () => {
        gridAbortRef.current?.abort();
        const controller = new AbortController();
        gridAbortRef.current = controller;
        startLoadingPill();
        try {
          const q = snapshotId ? `?snapshot_id=${encodeURIComponent(snapshotId)}` : '';
          const res = await fetch(`/api/traffic/grid${q}`, { signal: controller.signal });
          if (res.ok) {
            const data = (await res.json()) as TrafficGridResponse;
            if (data.snapshot?.snapshot_id) {
              gridCacheRef.current.set(data.snapshot.snapshot_id, data);
              setSelectedSnapshotId(data.snapshot.snapshot_id);
            }
            setGridData(data);
          }
        } catch (err) {
          if ((err as Error).name !== 'AbortError') {
            console.error(err);
          }
        } finally {
          if (gridAbortRef.current === controller) {
            stopLoadingPill();
          }
        }
      };

      if (snapshotId) {
        scrubTimerRef.current = window.setTimeout(runFetch, 50);
      } else {
        await runFetch();
      }
    },
    [startLoadingPill, stopLoadingPill]
  );

  useEffect(() => {
    (async () => {
      await loadGrid();
      await loadSnapshots();
      await loadReports();
    })();
    return () => {
      if (scrubTimerRef.current) window.clearTimeout(scrubTimerRef.current);
      if (loadingPillTimerRef.current) window.clearTimeout(loadingPillTimerRef.current);
      gridAbortRef.current?.abort();
    };
  }, [loadGrid, loadSnapshots, loadReports]);

  // Silently pre-warm timeline snapshots in the background so scrubbing is 0ms instant
  useEffect(() => {
    if (snapshots.length <= 1) return;
    let cancelled = false;
    const prewarm = async () => {
      for (const s of snapshots) {
        if (cancelled) return;
        if (gridCacheRef.current.has(s.snapshot_id)) continue;
        try {
          const res = await fetch(
            `/api/traffic/grid?snapshot_id=${encodeURIComponent(s.snapshot_id)}`
          );
          if (res.ok && !cancelled) {
            const data = (await res.json()) as TrafficGridResponse;
            gridCacheRef.current.set(s.snapshot_id, data);
          }
        } catch {
          // ignore background pre-warm errors
        }
      }
    };
    const timer = window.setTimeout(prewarm, 600);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [snapshots]);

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
    setShowBlueprint(false);
    setSimResult(null);
    setSimNotice(null);
    setAnalysisError(null);
  };

  const handleSelectDemoBox = (box: BoundingBox) => {
    setSelectedBox({ ...box });
    setIsSelectingBox(false);
    setAnalysisResult(null);
    setShowBlueprint(false);
    setSimResult(null);
    setSimNotice(null);
    setAnalysisError(null);
    setFocusBoxSignal((n) => n + 1);
  };

  const handleAnalyzeBox = async () => {
    if (!selectedBox) return;
    setAnalyzing(true);
    setAnalysisError(null);
    setSimResult(null);
    setSimNotice(null);

    const bboxParam = `${selectedBox.minLng},${selectedBox.minLat},${selectedBox.maxLng},${selectedBox.maxLat}`;
    const snapId = gridData?.snapshot?.snapshot_id ?? null;

    // 1. Run our Python DuckDB + traffic_math + Gemini 4 Hydrogen/Neon advisory
    const pythonPromise = (async () => {
      const res = await fetch('/api/analyze/bbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          min_lng: selectedBox.minLng,
          min_lat: selectedBox.minLat,
          max_lng: selectedBox.maxLng,
          max_lat: selectedBox.maxLat,
          snapshot_id: snapId,
        }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ detail: 'Analysis request failed' }));
        throw new Error(errBody.detail || `HTTP ${res.status}`);
      }
      return (await res.json()) as BboxAnalysisResponse;
    })();

    // 2. In parallel, run teammate's 3-step Frank-Wolfe box simulator (:8080) with our live LTA speeds
    const simPromise = (async () => {
      try {
        const ltaUrl = snapId
          ? `/api/traffic/heatmap?bbox=${encodeURIComponent(bboxParam)}&snapshot_id=${encodeURIComponent(snapId)}`
          : `/api/traffic/heatmap?bbox=${encodeURIComponent(bboxParam)}`;
        const ltaRes = await fetch(ltaUrl);
        const ltaRoads = ltaRes.ok ? await ltaRes.json() : undefined;

        const boxRes = await fetch('/api/boxes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bbox: [selectedBox.minLng, selectedBox.minLat, selectedBox.maxLng, selectedBox.maxLat],
            ltaRoads,
          }),
        });
        if (!boxRes.ok) {
          const body = await boxRes.json().catch(() => ({}));
          setSimNotice(body.error || body.message || `Skipped (HTTP ${boxRes.status})`);
          return;
        }
        const boxData = (await boxRes.json()) as {
          boxId: string;
          totalVehHours?: number;
          calibration?: { usedLtaSpeeds?: boolean };
        };

        const sugRes = await fetch(`/api/boxes/${encodeURIComponent(boxData.boxId)}/suggest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (!sugRes.ok) {
          setSimNotice(`Suggest failed (HTTP ${sugRes.status})`);
          return;
        }
        const sugData = (await sugRes.json()) as {
          suggestionId?: string;
          diagnosis?: string;
        };

        if (!sugData.suggestionId) {
          setSimNotice('No testable corridor changes returned');
          return;
        }

        const testRes = await fetch(`/api/boxes/${encodeURIComponent(boxData.boxId)}/test-all`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ suggestionId: sugData.suggestionId, refine: true }),
        });
        if (!testRes.ok) {
          setSimNotice(`Test-all failed (HTTP ${testRes.status})`);
          return;
        }
        const testData = (await testRes.json()) as {
          results?: TeammateBoxSimulation['results'];
        };

        setSimResult({
          boxId: boxData.boxId,
          diagnosis: sugData.diagnosis,
          totalVehHours: boxData.totalVehHours,
          usedLtaSpeeds: boxData.calibration?.usedLtaSpeeds,
          results: testData.results ?? [],
        });
      } catch {
        setSimNotice('Node simulator (:8080) unavailable');
      }
    })();

    try {
      const [pyData] = await Promise.all([pythonPromise, simPromise]);
      setAnalysisResult(pyData);
      setShowBlueprint(true);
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

  const activeSnapshot =
    snapshots.find((s) => s.snapshot_id === selectedSnapshotId) ?? gridData?.snapshot ?? null;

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
            activeSnapshotId={selectedSnapshotId ?? gridData?.snapshot?.snapshot_id ?? null}
            loadingHeatmap={loadingHeatmap}
            isSelectingBox={isSelectingBox}
            selectedBox={selectedBox}
            focusBoxSignal={focusBoxSignal}
            focalPoint={
              analysisResult?.layout_blueprint
                ? {
                    lng:
                      analysisResult.layout_blueprint.signal_plan?.lng ??
                      analysisResult.layout_blueprint.focal_point.lng,
                    lat:
                      analysisResult.layout_blueprint.signal_plan?.lat ??
                      analysisResult.layout_blueprint.focal_point.lat,
                    label: analysisResult.layout_blueprint.change_tag,
                    escalated: analysisResult.layout_blueprint.escalated,
                  }
                : null
            }
            layoutBlueprint={showBlueprint ? (analysisResult?.layout_blueprint ?? null) : null}
            onCancelSelectBox={() => setIsSelectingBox(false)}
            onOpenBlueprint={() => setShowBlueprint(true)}
            onCloseBlueprint={() => setShowBlueprint(false)}
            onBoxSelected={handleBoxSelected}
            onZoomModeChange={setIsRoadZoom}
          />
          <HeatmapLegend isRoadZoom={isRoadZoom} reportsCount={reports.length} />
        </div>

        {panelOpen && (
          <RightPanel
            isSelectingBox={isSelectingBox}
            selectedBox={selectedBox}
            reportsInBoxCount={reportsInBoxCount}
            showBlueprint={showBlueprint}
            onToggleBlueprint={() => setShowBlueprint((prev) => !prev)}
            onToggleSelectBox={() => setIsSelectingBox((prev) => !prev)}
            onSelectDemoBox={handleSelectDemoBox}
            onClearBox={() => {
              setSelectedBox(null);
              setIsSelectingBox(false);
              setAnalysisResult(null);
              setSimResult(null);
              setSimNotice(null);
              setAnalysisError(null);
            }}
            onAnalyzeBox={handleAnalyzeBox}
            analyzing={analyzing}
            analysisResult={analysisResult}
            simResult={simResult}
            simNotice={simNotice}
            analysisError={analysisError}
            snapshots={snapshots}
            activeSnapshot={activeSnapshot}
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
