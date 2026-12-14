import asyncio
from collections.abc import AsyncIterator

from app.ai.registry import ProviderRegistry, provider_registry
from app.db.sqlite_store import SqliteConversationStore, sqlite_store
from app.orchestration.graph import HoloCompanionOrchestrator, TurnEvent


class ConversationManager:
    """
    Thin conversation facade delegating turn orchestration to Phase L1 LangGraph
    (`HoloCompanionOrchestrator`) while preserving the existing TurnEvent contract.
    """

    def __init__(
        self,
        store: SqliteConversationStore | None = None,
        registry: ProviderRegistry | None = None,
    ) -> None:
        self.store = store or sqlite_store
        self.registry = registry or provider_registry
        self.orchestrator = HoloCompanionOrchestrator(
            store=self.store,
            registry=self.registry,
        )

    async def startup(self) -> None:
        await self.orchestrator.ensure_ready()

    async def aclose(self) -> None:
        await self.orchestrator.aclose()

    async def warmup_primary(self) -> bool:
        if self.registry.active_provider_name != "ollama":
            return False
        if not await self.registry.ollama.check_available():
            return False
        return await self.registry.ollama.warmup(self.registry.active_model)

    async def run_turn(
        self,
        *,
        session_id: str,
        turn_id: str,
        user_text: str,
        cancel_event: asyncio.Event,
        persona_id: str | None = None,
    ) -> AsyncIterator[TurnEvent]:
        async for evt in self.orchestrator.run_turn(
            session_id=session_id,
            turn_id=turn_id,
            user_text=user_text,
            cancel_event=cancel_event,
            persona_id=persona_id,
        ):
            yield evt


conversation_manager = ConversationManager()
