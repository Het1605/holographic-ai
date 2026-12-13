from fastapi import APIRouter
from pydantic import BaseModel

from app.core.config import settings

router = APIRouter(prefix="/api/v1", tags=["system"])


class HealthResponse(BaseModel):
    status: str
    service: str
    ai_provider: str
    milestone: str


@router.get("/health", response_model=HealthResponse)
async def get_health() -> HealthResponse:
    """Return service readiness and active AI provider mode."""
    return HealthResponse(
        status="ok",
        service="holo-ai-backend",
        ai_provider=settings.ai_provider,
        milestone="M1",
    )
