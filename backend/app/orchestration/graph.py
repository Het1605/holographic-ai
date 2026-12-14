import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal

import aiosqlite
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.config import get_stream_writer
from langgraph.graph import END, START, StateGraph

from app.ai.port import ChatMessage, PersonaConfig
from app.ai.registry import ProviderRegistry
from app.db.sqlite_store import SqliteConversationStore
from app.orchestration.checkpointer import (
    close_sqlite_checkpointer,
    open_sqlite_checkpointer,
)
from app.orchestration.state import HoloGraphMessage, HoloGraphState


@dataclass(slots=True, frozen=True)
class TurnEvent:
    """Normalized turn event consumed by WebSocket/HTTP streaming transports."""

    kind: Literal["emotion", "token", "completed", "interrupted"]
    provider: str
    emotion: str = "neutral"
    intensity: float = 0.75
    delta: str = ""
    used_fallback: bool = False


@dataclass(slots=True)
class GraphRuntime:
    """Non-serialized runtime dependencies injected via RunnableConfig.configurable."""

    store: SqliteConversationStore
    registry: ProviderRegistry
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
    """Load session, persona configuration, and bounded SQLite history."""
    runtime = _get_runtime(config)
    if runtime.cancel_event.is_set():
        return {"was_interrupted": True}

    clean_user = state["user_text"].strip() or "Hello"
    session = await runtime.store.ensure_session(
        state["session_id"],
        persona_id=state["persona_id"],
    )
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
        "was_interrupted": False,
        "turn_count": state.get("turn_count", 0) + 1,
    }


def _route_after_context(state: HoloGraphState) -> Literal["companion_node", "__end__"]:
    if state.get("was_interrupted"):
        return "__end__"
    return "companion_node"


async def companion_node(
    state: HoloGraphState,
    config: RunnableConfig,
) -> dict[str, object]:
    """Stream AI response directly from AIProviderPort while syncing live emotions."""
    runtime = _get_runtime(config)
    writer = get_stream_writer()

    if runtime.cancel_event.is_set():
        return {"was_interrupted": True, "reply_text": ""}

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
    chat_history = [
        ChatMessage(
            role="assistant" if m["role"] == "assistant" else "user",
            content=m["content"],
        )
        for m in state["history"]
    ]
    chat_history.append(ChatMessage(role="user", content=state["user_text"]))

    accumulated: list[str] = []
    last_emotion = persona.default_emotion
    last_intensity = 0.75
    emitted_emotion = False

    try:
        stream = provider.stream_completion(
            chat_history,
            persona,
            runtime.cancel_event,
            model=model_arg,
        )
        async for chunk in stream:
            if runtime.cancel_event.is_set():
                break
            last_emotion = chunk.emotion
            last_intensity = chunk.intensity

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
        if final_text:
            await runtime.store.append_message(
                session_id=state["session_id"],
                turn_id=state["turn_id"],
                role="assistant",
                content=final_text,
                emotion=last_emotion,
                intensity=last_intensity,
                provider=active_provider_id,
            )

    return {
        "active_provider": active_provider_id,
        "active_model": model_arg or "mock-holo-v1",
        "emotion": last_emotion,
        "intensity": last_intensity,
        "reply_text": "".join(accumulated).strip(),
        "was_interrupted": runtime.cancel_event.is_set(),
    }


def build_companion_graph(checkpointer: AsyncSqliteSaver):
    """Compile the Phase L1 two-node LangGraph companion workflow."""
    graph = StateGraph(HoloGraphState)
    graph.add_node("context_load_node", context_load_node)
    graph.add_node("companion_node", companion_node)

    graph.add_edge(START, "context_load_node")
    graph.add_conditional_edges(
        "context_load_node",
        _route_after_context,
        {
            "companion_node": "companion_node",
            "__end__": END,
        },
    )
    graph.add_edge("companion_node", END)
    return graph.compile(checkpointer=checkpointer)


class HoloCompanionOrchestrator:
    """Manages LangGraph compilation, WAL SQLite checkpointer lifecycle, and streaming."""

    def __init__(
        self,
        store: SqliteConversationStore,
        registry: ProviderRegistry,
    ) -> None:
        self.store = store
        self.registry = registry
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

    async def aclose(self) -> None:
        async with self._init_lock:
            self._compiled_graph = None
            self._checkpointer = None
            conn = self._conn
            self._conn = None
            await close_sqlite_checkpointer(conn)

    async def aget_thread_state(self, session_id: str):
        config: RunnableConfig = {"configurable": {"thread_id": session_id}}
        if self._compiled_graph is not None:
            return await self._compiled_graph.aget_state(config)
        transient_conn: aiosqlite.Connection | None = None
        try:
            transient_conn, saver = await open_sqlite_checkpointer(self.store.db_path)
            compiled = build_companion_graph(saver)
            return await compiled.aget_state(config)
        finally:
            await close_sqlite_checkpointer(transient_conn)

    async def run_turn(
        self,
        *,
        session_id: str,
        turn_id: str,
        user_text: str,
        cancel_event: asyncio.Event,
        persona_id: str | None = None,
    ) -> AsyncIterator[TurnEvent]:
        transient_conn: aiosqlite.Connection | None = None
        if self._compiled_graph is not None:
            compiled = self._compiled_graph
        else:
            transient_conn, saver = await open_sqlite_checkpointer(self.store.db_path)
            compiled = build_companion_graph(saver)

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
        }
        config: RunnableConfig = {
            "configurable": {
                "thread_id": session_id,
                "runtime": GraphRuntime(
                    store=self.store,
                    registry=self.registry,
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
        finally:
            await close_sqlite_checkpointer(transient_conn)

        yield TurnEvent(
            kind="interrupted" if cancel_event.is_set() else "completed",
            provider=last_provider,
            emotion=last_emotion,
            intensity=last_intensity,
            used_fallback=False,
        )
