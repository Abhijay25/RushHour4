from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from .config import get_gemini_api_key, get_lta_api_key
from .db import get_connection
from .routers.analyze import router as analyze_router
from .routers.traffic import router as traffic_router

app = FastAPI(
    title="RushHour4 API",
    description="Backend API for RushHour4 — LTA Traffic Intelligence & Citizen Reporting",
    version="0.2.0",
)

app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "*",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(traffic_router)
app.include_router(analyze_router)


@app.on_event("startup")
async def startup_event() -> None:
    # Initialize DuckDB + spatial extension on startup
    get_connection()


@app.get("/api/health")
async def health_check() -> dict:
    return {
        "status": "ok",
        "lta_datamall_configured": bool(get_lta_api_key()),
        "gemini_configured": bool(get_gemini_api_key()),
    }
