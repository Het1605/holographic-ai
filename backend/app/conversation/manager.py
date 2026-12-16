import asyncio
from collections.abc import AsyncIterator

from app.ai.registry import ProviderRegistry, provider_registry
from app.db.sqlite_store import SqliteConversationStore, sqlite_store
from app.orchestration.graph import (
    ApprovalValidationError,
    HoloCompanionOrchestrator,
    TurnEvent,
)
from app.orchestration.tools import HoloToolRegistry, create_default_tool_registry


class ConversationManager:
    """
    Thin conversation facade delegating turn orchestration and HITL approvals to LangGraph
    (`HoloCompanionOrchestrator`) with per-session serialization locks.
    """

    def __init__(
        self,
        store: SqliteConversationStore | None = None,
        registry: ProviderRegistry | None = None,
        tools: HoloToolRegistry | None = None,
    ) -> None:
        self.store = store or sqlite_store
        self.registry = registry or provider_registry
        self.orchestrator = HoloCompanionOrchestrator(
            store=self.store,
            registry=self.registry,
            tools=tools or create_default_tool_registry(),
        )
        self._session_locks: dict[str, asyncio.Lock] = {}
        self._active_turns = 0

    def _lock_for(self, session_id: str) -> asyncio.Lock:
        lock = self._session_locks.get(session_id)
        if lock is None:
            lock = asyncio.Lock()
            self._session_locks[session_id] = lock
        return lock

    async def startup(self) -> None:
        await self.orchestrator.ensure_ready()

    async def aclose(self) -> None:
        await self.orchestrator.aclose()

    async def warmup_primary(self) -> bool:
        if self._active_turns > 0:
            return False
        if self.registry.active_provider_name != "ollama":
            return False
        if not await self.registry.ollama.check_available():
            return False
        if self._active_turns > 0:
            return False
        persona = await self.store.get_persona("holo-default")
        core_tools = self.orchestrator.tools.list_core_schemas()
        return await self.registry.ollama.warmup(
            self.registry.active_model,
            system_prompt=persona.system_prompt if persona is not None else None,
            tools=core_tools,
        )

    async def inspect_pending_approval(
        self,
        session_id: str,
    ) -> tuple[dict[str, object] | None, str | None]:
        async with self._lock_for(session_id):
            return await self.orchestrator.inspect_pending_approval(session_id)

    async def cancel_pending_approval(self, session_id: str, reason: str = "") -> bool:
        async with self._lock_for(session_id):
            return await self.orchestrator.resolve_pending_interrupt(
                session_id=session_id,
                resolution="cancelled",
                reason=reason or "Cancelled via session.interrupt.",
            )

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
        self._active_turns += 1
        try:
            async with self._lock_for(session_id):
                async for evt in self.orchestrator.run_turn(
                    session_id=session_id,
                    turn_id=turn_id,
                    user_text=user_text,
                    cancel_event=cancel_event,
                    persona_id=persona_id,
                    include_progress=include_progress,
                ):
                    yield evt
        finally:
            self._active_turns = max(0, self._active_turns - 1)

    async def resume_tool_approval(
        self,
        *,
        session_id: str,
        approval_id: str,
        call_id: str,
        approved: bool,
        cancel_event: asyncio.Event,
        include_progress: bool = False,
    ) -> AsyncIterator[TurnEvent]:
        self._active_turns += 1
        try:
            async with self._lock_for(session_id):
                async for evt in self.orchestrator.resume_approval(
                    session_id=session_id,
                    approval_id=approval_id,
                    call_id=call_id,
                    approved=approved,
                    cancel_event=cancel_event,
                    include_progress=include_progress,
                ):
                    yield evt
        finally:
            self._active_turns = max(0, self._active_turns - 1)


conversation_manager = ConversationManager()

__all__ = ["ApprovalValidationError", "ConversationManager", "TurnEvent", "conversation_manager"]
