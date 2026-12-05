from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..services.advisor import analyze_bounding_box

router = APIRouter(prefix="/api/analyze", tags=["analyze"])


class BboxAnalyzeRequest(BaseModel):
    min_lng: float = Field(..., description="Southwest longitude")
    min_lat: float = Field(..., description="Southwest latitude")
    max_lng: float = Field(..., description="Northeast longitude")
    max_lat: float = Field(..., description="Northeast latitude")
    snapshot_id: str | None = None
    skip_gemini: bool = False


@router.post("/bbox")
async def analyze_bbox(req: BboxAnalyzeRequest) -> dict:
    if req.min_lng >= req.max_lng or req.min_lat >= req.max_lat:
        raise HTTPException(status_code=400, detail="Invalid bounding box coordinates.")
    try:
        return analyze_bounding_box(
            min_lng=req.min_lng,
            min_lat=req.min_lat,
            max_lng=req.max_lng,
            max_lat=req.max_lat,
            snapshot_id=req.snapshot_id,
            skip_gemini=req.skip_gemini,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
