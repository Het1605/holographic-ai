import asyncio
import json
import sqlite3
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

import aiosqlite
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.config import get_stream_writer
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from app.ai.port import ChatMessage, PersonaConfig, ToolCallRequest
from app.ai.registry import ProviderRegistry
from app.db.sqlite_store import SqliteConversationStore
from app.orchestration.checkpointer import (
    close_sqlite_checkpointer,
    open_sqlite_checkpointer,
)
from app.orchestration.state import HoloGraphMessage, HoloGraphState
from app.orchestration.tools import (
    HoloToolRegistry,
    ToolExecutionContext,
    compute_approval_request_hash,
    create_default_tool_registry,
)

MAX_TOOL_ITERATIONS = 3
DEFAULT_APPROVAL_TTL_SECONDS = 120


@dataclass(slots=True, frozen=True)
class TurnEvent:
    """Normalized turn event consumed by WebSocket/HTTP streaming transports."""

    kind: Literal[
        "emotion",
        "token",
        "approval_request",
        "awaiting_approval",
        "completed",
        "interrupted",
    ]
    provider: str
    emotion: str = "neutral"
    intensity: float = 0.75
    delta: str = ""
    used_fallback: bool = False
    approval_payload: dict[str, object] | None = None


@dataclass(slots=True)
class GraphRuntime:
    """Non-serialized runtime dependencies injected via RunnableConfig.configurable."""

    store: SqliteConversationStore
    registry: ProviderRegistry
    tools: HoloToolRegistry
    cancel_event: asyncio.Event


def _get_runtime(config: RunnableConfig) -> GraphRuntime:
    configurable = config.get("configurable") or {}
    runtime = configurable.get("runtime")
    if not isinstance(runtime, GraphRuntime):
        raise RuntimeError("Missing GraphRuntime in LangGraph configurable context.")
    return runtime


async def context_load_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """Load session, persona configuration, reconcile uncertain runs, and store user turn."""
    runtime = _get_runtime(config)
    if runtime.cancel_event.is_set():
        return {"was_interrupted": True}

    clean_user = state["user_text"].strip() or "Hello"
    session = await runtime.store.ensure_session(
        state["session_id"],
        persona_id=state["persona_id"],
    )
    await runtime.store.reconcile_uncertain_executions(session.id)
    persona = (await runtime.store.get_persona(session.persona_id)) or PersonaConfig()

    stored_history = await runtime.store.list_messages(
        session.id,
        limit=max(2, persona.max_history_messages - 1),
    )
    history: list[HoloGraphMessage] = [
        {
            "role": msg.role if msg.role in {"user", "assistant"} else "user",
            "content": msg.content,
        }
        for msg in stored_history
    ]

    await runtime.store.append_message(
        session_id=session.id,
        turn_id=state["turn_id"],
        role="user",
        content=clean_user,
        emotion="neutral",
        intensity=0.6,
        provider="client",
    )

    if runtime.cancel_event.is_set():
        return {"was_interrupted": True}

    return {
        "session_id": session.id,
        "persona_id": persona.id,
        "user_text": clean_user,
        "system_prompt": persona.system_prompt,
        "default_emotion": persona.default_emotion,
        "temperature": persona.temperature,
        "max_history_messages": persona.max_history_messages,
        "history": history,
        "reply_text": "",
        "was_interrupted": False,
        "turn_count": state.get("turn_count", 0) + 1,
        "pending_tool_calls": [],
        "pending_approval": None,
        "tool_results": [],
        "approval_decision": None,
        "tool_iteration": 0,
    }


def _route_after_context(state: HoloGraphState) -> Literal["companion_node", "__end__"]:
    if state.get("was_interrupted"):
        return "__end__"
    return "companion_node"


def _build_turn_messages(state: HoloGraphState) -> list[ChatMessage]:
    chat_history = [
        ChatMessage(
            role="assistant" if m["role"] == "assistant" else "user",
            content=m["content"],
        )
        for m in state["history"]
    ]
    chat_history.append(ChatMessage(role="user", content=state["user_text"]))

    # Append prior tool hops from this turn in grouped assistant(tool_calls) + tool messages
    prior_results = state.get("tool_results", [])
    if not prior_results:
        return chat_history

    by_iter: dict[int, list[dict[str, object]]] = {}
    for entry in prior_results:
        hop = int(entry.get("iteration", 0))
        by_iter.setdefault(hop, []).append(entry)

    for hop in sorted(by_iter):
        batch = by_iter[hop]
        req_calls = tuple(
            ToolCallRequest(
                call_id=str(item.get("call_id", "call_0")),
                name=str(item.get("name", "")),
                arguments=(
                    item.get("arguments")
                    if isinstance(item.get("arguments"), dict)
                    else {}
                ),
            )
            for item in batch
        )
        chat_history.append(ChatMessage(role="assistant", content="", tool_calls=req_calls))
        for item in batch:
            output_payload = item.get("output", {})
            chat_history.append(
                ChatMessage(
                    role="tool",
                    content=json.dumps(output_payload, ensure_ascii=False),
                    tool_name=str(item.get("name", "")),
                )
            )
    return chat_history


async def companion_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """
    Stream AI response via AIProviderPort, or capture tool calls and prepare HITL approval
    ONCE before entering tool_approval_node (never emitting approval_request pre-checkpoint).
    """
    runtime = _get_runtime(config)
    writer = get_stream_writer()

    if runtime.cancel_event.is_set():
        return {"was_interrupted": True, "reply_text": "", "pending_tool_calls": []}

    resolved = await runtime.registry.resolve_provider(allow_fallback=False)
    provider = resolved.provider
    active_provider_id = provider.provider_id
    model_arg = runtime.registry.active_model if active_provider_id == "ollama" else None

    persona = PersonaConfig(
        id=state["persona_id"],
        system_prompt=state["system_prompt"],
        default_emotion=state["default_emotion"],
        temperature=state["temperature"],
        max_history_messages=state["max_history_messages"],
    )
    chat_history = _build_turn_messages(state)
    current_iter = state.get("tool_iteration", 0)
    active_tools = (
        runtime.tools.list_schemas() if current_iter < MAX_TOOL_ITERATIONS else None
    )

    accumulated: list[str] = []
    last_emotion = persona.default_emotion
    last_intensity = 0.75
    emitted_emotion = False
    captured_tool_calls: tuple[ToolCallRequest, ...] = ()

    try:
        stream = provider.stream_completion(
            chat_history,
            persona,
            runtime.cancel_event,
            model=model_arg,
            tools=active_tools,
        )
        async for chunk in stream:
            if runtime.cancel_event.is_set():
                break
            last_emotion = chunk.emotion
            last_intensity = chunk.intensity

            if chunk.tool_calls:
                captured_tool_calls = chunk.tool_calls
                continue

            if not emitted_emotion:
                emitted_emotion = True
                writer(
                    TurnEvent(
                        kind="emotion",
                        provider=active_provider_id,
                        emotion=last_emotion,
                        intensity=last_intensity,
                        used_fallback=False,
                    )
                )

            if chunk.delta:
                accumulated.append(chunk.delta)
                writer(
                    TurnEvent(
                        kind="token",
                        provider=active_provider_id,
                        emotion=last_emotion,
                        intensity=last_intensity,
                        delta=chunk.delta,
                        used_fallback=False,
                    )
                )
    finally:
        final_text = "".join(accumulated).strip()
        if final_text and not captured_tool_calls:
            await runtime.store.append_message(
                session_id=state["session_id"],
                turn_id=state["turn_id"],
                role="assistant",
                content=final_text,
                emotion=last_emotion,
                intensity=last_intensity,
                provider=active_provider_id,
            )

    if runtime.cancel_event.is_set():
        return {
            "active_provider": active_provider_id,
            "active_model": model_arg or "mock-holo-v1",
            "emotion": last_emotion,
            "intensity": last_intensity,
            "reply_text": "".join(accumulated).strip(),
            "pending_tool_calls": [],
            "pending_approval": None,
            "was_interrupted": True,
        }

    # Tool-call path (no spoken text leaked)
    if captured_tool_calls and current_iter < MAX_TOOL_ITERATIONS:
        normalized_calls: list[dict[str, object]] = []
        for idx, tc in enumerate(captured_tool_calls):
            registered = runtime.tools.get(tc.name)
            tier = registered.schema.permission_tier if registered else "SIDE_EFFECT"
            _, clean_args, validation_err = runtime.tools.validate_arguments(tc.name, tc.arguments)
            exec_id = f"{state['turn_id']}:iter{current_iter}:{idx}:{tc.call_id or 'call'}"
            normalized_calls.append(
                {
                    "execution_id": exec_id,
                    "call_id": tc.call_id or f"call_{idx}",
                    "name": tc.name,
                    "permission_tier": tier,
                    "arguments": clean_args if clean_args is not None else tc.arguments,
                    "validation_error": validation_err,
                    "iteration": current_iter,
                }
            )

        pending_approval: dict[str, object] | None = None
        if runtime.tools.requires_approval(normalized_calls):
            approval_id = f"appr_{uuid.uuid4().hex[:12]}"
            expires_at = (
                datetime.now(UTC) + timedelta(seconds=DEFAULT_APPROVAL_TTL_SECONDS)
            ).isoformat()
            request_hash = compute_approval_request_hash(
                session_id=state["session_id"],
                thread_id=state["session_id"],
                turn_id=state["turn_id"],
                calls=normalized_calls,
            )
            primary = normalized_calls[0]
            pending_approval = {
                "approval_id": approval_id,
                "session_id": state["session_id"],
                "thread_id": state["session_id"],
                "turn_id": state["turn_id"],
                "execution_id": str(primary["execution_id"]),
                "call_id": str(primary["call_id"]),
                "request_hash": request_hash,
                "expires_at": expires_at,
                "used": False,
                "calls": normalized_calls,
            }
            # Persist 'approval_requested' audit ONCE before entering tool_approval_node
            await runtime.store.append_tool_audit(
                session_id=state["session_id"],
                turn_id=state["turn_id"],
                approval_id=approval_id,
                execution_id=str(primary["execution_id"]),
                call_id=str(primary["call_id"]),
                idempotency_key=f"{state['session_id']}:{primary['execution_id']}",
                tool_name=",".join(str(c["name"]) for c in normalized_calls),
                permission_tier=str(primary["permission_tier"]),
                event_type="approval_requested",
                request_hash=request_hash,
                arguments={"calls": normalized_calls},
                approval_status="pending",
                execution_status="not_started",
                result_summary=f"Awaiting human approval ({expires_at})",
            )

        return {
            "active_provider": active_provider_id,
            "active_model": model_arg or "mock-holo-v1",
            "pending_tool_calls": normalized_calls,
            "pending_approval": pending_approval,
            "approval_decision": None,
            "was_interrupted": False,
        }

    return {
        "active_provider": active_provider_id,
        "active_model": model_arg or "mock-holo-v1",
        "emotion": last_emotion,
        "intensity": last_intensity,
        "reply_text": "".join(accumulated).strip(),
        "pending_tool_calls": [],
        "pending_approval": None,
        "was_interrupted": False,
    }


def _route_after_companion(
    state: HoloGraphState,
) -> Literal["tool_approval_node", "tool_execute_node", "__end__"]:
    if state.get("was_interrupted"):
        return "__end__"
    calls = state.get("pending_tool_calls", [])
    if not calls:
        return "__end__"
    if state.get("pending_approval") is not None:
        return "tool_approval_node"
    return "tool_execute_node"


async def tool_approval_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """
    Pure replay-safe HITL pause gate.
    Never generates approval_id, never writes 'approval_requested', never emits WS events.
    """
    runtime = _get_runtime(config)
    pending = state.get("pending_approval")
    if not pending:
        return {"approval_decision": "denied", "pending_tool_calls": []}

    resume_payload = interrupt(
        {
            "approval_id": pending["approval_id"],
            "session_id": pending["session_id"],
            "turn_id": pending["turn_id"],
            "execution_id": pending["execution_id"],
            "call_id": pending["call_id"],
            "request_hash": pending["request_hash"],
            "expires_at": pending["expires_at"],
            "calls": pending["calls"],
        }
    )

    decision = "denied"
    reason = ""
    if isinstance(resume_payload, dict):
        raw_dec = str(resume_payload.get("decision", "")).lower()
        if raw_dec in {"approved", "denied", "superseded", "cancelled", "expired"}:
            decision = raw_dec
        reason = str(resume_payload.get("reason", ""))
        if (
            decision == "approved"
            and str(resume_payload.get("approval_id", "")) != str(pending["approval_id"])
        ):
            decision = "denied"
            reason = "Approval ID mismatch inside gate."

    calls = pending["calls"] if isinstance(pending.get("calls"), list) else []
    exec_status = "not_started" if decision == "approved" else "not_executed"
    try:
        await runtime.store.append_tool_audit(
            session_id=state["session_id"],
            turn_id=str(pending["turn_id"]),
            approval_id=str(pending["approval_id"]),
            execution_id=str(pending["execution_id"]),
            call_id=str(pending["call_id"]),
            idempotency_key=f"{state['session_id']}:{pending['execution_id']}",
            tool_name=",".join(str(c.get("name", "")) for c in calls if isinstance(c, dict)),
            permission_tier=str(
                calls[0].get("permission_tier", "SIDE_EFFECT") if calls else "SIDE_EFFECT"
            ),
            event_type="approval_decision",
            request_hash=str(pending["request_hash"]),
            arguments={"reason": reason} if reason else {},
            approval_status=decision,
            execution_status=exec_status,
            result_summary=reason or f"Approval decision: {decision}",
        )
    except sqlite3.IntegrityError:
        # Duplicate decision attempt blocked at DB constraint level -> refuse safely
        decision = "denied"

    updates: dict[str, object] = {
        "approval_decision": decision,
        "pending_approval": None,
    }
    if decision == "denied":
        existing_results = list(state.get("tool_results", []))
        for c in calls:
            if not isinstance(c, dict):
                continue
            existing_results.append(
                {
                    "execution_id": c.get("execution_id", ""),
                    "call_id": c.get("call_id", ""),
                    "name": c.get("name", ""),
                    "arguments": c.get("arguments", {}),
                    "iteration": c.get("iteration", state.get("tool_iteration", 0)),
                    "ok": False,
                    "output": {"denied": True, "reason": reason or "User denied tool execution."},
                }
            )
        updates["pending_tool_calls"] = []
        updates["tool_results"] = existing_results
        updates["tool_iteration"] = state.get("tool_iteration", 0) + 1
    elif decision in {"superseded", "cancelled", "expired"}:
        updates["pending_tool_calls"] = []
        updates["was_interrupted"] = True

    return updates


def _route_after_approval(
    state: HoloGraphState,
) -> Literal["tool_execute_node", "companion_node", "__end__"]:
    decision = state.get("approval_decision")
    if decision == "approved":
        return "tool_execute_node"
    if decision == "denied":
        return "companion_node"
    return "__end__"


async def tool_execute_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """Execute allowlisted Pydantic-validated tools with atomic crash-safe audit lock."""
    runtime = _get_runtime(config)
    calls = state.get("pending_tool_calls", [])
    results = list(state.get("tool_results", []))
    current_iter = state.get("tool_iteration", 0)

    if runtime.tools.requires_approval(calls) and state.get("approval_decision") != "approved":
        raise RuntimeError("Blocked unapproved SIDE_EFFECT tool execution.")

    for call in calls:
        exec_id = str(call.get("execution_id", ""))
        call_id = str(call.get("call_id", ""))
        tool_name = str(call.get("name", ""))
        tier = str(call.get("permission_tier", "SIDE_EFFECT"))
        raw_args = call.get("arguments")
        args_dict = raw_args if isinstance(raw_args, dict) else {}
        idempotency_key = f"{state['session_id']}:{exec_id}"
        approval_status = (
            "approved" if tier in {"SIDE_EFFECT", "WORKSPACE_WRITE"} else "not_required"
        )
        call_hash = compute_approval_request_hash(
            session_id=state["session_id"],
            thread_id=state["session_id"],
            turn_id=state["turn_id"],
            calls=[call],
        )

        if runtime.cancel_event.is_set():
            results.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": args_dict,
                    "iteration": current_iter,
                    "ok": False,
                    "output": {"cancelled": True},
                }
            )
            continue

        # Atomic lock row BEFORE execution (blocks replay / retry duplicates cleanly)
        try:
            await runtime.store.append_tool_audit(
                session_id=state["session_id"],
                turn_id=state["turn_id"],
                approval_id=None,
                execution_id=exec_id,
                call_id=call_id,
                idempotency_key=idempotency_key,
                tool_name=tool_name,
                permission_tier=tier,
                event_type="execution_attempt",
                request_hash=call_hash,
                arguments=args_dict,
                approval_status=approval_status,
                execution_status="started",
                result_summary="Execution started.",
            )
        except sqlite3.IntegrityError:
            await runtime.store.reconcile_uncertain_executions(state["session_id"])
            results.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": args_dict,
                    "iteration": current_iter,
                    "ok": False,
                    "uncertain": True,
                    "output": {
                        "uncertain": True,
                        "error": "Duplicate or interrupted execution blocked; not retried.",
                    },
                }
            )
            continue

        validated_model, validated_dict, validation_err = runtime.tools.validate_arguments(
            tool_name, args_dict
        )
        if validation_err or validated_model is None:
            err_msg = validation_err or "Invalid tool arguments."
            await runtime.store.append_tool_audit(
                session_id=state["session_id"],
                turn_id=state["turn_id"],
                approval_id=None,
                execution_id=exec_id,
                call_id=call_id,
                idempotency_key=idempotency_key,
                tool_name=tool_name,
                permission_tier=tier,
                event_type="execution_result",
                request_hash=call_hash,
                arguments=args_dict,
                approval_status=approval_status,
                execution_status="failed",
                result_summary=err_msg,
            )
            results.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": args_dict,
                    "iteration": current_iter,
                    "ok": False,
                    "output": {"error": err_msg},
                }
            )
            continue

        registered = runtime.tools.get(tool_name)
        assert registered is not None
        exec_ctx = ToolExecutionContext(
            session_id=state["session_id"],
            turn_id=state["turn_id"],
            execution_id=exec_id,
            idempotency_key=idempotency_key,
            persona_id=state["persona_id"],
            store=runtime.store,
            registry=runtime.registry,
        )

        try:
            output = await registered.handler(validated_model, exec_ctx)
            final_status = "cancelled" if runtime.cancel_event.is_set() else "succeeded"
            summary = json.dumps(output, ensure_ascii=False)
            await runtime.store.append_tool_audit(
                session_id=state["session_id"],
                turn_id=state["turn_id"],
                approval_id=None,
                execution_id=exec_id,
                call_id=call_id,
                idempotency_key=idempotency_key,
                tool_name=tool_name,
                permission_tier=tier,
                event_type="execution_result",
                request_hash=call_hash,
                arguments=validated_dict or {},
                approval_status=approval_status,
                execution_status=final_status,
                result_summary=summary,
            )
            results.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": validated_dict or {},
                    "iteration": current_iter,
                    "ok": final_status == "succeeded",
                    "output": output,
                }
            )
        except Exception as exc:
            err_msg = f"{type(exc).__name__}: {exc}"
            await runtime.store.append_tool_audit(
                session_id=state["session_id"],
                turn_id=state["turn_id"],
                approval_id=None,
                execution_id=exec_id,
                call_id=call_id,
                idempotency_key=idempotency_key,
                tool_name=tool_name,
                permission_tier=tier,
                event_type="execution_result",
                request_hash=call_hash,
                arguments=validated_dict or {},
                approval_status=approval_status,
                execution_status="failed",
                result_summary=err_msg,
            )
            results.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": validated_dict or {},
                    "iteration": current_iter,
                    "ok": False,
                    "output": {"error": err_msg},
                }
            )

    return {
        "pending_tool_calls": [],
        "tool_results": results,
        "approval_decision": None,
        "tool_iteration": current_iter + 1,
    }


def build_companion_graph(checkpointer: AsyncSqliteSaver):
    """Compile the Phase L2 four-node LangGraph companion workflow."""
    graph = StateGraph(HoloGraphState)
    graph.add_node("context_load_node", context_load_node)
    graph.add_node("companion_node", companion_node)
    graph.add_node("tool_approval_node", tool_approval_node)
    graph.add_node("tool_execute_node", tool_execute_node)

    graph.add_edge(START, "context_load_node")
    graph.add_conditional_edges(
        "context_load_node",
        _route_after_context,
        {
            "companion_node": "companion_node",
            "__end__": END,
        },
    )
    graph.add_conditional_edges(
        "companion_node",
        _route_after_companion,
        {
            "tool_approval_node": "tool_approval_node",
            "tool_execute_node": "tool_execute_node",
            "__end__": END,
        },
    )
    graph.add_conditional_edges(
        "tool_approval_node",
        _route_after_approval,
        {
            "tool_execute_node": "tool_execute_node",
            "companion_node": "companion_node",
            "__end__": END,
        },
    )
    graph.add_edge("tool_execute_node", "companion_node")
    return graph.compile(checkpointer=checkpointer)


class ApprovalValidationError(RuntimeError):
    """Raised when a client approval response fails binding, expiry, or hash checks."""


class HoloCompanionOrchestrator:
    """Manages LangGraph L2 compilation, WAL checkpointer, HITL approval, and recovery."""

    def __init__(
        self,
        store: SqliteConversationStore,
        registry: ProviderRegistry,
        tools: HoloToolRegistry | None = None,
    ) -> None:
        self.store = store
        self.registry = registry
        self.tools = tools or create_default_tool_registry()
        self._conn: aiosqlite.Connection | None = None
        self._checkpointer: AsyncSqliteSaver | None = None
        self._compiled_graph = None
        self._init_lock = asyncio.Lock()

    async def ensure_ready(self) -> None:
        if self._compiled_graph is not None:
            return
        async with self._init_lock:
            if self._compiled_graph is not None:
                return
            conn, saver = await open_sqlite_checkpointer(self.store.db_path)
            self._conn = conn
            self._checkpointer = saver
            self._compiled_graph = build_companion_graph(saver)
            await self.store.reconcile_uncertain_executions()

    async def aclose(self) -> None:
        async with self._init_lock:
            self._compiled_graph = None
            self._checkpointer = None
            conn = self._conn
            self._conn = None
            await close_sqlite_checkpointer(conn)

    async def _with_compiled(self):
        if self._compiled_graph is not None:
            return self._compiled_graph, None
        conn, saver = await open_sqlite_checkpointer(self.store.db_path)
        return build_companion_graph(saver), conn

    async def aget_thread_state(self, session_id: str):
        config: RunnableConfig = {"configurable": {"thread_id": session_id}}
        compiled, transient_conn = await self._with_compiled()
        try:
            return await compiled.aget_state(config)
        finally:
            await close_sqlite_checkpointer(transient_conn)

    def _public_approval_payload(self, pending: dict[str, object]) -> dict[str, object]:
        calls = pending.get("calls")
        clean_calls = []
        if isinstance(calls, list):
            for c in calls:
                if not isinstance(c, dict):
                    continue
                clean_calls.append(
                    {
                        "execution_id": str(c.get("execution_id", "")),
                        "call_id": str(c.get("call_id", "")),
                        "name": str(c.get("name", "")),
                        "permission_tier": str(c.get("permission_tier", "SIDE_EFFECT")),
                        "arguments": c.get("arguments", {}),
                    }
                )
        return {
            "approval_id": str(pending.get("approval_id", "")),
            "call_id": str(pending.get("call_id", "")),
            "execution_id": str(pending.get("execution_id", "")),
            "turn_id": str(pending.get("turn_id", "")),
            "session_id": str(pending.get("session_id", "")),
            "expires_at": str(pending.get("expires_at", "")),
            "calls": clean_calls,
        }

    async def inspect_pending_approval(
        self,
        session_id: str,
    ) -> tuple[dict[str, object] | None, str | None]:
        """
        Inspect checkpoint state for pending HITL approval.
        Auto-closes expired requests cleanly and returns (valid_payload, expiry_notice).
        """
        config: RunnableConfig = {"configurable": {"thread_id": session_id}}
        compiled, transient_conn = await self._with_compiled()
        try:
            snap = await compiled.aget_state(config)
            if snap.next != ("tool_approval_node",) or not snap.interrupts:
                return None, None
            pending = snap.values.get("pending_approval")
            if not isinstance(pending, dict) or pending.get("used"):
                return None, None

            expires_raw = str(pending.get("expires_at", ""))
            try:
                expires_dt = datetime.fromisoformat(expires_raw)
                is_expired = datetime.now(UTC) > expires_dt
            except ValueError:
                is_expired = True

            if is_expired:
                runtime = GraphRuntime(
                    store=self.store,
                    registry=self.registry,
                    tools=self.tools,
                    cancel_event=asyncio.Event(),
                )
                resume_cfg: RunnableConfig = {
                    "configurable": {"thread_id": session_id, "runtime": runtime}
                }
                async for _ in compiled.astream(
                    Command(
                        resume={
                            "decision": "expired",
                            "approval_id": str(pending.get("approval_id", "")),
                            "reason": "Pending tool approval expired.",
                        }
                    ),
                    config=resume_cfg,
                    stream_mode="custom",
                ):
                    pass
                return None, "Pending tool approval expired."

            return self._public_approval_payload(pending), None
        finally:
            await close_sqlite_checkpointer(transient_conn)

    async def resolve_pending_interrupt(
        self,
        *,
        session_id: str,
        resolution: Literal["superseded", "cancelled", "expired"],
        reason: str = "",
    ) -> bool:
        """Cleanly resolve a paused tool_approval_node checkpoint to END before next action."""
        config: RunnableConfig = {"configurable": {"thread_id": session_id}}
        compiled, transient_conn = await self._with_compiled()
        try:
            snap = await compiled.aget_state(config)
            if snap.next != ("tool_approval_node",) or not snap.interrupts:
                return False
            pending = snap.values.get("pending_approval")
            approval_id = str(pending.get("approval_id", "")) if isinstance(pending, dict) else ""

            runtime = GraphRuntime(
                store=self.store,
                registry=self.registry,
                tools=self.tools,
                cancel_event=asyncio.Event(),
            )
            resume_cfg: RunnableConfig = {
                "configurable": {"thread_id": session_id, "runtime": runtime}
            }
            async for _ in compiled.astream(
                Command(
                    resume={
                        "decision": resolution,
                        "approval_id": approval_id,
                        "reason": reason or f"Approval {resolution}.",
                    }
                ),
                config=resume_cfg,
                stream_mode="custom",
            ):
                pass
            return True
        finally:
            await close_sqlite_checkpointer(transient_conn)

    async def _finalize_stream_outcome(
        self,
        *,
        compiled,
        session_id: str,
        cancel_event: asyncio.Event,
        last_provider: str,
        last_emotion: str,
        last_intensity: float,
    ) -> list[TurnEvent]:
        if cancel_event.is_set():
            return [
                TurnEvent(
                    kind="interrupted",
                    provider=last_provider,
                    emotion=last_emotion,
                    intensity=last_intensity,
                    used_fallback=False,
                )
            ]

        # Confirm checkpoint persistence strictly BEFORE emitting tool.approval_request
        snap = await compiled.aget_state({"configurable": {"thread_id": session_id}})
        if snap.next == ("tool_approval_node",) and snap.interrupts:
            pending = snap.values.get("pending_approval")
            if not isinstance(pending, dict) or not pending.get("approval_id"):
                raise RuntimeError("Missing persisted pending_approval in paused checkpoint.")
            return [
                TurnEvent(
                    kind="approval_request",
                    provider=last_provider,
                    emotion=last_emotion,
                    intensity=last_intensity,
                    approval_payload=self._public_approval_payload(pending),
                ),
                TurnEvent(
                    kind="awaiting_approval",
                    provider=last_provider,
                    emotion=last_emotion,
                    intensity=last_intensity,
                ),
            ]

        return [
            TurnEvent(
                kind="completed",
                provider=last_provider,
                emotion=last_emotion,
                intensity=last_intensity,
                used_fallback=False,
            )
        ]

    async def run_turn(
        self,
        *,
        session_id: str,
        turn_id: str,
        user_text: str,
        cancel_event: asyncio.Event,
        persona_id: str | None = None,
    ) -> AsyncIterator[TurnEvent]:
        # Supersede any stale paused approval on this thread BEFORE starting new turn
        await self.resolve_pending_interrupt(
            session_id=session_id,
            resolution="superseded",
            reason="Superseded by new user message.",
        )

        compiled, transient_conn = await self._with_compiled()
        initial_state: HoloGraphState = {
            "session_id": session_id,
            "turn_id": turn_id,
            "persona_id": persona_id or "holo-default",
            "user_text": user_text,
            "system_prompt": "",
            "default_emotion": "relaxed",
            "temperature": 0.7,
            "max_history_messages": 12,
            "history": [],
            "active_provider": self.registry.active_provider_name,
            "active_model": self.registry.active_model,
            "emotion": "neutral",
            "intensity": 0.75,
            "reply_text": "",
            "was_interrupted": False,
            "pending_tool_calls": [],
            "pending_approval": None,
            "tool_results": [],
            "approval_decision": None,
            "tool_iteration": 0,
        }
        config: RunnableConfig = {
            "configurable": {
                "thread_id": session_id,
                "runtime": GraphRuntime(
                    store=self.store,
                    registry=self.registry,
                    tools=self.tools,
                    cancel_event=cancel_event,
                ),
            }
        }

        last_provider = self.registry.active_provider_name
        last_emotion = "neutral"
        last_intensity = 0.75

        try:
            async for evt in compiled.astream(
                initial_state,
                config=config,
                stream_mode="custom",
            ):
                if isinstance(evt, TurnEvent):
                    last_provider = evt.provider
                    last_emotion = evt.emotion
                    last_intensity = evt.intensity
                    yield evt

            for trailing_evt in await self._finalize_stream_outcome(
                compiled=compiled,
                session_id=session_id,
                cancel_event=cancel_event,
                last_provider=last_provider,
                last_emotion=last_emotion,
                last_intensity=last_intensity,
            ):
                yield trailing_evt
        finally:
            await close_sqlite_checkpointer(transient_conn)

    async def resume_approval(
        self,
        *,
        session_id: str,
        approval_id: str,
        call_id: str,
        approved: bool,
        cancel_event: asyncio.Event,
    ) -> AsyncIterator[TurnEvent]:
        """
        Validate client approval against server-owned WS session_id + SQLite checkpoint
        authority + SHA-256 request_hash integrity, then resume LangGraph cleanly.
        """
        compiled, transient_conn = await self._with_compiled()
        last_provider = self.registry.active_provider_name
        last_emotion = "neutral"
        last_intensity = 0.75

        try:
            snap = await compiled.aget_state({"configurable": {"thread_id": session_id}})
            if snap.next != ("tool_approval_node",) or not snap.interrupts:
                raise ApprovalValidationError("No active tool approval request on this session.")

            pending = snap.values.get("pending_approval")
            if not isinstance(pending, dict) or pending.get("used"):
                raise ApprovalValidationError("Pending approval is missing or already consumed.")

            if (
                str(pending.get("session_id", "")) != session_id
                or str(pending.get("thread_id", "")) != session_id
            ):
                raise ApprovalValidationError("Approval session/thread binding mismatch.")

            if str(pending.get("approval_id", "")) != approval_id:
                raise ApprovalValidationError("Approval ID does not match checkpointed request.")

            calls = pending.get("calls")
            if not isinstance(calls, list) or not calls:
                raise ApprovalValidationError("Checkpointed approval calls list is invalid.")

            matched_id = any(
                isinstance(c, dict)
                and (
                    str(c.get("call_id", "")) == call_id
                    or str(c.get("execution_id", "")) == call_id
                )
                for c in calls
            )
            if not matched_id:
                raise ApprovalValidationError("Call ID does not match pending operation.")

            expected_hash = compute_approval_request_hash(
                session_id=session_id,
                thread_id=session_id,
                turn_id=str(pending.get("turn_id", "")),
                calls=[c for c in calls if isinstance(c, dict)],
            )
            if expected_hash != str(pending.get("request_hash", "")):
                raise ApprovalValidationError("Pending tool request integrity hash mismatch.")

            expires_raw = str(pending.get("expires_at", ""))
            try:
                expired = datetime.now(UTC) > datetime.fromisoformat(expires_raw)
            except ValueError:
                expired = True

            resume_cfg: RunnableConfig = {
                "configurable": {
                    "thread_id": session_id,
                    "runtime": GraphRuntime(
                        store=self.store,
                        registry=self.registry,
                        tools=self.tools,
                        cancel_event=cancel_event,
                    ),
                }
            }

            if expired:
                async for _ in compiled.astream(
                    Command(
                        resume={
                            "decision": "expired",
                            "approval_id": approval_id,
                            "reason": "Tool approval expired before decision.",
                        }
                    ),
                    config=resume_cfg,
                    stream_mode="custom",
                ):
                    pass
                raise ApprovalValidationError("Tool approval request has expired.")

            decision = "approved" if approved else "denied"
            async for evt in compiled.astream(
                Command(
                    resume={
                        "decision": decision,
                        "approval_id": approval_id,
                        "reason": "Approved by user." if approved else "Denied by user.",
                    }
                ),
                config=resume_cfg,
                stream_mode="custom",
            ):
                if isinstance(evt, TurnEvent):
                    last_provider = evt.provider
                    last_emotion = evt.emotion
                    last_intensity = evt.intensity
                    yield evt

            for trailing_evt in await self._finalize_stream_outcome(
                compiled=compiled,
                session_id=session_id,
                cancel_event=cancel_event,
                last_provider=last_provider,
                last_emotion=last_emotion,
                last_intensity=last_intensity,
            ):
                yield trailing_evt
        finally:
            await close_sqlite_checkpointer(transient_conn)
