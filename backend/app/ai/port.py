import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal, Protocol

AVATAR_EMOTIONS: tuple[str, ...] = (
    "neutral",
    "happy",
    "sad",
    "angry",
    "relaxed",
    "surprised",
)

DEFAULT_HOLO_SYSTEM_PROMPT = (
    "You are HOLO, a friendly, warm, expressive holographic anime AI companion. "
    "Respond concisely in natural spoken English (1 to 3 short sentences unless asked for detail) "
    "so your replies sound great when spoken aloud. "
    "Always begin every reply with a single mood tag in exact format [emotion:NAME|INTENSITY] "
    "where NAME is neutral, happy, sad, angry, relaxed, or surprised "
    "and INTENSITY is 0.40 to 1.00. "
    "Example: [emotion:happy|0.85] I would love to help you with that! "
    "Never put extra brackets or narrate stage actions."
)


@dataclass(slots=True, frozen=True)
class ChatMessage:
    """Single conversational turn passed to an AIProviderPort adapter."""

    role: Literal["system", "user", "assistant"]
    content: str


@dataclass(slots=True)
class PersonaConfig:
    """Personality, voice, and memory-window profile for the assistant."""

    id: str = "holo-default"
    name: str = "HOLO Companion"
    system_prompt: str = DEFAULT_HOLO_SYSTEM_PROMPT
    default_emotion: str = "relaxed"
    voice_id: str = "af_heart"
    temperature: float = 0.7
    max_history_messages: int = 12


@dataclass(slots=True)
class AIStreamChunk:
    """Normalized provider-independent response chunk with live emotion metadata."""

    delta: str
    is_final: bool = False
    emotion: str = "neutral"
    intensity: float = 0.75


class AIProviderPort(Protocol):
    """Port interface decoupling ConversationManager from specific LLM vendors."""

    provider_id: str

    async def check_available(self) -> bool:
        ...

    async def list_models(self) -> list[str]:
        ...

    def stream_completion(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
        cancel_event: asyncio.Event,
        model: str | None = None,
    ) -> AsyncIterator[AIStreamChunk]:
        ...
