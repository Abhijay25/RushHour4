import threading
import duckdb
from .config import get_db_path

_db_lock = threading.Lock()
_conn: duckdb.DuckDBPyConnection | None = None


def get_connection() -> duckdb.DuckDBPyConnection:
    global _conn
    if _conn is None:
        db_path = get_db_path()
        conn = duckdb.connect(str(db_path))
        conn.execute("INSTALL spatial;")
        conn.execute("LOAD spatial;")
        _init_schema(conn)
        _conn = conn
    return _conn


def _init_schema(conn: duckdb.DuckDBPyConnection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS traffic_snapshots (
            snapshot_id VARCHAR PRIMARY KEY,
            captured_at TIMESTAMP NOT NULL,
            source VARCHAR NOT NULL,
            segment_count INTEGER NOT NULL
        );
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS road_segments (
            snapshot_id VARCHAR NOT NULL,
            link_id VARCHAR NOT NULL,
            road_name VARCHAR NOT NULL,
            road_category VARCHAR NOT NULL,
            lanes INTEGER NOT NULL,
            max_speed_kmh INTEGER NOT NULL,
            min_speed_kmh DOUBLE NOT NULL,
            max_band_speed_kmh DOUBLE NOT NULL,
            avg_speed_kmh DOUBLE NOT NULL,
            speed_band INTEGER NOT NULL,
            density_veh_km DOUBLE NOT NULL,
            congestion_score DOUBLE NOT NULL,
            geom GEOMETRY NOT NULL
        );
        """
    )

    conn.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_road_segments_snapshot
        ON road_segments (snapshot_id);
        """
    )

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS osm_roads_cache (
            osm_way_id BIGINT PRIMARY KEY,
            road_name VARCHAR NOT NULL,
            highway VARCHAR NOT NULL,
            lanes INTEGER NOT NULL,
            max_speed_kmh INTEGER NOT NULL,
            oneway BOOLEAN NOT NULL,
            geom GEOMETRY NOT NULL
        );
        """
    )


def db_lock() -> threading.Lock:
    return _db_lock
