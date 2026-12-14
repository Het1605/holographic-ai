from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.ai.port import AVATAR_EMOTIONS, PersonaConfig
from app.ai.registry import provider_registry
from app.db.sqlite_store import sqlite_store

router = APIRouter(prefix="/api/v1", tags=["ai-chat"])


class ProviderPatchRequest(BaseModel):
    provider: str = Field(min_length=1, max_length=32)
    model: str | None = Field(default=None, max_length=128)


class PersonaCreateRequest(BaseModel):
    id: str = Field(default="", max_length=64)
    name: str = Field(min_length=1, max_length=80)
    system_prompt: str = Field(min_length=1, max_length=4000)
    default_emotion: str = Field(default="relaxed")
    voice_id: str = Field(default="af_heart", min_length=1, max_length=64)
    temperature: float = Field(default=0.7, ge=0.0, le=1.5)
    max_history_messages: int = Field(default=12, ge=2, le=40)


class PersonaPatchRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    system_prompt: str | None = Field(default=None, min_length=1, max_length=4000)
    default_emotion: str | None = Field(default=None)
    voice_id: str | None = Field(default=None, min_length=1, max_length=64)
    temperature: float | None = Field(default=None, ge=0.0, le=1.5)
    max_history_messages: int | None = Field(default=None, ge=2, le=40)


class PersonaDto(BaseModel):
    id: str
    name: str
    system_prompt: str
    default_emotion: str
    voice_id: str
    temperature: float
    max_history_messages: int


class SessionCreateRequest(BaseModel):
    title: str = Field(default="New Session", min_length=1, max_length=120)
    persona_id: str = Field(default="holo-default", min_length=1, max_length=64)


class SessionDto(BaseModel):
    id: str
    title: str
    persona_id: str
    created_at: str
    last_active_at: str


class MessageDto(BaseModel):
    id: int
    session_id: str
    turn_id: str
    role: str
    content: str
    emotion: str
    intensity: float
    provider: str
    created_at: str


class ToolAuditDto(BaseModel):
    id: int
    session_id: str
    turn_id: str
    approval_id: str | None
    execution_id: str
    call_id: str
    idempotency_key: str
    tool_name: str
    permission_tier: str
    event_type: str
    request_hash: str
    arguments_json: str
    approval_status: str
    execution_status: str
    result_summary: str
    created_at: str


def _persona_to_dto(persona: PersonaConfig) -> PersonaDto:
    return PersonaDto(
        id=persona.id,
        name=persona.name,
        system_prompt=persona.system_prompt,
        default_emotion=persona.default_emotion,
        voice_id=persona.voice_id,
        temperature=persona.temperature,
        max_history_messages=persona.max_history_messages,
    )


@router.get("/config/providers")
async def get_providers_config() -> dict[str, object]:
    """Return active LLM provider, fallback state, and available local Ollama models."""
    return await provider_registry.get_status_snapshot()


@router.patch("/config/providers")
async def patch_providers_config(payload: ProviderPatchRequest) -> dict[str, object]:
    """Switch active AI provider or local Ollama model without restarting backend."""
    ok = provider_registry.configure_active(payload.provider, payload.model)
    if not ok:
        raise HTTPException(status_code=422, detail=f"Unsupported provider '{payload.provider}'.")
    return await provider_registry.get_status_snapshot()


@router.get("/personas", response_model=list[PersonaDto])
async def list_personas() -> list[PersonaDto]:
    personas = await sqlite_store.list_personas()
    return [_persona_to_dto(p) for p in personas]


@router.post("/personas", response_model=PersonaDto, status_code=201)
async def create_persona(payload: PersonaCreateRequest) -> PersonaDto:
    if payload.default_emotion not in AVATAR_EMOTIONS:
        raise HTTPException(status_code=422, detail="Invalid default_emotion preset.")
    created = await sqlite_store.create_persona(
        PersonaConfig(
            id=payload.id,
            name=payload.name,
            system_prompt=payload.system_prompt,
            default_emotion=payload.default_emotion,
            voice_id=payload.voice_id,
            temperature=payload.temperature,
            max_history_messages=payload.max_history_messages,
        )
    )
    return _persona_to_dto(created)


@router.patch("/personas/{persona_id}", response_model=PersonaDto)
async def update_persona(persona_id: str, payload: PersonaPatchRequest) -> PersonaDto:
    if payload.default_emotion is not None and payload.default_emotion not in AVATAR_EMOTIONS:
        raise HTTPException(status_code=422, detail="Invalid default_emotion preset.")
    updates = payload.model_dump(exclude_none=True)
    updated = await sqlite_store.update_persona(persona_id, **updates)
    if updated is None:
        raise HTTPException(status_code=404, detail="Persona not found.")
    return _persona_to_dto(updated)


@router.get("/sessions", response_model=list[SessionDto])
async def list_sessions(limit: int = Query(default=30, ge=1, le=100)) -> list[SessionDto]:
    sessions = await sqlite_store.list_sessions(limit=limit)
    return [
        SessionDto(
            id=s.id,
            title=s.title,
            persona_id=s.persona_id,
            created_at=s.created_at,
            last_active_at=s.last_active_at,
        )
        for s in sessions
    ]


@router.post("/sessions", response_model=SessionDto, status_code=201)
async def create_session(payload: SessionCreateRequest) -> SessionDto:
    persona = await sqlite_store.get_persona(payload.persona_id)
    if persona is None:
        raise HTTPException(status_code=404, detail="Persona not found.")
    created = await sqlite_store.create_session(title=payload.title, persona_id=persona.id)
    return SessionDto(
        id=created.id,
        title=created.title,
        persona_id=created.persona_id,
        created_at=created.created_at,
        last_active_at=created.last_active_at,
    )


@router.get("/sessions/{session_id}/messages", response_model=list[MessageDto])
async def list_session_messages(
    session_id: str,
    limit: int = Query(default=100, ge=1, le=300),
) -> list[MessageDto]:
    session = await sqlite_store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found.")
    messages = await sqlite_store.list_messages(session_id, limit=limit)
    return [
        MessageDto(
            id=m.id,
            session_id=m.session_id,
            turn_id=m.turn_id,
            role=m.role,
            content=m.content,
            emotion=m.emotion,
            intensity=m.intensity,
            provider=m.provider,
            created_at=m.created_at,
        )
        for m in messages
    ]


@router.delete("/sessions/{session_id}", status_code=204)
async def delete_session(session_id: str) -> None:
    deleted = await sqlite_store.delete_session(session_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Session not found.")


@router.get("/tools/audits", response_model=list[ToolAuditDto])
async def list_tool_audits(
    session_id: str | None = None,
    limit: int = Query(default=100, ge=1, le=300),
) -> list[ToolAuditDto]:
    """Read-only view of immutable tool approval and execution audit ledger."""
    rows = await sqlite_store.list_tool_audits(session_id=session_id, limit=limit)
    return [
        ToolAuditDto(
            id=r.id,
            session_id=r.session_id,
            turn_id=r.turn_id,
            approval_id=r.approval_id,
            execution_id=r.execution_id,
            call_id=r.call_id,
            idempotency_key=r.idempotency_key,
            tool_name=r.tool_name,
            permission_tier=r.permission_tier,
            event_type=r.event_type,
            request_hash=r.request_hash,
            arguments_json=r.arguments_json,
            approval_status=r.approval_status,
            execution_status=r.execution_status,
            result_summary=r.result_summary,
            created_at=r.created_at,
        )
        for r in rows
    ]
