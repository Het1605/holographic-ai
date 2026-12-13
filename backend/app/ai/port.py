from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Protocol


@dataclass(slots=True)
class AIStreamChunk:
    """Normalized provider-independent response chunk."""

    delta: str
    is_final: bool = False
    emotion: str = "neutral"


class AIProviderPort(Protocol):
    """Port interface decoupling ConversationManager from specific LLM vendors."""

    provider_id: str

    async def stream_mock_reply(self, prompt: str) -> AsyncIterator[AIStreamChunk]:
        ...
