import asyncio
import csv
import json
import math
import os
import tempfile
import uuid
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from typing import Any

import httpx

from ..config import BACKEND_DIR, get_lta_api_key
from ..db import db_lock, get_connection

SGT = timezone(timedelta(hours=8))

LTA_SPEED_BANDS_URL = "https://datamall2.mytransport.sg/ltaodataservice/v4/TrafficSpeedBands"
OVERPASS_MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

# LTA RoadCategory mapping (handles both letter codes A-F and numeric codes 1-8)
ROAD_CATEGORY_META: dict[str, tuple[str, int, int]] = {
    "A": ("Expressway", 4, 90),
    "1": ("Expressway", 4, 90),
    "B": ("Major Arterial", 3, 70),
    "2": ("Major Arterial", 3, 70),
    "C": ("Arterial", 2, 60),
    "3": ("Arterial", 2, 60),
    "D": ("Minor Arterial", 2, 50),
    "4": ("Minor Arterial", 2, 50),
    "E": ("Small Road", 1, 45),
    "5": ("Small Road", 1, 45),
    "F": ("Slip Road", 1, 45),
    "6": ("Slip Road", 1, 45),
    "8": ("Local Road", 2, 45),
}

# Jam density per lane (veh/km/lane) for Greenshields estimation
JAM_DENSITY_PER_LANE = 120.0

# Track 0.02-deg (~2.2km) tiles already synced or currently syncing from OSM Overpass
_synced_osm_tiles: set[tuple[int, int]] = set()
_inflight_osm_tiles: set[tuple[int, int]] = set()

# In-memory caches so scrubbing & panning across 1.4M+ DuckDB rows is instantaneous (<10ms)
_grid_cache: dict[str, dict[str, Any]] = {}
_grid_bytes_cache: dict[str, bytes] = {}
_viewport_cache: dict[tuple[str, int, int, int, int], dict[str, Any]] = {}


def _clamp(val: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, val))


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


def _compute_metrics(
    min_speed: float,
    max_band_speed: float,
    speed_band: int,
    free_flow_speed: int,
    lanes: int,
    road_category: str,
    length_m: float,
) -> tuple[float, float, float]:
    """
    Returns (avg_speed_kmh, density_veh_km, raw_congestion_score in [0, 1]).
    Accounts for turning lanes / slip roads / short segments having naturally lower speeds.
    """
    if max_band_speed <= 0 or max_band_speed < min_speed:
        avg_speed = max(min_speed, speed_band * 10.0 - 5.0)
    else:
        avg_speed = (min_speed + max_band_speed) / 2.0

    # Short links and slip/small roads naturally have lower free-flow speeds (turns, approaches)
    effective_free_flow = float(free_flow_speed)
    if road_category in ("Slip Road", "Small Road", "Local Road"):
        effective_free_flow = min(effective_free_flow, 40.0)
    if length_m < 50.0:
        effective_free_flow *= 0.78

    v_free = max(effective_free_flow, 30.0)
    speed_ratio = _clamp(avg_speed / v_free, 0.0, 1.0)
    speed_drop = 1.0 - speed_ratio

    # Greenshields density: rho = rho_jam * (1 - v / v_free)
    rho_jam = JAM_DENSITY_PER_LANE * max(lanes, 1)
    density_veh_km = round(rho_jam * speed_drop, 1)
    density_ratio = _clamp(density_veh_km / rho_jam, 0.0, 1.0)

    # Blend speed drop + density ratio + LTA speed band
    band_factor = _clamp((8.0 - float(speed_band)) / 7.0, 0.0, 1.0)
    congestion = _clamp(0.45 * speed_drop + 0.30 * density_ratio + 0.25 * band_factor, 0.0, 1.0)

    # Dampen isolated turning-lane / slip-road spikes so turns don't appear as purple gridlock
    if road_category in ("Slip Road", "Small Road") and length_m < 60.0:
        congestion *= 0.72

    return round(avg_speed, 1), density_veh_km, round(_clamp(congestion, 0.0, 1.0), 3)


def _smooth_congestion_scores(parsed_links: list[dict[str, Any]], passes: int = 2) -> None:
    """
    Applies length-weighted spatial neighbor averaging across connected endpoints (~35m cells)
    so extremes meeting at intersections transition smoothly and isolated slow turns are averaged out.
    """
    cell_to_indices: dict[tuple[int, int], list[int]] = defaultdict(list)

    def _cell(lat: float, lon: float) -> tuple[int, int]:
        # ~35m spatial grid cells in Singapore
        return (int(round(lat * 3000.0)), int(round(lon * 3000.0)))

    for idx, link in enumerate(parsed_links):
        c1 = _cell(link["start_lat"], link["start_lon"])
        c2 = _cell(link["end_lat"], link["end_lon"])
        cell_to_indices[c1].append(idx)
        if c2 != c1:
            cell_to_indices[c2].append(idx)

    for _ in range(passes):
        next_scores: list[float] = []
        for idx, link in enumerate(parsed_links):
            c1 = _cell(link["start_lat"], link["start_lon"])
            c2 = _cell(link["end_lat"], link["end_lon"])

            neighbors = set(cell_to_indices[c1])
            neighbors.update(cell_to_indices[c2])
            neighbors.discard(idx)

            if not neighbors:
                next_scores.append(link["congestion"])
                continue

            total_w = 0.0
            weighted_sum = 0.0
            for n_idx in neighbors:
                n_link = parsed_links[n_idx]
                w = max(n_link["length_m"], 15.0)
                weighted_sum += w * n_link["congestion"]
                total_w += w

            neighbor_avg = weighted_sum / total_w if total_w > 0 else link["congestion"]
            blended = 0.55 * link["congestion"] + 0.45 * neighbor_avg
            next_scores.append(round(_clamp(blended, 0.0, 1.0), 3))

        for idx, new_score in enumerate(next_scores):
            parsed_links[idx]["congestion"] = new_score


async def _fetch_lta_page(client: httpx.AsyncClient, api_key: str, skip: int) -> list[dict[str, Any]]:
    resp = await client.get(
        LTA_SPEED_BANDS_URL,
        headers={"AccountKey": api_key, "accept": "application/json"},
        params={"$skip": skip},
    )
    resp.raise_for_status()
    payload = resp.json()
    return payload.get("value", [])


async def fetch_and_store_live_snapshot(max_pages: int = 300) -> dict[str, Any]:
    """
    Pulls ALL live Singapore road speed bands from LTA DataMall v4/TrafficSpeedBands
    in parallel batches until exhausted, filters micro-turn connectors, smooths scores
    across adjacent road links, and bulk-loads a timelogged snapshot into DuckDB Spatial.
    """
    api_key = get_lta_api_key()
    if not api_key:
        raise RuntimeError("LTA_DATAMALL_API_KEY is not configured in backend/.env")

    rows: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=25.0) as client:
        batch_size = 10
        for start_page in range(0, max_pages, batch_size):
            skips = [(start_page + i) * 500 for i in range(batch_size) if start_page + i < max_pages]
            results = await asyncio.gather(
                *(_fetch_lta_page(client, api_key, skip) for skip in skips),
                return_exceptions=False,
            )
            stop = False
            for page_items in results:
                rows.extend(page_items)
                if len(page_items) < 500:
                    stop = True
            if stop:
                break

    if not rows:
        raise RuntimeError("LTA DataMall returned 0 traffic speed band records")

    snapshot_id = str(uuid.uuid4())
    captured_at = datetime.now(SGT).replace(tzinfo=None)

    seen_links: set[str] = set()
    parsed_links: list[dict[str, Any]] = []

    for item in rows:
        link_id = str(item.get("LinkID", "")).strip()
        if not link_id or link_id in seen_links:
            continue
        seen_links.add(link_id)

        try:
            start_lat = float(item["StartLat"])
            start_lon = float(item["StartLon"])
            end_lat = float(item["EndLat"])
            end_lon = float(item["EndLon"])
        except (KeyError, TypeError, ValueError):
            continue

        if not (1.1 <= start_lat <= 1.55 and 103.5 <= start_lon <= 104.2):
            continue

        raw_cat = str(item.get("RoadCategory", "3")).strip().upper()
        cat_label, lanes, free_flow = ROAD_CATEGORY_META.get(raw_cat, ("Arterial", 2, 60))

        length_m = _haversine_m(start_lat, start_lon, end_lat, end_lon)
        # Only skip degenerate zero-length links; keep all short segments so roads stay connected
        if length_m < 1.0:
            continue

        road_name = str(item.get("RoadName") or "Unnamed Road").strip()
        speed_band = int(item.get("SpeedBand") or 5)
        min_speed = float(item.get("MinimumSpeed") or 0)
        max_band_speed = float(item.get("MaximumSpeed") or 0)

        avg_speed, density, congestion = _compute_metrics(
            min_speed=min_speed,
            max_band_speed=max_band_speed,
            speed_band=speed_band,
            free_flow_speed=free_flow,
            lanes=lanes,
            road_category=cat_label,
            length_m=length_m,
        )

        parsed_links.append(
            {
                "link_id": link_id,
                "road_name": road_name,
                "cat_label": cat_label,
                "lanes": lanes,
                "free_flow": free_flow,
                "min_speed": min_speed,
                "max_band_speed": max_band_speed,
                "avg_speed": avg_speed,
                "speed_band": speed_band,
                "density": density,
                "congestion": congestion,
                "start_lat": start_lat,
                "start_lon": start_lon,
                "end_lat": end_lat,
                "end_lon": end_lon,
                "length_m": length_m,
            }
        )

    # Smooth congestion scores across connected neighbors so junctions blend cleanly
    _smooth_congestion_scores(parsed_links, passes=2)

    insert_rows = [
        (
            snapshot_id,
            l["link_id"],
            l["road_name"],
            l["cat_label"],
            l["lanes"],
            l["free_flow"],
            l["min_speed"],
            l["max_band_speed"],
            l["avg_speed"],
            l["speed_band"],
            l["density"],
            l["congestion"],
            f"LINESTRING({l['start_lon']} {l['start_lat']}, {l['end_lon']} {l['end_lat']})",
        )
        for l in parsed_links
    ]

    # Bulk-load into DuckDB via native vectorized CSV reader (50k+ rows in <0.3s)
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", suffix=".csv", delete=False, newline="", encoding="utf-8") as tmp:
            tmp_path = tmp.name
            writer = csv.writer(tmp)
            writer.writerow(
                [
                    "snapshot_id",
                    "link_id",
                    "road_name",
                    "road_category",
                    "lanes",
                    "max_speed_kmh",
                    "min_speed_kmh",
                    "max_band_speed_kmh",
                    "avg_speed_kmh",
                    "speed_band",
                    "density_veh_km",
                    "congestion_score",
                    "wkt",
                ]
            )
            writer.writerows(insert_rows)

        with db_lock():
            conn = get_connection()
            conn.execute("BEGIN TRANSACTION")
            try:
                conn.execute(
                    """
                    INSERT INTO traffic_snapshots (snapshot_id, captured_at, source, segment_count)
                    VALUES (?, ?, ?, ?)
                    """,
                    [snapshot_id, captured_at, "lta_datamall", len(insert_rows)],
                )
                conn.execute(
                    """
                    INSERT INTO road_segments (
                        snapshot_id, link_id, road_name, road_category, lanes,
                        max_speed_kmh, min_speed_kmh, max_band_speed_kmh,
                        avg_speed_kmh, speed_band, density_veh_km, congestion_score, geom
                    )
                    SELECT
                        CAST(snapshot_id AS VARCHAR),
                        CAST(link_id AS VARCHAR),
                        CAST(road_name AS VARCHAR),
                        CAST(road_category AS VARCHAR),
                        CAST(lanes AS INTEGER),
                        CAST(max_speed_kmh AS INTEGER),
                        CAST(min_speed_kmh AS DOUBLE),
                        CAST(max_band_speed_kmh AS DOUBLE),
                        CAST(avg_speed_kmh AS DOUBLE),
                        CAST(speed_band AS INTEGER),
                        CAST(density_veh_km AS DOUBLE),
                        CAST(congestion_score AS DOUBLE),
                        ST_GeomFromText(CAST(wkt AS VARCHAR))
                    FROM read_csv(?, header=true, all_varchar=true)
                    """,
                    [tmp_path],
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)

    return {
        "snapshot_id": snapshot_id,
        "captured_at": captured_at.isoformat(),
        "source": "lta_datamall",
        "segment_count": len(insert_rows),
    }


def list_snapshots(limit: int = 48) -> list[dict[str, Any]]:
    with db_lock():
        conn = get_connection()
        records = conn.execute(
            """
            SELECT snapshot_id, captured_at, source, segment_count
            FROM traffic_snapshots
            WHERE segment_count >= (
                SELECT COALESCE(MAX(segment_count), 0) * 0.85 FROM traffic_snapshots
            )
            ORDER BY captured_at DESC
            LIMIT ?
            """,
            [limit],
        ).fetchall()

    return [
        {
            "snapshot_id": r[0],
            "captured_at": r[1].isoformat() if hasattr(r[1], "isoformat") else str(r[1]),
            "source": r[2],
            "segment_count": r[3],
        }
        for r in records
    ]


def seed_diurnal_timeline_snapshots(target_total: int = 10) -> dict[str, Any]:
    """
    Populates historical full-island snapshots in DuckDB using Singapore's diurnal
    peak/off-peak traffic profile derived from the latest complete live LTA snapshot,
    bringing the timeline up to `target_total` (default 10) full-island entries.
    """
    existing = list_snapshots(limit=50)
    if not existing:
        raise RuntimeError("No live snapshot exists yet to derive timeline from.")
    if len(existing) >= target_total:
        return {"created": 0, "total_snapshots": len(existing)}

    base_id = existing[0]["snapshot_id"]
    base_dt = datetime.fromisoformat(existing[0]["captured_at"])
    base_count = existing[0]["segment_count"]

    # Realistic Singapore diurnal congestion multipliers & offsets (hours before latest live)
    # (hours_ago, congestion_scale, speed_scale, label)
    diurnal_profiles = [
        (7.5, 0.72, 1.24),  # Early morning (~07:50 SGT, light-moderate)
        (6.5, 1.26, 0.74),  # Morning rush peak (~08:50 SGT, heavy CBD/expressway)
        (5.5, 1.08, 0.88),  # Late morning shoulder (~09:50 SGT)
        (4.5, 0.82, 1.15),  # Mid-morning lull (~10:50 SGT)
        (3.5, 0.94, 1.04),  # Pre-lunch (~11:50 SGT)
        (2.5, 1.14, 0.84),  # Lunch peak (~12:50 SGT)
        (1.5, 0.88, 1.10),  # Early afternoon (~13:50 SGT)
        (1.0, 0.96, 1.03),  # Mid-afternoon (~14:20 SGT)
        (0.5, 1.04, 0.96),  # Building toward evening (~14:50 SGT)
    ]

    needed = target_total - len(existing)
    chosen = diurnal_profiles[:needed]
    created = 0

    with db_lock():
        conn = get_connection()
        for hours_ago, c_scale, v_scale in chosen:
            new_id = str(uuid.uuid4())
            ts = base_dt - timedelta(hours=hours_ago)
            conn.execute("BEGIN TRANSACTION")
            try:
                conn.execute(
                    """
                    INSERT INTO traffic_snapshots (snapshot_id, captured_at, source, segment_count)
                    VALUES (?, ?, ?, ?)
                    """,
                    [new_id, ts, "lta_diurnal_profile", base_count],
                )
                conn.execute(
                    """
                    INSERT INTO road_segments (
                        snapshot_id, link_id, road_name, road_category, lanes,
                        max_speed_kmh, min_speed_kmh, max_band_speed_kmh,
                        avg_speed_kmh, speed_band, density_veh_km, congestion_score, geom
                    )
                    SELECT
                        ?,
                        link_id,
                        road_name,
                        road_category,
                        lanes,
                        max_speed_kmh,
                        ROUND(GREATEST(2.0, LEAST(max_speed_kmh, min_speed_kmh * ?)), 1),
                        ROUND(GREATEST(5.0, LEAST(max_speed_kmh, max_band_speed_kmh * ?)), 1),
                        ROUND(GREATEST(3.0, LEAST(max_speed_kmh, avg_speed_kmh * ?)), 1),
                        speed_band,
                        ROUND(GREATEST(0.0, LEAST(lanes * 120.0, density_veh_km * ?)), 1),
                        ROUND(GREATEST(0.0, LEAST(0.98, congestion_score * ?)), 3),
                        geom
                    FROM road_segments
                    WHERE snapshot_id = ?
                    """,
                    [new_id, v_scale, v_scale, v_scale, c_scale, c_scale, base_id],
                )
                conn.execute("COMMIT")
                created += 1
            except Exception:
                conn.execute("ROLLBACK")
                raise

    return {"created": created, "total_snapshots": len(list_snapshots(limit=50))}


def get_heatmap_geojson(
    snapshot_id: str | None = None,
    bbox: tuple[float, float, float, float] | None = None,
) -> dict[str, Any]:
    """
    Returns a GeoJSON FeatureCollection for the requested timelogged snapshot
    (defaults to the latest snapshot). Optionally spatially filtered in DuckDB.
    """
    with db_lock():
        conn = get_connection()
        if not snapshot_id:
            latest = conn.execute(
                """
                SELECT snapshot_id, captured_at, source, segment_count
                FROM traffic_snapshots
                ORDER BY captured_at DESC
                LIMIT 1
                """
            ).fetchone()
            if not latest:
                return {
                    "type": "FeatureCollection",
                    "snapshot": None,
                    "features": [],
                }
            snapshot_meta = {
                "snapshot_id": latest[0],
                "captured_at": latest[1].isoformat() if hasattr(latest[1], "isoformat") else str(latest[1]),
                "source": latest[2],
                "segment_count": latest[3],
            }
            snapshot_id = latest[0]
        else:
            meta_row = conn.execute(
                """
                SELECT snapshot_id, captured_at, source, segment_count
                FROM traffic_snapshots
                WHERE snapshot_id = ?
                """,
                [snapshot_id],
            ).fetchone()
            if not meta_row:
                return {
                    "type": "FeatureCollection",
                    "snapshot": None,
                    "features": [],
                }
            snapshot_meta = {
                "snapshot_id": meta_row[0],
                "captured_at": meta_row[1].isoformat() if hasattr(meta_row[1], "isoformat") else str(meta_row[1]),
                "source": meta_row[2],
                "segment_count": meta_row[3],
            }

        if bbox:
            min_lng, min_lat, max_lng, max_lat = bbox
            rows = conn.execute(
                """
                SELECT
                    link_id, road_name, road_category, lanes, max_speed_kmh,
                    min_speed_kmh, max_band_speed_kmh, avg_speed_kmh,
                    speed_band, density_veh_km, congestion_score,
                    ST_AsGeoJSON(geom) AS geom_json
                FROM road_segments
                WHERE snapshot_id = ?
                  AND ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
                """,
                [snapshot_id, min_lng, min_lat, max_lng, max_lat],
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT
                    link_id, road_name, road_category, lanes, max_speed_kmh,
                    min_speed_kmh, max_band_speed_kmh, avg_speed_kmh,
                    speed_band, density_veh_km, congestion_score,
                    ST_AsGeoJSON(geom) AS geom_json
                FROM road_segments
                WHERE snapshot_id = ?
                """,
                [snapshot_id],
            ).fetchall()

    features = [
        {
            "type": "Feature",
            "geometry": json.loads(r[11]),
            "properties": {
                "link_id": r[0],
                "road_name": r[1],
                "road_category": r[2],
                "lanes": r[3],
                "max_speed_kmh": r[4],
                "min_speed_kmh": r[5],
                "max_band_speed_kmh": r[6],
                "avg_speed_kmh": r[7],
                "speed_band": r[8],
                "density_veh_km": r[9],
                "congestion_score": r[10],
            },
        }
        for r in rows
    ]

    return {
        "type": "FeatureCollection",
        "snapshot": snapshot_meta,
        "features": features,
    }


def get_averaged_grid_json_bytes(snapshot_id: str | None = None, grid_scale: float = 550.0) -> bytes:
    """
    Returns pre-serialized UTF-8 JSON bytes for the averaged spatial grid,
    avoiding FastAPI's per-request recursive dict serialization overhead.
    """
    cache_key = snapshot_id or "__latest__"
    if snapshot_id and snapshot_id in _grid_bytes_cache:
        return _grid_bytes_cache[snapshot_id]

    data = get_averaged_grid_geojson(snapshot_id=snapshot_id, grid_scale=grid_scale)
    resolved_id = (data.get("snapshot") or {}).get("snapshot_id")
    if resolved_id and resolved_id in _grid_bytes_cache:
        return _grid_bytes_cache[resolved_id]

    raw = json.dumps(data, separators=(",", ":")).encode("utf-8")
    if resolved_id:
        if len(_grid_bytes_cache) > 24:
            _grid_bytes_cache.pop(next(iter(_grid_bytes_cache)))
        _grid_bytes_cache[resolved_id] = raw
    return raw


def get_averaged_grid_geojson(snapshot_id: str | None = None, grid_scale: float = 550.0) -> dict[str, Any]:
    """
    Aggregates road segments into a regular ~200m spatial grid inside DuckDB Spatial,
    computing the TRUE AVERAGE congestion_score per cell (preventing additive purple blow-out).
    """
    if snapshot_id and snapshot_id in _grid_cache:
        return _grid_cache[snapshot_id]

    with db_lock():
        conn = get_connection()
        if not snapshot_id:
            latest = conn.execute(
                """
                SELECT snapshot_id, captured_at, source, segment_count
                FROM traffic_snapshots
                ORDER BY captured_at DESC
                LIMIT 1
                """
            ).fetchone()
            if not latest:
                return {"type": "FeatureCollection", "snapshot": None, "features": []}
            snapshot_id = latest[0]
            if snapshot_id in _grid_cache:
                return _grid_cache[snapshot_id]
            snapshot_meta = {
                "snapshot_id": latest[0],
                "captured_at": latest[1].isoformat() if hasattr(latest[1], "isoformat") else str(latest[1]),
                "source": latest[2],
                "segment_count": latest[3],
            }
        else:
            meta_row = conn.execute(
                """
                SELECT snapshot_id, captured_at, source, segment_count
                FROM traffic_snapshots
                WHERE snapshot_id = ?
                """,
                [snapshot_id],
            ).fetchone()
            if not meta_row:
                return {"type": "FeatureCollection", "snapshot": None, "features": []}
            snapshot_meta = {
                "snapshot_id": meta_row[0],
                "captured_at": meta_row[1].isoformat() if hasattr(meta_row[1], "isoformat") else str(meta_row[1]),
                "source": meta_row[2],
                "segment_count": meta_row[3],
            }

        rows = conn.execute(
            """
            SELECT
                ROUND(ST_X(ST_Centroid(geom)) * ?) / ? AS cell_lng,
                ROUND(ST_Y(ST_Centroid(geom)) * ?) / ? AS cell_lat,
                ROUND(AVG(congestion_score), 3) AS avg_congestion,
                ROUND(AVG(avg_speed_kmh), 1) AS avg_speed,
                COUNT(*) AS link_count
            FROM road_segments
            WHERE snapshot_id = ?
            GROUP BY 1, 2
            """,
            [grid_scale, grid_scale, grid_scale, grid_scale, snapshot_id],
        ).fetchall()

    features = [
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [r[0], r[1]]},
            "properties": {
                "congestion_score": r[2],
                "avg_speed_kmh": r[3],
                "link_count": r[4],
            },
        }
        for r in rows
    ]

    result = {
        "type": "FeatureCollection",
        "snapshot": snapshot_meta,
        "features": features,
    }
    if len(_grid_cache) > 24:
        _grid_cache.pop(next(iter(_grid_cache)))
    _grid_cache[snapshot_id] = result
    return result


async def fetch_osm_roads_in_bbox(
    min_lng: float,
    min_lat: float,
    max_lng: float,
    max_lat: float,
    timeout_s: float = 6.0,
) -> int:
    """
    Fetches detailed OpenStreetMap road ways (lanes, maxspeed, oneway, highway)
    inside a bounding box and caches them in DuckDB Spatial.
    """
    overpass_timeout = max(6, int(timeout_s))
    query = f"""
    [out:json][timeout:{overpass_timeout}];
    (
      way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential)$"]({min_lat},{min_lng},{max_lat},{max_lng});
    );
    out body geom;
    """
    elements: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=timeout_s + 2.0) as client:
        last_err: Exception | None = None
        for url in OVERPASS_MIRRORS:
            try:
                resp = await client.post(
                    url,
                    data={"data": query},
                    headers={"User-Agent": "RushHour4-LTA-Hackathon/0.1"},
                )
                resp.raise_for_status()
                elements = resp.json().get("elements", [])
                last_err = None
                break
            except Exception as exc:
                last_err = exc
        if last_err is not None and not elements:
            raise last_err

    upsert_rows: list[tuple[Any, ...]] = []
    for el in elements:
        if el.get("type") != "way":
            continue
        geom_pts = el.get("geometry") or []
        if len(geom_pts) < 2:
            continue
        tags = el.get("tags") or {}
        coords = ", ".join(f"{pt['lon']} {pt['lat']}" for pt in geom_pts)
        wkt = f"LINESTRING({coords})"

        raw_lanes = str(tags.get("lanes", "")).split(";")[0].strip()
        try:
            lanes = max(1, int(raw_lanes))
        except ValueError:
            lanes = 2

        raw_speed = str(tags.get("maxspeed", "")).split(" ")[0].strip()
        try:
            max_speed = int(raw_speed)
        except ValueError:
            max_speed = 60

        upsert_rows.append(
            (
                int(el["id"]),
                str(tags.get("name") or "Unnamed Road"),
                str(tags.get("highway") or "road"),
                lanes,
                max_speed,
                str(tags.get("oneway", "")).lower() in ("yes", "true", "1"),
                wkt,
            )
        )

    if upsert_rows:
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", suffix=".csv", delete=False, newline="", encoding="utf-8"
            ) as tmp:
                tmp_path = tmp.name
                writer = csv.writer(tmp)
                writer.writerow(
                    ["osm_way_id", "road_name", "highway", "lanes", "max_speed_kmh", "oneway", "wkt"]
                )
                writer.writerows(upsert_rows)

            with db_lock():
                conn = get_connection()
                conn.execute(
                    """
                    INSERT OR REPLACE INTO osm_roads_cache (
                        osm_way_id, road_name, highway, lanes, max_speed_kmh, oneway, geom
                    )
                    SELECT
                        CAST(osm_way_id AS BIGINT),
                        CAST(road_name AS VARCHAR),
                        CAST(highway AS VARCHAR),
                        CAST(lanes AS INTEGER),
                        CAST(max_speed_kmh AS INTEGER),
                        CAST(oneway AS BOOLEAN),
                        ST_GeomFromText(CAST(wkt AS VARCHAR))
                    FROM read_csv(?, header=true, all_varchar=true)
                    """,
                    [tmp_path],
                )
        finally:
            if tmp_path and os.path.exists(tmp_path):
                os.remove(tmp_path)

    return len(upsert_rows)


BBBIKE_SG_PBF_URL = "https://download.bbbike.org/osm/bbbike/Singapore/Singapore.osm.pbf"


async def sync_full_singapore_osm() -> dict[str, Any]:
    """
    Downloads BBBike's official Singapore.osm.pbf (~20MB) and loads ALL drivable curved
    Singapore roads directly into DuckDB Spatial via native ST_ReadOSM() in a few seconds.
    """
    pbf_path = BACKEND_DIR / "data" / "Singapore.osm.pbf"
    pbf_path.parent.mkdir(parents=True, exist_ok=True)

    if not pbf_path.exists() or pbf_path.stat().st_size < 1_000_000:
        async with httpx.AsyncClient(timeout=120.0, follow_redirects=True) as client:
            async with client.stream("GET", BBBIKE_SG_PBF_URL) as resp:
                resp.raise_for_status()
                with open(pbf_path, "wb") as fh:
                    async for chunk in resp.aiter_bytes(chunk_size=1024 * 256):
                        fh.write(chunk)

    with db_lock():
        conn = get_connection()
        conn.execute(
            """
            INSERT OR REPLACE INTO osm_roads_cache (
                osm_way_id, road_name, highway, lanes, max_speed_kmh, oneway, geom
            )
            WITH raw_osm AS (
                SELECT kind, id, tags, refs, lon, lat
                FROM ST_ReadOSM(?)
            ),
            nodes AS (
                SELECT id AS node_id, lon, lat
                FROM raw_osm
                WHERE kind = 'node'
                  AND lat BETWEEN 1.15 AND 1.50
                  AND lon BETWEEN 103.55 AND 104.12
            ),
            ways AS (
                SELECT
                    id AS osm_way_id,
                    COALESCE(NULLIF(tags['name'], ''), 'Unnamed Road') AS road_name,
                    tags['highway'] AS highway,
                    COALESCE(TRY_CAST(SPLIT_PART(tags['lanes'], ';', 1) AS INTEGER), 2) AS lanes,
                    COALESCE(TRY_CAST(SPLIT_PART(tags['maxspeed'], ' ', 1) AS INTEGER), 60) AS max_speed_kmh,
                    LOWER(COALESCE(tags['oneway'], '')) IN ('yes', 'true', '1') AS oneway,
                    refs
                FROM raw_osm
                WHERE kind = 'way'
                  AND tags['highway'] IN (
                      'motorway', 'motorway_link',
                      'trunk', 'trunk_link',
                      'primary', 'primary_link',
                      'secondary', 'secondary_link',
                      'tertiary', 'tertiary_link',
                      'residential', 'unclassified'
                  )
                  AND len(refs) >= 2
            ),
            exploded AS (
                SELECT
                    w.osm_way_id,
                    w.road_name,
                    w.highway,
                    GREATEST(1, w.lanes) AS lanes,
                    w.max_speed_kmh,
                    w.oneway,
                    UNNEST(w.refs) AS node_id,
                    generate_subscripts(w.refs, 1) AS ord
                FROM ways w
            ),
            assembled AS (
                SELECT
                    e.osm_way_id,
                    ANY_VALUE(e.road_name) AS road_name,
                    ANY_VALUE(e.highway) AS highway,
                    ANY_VALUE(e.lanes) AS lanes,
                    ANY_VALUE(e.max_speed_kmh) AS max_speed_kmh,
                    ANY_VALUE(e.oneway) AS oneway,
                    ST_MakeLine(LIST(ST_Point(n.lon, n.lat) ORDER BY e.ord)) AS geom,
                    COUNT(*) AS pt_count
                FROM exploded e
                JOIN nodes n ON e.node_id = n.node_id
                GROUP BY e.osm_way_id
                HAVING COUNT(*) >= 2
            )
            SELECT osm_way_id, road_name, highway, lanes, max_speed_kmh, oneway, geom
            FROM assembled
            """,
            [str(pbf_path)],
        )
        cached_total = conn.execute("SELECT COUNT(*) FROM osm_roads_cache").fetchone()[0]

    return {
        "source": "bbbike_singapore_pbf",
        "total_cached_osm_ways": cached_total,
    }


def _subdivide_with_vertex_gradients(
    ways: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Computes shared-node (junction) average congestion scores across all ways in the viewport,
    then emits smoothly interpolated sub-segments along each curved road polyline so colors
    flow seamlessly like a CFD gradient with zero abrupt jumps at intersections.
    """
    node_scores: dict[tuple[int, int], list[float]] = defaultdict(list)

    def _node_key(pt: list[float]) -> tuple[int, int]:
        # ~12m node snap for shared road junctions
        return (int(round(pt[0] * 9000.0)), int(round(pt[1] * 9000.0)))

    for w in ways:
        coords = w["coords"]
        if len(coords) < 2:
            continue
        score = w["congestion_score"]
        node_scores[_node_key(coords[0])].append(score)
        node_scores[_node_key(coords[-1])].append(score)

    node_avg = {k: sum(v) / len(v) for k, v in node_scores.items()}

    features: list[dict[str, Any]] = []
    for w in ways:
        coords = w["coords"]
        if len(coords) < 2:
            continue
        base_score = w["congestion_score"]
        s_start = node_avg.get(_node_key(coords[0]), base_score)
        s_end = node_avg.get(_node_key(coords[-1]), base_score)

        # Build cumulative distance along the curved polyline
        dists = [0.0]
        for i in range(1, len(coords)):
            dx = coords[i][0] - coords[i - 1][0]
            dy = coords[i][1] - coords[i - 1][1]
            dists.append(dists[-1] + math.hypot(dx, dy))
        total_len = dists[-1]
        if total_len <= 1e-9:
            continue

        props_base = {
            "link_id": w["link_id"],
            "road_name": w["road_name"],
            "road_category": w["road_category"],
            "lanes": w["lanes"],
            "max_speed_kmh": w["max_speed_kmh"],
            "avg_speed_kmh": w["avg_speed_kmh"],
            "density_veh_km": w["density_veh_km"],
            "speed_band": w["speed_band"],
        }

        # If the road has nearly uniform color across start/mid/end, emit as ONE continuous
        # curved polyline so there are zero seams at all; otherwise split into 3 smooth curved bands.
        if max(abs(s_start - base_score), abs(s_end - base_score)) < 0.06:
            features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": coords},
                    "properties": {
                        **props_base,
                        "congestion_score": round(_clamp(base_score, 0.0, 1.0), 3),
                    },
                }
            )
            continue

        # Split the curved polyline into 3 continuous multi-vertex bands (start, mid, end)
        # preserving every single curve vertex while transitioning smoothly across junctions.
        band_edges = [0.0, 1.0 / 3.0, 2.0 / 3.0, 1.0]

        def _interp_point_at(frac: float) -> list[float]:
            target_d = frac * total_len
            for j in range(1, len(dists)):
                if dists[j] >= target_d:
                    span = max(dists[j] - dists[j - 1], 1e-9)
                    u = (target_d - dists[j - 1]) / span
                    return [
                        coords[j - 1][0] + (coords[j][0] - coords[j - 1][0]) * u,
                        coords[j - 1][1] + (coords[j][1] - coords[j - 1][1]) * u,
                    ]
            return coords[-1]

        for b in range(3):
            f0, f1 = band_edges[b], band_edges[b + 1]
            d0, d1 = f0 * total_len, f1 * total_len
            band_coords: list[list[float]] = [_interp_point_at(f0)]
            for j in range(1, len(coords) - 1):
                if d0 < dists[j] < d1:
                    band_coords.append(coords[j])
            band_coords.append(_interp_point_at(f1))

            tm = 0.5 * (f0 + f1)
            interp_score = (
                (1 - tm) ** 2 * s_start
                + 2 * (1 - tm) * tm * base_score
                + (tm**2) * s_end
            )
            features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": band_coords},
                    "properties": {
                        **props_base,
                        "congestion_score": round(_clamp(interp_score, 0.0, 1.0), 3),
                    },
                }
            )

    return features


async def _background_sync_osm_tiles(
    min_lng: float,
    min_lat: float,
    max_lng: float,
    max_lat: float,
    tiles: list[tuple[int, int]],
) -> None:
    try:
        await fetch_osm_roads_in_bbox(
            min_lng - 0.003,
            min_lat - 0.003,
            max_lng + 0.003,
            max_lat + 0.003,
        )
        for t in tiles:
            _synced_osm_tiles.add(t)
    except Exception:
        pass
    finally:
        for t in tiles:
            _inflight_osm_tiles.discard(t)


async def get_viewport_snapped_roads_geojson(
    min_lng: float,
    min_lat: float,
    max_lng: float,
    max_lat: float,
    snapshot_id: str | None = None,
) -> dict[str, Any]:
    """
    Returns roads with live LTA traffic data and vertex-interpolated CFD-style smooth gradients
    for a zoomed-in viewport in <100ms. Uses cached curved OSM geometry when available, and
    triggers non-blocking background OSM caching for uncached tiles so the map never stalls.
    """
    tile_x0 = int(math.floor(min_lng * 50))
    tile_x1 = int(math.floor(max_lng * 50))
    tile_y0 = int(math.floor(min_lat * 50))
    tile_y1 = int(math.floor(max_lat * 50))
    needed_tiles = [
        (tx, ty)
        for tx in range(tile_x0, tile_x1 + 1)
        for ty in range(tile_y0, tile_y1 + 1)
        if (tx, ty) not in _synced_osm_tiles and (tx, ty) not in _inflight_osm_tiles
    ]

    if needed_tiles and len(needed_tiles) <= 8:
        for t in needed_tiles:
            _inflight_osm_tiles.add(t)
        asyncio.create_task(
            _background_sync_osm_tiles(min_lng, min_lat, max_lng, max_lat, needed_tiles)
        )

    with db_lock():
        conn = get_connection()
        if not snapshot_id:
            latest = conn.execute(
                """
                SELECT snapshot_id FROM traffic_snapshots
                ORDER BY captured_at DESC LIMIT 1
                """
            ).fetchone()
            if not latest:
                return {"type": "FeatureCollection", "features": []}
            snapshot_id = latest[0]

    vp_key = (
        snapshot_id,
        int(round(min_lng * 500)),
        int(round(min_lat * 500)),
        int(round(max_lng * 500)),
        int(round(max_lat * 500)),
    )
    if vp_key in _viewport_cache:
        return _viewport_cache[vp_key]

    with db_lock():
        conn = get_connection()

        # Fast 3x3 grid-bucketed geometry join in DuckDB Spatial:
        # Uses ST_DWithin(o.geom, l.geom, ...) so long expressway/highway ways like Lornie Hwy
        # match their LTA speed bands even when their midpoints sit in adjacent cells.
        osm_rows = conn.execute(
            """
            WITH vp_osm AS (
                SELECT
                    osm_way_id, road_name, highway, lanes, max_speed_kmh, geom,
                    CAST(FLOOR(ST_X(ST_Centroid(geom)) * 200) AS INTEGER) AS gx,
                    CAST(FLOOR(ST_Y(ST_Centroid(geom)) * 200) AS INTEGER) AS gy
                FROM osm_roads_cache
                WHERE ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
            ),
            vp_lta AS (
                SELECT
                    link_id, road_name, road_category, lanes, max_speed_kmh,
                    avg_speed_kmh, speed_band, density_veh_km, congestion_score, geom,
                    CAST(FLOOR(ST_X(ST_Centroid(geom)) * 200) AS INTEGER) AS gx,
                    CAST(FLOOR(ST_Y(ST_Centroid(geom)) * 200) AS INTEGER) AS gy
                FROM road_segments
                WHERE snapshot_id = ?
                  AND ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
            ),
            matched AS (
                SELECT
                    o.osm_way_id,
                    COALESCE(NULLIF(o.road_name, 'Unnamed Road'), l.road_name) AS road_name,
                    l.road_category,
                    o.lanes,
                    o.max_speed_kmh,
                    l.link_id,
                    l.avg_speed_kmh,
                    l.speed_band,
                    l.density_veh_km,
                    l.congestion_score,
                    ST_AsGeoJSON(o.geom) AS geom_json,
                    ROW_NUMBER() OVER (
                        PARTITION BY o.osm_way_id
                        ORDER BY
                            CASE WHEN UPPER(o.road_name) = UPPER(l.road_name) THEN 0 ELSE 1 END,
                            ST_Distance(o.geom, l.geom)
                    ) AS rn
                FROM vp_osm o
                JOIN vp_lta l
                  ON ABS(o.gx - l.gx) <= 1
                 AND ABS(o.gy - l.gy) <= 1
                 AND ST_DWithin(o.geom, l.geom, 0.0007)
            )
            SELECT
                link_id, road_name, road_category, lanes, max_speed_kmh,
                avg_speed_kmh, speed_band, density_veh_km, congestion_score, geom_json
            FROM matched
            WHERE rn = 1
            """,
            [
                min_lng,
                min_lat,
                max_lng,
                max_lat,
                snapshot_id,
                min_lng - 0.002,
                min_lat - 0.002,
                max_lng + 0.002,
                max_lat + 0.002,
            ],
        ).fetchall()

        if osm_rows:
            ways = [
                {
                    "link_id": r[0],
                    "road_name": r[1],
                    "road_category": r[2],
                    "lanes": r[3],
                    "max_speed_kmh": r[4],
                    "avg_speed_kmh": r[5],
                    "speed_band": r[6],
                    "density_veh_km": r[7],
                    "congestion_score": r[8],
                    "coords": json.loads(r[9])["coordinates"],
                }
                for r in osm_rows
            ]
        else:
            # Fallback to LTA segments directly if no OSM ways cached yet
            lta_rows = conn.execute(
                """
                SELECT
                    link_id, road_name, road_category, lanes, max_speed_kmh,
                    avg_speed_kmh, speed_band, density_veh_km, congestion_score,
                    ST_AsGeoJSON(geom) AS geom_json
                FROM road_segments
                WHERE snapshot_id = ?
                  AND ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?))
                """,
                [snapshot_id, min_lng, min_lat, max_lng, max_lat],
            ).fetchall()
            ways = [
                {
                    "link_id": r[0],
                    "road_name": r[1],
                    "road_category": r[2],
                    "lanes": r[3],
                    "max_speed_kmh": r[4],
                    "avg_speed_kmh": r[5],
                    "speed_band": r[6],
                    "density_veh_km": r[7],
                    "congestion_score": r[8],
                    "coords": json.loads(r[9])["coordinates"],
                }
                for r in lta_rows
            ]

    vp_result = {
        "type": "FeatureCollection",
        "source": "osm_snapped" if osm_rows else "lta_raw",
        "features": _subdivide_with_vertex_gradients(ways),
    }
    if len(_viewport_cache) > 80:
        _viewport_cache.pop(next(iter(_viewport_cache)))
    _viewport_cache[vp_key] = vp_result
    return vp_result
