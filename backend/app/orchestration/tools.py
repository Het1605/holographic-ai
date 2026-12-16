import hashlib
import json
import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from pydantic import BaseModel, Field, ValidationError, field_validator

from app.ai.port import PermissionTier, ToolSchema
from app.ai.registry import ProviderRegistry
from app.db.sqlite_store import SqliteConversationStore


class EmptyArgs(BaseModel):
    """Empty parameter schema for parameterless tools."""


class CreateSessionNoteArgs(BaseModel):
    """Validated parameters for creating an idempotent companion session note."""

    note: str = Field(min_length=1, max_length=500)

    @field_validator("note")
    @classmethod
    def _strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Note text must not be empty or whitespace.")
        return cleaned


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


def _normalize_sig_value(value: object) -> object:
    if isinstance(value, str):
        return " ".join(value.strip().split())
    if isinstance(value, dict):
        return {str(k): _normalize_sig_value(v) for k, v in sorted(value.items())}
    if isinstance(value, list):
        return [_normalize_sig_value(v) for v in value]
    return value


def compute_call_signature(name: str, arguments: object) -> str:
    """Compute a deterministic canonical signature for loop & repeat-failure detection."""
    normalized = {
        "name": name.strip().lower(),
        "arguments": _normalize_sig_value(arguments if isinstance(arguments, dict) else {}),
    }
    encoded = json.dumps(normalized, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()[:24]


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
        category: str = "general",
        expose_by_default: bool = True,
        trigger_hints: tuple[str, ...] = (),
        timeout_seconds: float | None = None,
    ) -> None:
        raw_schema = args_model.model_json_schema()
        parameters: dict[str, object] = {
            "type": "object",
            "properties": raw_schema.get("properties", {}),
            "required": raw_schema.get("required", []),
        }
        resolved_timeout = (
            timeout_seconds
            if timeout_seconds is not None
            else (5.0 if permission_tier == "READ_ONLY" else 10.0)
        )
        schema = ToolSchema(
            name=name,
            description=description,
            parameters=parameters,
            permission_tier=permission_tier,
            category=category,
            expose_by_default=expose_by_default,
            trigger_hints=trigger_hints,
            timeout_seconds=resolved_timeout,
        )
        self._tools[name] = RegisteredTool(schema=schema, args_model=args_model, handler=handler)

    def list_schemas(self) -> list[ToolSchema]:
        return [entry.schema for entry in self._tools.values()]

    def list_core_schemas(self) -> list[ToolSchema]:
        """Return Core (expose_by_default=True) schemas in fixed registration order."""
        return [entry.schema for entry in self._tools.values() if entry.schema.expose_by_default]

    @staticmethod
    def _score_tool(schema: ToolSchema, haystack: str) -> int:
        score = 0
        if schema.name.lower() in haystack:
            score += 10
        if (
            schema.category
            and schema.category != "general"
            and re.search(rf"\b{re.escape(schema.category.lower())}\b", haystack)
        ):
            score += 4
        for hint in schema.trigger_hints:
            if hint and re.search(rf"\b{re.escape(hint.lower())}\b", haystack):
                score += 3
        return score

    @staticmethod
    def _is_casual_greeting(text: str) -> bool:
        cleaned = text.strip().lower().rstrip("!. ")
        if not cleaned or "?" in text:
            return False
        words = cleaned.split()
        if len(words) > 6:
            return False
        greeting_prefixes = (
            "hi",
            "hello",
            "hey",
            "yo",
            "good morning",
            "good afternoon",
            "good evening",
            "good night",
            "thanks",
            "thank you",
            "how are you",
        )
        return any(cleaned == p or cleaned.startswith(f"{p} ") for p in greeting_prefixes)

    def select_schemas(
        self,
        *,
        user_text: str,
        prior_tool_results: Sequence[Mapping[str, object]] | None = None,
        history: Sequence[Mapping[str, object]] | None = None,
        tool_iteration: int = 0,
        max_tools: int = 8,
        include_core_on_greetings: bool = False,
        preserve_prefix_order: bool = False,
    ) -> list[ToolSchema]:
        """
        Deterministically select relevant ToolSchemas for the current turn/hop.
        When `include_core_on_greetings` and `preserve_prefix_order` are enabled,
        Core tools stay stably ordered across all turns and Optional tools append cleanly.
        """
        all_schemas = self.list_schemas()
        if not all_schemas or max_tools <= 0:
            return []

        parts = [user_text.lower()]
        if prior_tool_results:
            parts.extend(str(item.get("name", "")).lower() for item in prior_tool_results)
        if history and tool_iteration == 0 and len(user_text.strip().split()) <= 5:
            # Include only the most recent prior user message for short follow-ups ("do it now")
            for msg in reversed(history):
                if msg.get("role") == "user" and msg.get("content"):
                    parts.append(str(msg["content"]).lower())
                    break
        haystack = " ".join(parts)

        scored = [
            (self._score_tool(schema, haystack), idx, schema)
            for idx, schema in enumerate(all_schemas)
        ]
        has_any_hint_match = any(score > 0 for score, _, _ in scored)

        if (
            not include_core_on_greetings
            and tool_iteration == 0
            and not has_any_hint_match
            and self._is_casual_greeting(user_text)
        ):
            return []

        prior_used = {
            str(item.get("name", ""))
            for item in (prior_tool_results or [])
            if item.get("name")
        }

        selected: list[tuple[int, int, ToolSchema]] = []
        for score, idx, schema in scored:
            keep = (
                score > 0
                or schema.expose_by_default
                or (tool_iteration > 0 and schema.name in prior_used)
            )
            if keep:
                selected.append((score, idx, schema))

        if preserve_prefix_order:
            # Keep Core tools first in fixed registration order, then append Optional tools
            core_items = [item for item in selected if item[2].expose_by_default]
            opt_items = [item for item in selected if not item[2].expose_by_default]
            core_items.sort(key=lambda item: item[1])
            opt_items.sort(key=lambda item: (-item[0], item[1]))
            ordered = [schema for _, _, schema in core_items]
            remaining = max(0, max_tools - len(ordered))
            if remaining > 0:
                ordered.extend(schema for _, _, schema in opt_items[:remaining])
            return ordered[:max_tools]

        # Default ranking: highest-scored matches first, deterministic registration order on ties
        selected.sort(key=lambda item: (-item[0], item[1]))
        return [schema for _, _, schema in selected[:max_tools]]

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

    def inspect_missing_fields(
        self,
        name: str,
        raw_args: dict[str, object],
    ) -> list[str]:
        """Return missing or empty required field names when tool arguments are incomplete."""
        entry = self._tools.get(name)
        if entry is None:
            return []
        try:
            entry.args_model.model_validate(raw_args)
            return []
        except ValidationError as exc:
            missing: list[str] = []
            for err in exc.errors():
                loc = err.get("loc") or ()
                if loc:
                    missing.append(str(loc[0]))
            return list(dict.fromkeys(missing))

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
            "Get the real current local date and time. Only call when explicitly asked the "
            "time, date, or day of week."
        ),
        permission_tier="READ_ONLY",
        args_model=EmptyArgs,
        handler=_handle_get_current_datetime,
        category="time",
        expose_by_default=True,
        trigger_hints=(
            "time",
            "date",
            "day",
            "today",
            "tomorrow",
            "clock",
            "now",
            "when",
            "schedule",
            "calendar",
        ),
    )
    registry.register(
        name="get_system_status",
        description=(
            "Inspect local Ollama connection, active LLM model, and backend status. Only call "
            "when explicitly asked about system, model, or backend health."
        ),
        permission_tier="READ_ONLY",
        args_model=EmptyArgs,
        handler=_handle_get_system_status,
        category="system",
        expose_by_default=True,
        trigger_hints=(
            "system",
            "status",
            "ollama",
            "model",
            "provider",
            "offline",
            "online",
            "qwen",
            "backend",
            "health",
        ),
    )
    registry.register(
        name="get_persona_info",
        description=(
            "Get HOLO's active persona name, default mood, and Kokoro voice. Only call when "
            "explicitly asked about your persona, settings, or voice."
        ),
        permission_tier="READ_ONLY",
        args_model=EmptyArgs,
        handler=_handle_get_persona_info,
        category="persona",
        expose_by_default=True,
        trigger_hints=(
            "persona",
            "voice",
            "kokoro",
            "mood",
            "emotion",
            "character",
            "who are you",
            "name",
        ),
    )
    registry.register(
        name="create_session_note_action",
        description=(
            "Save a persistent note to this session when the user asks to save or remember."
        ),
        permission_tier="SIDE_EFFECT",
        args_model=CreateSessionNoteArgs,
        handler=_handle_create_session_note_action,
        category="memory_note",
        expose_by_default=False,
        trigger_hints=(
            "save",
            "note",
            "pin",
            "remember",
            "memo",
            "write",
            "record",
            "keep",
            "jot",
            "log",
        ),
    )
    return registry
