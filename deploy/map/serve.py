"""Cloud Run entry for the LTA map: the friend's FastAPI app, the built map at /, and other /api calls
forwarded to the mobile app's Node API (NODE_API_URL), so the map needs no CORS or second origin."""
import os
from pathlib import Path

import httpx
from fastapi import Request, Response
from fastapi.staticfiles import StaticFiles

from app.main import app

NODE_API_URL = os.getenv("NODE_API_URL", "").rstrip("/")
STATIC_DIR = Path(os.getenv("STATIC_DIR", Path(__file__).parent / "static"))
HOP_HEADERS = {"host", "content-length", "connection", "transfer-encoding", "content-encoding"}


@app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
async def to_node_api(path: str, request: Request) -> Response:
    if not NODE_API_URL:
        return Response('{"detail":"Not Found"}', status_code=404, media_type="application/json")
    headers = {k: v for k, v in request.headers.items() if k.lower() not in HOP_HEADERS}
    async with httpx.AsyncClient(timeout=300) as client:
        r = await client.request(request.method, f"{NODE_API_URL}/api/{path}", params=request.query_params,
                                 content=await request.body(), headers=headers)
    out = {k: v for k, v in r.headers.items() if k.lower() not in HOP_HEADERS}
    return Response(r.content, status_code=r.status_code, headers=out)


if STATIC_DIR.is_dir():
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="map")
