import asyncio
from collections.abc import AsyncIterator

from app.ai.port import AIStreamChunk


class MockAIProvider:
    """Zero-cost deterministic AI provider for Milestone 1 interface development."""

    provider_id = "mock"

    async def stream_mock_reply(self, prompt: str) -> AsyncIterator[AIStreamChunk]:
        reply = f"[HOLO MOCK] Received: {prompt}"
        for idx, word in enumerate(reply.split(" ")):
            prefix = "" if idx == 0 else " "
            yield AIStreamChunk(delta=f"{prefix}{word}", is_final=False, emotion="relaxed")
            await asyncio.sleep(0.03)
        yield AIStreamChunk(delta="", is_final=True, emotion="neutral")
