import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal

from app.ai.port import ChatMessage, PersonaConfig
from app.ai.registry import ProviderRegistry, provider_registry
from app.db.sqlite_store import SqliteConversationStore, sqlite_store


@dataclass(slots=True, frozen=True)
class TurnEvent:
    """Normalized turn event consumed by WebSocket/HTTP streaming transports."""

    kind: Literal["emotion", "token", "completed", "interrupted"]
    provider: str
    emotion: str = "neutral"
    intensity: float = 0.75
    delta: str = ""
    used_fallback: bool = False


class ConversationManager:
    """Orchestrates persona lookup, bounded SQLite history, AI streaming, and cancellation."""

    def __init__(
        self,
        store: SqliteConversationStore | None = None,
        registry: ProviderRegistry | None = None,
    ) -> None:
        self.store = store or sqlite_store
        self.registry = registry or provider_registry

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
        clean_user = user_text.strip()
        if not clean_user:
            clean_user = "Hello"

        session = await self.store.ensure_session(session_id, persona_id=persona_id)
        persona = (await self.store.get_persona(session.persona_id)) or PersonaConfig()

        # Load recent bounded history before recording the new user turn
        stored_history = await self.store.list_messages(
            session.id,
            limit=max(2, persona.max_history_messages - 1),
        )
        chat_history = [
            ChatMessage(
                role=msg.role if msg.role in {"user", "assistant"} else "user",
                content=msg.content,
            )
            for msg in stored_history
        ]
        chat_history.append(ChatMessage(role="user", content=clean_user))

        await self.store.append_message(
            session_id=session.id,
            turn_id=turn_id,
            role="user",
            content=clean_user,
            emotion="neutral",
            intensity=0.6,
            provider="client",
        )

        resolved = await self.registry.resolve_provider(allow_fallback=False)
        provider = resolved.provider
        used_fallback = False

        accumulated: list[str] = []
        last_emotion = persona.default_emotion
        last_intensity = 0.75
        emitted_emotion = False

        active_provider_id = provider.provider_id
        try:
            model_arg = self.registry.active_model if active_provider_id == "ollama" else None
            stream = provider.stream_completion(
                chat_history,
                persona,
                cancel_event,
                model=model_arg,
            )
            async for chunk in stream:
                if cancel_event.is_set():
                    break
                last_emotion = chunk.emotion
                last_intensity = chunk.intensity

                if not emitted_emotion:
                    emitted_emotion = True
                    yield TurnEvent(
                        kind="emotion",
                        provider=active_provider_id,
                        emotion=last_emotion,
                        intensity=last_intensity,
                        used_fallback=used_fallback,
                    )

                if chunk.delta:
                    accumulated.append(chunk.delta)
                    yield TurnEvent(
                        kind="token",
                        provider=active_provider_id,
                        emotion=last_emotion,
                        intensity=last_intensity,
                        delta=chunk.delta,
                        used_fallback=used_fallback,
                    )
        finally:
            final_text = "".join(accumulated).strip()
            if final_text:
                await self.store.append_message(
                    session_id=session.id,
                    turn_id=turn_id,
                    role="assistant",
                    content=final_text,
                    emotion=last_emotion,
                    intensity=last_intensity,
                    provider=active_provider_id,
                )

        yield TurnEvent(
            kind="interrupted" if cancel_event.is_set() else "completed",
            provider=active_provider_id,
            emotion=last_emotion,
            intensity=last_intensity,
            used_fallback=used_fallback,
        )


conversation_manager = ConversationManager()
