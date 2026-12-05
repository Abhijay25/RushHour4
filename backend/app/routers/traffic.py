import asyncio

from fastapi import APIRouter, HTTPException, Query, Response

from ..services.traffic import (
    fetch_and_store_live_snapshot,
    fetch_osm_roads_in_bbox,
    get_averaged_grid_json_bytes,
    get_heatmap_geojson,
    get_viewport_snapped_roads_geojson,
    list_snapshots,
    seed_diurnal_timeline_snapshots,
    sync_full_singapore_osm,
)

router = APIRouter(prefix="/api/traffic", tags=["traffic"])
_bootstrap_lock = asyncio.Lock()
_bg_seed_started = False


async def _background_seed_and_osm() -> None:
    global _bg_seed_started
    if _bg_seed_started:
        return
    _bg_seed_started = True
    try:
        await asyncio.to_thread(seed_diurnal_timeline_snapshots, 10)
    except Exception:
        pass
    try:
        await sync_full_singapore_osm()
    except Exception:
        pass


@router.get("/snapshots")
async def get_snapshots(limit: int = Query(default=48, ge=1, le=200)) -> dict:
    return {"snapshots": list_snapshots(limit=limit)}


@router.post("/refresh")
async def refresh_live_traffic() -> dict:
    try:
        snapshot = await fetch_and_store_live_snapshot()
        return {"status": "ok", "snapshot": snapshot}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/seed-timeline")
async def seed_timeline(target_total: int = Query(default=10, ge=2, le=24)) -> dict:
    try:
        return {"status": "ok", **seed_diurnal_timeline_snapshots(target_total=target_total)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@router.get("/heatmap")
async def get_heatmap(
    snapshot_id: str | None = Query(default=None),
    bbox: str | None = Query(default=None, description="minLng,minLat,maxLng,maxLat"),
) -> dict:
    parsed_bbox: tuple[float, float, float, float] | None = None
    if bbox:
        try:
            parts = [float(x.strip()) for x in bbox.split(",")]
            if len(parts) != 4:
                raise ValueError("bbox must have 4 comma-separated floats")
            parsed_bbox = (parts[0], parts[1], parts[2], parts[3])
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    data = get_heatmap_geojson(snapshot_id=snapshot_id, bbox=parsed_bbox)

    # Auto-fetch an initial live snapshot if DuckDB has none yet
    if data["snapshot"] is None and snapshot_id is None:
        try:
            await fetch_and_store_live_snapshot()
            data = get_heatmap_geojson(snapshot_id=None, bbox=parsed_bbox)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Initial live traffic fetch failed: {exc}") from exc

    return data


@router.get("/grid")
async def get_averaged_grid(
    snapshot_id: str | None = Query(default=None),
) -> Response:
    # Auto-bootstrap an empty DuckDB on first load (e.g. fresh clone with .env)
    if snapshot_id is None and not list_snapshots(limit=1):
        async with _bootstrap_lock:
            if not list_snapshots(limit=1):
                try:
                    await fetch_and_store_live_snapshot()
                    asyncio.create_task(_background_seed_and_osm())
                except Exception as exc:
                    raise HTTPException(
                        status_code=502,
                        detail=f"Initial live traffic fetch failed: {exc}",
                    ) from exc
    raw = get_averaged_grid_json_bytes(snapshot_id=snapshot_id)
    return Response(
        content=raw,
        media_type="application/json",
        headers={"Cache-Control": "public, max-age=300"} if snapshot_id else {"Cache-Control": "no-cache"},
    )


@router.get("/roads/viewport")
async def get_viewport_roads(
    min_lng: float = Query(...),
    min_lat: float = Query(...),
    max_lng: float = Query(...),
    max_lat: float = Query(...),
    snapshot_id: str | None = Query(default=None),
) -> dict:
    return await get_viewport_snapped_roads_geojson(
        min_lng=min_lng,
        min_lat=min_lat,
        max_lng=max_lng,
        max_lat=max_lat,
        snapshot_id=snapshot_id,
    )


@router.post("/osm/sync")
async def sync_osm_bbox(
    min_lng: float = Query(...),
    min_lat: float = Query(...),
    max_lng: float = Query(...),
    max_lat: float = Query(...),
) -> dict:
    try:
        count = await fetch_osm_roads_in_bbox(min_lng, min_lat, max_lng, max_lat)
        return {"status": "ok", "cached_osm_ways": count}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/osm/sync-island")
async def sync_osm_island() -> dict:
    try:
        result = await sync_full_singapore_osm()
        return {"status": "ok", **result}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
