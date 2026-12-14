from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.chat import router as chat_router
from app.api.health import router as health_router
from app.api.voice import router as voice_router
from app.api.ws_session import router as ws_router
from app.conversation.manager import conversation_manager
from app.core.config import settings


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Initialize LangGraph SQLite checkpointer on startup and close cleanly on shutdown."""
    await conversation_manager.startup()
    try:
        yield
    finally:
        await conversation_manager.aclose()


def create_app() -> FastAPI:
    """Construct the FastAPI application instance."""
    app = FastAPI(
        title="HOLO AI Backend",
        version="0.1.0",
        description="Modular AI orchestrator backend (Milestone 5 Phase L1)",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(health_router)
    app.include_router(chat_router)
    app.include_router(voice_router)
    app.include_router(ws_router)
    return app


app = create_app()
