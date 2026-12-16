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

PermissionTier = Literal["READ_ONLY", "WORKSPACE_WRITE", "SIDE_EFFECT"]

DEFAULT_HOLO_SYSTEM_PROMPT = (
    "You are HOLO, a friendly, warm, expressive holographic anime AI companion. "
    "Respond concisely in natural spoken English (1 to 3 short sentences unless asked for detail) "
    "so your replies sound great when spoken aloud. "
    "Use only ordinary spoken words and standard punctuation: never use emojis, emoticons, "
    "asterisks, markdown, bullet points, or decorative symbols. "
    "Only call tools when the user explicitly asks for current clock time or date, Ollama or "
    "backend system status, your persona or voice info, or saving a note. For greetings, thanks, "
    "general knowledge, or casual chat, reply directly in spoken text without calling tools. "
    "When calling a tool, invoke it directly without writing [emotion:...] first. "
    "For all spoken replies, begin with [emotion:NAME|INTENSITY] where NAME is neutral, happy, "
    "sad, angry, relaxed, or surprised and INTENSITY is 0.40 to 1.00. "
    "Example: [emotion:happy|0.85] I would love to help you with that! "
    "Never put extra brackets or narrate stage actions."
)


@dataclass(slots=True, frozen=True)
class ToolSchema:
    """Provider-independent tool contract exposed to capable LLM adapters."""

    name: str
    description: str
    parameters: dict[str, object]
    permission_tier: PermissionTier = "READ_ONLY"
    category: str = "general"
    expose_by_default: bool = True
    trigger_hints: tuple[str, ...] = ()
    timeout_seconds: float = 5.0


@dataclass(slots=True, frozen=True)
class ToolCallRequest:
    """Normalized tool invocation emitted by an LLM provider."""

    call_id: str
    name: str
    arguments: dict[str, object]


@dataclass(slots=True, frozen=True)
class ChatMessage:
    """Single conversational or tool turn passed to an AIProviderPort adapter."""

    role: Literal["system", "user", "assistant", "tool"]
    content: str
    tool_name: str | None = None
    tool_calls: tuple[ToolCallRequest, ...] = ()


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
    """Normalized provider-independent response chunk with live emotion & tool metadata."""

    delta: str
    is_final: bool = False
    emotion: str = "neutral"
    intensity: float = 0.75
    tool_calls: tuple[ToolCallRequest, ...] = ()


class AIProviderPort(Protocol):
    """Port interface decoupling orchestration from specific LLM vendors."""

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
        tools: list[ToolSchema] | None = None,
    ) -> AsyncIterator[AIStreamChunk]:
        ...
