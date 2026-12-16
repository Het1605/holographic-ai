import asyncio
import json
import sqlite3
import uuid
from collections.abc import AsyncIterator
from contextlib import suppress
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
    compute_call_signature,
    create_default_tool_registry,
)

MAX_TOOL_ITERATIONS = 3
MAX_TOOL_FAILURES_PER_TURN = 2
MAX_READ_ONLY_CONCURRENCY = 4
DEFAULT_APPROVAL_TTL_SECONDS = 120


@dataclass(slots=True, frozen=True)
class TurnEvent:
    """Normalized turn event consumed by WebSocket/HTTP streaming transports."""

    kind: Literal[
        "emotion",
        "token",
        "progress",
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
    progress_payload: dict[str, object] | None = None


def _build_task_progress(
    existing: object,
    *,
    hop: int,
    status: str,
    stop_reason: str | None = None,
    append_steps: list[dict[str, object]] | None = None,
    step_status_updates: dict[str, str] | None = None,
) -> dict[str, object]:
    """Maintain JSON-primitive task progress and step state across tool hops."""
    prev_steps = (
        existing.get("steps", []) if isinstance(existing, dict) else []
    )
    steps: list[dict[str, object]] = [
        dict(s) for s in prev_steps if isinstance(s, dict)
    ]
    if step_status_updates:
        for step in steps:
            exec_id = str(step.get("execution_id", ""))
            if exec_id in step_status_updates:
                step["status"] = step_status_updates[exec_id]
    if append_steps:
        existing_ids = {str(s.get("execution_id", "")) for s in steps}
        for s in append_steps:
            eid = str(s.get("execution_id", ""))
            if eid and eid in existing_ids:
                for cur in steps:
                    if str(cur.get("execution_id", "")) == eid:
                        cur["status"] = s.get("status", cur.get("status"))
            else:
                steps.append(dict(s))

    return {
        "hop": hop,
        "max_hops": MAX_TOOL_ITERATIONS,
        "status": status,
        "stop_reason": stop_reason,
        "steps": steps,
    }


@dataclass(slots=True)
class GraphRuntime:
    """Non-serialized runtime dependencies injected via RunnableConfig.configurable."""

    store: SqliteConversationStore
    registry: ProviderRegistry
    tools: HoloToolRegistry
    cancel_event: asyncio.Event
    emit_progress: bool = False


def _maybe_emit_progress(
    runtime: GraphRuntime,
    *,
    provider: str,
    emotion: str,
    intensity: float,
    payload: dict[str, object],
) -> None:
    if runtime.emit_progress:
        get_stream_writer()(
            TurnEvent(
                kind="progress",
                provider=provider,
                emotion=emotion,
                intensity=intensity,
                progress_payload=payload,
            )
        )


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

    prior_clarification = state.get("pending_clarification")
    promoted_clarification = (
        dict(prior_clarification) if isinstance(prior_clarification, dict) else None
    )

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
        "selected_tools": [],
        "force_final_response": False,
        "call_history_signatures": [],
        "failed_signatures": [],
        "failure_count": 0,
        "pending_clarification": None,
        "clarification_context": promoted_clarification,
        "final_response_reason": None,
        "task_progress": _build_task_progress(
            None,
            hop=0,
            status="idle",
            stop_reason=None,
        ),
    }


def _route_after_context(state: HoloGraphState) -> Literal["companion_node", "__end__"]:
    if state.get("was_interrupted"):
        return "__end__"
    return "companion_node"


def compact_tool_output(output_payload: object, max_chars: int = 800) -> str:
    """Serialize tool output cleanly, wrapping oversized payloads into compact valid JSON."""
    serialized = json.dumps(output_payload, ensure_ascii=False, separators=(",", ":"))
    if len(serialized) <= max_chars:
        return serialized
    preview_cap = max(80, max_chars - 56)
    return json.dumps(
        {
            "compacted": True,
            "summary": serialized[:preview_cap] + "...",
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )


def _build_turn_messages(state: HoloGraphState) -> list[ChatMessage]:
    max_prior = max(0, state.get("max_history_messages", 12) - 1)
    prior_history = state["history"][-max_prior:] if max_prior > 0 else []
    chat_history = [
        ChatMessage(
            role="assistant" if m["role"] == "assistant" else "user",
            content=m["content"],
        )
        for m in prior_history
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
                    content=compact_tool_output(output_payload),
                    tool_name=str(item.get("name", "")),
                )
            )
    return chat_history


async def companion_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """
    Stream AI response via AIProviderPort or emit raw tool call proposals
    to deterministic `tool_dispatch_node` (keeping streaming separate from routing/guards).
    """
    runtime = _get_runtime(config)
    writer = get_stream_writer()

    if runtime.cancel_event.is_set():
        return {"was_interrupted": True, "reply_text": "", "pending_tool_calls": []}

    resolved = await runtime.registry.resolve_provider(allow_fallback=False)
    provider = resolved.provider
    active_provider_id = provider.provider_id
    model_arg = runtime.registry.active_model if active_provider_id == "ollama" else None

    effective_prompt = state["system_prompt"]
    clar_ctx = state.get("clarification_context")
    force_final = bool(state.get("force_final_response", False))
    final_reason = state.get("final_response_reason")
    current_iter = state.get("tool_iteration", 0)
    if isinstance(clar_ctx, dict):
        intended = str(clar_ctx.get("intended_tool", "")).strip()
        missing = clar_ctx.get("missing_fields")
        missing_str = (
            ", ".join(str(m) for m in missing)
            if isinstance(missing, list) and missing
            else "required details"
        )
        if force_final:
            effective_prompt += (
                f"\n[Clarification Needed: Required details for '{intended}' are missing "
                f"({missing_str}). Ask the user one short polite question instead of guessing.]"
            )
        else:
            orig = str(clar_ctx.get("original_user_text", "")).strip()
            effective_prompt += (
                f"\n[Clarification Follow-Up: The user is replying to clarify '{intended}' "
                f"(original ask: '{orig}', missing: {missing_str}). Use their reply directly.]"
            )
    elif force_final and final_reason:
        effective_prompt += (
            f"\n[Orchestration Note: Tools are disabled for this reply ({final_reason}). "
            "Respond concisely to the user with what you already know.]"
        )
    elif current_iter > 0:
        prior_names = [
            str(r.get("name", ""))
            for r in state.get("tool_results", [])
            if isinstance(r, dict) and r.get("name")
        ]
        remaining_hops = max(0, MAX_TOOL_ITERATIONS - current_iter)
        tools_summary = ", ".join(prior_names) if prior_names else "none"
        effective_prompt += (
            f"\n[Task Budget: Tool hop {current_iter}/{MAX_TOOL_ITERATIONS} completed "
            f"(ran: {tools_summary}; remaining hops: {remaining_hops}). "
            "If you have enough facts to answer the user cleanly, answer directly now.]"
        )

    persona = PersonaConfig(
        id=state["persona_id"],
        system_prompt=effective_prompt,
        default_emotion=state["default_emotion"],
        temperature=state["temperature"],
        max_history_messages=state["max_history_messages"],
    )
    chat_history = _build_turn_messages(state)
    tools_allowed = (not force_final) and (current_iter < MAX_TOOL_ITERATIONS)
    selector_query = state["user_text"]
    if isinstance(clar_ctx, dict) and not force_final:
        orig_text = str(clar_ctx.get("original_user_text", "")).strip()
        intended_tool = str(clar_ctx.get("intended_tool", "")).strip()
        selector_query = f"{selector_query} {orig_text} {intended_tool}".strip()

    active_tools = (
        runtime.tools.select_schemas(
            user_text=selector_query,
            prior_tool_results=state.get("tool_results", []),
            history=state.get("history", []),
            tool_iteration=current_iter,
            include_core_on_greetings=True,
            preserve_prefix_order=True,
        )
        if tools_allowed
        else None
    )
    selected_names = [tool.name for tool in (active_tools or [])]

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
            emotion_changed = (chunk.emotion, chunk.intensity) != (last_emotion, last_intensity)
            last_emotion = chunk.emotion
            last_intensity = chunk.intensity

            if chunk.tool_calls and tools_allowed:
                captured_tool_calls = chunk.tool_calls
                continue

            if not emitted_emotion or (emotion_changed and chunk.delta == ""):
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

    # Tool-call path -> delegate validation, loop guard, and approval prep to tool_dispatch_node
    if captured_tool_calls and tools_allowed:
        raw_calls: list[dict[str, object]] = [
            {
                "execution_id": (
                    f"{state['turn_id']}:iter{current_iter}:{idx}:{tc.call_id or 'call'}"
                ),
                "call_id": tc.call_id or f"call_{idx}",
                "name": tc.name,
                "arguments": tc.arguments if isinstance(tc.arguments, dict) else {},
                "iteration": current_iter,
            }
            for idx, tc in enumerate(captured_tool_calls)
        ]
        return {
            "active_provider": active_provider_id,
            "active_model": model_arg or "mock-holo-v1",
            "pending_tool_calls": raw_calls,
            "pending_approval": None,
            "approval_decision": None,
            "was_interrupted": False,
            "selected_tools": selected_names,
        }

    terminal_status = "completed"
    terminal_reason = final_reason or "completed"
    if state.get("pending_clarification") is not None:
        terminal_status = "clarification_needed"
    elif current_iter >= MAX_TOOL_ITERATIONS and not final_reason:
        terminal_reason = "max_iterations_reached"

    done_progress = _build_task_progress(
        state.get("task_progress"),
        hop=current_iter,
        status=terminal_status,
        stop_reason=terminal_reason,
    )
    if done_progress.get("steps"):
        _maybe_emit_progress(
            runtime,
            provider=active_provider_id,
            emotion=last_emotion,
            intensity=last_intensity,
            payload=done_progress,
        )

    return {
        "active_provider": active_provider_id,
        "active_model": model_arg or "mock-holo-v1",
        "emotion": last_emotion,
        "intensity": last_intensity,
        "reply_text": "".join(accumulated).strip(),
        "pending_tool_calls": [],
        "pending_approval": None,
        "was_interrupted": False,
        "selected_tools": selected_names,
        "task_progress": done_progress,
    }


def _route_after_companion(
    state: HoloGraphState,
) -> Literal["tool_dispatch_node", "__end__"]:
    if state.get("was_interrupted"):
        return "__end__"
    if state.get("pending_tool_calls"):
        return "tool_dispatch_node"
    return "__end__"


async def tool_dispatch_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """
    Deterministic zero-LLM control gate:
    - Prevent duplicate/looped or repeatedly failed tool calls
    - Validate allowlist + Pydantic arguments and flag incomplete/ambiguous requests
    - Persist 'approval_requested' ONCE before entering replay-safe `tool_approval_node`
    """
    runtime = _get_runtime(config)
    raw_calls = state.get("pending_tool_calls", [])
    current_iter = state.get("tool_iteration", 0)
    seen_sigs = list(state.get("call_history_signatures", []))
    failed_sigs = list(state.get("failed_signatures", []))
    failure_count = int(state.get("failure_count", 0))
    results = list(state.get("tool_results", []))

    valid_calls: list[dict[str, object]] = []
    blocked_or_invalid: list[dict[str, object]] = []
    clarification_payload: dict[str, object] | None = None
    loop_blocked = False

    for item in raw_calls:
        exec_id = str(item.get("execution_id", ""))
        call_id = str(item.get("call_id", "call_0"))
        tool_name = str(item.get("name", "")).strip()
        raw_args = item.get("arguments")
        args_dict = raw_args if isinstance(raw_args, dict) else {}
        sig = compute_call_signature(tool_name, args_dict)

        registered = runtime.tools.get(tool_name)
        tier = registered.schema.permission_tier if registered else "SIDE_EFFECT"

        if sig in failed_sigs:
            loop_blocked = True
            blocked_or_invalid.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": args_dict,
                    "iteration": current_iter,
                    "ok": False,
                    "output": {
                        "loop_prevented": True,
                        "error": (
                            f"Blocked repeated failed/denied call '{tool_name}' "
                            "with identical arguments."
                        ),
                    },
                }
            )
            continue

        if sig in seen_sigs:
            loop_blocked = True
            blocked_or_invalid.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": args_dict,
                    "iteration": current_iter,
                    "ok": False,
                    "output": {
                        "loop_prevented": True,
                        "error": (
                            f"Blocked duplicate '{tool_name}' call with identical arguments "
                            "in the same turn."
                        ),
                    },
                }
            )
            continue

        _, clean_args, validation_err = runtime.tools.validate_arguments(tool_name, args_dict)
        if validation_err or clean_args is None:
            failed_sigs.append(sig)
            failure_count += 1
            missing_fields = (
                runtime.tools.inspect_missing_fields(tool_name, args_dict)
                if registered is not None
                else []
            )
            if missing_fields and clarification_payload is None:
                clarification_payload = {
                    "intended_tool": tool_name,
                    "missing_fields": missing_fields,
                    "original_user_text": state["user_text"],
                }
            blocked_or_invalid.append(
                {
                    "execution_id": exec_id,
                    "call_id": call_id,
                    "name": tool_name,
                    "arguments": args_dict,
                    "iteration": current_iter,
                    "ok": False,
                    "output": {
                        "error": validation_err or "Invalid tool arguments.",
                        "clarification_needed": bool(missing_fields),
                        "missing_fields": missing_fields,
                        "intended_tool": tool_name,
                    },
                }
            )
            continue

        valid_calls.append(
            {
                "execution_id": exec_id,
                "call_id": call_id,
                "name": tool_name,
                "permission_tier": tier,
                "arguments": clean_args,
                "call_signature": sig,
                "iteration": current_iter,
            }
        )

    if blocked_or_invalid or not valid_calls:
        results.extend(blocked_or_invalid)
        reason = None
        prog_status = "loop_prevented"
        if clarification_payload is not None:
            reason = "Required tool arguments are missing; ask user to clarify."
            prog_status = "clarification_needed"
        elif loop_blocked:
            reason = "Duplicate or repeated failing tool call prevented."
        elif failure_count >= MAX_TOOL_FAILURES_PER_TURN:
            reason = "Tool failure limit reached for this turn."
        elif not valid_calls:
            reason = "No valid executable tool calls in batch."

        blocked_steps = [
            {
                "execution_id": str(b.get("execution_id", "")),
                "call_id": str(b.get("call_id", "")),
                "name": str(b.get("name", "")),
                "tier": "UNKNOWN",
                "status": (
                    "clarification_needed"
                    if isinstance(b.get("output"), dict)
                    and b["output"].get("clarification_needed")
                    else "blocked_loop"
                ),
                "hop": current_iter,
            }
            for b in blocked_or_invalid
        ]
        next_progress = _build_task_progress(
            state.get("task_progress"),
            hop=current_iter + 1,
            status=prog_status,
            stop_reason=reason,
            append_steps=blocked_steps,
        )
        _maybe_emit_progress(
            runtime,
            provider=state.get("active_provider", "mock"),
            emotion=state.get("emotion", "neutral"),
            intensity=state.get("intensity", 0.75),
            payload=next_progress,
        )

        return {
            "pending_tool_calls": [],
            "pending_approval": None,
            "tool_results": results,
            "approval_decision": None,
            "tool_iteration": current_iter + 1,
            "call_history_signatures": seen_sigs,
            "failed_signatures": failed_sigs,
            "failure_count": failure_count,
            "force_final_response": True,
            "pending_clarification": clarification_payload,
            "clarification_context": clarification_payload,
            "final_response_reason": reason,
            "task_progress": next_progress,
        }

    # Tier-partitioned execution: run safe READ_ONLY calls before any SIDE_EFFECT proposal
    # so read-only lookups never wait behind HITL approval and side-effect args stay fresh.
    read_only_calls = [
        c for c in valid_calls if str(c.get("permission_tier", "")) == "READ_ONLY"
    ]
    sensitive_calls = [
        c for c in valid_calls if str(c.get("permission_tier", "")) != "READ_ONLY"
    ]
    if read_only_calls and sensitive_calls:
        valid_calls = read_only_calls

    for c in valid_calls:
        sig_str = str(c.get("call_signature", ""))
        if sig_str and sig_str not in seen_sigs:
            seen_sigs.append(sig_str)

    pending_approval: dict[str, object] | None = None
    if runtime.tools.requires_approval(valid_calls):
        approval_id = f"appr_{uuid.uuid4().hex[:12]}"
        expires_at = (
            datetime.now(UTC) + timedelta(seconds=DEFAULT_APPROVAL_TTL_SECONDS)
        ).isoformat()
        request_hash = compute_approval_request_hash(
            session_id=state["session_id"],
            thread_id=state["session_id"],
            turn_id=state["turn_id"],
            calls=valid_calls,
        )
        primary = valid_calls[0]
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
            "calls": valid_calls,
        }
        await runtime.store.append_tool_audit(
            session_id=state["session_id"],
            turn_id=state["turn_id"],
            approval_id=approval_id,
            execution_id=str(primary["execution_id"]),
            call_id=str(primary["call_id"]),
            idempotency_key=f"{state['session_id']}:{primary['execution_id']}",
            tool_name=",".join(str(c["name"]) for c in valid_calls),
            permission_tier=str(primary["permission_tier"]),
            event_type="approval_requested",
            request_hash=request_hash,
            arguments={"calls": valid_calls},
            approval_status="pending",
            execution_status="not_started",
            result_summary=f"Awaiting human approval ({expires_at})",
        )

    step_status = "awaiting_approval" if pending_approval is not None else "running"
    dispatch_steps = [
        {
            "execution_id": str(c.get("execution_id", "")),
            "call_id": str(c.get("call_id", "")),
            "name": str(c.get("name", "")),
            "tier": str(c.get("permission_tier", "")),
            "status": step_status,
            "hop": current_iter,
        }
        for c in valid_calls
    ]
    next_progress = _build_task_progress(
        state.get("task_progress"),
        hop=current_iter,
        status="awaiting_approval" if pending_approval is not None else "running_tools",
        stop_reason=None,
        append_steps=dispatch_steps,
    )
    _maybe_emit_progress(
        runtime,
        provider=state.get("active_provider", "mock"),
        emotion=state.get("emotion", "neutral"),
        intensity=state.get("intensity", 0.75),
        payload=next_progress,
    )

    return {
        "pending_tool_calls": valid_calls,
        "pending_approval": pending_approval,
        "approval_decision": None,
        "call_history_signatures": seen_sigs,
        "failed_signatures": failed_sigs,
        "failure_count": failure_count,
        "force_final_response": False,
        "final_response_reason": None,
        "task_progress": next_progress,
    }


def _route_after_dispatch(
    state: HoloGraphState,
) -> Literal["tool_approval_node", "tool_execute_node", "companion_node"]:
    if not state.get("pending_tool_calls"):
        return "companion_node"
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
        failed_sigs = list(state.get("failed_signatures", []))
        failure_count = int(state.get("failure_count", 0))
        for c in calls:
            if not isinstance(c, dict):
                continue
            call_sig = compute_call_signature(c.get("name", ""), c.get("arguments", {}))
            if call_sig not in failed_sigs:
                failed_sigs.append(call_sig)
            failure_count += 1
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
        updates["failed_signatures"] = failed_sigs
        updates["failure_count"] = failure_count
        updates["pending_clarification"] = None
        denied_updates = {
            str(c.get("execution_id", "")): "denied"
            for c in calls
            if isinstance(c, dict) and c.get("execution_id")
        }
        updates["task_progress"] = _build_task_progress(
            state.get("task_progress"),
            hop=state.get("tool_iteration", 0) + 1,
            status="running_tools",
            stop_reason="approval_denied",
            step_status_updates=denied_updates,
        )
    elif decision in {"superseded", "cancelled", "expired"}:
        updates["pending_tool_calls"] = []
        updates["was_interrupted"] = True
        closed_updates = {
            str(c.get("execution_id", "")): decision
            for c in calls
            if isinstance(c, dict) and c.get("execution_id")
        }
        updates["task_progress"] = _build_task_progress(
            state.get("task_progress"),
            hop=state.get("tool_iteration", 0),
            status="interrupted",
            stop_reason=decision,
            step_status_updates=closed_updates,
        )
    elif decision == "approved":
        approved_updates = {
            str(c.get("execution_id", "")): "running"
            for c in calls
            if isinstance(c, dict) and c.get("execution_id")
        }
        updates["task_progress"] = _build_task_progress(
            state.get("task_progress"),
            hop=state.get("tool_iteration", 0),
            status="running_tools",
            stop_reason=None,
            step_status_updates=approved_updates,
        )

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


class _ToolCancelledError(Exception):
    """Internal signal raised when cancel_event interrupts an active tool call."""


class _ToolTimeoutError(Exception):
    """Internal signal raised when a tool exceeds its configured execution timeout."""


async def _run_handler_with_cancel_and_timeout(
    handler,
    model_obj,
    exec_ctx: ToolExecutionContext,
    cancel_event: asyncio.Event,
    timeout_s: float,
) -> dict[str, object]:
    if cancel_event.is_set():
        raise _ToolCancelledError("Turn interrupted before tool handler execution.")

    handler_task = asyncio.create_task(handler(model_obj, exec_ctx))
    cancel_task = asyncio.create_task(cancel_event.wait())
    try:
        done, _ = await asyncio.wait(
            {handler_task, cancel_task},
            timeout=max(0.05, timeout_s),
            return_when=asyncio.FIRST_COMPLETED,
        )
        if cancel_task in done or cancel_event.is_set():
            handler_task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await handler_task
            raise _ToolCancelledError("Tool execution cancelled by user interrupt.")

        if handler_task not in done:
            handler_task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await handler_task
            raise _ToolTimeoutError(f"Tool execution timed out after {timeout_s:.1f}s.")

        return await handler_task
    finally:
        if not cancel_task.done():
            cancel_task.cancel()
            with suppress(asyncio.CancelledError):
                await cancel_task


async def _prepare_tool_execution(
    call: dict[str, object],
    *,
    state: HoloGraphState,
    runtime: GraphRuntime,
    current_iter: int,
    failed_sigs: list[str],
    failure_count: int,
) -> tuple[dict[str, object] | None, dict[str, object] | None, int]:
    """
    Sequentially acquire the SQLite atomic 'started' lock and validate Pydantic args.
    Returns (immediate_result, prepared_spec, updated_failure_count).
    """
    exec_id = str(call.get("execution_id", ""))
    call_id = str(call.get("call_id", ""))
    tool_name = str(call.get("name", ""))
    tier = str(call.get("permission_tier", "SIDE_EFFECT"))
    raw_args = call.get("arguments")
    args_dict = raw_args if isinstance(raw_args, dict) else {}
    sig = str(call.get("call_signature") or compute_call_signature(tool_name, args_dict))
    idempotency_key = f"{state['session_id']}:{exec_id}"
    approval_status = "approved" if tier in {"SIDE_EFFECT", "WORKSPACE_WRITE"} else "not_required"
    call_hash = compute_approval_request_hash(
        session_id=state["session_id"],
        thread_id=state["session_id"],
        turn_id=state["turn_id"],
        calls=[call],
    )

    if runtime.cancel_event.is_set():
        return (
            {
                "execution_id": exec_id,
                "call_id": call_id,
                "name": tool_name,
                "arguments": args_dict,
                "iteration": current_iter,
                "ok": False,
                "output": {"cancelled": True},
            },
            None,
            failure_count,
        )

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
        if sig not in failed_sigs:
            failed_sigs.append(sig)
        failure_count += 1
        return (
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
            },
            None,
            failure_count,
        )

    validated_model, validated_dict, validation_err = runtime.tools.validate_arguments(
        tool_name, args_dict
    )
    if validation_err or validated_model is None:
        err_msg = validation_err or "Invalid tool arguments."
        if sig not in failed_sigs:
            failed_sigs.append(sig)
        failure_count += 1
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
        return (
            {
                "execution_id": exec_id,
                "call_id": call_id,
                "name": tool_name,
                "arguments": args_dict,
                "iteration": current_iter,
                "ok": False,
                "output": {"error": err_msg},
            },
            None,
            failure_count,
        )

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
    spec: dict[str, object] = {
        "exec_id": exec_id,
        "call_id": call_id,
        "tool_name": tool_name,
        "tier": tier,
        "sig": sig,
        "idempotency_key": idempotency_key,
        "approval_status": approval_status,
        "call_hash": call_hash,
        "validated_model": validated_model,
        "validated_dict": validated_dict or {},
        "exec_ctx": exec_ctx,
        "registered": registered,
    }
    return None, spec, failure_count


async def _finalize_tool_outcome(
    spec: dict[str, object],
    outcome: object,
    *,
    state: HoloGraphState,
    runtime: GraphRuntime,
    current_iter: int,
    failed_sigs: list[str],
    failure_count: int,
) -> tuple[dict[str, object], int]:
    exec_id = str(spec["exec_id"])
    call_id = str(spec["call_id"])
    tool_name = str(spec["tool_name"])
    tier = str(spec["tier"])
    sig = str(spec["sig"])
    idempotency_key = str(spec["idempotency_key"])
    approval_status = str(spec["approval_status"])
    call_hash = str(spec["call_hash"])
    validated_dict = spec["validated_dict"]
    args_for_audit = validated_dict if isinstance(validated_dict, dict) else {}

    if isinstance(outcome, _ToolCancelledError):
        summary = str(outcome) or "Tool execution cancelled by user interrupt."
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
            arguments=args_for_audit,
            approval_status=approval_status,
            execution_status="cancelled",
            result_summary=summary,
        )
        return (
            {
                "execution_id": exec_id,
                "call_id": call_id,
                "name": tool_name,
                "arguments": args_for_audit,
                "iteration": current_iter,
                "ok": False,
                "output": {"cancelled": True, "reason": summary},
            },
            failure_count,
        )

    if isinstance(outcome, Exception):
        err_msg = (
            str(outcome)
            if isinstance(outcome, _ToolTimeoutError)
            else f"{type(outcome).__name__}: {outcome}"
        )
        if sig not in failed_sigs:
            failed_sigs.append(sig)
        failure_count += 1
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
            arguments=args_for_audit,
            approval_status=approval_status,
            execution_status="failed",
            result_summary=err_msg,
        )
        return (
            {
                "execution_id": exec_id,
                "call_id": call_id,
                "name": tool_name,
                "arguments": args_for_audit,
                "iteration": current_iter,
                "ok": False,
                "output": {"error": err_msg},
            },
            failure_count,
        )

    output_dict = outcome if isinstance(outcome, dict) else {"result": outcome}
    final_status = "cancelled" if runtime.cancel_event.is_set() else "succeeded"
    summary = json.dumps(output_dict, ensure_ascii=False)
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
        arguments=args_for_audit,
        approval_status=approval_status,
        execution_status=final_status,
        result_summary=summary,
    )
    return (
        {
            "execution_id": exec_id,
            "call_id": call_id,
            "name": tool_name,
            "arguments": args_for_audit,
            "iteration": current_iter,
            "ok": final_status == "succeeded",
            "output": output_dict,
        },
        failure_count,
    )


async def tool_execute_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """
    Execute allowlisted Pydantic-validated tools with atomic SQLite audit locks,
    cancel-safe per-tool timeouts, and bounded concurrency for READ_ONLY batches.
    """
    runtime = _get_runtime(config)
    calls = state.get("pending_tool_calls", [])
    results = list(state.get("tool_results", []))
    failed_sigs = list(state.get("failed_signatures", []))
    failure_count = int(state.get("failure_count", 0))
    current_iter = state.get("tool_iteration", 0)

    if runtime.tools.requires_approval(calls) and state.get("approval_decision") != "approved":
        raise RuntimeError("Blocked unapproved SIDE_EFFECT tool execution.")

    is_concurrent_read_only = (
        not runtime.tools.requires_approval(calls) and len(calls) > 1
    )

    if is_concurrent_read_only:
        prepared_entries: list[tuple[dict[str, object] | None, dict[str, object] | None]] = []
        for call in calls:
            imm_res, spec, failure_count = await _prepare_tool_execution(
                call,
                state=state,
                runtime=runtime,
                current_iter=current_iter,
                failed_sigs=failed_sigs,
                failure_count=failure_count,
            )
            prepared_entries.append((imm_res, spec))

        sem = asyncio.Semaphore(MAX_READ_ONLY_CONCURRENCY)

        async def _run_bounded(spec: dict[str, object]) -> object:
            registered = spec["registered"]
            exec_ctx = spec["exec_ctx"]
            assert isinstance(exec_ctx, ToolExecutionContext)
            async with sem:
                try:
                    return await _run_handler_with_cancel_and_timeout(
                        registered.handler,  # type: ignore[attr-defined]
                        spec["validated_model"],
                        exec_ctx,
                        runtime.cancel_event,
                        float(registered.schema.timeout_seconds),  # type: ignore[attr-defined]
                    )
                except Exception as exc:
                    return exc

        ready_indices = [idx for idx, (_, spec) in enumerate(prepared_entries) if spec is not None]
        outcomes_by_idx: dict[int, object] = {}
        if ready_indices:
            gathered = await asyncio.gather(
                *(_run_bounded(prepared_entries[idx][1]) for idx in ready_indices)  # type: ignore[arg-type]
            )
            for idx, outcome in zip(ready_indices, gathered, strict=True):
                outcomes_by_idx[idx] = outcome

        for idx, (imm_res, spec) in enumerate(prepared_entries):
            if imm_res is not None:
                results.append(imm_res)
                continue
            assert spec is not None
            entry_res, failure_count = await _finalize_tool_outcome(
                spec,
                outcomes_by_idx[idx],
                state=state,
                runtime=runtime,
                current_iter=current_iter,
                failed_sigs=failed_sigs,
                failure_count=failure_count,
            )
            results.append(entry_res)
    else:
        for call in calls:
            imm_res, spec, failure_count = await _prepare_tool_execution(
                call,
                state=state,
                runtime=runtime,
                current_iter=current_iter,
                failed_sigs=failed_sigs,
                failure_count=failure_count,
            )
            if imm_res is not None:
                results.append(imm_res)
                continue
            assert spec is not None
            registered = spec["registered"]
            exec_ctx = spec["exec_ctx"]
            assert isinstance(exec_ctx, ToolExecutionContext)
            try:
                outcome: object = await _run_handler_with_cancel_and_timeout(
                    registered.handler,  # type: ignore[attr-defined]
                    spec["validated_model"],
                    exec_ctx,
                    runtime.cancel_event,
                    float(registered.schema.timeout_seconds),  # type: ignore[attr-defined]
                )
            except Exception as exc:
                outcome = exc

            entry_res, failure_count = await _finalize_tool_outcome(
                spec,
                outcome,
                state=state,
                runtime=runtime,
                current_iter=current_iter,
                failed_sigs=failed_sigs,
                failure_count=failure_count,
            )
            results.append(entry_res)

    force_final = failure_count >= MAX_TOOL_FAILURES_PER_TURN
    step_updates: dict[str, str] = {}
    batch_exec_ids = {str(c.get("execution_id", "")) for c in calls}
    for res in results:
        eid = str(res.get("execution_id", ""))
        if eid not in batch_exec_ids:
            continue
        out = res.get("output")
        if res.get("ok"):
            step_updates[eid] = "succeeded"
        elif isinstance(out, dict) and out.get("cancelled"):
            step_updates[eid] = "cancelled"
        else:
            step_updates[eid] = "failed"

    interrupted_now = runtime.cancel_event.is_set()
    next_progress = _build_task_progress(
        state.get("task_progress"),
        hop=current_iter + 1,
        status=(
            "interrupted"
            if interrupted_now
            else ("loop_prevented" if force_final else "synthesizing")
        ),
        stop_reason=(
            "interrupted"
            if interrupted_now
            else ("Tool failure limit reached for this turn." if force_final else None)
        ),
        step_status_updates=step_updates,
    )
    _maybe_emit_progress(
        runtime,
        provider=state.get("active_provider", "mock"),
        emotion=state.get("emotion", "neutral"),
        intensity=state.get("intensity", 0.75),
        payload=next_progress,
    )

    return {
        "pending_tool_calls": [],
        "tool_results": results,
        "approval_decision": None,
        "tool_iteration": current_iter + 1,
        "failed_signatures": failed_sigs,
        "failure_count": failure_count,
        "force_final_response": force_final,
        "final_response_reason": (
            "Tool failure limit reached for this turn." if force_final else None
        ),
        "was_interrupted": interrupted_now,
        "task_progress": next_progress,
    }


def _route_after_execute(state: HoloGraphState) -> Literal["companion_node", "__end__"]:
    if state.get("was_interrupted"):
        return "__end__"
    return "companion_node"


def build_companion_graph(checkpointer: AsyncSqliteSaver):
    """Compile the Phase L3 LangGraph companion workflow."""
    graph = StateGraph(HoloGraphState)
    graph.add_node("context_load_node", context_load_node)
    graph.add_node("companion_node", companion_node)
    graph.add_node("tool_dispatch_node", tool_dispatch_node)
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
            "tool_dispatch_node": "tool_dispatch_node",
            "__end__": END,
        },
    )
    graph.add_conditional_edges(
        "tool_dispatch_node",
        _route_after_dispatch,
        {
            "tool_approval_node": "tool_approval_node",
            "tool_execute_node": "tool_execute_node",
            "companion_node": "companion_node",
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
    graph.add_conditional_edges(
        "tool_execute_node",
        _route_after_execute,
        {
            "companion_node": "companion_node",
            "__end__": END,
        },
    )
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
        include_progress: bool = False,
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
                    emit_progress=include_progress,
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
        include_progress: bool = False,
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
                        emit_progress=include_progress,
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
