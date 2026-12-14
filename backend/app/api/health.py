from fastapi import APIRouter
from pydantic import BaseModel

from app.ai.registry import provider_registry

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
        ai_provider=provider_registry.active_provider_name,
        milestone="M1",
    )
