import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from pydantic import BaseModel, Field, ValidationError

from app.ai.port import PermissionTier, ToolSchema
from app.ai.registry import ProviderRegistry
from app.db.sqlite_store import SqliteConversationStore


class EmptyArgs(BaseModel):
    """Empty parameter schema for parameterless tools."""


class CreateSessionNoteArgs(BaseModel):
    """Validated parameters for creating an idempotent companion session note."""

    note: str = Field(min_length=1, max_length=500)


@dataclass(slots=True, frozen=True)
class ToolExecutionContext:
    """Trusted server-side context passed to validated tool handlers."""

    session_id: str
    turn_id: str
    execution_id: str
    idempotency_key: str
    persona_id: str
    store: SqliteConversationStore
    registry: ProviderRegistry


ToolHandler = Callable[[BaseModel, ToolExecutionContext], Awaitable[dict[str, object]]]


@dataclass(slots=True, frozen=True)
class RegisteredTool:
    schema: ToolSchema
    args_model: type[BaseModel]
    handler: ToolHandler


def compute_approval_request_hash(
    *,
    session_id: str,
    thread_id: str,
    turn_id: str,
    calls: list[dict[str, object]],
) -> str:
    """
    Compute canonical SHA-256 request-integrity digest over checkpointed calls.
    Used for payload integrity verification alongside server WS session & checkpoint authority.
    """
    canonical_calls = [
        {
            "execution_id": str(c.get("execution_id", "")),
            "call_id": str(c.get("call_id", "")),
            "name": str(c.get("name", "")),
            "permission_tier": str(c.get("permission_tier", "")),
            "arguments": c.get("arguments", {}),
        }
        for c in calls
    ]
    payload = {
        "session_id": session_id,
        "thread_id": thread_id,
        "turn_id": turn_id,
        "calls": canonical_calls,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


class HoloToolRegistry:
    """Allowlisted Pydantic-validated tool registry enforcing permission tiers."""

    def __init__(self) -> None:
        self._tools: dict[str, RegisteredTool] = {}

    def register(
        self,
        *,
        name: str,
        description: str,
        permission_tier: PermissionTier,
        args_model: type[BaseModel],
        handler: ToolHandler,
    ) -> None:
        raw_schema = args_model.model_json_schema()
        parameters: dict[str, object] = {
            "type": "object",
            "properties": raw_schema.get("properties", {}),
            "required": raw_schema.get("required", []),
        }
        schema = ToolSchema(
            name=name,
            description=description,
            parameters=parameters,
            permission_tier=permission_tier,
        )
        self._tools[name] = RegisteredTool(schema=schema, args_model=args_model, handler=handler)

    def list_schemas(self) -> list[ToolSchema]:
        return [entry.schema for entry in self._tools.values()]

    def get(self, name: str) -> RegisteredTool | None:
        return self._tools.get(name)

    def validate_arguments(
        self,
        name: str,
        raw_args: dict[str, object],
    ) -> tuple[BaseModel | None, dict[str, object] | None, str | None]:
        entry = self._tools.get(name)
        if entry is None:
            return None, None, f"Tool '{name}' is not in the allowlisted registry."
        try:
            model_obj = entry.args_model.model_validate(raw_args)
            return model_obj, model_obj.model_dump(mode="json"), None
        except ValidationError as exc:
            return None, None, f"Invalid arguments for '{name}': {exc.errors()[0].get('msg', exc)}"

    def requires_approval(self, calls: list[dict[str, object]]) -> bool:
        return any(
            str(call.get("permission_tier")) in {"SIDE_EFFECT", "WORKSPACE_WRITE"}
            for call in calls
        )


async def _handle_get_current_datetime(
    _args: BaseModel,
    _ctx: ToolExecutionContext,
) -> dict[str, object]:
    local_now = datetime.now().astimezone()
    utc_now = datetime.now(UTC)
    return {
        "formatted_time": local_now.strftime("%A, %B %d, %Y at %I:%M %p %Z"),
        "iso_local": local_now.isoformat(),
        "iso_utc": utc_now.isoformat(),
    }


async def _handle_get_system_status(
    _args: BaseModel,
    ctx: ToolExecutionContext,
) -> dict[str, object]:
    snap = await ctx.registry.get_status_snapshot()
    return {
        "configured_provider": snap["configured_provider"],
        "active_model": snap["active_model"],
        "ollama_online": snap["ollama_online"],
        "ollama_models": snap["ollama_models"],
    }


async def _handle_get_persona_info(
    _args: BaseModel,
    ctx: ToolExecutionContext,
) -> dict[str, object]:
    persona = await ctx.store.get_persona(ctx.persona_id)
    if persona is None:
        return {"persona_id": ctx.persona_id, "name": "HOLO Companion", "voice_id": "af_heart"}
    return {
        "persona_id": persona.id,
        "name": persona.name,
        "default_emotion": persona.default_emotion,
        "voice_id": persona.voice_id,
    }


async def _handle_create_session_note_action(
    args: BaseModel,
    ctx: ToolExecutionContext,
) -> dict[str, object]:
    assert isinstance(args, CreateSessionNoteArgs)
    note_id, created = await ctx.store.save_session_note_idempotent(
        session_id=ctx.session_id,
        idempotency_key=ctx.idempotency_key,
        note=args.note,
    )
    return {
        "note_id": note_id,
        "note": args.note,
        "created": created,
        "idempotency_key": ctx.idempotency_key,
    }


def create_default_tool_registry() -> HoloToolRegistry:
    """Build the default Phase L2 allowlisted tool registry."""
    registry = HoloToolRegistry()
    registry.register(
        name="get_current_datetime",
        description=(
            "Get the real current local date and time. Always call when asked the time or date."
        ),
        permission_tier="READ_ONLY",
        args_model=EmptyArgs,
        handler=_handle_get_current_datetime,
    )
    registry.register(
        name="get_system_status",
        description=(
            "Inspect local Ollama connection, active LLM model, and backend AI provider status."
        ),
        permission_tier="READ_ONLY",
        args_model=EmptyArgs,
        handler=_handle_get_system_status,
    )
    registry.register(
        name="get_persona_info",
        description="Get the active HOLO companion persona name, default mood, and Kokoro voice.",
        permission_tier="READ_ONLY",
        args_model=EmptyArgs,
        handler=_handle_get_persona_info,
    )
    registry.register(
        name="create_session_note_action",
        description=(
            "Save a persistent note to this session when the user asks to save or remember."
        ),
        permission_tier="SIDE_EFFECT",
        args_model=CreateSessionNoteArgs,
        handler=_handle_create_session_note_action,
    )
    return registry
